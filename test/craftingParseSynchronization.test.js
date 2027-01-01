import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import { buildCraftingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'

const SCRIPTS_DIR = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))
const craftingTemplate = readFileSync(new URL('../src/assets/scripts/crafting_template.py', import.meta.url), 'utf8')
const mapTemplate = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')

function block(source, start, end) {
  return source.slice(source.indexOf(start), source.indexOf(end))
}

function runPython(source) {
  const preamble = `import sys\nif ${JSON.stringify(SCRIPTS_DIR)} not in sys.path:\n    sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})\n`
  const result = spawnSync(pythonPath, ['-'], {
    input: preamble + source,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

test('制作汉化解析错误只复制一次、保留停止码且不使用通货', () => {
  for (const code of ['LOCALIZATION_AMBIGUOUS', 'LOCALIZATION_UNRESOLVED', 'LOCALIZATION_CHANGED']) {
    const result = runPython(`
import json, builtins, io, contextlib
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.item_position = {"x": 1, "y": 2}
copies = []
currencies = []
events = []
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
mod.move_mouse = lambda _x, _y: True
mod.apply_currency = lambda currency: (currencies.append(currency), True)[1]
def fake_copy(**_kwargs):
    copies.append(1)
    return len(copies)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: {"error": "汉化解析失败", "errorCode": "${code}"}
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    result = mod.prepare_item_for_crafting()
for line in buf.getvalue().splitlines():
    if line.startswith("EVENT "):
        events.append(json.loads(line[6:]))
builtins.print(json.dumps({"copies": copies, "currencies": currencies, "events": events, "running": mod.is_running, "result": result}, ensure_ascii=False))
`)
    assert.equal(result.copies.length, 1)
    assert.deepEqual(result.currencies, [])
    assert.equal(result.running, false)
    assert.equal(result.events.at(-1).code, code)
    assert.match(result.events.at(-1).reason, /物品.*汉化/)
  }
})

test('制作普通带错误码的解析失败仍补读，成功后不会误停止', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
copies = []
results = [{"error": "结果暂未写完", "errorCode": "ITEM_PARSE_FAILED"}, {"rarity": "魔法"}]
def fake_copy(**_kwargs):
    copies.append(1)
    return len(copies)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: results.pop(0)
result = mod.read_current_item()
print(json.dumps({"copies": copies, "result": result, "running": mod.is_running}, ensure_ascii=False))
`)
  assert.equal(result.copies.length, 2)
  assert.equal(result.result.rarity, '魔法')
  assert.equal(result.running, true)
})

test('制作收到不完整物品结果时仅补读，恢复后才允许使用且持续缺失时保留解析错误码', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = True
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
copies = []
results = [{}, {"rarity": ""}, {"rarity": "魔法", "affixMatch": True}]
def fake_copy(**_kwargs):
    copies.append(1)
    return len(copies)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: results.pop(0)
recovered = mod.read_current_item()
recovered_copies = len(copies)
results[:] = [{"requestId": 1}, {"requestId": 2}, {"requestId": 3}, {"requestId": 4}]
failed = mod.read_current_item()
print(json.dumps({"recovered": recovered, "recoveredCopies": recovered_copies, "failed": failed, "copies": len(copies)}))
`)
  assert.equal(result.recoveredCopies, 3)
  assert.equal(result.recovered.affixMatch, true)
  assert.equal(result.copies, 7)
  assert.equal(result.failed.errorCode, 'ITEM_PARSE_INCOMPLETE')
})

test('词缀阶段结束后插槽阶段重读当前物品，不再沿用词缀制作前的插槽达标状态', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_kind = "general"
reads = []
sockets = []
failures = []
latest = {"rarity": "稀有", "socketMatch": False, "socketsCount": 4}
mod.craft_affixes = lambda _initial: True
mod.craft_sockets = lambda item: (sockets.append(item), True)[1]
def fake_read(**kwargs):
    reads.append(kwargs)
    return latest
def fake_fail(reason, code=None, **_kwargs):
    failures.append({"reason": reason, "code": code})
    return False
mod.read_current_item = fake_read
mod.fail_item_runtime = fake_fail
initial = {"rarity": "普通", "socketMatch": True, "socketsCount": 6}
success = mod.craft_one_item(initial, True, True, False)
latest = {"error": "词库已改变", "errorCode": "LOCALIZATION_CHANGED"}
failed = mod.craft_one_item(initial, True, True, False)
print(json.dumps({"success": success, "failed": failed, "reads": reads, "sockets": sockets, "failures": failures}))
`)
  assert.equal(result.success, true)
  assert.equal(result.failed, false)
  assert.deepEqual(result.reads, [{ allow_unchanged_text: true }, { allow_unchanged_text: true }])
  assert.deepEqual(result.sockets, [{ rarity: '稀有', socketMatch: false, socketsCount: 4 }])
  assert.equal(result.failures[0].code, 'LOCALIZATION_CHANGED')
})

test('地图汉化解析错误不盲目补读、不当作空格且不重复使用通货', () => {
  const error = { error: '汉化解析失败', errorCode: 'LOCALIZATION_AMBIGUOUS' }
  const initial = runInitialTargetRead({ targetKind: 'atlas', category: '地图', copyResults: [1, 2, 3], parsedResults: [error, error, error] })
  assert.equal(initial.copies.length, 1)
  assert.equal(initial.result.errorCode, error.errorCode)
  assert.equal(initial.result.empty, undefined)
  const processing = runSingleTarget({ targetKind: 'atlas', category: '地图', method: 'alchemy', parsedResults: [error, error, error] })
  assert.equal(processing.copies.length, 1)
  assert.deepEqual(processing.currencies, ['alchemy'])
  assert.equal(processing.result.code, error.errorCode)
})

test('装备与地图解析结果文件持续为空时有限等待后失败', () => {
  for (const [template, end] of [[craftingTemplate, 'def fail_item_runtime('], [mapTemplate, 'def get_slot_position(']]) {
    const snippet = block(template, 'def wait_for_parse_result(', end)
    const result = runPython(`
import json, os, tempfile, types
${snippet}
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    open(item_info_file, "w").close()
    open(item_info_result_file, "w").close()
    is_running = True
    pending_parse_request_id = 1
    waits = []
    def pause(_seconds):
        waits.append(1)
        if len(waits) > 105: raise RuntimeError("空结果文件等待超过上限")
    time = types.SimpleNamespace(sleep=pause)
    result = wait_for_parse_result(1)
    print(json.dumps({"result": result, "waits": len(waits)}, ensure_ascii=False))
`)
    assert.match(result.result.error, /为空|等待超时/)
    assert.ok(result.waits <= 101)
  }
})

test('装备模板在复制到旧剪贴板内容时不写入解析请求', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = None
    pyperclip = types.SimpleNamespace(paste=lambda: "上一轮复制的物品文本")
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        return None
    parsed = read_clipboard_to_file()
    print(json.dumps({"result": parsed, "wroteRequest": os.path.exists(item_info_file)}, ensure_ascii=False))
`)
  assert.equal(result.result, false)
  assert.equal(result.wroteRequest, false)
})

test('装备模板重试在无法确认剪贴板序列变化时拒绝同文本', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = None
    parse_request_sequence = 0
    pending_parse_request_id = 0
    pyperclip = types.SimpleNamespace(paste=lambda: "上一轮复制的物品文本")
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        return None
    parsed = read_clipboard_to_file(allow_unchanged_text=True)
    print(json.dumps({"result": parsed, "wroteRequest": os.path.exists(item_info_file)}, ensure_ascii=False))
`)
  assert.equal(result.result, false)
  assert.equal(result.wroteRequest, false)
})

test('装备模板在复制到空剪贴板内容时不写入解析请求', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = None
    pyperclip = types.SimpleNamespace(paste=lambda: "")
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        return None
    parsed = read_clipboard_to_file()
    print(json.dumps({"result": parsed, "wroteRequest": os.path.exists(item_info_file)}, ensure_ascii=False))
`)
  assert.equal(result.result, false)
  assert.equal(result.wroteRequest, false)
})

test('装备与地图模板在序列号变化但内容未变时不判定复制成功', () => {
  for (const modName of ['crafting_template', 'map_rolling_template']) {
    const result = runPython(`
import json, types
import ${modName} as mod
mod.CLIPBOARD_POLL_INTERVAL_SECONDS = 0.01
mod.is_running = True
mod.require_game_foreground = lambda: True
mod.GetClipboardSequenceNumber = lambda: 42
mod.pyperclip = types.SimpleNamespace(paste=lambda: "复制前内容")
clock = {"now": 0.0}
def monotonic():
    clock["now"] += 1.0
    return clock["now"]
mod.time = types.SimpleNamespace(sleep=lambda _value: None, monotonic=monotonic)
copied = mod.wait_for_clipboard_change(41, "复制前内容", 1.0)
print(json.dumps({"copied": copied, "unchanged": copied == "__CLIPBOARD_TEXT_UNCHANGED__"}, ensure_ascii=False))
`)
    assert.ok(result.copied !== '复制前内容')
    // 装备与地图模板都区分"复制成功但文本未变化"（哨兵），不判定为复制成功
    assert.equal(result.unchanged, true)
  }
})

test('地图模板读取在全部尝试均为同文本时返回未变化且不放行', () => {
  const snippet = block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const result = runPython(`
import json, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
is_running = True
fatal_error_reason = None
calls = []
outcomes = ["unchanged", "unchanged", "unchanged", "unchanged"]
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
def wait_for_parse_result(_request_id=None): raise AssertionError("不应分发解析")
def item_matches_rolling_target(_item): return False
def rolling_target_label(): return "地图"
result = read_current_rolling_target(1, 2)
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.deepEqual(result.result, { unchanged: true })
  assert.deepEqual(result.calls, [false, false, false, false])
})

test('地图模板读取在未变化后重试拒收同文本直至取得新文本', () => {
  const snippet = block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const result = runPython(`
import json, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
is_running = True
fatal_error_reason = None
calls = []
outcomes = ["unchanged", 2]
parsed = [{"category": "地图", "mapTier": 16}]
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
def wait_for_parse_result(_request_id=None): return parsed.pop(0)
def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "地图"
result = read_current_rolling_target(1, 2)
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.category, '地图')
  assert.deepEqual(result.calls, [false, false])
})

test('地图模板读取在解析分发失败后的重试放行同文本重发', () => {
  const snippet = block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const result = runPython(`
import json, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
is_running = True
fatal_error_reason = None
calls = []
outcomes = [1, 2]
parsed = [{"error": "等待超时"}, {"category": "地图", "mapTier": 16}]
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
def wait_for_parse_result(_request_id=None): return parsed.pop(0)
def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "地图"
result = read_current_rolling_target(1, 2)
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.category, '地图')
  assert.deepEqual(result.calls, [false, true])
})

test('地图模板初始读取显式同文本放行行为保持不变', () => {
  const snippet = block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const result = runPython(`
import json, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
is_running = True
fatal_error_reason = None
calls = []
outcomes = [1]
parsed = [{"category": "地图", "mapTier": 16}]
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
def wait_for_parse_result(_request_id=None): return parsed.pop(0)
def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "地图"
result = read_current_rolling_target(1, 2, attempts=3, allow_unchanged_text=True, empty_on_copy_failure=True)
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.category, '地图')
  assert.deepEqual(result.calls, [true])
})

test('装备与地图模板在序列号变化且内容变化时判定复制成功', () => {
  for (const modName of ['crafting_template', 'map_rolling_template']) {
    const result = runPython(`
import json, types
import ${modName} as mod
mod.CLIPBOARD_POLL_INTERVAL_SECONDS = 0.01
mod.is_running = True
mod.require_game_foreground = lambda: True
mod.GetClipboardSequenceNumber = lambda: 42
mod.pyperclip = types.SimpleNamespace(paste=lambda: "新物品文本")
mod.time = types.SimpleNamespace(sleep=lambda _value: None, monotonic=lambda: 1.0)
copied = mod.wait_for_clipboard_change(41, "旧物品文本", 1.0)
print(json.dumps({"copied": copied}, ensure_ascii=False))
`)
    assert.equal(result.copied, '新物品文本')
  }
})

test('装备与地图模板在重试允许同文本时序列号变化即判复制成功', () => {
  for (const modName of ['crafting_template', 'map_rolling_template']) {
    const result = runPython(`
import json, types
import ${modName} as mod
mod.CLIPBOARD_POLL_INTERVAL_SECONDS = 0.01
mod.is_running = True
mod.require_game_foreground = lambda: True
mod.GetClipboardSequenceNumber = lambda: 42
mod.pyperclip = types.SimpleNamespace(paste=lambda: "复制前内容")
mod.time = types.SimpleNamespace(sleep=lambda _value: None, monotonic=lambda: 1.0)
copied = mod.wait_for_clipboard_change(41, "复制前内容", 1.0, allow_unchanged_text=True)
print(json.dumps({"copied": copied}, ensure_ascii=False))
`)
    assert.equal(result.copied, '复制前内容')
  }
})

test('装备与地图模板在没有序列号证据时拒绝同文本重试', () => {
  for (const modName of ['crafting_template', 'map_rolling_template']) {
    const result = runPython(`
import json, types
import ${modName} as mod
mod.CLIPBOARD_POLL_INTERVAL_SECONDS = 0.01
mod.is_running = True
mod.GetClipboardSequenceNumber = None
mod.pyperclip = types.SimpleNamespace(paste=lambda: "复制前内容")
clock = {"now": 0.0}
def monotonic():
    clock["now"] += 1.0
    return clock["now"]
mod.time = types.SimpleNamespace(sleep=lambda _value: None, monotonic=monotonic)
copied = mod.wait_for_clipboard_change(None, "复制前内容", 1.0, allow_unchanged_text=True)
print(json.dumps({"copied": copied}, ensure_ascii=False))
`)
    assert.equal(result.copied, false)
  }
})

test('装备模板读取在全部尝试均为同文本时返回未变化且不放行', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
calls = []
outcomes = ["unchanged", "unchanged", "unchanged", "unchanged"]
def fake_copy(allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
def fake_wait(_request_id=None):
    raise AssertionError("不应分发解析")
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = fake_wait
result = mod.read_current_item()
print(json.dumps({"result": result, "calls": calls, "fatal": mod.fatal_error_reason}, ensure_ascii=False))
`)
  assert.deepEqual(result.result, { unchanged: true })
  assert.deepEqual(result.calls, [false, false, false, false])
  assert.equal(result.fatal, null)
})

test('装备模板读取在未变化后重试拒收同文本直至取得新文本', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
calls = []
outcomes = ["unchanged", 2]
parsed = [{"rarity": "魔法", "affixMatch": True}]
def fake_copy(allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: parsed.pop(0)
result = mod.read_current_item()
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.rarity, '魔法')
  assert.deepEqual(result.calls, [false, false])
})

test('装备模板读取在解析分发失败后的重试放行同文本重发', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
calls = []
outcomes = [1, 2]
parsed = [{"error": "等待超时"}, {"rarity": "魔法"}]
def fake_copy(allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: parsed.pop(0)
result = mod.read_current_item()
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.rarity, '魔法')
  assert.deepEqual(result.calls, [false, true])
})

test('装备模板显式同文本放行的首次尝试行为保持不变', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
calls = []
outcomes = [1]
parsed = [{"rarity": "普通", "socketsCount": 3}]
def fake_copy(allow_unchanged_text=False, **_kwargs):
    calls.append(bool(allow_unchanged_text))
    return outcomes.pop(0)
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: parsed.pop(0)
result = mod.read_current_item(allow_unchanged_text=True)
print(json.dumps({"result": result, "calls": calls}, ensure_ascii=False))
`)
  assert.equal(result.result.socketsCount, 3)
  assert.deepEqual(result.calls, [true])
})

test('装备模板通货后读取命中历史文本时退避复核并接受稳定文本', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.0
seen_item_texts = {"旧状态文本": True}
is_running = True
parse_request_sequence = 0
pending_parse_request_id = None
sleeps = []
time = types.SimpleNamespace(sleep=lambda _v: sleeps.append(1))
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = lambda: 7
    pyperclip = types.SimpleNamespace(paste=lambda: "旧状态文本")
    copies = []
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        copies.append(_before_text)
        return "旧状态文本"
    request_id = read_clipboard_to_file(verify_freshness=True)
    with open(item_info_file, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    print(json.dumps({"requestId": request_id, "clipboard": request["clipboard"], "copies": len(copies), "sleeps": len(sleeps), "stillSeen": "旧状态文本" in seen_item_texts}, ensure_ascii=False))
`)
  assert.equal(result.requestId, 1)
  assert.equal(result.clipboard, '旧状态文本')
  assert.equal(result.copies, 2)
  assert.equal(result.sleeps, 1)
  assert.equal(result.stillSeen, true)
})

test('装备模板可疑文本复核到较新结果时取新者', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.0
seen_item_texts = {"旧状态文本": True}
is_running = True
parse_request_sequence = 0
pending_parse_request_id = None
time = types.SimpleNamespace(sleep=lambda _v: None)
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = lambda: 7
    pyperclip = types.SimpleNamespace(paste=lambda: "旧状态文本")
    copies = []
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        copies.append(_before_text)
        return "旧状态文本" if len(copies) == 1 else "较新状态文本"
    request_id = read_clipboard_to_file(verify_freshness=True)
    with open(item_info_file, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    print(json.dumps({"requestId": request_id, "clipboard": request["clipboard"], "copies": len(copies)}, ensure_ascii=False))
`)
  assert.equal(result.requestId, 1)
  assert.equal(result.clipboard, '较新状态文本')
  assert.equal(result.copies, 2)
})

test('装备模板未变化退避复核仍不变才按无新信息处理', () => {
  const snippet = block(craftingTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const unchanged = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.0
seen_item_texts = {}
is_running = True
sleeps = []
time = types.SimpleNamespace(sleep=lambda _v: sleeps.append(1))
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = lambda: 7
    pyperclip = types.SimpleNamespace(paste=lambda: "复制前内容")
    copies = []
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        copies.append(1)
        return CLIPBOARD_TEXT_UNCHANGED
    parsed = read_clipboard_to_file(verify_freshness=True)
    print(json.dumps({"result": parsed, "copies": len(copies), "sleeps": len(sleeps), "wroteRequest": os.path.exists(item_info_file)}, ensure_ascii=False))
`)
  assert.equal(unchanged.result, 'unchanged')
  assert.equal(unchanged.copies, 2)
  assert.equal(unchanged.sleeps, 1)
  assert.equal(unchanged.wroteRequest, false)

  const fresh = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.0
seen_item_texts = {}
is_running = True
parse_request_sequence = 0
pending_parse_request_id = None
time = types.SimpleNamespace(sleep=lambda _v: None)
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = lambda: 7
    pyperclip = types.SimpleNamespace(paste=lambda: "复制前内容")
    copies = []
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        copies.append(1)
        return CLIPBOARD_TEXT_UNCHANGED if len(copies) == 1 else "新状态文本"
    request_id = read_clipboard_to_file(verify_freshness=True)
    with open(item_info_file, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    print(json.dumps({"requestId": request_id, "clipboard": request["clipboard"], "copies": len(copies)}, ensure_ascii=False))
`)
  assert.equal(fresh.requestId, 1)
  assert.equal(fresh.clipboard, '新状态文本')
  assert.equal(fresh.copies, 2)
})

test('装备读取按调用语义传递新鲜度验证开关', () => {
  const result = runPython(`
import json
import crafting_template as mod
mod.crafting_options["affix"]["enabled"] = False
mod.crafting_options["eldritch"]["enabled"] = False
mod.is_running = True
mod.fatal_error_reason = None
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
calls = []
def fake_copy(allow_unchanged_text=False, **_kwargs):
    calls.append([bool(allow_unchanged_text), _kwargs.get("verify_freshness")])
    return 1
mod.read_clipboard_to_file = fake_copy
mod.wait_for_parse_result = lambda _request_id=None: {"rarity": "普通"}
mod.read_current_item()
mod.read_current_item(allow_unchanged_text=True)
print(json.dumps(calls))
`)
  assert.deepEqual(result, [[false, true], [true, false]])
})

test('地图模板通货后读取命中历史文本时退避复核到较新结果', () => {
  const snippet = block(mapTemplate, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
  const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.0
seen_item_texts = {"旧状态文本": True}
is_running = True
parse_request_sequence = 0
pending_parse_request_id = None
time = types.SimpleNamespace(sleep=lambda _v: None)
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    GetClipboardSequenceNumber = lambda: 7
    pyperclip = types.SimpleNamespace(paste=lambda: "旧状态文本")
    copies = []
    def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
        copies.append(_before_text)
        return "旧状态文本" if len(copies) == 1 else "较新状态文本"
    request_id = read_clipboard_to_file(verify_freshness=True)
    with open(item_info_file, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    print(json.dumps({"requestId": request_id, "clipboard": request["clipboard"], "copies": len(copies)}, ensure_ascii=False))
`)
  assert.equal(result.requestId, 1)
  assert.equal(result.clipboard, '较新状态文本')
  assert.equal(result.copies, 2)
})

test('地图洗练读取按调用语义传递新鲜度验证开关', () => {
  const snippet = block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const result = runPython(`
import json, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
is_running = True
fatal_error_reason = None
calls = []
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    calls.append([bool(allow_unchanged_text), _kwargs.get("verify_freshness")])
    return 1
def wait_for_parse_result(_request_id=None): return {"category": "地图", "mapTier": 16}
def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "地图"
read_current_rolling_target(1, 2)
read_current_rolling_target(1, 2, allow_unchanged_text=True, empty_on_copy_failure=True)
print(json.dumps(calls))
`)
  assert.deepEqual(result, [[false, true], [true, false]])
})

test('装备与地图模板requestId不匹配的等待最终超时返回失败', () => {
  for (const [template, end] of [[craftingTemplate, 'def fail_item_runtime('], [mapTemplate, 'def get_slot_position(']]) {
    const waitBlock = block(template, 'def wait_for_parse_result(', end)
    const result = runPython(`
import json, os, tempfile, types
${waitBlock}
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    with open(item_info_file, "w", encoding="utf-8") as handle:
        json.dump({"clipboard": "current", "requestId": 2}, handle)
    with open(item_info_result_file, "w", encoding="utf-8") as handle:
        json.dump({"category": "旧结果", "requestId": 1}, handle)
    is_running = True
    pending_parse_request_id = 2
    time = types.SimpleNamespace(sleep=lambda _v: None)
    print(json.dumps(wait_for_parse_result(), ensure_ascii=False))
`)
    assert.ok(result.error && result.error.includes('等待超时'))
  }
})

test('装备与地图模板写入复制确认时捕获的同一份文本快照', () => {
  for (const template of [craftingTemplate, mapTemplate]) {
    const snippet = block(template, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
    const result = runPython(`
import json, os, tempfile, types
${snippet}
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    parse_request_sequence = 0
    pending_parse_request_id = None
    GetClipboardSequenceNumber = lambda: 10
    pastes = []
    def paste():
        pastes.append(len(pastes) + 1)
        return "复制前内容" if len(pastes) == 1 else "确认后被其他程序覆盖"
    pyperclip = types.SimpleNamespace(paste=paste)
    def send_copy_command(_before_seq=None, _before_text="", *_args, **_kwargs):
        return "本轮确认快照"
    request_id = read_clipboard_to_file()
    with open(item_info_file, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    print(json.dumps({"requestId": request_id, "request": request, "pasteCalls": len(pastes)}, ensure_ascii=False))
`)
    assert.equal(result.requestId, 1)
    assert.equal(result.request.clipboard, '本轮确认快照')
    assert.equal(result.request.requestId, 1)
    assert.equal(result.pasteCalls, 1)
  }
})

test('装备与地图模板等待固定时长后单次确认剪贴板快照', () => {
  for (const modName of ['crafting_template', 'map_rolling_template']) {
    const result = runPython(`
import json, types
import ${modName} as mod
state = {"sequence": 10, "text": "上一轮物品", "sleeps": 0}
mod.GetClipboardSequenceNumber = lambda: state["sequence"]
mod.pyperclip = types.SimpleNamespace(paste=lambda: state["text"])
class Controller:
    def press(self, _key): pass
    def release(self, _key): pass
mod.keyboard_controller = Controller()
mod.Key = types.SimpleNamespace(ctrl="ctrl")
def sleep(_value):
    state["sleeps"] += 1
    if state["sleeps"] == 5:
        state["sequence"] = 11
        state["text"] = "本轮物品"
clock = {"now": 0.0}
def monotonic():
    clock["now"] += 0.01
    return clock["now"]
mod.time = types.SimpleNamespace(sleep=sleep, monotonic=monotonic)
mod.is_running = True
mod.MODIFIER_SETTLE_SECONDS = 0.0
mod.KEY_HOLD_SECONDS = 0.0
mod.RELEASE_SETTLE_SECONDS = 0.0
mod.CLIPBOARD_RESPONSE_MIN_SECONDS = 1.0
mod.require_game_foreground = lambda: True
copied = mod.send_copy_command(10, "上一轮物品")
print(json.dumps({"copied": copied, "sequence": state["sequence"]}, ensure_ascii=False))
`)
    assert.equal(result.copied, '本轮物品')
    assert.equal(result.sequence, 11)
  }
})

for (const [name, template, end] of [
  ['装备', craftingTemplate, 'def fail_item_preparation('],
  ['地图和海图', mapTemplate, 'def get_slot_position(']
]) {
  test(`${name}模板接受等待开始前已经返回的当前解析结果`, () => {
    const waitBlock = block(template, 'def wait_for_parse_result(', end)
    const result = runPython(`
import json, os, tempfile, types
${waitBlock}
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    with open(item_info_file, "w", encoding="utf-8") as handle:
        json.dump({"clipboard": "item", "requestId": 1}, handle)
    with open(item_info_result_file, "w", encoding="utf-8") as handle:
        json.dump({"category": "地图", "requestId": 1}, handle)
    is_running = True
    pending_parse_request_id = 1
    time = types.SimpleNamespace(sleep=lambda _value: None)
    print(json.dumps(wait_for_parse_result(), ensure_ascii=False))
`)
    assert.equal(result.category, '地图')
    assert.equal(result.requestId, 1)
  })

  test(`${name}模板忽略陈旧响应并等待当前请求`, () => {
    const waitBlock = block(template, 'def wait_for_parse_result(', end)
    const result = runPython(`
import json, os, tempfile, types
${waitBlock}
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    with open(item_info_file, "w", encoding="utf-8") as handle:
        json.dump({"clipboard": "current", "requestId": 2}, handle)
    with open(item_info_result_file, "w", encoding="utf-8") as handle:
        json.dump({"category": "旧结果", "requestId": 1}, handle)
    is_running = True
    pending_parse_request_id = 2
    sleep_calls = 0
    def advance(_value):
        global sleep_calls
        if sleep_calls == 0:
            with open(item_info_result_file, "w", encoding="utf-8") as handle:
                json.dump({"category": "当前结果", "requestId": 2}, handle)
        sleep_calls += 1
    time = types.SimpleNamespace(sleep=advance)
    print(json.dumps(wait_for_parse_result(), ensure_ascii=False))
`)
    assert.equal(result.category, '当前结果')
    assert.equal(result.requestId, 2)
  })
}

test('地图和海图单张处理失败后停止且不移动到第二格', () => {
  const startBlock = block(mapTemplate, 'def rolling_item_level_label(', 'def completed_map_result(') + block(mapTemplate, 'def start_map_rolling():', 'def process_single_map(')
  const result = runPython(`
import json, types
${startBlock}
events = []
grid_config = {"startX": 0, "startY": 0, "offsetX": 1, "offsetY": 1, "rows": 2, "cols": 1, "emptySlotThreshold": 2}
map_config = {"targetKind": "atlas"}
recovery_config = {}
current_recovery_checkpoint = None
fatal_error_reason = None
GetClipboardSequenceNumber = None
keyboard = types.SimpleNamespace(GlobalHotKeys=lambda _mapping: types.SimpleNamespace(start=lambda: None))
pyperclip = types.SimpleNamespace(paste=lambda: "地图")
time = types.SimpleNamespace(sleep=lambda _value: None)
def is_game_foreground(): return True
def select_currency_stash_tab(_mode): return True
def preflight_required_currencies(): return True
def move_mouse(x, y): events.append(["move", x, y]); return True
def get_slot_position(col, row): return col, row
def read_clipboard_to_file(): return 1
def wait_for_parse_result(_request_id=None): return {"category": "地图", "name": "测试", "mapTier": 16}
def read_current_rolling_target(*_args, **_kwargs): return {"category": "地图", "name": "测试", "mapTier": 16}
def process_single_map(_result, _x, _y): events.append(["process"]); return {"status": "failed", "reason": "解析超时"}
def count_affix_stats(_result): return {}, {}
def update_map_stats(*_args): events.append(["stats"])
def update_map_recovery_checkpoint(*_args): events.append(["checkpoint"])
def release_all_keys(): events.append(["release"])
def play_success_sound(): events.append(["success"])
def play_error_sound(): events.append(["error"])
def fail_map_runtime(reason, _code="MAP_PROCESSING_FAILED"):
    global fatal_error_reason, is_running
    fatal_error_reason = reason
    is_running = False
    events.append(["release"])
    return False
start_map_rolling()
print(json.dumps({"events": events, "reason": fatal_error_reason}, ensure_ascii=False))
`)
  assert.equal(result.events.filter(([event]) => event === 'process').length, 1)
  assert.deepEqual(result.events.filter(([event]) => event === 'move'), [['move', 0, 0]])
  assert.equal(result.reason, '解析超时')
})

test('地图恢复从检查点失败格继续并仅提交该格一次统计', () => {
  const startBlock = block(mapTemplate, 'def rolling_item_level_label(', 'def completed_map_result(') + block(mapTemplate, 'def start_map_rolling():', 'def process_single_map(')
  const result = runPython(`
import json, types
${startBlock}
events = []
grid_config = {"startX": 0, "startY": 0, "offsetX": 1, "offsetY": 1, "rows": 2, "cols": 3, "emptySlotThreshold": 1}
map_config = {"targetKind": "atlas"}
recovery_config = {
  "targetKind": "atlas", "col": 1, "row": 1,
  "processedCount": 4, "qualifiedCount": 3,
  "blacklistStats": {"反射": 2}, "whitelistStats": {"额外怪物": 1}
}
current_recovery_checkpoint = None
fatal_error_reason = None
GetClipboardSequenceNumber = None
keyboard = types.SimpleNamespace(GlobalHotKeys=lambda _mapping: types.SimpleNamespace(start=lambda: None))
time = types.SimpleNamespace(sleep=lambda _value: None)
def is_game_foreground(): return True
def select_currency_stash_tab(_mode): return True
def preflight_required_currencies(): return True
def move_mouse(x, y): events.append(["move", x, y]); return True
def get_slot_position(col, row): return col, row
reads = 0
def read_current_rolling_target(*_args, **_kwargs):
    global reads
    reads += 1
    return {"category": "地图", "name": "恢复地图", "mapTier": 16} if reads == 1 else {"empty": True}
def process_single_map(_result, _x, _y): events.append(["process"]); return {"status": "completed-qualified", "qualified": True}
def count_affix_stats(_result): return {"不能回复": 1}, {"怪物群": 2}
def update_map_stats(*args): events.append(["stats", *args])
def update_map_recovery_checkpoint(*args): events.append(["checkpoint", *args])
def release_all_keys(): pass
def play_success_sound(): pass
start_map_rolling()
print(json.dumps(events, ensure_ascii=False))
`)

  assert.deepEqual(result.filter(([event]) => event === 'move')[0], ['move', 1, 1])
  assert.equal(result.filter(([event]) => event === 'process').length, 1)
  const stats = result.find(([event]) => event === 'stats')
  assert.deepEqual(stats.slice(1, 3), [5, 4])
  assert.deepEqual(stats[3], { 反射: 2, 不能回复: 1 })
  assert.deepEqual(stats[4], { 额外怪物: 1, 怪物群: 2 })
  const checkpoints = result.filter(([event]) => event === 'checkpoint')
  assert.deepEqual(checkpoints[0].slice(1, 5), [1, 1, 4, 3])
  assert.deepEqual(checkpoints[1].slice(1, 5), [2, 0, 5, 4])
})

function runSingleTarget({ method, targetKind, category, parsedResults }) {
  const helperBlock = block(mapTemplate, 'def completed_map_result(', 'def start_map_rolling():')
  const processBlock = block(mapTemplate, 'def process_single_map(', 'def read_and_parse(')
  return runPython(`
import json
${helperBlock}
${processBlock}
map_config = {"method": "${method}", "targetKind": "${targetKind}", "autoStash": False, "exalted": {"enabled": False}, "vaal": {"enabled": False}}
is_running = True
fatal_error_reason = None
CURRENCY_NAMES = {"alchemy": "点金石", "chaos": "混沌石", "scouring": "重铸石", "wisdom": "知识卷轴", "vaal": "瓦尔宝珠"}
currencies = []
copies = []
results = ${JSON.stringify(parsedResults).replaceAll('true', 'True').replaceAll('false', 'False')}
def item_matches_rolling_target(item): return item.get("category") == "${category}"
def rolling_target_label(): return "目标"
def rolling_item_level_label(_item): return "等级"
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs): copies.append(len(copies) + 1); return len(copies)
def wait_for_parse_result(_request_id=None): return results.pop(0)
def apply_currency(currency, _x, _y): currencies.append(currency); return True
def fill_rare_map_affixes(result, _x, _y): return {"ok": True, "result": result}
def check_map_base(item): return bool(item.get("match"))
def check_map_mods(_item): return True
def stash_item(_x, _y): return True
result = process_single_map({"category": "${category}", "rarity": "${method === 'chaos' ? '稀有' : '普通'}", "match": False}, 1, 2)
print(json.dumps({"result": result, "currencies": currencies, "copies": copies}, ensure_ascii=False))
`)
}

function runInitialTargetRead({ targetKind, category, copyResults, parsedResults }) {
  const helperBlock = block(mapTemplate, 'def completed_map_result(', 'def start_map_rolling():')
  return runPython(`
import json
${helperBlock}
map_config = {"targetKind": "${targetKind}"}
is_running = True
fatal_error_reason = None
current_recovery_checkpoint = None
copies = []
copy_results = ${JSON.stringify(copyResults).replaceAll('true', 'True').replaceAll('false', 'False')}
parsed_results = ${JSON.stringify(parsedResults).replaceAll('true', 'True').replaceAll('false', 'False')}
def read_and_parse(_x, _y, allow_unchanged_text=False, **_kwargs):
    copies.append(bool(allow_unchanged_text))
    return copy_results.pop(0)
def wait_for_parse_result(_request_id=None): return parsed_results.pop(0)
def item_matches_rolling_target(item): return item.get("category") == "${category}"
def rolling_target_label(): return "${category}"
result = read_current_rolling_target(10, 20, attempts=3, allow_unchanged_text=True, empty_on_copy_failure=True)
print(json.dumps({"result": result, "copies": copies}, ensure_ascii=False))
`)
}

for (const [targetKind, category] of [['atlas', '地图'], ['chart', '海图']]) {
  test(`${category}初始读取在前两次解析失败后由第三次恢复`, () => {
    const outcome = runInitialTargetRead({
      targetKind,
      category,
      copyResults: [1, 2, 3],
      parsedResults: [{ error: '复制结果等待超时' }, { error: '解析失败' }, { category }]
    })
    assert.equal(outcome.result.category, category)
    assert.equal(outcome.copies.length, 3)
    assert.deepEqual(outcome.copies, [true, true, true])
  })
}

test('地图初始读取三次均无法复制时才作为空格候选', () => {
  const outcome = runInitialTargetRead({
    targetKind: 'atlas',
    category: '地图',
    copyResults: [false, false, false],
    parsedResults: []
  })
  assert.deepEqual(outcome.result, { empty: true })
  assert.equal(outcome.copies.length, 3)
})

for (const [targetKind, category] of [['atlas', '地图'], ['chart', '海图']]) {
  test(`点金模式在${category}前两次解析失败后第三次恢复，不重复使用通货`, () => {
    const outcome = runSingleTarget({
      method: 'alchemy',
      targetKind,
      category,
      parsedResults: [
        { error: '等待超时' },
        { error: '等待超时' },
        { category, rarity: '稀有', match: true }
      ]
    })
    assert.deepEqual(outcome.currencies, ['alchemy'])
    assert.equal(outcome.copies.length, 3)
    assert.equal(outcome.result.status, 'completed-qualified')
  })

  test(`点金模式在${category}四次解析均失败后停留当前格且不重复使用通货`, () => {
    const outcome = runSingleTarget({
      method: 'alchemy',
      targetKind,
      category,
      parsedResults: [
        { error: '等待超时' },
        { error: '等待超时' },
        { error: '等待超时' },
        { error: '等待超时' }
      ]
    })
    assert.deepEqual(outcome.currencies, ['alchemy'])
    assert.equal(outcome.copies.length, 4)
    assert.equal(outcome.result.status, 'failed')
    assert.match(outcome.result.reason, /等待超时/)
  })
}

test('混沌模式在地图未达标时继续当前格直至达标', () => {
  const outcome = runSingleTarget({
    method: 'chaos',
    targetKind: 'atlas',
    category: '地图',
    parsedResults: [{ category: '地图', rarity: '稀有', match: true }]
  })
  assert.deepEqual(outcome.currencies, ['chaos'])
  assert.equal(outcome.copies.length, 1)
  assert.equal(outcome.result.status, 'completed-qualified')
})


test('装备与地图模板通货点击后稳定等待，并在复核取得新文本时单调上调生效等待', () => {
  for (const [label, template, applyEnd, applyCall] of [
    ['items', craftingTemplate, 'def move_mouse(', 'apply_currency("alteration")'],
    ['map', mapTemplate, 'def send_copy_command(', 'apply_currency("alteration", 10, 20)']
  ]) {
    const settleBlock = block(template, 'def current_post_currency_settle_seconds(', applyEnd)
    const readBlock = block(template, 'def read_clipboard_to_file(', 'def wait_for_parse_result(')
    const result = runPython(`
import json, os, tempfile, types
POST_CURRENCY_SETTLE_MIN_SECONDS = 0.08
POST_CURRENCY_SETTLE_MAX_SECONDS = 0.20
POST_CURRENCY_SETTLE_STEP_SECONDS = 0.03
ACTION_RETRY_BACKOFF_SECONDS = 0.12
_post_currency_settle_seconds = None
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
mouse_move_delay = 0.04
is_running = True
parse_request_sequence = 0
pending_parse_request_id = None
item_position = {"x": 10, "y": 20}
CURRENCY_NAMES = {"alteration": "改造石"}
sleeps = []
time = types.SimpleNamespace(sleep=lambda s: sleeps.append(round(float(s), 4)))
def emit_crafting_operation(*_a, **_kw): pass
def record_currency_usage(_c): return True
def release_shift_if_held(): pass
def right_click_currency(_c): return True
def move_mouse(_x, _y): return True
def click_mouse(_b): return True
${settleBlock}
${readBlock}
STALE_COPY_BACKOFF_SECONDS = 0.2
seen_item_texts = {"旧状态": True}
GetClipboardSequenceNumber = lambda: 9
pyperclip = types.SimpleNamespace(paste=lambda: "旧状态")
copies = []
def send_copy_command(_before_seq=None, _before_text="", allow_unchanged_text=False):
    copies.append(allow_unchanged_text)
    return "旧状态" if len(copies) == 1 else "新状态"
with tempfile.TemporaryDirectory() as directory:
    item_info_file = os.path.join(directory, "item.json")
    item_info_result_file = os.path.join(directory, "result.json")
    initial_settle = current_post_currency_settle_seconds()
    ok = ${applyCall}
    first_apply_sleeps = list(sleeps)
    req_id = read_clipboard_to_file(allow_unchanged_text=True, verify_freshness=True)
    with open(item_info_file, "r", encoding="utf-8") as handle:
        dispatched = json.load(handle)
    bumped_settle = current_post_currency_settle_seconds()
    for _ in range(10):
        record_stale_copy_recheck_update()
    capped_settle = current_post_currency_settle_seconds()
    print(json.dumps({
        "ok": ok,
        "initialSettle": initial_settle,
        "firstApplySleeps": first_apply_sleeps,
        "reqId": req_id,
        "clipboard": dispatched["clipboard"],
        "bumpedSettle": bumped_settle,
        "cappedSettle": capped_settle
    }, ensure_ascii=False))
`)
    assert.equal(result.ok, true, label)
    assert.equal(result.initialSettle, 0.08, label)
    assert.deepEqual(result.firstApplySleeps, [0.08], label)
    assert.equal(result.reqId, 1, label)
    assert.equal(result.clipboard, '新状态', `${label} 命中历史旧文本复核后应采用较新文本`)
    assert.equal(result.bumpedSettle, 0.11, label)
    assert.equal(result.cappedSettle, 0.2, label)
  }
})

test('插槽与古灵制作允许合法同文本但仍执行新鲜度复核，且操作连续失败会退避并安全停止', () => {
  const runtimeConfig = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: {
      alteration: { x: 1, y: 1 },
      transmutation: { x: 2, y: 2 },
      scouring: { x: 3, y: 3 },
      jewellers: { x: 4, y: 4 },
      fusing: { x: 5, y: 5 },
      chromic: { x: 6, y: 6 },
      'lesser-eldritch-ember': { x: 7, y: 7 }
    },
    operationDelayMs: 40,
    fixedTiming: {},
    itemPosition: { x: 100, y: 100 },
    preset: {
      checkInitialItem: false,
      moduleTwo: {
        enabled: true,
        mode: 'alteration',
        affixGroups: [{ id: 'g1', name: 'G1', enabled: true, requiredAffixes: ['生命'], selectedAffixes: [], selectedCount: 0 }]
      },
      moduleThree: {
        enabled: true,
        socket: { enabled: true, count: 6 },
        link: { enabled: true, count: 5 },
        color: { enabled: true, red: 2, green: 2, blue: 1 }
      },
      moduleEldritch: {
        enabled: true,
        currency: 'lesser-eldritch-ember',
        targets: [{ id: 'e1', name: 'T1', text: '测试' }]
      }
    },
    filePaths: { itemInfoFile: 'item.txt', itemInfoResultFile: 'result.json' }
  })

  assert.match(craftingTemplate, /def craft_socket_count[\s\S]*wait_after_currency_apply[\s\S]*read_current_item\(allow_unchanged_text=True, verify_freshness=True\)/)
  assert.match(craftingTemplate, /def craft_links[\s\S]*wait_after_currency_apply[\s\S]*read_current_item\(allow_unchanged_text=True, verify_freshness=True\)/)
  assert.match(craftingTemplate, /def craft_colors[\s\S]*wait_after_currency_apply[\s\S]*read_current_item\(allow_unchanged_text=True, verify_freshness=True\)/)
  assert.match(craftingTemplate, /def craft_eldritch_implicits[\s\S]*read_current_item\(allow_unchanged_text=True, verify_freshness=True\)/)

  const affixFailureRun = runPython(`
import json
import crafting_template as mod
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
mod.is_running = True
mod.MAX_CONSECUTIVE_ACTION_FAILURES = 5
retries = []
failures = []
mod.wait_before_action_retry = lambda: retries.append(1)
mod.apply_currency = lambda _c: False
def fake_fail(reason, code="ERR", **_kwargs):
    failures.append({"reason": reason, "code": code})
    mod.is_running = False
    return False
mod.fail_item_runtime = fake_fail
ok = mod.craft_affixes({"rarity": "魔法", "affixMatch": False})
print(json.dumps({"ok": ok, "retries": len(retries), "failures": failures}, ensure_ascii=False))
`)
  assert.equal(affixFailureRun.ok, false)
  assert.equal(affixFailureRun.retries, 4)
  assert.equal(affixFailureRun.failures.length, 1)
  assert.equal(affixFailureRun.failures[0].code, 'ACTION_RETRY_LIMIT_EXCEEDED')

  const socketFailureRun = runPython(`
import json
import crafting_template as mod
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
mod.is_running = True
mod.MAX_CONSECUTIVE_ACTION_FAILURES = 5
retries = []
failures = []
mod.wait_before_action_retry = lambda: retries.append(1)
mod.right_click_currency = lambda _c: False
mod.left_click_item = lambda: True
def fake_fail(reason, code="ERR", **_kwargs):
    failures.append({"reason": reason, "code": code})
    mod.is_running = False
    return False
mod.fail_item_runtime = fake_fail
ok = mod.craft_colors(2, 2, 1)
print(json.dumps({"ok": ok, "retries": len(retries), "failures": failures}, ensure_ascii=False))
`)
  assert.equal(socketFailureRun.ok, false)
  assert.equal(socketFailureRun.retries, 4)
  assert.equal(socketFailureRun.failures.length, 1)
  assert.equal(socketFailureRun.failures[0].code, 'ACTION_RETRY_LIMIT_EXCEEDED')
})


test('地图制作加固：瓦尔后未变化停止、存仓失败退避重试并拦截、鼠标落点偏差校验', () => {
  const helperBlock = block(mapTemplate, 'def rolling_target_label(', 'def read_current_rolling_target(')
  const processBlock = block(mapTemplate, 'def _explicit_affix_count(', 'def read_and_parse(')
  const vaalAndStashResult = runPython(`
import json
${helperBlock}
${processBlock}
is_running = True
fatal_error_reason = ""
def check_map_base(_item): return True
def check_map_mods(_item): return True

# 1. 瓦尔后 unchanged 必须安全停止，不能落入合格存仓
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": True}}
stashed = []
def stash_item(_x, _y): stashed.append(1); return True
def apply_currency_and_read(currency, _x, _y):
    assert currency == "vaal"
    return {"unchanged": True}
vaal_unchanged = process_single_map({"category": "地图", "rarity": "稀有"}, 10, 20)

# 2. 自动存仓明确返回 False 时停在当前格
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": False}}
def stash_item(_x, _y): return False
stash_failed = process_single_map({"category": "地图", "rarity": "稀有"}, 10, 20)

print(json.dumps({
    "vaalUnchanged": vaal_unchanged,
    "stashedOnVaalUnchanged": len(stashed),
    "stashFailed": stash_failed
}, ensure_ascii=False))
`)
  assert.equal(vaalAndStashResult.vaalUnchanged.status, 'failed')
  assert.equal(vaalAndStashResult.vaalUnchanged.code, 'MAP_VAAL_READ_FAILED')
  assert.equal(vaalAndStashResult.stashedOnVaalUnchanged, 0)
  assert.equal(vaalAndStashResult.stashFailed.status, 'failed')
  assert.equal(vaalAndStashResult.stashFailed.code, 'MAP_STASH_FAILED')

  const stashBlock = block(mapTemplate, 'def stash_item(x, y):', 'def update_map_stats(')
  const stashRetryResult = runPython(`
import json, types
${stashBlock}
is_running = True
STASH_SETTLE_SECONDS = 0.01
MODIFIER_SETTLE_SECONDS = 0.01
RELEASE_SETTLE_SECONDS = 0.01
STALE_COPY_BACKOFF_SECONDS = 0.2
Key = types.SimpleNamespace(ctrl="ctrl")
class Keyboard:
    def press(self, _k): pass
    def release(self, _k): pass
keyboard_controller = Keyboard()
GetClipboardSequenceNumber = lambda: 1
pyperclip = types.SimpleNamespace(paste=lambda: "")
def move_mouse(_x, _y): return True
def require_game_foreground(): return True
clicks = []
def click_mouse(btn): clicks.append(btn); return True
sleeps = []
time = types.SimpleNamespace(sleep=lambda s: sleeps.append(round(float(s), 4)))
# 首次检查仍存在 -> 退避复核仍存在 -> 第 2 次 Ctrl+Click 后格子变空
copy_outcomes = ["地图文本", "地图文本", False]
def send_copy_command(*_args, **_kwargs): return copy_outcomes.pop(0)
ok_retry = stash_item(10, 20)

# 两次都存不进去 -> 返回 False
clicks_fail = []
def click_mouse(btn): clicks_fail.append(btn); return True
def send_copy_command(*_args, **_kwargs): return "地图文本"
ok_fail = stash_item(10, 20)
print(json.dumps({"okRetry": ok_retry, "retryClicks": len(clicks), "okFail": ok_fail, "failClicks": len(clicks_fail)}, ensure_ascii=False))
`)
  assert.equal(stashRetryResult.okRetry, true)
  assert.equal(stashRetryResult.retryClicks, 2)
  assert.equal(stashRetryResult.okFail, false)
  assert.equal(stashRetryResult.failClicks, 2)

  const moveBlock = block(mapTemplate, 'def move_mouse(', 'def click_mouse(')
  const moveCheckResult = runPython(`
import json, types
${moveBlock}
use_windows_api = True
dpi_scale_factor = 1.0
mouse_move_delay = 0.0
time = types.SimpleNamespace(sleep=lambda _s: None)
def require_game_foreground(): return True
def set_cursor_pos_windows_api(_x, _y): return True
actual = [(100, 200), (120, 200)]
def get_cursor_pos_windows_api(): return actual.pop(0)
ok_aligned = move_mouse(100, 200)
ok_drifted = move_mouse(100, 200)
print(json.dumps({"aligned": ok_aligned, "drifted": ok_drifted}))
`)
  assert.equal(moveCheckResult.aligned, true)
  assert.equal(moveCheckResult.drifted, false)
})

test('装备全模式通货耗尽智能停止：词缀改造点金混沌、插槽孔连色、古灵隐式、精华制作与鉴定卷轴', () => {
  const common = {
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: {
      wisdom: { x: 1, y: 1 },
      alteration: { x: 2, y: 2 },
      augmentation: { x: 3, y: 3 },
      regal: { x: 4, y: 4 },
      scouring: { x: 5, y: 5 },
      transmutation: { x: 6, y: 6 },
      alchemy: { x: 7, y: 7 },
      chaos: { x: 9, y: 9 },
      jewellers: { x: 10, y: 10 },
      fusing: { x: 11, y: 11 },
      chromic: { x: 12, y: 12 },
      'lesser-eldritch-ember': { x: 13, y: 13 }
    },
    operationDelayMs: 40,
    fixedTiming: {},
    itemPosition: { x: 100, y: 100 },
    actionPosition: { x: 200, y: 200 },
    filePaths: { itemInfoFile: 'item.txt', itemInfoResultFile: 'result.json' }
  }
  const makeCfg = (preset, craftingKind = 'general') => buildCraftingRuntimeConfig({ ...common, craftingKind, preset })

  const altCfg = makeCfg({
    checkInitialItem: false,
    moduleTwo: { enabled: true, mode: 'alteration', enableAugmentation: true, enableRegal: true, affixGroups: [] },
    moduleThree: { enabled: true, socket: { enabled: true, count: 6 }, link: { enabled: true, count: 6 }, color: { enabled: true, red: 3, green: 2, blue: 1 } },
    moduleEldritch: { enabled: true, currency: 'lesser-eldritch-ember', targets: [{ id: 'e1', name: 'T1', text: '测试' }] }
  })
  const alchCfg = makeCfg({
    checkInitialItem: false,
    moduleTwo: { enabled: true, mode: 'alchemy', affixGroups: [] },
    moduleThree: { enabled: false },
    moduleEldritch: { enabled: false }
  })
  const chaosCfg = makeCfg({
    checkInitialItem: false,
    moduleTwo: { enabled: true, mode: 'chaos', affixGroups: [] },
    moduleThree: { enabled: false },
    moduleEldritch: { enabled: false }
  })
  const essenceCfg = makeCfg({
    checkInitialItem: false,
    moduleTwo: { enabled: true, mode: 'chaos', affixGroups: [] },
    moduleThree: { enabled: false },
    moduleEldritch: { enabled: false }
  }, 'essence')

  // 1. 改造/增幅 + 点金防误重铸 + 混沌 unchanged 反查
  const affixRun = runPython(`
import json
import crafting_template as mod

alt_cfg = json.loads(${JSON.stringify(JSON.stringify(altCfg))})
alch_cfg = json.loads(${JSON.stringify(JSON.stringify(alchCfg))})
chaos_cfg = json.loads(${JSON.stringify(JSON.stringify(chaosCfg))})

mod.apply_runtime_config(alt_cfg)
mod.is_running = True
mod.fatal_error_reason = None
mod.currency_remaining_counts = {}
mod.last_currency_error = None
mod._last_accepted_item_text = None
mod._consecutive_identical_item_reads = 0
failures = []
retries = []
applied = []
real_stock = {}

mod.wait_before_action_retry = lambda: retries.append(1)
def fake_fail(reason, code="ERR", **_kwargs):
    mod.fatal_error_reason = reason
    mod.is_running = False
    failures.append({"reason": reason, "code": code})
    return False
def fake_verify(currency):
    if real_stock.get(currency, 0) <= 0:
        mod.currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0}
    mod.currency_remaining_counts[currency] = real_stock[currency]
    return {"available": True, "depleted": False, "remaining": real_stock[currency]}
def fake_apply(currency):
    if not mod.ensure_currency_available(currency):
        return False
    applied.append(currency)
    if currency in mod.currency_remaining_counts and mod.currency_remaining_counts[currency] is not None:
        mod.currency_remaining_counts[currency] = max(0, mod.currency_remaining_counts[currency] - 1)
    return True
mod.fail_item_runtime = fake_fail
mod.verify_currency_available = fake_verify
mod.apply_currency = fake_apply
mod.read_current_item = lambda **_kwargs: {"unchanged": True}

# 1a. 改造石库存归零 -> 前置核验立即停止，不重试 5 次
real_stock["alteration"] = 0
mod.currency_remaining_counts["alteration"] = 0
ok_alt_pre = mod.craft_affixes({"rarity": "魔法", "affixMatch": False})
alt_pre_res = {"ok": ok_alt_pre, "retries": len(retries), "applied": list(applied), "failure": failures[-1] if failures else None}

# 1b. 增幅石中途被拿走 -> unchanged 实时反查立即停机
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); applied.clear()
real_stock["augmentation"] = 0
mod.currency_remaining_counts["augmentation"] = 5
ok_aug_unchanged, _ = mod.augment_single_affix_if_needed({
    "rarity": "魔法", "affixMatch": False,
    "alterationPlan": {"shouldAugment": True},
    "explicitMods": ["m1"], "detailedMods": [{"type": "prefix"}]
})
aug_res = {"ok": ok_aug_unchanged, "failure": failures[-1] if failures else None}

# 1c. 点金模式：点金石耗尽时在重铸前拦截，不消耗重铸石
mod.apply_runtime_config(alch_cfg)
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); applied.clear()
real_stock.update({"scouring": 10, "alchemy": 0})
mod.currency_remaining_counts.update({"scouring": 10, "alchemy": 0})
ok_alch = mod.craft_affixes({"rarity": "稀有", "affixMatch": False})
alch_res = {"ok": ok_alch, "applied": list(applied), "failure": failures[-1] if failures else None}

# 1d. 混沌模式：混沌石中途空了返回 unchanged -> 实时反查立即停机
mod.apply_runtime_config(chaos_cfg)
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); applied.clear()
real_stock["chaos"] = 0
mod.currency_remaining_counts["chaos"] = 20
ok_chaos = mod.craft_affixes({"rarity": "稀有", "affixMatch": False})
chaos_res = {"ok": ok_chaos, "applied": list(applied), "failure": failures[-1] if failures else None}

print(json.dumps({"altPre": alt_pre_res, "augUnchanged": aug_res, "alchPre": alch_res, "chaosUnchanged": chaos_res}, ensure_ascii=False))
`)
  assert.equal(affixRun.altPre.ok, false)
  assert.equal(affixRun.altPre.retries, 0)
  assert.deepEqual(affixRun.altPre.applied, [])
  assert.equal(affixRun.altPre.failure.code, 'CURRENCY_DEPLETED')
  assert.match(affixRun.altPre.failure.reason, /改造石已用完/)

  assert.equal(affixRun.augUnchanged.ok, false)
  assert.equal(affixRun.augUnchanged.failure.code, 'CURRENCY_DEPLETED')
  assert.match(affixRun.augUnchanged.failure.reason, /增幅石已用完/)

  assert.equal(affixRun.alchPre.ok, false)
  assert.deepEqual(affixRun.alchPre.applied, [])
  assert.equal(affixRun.alchPre.failure.code, 'CURRENCY_DEPLETED')
  assert.match(affixRun.alchPre.failure.reason, /点金石已用完/)

  assert.equal(affixRun.chaosUnchanged.ok, false)
  assert.deepEqual(affixRun.chaosUnchanged.applied, ['chaos'])
  assert.equal(affixRun.chaosUnchanged.failure.code, 'CURRENCY_DEPLETED')
  assert.match(affixRun.chaosUnchanged.failure.reason, /混沌石已用完/)

  // 2. 插槽制作（链结石归零前置拦截 + 连续 3 次同文本：纯随机不误停、真耗尽立刻停）& 古灵隐式制作
  const socketAndEldritchRun = runPython(`
import json
import crafting_template as mod

mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(altCfg))}))
mod.is_running = True
mod.fatal_error_reason = None
mod.currency_remaining_counts = {}
mod.last_currency_error = None
mod._last_accepted_item_text = None
mod._consecutive_identical_item_reads = 0
failures = []
retries = []
clicks = []
real_stock = {}

mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
mod.wait_before_action_retry = lambda: retries.append(1)
mod.wait_after_currency_apply = lambda: None
def fake_fail(reason, code="ERR", **_kwargs):
    mod.fatal_error_reason = reason
    mod.is_running = False
    failures.append({"reason": reason, "code": code})
    return False
def fake_verify(currency):
    if real_stock.get(currency, 0) <= 0:
        mod.currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0}
    mod.currency_remaining_counts[currency] = real_stock[currency]
    return {"available": True, "depleted": False, "remaining": real_stock[currency]}
def fake_right_click(currency):
    if not mod.ensure_currency_available(currency):
        return False
    clicks.append(currency)
    return True
def fake_record_usage(currency):
    if currency in mod.currency_remaining_counts and mod.currency_remaining_counts[currency] is not None:
        mod.currency_remaining_counts[currency] = max(0, mod.currency_remaining_counts[currency] - 1)
def fake_apply(currency):
    if not fake_right_click(currency):
        return False
    fake_record_usage(currency)
    return True
mod.fail_item_runtime = fake_fail
mod.verify_currency_available = fake_verify
mod.right_click_currency = fake_right_click
mod.left_click_item = lambda: True
mod.record_currency_usage = fake_record_usage
mod.apply_currency = fake_apply

# 2a. 链结石库存归零 -> 前置立即停机，不触发 5 次重试
real_stock["fusing"] = 0
mod.currency_remaining_counts["fusing"] = 0
mod.read_current_item = lambda **_k: {"links": 2}
ok_fusing_pre = mod.craft_links(6)
fusing_pre_res = {"ok": ok_fusing_pre, "retries": len(retries), "clicks": len(clicks), "failure": failures[-1] if failures else None}

# 2b. 链结石连续 2 次撞同文本：未达 3 次阈值不误停，第 3 次变化并成 6L 过关
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); clicks.clear()
real_stock["fusing"] = 50
mod.currency_remaining_counts["fusing"] = 50
step = [0]
def read_rng(**_k):
    step[0] += 1
    if step[0] <= 2:
        mod._consecutive_identical_item_reads += 1
        return {"links": 4}
    mod._consecutive_identical_item_reads = 0
    return {"links": 6}
mod.read_current_item = read_rng
ok_fusing_rng = mod.craft_links(6)
fusing_rng_res = {"ok": ok_fusing_rng, "clicks": len(clicks), "failures": list(failures)}

# 2b2. 链结石连续 3 次撞同文本且通货未耗尽 -> 安全停机报 CRAFT_ITEM_UNCHANGED，防 4 孔底材求 6 连死循环
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); clicks.clear()
real_stock["fusing"] = 50
mod.currency_remaining_counts["fusing"] = 50
def read_stuck(**_k):
    mod._consecutive_identical_item_reads += 1
    return {"links": 4}
mod.read_current_item = read_stuck
ok_fusing_stuck = mod.craft_links(6)
fusing_stuck_res = {"ok": ok_fusing_stuck, "clicks": len(clicks), "failure": failures[-1] if failures else None}

# 2c. 链结石中途被拿走（内存仍有库存）-> 连续 3 次同文本触发反查并立即以 CURRENCY_DEPLETED 停机
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); clicks.clear()
real_stock["fusing"] = 0
mod.currency_remaining_counts["fusing"] = 50
def read_empty(**_k):
    mod._consecutive_identical_item_reads += 1
    return {"links": 4}
mod.read_current_item = read_empty
ok_fusing_empty = mod.craft_links(6)
fusing_empty_res = {"ok": ok_fusing_empty, "clicks": len(clicks), "failure": failures[-1] if failures else None}

# 2d. 古灵隐式制作：次级古灵余烬用完保留 CURRENCY_DEPLETED，不覆写为 ELDRITCH_CURRENCY_FAILED
mod.is_running = True; mod.last_currency_error = None; failures.clear(); retries.clear(); clicks.clear()
real_stock["lesser-eldritch-ember"] = 0
mod.currency_remaining_counts["lesser-eldritch-ember"] = 0
ok_eldritch = mod.craft_eldritch_implicits({"category": "胸甲", "eldritchImplicitMatch": False})
eldritch_res = {"ok": ok_eldritch, "failure": failures[-1] if failures else None}

print(json.dumps({
    "fusingPre": fusing_pre_res,
    "fusingRng": fusing_rng_res,
    "fusingStuck": fusing_stuck_res,
    "fusingEmpty": fusing_empty_res,
    "eldritchPre": eldritch_res
}, ensure_ascii=False))
`)
  assert.equal(socketAndEldritchRun.fusingPre.ok, false)
  assert.equal(socketAndEldritchRun.fusingPre.retries, 0)
  assert.equal(socketAndEldritchRun.fusingPre.clicks, 0)
  assert.equal(socketAndEldritchRun.fusingPre.failure.code, 'CURRENCY_DEPLETED')
  assert.match(socketAndEldritchRun.fusingPre.failure.reason, /链结石已用完/)

  assert.equal(socketAndEldritchRun.fusingRng.ok, true)
  assert.equal(socketAndEldritchRun.fusingRng.clicks, 3)
  assert.equal(socketAndEldritchRun.fusingRng.failures.length, 0)

  assert.equal(socketAndEldritchRun.fusingStuck.ok, false)
  assert.equal(socketAndEldritchRun.fusingStuck.clicks, 3)
  assert.equal(socketAndEldritchRun.fusingStuck.failure.code, 'CRAFT_ITEM_UNCHANGED')
  assert.match(socketAndEldritchRun.fusingStuck.failure.reason, /连续 3 次使用链结石后物品未发生变化/)

  assert.equal(socketAndEldritchRun.fusingEmpty.ok, false)
  assert.equal(socketAndEldritchRun.fusingEmpty.clicks, 3)
  assert.equal(socketAndEldritchRun.fusingEmpty.failure.code, 'CURRENCY_DEPLETED')

  assert.equal(socketAndEldritchRun.eldritchPre.ok, false)
  assert.equal(socketAndEldritchRun.eldritchPre.failure.code, 'CURRENCY_DEPLETED')
  assert.match(socketAndEldritchRun.eldritchPre.failure.reason, /次级古灵余烬已用完/)

  // 3. 精华制作：预检记录堆叠 1，用完后第 2 次前置拦截；中途被拿走 unchanged 反查报 CURRENCY_DEPLETED
  const essenceRun = runPython(`
import json, types
import crafting_template as mod

mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(essenceCfg))}))
mod.is_running = True
mod.fatal_error_reason = None
mod.last_currency_error = None
mod.specialized_essence_remaining = None
mod.specialized_essence_name = ""
mod.action_position = {"x": 200, "y": 200}
mod.item_position = {"x": 100, "y": 100}
failures = []
clicks = []
seq = [1]
mod.GetClipboardSequenceNumber = lambda: seq[0]
mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
mod.move_mouse = lambda _x, _y: True
mod.click_mouse = lambda btn: (clicks.append(btn), True)[1]
mod.wait_after_currency_apply = lambda: None
def fake_fail(reason, code="ERR", **_kwargs):
    mod.fatal_error_reason = reason
    mod.is_running = False
    failures.append({"reason": reason, "code": code})
    return False
mod.fail_item_runtime = fake_fail

# 3a. 初始 1 个贪婪的咆哮精华 -> 用完 1 次未命中 -> 第 2 次前置复核发现槽空立即停机
copy_replies = ["物品类别: 可堆叠通货\\n贪婪的咆哮精华\\n堆叠数量: 1/9", False]
def fake_copy(*_a, **_k):
    res = copy_replies.pop(0)
    if res:
        seq[0] += 1
    return res
mod.send_copy_command = fake_copy
mod.read_current_item = lambda **_k: {"rarity": "稀有", "affixMatch": False}
ok_ess_pre = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
ess_pre_res = {"ok": ok_ess_pre, "rightClicks": clicks.count("right"), "failure": failures[-1] if failures else None}

# 3b. 初始 5 个但中途被拿走 -> 第 1 次点击后物品 unchanged -> 反查报 CURRENCY_DEPLETED
mod.is_running = True; mod.last_currency_error = None; failures.clear(); clicks.clear()
copy_replies[:] = ["物品类别: 可堆叠通货\\n贪婪的咆哮精华\\n堆叠数量: 5/9", False]
mod.read_current_item = lambda **_k: {"unchanged": True}
ok_ess_unchanged = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
ess_unchanged_res = {"ok": ok_ess_unchanged, "failure": failures[-1] if failures else None}

print(json.dumps({"essencePre": ess_pre_res, "essenceUnchanged": ess_unchanged_res}, ensure_ascii=False))
`)
  assert.equal(essenceRun.essencePre.ok, false)
  assert.equal(essenceRun.essencePre.rightClicks, 1)
  assert.equal(essenceRun.essencePre.failure.code, 'CURRENCY_DEPLETED')
  assert.match(essenceRun.essencePre.failure.reason, /贪婪的咆哮精华已用完/)

  assert.equal(essenceRun.essenceUnchanged.ok, false)
  assert.equal(essenceRun.essenceUnchanged.failure.code, 'CURRENCY_DEPLETED')
  assert.match(essenceRun.essenceUnchanged.failure.reason, /贪婪的咆哮精华已用完/)

  // 4. 批量鉴定遇到知识卷轴用完 -> 触发全局 CURRENCY_DEPLETED 停机，不误跳过该件装备
  const wisdomRun = runPython(`
import json
import crafting_template as mod

mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(altCfg))}))
mod.is_running = True
mod.fatal_error_reason = None
mod.currency_remaining_counts = {"wisdom": 1}
mod.last_currency_error = None
failures = []
skips = []

mod.read_batch_preflight_target = lambda _t, _p: ({"rarity": "稀有", "isUnidentified": True}, None)
mod.is_fatal_item_error = lambda _r: False
mod.affix_item_level_issue = lambda _r, _p: None
mod.record_batch_skip = lambda _t, reason, code: skips.append({"reason": reason, "code": code})
def fake_fail(reason, code="ERR", **_kwargs):
    mod.fatal_error_reason = reason
    mod.is_running = False
    failures.append({"reason": reason, "code": code})
    return False
def fake_verify(currency):
    mod.currency_remaining_counts[currency] = 0
    return {"available": False, "depleted": True, "remaining": 0}
mod.fail_item_runtime = fake_fail
mod.verify_currency_available = fake_verify
mod.apply_currency = lambda currency: mod.ensure_currency_available(currency)
mod.read_current_item = lambda **_k: {"rarity": "稀有", "isUnidentified": True}

res, status = mod.prepare_batch_target_just_in_time({"id": "t1", "x": 0, "y": 0})
print(json.dumps({"status": status, "skips": skips, "failure": failures[-1] if failures else None}, ensure_ascii=False))
`)
  assert.equal(wisdomRun.status, 'fatal')
  assert.equal(wisdomRun.skips.length, 0)
  assert.equal(wisdomRun.failure.code, 'CURRENCY_DEPLETED')
  assert.match(wisdomRun.failure.reason, /知识卷轴已用完/)
})

test('Item 621 回归：洗图复制超时重试禁用原地短路并触发 nudge_mouse_hover 与退避，通货耗尽时优先报 CURRENCY_DEPLETED，做装 move_mouse 同步触发悬停唤醒', () => {
  const result = runPython(`
import json
import map_rolling_template as map_mod
import crafting_template as craft_mod

# 1. 洗图：光标已在 (500, 600)，第 1 次复制超时，第 2 次重试禁止原地短路并触发 nudge_mouse_hover、退避与放宽超时后成功读回
map_mod.is_running = True
map_mod.fatal_error_reason = None
map_mod.use_windows_api = True
map_mod.map_config = {"targetKind": "atlas", "method": "alchemy"}
map_mod.required_currency_types = ["scouring", "alchemy"]
map_mod._adaptive_hover_controller = None
map_mod.mouse_move_delay = 0.02

cursor_pos = [500, 600]
set_cursor_calls = []
nudge_calls = []
sleeps = []
observed_min_timeouts = []
copy_attempt = {"n": 0}

map_mod.require_game_foreground = lambda: True
map_mod.get_cursor_pos_windows_api = lambda: tuple(cursor_pos)
def fake_set_cursor(x, y):
    set_cursor_calls.append((x, y))
    cursor_pos[0], cursor_pos[1] = x, y
    return True
map_mod.set_cursor_pos_windows_api = fake_set_cursor
map_mod.nudge_mouse_hover = lambda x=None, y=None: (nudge_calls.append((x, y)), True)[1]
orig_click = map_mod.click_mouse
map_mod.click_mouse = lambda _btn="left": True
orig_sleep = map_mod.time.sleep
map_mod.time.sleep = lambda s: sleeps.append(round(float(s), 4))

def fake_read_clipboard(allow_unchanged_text=False, verify_freshness=False):
    copy_attempt["n"] += 1
    observed_min_timeouts.append(map_mod.__dict__.get("_clipboard_copy_min_timeout_seconds"))
    if copy_attempt["n"] == 1:
        return False
    return 101

map_mod.read_clipboard_to_file = fake_read_clipboard
map_mod.wait_for_parse_result = lambda _req_id=None: {"category": "地图", "name": "剧毒林谷", "itemTier": 16}

try:
    recovered = map_mod.read_current_rolling_target(500, 600, attempts=3)
    s1_set_cursor_calls = list(set_cursor_calls)
    s1_nudge_calls = list(nudge_calls)
    s1_sleeps = list(sleeps)

    # 2. 连续 3 次复制失败且通货已耗尽 -> 优先返回 CURRENCY_DEPLETED（不再笼统报“复制当前目标失败”）
    depleted_checks = []
    map_mod.read_clipboard_to_file = lambda *_a, **_kw: False
    def fake_detect_depleted(currencies):
        depleted_checks.append(list(currencies))
        return {"error": "点金石已用完，已自动停止地图制作", "errorCode": "CURRENCY_DEPLETED", "currency": "alchemy"}
    map_mod.detect_depleted_currency = fake_detect_depleted
    depleted_result = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=("scouring", "alchemy"))

    # 3. 连续 3 次复制失败但通货仍有库存 -> 仍返回“复制当前目标失败”
    map_mod.detect_depleted_currency = lambda _currencies: None
    still_copy_failed = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=("scouring", "alchemy"))
finally:
    map_mod.time.sleep = orig_sleep
    map_mod.click_mouse = orig_click

# 4. 做装脚本 move_mouse 在移动后触发 nudge_mouse_hover(x, y)，且 force_hover=True 在原位执行 2px 微移唤醒
craft_mod.is_running = True
craft_mod.use_windows_api = True
craft_mod._adaptive_hover_controller = None
craft_mod.mouse_move_delay = 0.0
craft_cursor = [100, 100]
craft_nudge_calls = []
craft_mod.require_game_foreground = lambda: True
def fake_craft_set_cursor(x, y):
    craft_cursor[0], craft_cursor[1] = x, y
    return True
craft_mod.set_cursor_pos_windows_api = fake_craft_set_cursor
craft_mod.get_cursor_pos_windows_api = lambda: tuple(craft_cursor)
craft_mod.nudge_mouse_hover = lambda x=None, y=None: (craft_nudge_calls.append((x, y)), True)[1]
craft_moved = craft_mod.move_mouse(320, 440)

print(json.dumps({
    "recovered": recovered,
    "copy_attempts": copy_attempt["n"],
    "set_cursor_calls": s1_set_cursor_calls,
    "nudge_calls": s1_nudge_calls,
    "sleeps": s1_sleeps,
    "observed_min_timeouts": observed_min_timeouts,
    "depleted_checks": depleted_checks,
    "depleted_result": depleted_result,
    "still_copy_failed": still_copy_failed,
    "craft_moved": craft_moved,
    "craft_nudge_calls": craft_nudge_calls,
}, ensure_ascii=False))
`)

  assert.equal(result.recovered.category, '地图')
  assert.equal(result.copy_attempts, 2)
  assert.deepEqual(result.set_cursor_calls, [[498, 600], [500, 600]], '第 1 次原地短路不重复 SetCursorPos，第 2 次重试必须格内 2px 微移后回到目标点唤醒真实 WM_MOUSEMOVE')
  assert.deepEqual(result.nudge_calls, [[498, 600], [500, 600]], '第 2 次复制重试必须在微移与归位时触发 nudge_mouse_hover 唤醒游戏悬停')
  assert.ok(result.sleeps.some((s) => s >= 0.059), `复制重试前必须包含 >=60ms 递增退避，实际 sleeps=${JSON.stringify(result.sleeps)}`)
  assert.equal(result.observed_min_timeouts[0], null)
  assert.ok(result.observed_min_timeouts[1] >= 0.18, `第 2 次重试应放宽剪贴板超时下限至 >=0.18s，实际 ${result.observed_min_timeouts[1]}`)
  assert.deepEqual(result.depleted_checks, [['scouring', 'alchemy']])
  assert.equal(result.depleted_result.errorCode, 'CURRENCY_DEPLETED')
  assert.match(result.depleted_result.error, /点金石已用完/)
  assert.equal(result.still_copy_failed.error, '复制当前目标失败')
  assert.equal(result.craft_moved, true)
  assert.deepEqual(result.craft_nudge_calls, [[320, 440]])
})

test('Item 621 盲审 P1 真实链路回归（不 mock detect_depleted_currency）：全局复制故障不误报耗尽且不清零库存，单格真实耗尽准确报 CURRENCY_DEPLETED', () => {
  const result = runPython(`
import json
import map_rolling_template as map_mod
import poe_runtime_common as common

def run_real_chain(scenario):
    # 恢复真实函数，绝不 mock detect_depleted_currency / verify_currency_available / send_copy_command / wait_for_clipboard_change
    map_mod.is_running = True
    map_mod.fatal_error_reason = None
    map_mod.last_currency_error = None
    map_mod.use_windows_api = True
    map_mod._adaptive_hover_controller = None
    map_mod.mouse_move_delay = 0.0
    map_mod.MODIFIER_SETTLE_SECONDS = 0.0
    map_mod.KEY_HOLD_SECONDS = 0.0
    map_mod.BUTTON_HOLD_SECONDS = 0.0
    map_mod.RELEASE_SETTLE_SECONDS = 0.0
    map_mod.CLIPBOARD_RESPONSE_MIN_SECONDS = 0.01
    map_mod.map_config = {"targetKind": "atlas", "method": "chaos" if scenario == "single_candidate_probe" else "alchemy"}
    map_mod.required_currency_types = ["scouring", "alchemy"] if scenario != "single_candidate_probe" else ["chaos", "alchemy"]
    map_mod.currency_positions = {
        "scouring": {"x": 110, "y": 210},
        "alchemy": {"x": 120, "y": 220},
        "chaos": {"x": 130, "y": 230},
    }
    map_mod.currency_remaining_counts = {"scouring": 500, "alchemy": 500, "chaos": 500}
    map_mod.currency_expected_names = {
        "scouring": ["重铸石"],
        "alchemy": ["点金石"],
        "chaos": ["混沌石"],
    }
    map_mod.verified_currency_types = {"scouring", "alchemy", "chaos"}

    cursor = [500, 600]
    clock = {"t": 0.0}
    seq = {"n": 10}
    clipboard_state = {"text": "OLD"}

    class DummyKey:
        ctrl = "ctrl"
        shift = "shift"
        alt = "alt"
        shift_l = "shift_l"
        shift_r = "shift_r"
        ctrl_l = "ctrl_l"
        ctrl_r = "ctrl_r"
        alt_l = "alt_l"
        alt_r = "alt_r"

    class DummyKeyboard:
        def press(self, key):
            if key == "c":
                pos = tuple(cursor)
                if scenario == "global_openclipboard_error":
                    # 序列号变化但系统剪贴板持续锁死
                    seq["n"] += 1
                elif scenario == "global_seq_unchanged":
                    # 游戏卡顿/遮挡导致序列号完全不变化
                    pass
                elif scenario == "single_depleted_other_alive":
                    # 地图格 (500,600) 与重铸格 (110,210) 为空，点金格 (120,220) 正常读出文本
                    if pos == (120, 220):
                        seq["n"] += 1
                        clipboard_state["text"] = "物品类别: 可堆叠通货\\n点金石\\n堆叠数量: 120/5000"
                elif scenario == "single_candidate_probe":
                    # 仅校验 chaos (130,230) 为空，但额外探针点金格 (120,220) 正常读出文本证明剪贴板存活
                    if pos == (120, 220):
                        seq["n"] += 1
                        clipboard_state["text"] = "物品类别: 可堆叠通货\\n点金石\\n堆叠数量: 88/5000"
        def release(self, _key):
            pass

    class FakePyperclip:
        @staticmethod
        def paste():
            if scenario == "global_openclipboard_error":
                raise OSError("OpenClipboard failed")
            return clipboard_state["text"]

    orig_sleep = map_mod.time.sleep
    orig_monotonic = map_mod.time.monotonic
    orig_seq = map_mod.GetClipboardSequenceNumber
    orig_clip = map_mod.pyperclip
    orig_kb = map_mod.keyboard_controller
    orig_key = map_mod.Key
    orig_fg = map_mod.require_game_foreground
    orig_get_pos = map_mod.get_cursor_pos_windows_api
    orig_set_pos = map_mod.set_cursor_pos_windows_api
    orig_nudge = map_mod.nudge_mouse_hover
    orig_click = map_mod.click_mouse
    orig_eval = map_mod.evaluate_currency_clipboard
    orig_wait_seq = map_mod.wait_for_clipboard_sequence_change

    try:
        map_mod.time.sleep = lambda s: clock.__setitem__("t", clock["t"] + max(0.0, float(s)))
        map_mod.time.monotonic = lambda: clock["t"]
        map_mod.GetClipboardSequenceNumber = lambda: seq["n"]
        map_mod.pyperclip = FakePyperclip
        map_mod.keyboard_controller = DummyKeyboard()
        map_mod.Key = DummyKey
        map_mod.require_game_foreground = lambda: True
        map_mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
        def fake_set(x, y):
            cursor[0], cursor[1] = x, y
            return True
        map_mod.set_cursor_pos_windows_api = fake_set
        map_mod.nudge_mouse_hover = lambda _x=None, _y=None: True
        map_mod.click_mouse = lambda _btn="left": True
        map_mod.evaluate_currency_clipboard = lambda cur, txt: common.evaluate_currency_identity_local(
            txt, cur, currency_expected_names=map_mod.currency_expected_names, currency_names=map_mod.CURRENCY_NAMES
        )
        map_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(
            *a, **{**kw, "sleep_fn": map_mod.time.sleep, "clock_fn": map_mod.time.monotonic}
        )

        target_currencies = ("chaos",) if scenario == "single_candidate_probe" else ("scouring", "alchemy")
        outcome = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=target_currencies)
        return {
            "outcome": outcome,
            "counts": dict(map_mod.currency_remaining_counts),
            "last_currency_error": map_mod.last_currency_error,
        }
    finally:
        map_mod.time.sleep = orig_sleep
        map_mod.time.monotonic = orig_monotonic
        map_mod.GetClipboardSequenceNumber = orig_seq
        map_mod.pyperclip = orig_clip
        map_mod.keyboard_controller = orig_kb
        map_mod.Key = orig_key
        map_mod.require_game_foreground = orig_fg
        map_mod.get_cursor_pos_windows_api = orig_get_pos
        map_mod.set_cursor_pos_windows_api = orig_set_pos
        map_mod.nudge_mouse_hover = orig_nudge
        map_mod.click_mouse = orig_click
        map_mod.evaluate_currency_clipboard = orig_eval
        map_mod.wait_for_clipboard_sequence_change = orig_wait_seq

# 额外验证 verify_currency_available 在 send_copy_command 返回 None（复制指令异常）时不判耗尽、不清零库存
map_mod.is_running = True
map_mod.currency_positions = {"scouring": {"x": 110, "y": 210}}
map_mod.currency_remaining_counts = {"scouring": 321}
orig_move = map_mod.move_mouse
orig_seq_fn = map_mod.GetClipboardSequenceNumber
orig_clip_mod = map_mod.pyperclip
orig_send_copy = map_mod.send_copy_command
try:
    map_mod.move_mouse = lambda _x, _y: True
    map_mod.GetClipboardSequenceNumber = lambda: 77
    map_mod.pyperclip = type("C", (), {"paste": staticmethod(lambda: "OLD")})
    map_mod.send_copy_command = lambda *_a, **_kw: None
    copy_error_status = map_mod.verify_currency_available("scouring")
    copy_error_counts = dict(map_mod.currency_remaining_counts)
finally:
    map_mod.move_mouse = orig_move
    map_mod.GetClipboardSequenceNumber = orig_seq_fn
    map_mod.pyperclip = orig_clip_mod
    map_mod.send_copy_command = orig_send_copy

print(json.dumps({
    "openclip": run_real_chain("global_openclipboard_error"),
    "seq_unchanged": run_real_chain("global_seq_unchanged"),
    "single_depleted": run_real_chain("single_depleted_other_alive"),
    "single_candidate_probe": run_real_chain("single_candidate_probe"),
    "copy_error_status": copy_error_status,
    "copy_error_counts": copy_error_counts,
}, ensure_ascii=False))
`)

  // 1. 全局 OpenClipboard 异常：准确归类为 CLIPBOARD_LOCKED，不得误报 CURRENCY_DEPLETED，不得清零库存
  assert.equal(result.openclip.outcome.errorCode, 'CLIPBOARD_LOCKED')
  assert.match(result.openclip.outcome.error, /系统剪贴板持续被其他软件占用/)
  assert.deepEqual(result.openclip.counts, { scouring: 500, alchemy: 500, chaos: 500 })
  assert.equal(result.openclip.last_currency_error, null)

  // 2. 全局序列号不变化：保留默认错误码归因（无 errorCode 覆盖）并附带可操作诊断说明，不得误报 CURRENCY_DEPLETED，不得清零库存
  assert.match(result.seq_unchanged.outcome.error, /^复制当前目标失败（多次重试后游戏仍未响应 Ctrl\+C/)
  assert.equal(result.seq_unchanged.outcome.errorCode, undefined)
  assert.deepEqual(result.seq_unchanged.counts, { scouring: 500, alchemy: 500, chaos: 500 })
  assert.equal(result.seq_unchanged.last_currency_error, null)

  // 3. 单格真实耗尽 + 另一格正常读出文本：准确确认重铸石耗尽，清零重铸石并同步点金石库存
  assert.equal(result.single_depleted.outcome.errorCode, 'CURRENCY_DEPLETED')
  assert.equal(result.single_depleted.outcome.currency, 'scouring')
  assert.match(result.single_depleted.outcome.error, /重铸石已用完/)
  assert.equal(result.single_depleted.counts.scouring, 0)
  assert.equal(result.single_depleted.counts.alchemy, 120)

  // 4. 仅 1 种候选通货（chaos）空复制 + 额外存活探针（alchemy）正常读出文本：准确确认混沌石耗尽
  assert.equal(result.single_candidate_probe.outcome.errorCode, 'CURRENCY_DEPLETED')
  assert.equal(result.single_candidate_probe.outcome.currency, 'chaos')
  assert.match(result.single_candidate_probe.outcome.error, /混沌石已用完/)
  assert.equal(result.single_candidate_probe.counts.chaos, 0)
  assert.equal(result.single_candidate_probe.counts.alchemy, 88)

  // 5. verify_currency_available 遇到 clipboard_text is None（复制指令异常）：返回 uncertain=True 且不清零库存
  assert.equal(result.copy_error_status.uncertain, true)
  assert.equal(result.copy_error_status.depleted, false)
  assert.deepEqual(result.copy_error_counts, { scouring: 321 })
})

test('Item 623: 物品制作 6 类循环超过 1000 次仍继续执行直到命中，且连续 3 次无变化（通货未耗尽）安全停机不死循环', () => {
  const basePositions = {
    alteration: { x: 10, y: 10 },
    augmentation: { x: 20, y: 10 },
    scouring: { x: 30, y: 10 },
    transmutation: { x: 40, y: 10 },
    alchemy: { x: 50, y: 10 },
    chaos: { x: 60, y: 10 },
    jewellers: { x: 70, y: 10 },
    fusing: { x: 80, y: 10 },
    chromic: { x: 90, y: 10 },
    'lesser-eldritch-ember': { x: 100, y: 10 }
  }
  const generalCfg = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: basePositions,
    itemPosition: { x: 200, y: 200 },
    preset: {
      moduleTwo: { enabled: true, mode: 'alteration', affixGroups: [{ enabled: true, name: 'G', affixes: [] }] },
      moduleThree: { enabled: true, socket: { enabled: true, count: 6 }, link: { enabled: true, count: 6 }, color: { enabled: true, red: 3, green: 2, blue: 1 } },
      moduleEldritch: { enabled: true, side: 'searing', tier: 'lesser' }
    }
  })
  const harvestCfg = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: {},
    itemPosition: { x: 200, y: 200 },
    actionPosition: { x: 300, y: 300 },
    craftingKind: 'harvest',
    preset: { moduleTwo: { enabled: true, mode: 'chaos', affixGroups: [{ enabled: true, name: 'G', affixes: [] }] } }
  })

  const runRes = runPython(`
import json
import crafting_template as mod

general_cfg = json.loads(${JSON.stringify(JSON.stringify(generalCfg))})
harvest_cfg = json.loads(${JSON.stringify(JSON.stringify(harvestCfg))})

def reset_env(cfg):
    mod.apply_runtime_config(cfg)
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    mod.currency_remaining_counts = {}
    mod._last_accepted_item_text = None
    mod._consecutive_identical_item_reads = 0
    mod.release_all_keys = lambda: None
    mod.play_error_sound = lambda: None
    mod.play_success_sound = lambda: None
    mod.wait_after_currency_apply = lambda: None
    mod.wait_before_action_retry = lambda: None
    mod.move_mouse = lambda _x, _y: True
    mod.click_mouse = lambda _btn="left": True
    mod.left_click_item = lambda: True
    mod.right_click_currency = lambda _c: True
    mod.record_currency_usage = lambda _c: None
    mod.apply_currency = lambda _c: True
    mod.verify_currency_available = lambda _c: {"available": True, "depleted": False, "remaining": 9999}
    failures = []
    def fake_fail(reason, code="ERR", **_kwargs):
        mod.fatal_error_reason = reason
        mod.is_running = False
        failures.append({"reason": reason, "code": code})
        return False
    mod.fail_item_runtime = fake_fail
    return failures

# 1. 6 类制作循环全部在 1005 次命中（严格超过原 1000 硬上限）
TARGET_N = 1005

# 1a. craft_affixes (alteration)
failures = reset_env(general_cfg)
n = [0]
def read_affix(**_k):
    n[0] += 1
    return {"rarity": "魔法", "affixMatch": n[0] >= TARGET_N}
mod.read_current_item = read_affix
ok_affix = mod.craft_affixes({"rarity": "魔法", "affixMatch": False})
res_affix = {"ok": ok_affix, "count": n[0], "failures": list(failures)}

# 1b. craft_specialized (harvest)
failures = reset_env(harvest_cfg)
n = [0]
def read_spec(**_k):
    n[0] += 1
    return {"rarity": "稀有", "affixMatch": n[0] >= TARGET_N}
mod.read_current_item = read_spec
ok_spec = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
res_spec = {"ok": ok_spec, "count": n[0], "failures": list(failures)}

# 1c. craft_eldritch_implicits
failures = reset_env(general_cfg)
n = [0]
def read_eld(**_k):
    n[0] += 1
    mod._consecutive_identical_item_reads = 0
    return {"category": "胸甲", "eldritchImplicitMatch": n[0] >= TARGET_N}
mod.read_current_item = read_eld
ok_eld = mod.craft_eldritch_implicits({"category": "胸甲", "eldritchImplicitMatch": False})
res_eld = {"ok": ok_eld, "count": n[0], "failures": list(failures)}

# 1d. craft_socket_count
failures = reset_env(general_cfg)
n = [0]
def read_sock(**_k):
    n[0] += 1
    mod._consecutive_identical_item_reads = 0
    return {"socketsCount": 6 if n[0] >= TARGET_N else 4}
mod.read_current_item = read_sock
ok_sock = mod.craft_socket_count(6)
res_sock = {"ok": ok_sock, "count": n[0], "failures": list(failures)}

# 1e. craft_links
failures = reset_env(general_cfg)
n = [0]
def read_link(**_k):
    n[0] += 1
    mod._consecutive_identical_item_reads = 0
    return {"links": 6 if n[0] >= TARGET_N else 4}
mod.read_current_item = read_link
ok_link = mod.craft_links(6)
res_link = {"ok": ok_link, "count": n[0], "failures": list(failures)}

# 1f. craft_colors
failures = reset_env(general_cfg)
n = [0]
def read_color(**_k):
    n[0] += 1
    mod._consecutive_identical_item_reads = 0
    return {"socketsColors": {"red": 3, "green": 2, "blue": 1} if n[0] >= TARGET_N else {"red": 1, "green": 1, "blue": 1}}
mod.read_current_item = read_color
ok_color = mod.craft_colors(3, 2, 1)
res_color = {"ok": ok_color, "count": n[0], "failures": list(failures)}

# 2. craft_affixes 连续 3 次 unchanged 且通货未耗尽 -> 安全停机报 CRAFT_ITEM_UNCHANGED；2 次 unchanged 后变化则清零继续命中
failures = reset_env(general_cfg)
clicks_stuck = [0]
mod.apply_currency = lambda _c: (clicks_stuck.__setitem__(0, clicks_stuck[0] + 1), True)[1]
mod.read_current_item = lambda **_k: {"unchanged": True}
ok_affix_stuck = mod.craft_affixes({"rarity": "魔法", "affixMatch": False})
res_affix_stuck = {"ok": ok_affix_stuck, "clicks": clicks_stuck[0], "failure": failures[-1] if failures else None}

failures = reset_env(general_cfg)
seq_recover = [{"unchanged": True}, {"unchanged": True}, {"rarity": "魔法", "affixMatch": False}, {"unchanged": True}, {"unchanged": True}, {"rarity": "魔法", "affixMatch": True}]
mod.read_current_item = lambda **_k: seq_recover.pop(0)
ok_affix_recover = mod.craft_affixes({"rarity": "魔法", "affixMatch": False})
res_affix_recover = {"ok": ok_affix_recover, "remaining": len(seq_recover), "failures": list(failures)}

# 3. 插槽（开孔/染色）与古灵在连续 3 次相同文本且通货未耗尽时安全停机不死循环
failures = reset_env(general_cfg)
c_sock = [0]
def read_sock_stuck(**_k):
    c_sock[0] += 1
    mod._consecutive_identical_item_reads += 1
    return {"socketsCount": 4}
mod.read_current_item = read_sock_stuck
ok_sock_stuck = mod.craft_socket_count(6)
res_sock_stuck = {"ok": ok_sock_stuck, "clicks": c_sock[0], "failure": failures[-1] if failures else None}

failures = reset_env(general_cfg)
c_col = [0]
def read_col_stuck(**_k):
    c_col[0] += 1
    mod._consecutive_identical_item_reads += 1
    return {"socketsColors": {"red": 1, "green": 0, "blue": 0}}
mod.read_current_item = read_col_stuck
ok_col_stuck = mod.craft_colors(3, 2, 1)
res_col_stuck = {"ok": ok_col_stuck, "clicks": c_col[0], "failure": failures[-1] if failures else None}

failures = reset_env(general_cfg)
eld_failures = []
orig_fail_eld = mod.fail_eldritch_crafting
def capture_fail_eld(reason, code="ELDRITCH_CRAFTING_FAILED", skippable=False):
    eld_failures.append({"reason": reason, "code": code, "skippable": skippable})
    mod.is_running = False
    return False
mod.fail_eldritch_crafting = capture_fail_eld
c_eld = [0]
def read_eld_stuck(**_k):
    c_eld[0] += 1
    mod._consecutive_identical_item_reads += 1
    return {"category": "胸甲", "eldritchImplicitMatch": False}
mod.read_current_item = read_eld_stuck
ok_eld_stuck = mod.craft_eldritch_implicits({"category": "胸甲", "eldritchImplicitMatch": False})
mod.fail_eldritch_crafting = orig_fail_eld
res_eld_stuck = {"ok": ok_eld_stuck, "clicks": c_eld[0], "failure": eld_failures[-1] if eld_failures else None}

print(json.dumps({
    "affix": res_affix,
    "specialized": res_spec,
    "eldritch": res_eld,
    "socket": res_sock,
    "link": res_link,
    "color": res_color,
    "affixStuck": res_affix_stuck,
    "affixRecover": res_affix_recover,
    "sockStuck": res_sock_stuck,
    "colStuck": res_col_stuck,
    "eldStuck": res_eld_stuck
}, ensure_ascii=False))
`)

  for (const key of ['affix', 'specialized', 'eldritch', 'socket', 'link', 'color']) {
    assert.equal(runRes[key].ok, true, `${key} 超过 1000 次应继续命中`)
    assert.equal(runRes[key].count, 1005, `${key} 应执行至第 1005 次命中`)
    assert.equal(runRes[key].failures.length, 0)
  }

  assert.equal(runRes.affixStuck.ok, false)
  assert.equal(runRes.affixStuck.clicks, 3)
  assert.equal(runRes.affixStuck.failure.code, 'CRAFT_ITEM_UNCHANGED')
  assert.match(runRes.affixStuck.failure.reason, /连续 3 次操作物品未发生变化/)

  assert.equal(runRes.affixRecover.ok, true)
  assert.equal(runRes.affixRecover.remaining, 0)
  assert.equal(runRes.affixRecover.failures.length, 0)

  assert.equal(runRes.sockStuck.ok, false)
  assert.equal(runRes.sockStuck.clicks, 3)
  assert.equal(runRes.sockStuck.failure.code, 'CRAFT_ITEM_UNCHANGED')

  assert.equal(runRes.colStuck.ok, false)
  assert.equal(runRes.colStuck.clicks, 3)
  assert.equal(runRes.colStuck.failure.code, 'CRAFT_ITEM_UNCHANGED')

  assert.equal(runRes.eldStuck.ok, false)
  assert.equal(runRes.eldStuck.clicks, 3)
  assert.equal(runRes.eldStuck.failure.code, 'ELDRITCH_ITEM_UNCHANGED')
})

test('FB-20261228-49BD0DEC 追评回归：洗图自动模式守住单帧底线、通货粘光标右键脱困并自动拉长生效等待、初扫空格不触发右键', () => {
  const result = runPython(`
import json
import map_rolling_template as map_mod
import poe_runtime_common as common

# 1. 自动模式单帧边界保护：即使历史画像 stableMoveDelayMs=10，悬停/按下/释放均不得压穿单帧底线
map_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "fixedTiming": {"modifierSettleMs": 10, "keyHoldMs": 10, "buttonHoldMs": 10, "releaseSettleMs": 5},
        "adaptiveProfile": {"stableMoveDelayMs": 10, "emaCopyMs": 5},
    },
})
auto_move_ms = round(map_mod._adaptive_hover_controller.move_delay_ms, 1)
for _ in range(160):
    map_mod._adaptive_hover_controller.record_copy_success(4.0, had_retry=False)
converged_move_ms = round(map_mod._adaptive_hover_controller.move_delay_ms, 1)
auto_phys_ms = [round(v * 1000, 1) for v in map_mod._map_auto_physical_timings(map_mod._adaptive_hover_controller)]

# 2. 真实链路模拟“点金粘在光标上阻断 Ctrl+C”：前 2 次复制失败后，第 3 次右键取消光标通货，立即复制恢复且单调抬升 _post_currency_settle_seconds
map_mod.is_running = True
map_mod.fatal_error_reason = None
map_mod.last_currency_error = None
map_mod.use_windows_api = True
map_mod._post_currency_settle_seconds = None
map_mod.map_config = {"targetKind": "atlas", "method": "alchemy"}
map_mod.required_currency_types = ["scouring", "alchemy"]
settle_before = map_mod.current_post_currency_settle_seconds()

cursor = [500, 600]
clock = {"t": 0.0}
seq = {"n": 20}
clipboard_state = {"text": "OLD_RARE_MAP"}
stuck_currency_on_cursor = {"active": True}
right_clicks = []
copy_presses = {"n": 0}

class DummyKey:
    ctrl = "ctrl"
    shift = "shift"
    alt = "alt"
    shift_l = "shift_l"
    shift_r = "shift_r"
    ctrl_l = "ctrl_l"
    ctrl_r = "ctrl_r"
    alt_l = "alt_l"
    alt_r = "alt_r"

class DummyKeyboard:
    def press(self, key):
        if key == "c":
            copy_presses["n"] += 1
            if not stuck_currency_on_cursor["active"]:
                seq["n"] += 1
                clipboard_state["text"] = "物品类别: 异界地图\\n稀有度: 稀有\\n恢复后的地图"
    def release(self, _key):
        pass

class FakeClip:
    @staticmethod
    def paste():
        return clipboard_state["text"]

orig_sleep = map_mod.time.sleep
orig_monotonic = map_mod.time.monotonic
orig_seq = map_mod.GetClipboardSequenceNumber
orig_clip = map_mod.pyperclip
orig_kb = map_mod.keyboard_controller
orig_key = map_mod.Key
orig_fg = map_mod.require_game_foreground
orig_get_pos = map_mod.get_cursor_pos_windows_api
orig_set_pos = map_mod.set_cursor_pos_windows_api
orig_nudge = map_mod.nudge_mouse_hover
orig_click = map_mod.click_mouse
orig_wait_seq = map_mod.wait_for_clipboard_sequence_change
orig_wait_parse = map_mod.wait_for_parse_result
orig_read_to_file = map_mod.read_clipboard_to_file
orig_ensure_pipe = map_mod._ensure_pipe_reader
orig_pipe_env = map_mod.os.environ.get("POE_PARSE_TRANSPORT")

try:
    map_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    map_mod._ensure_pipe_reader = lambda: None
    map_mod.time.sleep = lambda s: clock.__setitem__("t", clock["t"] + max(0.0, float(s)))
    map_mod.time.monotonic = lambda: clock["t"]
    map_mod.GetClipboardSequenceNumber = lambda: seq["n"]
    map_mod.pyperclip = FakeClip
    map_mod.keyboard_controller = DummyKeyboard()
    map_mod.Key = DummyKey
    map_mod.require_game_foreground = lambda: True
    map_mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
    def fake_set(x, y):
        cursor[0], cursor[1] = x, y
        return True
    map_mod.set_cursor_pos_windows_api = fake_set
    map_mod.nudge_mouse_hover = lambda _x=None, _y=None: True
    def fake_click(button="left"):
        if button == "right":
            right_clicks.append(tuple(cursor))
            stuck_currency_on_cursor["active"] = False
        return True
    map_mod.click_mouse = fake_click
    map_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(
        *a, **{**kw, "sleep_fn": map_mod.time.sleep, "clock_fn": map_mod.time.monotonic}
    )
    map_mod.wait_for_parse_result = lambda _req_id=None: {"category": "异界地图", "rarity": "稀有", "name": "恢复后的地图", "itemTier": 16}

    recovered = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=("scouring", "alchemy"))
    settle_after = map_mod.current_post_currency_settle_seconds()

    # 3. 初始背包空格扫描（empty_on_copy_failure=True）：绝不触发右键清理，防止误右击非地图物品
    scan_right_clicks_before = len(right_clicks)
    stuck_currency_on_cursor["active"] = True
    empty_scan = map_mod.read_current_rolling_target(
        500, 600, attempts=3, allow_unchanged_text=True, empty_on_copy_failure=True
    )
    scan_right_clicks_added = len(right_clicks) - scan_right_clicks_before
finally:
    map_mod.time.sleep = orig_sleep
    map_mod.time.monotonic = orig_monotonic
    map_mod.GetClipboardSequenceNumber = orig_seq
    map_mod.pyperclip = orig_clip
    map_mod.keyboard_controller = orig_kb
    map_mod.Key = orig_key
    map_mod.require_game_foreground = orig_fg
    map_mod.get_cursor_pos_windows_api = orig_get_pos
    map_mod.set_cursor_pos_windows_api = orig_set_pos
    map_mod.nudge_mouse_hover = orig_nudge
    map_mod.click_mouse = orig_click
    map_mod.wait_for_clipboard_sequence_change = orig_wait_seq
    map_mod.wait_for_parse_result = orig_wait_parse
    map_mod.read_clipboard_to_file = orig_read_to_file
    map_mod._ensure_pipe_reader = orig_ensure_pipe
    if orig_pipe_env is None:
        map_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        map_mod.os.environ["POE_PARSE_TRANSPORT"] = orig_pipe_env

print(json.dumps({
    "auto_move_ms": auto_move_ms,
    "converged_move_ms": converged_move_ms,
    "auto_phys_ms": auto_phys_ms,
    "recovered": recovered,
    "right_clicks": right_clicks,
    "settle_before_ms": round(settle_before * 1000, 1),
    "settle_after_ms": round(settle_after * 1000, 1),
    "empty_scan": empty_scan,
    "scan_right_clicks_added": scan_right_clicks_added,
}, ensure_ascii=False))
`)

  assert.ok(result.auto_move_ms >= 22.0, `历史 10ms 画像载入洗图自动模式后也应钳位至 >=22ms，实际 ${result.auto_move_ms}ms`)
  assert.ok(result.converged_move_ms >= 22.0, `洗图自动模式连续探底不得低于 22ms 单帧安全底线，实际 ${result.converged_move_ms}ms`)
  assert.ok(result.auto_phys_ms[0] >= 18.0 && result.auto_phys_ms[1] >= 18.0 && result.auto_phys_ms[2] >= 18.0 && result.auto_phys_ms[3] >= 18.0,
    `自动模式物理时序（修饰键/按键/点击按下/点击释放）必须 >=18ms 守住 60Hz 单帧边界，实际 ${JSON.stringify(result.auto_phys_ms)}`)
  assert.equal(result.recovered.name, '恢复后的地图', '右键取消光标残留通货后第 3 次重试应成功读回地图')
  assert.deepEqual(result.right_clicks, [[500, 600]], '仅应在已确认目标格发送 1 次右键清理残留光标通货')
  assert.ok(result.settle_after_ms > result.settle_before_ms, `重试脱困后必须单调抬升通货生效等待（${result.settle_before_ms}ms -> ${result.settle_after_ms}ms）`)
  assert.deepEqual(result.empty_scan, { empty: true })
  assert.equal(result.scan_right_clicks_added, 0, '初始扫包空复制绝不得触发右键')
})

test('Item 714 回归：物品制作高配零开销、单帧底线钳位、光标漂移回位、4 级恢复与通货格探活安全脱困双分支及洗图 had_retry 透传', () => {
  const result = runPython(`
import json
import crafting_template as craft_mod
import map_rolling_template as map_mod
import poe_runtime_common as common

def make_dummy_key():
    class DummyKey:
        ctrl = "ctrl"
        shift = "shift"
        alt = "alt"
        shift_l = "shift_l"
        shift_r = "shift_r"
        ctrl_l = "ctrl_l"
        ctrl_r = "ctrl_r"
        alt_l = "alt_l"
        alt_r = "alt_r"
    return DummyKey

# 1. 做装自动模式 60Hz 单帧底线钳位 + 异常阶梯物理脉宽放宽
craft_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {
        "timingMode": "auto",
        "operationDelayMs": 40,
        "fixedTiming": {"modifierSettleMs": 10, "keyHoldMs": 10, "buttonHoldMs": 10, "releaseSettleMs": 5},
        "adaptiveProfile": {"stableMoveDelayMs": 10, "emaCopyMs": 5},
    },
})
craft_clamped_move_ms = round(craft_mod._adaptive_hover_controller.move_delay_ms, 1)
craft_phys_l0 = [round(v * 1000, 1) for v in craft_mod._craft_auto_physical_timings(craft_mod._adaptive_hover_controller)]
craft_mod._adaptive_hover_controller.record_anomaly("t1")
craft_phys_l1 = [round(v * 1000, 1) for v in craft_mod._craft_auto_physical_timings(craft_mod._adaptive_hover_controller)]
craft_mod._adaptive_hover_controller.record_anomaly("t2")
craft_phys_l2 = [round(v * 1000, 1) for v in craft_mod._craft_auto_physical_timings(craft_mod._adaptive_hover_controller)]
craft_mod._adaptive_hover_controller.record_anomaly("t3")
craft_phys_l3 = [round(v * 1000, 1) for v in craft_mod._craft_auto_physical_timings(craft_mod._adaptive_hover_controller)]

def run_craft_read_scenario(scenario):
    craft_mod.apply_runtime_config({
        "serverId": "cn",
        "language": "zh-CN",
        "timing": {
            "timingMode": "auto",
            "operationDelayMs": 40,
            "fixedTiming": {"modifierSettleMs": 20, "keyHoldMs": 15, "buttonHoldMs": 15, "releaseSettleMs": 10},
        },
        "positions": {
            "item": {"x": 500, "y": 600},
            "currencies": {"chaos": {"x": 120, "y": 220}},
        },
    })
    craft_mod.is_running = True
    craft_mod.fatal_error_reason = None
    craft_mod.use_windows_api = True
    craft_mod._post_currency_settle_seconds = None
    craft_mod.seen_item_texts.clear()
    craft_mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "chaos"}

    settle_before = craft_mod.current_post_currency_settle_seconds()
    cursor = [500, 600] if scenario != "drift_attempt0" else [535, 625]
    clock = {"t": 0.0}
    seq = {"n": 10}
    clip_text = {"v": "OLD_ITEM"}
    sleeps = []
    set_cursor_calls = []
    nudge_calls = []
    right_clicks = []
    observed_had_retry = []
    observed_timeouts = []
    copy_count_at_item = {"n": 0}
    stuck_currency = {"active": scenario == "probe_stuck_and_clear"}

    class DummyKb:
        def press(self, key):
            if key == "c":
                pos = tuple(cursor)
                if scenario == "fast_zero_anomaly":
                    if pos == (500, 600):
                        seq["n"] += 1
                        clip_text["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n高配秒读戒指"
                elif scenario == "drift_attempt0":
                    if pos == (500, 600):
                        seq["n"] += 1
                        clip_text["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n回位成功戒指"
                elif scenario == "probe_clean_no_right_click":
                    if pos == (120, 220):
                        seq["n"] += 1
                        clip_text["v"] = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n堆叠数量: 50/20"
                    elif pos == (500, 600):
                        copy_count_at_item["n"] += 1
                        if copy_count_at_item["n"] >= 3:
                            seq["n"] += 1
                            clip_text["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n探活无粘滞后恢复戒指"
                elif scenario == "probe_stuck_and_clear":
                    if not stuck_currency["active"] and pos == (500, 600):
                        seq["n"] += 1
                        clip_text["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n右键通货格脱困成功戒指"
                elif scenario == "attempt3_fallback":
                    if pos == (120, 220):
                        seq["n"] += 1
                        clip_text["v"] = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石"
                    elif pos == (500, 600):
                        copy_count_at_item["n"] += 1
                        if copy_count_at_item["n"] >= 4:
                            seq["n"] += 1
                            clip_text["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n第4次保底恢复戒指"
                elif scenario == "all_clipboard_locked":
                    seq["n"] += 1
                elif scenario == "all_no_response":
                    pass
        def release(self, _key):
            pass

    class FakeClip:
        @staticmethod
        def paste():
            if scenario == "all_clipboard_locked":
                raise OSError("OpenClipboard locked")
            return clip_text["v"]

    orig_sleep = craft_mod.time.sleep
    orig_monotonic = craft_mod.time.monotonic
    orig_seq = craft_mod.GetClipboardSequenceNumber
    orig_clip = craft_mod.pyperclip
    orig_kb = craft_mod.keyboard_controller
    orig_key = craft_mod.Key
    orig_fg = craft_mod.require_game_foreground
    orig_get_pos = craft_mod.get_cursor_pos_windows_api
    orig_set_pos = craft_mod.set_cursor_pos_windows_api
    orig_nudge = craft_mod.nudge_mouse_hover
    orig_click = craft_mod.click_mouse
    orig_wait_seq = craft_mod.wait_for_clipboard_sequence_change
    orig_wait_parse = craft_mod.wait_for_parse_result
    orig_ensure_pipe = craft_mod._ensure_pipe_reader
    orig_pipe_env = craft_mod.os.environ.get("POE_PARSE_TRANSPORT")

    try:
        craft_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
        craft_mod._ensure_pipe_reader = lambda: None
        def fake_sleep(s):
            dt = max(0.0, float(s))
            sleeps.append(round(dt * 1000, 1))
            clock["t"] += dt
        craft_mod.time.sleep = fake_sleep
        craft_mod.time.monotonic = lambda: clock["t"]
        craft_mod.GetClipboardSequenceNumber = lambda: seq["n"]
        craft_mod.pyperclip = FakeClip
        craft_mod.keyboard_controller = DummyKb()
        craft_mod.Key = make_dummy_key()
        craft_mod.require_game_foreground = lambda: True
        craft_mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
        def fake_set(x, y):
            set_cursor_calls.append((x, y))
            cursor[0], cursor[1] = x, y
            return True
        craft_mod.set_cursor_pos_windows_api = fake_set
        craft_mod.nudge_mouse_hover = lambda x=None, y=None: (nudge_calls.append((x, y)), True)[1]
        def fake_click(button="left"):
            if button == "right":
                right_clicks.append(tuple(cursor))
                if tuple(cursor) == (120, 220):
                    stuck_currency["active"] = False
            return True
        craft_mod.click_mouse = fake_click
        def wrapped_wait(*args, **kwargs):
            if not craft_mod.__dict__.get("_clipboard_copy_probe_mode"):
                observed_had_retry.append(bool(kwargs.get("had_retry", False)))
                observed_timeouts.append(round(float(kwargs.get("timeout_seconds", 0.0)) * 1000, 1))
            return common.wait_for_clipboard_sequence_change(*args, **kwargs)
        craft_mod.wait_for_clipboard_sequence_change = wrapped_wait
        craft_mod.wait_for_parse_result = lambda _req_id=None: {"rarity": "稀有", "name": clip_text["v"].splitlines()[-1]}

        out = craft_mod.read_current_item()
        return {
            "out": out,
            "set_cursor_calls": set_cursor_calls,
            "nudge_calls": nudge_calls,
            "right_clicks": right_clicks,
            "observed_had_retry": observed_had_retry,
            "observed_timeouts": observed_timeouts,
            "settle_before_ms": round(settle_before * 1000, 1),
            "settle_after_ms": round(craft_mod.current_post_currency_settle_seconds() * 1000, 1),
            "anomalies": craft_mod._adaptive_hover_controller.anomaly_count,
            "backoff_ms": round(craft_mod._adaptive_hover_controller.clipboard_timeout_backoff_ms, 1),
            "sleeps": sleeps,
        }
    finally:
        craft_mod.time.sleep = orig_sleep
        craft_mod.time.monotonic = orig_monotonic
        craft_mod.GetClipboardSequenceNumber = orig_seq
        craft_mod.pyperclip = orig_clip
        craft_mod.keyboard_controller = orig_kb
        craft_mod.Key = orig_key
        craft_mod.require_game_foreground = orig_fg
        craft_mod.get_cursor_pos_windows_api = orig_get_pos
        craft_mod.set_cursor_pos_windows_api = orig_set_pos
        craft_mod.nudge_mouse_hover = orig_nudge
        craft_mod.click_mouse = orig_click
        craft_mod.wait_for_clipboard_sequence_change = orig_wait_seq
        craft_mod.wait_for_parse_result = orig_wait_parse
        craft_mod._ensure_pipe_reader = orig_ensure_pipe
        if orig_pipe_env is None:
            craft_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
        else:
            craft_mod.os.environ["POE_PARSE_TRANSPORT"] = orig_pipe_env

# 2. 洗图协同：read_current_rolling_target 重试透传 had_retry=True，成功时不扣退避不推进连胜
map_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "auto", "operationDelayMs": 40},
})
map_mod.is_running = True
map_mod.fatal_error_reason = None
map_mod.use_windows_api = True
map_mod.map_config = {"targetKind": "atlas", "method": "chaos"}
map_cursor = [500, 600]
map_clock = {"t": 0.0}
map_seq = {"n": 10}
map_clip = {"v": "OLD_MAP"}
map_had_retry_seen = []
map_calls = {"n": 0}
orig_m_sleep = map_mod.time.sleep
orig_m_mono = map_mod.time.monotonic
orig_m_seq = map_mod.GetClipboardSequenceNumber
orig_m_clip = map_mod.pyperclip
orig_m_kb = map_mod.keyboard_controller
orig_m_key = map_mod.Key
orig_m_fg = map_mod.require_game_foreground
orig_m_gp = map_mod.get_cursor_pos_windows_api
orig_m_sp = map_mod.set_cursor_pos_windows_api
orig_m_nudge = map_mod.nudge_mouse_hover
orig_m_ws = map_mod.wait_for_clipboard_sequence_change
orig_m_wp = map_mod.wait_for_parse_result
orig_m_ep = map_mod._ensure_pipe_reader
orig_m_env = map_mod.os.environ.get("POE_PARSE_TRANSPORT")
try:
    map_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    map_mod._ensure_pipe_reader = lambda: None
    map_mod.time.sleep = lambda s: map_clock.__setitem__("t", map_clock["t"] + max(0.0, float(s)))
    map_mod.time.monotonic = lambda: map_clock["t"]
    map_mod.GetClipboardSequenceNumber = lambda: map_seq["n"]
    map_mod.pyperclip = type("C", (), {"paste": staticmethod(lambda: map_clip["v"])})
    class MapKb:
        def press(self, k):
            if k == "c":
                map_calls["n"] += 1
                if map_calls["n"] >= 2:
                    map_seq["n"] += 1
                    map_clip["v"] = "物品类别: 异界地图\\n稀 有 度: 稀有\\n洗图重试恢复图"
        def release(self, _k): pass
    map_mod.keyboard_controller = MapKb()
    map_mod.Key = make_dummy_key()
    map_mod.require_game_foreground = lambda: True
    map_mod.get_cursor_pos_windows_api = lambda: tuple(map_cursor)
    map_mod.set_cursor_pos_windows_api = lambda x, y: (map_cursor.__setitem__(0, x), map_cursor.__setitem__(1, y), True)[2]
    map_mod.nudge_mouse_hover = lambda *_a, **_kw: True
    def map_wrapped_wait(*args, **kwargs):
        map_had_retry_seen.append(bool(kwargs.get("had_retry", False)))
        return common.wait_for_clipboard_sequence_change(*args, **kwargs)
    map_mod.wait_for_clipboard_sequence_change = map_wrapped_wait
    map_mod.wait_for_parse_result = lambda _req_id=None: {"category": "异界地图", "rarity": "稀有", "name": "洗图重试恢复图", "itemTier": 16}
    map_res = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=("chaos",))
    map_backoff_after = round(map_mod._adaptive_hover_controller.clipboard_timeout_backoff_ms, 1)
    map_streak_after = map_mod._adaptive_hover_controller.success_streak
finally:
    map_mod.time.sleep = orig_m_sleep
    map_mod.time.monotonic = orig_m_mono
    map_mod.GetClipboardSequenceNumber = orig_m_seq
    map_mod.pyperclip = orig_m_clip
    map_mod.keyboard_controller = orig_m_kb
    map_mod.Key = orig_m_key
    map_mod.require_game_foreground = orig_m_fg
    map_mod.get_cursor_pos_windows_api = orig_m_gp
    map_mod.set_cursor_pos_windows_api = orig_m_sp
    map_mod.nudge_mouse_hover = orig_m_nudge
    map_mod.wait_for_clipboard_sequence_change = orig_m_ws
    map_mod.wait_for_parse_result = orig_m_wp
    map_mod._ensure_pipe_reader = orig_m_ep
    if orig_m_env is None:
        map_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        map_mod.os.environ["POE_PARSE_TRANSPORT"] = orig_m_env

print(json.dumps({
    "craft_clamped_move_ms": craft_clamped_move_ms,
    "craft_phys_l0": craft_phys_l0,
    "craft_phys_l1": craft_phys_l1,
    "craft_phys_l2": craft_phys_l2,
    "craft_phys_l3": craft_phys_l3,
    "fast": run_craft_read_scenario("fast_zero_anomaly"),
    "drift": run_craft_read_scenario("drift_attempt0"),
    "probe_clean": run_craft_read_scenario("probe_clean_no_right_click"),
    "probe_stuck": run_craft_read_scenario("probe_stuck_and_clear"),
    "attempt3": run_craft_read_scenario("attempt3_fallback"),
    "all_locked": run_craft_read_scenario("all_clipboard_locked"),
    "all_no_resp": run_craft_read_scenario("all_no_response"),
    "map_res": map_res,
    "map_had_retry_seen": map_had_retry_seen,
    "map_backoff_after": map_backoff_after,
    "map_streak_after": map_streak_after,
}, ensure_ascii=False))
`)

  // 1. 做装 60Hz 底线钳位 + 异常阶梯脉宽
  assert.equal(result.craft_clamped_move_ms, 22, '做装历史 10ms 画像应被平滑钳位至 22ms')
  assert.deepEqual(result.craft_phys_l0, [18, 18, 18, 18, 12])
  assert.deepEqual(result.craft_phys_l1, [25, 24, 24, 20, 20])
  assert.deepEqual(result.craft_phys_l2, [32, 34, 34, 26, 26])
  assert.deepEqual(result.craft_phys_l3, [40, 44, 44, 32, 32])

  // 2. 高配零异常路径：零多余移鼠、零退避、零异常、had_retry=False、不抬升生效等待
  assert.equal(result.fast.out.name, '高配秒读戒指')
  assert.deepEqual(result.fast.set_cursor_calls, [], '光标已在容差内时 Attempt 0 不得多余移动鼠标')
  assert.deepEqual(result.fast.right_clicks, [])
  assert.deepEqual(result.fast.observed_had_retry, [false])
  assert.equal(result.fast.anomalies, 0)
  assert.equal(result.fast.settle_after_ms, result.fast.settle_before_ms)

  // 3. Attempt 0 光标漂移自动回位
  assert.equal(result.drift.out.name, '回位成功戒指')
  assert.deepEqual(result.drift.set_cursor_calls, [[500, 600]], '光标漂移出 2px 容差时 Attempt 0 应先自动回位')
  assert.equal(result.drift.anomalies, 0)

  // 4. Attempt 2 探活通货格分支 A：通货格复制成功 -> 绝不右键任何格子，回到目标格 force_hover 2px 微移后读出并上调生效等待
  assert.equal(result.probe_clean.out.name, '探活无粘滞后恢复戒指')
  assert.deepEqual(result.probe_clean.right_clicks, [], '通货格探活成功时绝不得右键装备格或通货格')
  assert.ok(result.probe_clean.set_cursor_calls.some(([x, y]) => x === 498 && y === 600), '重试 force_hover 应触发 2px 格内微移')
  assert.ok(result.probe_clean.set_cursor_calls.some(([x, y]) => x === 120 && y === 220), 'Attempt 2 应先移至通货格探活')
  assert.deepEqual(result.probe_clean.observed_had_retry, [false, true, true])
  assert.ok(result.probe_clean.observed_timeouts[1] >= 260 && result.probe_clean.observed_timeouts[2] >= 420)
  assert.ok(result.probe_clean.settle_after_ms > result.probe_clean.settle_before_ms, '重试恢复成功后必须上调 wait_after_currency_apply')

  // 5. Attempt 2 探活通货格分支 B：通货格亦无响应 -> 仅在通货格原位右键取消粘滞，绝不对装备格右键，回装备格读出
  assert.equal(result.probe_stuck.out.name, '右键通货格脱困成功戒指')
  assert.deepEqual(result.probe_stuck.right_clicks, [[120, 220]], '实锤粘滞后仅可在通货格原位右键安全取消，绝不可右键装备格')
  assert.ok(result.probe_stuck.settle_after_ms > result.probe_stuck.settle_before_ms)

  // 6. Attempt 3 最终保底（600ms 超时）恢复
  assert.equal(result.attempt3.out.name, '第4次保底恢复戒指')
  assert.deepEqual(result.attempt3.observed_had_retry, [false, true, true, true])
  assert.ok(result.attempt3.observed_timeouts[3] >= 600, `Attempt 3 应使用 >=600ms 保底超时，实际 ${result.attempt3.observed_timeouts[3]}ms`)

  // 7. 全部失败时清晰区分剪贴板占锁 vs 悬停/粘滞无响应，且剪贴板占锁时不误右键
  assert.match(result.all_locked.out.error, /读取物品信息失败.*剪贴板持续被其他软件占用/)
  assert.deepEqual(result.all_locked.right_clicks, [], '系统剪贴板被占锁时绝不得误触发右键脱困')
  assert.match(result.all_no_resp.out.error, /读取物品信息失败.*未响应 Ctrl\+C/)

  // 8. 洗图协同：重试透传 had_retry=True，成功不扣减退避且不推进连胜
  assert.equal(result.map_res.name, '洗图重试恢复图')
  assert.deepEqual(result.map_had_retry_seen, [false, true])
  assert.ok(result.map_backoff_after >= 80, `洗图重试成功不应扣减退避，实际 ${result.map_backoff_after}ms`)
  assert.equal(result.map_streak_after, 0, '洗图重试成功不应推进 success_streak')
})

test('Item 714 盲审 P1-1 & P1-2 回归：通货格探活严格白名单与自适应超时、auto-scan 切格重置与单次抖动不重复计异常', () => {
  const result = runPython(`
import json, types
import crafting_template as craft_mod
import map_rolling_template as map_mod
import poe_runtime_common as common

def make_dummy_key():
    class DummyKey:
        ctrl = "ctrl"
        shift = "shift"
        alt = "alt"
        shift_l = "shift_l"
        shift_r = "shift_r"
        ctrl_l = "ctrl_l"
        ctrl_r = "ctrl_r"
        alt_l = "alt_l"
        alt_r = "alt_r"
    return DummyKey

# --- P1-1a: clipboard-empty 不进入通货格探活也不右键 ---
craft_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "auto", "operationDelayMs": 40},
    "positions": {"item": {"x": 500, "y": 600}, "currencies": {"chaos": {"x": 120, "y": 220}}},
})
craft_mod.is_running = True
craft_mod.fatal_error_reason = None
craft_mod.use_windows_api = True
craft_mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "chaos"}

empty_cursor = [500, 600]
empty_seq = {"n": 10}
empty_clock = {"t": 0.0}
empty_moves = []
empty_right_clicks = []

orig_sleep = craft_mod.time.sleep
orig_mono = craft_mod.time.monotonic
orig_seq = craft_mod.GetClipboardSequenceNumber
orig_clip = craft_mod.pyperclip
orig_kb = craft_mod.keyboard_controller
orig_key = craft_mod.Key
orig_fg = craft_mod.require_game_foreground
orig_gp = craft_mod.get_cursor_pos_windows_api
orig_sp = craft_mod.set_cursor_pos_windows_api
orig_nudge = craft_mod.nudge_mouse_hover
orig_click = craft_mod.click_mouse
orig_ws = craft_mod.wait_for_clipboard_sequence_change
orig_wp = craft_mod.wait_for_parse_result
orig_ep = craft_mod._ensure_pipe_reader
orig_env = craft_mod.os.environ.get("POE_PARSE_TRANSPORT")

try:
    craft_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    craft_mod._ensure_pipe_reader = lambda: None
    craft_mod.time.sleep = lambda s: empty_clock.__setitem__("t", empty_clock["t"] + max(0.0, float(s)))
    craft_mod.time.monotonic = lambda: empty_clock["t"]
    craft_mod.GetClipboardSequenceNumber = lambda: empty_seq["n"]
    craft_mod.pyperclip = type("EmptyClip", (), {"paste": staticmethod(lambda: "")})
    class EmptyKb:
        def press(self, k):
            if k == "c":
                empty_seq["n"] += 1
        def release(self, _k): pass
    craft_mod.keyboard_controller = EmptyKb()
    craft_mod.Key = make_dummy_key()
    craft_mod.require_game_foreground = lambda: True
    craft_mod.get_cursor_pos_windows_api = lambda: tuple(empty_cursor)
    def set_empty_cursor(x, y):
        empty_moves.append((x, y))
        empty_cursor[0], empty_cursor[1] = x, y
        return True
    craft_mod.set_cursor_pos_windows_api = set_empty_cursor
    craft_mod.nudge_mouse_hover = lambda *_a, **_kw: True
    craft_mod.click_mouse = lambda btn="left": (empty_right_clicks.append(tuple(empty_cursor)) if btn == "right" else None, True)[1]
    craft_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(*a, **kw)
    empty_read_out = craft_mod.read_current_item()
finally:
    craft_mod.time.sleep = orig_sleep
    craft_mod.time.monotonic = orig_mono
    craft_mod.GetClipboardSequenceNumber = orig_seq
    craft_mod.pyperclip = orig_clip
    craft_mod.keyboard_controller = orig_kb
    craft_mod.Key = orig_key
    craft_mod.require_game_foreground = orig_fg
    craft_mod.get_cursor_pos_windows_api = orig_gp
    craft_mod.set_cursor_pos_windows_api = orig_sp
    craft_mod.nudge_mouse_hover = orig_nudge
    craft_mod.click_mouse = orig_click
    craft_mod.wait_for_clipboard_sequence_change = orig_ws
    craft_mod.wait_for_parse_result = orig_wp
    craft_mod._ensure_pipe_reader = orig_ep
    if orig_env is None:
        craft_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        craft_mod.os.environ["POE_PARSE_TRANSPORT"] = orig_env

# --- P1-1b: _probe_and_clear_stuck_currency_cursor 严格白名单 + 自适应超时 >= 0.26s + force_hover=True ---
craft_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "auto", "operationDelayMs": 40},
})
craft_mod.is_running = True
# 先累计 3 次异常，把自适应超时推高到 > 260ms，验证探活遵循自适应超时而非硬编码 120ms
for _ in range(3):
    craft_mod._adaptive_hover_controller.record_anomaly("slow")
expected_adaptive_probe_ms = round(craft_mod._adaptive_hover_controller.clipboard_timeout_seconds(expected_non_empty=True) * 1000, 1)

probe_cases = {}
orig_move = craft_mod.move_mouse
orig_capture = craft_mod.capture_clipboard_text
orig_click2 = craft_mod.click_mouse
orig_fg2 = craft_mod.require_game_foreground
orig_sleep2 = craft_mod.time.sleep
try:
    craft_mod.require_game_foreground = lambda: True
    craft_mod.time.sleep = lambda _s: None
    for case_name, fake_fail_info in [
        ("none_fail", None),
        ("empty_fail", {"reason": "clipboard-empty"}),
        ("locked_fail", {"reason": "clipboard-locked"}),
        ("seq_unchanged", {"reason": "sequence-unchanged"}),
    ]:
        move_records = []
        right_clicks = []
        observed_timeout = []
        def fake_move(x, y, force_hover=False):
            move_records.append({"x": x, "y": y, "force_hover": bool(force_hover)})
            return True
        def fake_capture(allow_unchanged_text=False):
            observed_timeout.append(round(float(craft_mod.__dict__.get("_clipboard_copy_min_timeout_seconds") or 0) * 1000, 1))
            craft_mod._last_clipboard_failure_info = fake_fail_info
            return False
        craft_mod.move_mouse = fake_move
        craft_mod.capture_clipboard_text = fake_capture
        craft_mod.click_mouse = lambda btn="left": (right_clicks.append(btn), True)[1]
        status = craft_mod._probe_and_clear_stuck_currency_cursor({"x": 120, "y": 220})
        probe_cases[case_name] = {
            "status": status,
            "moves": move_records,
            "right_clicks": right_clicks,
            "timeout_ms": observed_timeout[0] if observed_timeout else 0,
        }
    # 无控制器时下限也必须 >= 260ms
    craft_mod._adaptive_hover_controller = None
    manual_timeout = []
    craft_mod.move_mouse = lambda x, y, force_hover=False: True
    def fake_capture_manual(allow_unchanged_text=False):
        manual_timeout.append(round(float(craft_mod.__dict__.get("_clipboard_copy_min_timeout_seconds") or 0) * 1000, 1))
        craft_mod._last_clipboard_failure_info = None
        return False
    craft_mod.capture_clipboard_text = fake_capture_manual
    craft_mod._probe_and_clear_stuck_currency_cursor({"x": 120, "y": 220})
    manual_probe_timeout_ms = manual_timeout[0]
finally:
    craft_mod.move_mouse = orig_move
    craft_mod.capture_clipboard_text = orig_capture
    craft_mod.click_mouse = orig_click2
    craft_mod.require_game_foreground = orig_fg2
    craft_mod.time.sleep = orig_sleep2

# --- P1-1c: run_auto_scan_batch 每格开始重置 last_applied_currency_pos ---
craft_mod.apply_runtime_config({
    "mode": "items",
    "craftingKind": "general",
    "positions": {"item": {"x": 0, "y": 0}, "currencies": {"chaos": {"x": 120, "y": 220}}},
    "crafting": {"affix": {"enabled": True}, "socket": {"enabled": False}, "eldritch": {"enabled": False}},
    "batchConfig": {
        "enabled": True, "mode": "auto-scan", "batchId": "auto-reset-pos",
        "categoryIds": ["ring"],
        "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 50, "h": 50}},
    },
})
craft_mod.is_running = True
craft_mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "chaos"}
seen_pos_on_slot = []
orig_mm = craft_mod.move_mouse
orig_cap = craft_mod.capture_clipboard_text
orig_disp = craft_mod._dispatch_clipboard_parse
orig_wp2 = craft_mod.wait_for_parse_result
orig_craft_one = craft_mod.craft_one_item
orig_clip3 = craft_mod.pyperclip
try:
    craft_mod.pyperclip = types.SimpleNamespace(copy=lambda _s: None)
    craft_mod.move_mouse = lambda x, y, force_hover=False: True
    def capture_slot(allow_unchanged_text=False):
        pos_tuple = (craft_mod.item_position["x"], craft_mod.item_position["y"])
        if pos_tuple in ((100, 100), (100, 150)):
            seen_pos_on_slot.append({"slot": pos_tuple, "last_applied": craft_mod.last_applied_currency_pos})
            return "RING_1" if pos_tuple == (100, 100) else "RING_2"
        return False
    craft_mod.capture_clipboard_text = capture_slot
    craft_mod._dispatch_clipboard_parse = lambda text: 1 if text == "RING_1" else 2
    craft_mod.wait_for_parse_result = lambda req_id=None: {
        "category": "戒指", "baseName": "海灵戒指", "name": f"戒指{req_id}", "level": 85, "footprint": {"width": 1, "height": 1}
    }
    def fake_craft_one(initial, *_a):
        # 模拟制作第 1 件时写入了 last_applied_currency_pos
        craft_mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "chaos"}
        return True
    craft_mod.craft_one_item = fake_craft_one
    craft_mod.run_auto_scan_batch(True, False, False)
finally:
    craft_mod.move_mouse = orig_mm
    craft_mod.capture_clipboard_text = orig_cap
    craft_mod._dispatch_clipboard_parse = orig_disp
    craft_mod.wait_for_parse_result = orig_wp2
    craft_mod.craft_one_item = orig_craft_one
    craft_mod.pyperclip = orig_clip3

# --- P1-2: 单次抖动（Attempt 0 失败 -> Attempt 1 恢复）仅计 1 次 anomaly_count（停在 L1）+ 纯预检不上调生效等待 ---
def run_single_glitch_craft(preflight_only=False):
    craft_mod.apply_runtime_config({
        "serverId": "cn",
        "language": "zh-CN",
        "timing": {"timingMode": "auto", "operationDelayMs": 40},
        "positions": {"item": {"x": 500, "y": 600}, "currencies": {"chaos": {"x": 120, "y": 220}}},
    })
    craft_mod.is_running = True
    craft_mod.fatal_error_reason = None
    craft_mod.use_windows_api = True
    craft_mod._post_currency_settle_seconds = None
    craft_mod.seen_item_texts.clear()
    craft_mod.last_applied_currency_pos = None if preflight_only else {"x": 120, "y": 220, "currency": "chaos"}
    settle_before = craft_mod.current_post_currency_settle_seconds()
    cursor = [500, 600]
    clock = {"t": 0.0}
    seq = {"n": 10}
    clip = {"v": "OLD"}
    presses = {"n": 0}

    o_sl = craft_mod.time.sleep
    o_mo = craft_mod.time.monotonic
    o_sq = craft_mod.GetClipboardSequenceNumber
    o_cl = craft_mod.pyperclip
    o_kb = craft_mod.keyboard_controller
    o_ky = craft_mod.Key
    o_fg = craft_mod.require_game_foreground
    o_gp = craft_mod.get_cursor_pos_windows_api
    o_sp = craft_mod.set_cursor_pos_windows_api
    o_nu = craft_mod.nudge_mouse_hover
    o_ws = craft_mod.wait_for_clipboard_sequence_change
    o_wp = craft_mod.wait_for_parse_result
    o_ep = craft_mod._ensure_pipe_reader
    o_ev = craft_mod.os.environ.get("POE_PARSE_TRANSPORT")
    try:
        craft_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
        craft_mod._ensure_pipe_reader = lambda: None
        craft_mod.time.sleep = lambda s: clock.__setitem__("t", clock["t"] + max(0.0, float(s)))
        craft_mod.time.monotonic = lambda: clock["t"]
        craft_mod.GetClipboardSequenceNumber = lambda: seq["n"]
        craft_mod.pyperclip = type("C", (), {"paste": staticmethod(lambda: clip["v"])})
        class GlitchKb:
            def press(self, k):
                if k == "c":
                    presses["n"] += 1
                    if presses["n"] >= 2:
                        seq["n"] += 1
                        clip["v"] = "物品类别: 戒指\\n稀 有 度: 稀有\\n单次抖动恢复戒指"
            def release(self, _k): pass
        craft_mod.keyboard_controller = GlitchKb()
        craft_mod.Key = make_dummy_key()
        craft_mod.require_game_foreground = lambda: True
        craft_mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
        craft_mod.set_cursor_pos_windows_api = lambda x, y: (cursor.__setitem__(0, x), cursor.__setitem__(1, y), True)[2]
        craft_mod.nudge_mouse_hover = lambda *_a, **_kw: True
        craft_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(*a, **kw)
        craft_mod.wait_for_parse_result = lambda _req_id=None: {"rarity": "稀有", "name": "单次抖动恢复戒指"}
        out = craft_mod.read_current_item(allow_unchanged_text=preflight_only, verify_freshness=not preflight_only)
        ctrl = craft_mod._adaptive_hover_controller
        return {
            "out": out,
            "anomalies": ctrl.anomaly_count,
            "phys_ms": [round(v * 1000, 1) for v in ctrl.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)],
            "session_floor_ms": round(ctrl.session_min_move_delay_ms, 1),
            "settle_before_ms": round(settle_before * 1000, 1),
            "settle_after_ms": round(craft_mod.current_post_currency_settle_seconds() * 1000, 1),
        }
    finally:
        craft_mod.time.sleep = o_sl
        craft_mod.time.monotonic = o_mo
        craft_mod.GetClipboardSequenceNumber = o_sq
        craft_mod.pyperclip = o_cl
        craft_mod.keyboard_controller = o_kb
        craft_mod.Key = o_ky
        craft_mod.require_game_foreground = o_fg
        craft_mod.get_cursor_pos_windows_api = o_gp
        craft_mod.set_cursor_pos_windows_api = o_sp
        craft_mod.nudge_mouse_hover = o_nu
        craft_mod.wait_for_clipboard_sequence_change = o_ws
        craft_mod.wait_for_parse_result = o_wp
        craft_mod._ensure_pipe_reader = o_ep
        if o_ev is None:
            craft_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
        else:
            craft_mod.os.environ["POE_PARSE_TRANSPORT"] = o_ev

# 洗图单次抖动同样只计 1 次 anomaly_count 且上调生效等待
map_mod.apply_runtime_config({
    "serverId": "cn",
    "language": "zh-CN",
    "timing": {"timingMode": "auto", "operationDelayMs": 40},
})
map_mod.is_running = True
map_mod.fatal_error_reason = None
map_mod.use_windows_api = True
map_mod._post_currency_settle_seconds = None
map_mod.map_config = {"targetKind": "atlas", "method": "chaos"}
map_settle_before = map_mod.current_post_currency_settle_seconds()
m_cursor = [500, 600]
m_clock = {"t": 0.0}
m_seq = {"n": 10}
m_clip = {"v": "OLD_MAP"}
m_presses = {"n": 0}
om_sl = map_mod.time.sleep
om_mo = map_mod.time.monotonic
om_sq = map_mod.GetClipboardSequenceNumber
om_cl = map_mod.pyperclip
om_kb = map_mod.keyboard_controller
om_ky = map_mod.Key
om_fg = map_mod.require_game_foreground
om_gp = map_mod.get_cursor_pos_windows_api
om_sp = map_mod.set_cursor_pos_windows_api
om_nu = map_mod.nudge_mouse_hover
om_ws = map_mod.wait_for_clipboard_sequence_change
om_wp = map_mod.wait_for_parse_result
om_ep = map_mod._ensure_pipe_reader
om_ev = map_mod.os.environ.get("POE_PARSE_TRANSPORT")
try:
    map_mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    map_mod._ensure_pipe_reader = lambda: None
    map_mod.time.sleep = lambda s: m_clock.__setitem__("t", m_clock["t"] + max(0.0, float(s)))
    map_mod.time.monotonic = lambda: m_clock["t"]
    map_mod.GetClipboardSequenceNumber = lambda: m_seq["n"]
    map_mod.pyperclip = type("MC", (), {"paste": staticmethod(lambda: m_clip["v"])})
    class MGlitchKb:
        def press(self, k):
            if k == "c":
                m_presses["n"] += 1
                if m_presses["n"] >= 2:
                    m_seq["n"] += 1
                    m_clip["v"] = "物品类别: 异界地图\\n稀 有 度: 稀有\\n单次抖动恢复图"
        def release(self, _k): pass
    map_mod.keyboard_controller = MGlitchKb()
    map_mod.Key = make_dummy_key()
    map_mod.require_game_foreground = lambda: True
    map_mod.get_cursor_pos_windows_api = lambda: tuple(m_cursor)
    map_mod.set_cursor_pos_windows_api = lambda x, y: (m_cursor.__setitem__(0, x), m_cursor.__setitem__(1, y), True)[2]
    map_mod.nudge_mouse_hover = lambda *_a, **_kw: True
    map_mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(*a, **kw)
    map_mod.wait_for_parse_result = lambda _req_id=None: {"category": "异界地图", "rarity": "稀有", "name": "单次抖动恢复图", "itemTier": 16}
    map_glitch_out = map_mod.read_current_rolling_target(500, 600, attempts=3, currencies_to_verify=("chaos",))
    map_glitch_anomalies = map_mod._adaptive_hover_controller.anomaly_count
    map_glitch_phys = [round(v * 1000, 1) for v in map_mod._adaptive_hover_controller.physical_timing_seconds(0.02, 0.015, 0.015, 0.01)]
    map_settle_after = map_mod.current_post_currency_settle_seconds()
finally:
    map_mod.time.sleep = om_sl
    map_mod.time.monotonic = om_mo
    map_mod.GetClipboardSequenceNumber = om_sq
    map_mod.pyperclip = om_cl
    map_mod.keyboard_controller = om_kb
    map_mod.Key = om_ky
    map_mod.require_game_foreground = om_fg
    map_mod.get_cursor_pos_windows_api = om_gp
    map_mod.set_cursor_pos_windows_api = om_sp
    map_mod.nudge_mouse_hover = om_nu
    map_mod.wait_for_clipboard_sequence_change = om_ws
    map_mod.wait_for_parse_result = om_wp
    map_mod._ensure_pipe_reader = om_ep
    if om_ev is None:
        map_mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        map_mod.os.environ["POE_PARSE_TRANSPORT"] = om_ev

print(json.dumps({
    "empty_read_out": empty_read_out,
    "empty_moves": empty_moves,
    "empty_right_clicks": empty_right_clicks,
    "expected_adaptive_probe_ms": expected_adaptive_probe_ms,
    "probe_cases": probe_cases,
    "manual_probe_timeout_ms": manual_probe_timeout_ms,
    "seen_pos_on_slot": seen_pos_on_slot,
    "craft_glitch_post": run_single_glitch_craft(preflight_only=False),
    "craft_glitch_preflight": run_single_glitch_craft(preflight_only=True),
    "map_glitch_out": map_glitch_out,
    "map_glitch_anomalies": map_glitch_anomalies,
    "map_glitch_phys": map_glitch_phys,
    "map_settle_before_ms": round(map_settle_before * 1000, 1),
    "map_settle_after_ms": round(map_settle_after * 1000, 1),
}, ensure_ascii=False))
`)

  // P1-1a: clipboard-empty 不探活通货格、不右键
  assert.match(result.empty_read_out.error, /剪贴板写入为空/)
  assert.equal(result.empty_moves.some(([x, y]) => x === 120 && y === 220), false, 'clipboard-empty 实锤未粘滞，绝不得移至通货格探活')
  assert.deepEqual(result.empty_right_clicks, [], 'clipboard-empty 绝不得右键通货格')

  // P1-1b: _probe_and_clear_stuck_currency_cursor 严格白名单 + 自适应超时 >= 260ms + force_hover=True
  assert.ok(result.expected_adaptive_probe_ms >= 260)
  for (const name of ['none_fail', 'empty_fail', 'locked_fail']) {
    assert.deepEqual(result.probe_cases[name].right_clicks, [], `${name} 未满足 sequence-unchanged 白名单，绝不得右键`)
    assert.equal(result.probe_cases[name].moves[0].force_hover, true, '探活移至通货格必须启用 force_hover=True')
    assert.ok(result.probe_cases[name].timeout_ms >= result.expected_adaptive_probe_ms, `探活超时必须 >= 自适应超时 ${result.expected_adaptive_probe_ms}ms，实际 ${result.probe_cases[name].timeout_ms}ms`)
  }
  assert.equal(result.probe_cases.seq_unchanged.status, 'cursor-cleared')
  assert.deepEqual(result.probe_cases.seq_unchanged.right_clicks, ['right'])
  assert.ok(result.manual_probe_timeout_ms >= 260, `无控制器时探活超时也不得低于 260ms，实际 ${result.manual_probe_timeout_ms}ms`)

  // P1-1c: run_auto_scan_batch 每格开始重置 last_applied_currency_pos
  assert.equal(result.seen_pos_on_slot.length, 2)
  assert.equal(result.seen_pos_on_slot[0].last_applied, null, '第 1 格扫描前应重置残留 last_applied_currency_pos')
  assert.equal(result.seen_pos_on_slot[1].last_applied, null, '切到第 2 格扫描前必须重置上件物品的 last_applied_currency_pos')

  // P1-2: 单次抖动仅计 1 次 anomaly_count（停在 L1 而非直接跳 L2），且纯预检恢复不上调生效等待
  assert.equal(result.craft_glitch_post.out.name, '单次抖动恢复戒指')
  assert.equal(result.craft_glitch_post.anomalies, 1, '做装单次抖动恢复不得重复叠加 record_anomaly')
  assert.deepEqual(result.craft_glitch_post.phys_ms, [25, 24, 24, 20], '做装单次抖动应停在 L1 而非跳入 L2')
  assert.equal(result.craft_glitch_post.session_floor_ms, 32, '单次抖动本轮底线应锁在 28+4=32ms，而非二次累加至 45.8ms')
  assert.ok(result.craft_glitch_post.settle_after_ms > result.craft_glitch_post.settle_before_ms, '通货后抖动恢复应上调生效等待')

  assert.equal(result.craft_glitch_preflight.out.name, '单次抖动恢复戒指')
  assert.equal(result.craft_glitch_preflight.anomalies, 1)
  assert.equal(result.craft_glitch_preflight.settle_after_ms, result.craft_glitch_preflight.settle_before_ms, '纯预检读取恢复不得上调通货生效等待')

  assert.equal(result.map_glitch_out.name, '单次抖动恢复图')
  assert.equal(result.map_glitch_anomalies, 1, '洗图单次抖动恢复不得重复叠加 record_anomaly')
  assert.deepEqual(result.map_glitch_phys, [25, 24, 24, 20], '洗图单次抖动应停在 L1 而非跳入 L2')
  assert.ok(result.map_settle_after_ms > result.map_settle_before_ms)
})

test('Item 733 回归：洗图 4 级自适应读取恢复闭环、move_mouse 瞬态纠偏重试、必选通货预检补读与仓库页可纠偏配置标注', () => {
  const result = runPython(`
import io
import json
from contextlib import redirect_stdout
import map_rolling_template as map_mod
import crafting_template as craft_mod

# 1. 洗图 4 级自适应读取恢复闭环：前 3 次失败后第 4 次（260ms 退避 + 600ms 超时）兜底恢复；
#    且 clipboard-locked 时绝不误触发右键脱困
def run_map_4stage(scenario):
    map_mod.is_running = True
    map_mod.fatal_error_reason = None
    map_mod.map_config = {"targetKind": "atlas", "method": "chaos"}
    map_mod.use_windows_api = True
    map_mod._adaptive_hover_controller = None
    map_mod.mouse_move_delay = 0.0
    map_mod._last_clipboard_failure_info = {}
    sleeps = []
    timeouts = []
    right_clicks = []
    attempts_seen = {"n": 0}
    orig_sleep = map_mod.time.sleep
    orig_read_parse = map_mod.read_and_parse
    orig_wait_parse = map_mod.wait_for_parse_result
    orig_clear = map_mod.clear_stuck_currency_cursor
    orig_detect = map_mod.detect_depleted_currency
    try:
        map_mod.time.sleep = lambda s: sleeps.append(round(float(s), 4))
        def fake_read_parse(_x, _y, allow_unchanged_text=False, verify_freshness=None, force_hover=False):
            attempts_seen["n"] += 1
            timeouts.append(map_mod.__dict__.get("_clipboard_copy_min_timeout_seconds"))
            if scenario == "recover_on_4th":
                if attempts_seen["n"] < 4:
                    map_mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
                    return False
                return 404
            if scenario == "clipboard_locked_no_right_click":
                map_mod._last_clipboard_failure_info = {"reason": "clipboard-locked"}
                return False
            return False
        map_mod.read_and_parse = fake_read_parse
        map_mod.wait_for_parse_result = lambda _req_id=None: {"category": "异界地图", "rarity": "稀有", "name": "第四轮恢复图", "itemTier": 16}
        map_mod.clear_stuck_currency_cursor = lambda x, y: (right_clicks.append((x, y)), True)[1]
        map_mod.detect_depleted_currency = lambda *_a, **_kw: None
        out = map_mod.read_current_rolling_target(500, 600, currencies_to_verify=("chaos",))
        return {
            "out": out,
            "attempts": attempts_seen["n"],
            "sleeps": sleeps,
            "timeouts": timeouts,
            "right_clicks": right_clicks,
        }
    finally:
        map_mod.time.sleep = orig_sleep
        map_mod.read_and_parse = orig_read_parse
        map_mod.wait_for_parse_result = orig_wait_parse
        map_mod.clear_stuck_currency_cursor = orig_clear
        map_mod.detect_depleted_currency = orig_detect

stage4_recover = run_map_4stage("recover_on_4th")
stage4_locked = run_map_4stage("clipboard_locked_no_right_click")

# 2. move_mouse 瞬态偏离单次自动纠偏重试（洗图 + 做装），真实越界仍返回 False
def run_move_retry(mod, mode):
    mod.is_running = True
    mod.use_windows_api = True
    mod._adaptive_hover_controller = None
    mod.mouse_move_delay = 0.0
    calls = {"set": 0, "get": 0}
    orig_fg = mod.require_game_foreground
    orig_get = mod.get_cursor_pos_windows_api
    orig_set = mod.set_cursor_pos_windows_api
    orig_nudge = mod.nudge_mouse_hover
    orig_sleep = mod.time.sleep
    try:
        mod.require_game_foreground = lambda: True
        mod.nudge_mouse_hover = lambda *_a, **_kw: True
        mod.time.sleep = lambda _s: None
        def fake_set(x, y):
            calls["set"] += 1
            return True
        def fake_get():
            calls["get"] += 1
            # 第 1 次 get 是检查 in_target_vicinity，第 2 次是首次校验（模拟用户手微动偏离到 900,900）
            if calls["get"] == 1:
                return (100, 100)
            if calls["get"] == 2:
                return (900, 900)
            if mode == "transient_glitch":
                # 重试阶段：第 3 次检查 in_target_vicinity 返回偏离值，第 4 次复核命中目标
                return (900, 900) if calls["get"] == 3 else (320, 440)
            return (900, 900)
        mod.set_cursor_pos_windows_api = fake_set
        mod.get_cursor_pos_windows_api = fake_get
        return {"ok": mod.move_mouse(320, 440), "set_calls": calls["set"]}
    finally:
        mod.require_game_foreground = orig_fg
        mod.get_cursor_pos_windows_api = orig_get
        mod.set_cursor_pos_windows_api = orig_set
        mod.nudge_mouse_hover = orig_nudge
        mod.time.sleep = orig_sleep

move_results = {
    "map_transient": run_move_retry(map_mod, "transient_glitch"),
    "map_unreachable": run_move_retry(map_mod, "unreachable"),
    "craft_transient": run_move_retry(craft_mod, "transient_glitch"),
    "craft_unreachable": run_move_retry(craft_mod, "unreachable"),
}

# 3. preflight_required_currencies 必选通货首次复制超时自动 force_hover + 240ms 补读 1 次
def run_preflight_retry(mod, fail_both=False):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.required_currency_types = ["wisdom"]
    mod.currency_positions = {"wisdom": {"x": 200, "y": 300}}
    mod.currency_expected_names = {"wisdom": ["知识卷轴"]}
    mod.verified_currency_types = set()
    if hasattr(mod, "stash_tab_selection"):
        mod.stash_tab_selection = {"enabled": False}
    if hasattr(mod, "map_config"):
        mod.map_config = {"method": "alchemy"}
    move_calls = []
    copy_calls = []
    seq = {"n": 10}
    orig_move = mod.move_mouse
    orig_send = mod.send_copy_command
    orig_seq = mod.GetClipboardSequenceNumber
    orig_clip = mod.pyperclip
    orig_eval = mod.evaluate_currency_clipboard
    orig_sleep = mod.time.sleep
    orig_sound = mod.play_error_sound
    orig_rel = mod.release_all_keys
    buf = io.StringIO()
    try:
        mod.time.sleep = lambda _s: None
        mod.play_error_sound = lambda: None
        mod.release_all_keys = lambda: None
        mod.GetClipboardSequenceNumber = lambda: seq["n"]
        mod.pyperclip = type("Clip", (), {"paste": staticmethod(lambda: "OLD")})
        def fake_move(x, y, force_hover=False):
            move_calls.append({"x": x, "y": y, "force_hover": bool(force_hover)})
            return True
        def fake_send(_seq_before, _before_text, allow_unchanged_text=False):
            copy_calls.append({
                "min_timeout": mod.__dict__.get("_clipboard_copy_min_timeout_seconds"),
                "had_retry": bool(mod.__dict__.get("_clipboard_copy_had_retry", False)),
            })
            if fail_both or len(copy_calls) == 1:
                return False
            seq["n"] += 1
            return "物品类别: 可堆叠通货\\n知识卷轴\\n堆叠数量: 40/40"
        mod.move_mouse = fake_move
        mod.send_copy_command = fake_send
        mod.evaluate_currency_clipboard = lambda _cur, _txt: {"matched": True, "rawName": "知识卷轴", "stackSize": 40}
        with redirect_stdout(buf):
            ok = mod.preflight_required_currencies()
        events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
        return {"ok": ok, "move_calls": move_calls, "copy_calls": copy_calls, "events": events}
    finally:
        mod.move_mouse = orig_move
        mod.send_copy_command = orig_send
        mod.GetClipboardSequenceNumber = orig_seq
        mod.pyperclip = orig_clip
        mod.evaluate_currency_clipboard = orig_eval
        mod.time.sleep = orig_sleep
        mod.play_error_sound = orig_sound
        mod.release_all_keys = orig_rel

preflight_results = {
    "map_recover": run_preflight_retry(map_mod, fail_both=False),
    "map_fail": run_preflight_retry(map_mod, fail_both=True),
    "craft_recover": run_preflight_retry(craft_mod, fail_both=False),
}

# 4. select_currency_stash_tab 对可纠偏配置失败附带 configurationIssueId='stash-tab.currency'，真实 OCR 失败不附带
def run_stash_event(mod, mode, code, reason):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.stash_tab_selection = {"enabled": True, "names": {"currency": "通货"}}
    mod.required_currency_types = []
    orig_runner = mod.run_stash_tab_selector_subprocess
    orig_sound = mod.play_error_sound
    orig_rel = mod.release_all_keys
    buf = io.StringIO()
    try:
        mod.play_error_sound = lambda: None
        mod.release_all_keys = lambda: None
        mod.run_stash_tab_selector_subprocess = lambda **_kw: {"success": False, "code": code, "reason": reason}
        with redirect_stdout(buf):
            ok = mod.select_currency_stash_tab(mode)
        events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
        return {"ok": ok, "event": events[-1] if events else None}
    finally:
        mod.run_stash_tab_selector_subprocess = orig_runner
        mod.play_error_sound = orig_sound
        mod.release_all_keys = orig_rel

stash_events = {
    "map_not_found": run_stash_event(map_mod, "map", "target-not-found", "未找到通货仓库页；请确认已返回根目录且名称映射正确"),
    "map_ocr_failed": run_stash_event(map_mod, "map", "ocr-failed", "仓库页文字识别失败"),
    "craft_not_found": run_stash_event(craft_mod, "items", "target-not-found", "未找到通货仓库页；请确认已返回根目录且名称映射正确"),
}

print(json.dumps({
    "stage4_recover": stage4_recover,
    "stage4_locked": stage4_locked,
    "move_results": move_results,
    "preflight_results": preflight_results,
    "stash_events": stash_events,
}, ensure_ascii=False))
`)

  // 1. 洗图 4 级自适应读取恢复闭环
  assert.equal(result.stage4_recover.out.name, '第四轮恢复图')
  assert.equal(result.stage4_recover.attempts, 4)
  assert.deepEqual(result.stage4_recover.sleeps, [0.08, 0.16, 0.26])
  assert.deepEqual(result.stage4_recover.timeouts, [null, 0.26, 0.42, 0.6])
  assert.deepEqual(result.stage4_recover.right_clicks, [[500, 600]], 'sequence-unchanged 在第 3 轮应执行 1 次粘滞脱困，且第 4 轮兜底成功')
  assert.equal(result.stage4_locked.attempts, 4)
  assert.deepEqual(result.stage4_locked.right_clicks, [], 'clipboard-locked 绝不得误触右键脱困')

  // 2. move_mouse 瞬态偏离单次自动纠偏重试
  assert.equal(result.move_results.map_transient.ok, true)
  assert.equal(result.move_results.map_transient.set_calls, 2)
  assert.equal(result.move_results.map_unreachable.ok, false)
  assert.equal(result.move_results.map_unreachable.set_calls, 2)
  assert.equal(result.move_results.craft_transient.ok, true)
  assert.equal(result.move_results.craft_unreachable.ok, false)

  // 3. preflight_required_currencies 必选通货首次复制超时自动 force_hover 补读
  assert.equal(result.preflight_results.map_recover.ok, true)
  assert.equal(result.preflight_results.map_recover.copy_calls.length, 2)
  assert.equal(result.preflight_results.map_recover.move_calls[1].force_hover, true)
  assert.equal(result.preflight_results.map_recover.copy_calls[1].min_timeout, 0.24)
  assert.equal(result.preflight_results.map_recover.copy_calls[1].had_retry, true)
  assert.equal(result.preflight_results.map_fail.ok, false)
  assert.equal(result.preflight_results.map_fail.events[0].failureCode, 'CURRENCY_NOT_FOUND')
  assert.equal(result.preflight_results.map_fail.events[0].configurationIssueId, 'currency.wisdom')
  assert.equal(result.preflight_results.craft_recover.ok, true)

  // 4. select_currency_stash_tab 可纠偏配置归类
  assert.equal(result.stash_events.map_not_found.event.configurationIssueId, 'stash-tab.currency')
  assert.equal(result.stash_events.map_not_found.event.failureCode, 'target-not-found')
  assert.equal(result.stash_events.map_ocr_failed.event.configurationIssueId, undefined)
  assert.equal(result.stash_events.craft_not_found.event.configurationIssueId, 'stash-tab.currency')

  // 5. 做装与洗图启动前台检查失败事件均带 GAME_NOT_FOREGROUND，避免回落为 SCRIPT_ERROR
  assert.match(craftingTemplate, /"event": "crafting-startup-failed", "mode": "items",[\s\S]{0,120}"code": "GAME_NOT_FOREGROUND"/)
  assert.match(mapTemplate, /"event": "crafting-startup-failed", "mode": "map",[\s\S]{0,120}"code": "GAME_NOT_FOREGROUND"/)
})

test('Item 742 回归：做装/洗图与精华预检区分空槽（CURRENCY_NOT_FOUND/ESSENCE_NOT_FOUND）与剪贴板锁死/空写（CLIPBOARD_LOCKED/CLIPBOARD_COPY_FAILED）', () => {
  const result = runPython(`
import io
import json
from contextlib import redirect_stdout
import crafting_template as craft_mod
import map_rolling_template as map_mod

def run_currency_preflight_case(mod, fail_reason):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.required_currency_types = ["alteration"]
    mod.currency_positions = {"alteration": {"x": 200, "y": 300}}
    mod.currency_expected_names = {"alteration": ["改造石"]}
    mod.verified_currency_types = set()
    if hasattr(mod, "stash_tab_selection"):
        mod.stash_tab_selection = {"enabled": False}
    if hasattr(mod, "map_config"):
        mod.map_config = {"method": "alchemy"}
    move_calls = []
    copy_calls = []
    seq = {"n": 20}
    orig_move = mod.move_mouse
    orig_send = mod.send_copy_command
    orig_seq = mod.GetClipboardSequenceNumber
    orig_clip = mod.pyperclip
    orig_sleep = mod.time.sleep
    orig_sound = mod.play_error_sound
    orig_rel = mod.release_all_keys
    buf = io.StringIO()
    try:
        mod.time.sleep = lambda _s: None
        mod.play_error_sound = lambda: None
        mod.release_all_keys = lambda: None
        mod.GetClipboardSequenceNumber = lambda: seq["n"]
        mod.pyperclip = type("Clip", (), {"paste": staticmethod(lambda: "OLD")})
        def fake_move(x, y, force_hover=False):
            move_calls.append({"x": x, "y": y, "force_hover": bool(force_hover)})
            return True
        def fake_send(_seq_before, _before_text, allow_unchanged_text=False):
            copy_calls.append({
                "min_timeout": mod.__dict__.get("_clipboard_copy_min_timeout_seconds"),
                "had_retry": bool(mod.__dict__.get("_clipboard_copy_had_retry", False)),
            })
            if fail_reason is not None:
                mod._last_clipboard_failure_info = {"reason": fail_reason}
            return False
        mod.move_mouse = fake_move
        mod.send_copy_command = fake_send
        with redirect_stdout(buf):
            ok = mod.preflight_required_currencies()
        events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
        return {
            "ok": ok,
            "move_calls": move_calls,
            "copy_calls": copy_calls,
            "event": events[-1] if events else None,
        }
    finally:
        mod.move_mouse = orig_move
        mod.send_copy_command = orig_send
        mod.GetClipboardSequenceNumber = orig_seq
        mod.pyperclip = orig_clip
        mod.time.sleep = orig_sleep
        mod.play_error_sound = orig_sound
        mod.release_all_keys = orig_rel

def run_essence_preflight_case(mode):
    craft_mod.is_running = True
    craft_mod.fatal_error_reason = None
    craft_mod.crafting_kind = "essence"
    craft_mod.action_position = {"x": 260, "y": 340}
    move_calls = []
    copy_calls = []
    seq = {"n": 30}
    orig_move = craft_mod.move_mouse
    orig_send = craft_mod.send_copy_command
    orig_seq = craft_mod.GetClipboardSequenceNumber
    orig_clip = craft_mod.pyperclip
    orig_eval = craft_mod.evaluate_essence_clipboard
    orig_sleep = craft_mod.time.sleep
    orig_sound = craft_mod.play_error_sound
    orig_rel = craft_mod.release_all_keys
    buf = io.StringIO()
    try:
        craft_mod.time.sleep = lambda _s: None
        craft_mod.play_error_sound = lambda: None
        craft_mod.release_all_keys = lambda: None
        craft_mod.GetClipboardSequenceNumber = lambda: seq["n"]
        craft_mod.pyperclip = type("Clip", (), {"paste": staticmethod(lambda: "OLD")})
        def fake_move(x, y, force_hover=False):
            move_calls.append({"x": x, "y": y, "force_hover": bool(force_hover)})
            return True
        def fake_send(_seq_before, _before_text, allow_unchanged_text=False):
            copy_calls.append({
                "min_timeout": craft_mod.__dict__.get("_clipboard_copy_min_timeout_seconds"),
                "had_retry": bool(craft_mod.__dict__.get("_clipboard_copy_had_retry", False)),
            })
            if mode == "recover_on_retry" and len(copy_calls) == 2:
                seq["n"] += 1
                return "物品类别: 可堆叠通货\\n贪婪的咆哮精华\\n堆叠数量: 5/9"
            if mode == "locked":
                craft_mod._last_clipboard_failure_info = {"reason": "clipboard-locked"}
            elif mode == "empty_slot":
                craft_mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
            return False
        craft_mod.move_mouse = fake_move
        craft_mod.send_copy_command = fake_send
        craft_mod.evaluate_essence_clipboard = lambda _txt, **_kw: {"matched": True, "normalizedName": "贪婪的咆哮精华", "stackSize": 5}
        with redirect_stdout(buf):
            ok = craft_mod.preflight_specialized_action()
        events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
        return {
            "ok": ok,
            "move_calls": move_calls,
            "copy_calls": copy_calls,
            "event": events[-1] if events else None,
        }
    finally:
        craft_mod.crafting_kind = "general"
        craft_mod.move_mouse = orig_move
        craft_mod.send_copy_command = orig_send
        craft_mod.GetClipboardSequenceNumber = orig_seq
        craft_mod.pyperclip = orig_clip
        craft_mod.evaluate_essence_clipboard = orig_eval
        craft_mod.time.sleep = orig_sleep
        craft_mod.play_error_sound = orig_sound
        craft_mod.release_all_keys = orig_rel

print(json.dumps({
    "craft_empty": run_currency_preflight_case(craft_mod, "sequence-unchanged"),
    "craft_locked": run_currency_preflight_case(craft_mod, "clipboard-locked"),
    "craft_cb_empty": run_currency_preflight_case(craft_mod, "clipboard-empty"),
    "map_empty": run_currency_preflight_case(map_mod, "sequence-unchanged"),
    "map_locked": run_currency_preflight_case(map_mod, "clipboard-locked"),
    "map_cb_empty": run_currency_preflight_case(map_mod, "clipboard-empty"),
    "essence_recover": run_essence_preflight_case("recover_on_retry"),
    "essence_empty": run_essence_preflight_case("empty_slot"),
    "essence_locked": run_essence_preflight_case("locked"),
}, ensure_ascii=False))
`)

  // 1. 做装 & 洗图空槽：均短重试 1 次后清晰归类为 CURRENCY_NOT_FOUND + code + configurationIssueId
  for (const key of ['craft_empty', 'map_empty']) {
    const item = result[key]
    assert.equal(item.ok, false)
    assert.equal(item.copy_calls.length, 2, `${key} 首次复制失败后应做 1 次 force_hover 短重试防抖`)
    assert.equal(item.move_calls[1].force_hover, true)
    assert.equal(item.copy_calls[1].min_timeout, 0.24)
    assert.equal(item.event.code, 'CURRENCY_NOT_FOUND')
    assert.equal(item.event.failureCode, 'CURRENCY_NOT_FOUND')
    assert.equal(item.event.configurationIssueId, 'currency.alteration')
    assert.match(item.event.reason, /改造石位置未检测到物品.*可能已用完或未切到通货仓库页/)
  }

  // 2. 做装 & 洗图真实剪贴板锁死：归类为 CLIPBOARD_LOCKED，且绝不附带 configurationIssueId
  for (const key of ['craft_locked', 'map_locked']) {
    const item = result[key]
    assert.equal(item.ok, false)
    assert.equal(item.event.code, 'CLIPBOARD_LOCKED')
    assert.equal(item.event.failureCode, 'CLIPBOARD_LOCKED')
    assert.equal(item.event.configurationIssueId, undefined, `${key} 为真实剪贴板占用，不得伪装为通货坐标配置问题`)
    assert.match(item.event.reason, /系统剪贴板持续被其他软件占用/)
  }

  // 3. 做装 & 洗图剪贴板写入为空：归类为 CLIPBOARD_COPY_FAILED，且不附带 configurationIssueId
  for (const key of ['craft_cb_empty', 'map_cb_empty']) {
    const item = result[key]
    assert.equal(item.ok, false)
    assert.equal(item.event.code, 'CLIPBOARD_COPY_FAILED')
    assert.equal(item.event.failureCode, 'CLIPBOARD_COPY_FAILED')
    assert.equal(item.event.configurationIssueId, undefined)
    assert.match(item.event.reason, /剪贴板写入为空/)
  }

  // 4. 精华制作预检：支持短重试防抖恢复，且区分空槽 ESSENCE_NOT_FOUND 与锁死 CLIPBOARD_LOCKED
  assert.equal(result.essence_recover.ok, true)
  assert.equal(result.essence_recover.copy_calls.length, 2)
  assert.equal(result.essence_recover.move_calls[1].force_hover, true)
  assert.equal(result.essence_empty.ok, false)
  assert.equal(result.essence_empty.event.code, 'ESSENCE_NOT_FOUND')
  assert.equal(result.essence_locked.ok, false)
  assert.equal(result.essence_locked.event.code, 'CLIPBOARD_LOCKED')
})

test('洗图 apply_currency 瞬态移鼠短重试不重复取通货、真实输入失败不再误归类为 MAP_REREAD_FAILED，且手动停止收尾不误报异常停机', () => {
  const result = runPython(`
import io, json, types
from contextlib import redirect_stdout
import map_rolling_template as mod

rare_bad = {
    "category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16,
    "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False,
    "explicitMods": ["反伤"], "good": False,
}
rare_good = {**rare_bad, "explicitMods": ["安全"], "good": True}

def reset_env():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.manual_stopped = False
    mod.last_currency_error = None
    mod.is_shift_held = False
    mod.verified_currency_types = {"chaos", "scouring", "alchemy"}
    mod.currency_positions = {"chaos": {"x": 100, "y": 200}, "scouring": {"x": 110, "y": 200}, "alchemy": {"x": 120, "y": 200}}
    mod.currency_remaining_counts = {"chaos": 50, "scouring": 50, "alchemy": 50}
    mod.map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": False, "exalted": {"enabled": False}, "vaal": {"enabled": False}, "match": {}}
    mod.MAP_APPLY_MOVE_MAX_ATTEMPTS = 3
    mod.ACTION_RETRY_BACKOFF_SECONDS = 0.12
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.record_currency_usage = lambda *_a, **_kw: True
    mod.wait_after_currency_apply = lambda: None
    mod.release_shift_if_held = lambda: None
    mod.ensure_currency_available = lambda _c: True
    mod.require_game_foreground = lambda: True
    mod.check_map_base = lambda c: bool(c.get("good"))
    mod.check_map_mods = lambda c: bool(c.get("good"))
    mod.evaluate_map_requirements = lambda c: {"passed": bool(c.get("good")), "viaWhitelist": False, "reason": "all" if c.get("good") else "mods"}

orig = {k: getattr(mod, k) for k in (
    "right_click_currency", "move_mouse", "click_mouse", "read_current_rolling_target",
    "apply_currency", "emit_crafting_operation", "record_currency_usage",
    "wait_after_currency_apply", "release_shift_if_held", "ensure_currency_available",
    "require_game_foreground", "check_map_base", "check_map_mods", "evaluate_map_requirements",
    "is_game_foreground", "select_currency_stash_tab", "preflight_required_currencies",
    "update_map_recovery_checkpoint", "count_affix_stats", "update_map_stats",
    "play_success_sound", "play_error_sound", "release_all_keys",
)}
orig_sleep = mod.time.sleep

try:
    # 1. 取通货阶段瞬态移鼠失败 1 次后恢复，成功消耗混沌石
    reset_env()
    sleeps = []
    mod.time.sleep = lambda s: sleeps.append(round(float(s), 3))
    pick_calls = []
    def pick_recover(cur):
        pick_calls.append(cur)
        return len(pick_calls) >= 2
    mod.right_click_currency = pick_recover
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    mod.click_mouse = lambda _btn="left": True
    pick_recover_ok = mod.apply_currency("chaos", 500, 600)
    pick_recover_res = {"ok": pick_recover_ok, "picks": len(pick_calls), "sleeps": list(sleeps), "lastErr": mod.last_currency_error}

    # 2. 右键取通货已成功后，移往目标格瞬态失败 1 次：仅重试 move_mouse(force_hover=True)，绝不再次右键取通货
    reset_env()
    sleeps = []
    mod.time.sleep = lambda s: sleeps.append(round(float(s), 3))
    pick_calls = []
    move_calls = []
    mod.right_click_currency = lambda cur: (pick_calls.append(cur), True)[1]
    def target_move_recover(x, y, force_hover=False):
        move_calls.append({"x": x, "y": y, "force_hover": bool(force_hover)})
        return len(move_calls) >= 2
    mod.move_mouse = target_move_recover
    mod.click_mouse = lambda _btn="left": True
    target_recover_ok = mod.apply_currency("chaos", 500, 600)
    target_recover_res = {"ok": target_recover_ok, "picks": len(pick_calls), "moves": list(move_calls), "sleeps": list(sleeps)}

    # 3. 持续取通货移鼠失败 -> CURRENCY_PICK_FAILED（非 MAP_REREAD_FAILED）
    reset_env()
    mod.time.sleep = lambda _s: None
    mod.right_click_currency = lambda _c: False
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    mod.click_mouse = lambda _btn="left": True
    pick_fail_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 4. 持续移往目标格失败 -> ITEM_MOVE_FAILED（非 MAP_REREAD_FAILED），且右键仅调用 1 次
    reset_env()
    mod.time.sleep = lambda _s: None
    pick_calls_4 = []
    mod.right_click_currency = lambda cur: (pick_calls_4.append(cur), True)[1]
    mod.move_mouse = lambda _x, _y, force_hover=False: False
    mod.click_mouse = lambda _btn="left": True
    move_fail_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 5. apply_currency 抛异常 -> CURRENCY_APPLY_FAILED（含异常类名，非 MAP_REREAD_FAILED）
    reset_env()
    mod.time.sleep = lambda _s: None
    mod.right_click_currency = lambda _c: (_ for _ in ()).throw(RuntimeError("boom"))
    exc_fail_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 6. apply_currency 返回 False 且未写 last_currency_error（混沌 & 重铸点金流水线）-> MAP_CURRENCY_FAILED（非 MAP_REREAD_FAILED）
    reset_env()
    mod.apply_currency = lambda *_a, **_kw: False
    chaos_fallback_outcome = mod.process_single_map(dict(rare_bad), 500, 600)
    mod.map_config["method"] = "alchemy"
    alch_fallback_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 7. apply_currency 成功但后续读取地图失败 -> 仍精确归类为 MAP_REREAD_FAILED
    reset_env()
    mod.apply_currency = lambda *_a, **_kw: True
    mod.read_current_rolling_target = lambda *_a, **_kw: {"error": "复制当前目标失败"}
    reread_fail_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 8. 运行中手动停止（manual_stopped=True, is_running=False）导致 apply_currency 返回 False：
    #    _run_map_rolling 绝不得补发 crafting-runtime-stopped 或 crafting-completed
    reset_env()
    mod.apply_currency = orig["apply_currency"]
    mod.time.sleep = lambda _s: None
    mod.grid_config = {"startX": 500, "startY": 600, "offsetX": 1, "offsetY": 1, "rows": 1, "cols": 1, "emptySlotThreshold": 1}
    mod.recovery_config = {}
    mod.is_game_foreground = lambda: True
    mod.select_currency_stash_tab = lambda _m: True
    mod.preflight_required_currencies = lambda: True
    mod.update_map_recovery_checkpoint = lambda *_a: None
    mod.count_affix_stats = lambda _r: ({}, {})
    mod.update_map_stats = lambda *_a: None
    mod.play_success_sound = lambda: None
    mod.play_error_sound = lambda: None
    mod.release_all_keys = lambda: None
    mod.read_current_rolling_target = lambda *_a, **_kw: dict(rare_bad)
    def stop_during_pick(_cur):
        mod.manual_stopped = True
        mod.is_running = False
        return False
    mod.right_click_currency = stop_during_pick
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    buf = io.StringIO()
    with redirect_stdout(buf):
        manual_run_ok = mod._run_map_rolling()
    manual_events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "pickRecover": pick_recover_res,
    "targetRecover": target_recover_res,
    "pickFail": pick_fail_outcome,
    "moveFail": move_fail_outcome,
    "moveFailPicks": len(pick_calls_4),
    "excFail": exc_fail_outcome,
    "chaosFallback": chaos_fallback_outcome,
    "alchFallback": alch_fallback_outcome,
    "rereadFail": reread_fail_outcome,
    "manualRunOk": manual_run_ok,
    "manualEvents": [e.get("event") for e in manual_events],
    "manualFatal": mod.fatal_error_reason,
}, ensure_ascii=False))
`)

  assert.equal(result.pickRecover.ok, true)
  assert.equal(result.pickRecover.picks, 2)
  assert.deepEqual(result.pickRecover.sleeps, [0.12])
  assert.equal(result.pickRecover.lastErr, null)

  assert.equal(result.targetRecover.ok, true)
  assert.equal(result.targetRecover.picks, 1, '已右键取到通货后仅重试目标格移鼠，绝不可二次右键取消通货')
  assert.equal(result.targetRecover.moves.length, 2)
  assert.equal(result.targetRecover.moves[1].force_hover, true)
  assert.deepEqual(result.targetRecover.sleeps, [0.12])

  assert.equal(result.pickFail.status, 'failed')
  assert.equal(result.pickFail.code, 'CURRENCY_PICK_FAILED')
  assert.match(result.pickFail.reason, /未能移动到混沌石位置/)

  assert.equal(result.moveFail.status, 'failed')
  assert.equal(result.moveFail.code, 'ITEM_MOVE_FAILED')
  assert.equal(result.moveFailPicks, 1)
  assert.match(result.moveFail.reason, /使用混沌石时未能移动到当前目标格/)

  assert.equal(result.excFail.status, 'failed')
  assert.equal(result.excFail.code, 'CURRENCY_APPLY_FAILED')
  assert.match(result.excFail.reason, /RuntimeError/)

  assert.equal(result.chaosFallback.code, 'MAP_CURRENCY_FAILED')
  assert.equal(result.alchFallback.code, 'MAP_CURRENCY_FAILED')
  assert.equal(result.rereadFail.code, 'MAP_REREAD_FAILED')

  assert.equal(result.manualRunOk, false)
  assert.equal(result.manualFatal, null)
  assert.ok(!result.manualEvents.includes('crafting-runtime-stopped'), '手动停止收尾绝不得补发 crafting-runtime-stopped')
  assert.ok(!result.manualEvents.includes('crafting-completed'), '手动停止收尾绝不得误发 crafting-completed')
})

test('洗图重读与鉴定后读取：区分移鼠失败/剪贴板锁死/空剪贴板，自适应释放卡键并跨帧微移且零拖慢正常快路径', () => {
  const result = runPython(`
import json
import map_rolling_template as mod
import poe_runtime_common as common

rare_bad = {
    "category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16,
    "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False,
    "explicitMods": ["反伤"], "good": False,
}
unidentified_map = {
    "category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16,
    "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False,
    "isUnidentified": True, "explicitMods": [],
}

orig = {k: getattr(mod, k) for k in (
    "move_mouse", "click_mouse", "release_all_keys", "read_clipboard_to_file",
    "wait_for_parse_result", "detect_depleted_currency", "clear_stuck_currency_cursor",
    "apply_currency", "require_game_foreground", "emit_crafting_operation",
    "get_cursor_pos_windows_api", "set_cursor_pos_windows_api", "nudge_mouse_hover",
    "GetClipboardSequenceNumber", "pyperclip", "send_copy_command",
    "check_map_base", "check_map_mods", "evaluate_map_requirements",
    "wait_for_clipboard_sequence_change",
)}
orig_sleep = mod.time.sleep

def base_reset():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.manual_stopped = False
    mod.last_currency_error = None
    mod._last_clipboard_failure_info = None
    mod.use_windows_api = True
    mod._adaptive_hover_controller = None
    mod.mouse_move_delay = 0.04
    mod.RELEASE_SETTLE_SECONDS = 0.01
    mod.verified_currency_types = {"wisdom", "scouring", "alchemy", "chaos"}
    mod.currency_positions = {
        "wisdom": {"x": 90, "y": 200},
        "scouring": {"x": 110, "y": 200},
        "alchemy": {"x": 120, "y": 200},
        "chaos": {"x": 130, "y": 200},
    }
    mod.currency_remaining_counts = {"wisdom": 40, "scouring": 50, "alchemy": 50, "chaos": 50}
    mod.map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": False, "exalted": {"enabled": False}, "vaal": {"enabled": False}, "match": {}}
    mod.require_game_foreground = lambda: True
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.click_mouse = lambda _btn="left": True
    mod.release_all_keys = lambda: None
    mod.check_map_base = lambda c: bool(c.get("good"))
    mod.check_map_mods = lambda c: bool(c.get("good"))
    mod.evaluate_map_requirements = lambda c: {"passed": bool(c.get("good")), "viaWhitelist": False, "reason": "all" if c.get("good") else "mods"}

try:
    # 1. 重读阶段 move_mouse 失败 -> 精确归类 ITEM_MOVE_FAILED（绝不误报 MAP_REREAD_FAILED，也不触发清光标与通货耗尽探针）
    base_reset()
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda *_a, **_kw: False
    clear_calls_1 = []
    depleted_calls_1 = []
    mod.clear_stuck_currency_cursor = lambda *a: (clear_calls_1.append(a), True)[1]
    mod.detect_depleted_currency = lambda *a, **kw: (depleted_calls_1.append(a), None)[1]
    mod.apply_currency = lambda *_a, **_kw: True
    move_reread_outcome = mod.process_single_map(dict(rare_bad), 500, 600)
    clear_calls_1_count = len(clear_calls_1)
    depleted_calls_1_count = len(depleted_calls_1)
    mod.clear_stuck_currency_cursor = orig["clear_stuck_currency_cursor"]
    mod.detect_depleted_currency = orig["detect_depleted_currency"]

    # 2. 鉴定后读取阶段 move_mouse 失败 -> ITEM_MOVE_FAILED，且不误加「鉴定后读取失败：」前缀
    base_reset()
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda *_a, **_kw: False
    mod.apply_currency = lambda *_a, **_kw: True
    identify_move_outcome = mod.process_single_map(dict(unidentified_map), 500, 600)

    # 3. 鉴定后读取阶段 clipboard-locked -> CLIPBOARD_LOCKED（跳过通货耗尽探针、不误加「鉴定后读取失败：」）
    base_reset()
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda *_a, **_kw: True
    depleted_calls_3 = []
    mod.detect_depleted_currency = lambda *a, **kw: (depleted_calls_3.append(a), None)[1]
    def locked_copy(*_a, **_kw):
        mod._last_clipboard_failure_info = {"reason": "clipboard-locked"}
        return False
    mod.read_clipboard_to_file = locked_copy
    mod.apply_currency = lambda *_a, **_kw: True
    identify_locked_outcome = mod.process_single_map(dict(unidentified_map), 500, 600)

    # 4. 重读阶段 clipboard-empty（且非通货耗尽）-> CLIPBOARD_COPY_FAILED
    base_reset()
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda *_a, **_kw: True
    mod.detect_depleted_currency = lambda *_a, **_kw: None
    def empty_copy(*_a, **_kw):
        mod._last_clipboard_failure_info = {"reason": "clipboard-empty"}
        return False
    mod.read_clipboard_to_file = empty_copy
    mod.apply_currency = lambda *_a, **_kw: True
    empty_reread_outcome = mod.process_single_map(dict(rare_bad), 500, 600)

    # 5. 鉴定后读取阶段真实 sequence-unchanged -> 保留 MAP_IDENTIFY_READ_FAILED 与诊断详情，且重试调用 release_all_keys + clear_stuck_currency_cursor（含跨帧微移 >=22ms 与右键后等待 >=45ms）
    base_reset()
    sleeps_5 = []
    release_calls_5 = []
    right_clicks_5 = []
    cursor_5 = [500, 600]
    mod.time.sleep = lambda s: sleeps_5.append(round(float(s), 4))
    mod.move_mouse = orig["move_mouse"]
    mod.clear_stuck_currency_cursor = orig["clear_stuck_currency_cursor"]
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_5)
    def fake_set_5(x, y):
        cursor_5[0], cursor_5[1] = x, y
        return True
    mod.set_cursor_pos_windows_api = fake_set_5
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    mod.release_all_keys = lambda: release_calls_5.append(1)
    mod.click_mouse = lambda btn="left": (right_clicks_5.append(btn), True)[1]
    mod.detect_depleted_currency = lambda *_a, **_kw: None
    def seq_unchanged_copy(*_a, **_kw):
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_clipboard_to_file = seq_unchanged_copy
    mod.apply_currency = lambda *_a, **_kw: True
    identify_seq_outcome = mod.process_single_map(dict(unidentified_map), 500, 600)

    # 6. 高配正常快路径（第 1 次即成功）：零 release_all_keys、零 jiggle 睡眠、零 clear_stuck_currency_cursor
    base_reset()
    fast_sleeps = []
    fast_releases = []
    fast_clears = []
    cursor_6 = [500, 600]
    mod.time.sleep = lambda s: fast_sleeps.append(round(float(s), 4))
    mod.move_mouse = orig["move_mouse"]
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_6)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_6.__setitem__(0, x), cursor_6.__setitem__(1, y), True)[2]
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    mod.release_all_keys = lambda: fast_releases.append(1)
    mod.clear_stuck_currency_cursor = lambda *a: (fast_clears.append(a), True)[1]
    mod.read_clipboard_to_file = lambda *_a, **_kw: 99
    mod.wait_for_parse_result = lambda _req_id=None: dict(rare_bad, good=True)
    fast_res = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))

    # 7. verify_currency_available 遇到 clipboard-locked：判 uncertain=True，不误判耗尽、不清零库存、不污染自适应异常计数
    base_reset()
    mod.time.sleep = lambda _s: None
    ctrl = common.AdaptiveHoverController(operation_delay_ms=40.0, min_move_delay_ms=22.0, default_start_move_delay_ms=28.0)
    mod._adaptive_hover_controller = ctrl
    mod.move_mouse = lambda *_a, **_kw: True
    mod.GetClipboardSequenceNumber = lambda: 100
    mod.pyperclip = type("C", (), {"paste": staticmethod(lambda: "OLD")})
    def locked_probe(*_a, **_kw):
        mod._last_clipboard_failure_info = {"reason": "clipboard-locked"}
        return False
    mod.send_copy_command = locked_probe
    probe_locked_status = mod.verify_currency_available("alchemy", update_counts=True)
    probe_locked_counts = dict(mod.currency_remaining_counts)
    probe_locked_anomalies = ctrl.anomaly_count
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "moveReread": move_reread_outcome,
    "clearCalls1": clear_calls_1_count,
    "depletedCalls1": depleted_calls_1_count,
    "identifyMove": identify_move_outcome,
    "identifyLocked": identify_locked_outcome,
    "depletedCalls3": len(depleted_calls_3),
    "emptyReread": empty_reread_outcome,
    "identifySeq": identify_seq_outcome,
    "sleeps5": sleeps_5,
    "releaseCalls5": len(release_calls_5),
    "rightClicks5": right_clicks_5,
    "fastResOk": bool(fast_res.get("good")),
    "fastSleeps": fast_sleeps,
    "fastReleases": len(fast_releases),
    "fastClears": len(fast_clears),
    "probeLockedStatus": probe_locked_status,
    "probeLockedCounts": probe_locked_counts,
    "probeLockedAnomalies": probe_locked_anomalies,
}, ensure_ascii=False))
`)

  assert.equal(result.moveReread.code, 'ITEM_MOVE_FAILED')
  assert.match(result.moveReread.reason, /未能移动到当前目标格/)
  assert.equal(result.clearCalls1, 0, '移鼠失败时绝不应误发送右键清光标通货')
  assert.equal(result.depletedCalls1, 0, '移鼠失败时绝不应执行通货耗尽探针')

  assert.equal(result.identifyMove.code, 'ITEM_MOVE_FAILED')
  assert.ok(!result.identifyMove.reason.startsWith('鉴定后读取失败：'), '非 MAP_IDENTIFY_READ_FAILED 错误码不应强行拼接鉴定后读取失败前缀')

  assert.equal(result.identifyLocked.code, 'CLIPBOARD_LOCKED')
  assert.match(result.identifyLocked.reason, /系统剪贴板持续被其他软件占用/)
  assert.equal(result.depletedCalls3, 0, '剪贴板锁死时应跳过通货耗尽探针')

  assert.equal(result.emptyReread.code, 'CLIPBOARD_COPY_FAILED')
  assert.match(result.emptyReread.reason, /剪贴板写入为空/)

  assert.equal(result.identifySeq.code, 'MAP_IDENTIFY_READ_FAILED')
  assert.match(result.identifySeq.reason, /^鉴定后读取失败：复制当前目标失败（多次重试后游戏仍未响应 Ctrl\+C/)
  assert.ok(result.releaseCalls5 >= 3, `重试与清光标通货前应释放可能卡住的修饰键，实际 ${result.releaseCalls5}`)
  assert.deepEqual(result.rightClicks5, ['right', 'right'], '第 3 轮跨帧右键与探活全无响应后的加长跨帧右键兜底均应发送右键')
  assert.ok(result.sleeps5.some((s) => s >= 0.022 && s <= 0.045), `force_hover 微移等待应跨过 60Hz 单帧边界 (>=22ms)，实际 ${JSON.stringify(result.sleeps5)}`)
  assert.ok(result.sleeps5.some((s) => s >= 0.045 && s < 0.08), `clear_stuck_currency_cursor 右键后应等待 >=45ms，实际 ${JSON.stringify(result.sleeps5)}`)

  assert.equal(result.fastResOk, true)
  assert.deepEqual(result.fastSleeps, [], '正常快路径第 1 次命中必须零额外等待')
  assert.equal(result.fastReleases, 0)
  assert.equal(result.fastClears, 0)

  assert.equal(result.probeLockedStatus.uncertain, true)
  assert.equal(result.probeLockedStatus.depleted, false)
  assert.equal(result.probeLockedCounts.alchemy, 50, '剪贴板锁死探针绝不得清零通货库存')
  assert.equal(result.probeLockedAnomalies, 0, '通货探测模式不得污染自适应异常计数')
})

test('Item 806 回归：ITEM_PARSE_INCOMPLETE 重试执行退避与 force_hover 回位唤醒，且移鼠回位失败绝不原地误读通货', () => {
  const result = runPython(`
import json
import crafting_template as mod

orig = {k: getattr(mod, k) for k in (
    "move_mouse", "read_clipboard_to_file", "wait_for_parse_result",
    "get_cursor_pos_windows_api", "_probe_and_clear_stuck_currency_cursor",
)}
orig_sleep = mod.time.sleep

def reset_state():
    mod.crafting_options["affix"]["enabled"] = True
    mod.crafting_options["eldritch"]["enabled"] = False
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.use_windows_api = True
    mod.item_position = {"x": 500, "y": 600}
    mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "alteration"}
    mod._last_clipboard_failure_info = None
    mod._clipboard_copy_min_timeout_seconds = None
    mod._clipboard_copy_had_retry = False

try:
    # 1. attempt=0 误读通货（ITEM_PARSE_INCOMPLETE）-> attempt=1 退避 + force_hover 回位目标装备并成功恢复，且不误触发通货格探活
    reset_state()
    sleeps_1 = []
    moves_1 = []
    probes_1 = []
    cursor_1 = [500, 600]
    hover_refreshed = {"ok": False}
    mod.time.sleep = lambda s: sleeps_1.append(round(float(s), 4))
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_1)
    mod._probe_and_clear_stuck_currency_cursor = lambda pos: (probes_1.append(pos), "cursor-clean")[1]
    def fake_move_1(x, y, force_hover=False):
        moves_1.append((int(x), int(y), bool(force_hover)))
        cursor_1[0], cursor_1[1] = int(x), int(y)
        if force_hover and (int(x), int(y)) == (500, 600):
            hover_refreshed["ok"] = True
        return True
    mod.move_mouse = fake_move_1
    copy_calls_1 = []
    def fake_copy_1(allow_unchanged_text=False, verify_freshness=False):
        copy_calls_1.append({"allowUnchanged": bool(allow_unchanged_text), "refreshed": hover_refreshed["ok"]})
        return len(copy_calls_1)
    mod.read_clipboard_to_file = fake_copy_1
    mod.wait_for_parse_result = lambda req_id=None: (
        {"category": "戒指", "rarity": "魔法", "affixMatch": True}
        if hover_refreshed["ok"]
        else {"category": "可堆叠通货", "rarity": "通货"}
    )
    recovered_1 = mod.read_current_item()

    # 2. 持续 4 次均读到非装备/通货文本 -> 必须做 3 次退避与 force_hover，并最终准确返回 ITEM_PARSE_INCOMPLETE（不误判 unchanged）
    reset_state()
    sleeps_2 = []
    moves_2 = []
    mod.time.sleep = lambda s: sleeps_2.append(round(float(s), 4))
    mod.get_cursor_pos_windows_api = lambda: (500, 600)
    mod.move_mouse = lambda x, y, force_hover=False: (moves_2.append((int(x), int(y), bool(force_hover))), True)[1]
    mod.read_clipboard_to_file = lambda **_kw: 1
    mod.wait_for_parse_result = lambda _req_id=None: {"category": "可堆叠通货", "rarity": "通货"}
    failed_2 = mod.read_current_item()

    # 3. attempt=2 探活通货格后若回位目标格 move_mouse 失败 -> 跳过在通货格原地 Ctrl+C，在 attempt=3 重新移回后恢复
    reset_state()
    sleeps_3 = []
    cursor_3 = [500, 600]
    copy_positions_3 = []
    move_step_3 = {"n": 0}
    mod.time.sleep = lambda s: sleeps_3.append(round(float(s), 4))
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_3)
    def fake_probe_3(pos):
        cursor_3[0], cursor_3[1] = int(pos["x"]), int(pos["y"])
        return "cursor-clean"
    mod._probe_and_clear_stuck_currency_cursor = fake_probe_3
    def fake_move_3(x, y, force_hover=False):
        move_step_3["n"] += 1
        # 第 2 次移鼠即 attempt=2 探活后的回位，故意模拟失败（光标仍停留在通货格 120,220）
        if move_step_3["n"] == 2:
            return False
        cursor_3[0], cursor_3[1] = int(x), int(y)
        return True
    mod.move_mouse = fake_move_3
    def fake_copy_3(**_kw):
        pos = tuple(cursor_3)
        copy_positions_3.append(pos)
        if len(copy_positions_3) <= 2:
            mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
            return False
        return len(copy_positions_3)
    mod.read_clipboard_to_file = fake_copy_3
    mod.wait_for_parse_result = lambda _req_id=None: (
        {"category": "戒指", "rarity": "稀有"} if tuple(cursor_3) == (500, 600) else {"category": "可堆叠通货", "rarity": "通货"}
    )
    recovered_3 = mod.read_current_item()

    # 4. 光标偏离且移鼠持续失败 -> 精确返回 ITEM_MOVE_FAILED，且全程零 Ctrl+C
    reset_state()
    copy_calls_4 = []
    mod.time.sleep = lambda _s: None
    mod.get_cursor_pos_windows_api = lambda: (120, 220)
    mod.move_mouse = lambda *_a, **_kw: False
    mod.read_clipboard_to_file = lambda **_kw: (copy_calls_4.append(1), 1)[1]
    failed_4 = mod.read_current_item()
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "recovered1": recovered_1,
    "sleeps1": sleeps_1,
    "moves1": moves_1,
    "probes1": len(probes_1),
    "copyCalls1": copy_calls_1,
    "failed2": failed_2,
    "sleeps2": sleeps_2,
    "moves2": moves_2,
    "recovered3": recovered_3,
    "copyPositions3": copy_positions_3,
    "failed4": failed_4,
    "copyCalls4": len(copy_calls_4),
}, ensure_ascii=False))
`)

  assert.equal(result.recovered1.rarity, '魔法')
  assert.equal(result.recovered1.affixMatch, true)
  assert.deepEqual(result.sleeps1, [0.08], 'ITEM_PARSE_INCOMPLETE 后首次重试应退避 0.08s')
  assert.deepEqual(result.moves1, [[500, 600, true]], 'ITEM_PARSE_INCOMPLETE 后应以 force_hover=True 回位目标格刷新悬停')
  assert.equal(result.probes1, 0, '已复制到内容但缺品质时不应误触发通货格探活')
  assert.equal(result.copyCalls1.length, 2)

  assert.equal(result.failed2.errorCode, 'ITEM_PARSE_INCOMPLETE')
  assert.deepEqual(result.sleeps2, [0.08, 0.16, 0.26])
  assert.deepEqual(result.moves2, [[500, 600, true], [500, 600, true], [500, 600, true]])

  assert.equal(result.recovered3.rarity, '稀有')
  assert.ok(
    result.copyPositions3.every(([x, y]) => x === 500 && y === 600),
    `探活后回位失败时绝不得在通货格原地 Ctrl+C，实际复制坐标: ${JSON.stringify(result.copyPositions3)}`
  )
  assert.equal(result.copyPositions3.length, 3)

  assert.equal(result.failed4.errorCode, 'ITEM_MOVE_FAILED')
  assert.equal(result.copyCalls4, 0, '移鼠全部失败时全程不得在错误位置执行 Ctrl+C')
})

test('Item 817 回归：洗图粘滞清光标跨帧右键+跨格悬停刷新、重试按键脉宽下限、探活存活兜底回读与崇高/未变复读 4 级恢复（正常快路径零开销）', () => {
  const result = runPython(`
import json
import map_rolling_template as mod
import poe_runtime_common as common

orig = {k: getattr(mod, k) for k in (
    "move_mouse", "click_mouse", "release_all_keys", "read_clipboard_to_file",
    "wait_for_parse_result", "detect_depleted_currency", "clear_stuck_currency_cursor",
    "apply_currency", "require_game_foreground", "emit_crafting_operation",
    "get_cursor_pos_windows_api", "set_cursor_pos_windows_api", "nudge_mouse_hover",
    "GetClipboardSequenceNumber", "pyperclip", "send_copy_command", "wait_for_clipboard_change",
    "evaluate_currency_clipboard", "wait_for_clipboard_sequence_change",
    "keyboard_controller", "mouse_controller", "Key", "Button",
    "read_current_rolling_target", "apply_currency_and_read", "record_stale_copy_recheck_update",
)}
orig_sleep = mod.time.sleep
orig_monotonic = mod.time.monotonic
orig_ensure_pipe = mod._ensure_pipe_reader
orig_pipe_env = mod.os.environ.get("POE_PARSE_TRANSPORT")

def make_key():
    return type("K", (), {
        "ctrl": "ctrl", "shift": "shift", "alt": "alt",
        "shift_l": "shift_l", "shift_r": "shift_r",
        "ctrl_l": "ctrl_l", "ctrl_r": "ctrl_r",
        "alt_l": "alt_l", "alt_r": "alt_r",
    })

def make_btn():
    return type("B", (), {"left": "left", "right": "right"})

def reset_base():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.manual_stopped = False
    mod.last_currency_error = None
    mod._last_clipboard_failure_info = None
    mod._last_depletion_probe_clipboard_alive = False
    mod._recovery_click_min_hold_seconds = None
    mod._clipboard_copy_had_retry = False
    mod._clipboard_copy_min_timeout_seconds = None
    mod._post_currency_settle_seconds = None
    mod.use_windows_api = True
    mod._adaptive_hover_controller = None
    mod.mouse_move_delay = 0.03
    mod.MODIFIER_SETTLE_SECONDS = 0.015
    mod.KEY_HOLD_SECONDS = 0.012
    mod.BUTTON_HOLD_SECONDS = 0.012
    mod.RELEASE_SETTLE_SECONDS = 0.010
    mod.CLIPBOARD_RESPONSE_MIN_SECONDS = 0.010
    mod.verified_currency_types = {"chaos", "alchemy", "scouring", "exalted"}
    mod.required_currency_types = ["chaos", "exalted"]
    mod.currency_positions = {
        "chaos": {"x": 130, "y": 230},
        "exalted": {"x": 160, "y": 230},
    }
    mod.currency_expected_names = {"chaos": ["混沌石"], "exalted": ["崇高石"]}
    mod.currency_remaining_counts = {"chaos": 50, "exalted": 20}
    mod.map_config = {"targetKind": "atlas", "method": "chaos", "exalted": {"enabled": True}}
    mod.require_game_foreground = lambda: True
    mod.emit_crafting_operation = lambda *_a, **_kw: None

try:
    # 1. clear_stuck_currency_cursor：在目标格发送 >=36ms 跨帧右键，随后无点击移至远处通货格触发 MouseLeave，
    #    紧接着 read_and_parse(force_hover=True) 完整移回目标格触发 MouseEnter 并恢复读回
    reset_base()
    cursor_1 = [500, 600]
    visited_1 = []
    click_events_1 = []
    sleeps_1 = []
    click_holds_1 = []
    exited_slot_1 = {"ok": False}
    stuck_1 = {"active": True}
    mod.Key = make_key()
    mod.Button = make_btn()
    mod.release_all_keys = lambda: None
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_1)
    def fake_set_1(x, y):
        cursor_1[0], cursor_1[1] = int(x), int(y)
        visited_1.append((int(x), int(y)))
        if abs(int(x) - 500) > 40 or abs(int(y) - 600) > 40:
            exited_slot_1["ok"] = True
        return True
    mod.set_cursor_pos_windows_api = fake_set_1
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    class RecMouse:
        def __init__(self):
            self._pressed = False
        def press(self, btn):
            click_events_1.append(("press", btn, tuple(cursor_1)))
            self._pressed = True
            if btn == "right" and tuple(cursor_1) == (500, 600):
                stuck_1["active"] = False
        def release(self, btn):
            click_events_1.append(("release", btn, tuple(cursor_1)))
            self._pressed = False
    rec_mouse_1 = RecMouse()
    mod.mouse_controller = rec_mouse_1
    def rec_sleep_1(s):
        val = round(float(s), 4)
        sleeps_1.append(val)
        if rec_mouse_1._pressed:
            click_holds_1.append(val)
    mod.time.sleep = rec_sleep_1
    mod.move_mouse = orig["move_mouse"]
    mod.click_mouse = orig["click_mouse"]
    mod.clear_stuck_currency_cursor = orig["clear_stuck_currency_cursor"]
    def fake_read_1(*_a, **_kw):
        # 必须既解除粘滞光标，又经历过跨格 MouseLeave 再回到 (500, 600) 才成功
        if not stuck_1["active"] and exited_slot_1["ok"] and tuple(cursor_1) == (500, 600):
            return 817
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_clipboard_to_file = fake_read_1
    mod.wait_for_parse_result = lambda _id=None: {"category": "异界地图", "rarity": "稀有", "name": "跨格恢复图", "itemTier": 16}
    excursion_recovered = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))

    # 2. send_copy_command：正常首读（had_retry=False）保持原始低脉宽零增加；重试分支（had_retry=True）放宽至 >=32/36/20ms
    reset_base()
    mod.Key = make_key()
    mod.keyboard_controller = type("KB", (), {"press": lambda self, k: None, "release": lambda self, k: None})()
    def measure_send_copy(had_retry):
        ksleeps = []
        mod._clipboard_copy_had_retry = had_retry
        mod.time.sleep = lambda s: ksleeps.append(round(float(s), 4))
        mod.wait_for_clipboard_change = lambda *_a, **_kw: "OK"
        mod.send_copy_command(1, "OLD")
        return ksleeps
    fast_copy_sleeps = measure_send_copy(False)
    retry_copy_sleeps = measure_send_copy(True)
    mod.wait_for_clipboard_change = orig["wait_for_clipboard_change"]

    # 3. 真实 detect_depleted_currency 探活证实剪贴板存活后，自动回跳目标格兜底恢复（非全局故障不轻易报 MAP_REREAD_FAILED）
    reset_base()
    mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    mod._ensure_pipe_reader = lambda: None
    clock_3 = {"t": 0.0}
    seq_3 = {"n": 50}
    clip_3 = {"v": "OLD"}
    cursor_3 = [500, 600]
    probe_visited_3 = {"ok": False}
    mod.time.sleep = lambda s: clock_3.__setitem__("t", clock_3["t"] + max(0.0, float(s)))
    mod.time.monotonic = lambda: clock_3["t"]
    mod.GetClipboardSequenceNumber = lambda: seq_3["n"]
    mod.pyperclip = type("C3", (), {"paste": staticmethod(lambda: clip_3["v"])})
    mod.Key = make_key()
    mod.Button = make_btn()
    mod.release_all_keys = lambda: None
    mod.mouse_controller = type("M3", (), {"press": lambda self, b: None, "release": lambda self, b: None})()
    mod.move_mouse = orig["move_mouse"]
    mod.click_mouse = orig["click_mouse"]
    mod.send_copy_command = orig["send_copy_command"]
    mod.clear_stuck_currency_cursor = orig["clear_stuck_currency_cursor"]
    mod.detect_depleted_currency = orig["detect_depleted_currency"]
    mod.read_clipboard_to_file = orig["read_clipboard_to_file"]
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_3)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_3.__setitem__(0, int(x)), cursor_3.__setitem__(1, int(y)), True)[2]
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    mod.evaluate_currency_clipboard = lambda cur, txt: common.evaluate_currency_identity_local(
        txt, cur, currency_expected_names=mod.currency_expected_names, currency_names=mod.CURRENCY_NAMES
    )
    mod.wait_for_clipboard_sequence_change = lambda *a, **kw: common.wait_for_clipboard_sequence_change(
        *a, **{**kw, "sleep_fn": mod.time.sleep, "clock_fn": mod.time.monotonic}
    )
    mod.wait_for_parse_result = lambda _id=None: {"category": "异界地图", "rarity": "稀有", "name": "探活后兜底恢复图", "itemTier": 16}
    class LagUnfreezeKb:
        def press(self, k):
            if k == "c":
                pos = tuple(cursor_3)
                # 模拟前 4 轮地图格持续无响应，进入 detect_depleted_currency 时通货格正常响应（证明游戏解冻），随后回跳地图格恢复
                if pos == (130, 230):
                    probe_visited_3["ok"] = True
                    seq_3["n"] += 1
                    clip_3["v"] = "物品类别: 可堆叠通货\\n混沌石\\n堆叠数量: 50/20"
                elif pos == (500, 600) and probe_visited_3["ok"]:
                    seq_3["n"] += 1
                    clip_3["v"] = "物品类别: 异界地图\\n稀 有 度: 稀有\\n探活后兜底恢复图"
        def release(self, _k): pass
    mod.keyboard_controller = LagUnfreezeKb()
    settle_before_3 = mod.current_post_currency_settle_seconds()
    bounce_recovered = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))
    settle_after_3 = mod.current_post_currency_settle_seconds()

    # 4. fill_rare_map_affixes（MAP_EXALTED_READ_FAILED）unchanged 复读使用 attempts=4，能触发第 3 轮清光标并成功恢复 6 词
    reset_base()
    mod.time.sleep = lambda _s: None
    exalt_reader_calls = []
    mod.apply_currency_and_read = lambda _cur, _x, _y: {"unchanged": True}
    mod.record_stale_copy_recheck_update = lambda **_kw: None
    def fake_exalt_reader(x, y, attempts=4, allow_unchanged_text=False, verify_freshness=None, currencies_to_verify=None):
        exalt_reader_calls.append({"attempts": attempts, "currencies": list(currencies_to_verify or ())})
        return {
            "category": "异界地图", "rarity": "稀有", "name": "崇高补满恢复图",
            "detailedMods": [{"type": "prefix"}] * 3 + [{"type": "suffix"}] * 3,
        }
    mod.read_current_rolling_target = fake_exalt_reader
    exalt_filled = mod.fill_rare_map_affixes(
        {"category": "异界地图", "rarity": "稀有", "detailedMods": [{"type": "prefix"}] * 3 + [{"type": "suffix"}] * 2},
        500, 600,
    )
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep
    mod.time.monotonic = orig_monotonic
    mod._ensure_pipe_reader = orig_ensure_pipe
    if orig_pipe_env is None:
        mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        mod.os.environ["POE_PARSE_TRANSPORT"] = orig_pipe_env

print(json.dumps({
    "excursionRecovered": excursion_recovered,
    "visited1": visited_1,
    "clickEvents1": click_events_1,
    "clickHolds1": click_holds_1,
    "fastCopySleeps": fast_copy_sleeps,
    "retryCopySleeps": retry_copy_sleeps,
    "bounceRecovered": bounce_recovered,
    "settleBefore3Ms": round(settle_before_3 * 1000, 1),
    "settleAfter3Ms": round(settle_after_3 * 1000, 1),
    "exaltFilled": exalt_filled,
    "exaltReaderCalls": exalt_reader_calls,
}, ensure_ascii=False))
`)

  // 1. 跨帧右键 + 跨面板无点击移出再移回恢复
  assert.equal(result.excursionRecovered.name, '跨格恢复图')
  assert.ok(result.visited1.some(([x, y]) => x === 130 && y === 230), '粘滞清理后应无点击移至远处通货格触发真实 MouseLeave')
  assert.ok(result.clickHolds1.some((h) => h >= 0.036), `恢复右键按住脉宽应 >=36ms，实际 ${JSON.stringify(result.clickHolds1)}`)
  assert.ok(
    result.clickEvents1.every(([, btn, pos]) => btn === 'right' && pos[0] === 500 && pos[1] === 600),
    `绝不得在通货格执行任何点击，实际点击记录: ${JSON.stringify(result.clickEvents1)}`
  )

  // 2. 重试按键脉宽下限（快路径零增加）
  assert.deepEqual(result.fastCopySleeps, [0.015, 0.012, 0.01, 0.01], '正常首读必须保持原低延迟零额外等待')
  assert.deepEqual(result.retryCopySleeps, [0.032, 0.036, 0.02, 0.02], '重试分支必须放宽至跨 30fps 单帧安全脉宽')

  // 3. 探活证实剪贴板存活后回跳目标格兜底恢复
  assert.equal(result.bounceRecovered.name, '探活后兜底恢复图')
  assert.ok(result.settleAfter3Ms > result.settleBefore3Ms, '兜底恢复后应单调上调本会话通货生效等待')

  // 4. 崇高补满 unchanged 复读使用 attempts=4 且透传 ("exalted",)
  assert.equal(result.exaltFilled.ok, true)
  assert.equal(result.exaltReaderCalls.length, 1)
  assert.equal(result.exaltReaderCalls[0].attempts, 4, '崇高 unchanged 复读必须传 attempts=4 才能触发第 3 轮粘滞脱困')
  assert.deepEqual(result.exaltReaderCalls[0].currencies, ['exalted'])
})

test('Item 817 回归：做装 apply_currency 目标移鼠不二次右键、粘滞探活清理、递增退避、防重复重铸与跨帧微移/重试按键脉宽', () => {
  const result = runPython(`
import json
import crafting_template as mod
import poe_runtime_common as common

orig = {k: getattr(mod, k) for k in (
    "right_click_currency", "move_mouse", "click_mouse", "left_click_item",
    "release_all_keys", "emit_crafting_operation", "record_currency_usage",
    "wait_after_currency_apply", "wait_before_action_retry", "apply_currency",
    "read_current_item", "fail_item_runtime", "require_game_foreground",
    "_probe_and_clear_stuck_currency_cursor", "get_cursor_pos_windows_api",
    "set_cursor_pos_windows_api", "nudge_mouse_hover",
    "keyboard_controller", "Key", "wait_for_clipboard_change",
)}
orig_sleep = mod.time.sleep

def reset_base():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    mod.last_applied_currency_pos = None
    mod._cursor_currency_uncertain = False
    mod.is_shift_held = False
    mod.use_windows_api = True
    mod._adaptive_hover_controller = None
    mod.mouse_move_delay = 0.03
    mod.MODIFIER_SETTLE_SECONDS = 0.015
    mod.KEY_HOLD_SECONDS = 0.012
    mod.BUTTON_HOLD_SECONDS = 0.012
    mod.RELEASE_SETTLE_SECONDS = 0.010
    mod.ACTION_RETRY_BACKOFF_SECONDS = 0.12
    mod.CRAFT_APPLY_MOVE_MAX_ATTEMPTS = 3
    mod.item_position = {"x": 500, "y": 600}
    mod.currency_positions = {
        "alteration": {"x": 120, "y": 220},
        "scouring": {"x": 130, "y": 220},
        "alchemy": {"x": 140, "y": 220},
        "fusing": {"x": 150, "y": 220},
    }
    mod.verified_currency_types = {"alteration", "scouring", "alchemy", "fusing"}
    mod.currency_remaining_counts = {"alteration": 50, "scouring": 50, "alchemy": 50, "fusing": 50}
    mod.require_game_foreground = lambda: True
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.record_currency_usage = lambda *_a, **_kw: True
    mod.wait_after_currency_apply = lambda: None
    mod.release_all_keys = lambda: None

try:
    # 1. 正常快路径零额外等待与零多余调用
    reset_base()
    fast_sleeps = []
    mod.time.sleep = lambda s: fast_sleeps.append(round(float(s), 4))
    mod.right_click_currency = lambda _c: True
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    mod.click_mouse = lambda _b="left": True
    fast_ok = mod.apply_currency("alteration")

    # 2. 右键取通货已成功后移往装备格瞬态失败 1 次：仅重试 move_mouse(force_hover=True)，绝不二次右键取消通货
    reset_base()
    t_sleeps = []
    t_picks = []
    t_moves = []
    mod.time.sleep = lambda s: t_sleeps.append(round(float(s), 4))
    mod.right_click_currency = lambda c: (t_picks.append(c), True)[1]
    def flaky_target_move(x, y, force_hover=False):
        t_moves.append((x, y, bool(force_hover)))
        return len(t_moves) >= 2
    mod.move_mouse = flaky_target_move
    mod.click_mouse = lambda _b="left": True
    target_move_recover_ok = mod.apply_currency("alteration")

    # 3. 移往装备格 3 次全失败 -> 标记 _cursor_currency_uncertain=True；下次重试前必须先探活清理粘滞光标
    reset_base()
    mod.time.sleep = lambda _s: None
    probe_calls = []
    mod._probe_and_clear_stuck_currency_cursor = lambda pos: (probe_calls.append(dict(pos)), "cursor-cleared")[1]
    mod.right_click_currency = lambda _c: True
    mod.move_mouse = lambda _x, _y, force_hover=False: False
    mod.click_mouse = lambda _b="left": True
    first_fail = mod.apply_currency("alteration")
    uncertain_after_fail = bool(mod._cursor_currency_uncertain)
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    second_ok = mod.apply_currency("alteration")
    uncertain_after_ok = bool(mod._cursor_currency_uncertain)

    # 4. wait_before_action_retry 释放卡键 + 通知自适应控制器 + 递增退避
    reset_base()
    ctrl = common.AdaptiveHoverController(operation_delay_ms=40.0, min_move_delay_ms=22.0, default_start_move_delay_ms=28.0)
    mod._adaptive_hover_controller = ctrl
    retry_sleeps = []
    retry_releases = []
    mod.time.sleep = lambda s: retry_sleeps.append(round(float(s), 4))
    mod.release_all_keys = lambda: retry_releases.append(1)
    for step in (1, 2, 3, 4):
        mod.wait_before_action_retry(step)
    retry_anomalies = ctrl.anomaly_count

    # 5. 点金模式重铸成功后若点金失败：重试绝不再对已洗白的物品重复使用重铸石
    reset_base()
    mod.time.sleep = lambda _s: None
    mod.crafting_kind = "general"
    mod.crafting_options["affix"] = {
        "enabled": True, "mode": "alchemy",
        "enableAugmentation": False, "enableRegal": False, "enableExalted": False,
        "enableAlterationExalted": False, "enableAlchemyExalted": False,
    }
    mod.crafting_options["checkInitialItem"] = False
    mod.wait_before_action_retry = lambda *_a: None
    alch_seq = []
    alch_fail_once = {"done": False}
    def fake_alch_apply(cur):
        alch_seq.append(cur)
        if cur == "alchemy" and "scouring" in alch_seq and not alch_fail_once["done"]:
            alch_fail_once["done"] = True
            return False
        return True
    alch_reads = [
        {"rarity": "稀有", "affixMatch": False, "explicitMods": []},
        {"rarity": "稀有", "affixMatch": True, "explicitMods": []},
    ]
    mod.apply_currency = fake_alch_apply
    mod.read_current_item = lambda **_kw: alch_reads.pop(0) if alch_reads else {"rarity": "稀有", "affixMatch": True, "explicitMods": []}
    alch_recover_ok = mod.craft_affixes({"rarity": "普通", "affixMatch": False})

    # 6. 插槽制作右键链结石后 left_click_item 瞬态失败 1 次：仅原地重试左键，绝不二次右键取消挂载
    reset_base()
    mod.time.sleep = lambda _s: None
    mod.wait_before_action_retry = lambda *_a: None
    sock_picks = []
    sock_lefts = []
    mod.right_click_currency = lambda c: (sock_picks.append(c), True)[1]
    def flaky_left():
        sock_lefts.append(1)
        return len(sock_lefts) >= 2
    mod.left_click_item = flaky_left
    mod.read_current_item = lambda **_kw: {"links": 6}
    sock_ok = mod.craft_links(6)

    # 7. move_mouse(force_hover=True) 跨 60Hz 单帧微移 (>=22ms) 与 send_copy_command 仅重试放宽脉宽
    reset_base()
    jiggle_sleeps = []
    cursor_7 = [500, 600]
    mod.time.sleep = lambda s: jiggle_sleeps.append(round(float(s), 4))
    mod.move_mouse = orig["move_mouse"]
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_7)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_7.__setitem__(0, int(x)), cursor_7.__setitem__(1, int(y)), True)[2]
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    mod.move_mouse(500, 600, force_hover=True)

    mod.Key = type("K7", (), {"ctrl": "ctrl"})
    mod.keyboard_controller = type("KB7", (), {"press": lambda self, k: None, "release": lambda self, k: None})()
    mod.wait_for_clipboard_change = lambda *_a, **_kw: "OK"
    c_fast_sleeps = []
    mod._clipboard_copy_had_retry = False
    mod.time.sleep = lambda s: c_fast_sleeps.append(round(float(s), 4))
    mod.send_copy_command(1, "OLD")
    c_retry_sleeps = []
    mod._clipboard_copy_had_retry = True
    mod.time.sleep = lambda s: c_retry_sleeps.append(round(float(s), 4))
    mod.send_copy_command(1, "OLD")
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "fastOk": fast_ok,
    "fastSleeps": fast_sleeps,
    "targetMoveRecoverOk": target_move_recover_ok,
    "tPicks": t_picks,
    "tMoves": t_moves,
    "tSleeps": t_sleeps,
    "firstFail": first_fail,
    "uncertainAfterFail": uncertain_after_fail,
    "secondOk": second_ok,
    "uncertainAfterOk": uncertain_after_ok,
    "probeCalls": probe_calls,
    "retrySleeps": retry_sleeps,
    "retryReleases": len(retry_releases),
    "retryAnomalies": retry_anomalies,
    "alchRecoverOk": alch_recover_ok,
    "alchSeq": alch_seq,
    "sockOk": sock_ok,
    "sockPicks": sock_picks,
    "sockLefts": len(sock_lefts),
    "jiggleSleeps": jiggle_sleeps,
    "cFastSleeps": c_fast_sleeps,
    "cRetrySleeps": c_retry_sleeps,
}, ensure_ascii=False))
`)

  // 1. 快路径零额外开销
  assert.equal(result.fastOk, true)
  assert.deepEqual(result.fastSleeps, [])

  // 2. 已右键取通货后仅重试目标格移鼠
  assert.equal(result.targetMoveRecoverOk, true)
  assert.deepEqual(result.tPicks, ['alteration'], '移往目标格瞬态失败绝不得重复右键通货')
  assert.equal(result.tMoves.length, 2)
  assert.equal(result.tMoves[1][2], true, '重试移往目标格应启用 force_hover=True')
  assert.deepEqual(result.tSleeps, [0.12])

  // 3. 持续移鼠失败标记不确定状态，下次重试先探活清理再取通货
  assert.equal(result.firstFail, false)
  assert.equal(result.uncertainAfterFail, true)
  assert.equal(result.secondOk, true)
  assert.equal(result.uncertainAfterOk, false)
  assert.deepEqual(result.probeCalls, [{ x: 120, y: 220, currency: 'alteration' }])

  // 4. 递增退避 + 释放卡键 + 上报自适应异常
  assert.deepEqual(result.retrySleeps, [0.12, 0.24, 0.36, 0.48])
  assert.equal(result.retryReleases, 4)
  assert.equal(result.retryAnomalies, 4)

  // 5. 点金模式重铸成功后点金失败不重复重铸（首轮普通->点金->稀有未命中 -> 次轮重铸->点金失败->直接重试点金，不二次重铸）
  assert.equal(result.alchRecoverOk, true)
  assert.deepEqual(result.alchSeq, ['alchemy', 'scouring', 'alchemy', 'alchemy'], '重铸成功后点金失败重试不得再次重铸普通物品')

  // 6. 插槽模式左键瞬态失败仅重试左键
  assert.equal(result.sockOk, true)
  assert.deepEqual(result.sockPicks, ['fusing'], '插槽右键链结石后左键瞬态失败不得二次右键取消挂载')
  assert.equal(result.sockLefts, 2)

  // 7. 做装跨帧微移与重试按键脉宽下限
  assert.ok(result.jiggleSleeps[0] >= 0.022 && result.jiggleSleeps[0] <= 0.045, `做装 force_hover 微移等待应跨 60Hz 单帧 (>=22ms)，实际 ${JSON.stringify(result.jiggleSleeps)}`)
  assert.deepEqual(result.cFastSleeps, [0.015, 0.012, 0.01, 0.01])
  assert.deepEqual(result.cRetrySleeps, [0.032, 0.036, 0.02, 0.02])
})

test('Item 817 盲审 P1-1 回归：_cursor_currency_uncertain 探活未确认清理时绝不清标志且零二次右键/左键，仅 cursor-clean/cursor-cleared 放行', () => {
  const result = runPython(`
import json
import crafting_template as mod

orig = {k: getattr(mod, k) for k in (
    "right_click_currency", "move_mouse", "click_mouse", "release_all_keys",
    "emit_crafting_operation", "record_currency_usage", "wait_after_currency_apply",
    "require_game_foreground", "_probe_and_clear_stuck_currency_cursor",
)}
orig_sleep = mod.time.sleep

def reset_env():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    mod.is_shift_held = False
    mod.item_position = {"x": 500, "y": 600}
    mod.currency_positions = {"alteration": {"x": 120, "y": 220}, "fusing": {"x": 150, "y": 220}}
    mod.verified_currency_types = {"alteration", "fusing"}
    mod.currency_remaining_counts = {"alteration": 50, "fusing": 50}
    mod.last_applied_currency_pos = {"x": 120, "y": 220, "currency": "alteration"}
    mod._cursor_currency_uncertain = True
    mod.time.sleep = lambda _s: None
    mod.require_game_foreground = lambda: True
    mod.release_all_keys = lambda: None
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.record_currency_usage = lambda *_a, **_kw: True
    mod.wait_after_currency_apply = lambda: None

cases = {}
try:
    # 1. apply_currency 遇到各类未确认探活状态（含抛异常）：保持 _cursor_currency_uncertain=True，返回 False，零右键/零左键
    for status in ("move-failed", "clipboard-locked", "clipboard-empty", "probe-uncertain", "aborted", "raise_exc"):
        reset_env()
        picks = []
        clicks = []
        moves = []
        if status == "raise_exc":
            mod._probe_and_clear_stuck_currency_cursor = lambda _pos: (_ for _ in ()).throw(RuntimeError("probe boom"))
        else:
            mod._probe_and_clear_stuck_currency_cursor = lambda _pos, st=status: st
        mod.right_click_currency = lambda c: (picks.append(c), True)[1]
        mod.move_mouse = lambda x, y, force_hover=False: (moves.append((x, y)), True)[1]
        mod.click_mouse = lambda b="left": (clicks.append(b), True)[1]
        ok = mod.apply_currency("alteration")
        cases[f"apply_{status}"] = {
            "ok": ok,
            "uncertain": bool(mod._cursor_currency_uncertain),
            "picks": picks,
            "moves": moves,
            "clicks": clicks,
        }

    # 2. right_click_currency（插槽循环直调）遇到 clipboard-locked / move-failed：保持 _cursor_currency_uncertain=True，返回 False，零移鼠/零右键
    mod.right_click_currency = orig["right_click_currency"]
    for status in ("clipboard-locked", "move-failed", "clipboard-empty"):
        reset_env()
        mod.last_applied_currency_pos = {"x": 150, "y": 220, "currency": "fusing"}
        moves = []
        clicks = []
        mod._probe_and_clear_stuck_currency_cursor = lambda _pos, st=status: st
        mod.move_mouse = lambda x, y, force_hover=False: (moves.append((x, y)), True)[1]
        mod.click_mouse = lambda b="left": (clicks.append(b), True)[1]
        ok = mod.right_click_currency("fusing")
        cases[f"rc_{status}"] = {
            "ok": ok,
            "uncertain": bool(mod._cursor_currency_uncertain),
            "moves": moves,
            "clicks": clicks,
        }

    # 3. 仅当探活返回 cursor-clean 或 cursor-cleared 时，才清零 _cursor_currency_uncertain 并放行后续右键与左键
    for status in ("cursor-clean", "cursor-cleared"):
        reset_env()
        clicks = []
        mod.right_click_currency = orig["right_click_currency"]
        mod._probe_and_clear_stuck_currency_cursor = lambda _pos, st=status: st
        mod.move_mouse = lambda _x, _y, force_hover=False: True
        mod.click_mouse = lambda b="left": (clicks.append(b), True)[1]
        ok = mod.apply_currency("alteration")
        cases[f"apply_{status}"] = {
            "ok": ok,
            "uncertain": bool(mod._cursor_currency_uncertain),
            "clicks": clicks,
        }

    # 4. 无可用 last_applied_currency_pos 时（如坐标缺失）安全重置标志并放行
    reset_env()
    mod.last_applied_currency_pos = None
    clicks = []
    probe_called = []
    mod.right_click_currency = orig["right_click_currency"]
    mod._probe_and_clear_stuck_currency_cursor = lambda pos: (probe_called.append(pos), "cursor-clean")[1]
    mod.move_mouse = lambda _x, _y, force_hover=False: True
    mod.click_mouse = lambda b="left": (clicks.append(b), True)[1]
    ok_no_pos = mod.apply_currency("alteration")
    cases["apply_no_prev_pos"] = {
        "ok": ok_no_pos,
        "uncertain": bool(mod._cursor_currency_uncertain),
        "probeCalled": len(probe_called),
        "clicks": clicks,
    }
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps(cases, ensure_ascii=False))
`)

  for (const status of ['move-failed', 'clipboard-locked', 'clipboard-empty', 'probe-uncertain', 'aborted', 'raise_exc']) {
    const c = result[`apply_${status}`]
    assert.equal(c.ok, false, `apply_currency 在探活返回 ${status} 时必须返回 False`)
    assert.equal(c.uncertain, true, `apply_currency 在探活返回 ${status} 时必须保持 _cursor_currency_uncertain=True`)
    assert.deepEqual(c.picks, [], `apply_currency 在探活返回 ${status} 时绝不得二次右键取通货`)
    assert.deepEqual(c.moves, [], `apply_currency 在探活返回 ${status} 时绝不得继续移往目标装备`)
    assert.deepEqual(c.clicks, [], `apply_currency 在探活返回 ${status} 时绝不得左键误抓装备`)
  }

  for (const status of ['clipboard-locked', 'move-failed', 'clipboard-empty']) {
    const c = result[`rc_${status}`]
    assert.equal(c.ok, false, `right_click_currency 在探活返回 ${status} 时必须返回 False`)
    assert.equal(c.uncertain, true, `right_click_currency 在探活返回 ${status} 时必须保持 _cursor_currency_uncertain=True`)
    assert.deepEqual(c.moves, [], `right_click_currency 在探活返回 ${status} 时绝不得移鼠`)
    assert.deepEqual(c.clicks, [], `right_click_currency 在探活返回 ${status} 时绝不得二次右键取消挂载`)
  }

  for (const status of ['cursor-clean', 'cursor-cleared']) {
    const c = result[`apply_${status}`]
    assert.equal(c.ok, true, `探活返回 ${status} 时应正常放行`)
    assert.equal(c.uncertain, false, `探活返回 ${status} 时应清零 _cursor_currency_uncertain`)
    assert.deepEqual(c.clicks, ['right', 'left'])
  }

  assert.equal(result.apply_no_prev_pos.ok, true)
  assert.equal(result.apply_no_prev_pos.uncertain, false)
  assert.equal(result.apply_no_prev_pos.probeCalled, 0)
  assert.deepEqual(result.apply_no_prev_pos.clicks, ['right', 'left'])
})

test('洗图与做装移鼠失败精准区分用户持续移鼠（USER_MOUSE_MOVED 豁免遥测）与系统/权限拦截（ITEM_MOVE_FAILED），且正常快路径零额外开销', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { ErrorDiagnosticsReporter } = await import('../electron/modules/telemetry/errorDiagnosticsReporter.js')
  const { extractRuntimeErrorPayload } = await import('../src/utils/runtimeErrorReporter.js')

  const result = runPython(`
import json
import map_rolling_template as map_mod
import crafting_template as craft_mod

# ---------- 1. map_rolling_template ----------
m_orig = {k: getattr(map_mod, k) for k in (
    "use_windows_api", "is_running", "fatal_error_reason", "last_currency_error",
    "require_game_foreground", "get_cursor_pos_windows_api", "set_cursor_pos_windows_api",
    "nudge_mouse_hover", "emit_crafting_operation", "clear_stuck_currency_cursor",
    "detect_depleted_currency", "read_clipboard_to_file", "click_mouse", "right_click_currency",
    "apply_currency", "move_mouse", "_adaptive_hover_controller", "mouse_move_delay",
)}
m_orig_sleep = map_mod.time.sleep
try:
    def reset_map():
        map_mod.use_windows_api = True
        map_mod.is_running = True
        map_mod.fatal_error_reason = ""
        map_mod.last_currency_error = None
        map_mod._last_move_drift_after_set_ok = False
        map_mod._adaptive_hover_controller = None
        map_mod.mouse_move_delay = 0.04
        map_mod.require_game_foreground = lambda: True
        map_mod.nudge_mouse_hover = lambda *_a, **_kw: True
        map_mod.emit_crafting_operation = lambda *_a, **_kw: None
        map_mod.move_mouse = m_orig["move_mouse"]
        map_mod.read_clipboard_to_file = lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("should not copy on move fail"))

    # 1a. 快路径成功：SetCursorPos 后鼠标在目标内，零探测二次 SetCursorPos
    reset_map()
    set_calls_fast = []
    cur_fast = [100, 100]
    map_mod.time.sleep = lambda _s: None
    map_mod.get_cursor_pos_windows_api = lambda: tuple(cur_fast)
    def set_fast(x, y):
        set_calls_fast.append((x, y))
        cur_fast[0], cur_fast[1] = x, y
        return True
    map_mod.set_cursor_pos_windows_api = set_fast
    fast_ok = map_mod.move_mouse(500, 600)

    # 1b. 用户持续移鼠：SetCursorPos 立即落位 (500, 600)，但 sleep(hover_wait) 期间被用户拖走 -> USER_MOUSE_MOVED（跳过清光标与耗尽探针）
    reset_map()
    cur_user = [100, 100]
    clear_calls_u = []
    depleted_calls_u = []
    map_mod.clear_stuck_currency_cursor = lambda *a, **kw: (clear_calls_u.append(1), True)[1]
    map_mod.detect_depleted_currency = lambda *a, **kw: (depleted_calls_u.append(1), None)[1]
    def sleep_user_drag(_s):
        cur_user[0], cur_user[1] = 900, 900
    map_mod.time.sleep = sleep_user_drag
    map_mod.get_cursor_pos_windows_api = lambda: tuple(cur_user)
    def set_user(x, y):
        cur_user[0], cur_user[1] = x, y
        return True
    map_mod.set_cursor_pos_windows_api = set_user
    user_reread_res = map_mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))

    # 1c. 系统/UIPI 拦截：SetCursorPos 立即被拒/无法落位 -> 仍报 ITEM_MOVE_FAILED
    reset_map()
    cur_blk = [100, 100]
    map_mod.time.sleep = lambda _s: None
    map_mod.get_cursor_pos_windows_api = lambda: tuple(cur_blk)
    map_mod.set_cursor_pos_windows_api = lambda _x, _y: False
    map_mod.mouse_controller = type("M", (), {"position": property(lambda self: (100, 100), lambda self, v: None)})()
    blocked_reread_res = map_mod.read_current_rolling_target(500, 600, attempts=2, currencies_to_verify=("chaos",))
finally:
    for k, v in m_orig.items():
        setattr(map_mod, k, v)
    map_mod.time.sleep = m_orig_sleep

# ---------- 2. crafting_template ----------
c_orig = {k: getattr(craft_mod, k) for k in (
    "use_windows_api", "is_running", "fatal_error_reason", "item_position",
    "require_game_foreground", "get_cursor_pos_windows_api", "set_cursor_pos_windows_api",
    "nudge_mouse_hover", "emit_crafting_operation", "read_clipboard_to_file",
    "move_mouse", "_adaptive_hover_controller", "mouse_move_delay",
)}
c_orig_sleep = craft_mod.time.sleep
try:
    craft_mod.use_windows_api = True
    craft_mod.is_running = True
    craft_mod.fatal_error_reason = ""
    craft_mod.item_position = {"x": 500, "y": 600}
    craft_mod._adaptive_hover_controller = None
    craft_mod.mouse_move_delay = 0.04
    craft_mod.require_game_foreground = lambda: True
    craft_mod.nudge_mouse_hover = lambda *_a, **_kw: True
    craft_mod.emit_crafting_operation = lambda *_a, **_kw: None
    craft_mod.move_mouse = c_orig["move_mouse"]
    cur_c = [120, 220]
    def sleep_c_drag(_s):
        cur_c[0], cur_c[1] = 880, 880
    craft_mod.time.sleep = sleep_c_drag
    craft_mod.get_cursor_pos_windows_api = lambda: tuple(cur_c)
    def set_c(x, y):
        cur_c[0], cur_c[1] = x, y
        return True
    craft_mod.set_cursor_pos_windows_api = set_c
    craft_mod.read_clipboard_to_file = lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("should not copy"))
    craft_user_res = craft_mod.read_current_item(attempts=2)
finally:
    for k, v in c_orig.items():
        setattr(craft_mod, k, v)
    craft_mod.time.sleep = c_orig_sleep

print(json.dumps({
    "fastOk": fast_ok,
    "fastSetCalls": len(set_calls_fast),
    "userReread": user_reread_res,
    "clearCallsU": len(clear_calls_u),
    "depletedCallsU": len(depleted_calls_u),
    "blockedReread": blocked_reread_res,
    "craftUser": craft_user_res,
}, ensure_ascii=False))
`)

  assert.equal(result.fastOk, true)
  assert.equal(result.fastSetCalls, 1, '正常快路径仅调用 1 次 SetCursorPos，零额外探测开销')
  assert.equal(result.userReread.errorCode, 'USER_MOUSE_MOVED')
  assert.match(result.userReread.error, /鼠标持续移动/)
  assert.equal(result.clearCallsU, 0)
  assert.equal(result.depletedCallsU, 0)
  assert.equal(result.blockedReread.errorCode, 'ITEM_MOVE_FAILED')
  assert.equal(result.craftUser.errorCode, 'USER_MOUSE_MOVED')

  // 验证遥测过滤：USER_MOUSE_MOVED 豁免不上报，ITEM_MOVE_FAILED 仍保留上报
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'map_roll', errorCode: 'USER_MOUSE_MOVED', message: '用户移鼠' }), null)
  assert.ok(extractRuntimeErrorPayload({ moduleKey: 'map_roll', errorCode: 'ITEM_MOVE_FAILED', message: '系统拦截' }))

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-mouse-moved-diag-'))
  try {
    const reporter = new ErrorDiagnosticsReporter({
      storageDir: tmpDir,
      runtimeMode: 'packaged',
      clientVersion: '2.13.5',
      getServerMode: () => 'cn'
    })
    const ignoredRes = await reporter.recordRuntimeError({
      moduleKey: 'map_roll',
      errorCode: 'USER_MOUSE_MOVED',
      message: '检测到洗图过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）',
      stage: 'crafting-runtime-stopped'
    })
    assert.equal(ignoredRes.queued, false)
    const keptRes = await reporter.recordRuntimeError({
      moduleKey: 'map_roll',
      errorCode: 'ITEM_MOVE_FAILED',
      message: '重新读取当前目标时未能移动到当前目标格（请勿在洗图时移动鼠标，或检查窗口权限）',
      stage: 'crafting-runtime-stopped'
    })
    assert.equal(keptRes.queued, true)
    reporter.stop()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('洗图崇高补满防回归：点击通货前拦截残留 Ctrl 修饰键、二次加长跨帧右键解粘滞并兼容探活耗尽归因（快路径零额外等待）', () => {
  const result = runPython(`
import json
import map_rolling_template as mod

orig = {k: getattr(mod, k) for k in (
    "is_running", "fatal_error_reason", "use_windows_api", "is_shift_held",
    "mouse_move_delay", "MODIFIER_SETTLE_SECONDS", "KEY_HOLD_SECONDS",
    "BUTTON_HOLD_SECONDS", "RELEASE_SETTLE_SECONDS", "CLIPBOARD_RESPONSE_MIN_SECONDS",
    "STALE_COPY_BACKOFF_SECONDS", "currency_positions", "required_currency_types",
    "verified_currency_types", "currency_remaining_counts", "currency_expected_names",
    "map_config", "_adaptive_hover_controller", "_post_currency_settle_seconds",
    "require_game_foreground", "emit_crafting_operation", "release_all_keys",
    "get_win32_api", "get_cursor_pos_windows_api", "set_cursor_pos_windows_api",
    "nudge_mouse_hover", "mouse_controller", "Button", "move_mouse", "click_mouse",
    "clear_stuck_currency_cursor", "read_clipboard_to_file", "wait_for_parse_result",
    "detect_depleted_currency", "verify_currency_available", "send_copy_command",
    "GetClipboardSequenceNumber", "pyperclip",
)}
orig_sleep = mod.time.sleep

def make_btn():
    return type("Btn", (), {"left": "left", "right": "right"})

def reset_base():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.use_windows_api = True
    mod.is_shift_held = False
    mod._adaptive_hover_controller = None
    mod._post_currency_settle_seconds = None
    mod.mouse_move_delay = 0.02
    mod.RELEASE_SETTLE_SECONDS = 0.01
    mod.BUTTON_HOLD_SECONDS = 0.015
    mod.STALE_COPY_BACKOFF_SECONDS = 0.0
    mod.currency_positions = {"chaos": {"x": 130, "y": 230}, "exalted": {"x": 160, "y": 230}}
    mod.required_currency_types = ["chaos", "exalted"]
    mod.verified_currency_types = {"chaos", "exalted"}
    mod.currency_remaining_counts = {"chaos": 50, "exalted": 10}
    mod.currency_expected_names = {"chaos": ["混沌石"], "exalted": ["崇高石"]}
    mod.map_config = {"targetKind": "atlas", "method": "chaos", "exalted": {"enabled": True}}
    mod.require_game_foreground = lambda: True
    mod.emit_crafting_operation = lambda *_a, **_kw: None

try:
    # 1. _ensure_modifiers_released_before_currency: 无卡键零等待；检测到 Ctrl 卡键自动释放并跨帧等待 >=22ms
    reset_base()
    fast_sleeps = []
    fast_releases = []
    mod.time.sleep = lambda s: fast_sleeps.append(round(float(s), 4))
    mod.release_all_keys = lambda: fast_releases.append(1)
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()
    fast_cleared = mod._ensure_modifiers_released_before_currency()

    stuck_sleeps = []
    stuck_releases = []
    mod.time.sleep = lambda s: stuck_sleeps.append(round(float(s), 4))
    mod.release_all_keys = lambda: stuck_releases.append(1)
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda vk: -32768 if vk == 0x11 else 0)})()})()
    stuck_cleared = mod._ensure_modifiers_released_before_currency()

    # 2. 第 3 轮 36ms 右键被卡顿吞掉导致崇高仍粘滞 -> 探活全无响应 -> 补发最后 1 次 >=50ms 加长跨帧右键后成功解粘滞并恢复 6 词地图
    reset_base()
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()
    cursor_2 = [500, 600]
    right_holds_2 = []
    post_click_sleeps_2 = []
    stuck_2 = {"active": True, "rightCount": 0}
    mod.Button = make_btn()
    mod.release_all_keys = lambda: None
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_2)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_2.__setitem__(0, int(x)), cursor_2.__setitem__(1, int(y)), True)[2]
    mod.nudge_mouse_hover = lambda *_a, **_kw: True
    class LagMouse:
        def __init__(self):
            self._pressed = False
        def press(self, btn):
            self._pressed = True
            if btn == "right" and tuple(cursor_2) == (500, 600):
                stuck_2["rightCount"] += 1
        def release(self, btn):
            self._pressed = False
    lm = LagMouse()
    mod.mouse_controller = lm
    def rec_sleep_2(s):
        val = round(float(s), 4)
        if lm._pressed:
            right_holds_2.append(val)
            if val >= 0.05:
                stuck_2["active"] = False
        else:
            post_click_sleeps_2.append(val)
    mod.time.sleep = rec_sleep_2
    mod.move_mouse = orig["move_mouse"]
    mod.click_mouse = orig["click_mouse"]
    mod.clear_stuck_currency_cursor = orig["clear_stuck_currency_cursor"]
    probe_retry_flags = []
    def fake_verify_2(currency, update_counts=True, retry_profile=False):
        probe_retry_flags.append(bool(retry_profile))
        if stuck_2["active"]:
            return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": False, "emptyCopy": True}
        return {"available": True, "depleted": False, "remaining": 9, "clipboardAlive": True}
    mod.verify_currency_available = fake_verify_2
    mod.detect_depleted_currency = orig["detect_depleted_currency"]
    def fake_read_2(*_a, **_kw):
        if not stuck_2["active"] and tuple(cursor_2) == (500, 600):
            return 901
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_clipboard_to_file = fake_read_2
    mod.wait_for_parse_result = lambda _id=None: {
        "category": "异界地图", "rarity": "稀有", "name": "崇高加长右键恢复图", "itemTier": 16,
        "detailedMods": [{"type": "prefix"}] * 3 + [{"type": "suffix"}] * 3,
    }
    recovered_after_long_right = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("exalted",))

    # 3. 加长右键解开粘滞后目标格仍不可读，但二次探活证实崇高已耗尽且混沌格剪贴板存活 -> 精准报 CURRENCY_DEPLETED（不误报 MAP_EXALTED_READ_FAILED）
    reset_base()
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()
    mod.time.sleep = lambda _s: None
    mod.release_all_keys = lambda: None
    mod.move_mouse = lambda *_a, **_kw: True
    stuck_3 = {"active": True}
    def fake_clear_3(_x, _y, excursion_currencies=None, hold_seconds=0.036, post_click_min_settle=0.045):
        if hold_seconds >= 0.05:
            stuck_3["active"] = False
        return True
    mod.clear_stuck_currency_cursor = fake_clear_3
    def fake_read_3(*_a, **_kw):
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_clipboard_to_file = fake_read_3
    def fake_verify_3(currency, update_counts=True, retry_profile=False):
        if stuck_3["active"]:
            return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": False, "emptyCopy": True}
        if currency == "exalted":
            return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": False, "emptyCopy": True}
        return {"available": True, "depleted": False, "remaining": 50, "clipboardAlive": True}
    mod.verify_currency_available = fake_verify_3
    mod.detect_depleted_currency = orig["detect_depleted_currency"]
    depleted_after_second_clear = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("exalted",))
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "fastCleared": fast_cleared,
    "fastSleeps": fast_sleeps,
    "fastReleases": len(fast_releases),
    "stuckCleared": stuck_cleared,
    "stuckSleeps": stuck_sleeps,
    "stuckReleases": len(stuck_releases),
    "recovered": recovered_after_long_right,
    "rightHolds2": right_holds_2,
    "postClickSleeps2": post_click_sleeps_2,
    "probeRetryFlags": probe_retry_flags,
    "depletedAfterClear": depleted_after_second_clear,
}, ensure_ascii=False))
`)

  assert.equal(result.fastCleared, false)
  assert.deepEqual(result.fastSleeps, [], '无残留修饰键时快路径必须零等待')
  assert.equal(result.fastReleases, 0)
  assert.equal(result.stuckCleared, true)
  assert.equal(result.stuckReleases, 1)
  assert.ok(result.stuckSleeps.length === 1 && result.stuckSleeps[0] >= 0.022, `检测到残留 Ctrl 时应释放并跨帧等待 >=22ms，实际 ${JSON.stringify(result.stuckSleeps)}`)

  assert.equal(result.recovered.name, '崇高加长右键恢复图')
  assert.ok(result.rightHolds2.some((h) => h >= 0.036 && h < 0.05), `第 3 轮应先发 36ms 跨帧右键，实际 ${JSON.stringify(result.rightHolds2)}`)
  assert.ok(result.rightHolds2.some((h) => h >= 0.05), `探活全无响应后应补发 >=50ms 加长跨帧右键，实际 ${JSON.stringify(result.rightHolds2)}`)
  assert.ok(result.postClickSleeps2.some((s) => s >= 0.08), `加长右键后应留足 >=80ms 结算等待，实际 ${JSON.stringify(result.postClickSleeps2)}`)
  assert.ok(result.probeRetryFlags.length >= 1 && result.probeRetryFlags.every(Boolean), 'require_clipboard_liveness 探活必须开启 retry_profile 防止低帧丢键')

  assert.equal(result.depletedAfterClear.errorCode, 'CURRENCY_DEPLETED')
  assert.match(result.depletedAfterClear.error, /崇高石已用完/)
})

test('专精制作（花园工艺/精华）防 SPECIALIZED_ITEM_UNCHANGED 误停：慢 RTT 退避复读零重复点击、单帧吞点击跨帧重试恢复、真实未变 2 次上限停机', () => {
  const result = runPython(`
import json
import crafting_template as mod

orig = {k: getattr(mod, k, None) for k in (
    "is_running", "fatal_error_reason", "crafting_kind", "crafting_options",
    "action_position", "item_position", "use_windows_api", "is_shift_held",
    "STALE_COPY_BACKOFF_SECONDS", "SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS",
    "_post_currency_settle_seconds", "_recovery_click_min_hold_seconds",
    "move_mouse", "click_mouse", "wait_after_currency_apply", "read_current_item",
    "fail_item_runtime", "release_all_keys", "get_win32_api",
    "preflight_specialized_action", "ensure_specialized_essence_available",
    "record_specialized_essence_usage", "detect_depleted_specialized_essence",
    "record_stale_copy_recheck_update",
)}
orig_sleep = mod.time.sleep

def setup_harvest():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.crafting_kind = "harvest"
    mod.crafting_options = {"checkInitialItem": False}
    mod.action_position = {"x": 300, "y": 400}
    mod.item_position = {"x": 100, "y": 200}
    mod.use_windows_api = True
    mod.is_shift_held = False
    mod.STALE_COPY_BACKOFF_SECONDS = 0.2
    mod.SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS = 2
    mod._post_currency_settle_seconds = 0.08
    mod._recovery_click_min_hold_seconds = None
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()
    mod.preflight_specialized_action = lambda: True
    mod.wait_after_currency_apply = lambda: None

try:
    # 1. 正常快路径：首读即命中，零退避、零 force_hover、零额外点击
    setup_harvest()
    sleeps_1 = []
    moves_1 = []
    clicks_1 = []
    mod.time.sleep = lambda s: sleeps_1.append(round(float(s), 4))
    mod.move_mouse = lambda x, y, force_hover=False: (moves_1.append((x, y, force_hover)), True)[1]
    mod.click_mouse = lambda btn: (clicks_1.append((btn, mod._recovery_click_min_hold_seconds)), True)[1]
    mod.read_current_item = lambda **_kw: {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "快路径"}
    ok_fast = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 2. 服务端 RTT 偏慢：首次 unchanged，退避 0.2s 复读即读出命中结果 -> 绝不重复点工艺按钮，且会话等待单调抬升
    setup_harvest()
    sleeps_2 = []
    clicks_2 = []
    mod.time.sleep = lambda s: sleeps_2.append(round(float(s), 4))
    mod.move_mouse = lambda x, y, force_hover=False: True
    mod.click_mouse = lambda btn: (clicks_2.append(btn), True)[1]
    reads_2 = [{"unchanged": True}, {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "慢RTT恢复"}]
    mod.read_current_item = lambda **_kw: reads_2.pop(0)
    mod.record_stale_copy_recheck_update = orig["record_stale_copy_recheck_update"]
    ok_rtt = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
    settle_after_rtt = mod._post_currency_settle_seconds

    # 3. 单帧掉帧吞点击：首次+退避复读均 unchanged -> 第 2 轮以 force_hover=True + >=36ms 脉宽重试点击并命中
    setup_harvest()
    moves_3 = []
    clicks_3 = []
    mod.time.sleep = lambda _s: None
    mod.release_all_keys = lambda: None
    mod.move_mouse = lambda x, y, force_hover=False: (moves_3.append((x, y, force_hover)), True)[1]
    mod.click_mouse = lambda btn: (clicks_3.append((btn, mod._recovery_click_min_hold_seconds)), True)[1]
    reads_3 = [
        {"unchanged": True},
        {"unchanged": True},
        {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "重试点击恢复"},
    ]
    mod.read_current_item = lambda **_kw: reads_3.pop(0)
    ok_retry_click = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 4. 真实命能耗尽/坐标配错：连续 2 次点击仍 unchanged -> 安全停机报 SPECIALIZED_ITEM_UNCHANGED
    setup_harvest()
    clicks_4 = []
    failures_4 = []
    mod.time.sleep = lambda _s: None
    mod.release_all_keys = lambda: None
    mod.move_mouse = lambda x, y, force_hover=False: True
    mod.click_mouse = lambda btn: (clicks_4.append(btn), True)[1]
    mod.read_current_item = lambda **_kw: {"unchanged": True}
    def fake_fail_4(reason, code="ITEM_READ_FAILED"):
        mod.is_running = False
        failures_4.append({"reason": reason, "code": code})
        return False
    mod.fail_item_runtime = fake_fail_4
    ok_exhausted = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "okFast": ok_fast,
    "sleeps1": sleeps_1,
    "moves1": moves_1,
    "clicks1": clicks_1,
    "okRtt": ok_rtt,
    "sleeps2": sleeps_2,
    "clicks2": clicks_2,
    "settleAfterRtt": round(float(settle_after_rtt or 0), 4),
    "okRetryClick": ok_retry_click,
    "moves3": moves_3,
    "clicks3": clicks_3,
    "okExhausted": ok_exhausted,
    "clicks4": clicks_4,
    "failures4": failures_4,
}, ensure_ascii=False))
`)

  assert.equal(result.okFast, true)
  assert.deepEqual(result.sleeps1, [], '正常快路径零额外等待')
  assert.equal(result.clicks1.length, 1)
  assert.equal(result.clicks1[0][1], null, '正常快路径不拉长点击脉宽')
  assert.equal(result.moves1.every((m) => m[2] === false), true)

  assert.equal(result.okRtt, true)
  assert.deepEqual(result.clicks2, ['left'], '服务端慢回包仅退避复读即可采纳结果，绝不重复点击消耗额外命能')
  assert.deepEqual(result.sleeps2, [0.2])
  assert.ok(result.settleAfterRtt > 0.08, `慢 RTT 应单调抬升会话等待，实际 ${result.settleAfterRtt}`)

  assert.equal(result.okRetryClick, true)
  assert.equal(result.clicks3.length, 2)
  assert.equal(result.clicks3[0][1], null)
  assert.ok(result.clicks3[1][1] >= 0.036, `重试点击工艺按钮应启用 >=36ms 跨帧脉宽，实际 ${JSON.stringify(result.clicks3)}`)
  assert.equal(result.moves3.some((m) => m[0] === 300 && m[1] === 400 && m[2] === true), true, '重试点击工艺按钮应启用 force_hover=True')

  assert.equal(result.okExhausted, false)
  assert.equal(result.clicks4.length, 2, '连续 2 次点击仍未变化即安全停止，不过度点击')
  assert.equal(result.failures4[0].code, 'SPECIALIZED_ITEM_UNCHANGED')
})

test('P1-1 精华模式真实链路回归（不 mock read_current_item / verify_specialized_essence_available）与 P2-1 先测卡键后释放', () => {
  const result = runPython(`
import json
import crafting_template as mod
import map_rolling_template as map_mod
import poe_runtime_common as common

ITEM_OLD = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星辰战甲\\n--------\\n物品等级: 85\\n--------\\n+30 最大生命"
ITEM_NEW = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星辰战甲\\n--------\\n物品等级: 85\\n--------\\n+120 最大生命"
ESSENCE_5 = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n贪婪的咆哮精华\\n--------\\n堆叠数量: 5/9"
ESSENCE_1 = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n贪婪的咆哮精华\\n--------\\n堆叠数量: 1/9"

orig = {k: getattr(mod, k, None) for k in (
    "is_running", "fatal_error_reason", "crafting_kind", "crafting_options",
    "action_position", "item_position", "use_windows_api", "is_shift_held",
    "STALE_COPY_BACKOFF_SECONDS", "SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS",
    "_post_currency_settle_seconds", "_recovery_click_min_hold_seconds",
    "_last_accepted_item_text", "_consecutive_identical_item_reads",
    "specialized_essence_remaining", "specialized_essence_name",
    "last_applied_currency_pos", "seen_item_texts", "localization_snapshot",
    "move_mouse", "click_mouse", "wait_after_currency_apply", "read_current_item",
    "read_clipboard_to_file", "_dispatch_clipboard_parse", "wait_for_parse_result",
    "send_copy_command", "GetClipboardSequenceNumber", "pyperclip",
    "fail_item_runtime", "release_all_keys", "get_win32_api",
    "get_cursor_pos_windows_api", "require_game_foreground",
    "preflight_specialized_action", "verify_specialized_essence_available",
    "detect_depleted_specialized_essence", "ensure_specialized_essence_available",
    "record_specialized_essence_usage", "evaluate_essence_clipboard",
    "emit_crafting_operation", "record_stale_copy_recheck_update",
)}
orig_sleep = mod.time.sleep
orig_env_pipe = mod.os.environ.get("POE_PARSE_TRANSPORT")

def run_essence_scenario(mode):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.crafting_kind = "essence"
    mod.crafting_options = {"checkInitialItem": False, "affix": {"enabled": True}, "eldritch": {"enabled": False}}
    mod.action_position = {"x": 300, "y": 400}
    mod.item_position = {"x": 100, "y": 200}
    mod.use_windows_api = True
    mod.is_shift_held = False
    mod.STALE_COPY_BACKOFF_SECONDS = 0.05
    mod.SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS = 2
    mod._post_currency_settle_seconds = 0.08
    mod._recovery_click_min_hold_seconds = None
    mod._last_accepted_item_text = None
    mod._consecutive_identical_item_reads = 0
    mod.specialized_essence_remaining = None
    mod.specialized_essence_name = ""
    mod.last_applied_currency_pos = None
    mod.seen_item_texts.clear()
    mod.localization_snapshot = {"essenceNames": ["贪婪的咆哮精华"], "canonicalEssenceNames": ["贪婪的咆哮精华"]}
    mod.os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    mod._ensure_pipe_reader = lambda: None
    mod.require_game_foreground = lambda: True
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.release_all_keys = lambda: None
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()
    mod.wait_after_currency_apply = lambda: None
    mod.read_current_item = orig["read_current_item"]
    mod.read_clipboard_to_file = orig["read_clipboard_to_file"]
    mod._dispatch_clipboard_parse = orig["_dispatch_clipboard_parse"]
    mod.preflight_specialized_action = orig["preflight_specialized_action"]
    mod.verify_specialized_essence_available = orig["verify_specialized_essence_available"]
    mod.detect_depleted_specialized_essence = orig["detect_depleted_specialized_essence"]
    mod.ensure_specialized_essence_available = orig["ensure_specialized_essence_available"]
    mod.record_specialized_essence_usage = orig["record_specialized_essence_usage"]
    mod.record_stale_copy_recheck_update = orig["record_stale_copy_recheck_update"]
    mod.evaluate_essence_clipboard = lambda txt, expected_name="": {
        "matched": "贪婪的咆哮精华" in txt and (not expected_name or expected_name in txt),
        "rawName": "贪婪的咆哮精华" if "贪婪的咆哮精华" in txt else "",
        "normalizedName": "贪婪的咆哮精华" if "贪婪的咆哮精华" in txt else "",
        "stackSize": common.parse_currency_stack_size(txt),
    }

    cursor = [100, 200]
    clip = {"seq": 10, "text": ""}
    state = {
        "itemText": ITEM_OLD,
        "essenceText": ESSENCE_1 if mode == "last_essence_slow_rtt" else ESSENCE_5,
        "itemReads": 0,
        "dispatched": {},
        "clicks": [],
        "moves": [],
        "failures": [],
    }
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor)
    mod.GetClipboardSequenceNumber = lambda: clip["seq"]
    mod.pyperclip = type("Clip", (), {"paste": staticmethod(lambda: clip["text"])})
    mod.time.sleep = lambda _s: None

    def fake_move(x, y, force_hover=False):
        cursor[0], cursor[1] = int(x), int(y)
        state["moves"].append((int(x), int(y), bool(force_hover)))
        return True
    mod.move_mouse = fake_move

    def fake_click(btn):
        state["clicks"].append((btn, tuple(cursor), mod._recovery_click_min_hold_seconds))
        if btn == "left" and tuple(cursor) == (100, 200):
            if mode == "depleted_midway":
                state["essenceText"] = ""
            elif mode == "last_essence_slow_rtt":
                state["essenceText"] = ""
        # 防止死循环回归时单测卡死
        if len(state["clicks"]) >= 12:
            mod.is_running = False
        return True
    mod.click_mouse = fake_click

    def fake_send_copy(before_seq=None, before_text="", allow_unchanged_text=False):
        pos = tuple(cursor)
        if pos == (300, 400):
            txt = state["essenceText"]
            if not txt:
                mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
                return False
            clip["seq"] += 1
            clip["text"] = txt
            return common.check_clipboard_changed(
                before_seq, before_text, mod.pyperclip,
                get_seq_fn=mod.GetClipboardSequenceNumber,
                allow_unchanged_text=allow_unchanged_text,
            )
        if pos == (100, 200):
            state["itemReads"] += 1
            if mode == "last_essence_slow_rtt" and state["itemReads"] >= 3:
                # 第 1 轮首读与 freshness 复核仍为旧文本，进入退避复读时服务端已回包新词缀
                state["itemText"] = ITEM_NEW
            clip["seq"] += 1
            clip["text"] = state["itemText"]
            return common.check_clipboard_changed(
                before_seq, before_text, mod.pyperclip,
                get_seq_fn=mod.GetClipboardSequenceNumber,
                allow_unchanged_text=allow_unchanged_text,
            )
        return False
    mod.send_copy_command = fake_send_copy

    orig_dispatch = orig["_dispatch_clipboard_parse"]
    def tracked_dispatch(clipboard_text):
        req_id = orig_dispatch(clipboard_text)
        state["dispatched"][req_id] = clipboard_text
        return req_id
    mod._dispatch_clipboard_parse = tracked_dispatch
    mod.wait_for_parse_result = lambda req_id=None: {
        "rarity": "稀有",
        "affixMatch": state["dispatched"].get(req_id) == ITEM_NEW,
        "matchedGroupName": "最大生命" if state["dispatched"].get(req_id) == ITEM_NEW else "",
    }
    def fake_fail(reason, code="ITEM_READ_FAILED"):
        mod.is_running = False
        state["failures"].append({"reason": reason, "code": code})
        return False
    mod.fail_item_runtime = fake_fail

    # 模拟 prepare_item_for_crafting 已先读取过初始装备文本
    mod._dispatch_clipboard_parse(ITEM_OLD)
    clip["seq"] += 1
    clip["text"] = ITEM_OLD

    ok = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})
    return {
        "ok": ok,
        "clicks": state["clicks"],
        "moves": state["moves"],
        "failures": state["failures"],
    }

try:
    res_persistent = run_essence_scenario("persistent_unchanged")
    res_depleted = run_essence_scenario("depleted_midway")
    res_last_rtt = run_essence_scenario("last_essence_slow_rtt")

    # P2-1: clear_stuck_currency_cursor 先测 was_stuck 再 release_all_keys()，即使 release 立刻清零异步按键态仍等待 22ms
    m_orig = {k: getattr(map_mod, k) for k in (
        "is_running", "use_windows_api", "require_game_foreground", "click_mouse",
        "release_all_keys", "get_win32_api", "move_mouse", "_resolve_hover_excursion_pos",
    )}
    m_orig_sleep = map_mod.time.sleep
    try:
        map_mod.is_running = True
        map_mod.use_windows_api = True
        map_mod.require_game_foreground = lambda: True
        map_mod.click_mouse = lambda _btn="right": True
        map_mod.move_mouse = lambda *_a, **_kw: True
        map_mod._resolve_hover_excursion_pos = lambda *_a, **_kw: None
        key_down = {"ctrl": True}
        p2_sleeps = []
        map_mod.time.sleep = lambda s: p2_sleeps.append(round(float(s), 4))
        map_mod.get_win32_api = lambda: type("Api", (), {
            "user32": type("U", (), {
                "GetAsyncKeyState": staticmethod(lambda vk: -32768 if (vk == 0x11 and key_down["ctrl"]) else 0)
            })()
        })()
        map_mod.release_all_keys = lambda: key_down.__setitem__("ctrl", False)
        p2_ok = map_mod.clear_stuck_currency_cursor(500, 600)
    finally:
        for k, v in m_orig.items():
            setattr(map_mod, k, v)
        map_mod.time.sleep = m_orig_sleep
finally:
    for k, v in orig.items():
        if v is None and k == "_recovery_click_min_hold_seconds":
            mod.__dict__.pop(k, None)
        else:
            setattr(mod, k, v)
    mod.time.sleep = orig_sleep
    if orig_env_pipe is None:
        mod.os.environ.pop("POE_PARSE_TRANSPORT", None)
    else:
        mod.os.environ["POE_PARSE_TRANSPORT"] = orig_env_pipe

print(json.dumps({
    "persistent": res_persistent,
    "depleted": res_depleted,
    "lastRtt": res_last_rtt,
    "p2Ok": p2_ok,
    "p2Sleeps": p2_sleeps,
}, ensure_ascii=False))
`)

  // 1. 精华未耗尽但物品持续未变：第 2 轮触发 force_hover=True + >=36ms 重试，并于第 2 轮后安全停机报 SPECIALIZED_ITEM_UNCHANGED（共 4 次点击=2 轮）
  assert.equal(result.persistent.ok, false)
  assert.equal(result.persistent.clicks.length, 4, `应精确执行 2 轮（右键+左键共 4 次点击）即安全停机，绝不死循环，实际 ${JSON.stringify(result.persistent.clicks)}`)
  assert.equal(result.persistent.clicks[0][2], null, '第 1 轮快路径不拉长点击脉宽')
  assert.ok(result.persistent.clicks[2][2] >= 0.036 && result.persistent.clicks[3][2] >= 0.036, `第 2 轮重试应启用 >=36ms 跨帧脉宽，实际 ${JSON.stringify(result.persistent.clicks)}`)
  assert.equal(result.persistent.moves.some((m) => m[0] === 300 && m[1] === 400 && m[2] === true), true, '第 2 轮重试取精华应启用 force_hover=True')
  assert.equal(result.persistent.failures[0].code, 'SPECIALIZED_ITEM_UNCHANGED')

  // 2. 精华中途耗尽：首轮退避复读仍未变后真实探查精华格为空，立刻报 CURRENCY_DEPLETED 停机不重试（仅 1 轮=2 次点击）
  assert.equal(result.depleted.ok, false)
  assert.equal(result.depleted.clicks.length, 2, `精华耗尽后绝不应进入第 2 轮重试，实际 ${JSON.stringify(result.depleted.clicks)}`)
  assert.equal(result.depleted.failures[0].code, 'CURRENCY_DEPLETED')
  assert.match(result.depleted.failures[0].reason, /贪婪的咆哮精华已用完/)

  // 3. 最后 1 颗精华慢 RTT：先退避复读物品格拿到命中结果，成功完结不误报 CURRENCY_DEPLETED（仅 1 轮=2 次点击）
  assert.equal(result.lastRtt.ok, true)
  assert.equal(result.lastRtt.clicks.length, 2)
  assert.deepEqual(result.lastRtt.failures, [])

  // 4. P2-1: clear_stuck_currency_cursor 先测卡键再释放，确保 release 清零按键态后仍等待 22ms 跨帧结算
  assert.equal(result.p2Ok, true)
  assert.equal(result.p2Sleeps[0], 0.022, `检测到残留 Ctrl 后应先等待 22ms 跨帧结算，实际 ${JSON.stringify(result.p2Sleeps)}`)
})

test('专精制作（花园工艺/精华）与启动移鼠加固：瞬态重试、USER_MOUSE_MOVED 分流、失焦不覆写与花园工艺跨格悬停刷新（快路径零额外等待）', () => {
  const result = runPython(`
import json
import crafting_template as mod

orig = {k: getattr(mod, k, None) for k in (
    "is_running", "fatal_error_reason", "crafting_kind", "crafting_options",
    "action_position", "item_position", "use_windows_api", "is_shift_held",
    "CRAFT_APPLY_MOVE_MAX_ATTEMPTS", "ACTION_RETRY_BACKOFF_SECONDS",
    "_last_move_drift_after_set_ok", "_cursor_currency_uncertain",
    "last_applied_currency_pos", "last_currency_error", "currency_positions",
    "verified_currency_types",
    "move_mouse", "click_mouse", "wait_after_currency_apply", "read_current_item",
    "read_clipboard_to_file", "wait_for_parse_result",
    "fail_item_runtime", "fail_item_preparation", "release_all_keys",
    "get_win32_api", "get_cursor_pos_windows_api", "set_cursor_pos_windows_api",
    "nudge_mouse_hover", "require_game_foreground", "emit_crafting_operation",
    "preflight_specialized_action", "ensure_specialized_essence_available",
    "record_specialized_essence_usage", "right_click_currency",
    "record_currency_usage", "ensure_currency_available",
)}
orig_sleep = mod.time.sleep

def reset_craft(kind="harvest"):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.crafting_kind = kind
    mod.crafting_options = {"checkInitialItem": False, "affix": {"enabled": True}, "eldritch": {"enabled": False}}
    mod.action_position = {"x": 300, "y": 400}
    mod.item_position = {"x": 100, "y": 200}
    mod.use_windows_api = True
    mod.is_shift_held = False
    mod.CRAFT_APPLY_MOVE_MAX_ATTEMPTS = 3
    mod.ACTION_RETRY_BACKOFF_SECONDS = 0.12
    mod._last_move_drift_after_set_ok = False
    mod._cursor_currency_uncertain = False
    mod.last_applied_currency_pos = None
    mod.last_currency_error = None
    mod.currency_positions = {"chaos": {"x": 350, "y": 450}}
    mod.verified_currency_types = {"chaos"}
    mod.require_game_foreground = lambda: True
    mod.release_all_keys = lambda: None
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.preflight_specialized_action = lambda: True
    mod.ensure_specialized_essence_available = lambda: True
    mod.record_specialized_essence_usage = lambda: None
    mod.wait_after_currency_apply = lambda: None
    mod.get_win32_api = lambda: type("Api", (), {"user32": type("U", (), {"GetAsyncKeyState": staticmethod(lambda _vk: 0)})()})()

try:
    # 1. 花园工艺按钮首次移鼠瞬态失败 -> 短退避 + force_hover=True 重试成功，仅点击 1 次并命中
    reset_craft("harvest")
    sleeps_1 = []
    moves_1 = []
    clicks_1 = []
    action_calls = {"n": 0}
    mod.time.sleep = lambda s: sleeps_1.append(round(float(s), 4))
    def fake_move_1(x, y, force_hover=False):
        moves_1.append((int(x), int(y), bool(force_hover)))
        if (int(x), int(y)) == (300, 400):
            action_calls["n"] += 1
            return action_calls["n"] >= 2
        return True
    mod.move_mouse = fake_move_1
    mod.click_mouse = lambda btn: (clicks_1.append(btn), True)[1]
    mod.read_current_item = lambda **_kw: {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "瞬态重试命中"}
    ok_transient = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 2. 花园工艺按钮移鼠持续被用户拉偏 -> 归类 USER_MOUSE_MOVED，绝不误报 SPECIALIZED_ACTION_FAILED
    reset_craft("harvest")
    failures_2 = []
    cursor_2 = [100, 200]
    mod.time.sleep = lambda _s: None
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_2)
    def fake_set_2(x, y):
        cursor_2[0], cursor_2[1] = int(x), int(y)
        return True
    mod.set_cursor_pos_windows_api = fake_set_2
    def fake_move_drift_2(x, y, force_hover=False):
        mod._last_move_drift_after_set_ok = True
        return False
    mod.move_mouse = fake_move_drift_2
    mod.click_mouse = lambda _btn: True
    mod.fail_item_runtime = lambda reason, code="ITEM_READ_FAILED": (setattr(mod, "is_running", False), failures_2.append({"reason": reason, "code": code}), False)[2]
    ok_user_moved = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 3. 花园工艺按钮 SetCursorPos 被权限拦截（无 drift 标志）-> 仍精准保留 SPECIALIZED_ACTION_FAILED
    reset_craft("harvest")
    failures_3 = []
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda x, y, force_hover=False: False
    mod.click_mouse = lambda _btn: True
    mod.fail_item_runtime = lambda reason, code="ITEM_READ_FAILED": (setattr(mod, "is_running", False), failures_3.append({"reason": reason, "code": code}), False)[2]
    ok_perm_blocked = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 4. 花园工艺点击按钮期间游戏失焦（require_game_foreground 已停机）-> 绝不二次调用 fail_item_runtime 覆写事件
    reset_craft("harvest")
    failures_4 = []
    mod.time.sleep = lambda _s: None
    def fake_move_lost_focus_4(x, y, force_hover=False):
        mod.is_running = False
        mod.fatal_error_reason = "游戏窗口运行中失去前台，制作已安全停止"
        return False
    mod.move_mouse = fake_move_lost_focus_4
    mod.fail_item_runtime = lambda reason, code="ITEM_READ_FAILED": (failures_4.append({"reason": reason, "code": code}), False)[1]
    ok_lost_focus = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 5. 精华分支：右键取精华成功后移往物品格首跳失败 -> 仅重试 move_mouse，绝不重复右键精华
    reset_craft("essence")
    clicks_5 = []
    item_moves_5 = {"n": 0}
    mod.time.sleep = lambda _s: None
    def fake_move_5(x, y, force_hover=False):
        if (int(x), int(y)) == (100, 200):
            item_moves_5["n"] += 1
            return item_moves_5["n"] >= 2
        return True
    mod.move_mouse = fake_move_5
    mod.click_mouse = lambda btn: (clicks_5.append(btn), True)[1]
    mod.read_current_item = lambda **_kw: {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "精华重试命中"}
    ok_essence_retry = mod.craft_specialized({"rarity": "稀有", "affixMatch": False})

    # 6. 启动 prepare_item_for_crafting：持续用户挪鼠 -> 归类 USER_MOUSE_MOVED
    reset_craft("harvest")
    prep_failures_6 = []
    cursor_6 = [50, 50]
    mod.time.sleep = lambda _s: None
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_6)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_6.__setitem__(0, int(x)), cursor_6.__setitem__(1, int(y)), True)[2]
    def fake_move_drift_6(x, y, force_hover=False):
        mod._last_move_drift_after_set_ok = True
        return False
    mod.move_mouse = fake_move_drift_6
    mod.fail_item_preparation = lambda reason, code="ITEM_PREPARATION_FAILED": (setattr(mod, "is_running", False), prep_failures_6.append({"reason": reason, "code": code}), None)[2]
    prep_res_6 = mod.prepare_item_for_crafting()

    # 7. 花园工艺后 read_current_item 连续 2 次 sequence-unchanged -> 第 3 轮无点击借 action_position 跨格离槽刷新悬停恢复读回
    reset_craft("harvest")
    mod.read_current_item = orig["read_current_item"]
    mod.time.sleep = lambda _s: None
    cursor_7 = [100, 200]
    visited_7 = []
    clicks_7 = []
    exited_slot_7 = {"ok": False}
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_7)
    def fake_move_7(x, y, force_hover=False):
        cursor_7[0], cursor_7[1] = int(x), int(y)
        visited_7.append((int(x), int(y), bool(force_hover)))
        if abs(int(x) - 100) > 40 or abs(int(y) - 200) > 40:
            exited_slot_7["ok"] = True
        return True
    mod.move_mouse = fake_move_7
    mod.click_mouse = lambda btn: (clicks_7.append(btn), True)[1]
    def fake_read_clip_7(*_a, **_kw):
        if exited_slot_7["ok"] and tuple(cursor_7) == (100, 200):
            return 777
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_clipboard_to_file = fake_read_clip_7
    mod.wait_for_parse_result = lambda _id=None: {"rarity": "稀有", "affixMatch": True, "matchedGroupName": "跨格刷新恢复"}
    harvest_read_recovered = mod.read_current_item(attempts=4, verify_freshness=True)

    # 8. 普通做装 apply_currency：用户持续挪鼠导致无法移到目标物品 -> 归类 USER_MOUSE_MOVED 并停机
    reset_craft("general")
    failures_8 = []
    cursor_8 = [350, 450]
    mod.time.sleep = lambda _s: None
    mod.right_click_currency = lambda _cur: True
    mod.get_cursor_pos_windows_api = lambda: tuple(cursor_8)
    mod.set_cursor_pos_windows_api = lambda x, y: (cursor_8.__setitem__(0, int(x)), cursor_8.__setitem__(1, int(y)), True)[2]
    def fake_move_drift_8(x, y, force_hover=False):
        mod._last_move_drift_after_set_ok = True
        return False
    mod.move_mouse = fake_move_drift_8
    mod.fail_item_runtime = lambda reason, code="ITEM_READ_FAILED": (setattr(mod, "is_running", False), failures_8.append({"reason": reason, "code": code}), False)[2]
    ok_apply_user_moved = mod.apply_currency("chaos")
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "okTransient": ok_transient,
    "sleeps1": sleeps_1,
    "moves1": moves_1,
    "clicks1": clicks_1,
    "okUserMoved": ok_user_moved,
    "failures2": failures_2,
    "okPermBlocked": ok_perm_blocked,
    "failures3": failures_3,
    "okLostFocus": ok_lost_focus,
    "failures4": failures_4,
    "okEssenceRetry": ok_essence_retry,
    "clicks5": clicks_5,
    "itemMoves5": item_moves_5["n"],
    "prepRes6": prep_res_6,
    "prepFailures6": prep_failures_6,
    "harvestReadRecovered": harvest_read_recovered,
    "visited7": visited_7,
    "clicks7": clicks_7,
    "okApplyUserMoved": ok_apply_user_moved,
    "failures8": failures_8,
}, ensure_ascii=False))
`)

  // 1. 花园工艺按钮瞬态抖动短退避重试恢复
  assert.equal(result.okTransient, true)
  assert.deepEqual(result.sleeps1, [0.12])
  assert.deepEqual(result.clicks1, ['left'], '移鼠瞬态失败恢复后仅执行 1 次左键点击')
  assert.deepEqual(result.moves1.slice(0, 2), [[300, 400, false], [300, 400, true]])

  // 2. 花园工艺按钮用户持续挪鼠 -> USER_MOUSE_MOVED
  assert.equal(result.okUserMoved, false)
  assert.equal(result.failures2.length, 1)
  assert.equal(result.failures2[0].code, 'USER_MOUSE_MOVED')

  // 3. 权限/系统拦截无漂移标志 -> 保留 SPECIALIZED_ACTION_FAILED
  assert.equal(result.okPermBlocked, false)
  assert.equal(result.failures3.length, 1)
  assert.equal(result.failures3[0].code, 'SPECIALIZED_ACTION_FAILED')

  // 4. 游戏失焦后绝不二次调用 fail_item_runtime 覆写事件
  assert.equal(result.okLostFocus, false)
  assert.deepEqual(result.failures4, [])

  // 5. 精华分支右键成功后移向物品格仅重试 move_mouse，不重复右键精华
  assert.equal(result.okEssenceRetry, true)
  assert.deepEqual(result.clicks5, ['right', 'left'], '右键取精华成功后移向物品格重试绝不得重复右键精华')
  assert.equal(result.itemMoves5, 2)

  // 6. prepare_item_for_crafting 用户持续挪鼠 -> USER_MOUSE_MOVED
  assert.equal(result.prepRes6, null)
  assert.equal(result.prepFailures6.length, 1)
  assert.equal(result.prepFailures6[0].code, 'USER_MOUSE_MOVED')

  // 7. 花园工艺 read_current_item 连续 2 次无响应 -> 无点击跨格离槽刷新悬停恢复
  assert.equal(result.harvestReadRecovered.affixMatch, true)
  assert.ok(result.visited7.some(([x, y]) => x === 300 && y === 400), '花园工艺连续 2 次无响应时应无点击移至工艺按钮坐标触发真实 MouseLeave')
  assert.deepEqual(result.clicks7, [], '跨格悬停刷新绝不得执行任何点击')

  // 8. 普通做装 apply_currency 用户持续挪鼠 -> USER_MOUSE_MOVED
  assert.equal(result.okApplyUserMoved, false)
  assert.equal(result.failures8.length, 1)
  assert.equal(result.failures8[0].code, 'USER_MOUSE_MOVED')
})

test('洗图 read_current_rolling_target 错类重读恢复：首读误读非地图时退避+force_hover+无点击跨格刷新悬停（快路径零开销，真非地图仍停机）', () => {
  const result = runPython(`
import json
import map_rolling_template as mod

orig = {k: getattr(mod, k, None) for k in (
    "is_running", "fatal_error_reason", "map_config", "currency_positions",
    "required_currency_types", "_post_currency_settle_seconds",
    "move_mouse", "click_mouse", "release_all_keys", "read_and_parse",
    "wait_for_parse_result", "emit_crafting_operation",
    "clear_stuck_currency_cursor", "record_stale_copy_recheck_update",
)}
orig_sleep = mod.time.sleep

def reset_map():
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.map_config = {"targetKind": "atlas", "method": "chaos"}
    mod.currency_positions = {"chaos": {"x": 130, "y": 230}}
    mod.required_currency_types = ["chaos"]
    mod._post_currency_settle_seconds = 0.08
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.release_all_keys = lambda: None
    mod.record_stale_copy_recheck_update = orig["record_stale_copy_recheck_update"]

try:
    # 1. 正常快路径：首读即匹配地图，零退避、零 force_hover、零额外移鼠
    reset_map()
    sleeps_1 = []
    calls_1 = []
    mod.time.sleep = lambda s: sleeps_1.append(round(float(s), 4))
    mod.read_and_parse = lambda x, y, allow_unchanged_text=False, verify_freshness=None, force_hover=False: (
        calls_1.append({"allow": allow_unchanged_text, "force": force_hover}), 101
    )[1]
    mod.wait_for_parse_result = lambda _id=None: {"category": "异界地图", "rarity": "稀有", "name": "正常快路径图"}
    fast_res = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))

    # 2. 首读残留通货 tooltip（类别=可堆叠通货）-> 第 2 轮退避 0.08s + force_hover=True + allow_unchanged=False 恢复读回地图并上调生效等待
    reset_map()
    sleeps_2 = []
    calls_2 = []
    req_2 = {"n": 0}
    mod.time.sleep = lambda s: sleeps_2.append(round(float(s), 4))
    def fake_rp_2(x, y, allow_unchanged_text=False, verify_freshness=None, force_hover=False):
        req_2["n"] += 1
        calls_2.append({"allow": allow_unchanged_text, "force": force_hover})
        return req_2["n"]
    mod.read_and_parse = fake_rp_2
    mod.wait_for_parse_result = lambda rid=None: (
        {"category": "可堆叠通货", "rarity": "通货", "name": "混沌石"}
        if rid == 1
        else {"category": "异界地图", "rarity": "稀有", "name": "重悬停恢复图"}
    )
    recovered_2 = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))
    settle_after_2 = mod._post_currency_settle_seconds

    # 3. 首读通货 -> 第 2 轮仍停留在旧通货返回 unchanged（不误判为地图未变）-> 第 3 轮无点击跨格离槽移出再回位恢复地图，绝不调用右键清光标
    reset_map()
    sleeps_3 = []
    moves_3 = []
    clicks_3 = []
    clears_3 = []
    calls_3 = []
    exited_3 = {"ok": False}
    mod.time.sleep = lambda s: sleeps_3.append(round(float(s), 4))
    def fake_move_3(x, y, force_hover=False):
        moves_3.append((int(x), int(y), bool(force_hover)))
        if abs(int(x) - 500) > 40 or abs(int(y) - 600) > 40:
            exited_3["ok"] = True
        return True
    mod.move_mouse = fake_move_3
    mod.click_mouse = lambda btn="right": (clicks_3.append(btn), True)[1]
    mod.clear_stuck_currency_cursor = lambda *a, **kw: (clears_3.append(True), True)[1]
    attempt_3 = {"n": 0}
    def fake_rp_3(x, y, allow_unchanged_text=False, verify_freshness=None, force_hover=False):
        attempt_3["n"] += 1
        calls_3.append({"allow": allow_unchanged_text, "force": force_hover, "exited": exited_3["ok"]})
        if attempt_3["n"] == 1:
            return 301
        if attempt_3["n"] == 2:
            return "unchanged"
        if exited_3["ok"]:
            return 303
        return "unchanged"
    mod.read_and_parse = fake_rp_3
    mod.wait_for_parse_result = lambda rid=None: (
        {"category": "可堆叠通货", "rarity": "通货", "name": "混沌石"}
        if rid == 301
        else {"category": "异界地图", "rarity": "稀有", "name": "跨格解冻恢复图"}
    )
    recovered_3 = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))

    # 4. 格内真实为非地图物品（全部 4 轮均错类）-> 仍精准报错「解析类别不是当前目标 地图」保护性停机
    reset_map()
    mod.time.sleep = lambda _s: None
    mod.move_mouse = lambda *_a, **_kw: True
    mod.read_and_parse = lambda *_a, **_kw: 401
    mod.wait_for_parse_result = lambda _rid=None: {"category": "可堆叠通货", "rarity": "通货", "name": "混沌石"}
    failed_4 = mod.read_current_rolling_target(500, 600, attempts=4, currencies_to_verify=("chaos",))
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "fastRes": fast_res,
    "sleeps1": sleeps_1,
    "calls1": calls_1,
    "recovered2": recovered_2,
    "sleeps2": sleeps_2,
    "calls2": calls_2,
    "settleAfter2": round(float(settle_after_2 or 0), 4),
    "recovered3": recovered_3,
    "sleeps3": sleeps_3,
    "moves3": moves_3,
    "clicks3": clicks_3,
    "clears3": clears_3,
    "calls3": calls_3,
    "failed4": failed_4,
}, ensure_ascii=False))
`)

  // 1. 正常快路径零开销
  assert.equal(result.fastRes.name, '正常快路径图')
  assert.deepEqual(result.sleeps1, [])
  assert.deepEqual(result.calls1, [{ allow: false, force: false }])

  // 2. 错类残留 -> 退避 + force_hover=True + allow_unchanged=False 恢复
  assert.equal(result.recovered2.name, '重悬停恢复图')
  assert.deepEqual(result.sleeps2, [0.08])
  assert.deepEqual(result.calls2, [
    { allow: false, force: false },
    { allow: false, force: true },
  ])
  assert.ok(result.settleAfter2 > 0.08, `错类恢复后应单调抬升会话生效等待，实际 ${result.settleAfter2}`)

  // 3. 错类 + unchanged -> 保持错类重试态 -> 第 3 轮无点击跨格离槽恢复且零右键
  assert.equal(result.recovered3.name, '跨格解冻恢复图')
  assert.deepEqual(result.sleeps3, [0.08, 0.16])
  assert.ok(result.moves3.some(([x, y]) => x === 130 && y === 230), '持续错类时第 3 轮应无点击移出至远处通货格触发 MouseLeave')
  assert.deepEqual(result.clicks3, [], '错类跨格刷新悬停绝不得右键点击')
  assert.deepEqual(result.clears3, [], '错类读回说明光标未粘滞，绝不得触发 clear_stuck_currency_cursor')
  assert.equal(result.calls3[2].force, true)
  assert.equal(result.calls3[2].exited, true)

  // 4. 真实非地图物品仍精准报错停机
  assert.equal(result.failed4.error, '解析类别不是当前目标 地图')
})

test('洗图防误拾回归：重铸+点金仅重叠单程移鼠并原位右键清残留、右键独立保护脉宽、_cursor_currency_uncertain 清理与存仓自适应修饰键', () => {
  const result = runPython(`
import json, sys, types
sys.path.insert(0, "src/assets/scripts")
import map_rolling_template as mod

orig_keys = [
    "is_running", "fatal_error_reason", "last_currency_error", "_cursor_currency_uncertain",
    "verified_currency_types", "currency_positions", "currency_remaining_counts",
    "map_config", "server_id", "_post_currency_settle_seconds", "_adaptive_hover_controller",
    "mouse_move_delay", "MODIFIER_SETTLE_SECONDS", "KEY_HOLD_SECONDS", "BUTTON_HOLD_SECONDS",
    "RELEASE_SETTLE_SECONDS", "use_windows_api", "mouse_controller", "keyboard_controller",
    "Button", "Key", "require_game_foreground", "move_mouse", "click_mouse",
    "get_cursor_pos_windows_api", "ensure_currency_available", "emit_crafting_operation",
    "record_currency_usage", "read_current_rolling_target", "stash_item", "send_copy_command",
    "GetClipboardSequenceNumber", "pyperclip",
]
orig = {k: getattr(mod, k) for k in orig_keys}
orig_sleep = mod.time.sleep

try:
    # 1. click_mouse 在 auto 模式下对右键单独守住 >=24ms hold / >=22ms settle，左键保持 18ms/18ms 快路径
    mod.apply_runtime_config({
        "serverId": "international",
        "language": "en",
        "timing": {
            "timingMode": "auto",
            "operationDelayMs": 40,
            "adaptiveProfile": {"stableMoveDelayMs": 86.4, "emaCopyMs": 2.1, "lastRunHadAnomaly": True},
        },
    })
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.require_game_foreground = lambda: True
    click_sleeps = []
    mod.time.sleep = lambda s: click_sleeps.append(round(float(s), 4))
    mod.Button = types.SimpleNamespace(left="L", right="R")
    btn_ops = []
    mod.mouse_controller = types.SimpleNamespace(
        press=lambda b: btn_ops.append(("down", b)),
        release=lambda b: btn_ops.append(("up", b)),
    )
    mod.click_mouse("left")
    left_sleeps = list(click_sleeps)
    click_sleeps.clear()
    mod.click_mouse("right")
    right_sleeps = list(click_sleeps)

    # 2. 重铸+点金流水线（高移鼠基线 86.4ms + 国际服）：
    #    - 即使 eff_move 较高，extra_wait 绝不归零（>= 35ms），且在重铸与点金之间原位对目标格执行 1 次安全右键清理残留重铸石
    #    - 模拟「重铸左键被吞 -> 重铸石仍粘在光标」场景：若无原位清理，点金格右键会取消重铸导致左键拾起地图；有原位清理后，点金可正常拾起且地图不被拾起
    mod.verified_currency_types = {"scouring", "alchemy"}
    mod.currency_positions = {"scouring": {"x": 120, "y": 220}, "alchemy": {"x": 160, "y": 220}}
    mod.currency_remaining_counts = {"scouring": 500, "alchemy": 500}
    mod.map_config = {
        "targetKind": "atlas",
        "serverId": "international",
        "method": "alchemy",
        "autoStash": False,
        "vaal": {"enabled": False},
        "exalted": {"enabled": False},
        "match": {"blacklist": ["Reflect"], "whitelist": [], "mandatoryStats": {}, "optionalStats": {}},
    }
    mod._post_currency_settle_seconds = None
    mod._cursor_currency_uncertain = False
    mod.use_windows_api = True
    cur_pos = [500, 600]
    cursor_currency = [None]
    picked_up_map = [False]
    scour_left_drop_once = [True]
    pipeline_events = []
    pipeline_sleeps = []

    mod.time.sleep = lambda s: pipeline_sleeps.append(round(float(s), 4))
    mod.get_cursor_pos_windows_api = lambda: tuple(cur_pos)
    def sim_move(x, y, force_hover=False):
        cur_pos[0], cur_pos[1] = int(x), int(y)
        pipeline_events.append(("move", int(x), int(y)))
        return True
    def sim_click(button="left"):
        x, y = cur_pos
        pipeline_events.append(("click", button, x, y, cursor_currency[0]))
        if button == "right":
            if cursor_currency[0] is not None:
                # PoE 行为：光标已有通货时，任意位置的右键都会取消当前通货（而非拾取新通货）
                cursor_currency[0] = None
            elif (x, y) == (120, 220):
                cursor_currency[0] = "scouring"
            elif (x, y) == (160, 220):
                cursor_currency[0] = "alchemy"
        elif button == "left" and (x, y) == (500, 600):
            if cursor_currency[0] is None:
                picked_up_map[0] = True
            elif cursor_currency[0] == "scouring" and scour_left_drop_once[0]:
                # 模拟 4K 帧抖动导致重铸左键被吞：重铸石残留在光标上
                scour_left_drop_once[0] = False
            else:
                cursor_currency[0] = None
        return True
    mod.move_mouse = sim_move
    mod.click_mouse = sim_click
    mod.emit_crafting_operation = lambda *a, **kw: None
    mod.record_currency_usage = lambda c: pipeline_events.append(("used", c))
    mod.read_current_rolling_target = lambda _x, _y, **kw: {
        "category": "异界地图", "rarity": "稀有", "name": "达标图",
        "explicitMods": [], "implicitMods": [], "itemQuantity": 90,
    }
    bad_rare = {
        "category": "异界地图", "rarity": "稀有", "name": "黑名单图",
        "explicitMods": ["Reflect"], "implicitMods": [], "itemQuantity": 80,
    }
    pipe_outcome = mod.process_single_map(dict(bad_rare), 500, 600)

    # 3. _cursor_currency_uncertain 保护：首次移往目标失败留下未知光标态 -> 下一次 apply_currency 先原位右键清理再拾取通货
    mod._cursor_currency_uncertain = True
    uncertain_events = []
    cur_pos[0], cur_pos[1] = 500, 600
    mod.move_mouse = lambda x, y, force_hover=False: (cur_pos.__setitem__(0, int(x)), cur_pos.__setitem__(1, int(y)), uncertain_events.append(("move", int(x), int(y))), True)[3]
    mod.click_mouse = lambda button="left": (uncertain_events.append(("click", button, cur_pos[0], cur_pos[1])), True)[1]
    mod.time.sleep = lambda _s: None
    uncertain_ok = mod.apply_currency("alchemy", 500, 600, wait_after_apply=False)
    uncertain_flag_after = mod._cursor_currency_uncertain

    # 4. stash_item 在 auto 模式异常阶梯下同步拉长 Ctrl 修饰键稳定时长（避免退化为裸左键拾起地图）
    mod._adaptive_hover_controller.anomaly_count = 2
    stash_sleeps = []
    mod.time.sleep = lambda s: stash_sleeps.append(round(float(s), 4))
    mod.Key = types.SimpleNamespace(ctrl="CTRL")
    mod.keyboard_controller = types.SimpleNamespace(press=lambda _k: None, release=lambda _k: None)
    mod.move_mouse = lambda *_a, **_kw: True
    mod.click_mouse = lambda _btn="left": True
    mod.GetClipboardSequenceNumber = lambda: 1
    mod.pyperclip = types.SimpleNamespace(paste=lambda: "")
    mod.send_copy_command = lambda *_a, **_kw: False
    stash_ok = mod.stash_item(500, 600)
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "leftSleeps": left_sleeps,
    "rightSleeps": right_sleeps,
    "pipeOutcome": pipe_outcome,
    "pickedUpMap": picked_up_map[0],
    "pipelineEvents": pipeline_events,
    "pipelineSleeps": pipeline_sleeps,
    "uncertainOk": uncertain_ok,
    "uncertainFlagAfter": uncertain_flag_after,
    "uncertainEvents": uncertain_events,
    "stashOk": stash_ok,
    "stashSleeps": stash_sleeps,
}, ensure_ascii=False))
`)

  assert.deepEqual(result.leftSleeps, [0.018, 0.018], '正常左键应保持 18ms/18ms 快路径')
  assert.deepEqual(result.rightSleeps, [0.024, 0.022], 'auto 模式右键拾取通货应守住 24ms hold / 22ms settle 底线')

  assert.equal(result.pipeOutcome.status, 'completed-qualified')
  assert.equal(result.pickedUpMap, false, '重铸左键被吞时，原位安全右键应先取消残留重铸石，绝不可把地图拾起到鼠标上')
  assert.ok(
    result.pipelineEvents.some((e) => e[0] === 'click' && e[1] === 'right' && e[2] === 500 && e[3] === 600 && e[4] === 'scouring'),
    `重铸与点金之间应在目标格原位右键取消残留重铸石，实际事件：${JSON.stringify(result.pipelineEvents)}`
  )
  assert.ok(
    result.pipelineSleeps.some((s) => s >= 0.035),
    `高移鼠基线下重铸后仍须保留 >=35ms 帧结算等待，绝不归零，实际 sleeps=${JSON.stringify(result.pipelineSleeps)}`
  )

  assert.equal(result.uncertainOk, true)
  assert.equal(result.uncertainFlagAfter, false)
  assert.deepEqual(result.uncertainEvents[0], ['click', 'right', 500, 600], '残留未知光标态时应先在目标格原位右键清理再移往通货')

  assert.equal(result.stashOk, true)
  assert.ok(result.stashSleeps[0] >= 0.032, `异常阶梯下 stash_item 的 Ctrl 稳定时长应自动拉长至 >=32ms，实际 ${result.stashSleeps}`)
})

test('洗图误拾自愈回归：双帧差分五重判据严格识别空槽绿框+图标并安全放回，静态地图/绿物品/冻结/空槽绝不误左键', () => {
  const result = runPython(`
import json, sys
sys.path.insert(0, "src/assets/scripts")
import map_rolling_template as mod

def make_slot_bgra(w, h, ring_rgb, core_rgb):
    buf = bytearray(w * h * 4)
    cx = (w - 1) * 0.5
    cy = (h - 1) * 0.5
    for py in range(h):
        ny = abs(py - cy) / max(1.0, cy)
        for px in range(w):
            nx = abs(px - cx) / max(1.0, cx)
            d = nx if nx >= ny else ny
            r, g, b = ring_rgb if d >= 0.55 else core_rgb
            idx = (py * w + px) * 4
            buf[idx] = b
            buf[idx + 1] = g
            buf[idx + 2] = r
            buf[idx + 3] = 255
    return bytes(buf)

W, H = 64, 64
empty_slot = make_slot_bgra(W, H, (12, 12, 14), (12, 12, 14))
picked_hover_slot = make_slot_bgra(W, H, (32, 62, 34), (72, 66, 60))
normal_map_slot = make_slot_bgra(W, H, (28, 30, 38), (68, 62, 58))
static_green_item = make_slot_bgra(W, H, (32, 68, 36), (48, 86, 52))

# 1. 五重判据单元测试
a_picked = mod._analyze_picked_up_slot_pair(empty_slot, picked_hover_slot, W, H)
a_normal = mod._analyze_picked_up_slot_pair(normal_map_slot, normal_map_slot, W, H)
a_static_green = mod._analyze_picked_up_slot_pair(static_green_item, static_green_item, W, H)
a_empty_no_item = mod._analyze_picked_up_slot_pair(empty_slot, empty_slot, W, H)
a_green_without_icon = mod._analyze_picked_up_slot_pair(empty_slot, make_slot_bgra(W, H, (32, 62, 34), (14, 14, 16)), W, H)

# 2. 端到端 read_current_rolling_target 自愈：
#    全部常规 4 轮 + 2 次右键清光标 + 通货探活均无响应后，双帧差分确认地图被拾起 -> 原位左键放回 -> 立即重读恢复并上报自适应异常
orig_keys = [
    "is_running", "fatal_error_reason", "grid_config", "currency_positions",
    "required_currency_types", "map_config", "use_windows_api", "_adaptive_hover_controller",
    "require_game_foreground", "move_mouse", "get_cursor_pos_windows_api", "click_mouse",
    "clear_stuck_currency_cursor", "detect_depleted_currency", "_capture_slot_bgra",
    "read_and_parse", "wait_for_parse_result", "emit_crafting_operation", "release_all_keys",
]
orig = {k: getattr(mod, k) for k in orig_keys}
orig_sleep = mod.time.sleep

try:
    mod.apply_runtime_config({
        "serverId": "international",
        "language": "en",
        "timing": {"timingMode": "auto", "operationDelayMs": 40},
    })
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.grid_config = {"rows": 5, "cols": 12, "startX": 2600, "startY": 1100, "offsetX": 96, "offsetY": 96}
    mod.currency_positions = {"alchemy": {"x": 300, "y": 400}, "scouring": {"x": 380, "y": 400}}
    mod.required_currency_types = ["scouring", "alchemy"]
    mod.map_config = {"targetKind": "atlas", "method": "alchemy"}
    mod.use_windows_api = True
    mod.time.sleep = lambda _s: None
    mod.require_game_foreground = lambda: True
    mod.release_all_keys = lambda: None
    cur_pos = [2900, 1200]
    mod.get_cursor_pos_windows_api = lambda: tuple(cur_pos)
    mod.move_mouse = lambda x, y, force_hover=False: (cur_pos.__setitem__(0, int(x)), cur_pos.__setitem__(1, int(y)), True)[2]

    placed_back = [False]
    recovery_clicks = []
    op_events = []
    mod.emit_crafting_operation = lambda phase, action, outcome, code="", summary="": op_events.append((phase, action, outcome))
    mod.clear_stuck_currency_cursor = lambda *_a, **_kw: True
    def fake_detect(*_a, **_kw):
        mod._last_depletion_probe_clipboard_alive = False
        return None
    mod.detect_depleted_currency = fake_detect
    def fake_click(button="left"):
        recovery_clicks.append((button, cur_pos[0], cur_pos[1], mod._recovery_click_min_hold_seconds))
        if button == "left" and (cur_pos[0], cur_pos[1]) == (2900, 1200):
            placed_back[0] = True
        return True
    mod.click_mouse = fake_click
    def fake_capture(_rect):
        if abs(cur_pos[0] - 2900) > 30:
            return (empty_slot, W, H)
        return (picked_hover_slot, W, H)
    mod._capture_slot_bgra = fake_capture
    def fake_read_and_parse(_x, _y, **kw):
        if placed_back[0]:
            return 901
        mod._last_clipboard_failure_info = {"reason": "sequence-unchanged"}
        return False
    mod.read_and_parse = fake_read_and_parse
    mod.wait_for_parse_result = lambda _rid=None: {
        "category": "异界地图", "rarity": "稀有", "name": "自愈恢复图", "explicitMods": []
    }

    anomalies_before = mod._adaptive_hover_controller.anomaly_count
    recovered_map = mod.read_current_rolling_target(2900, 1200, attempts=4, currencies_to_verify=("scouring", "alchemy"))
    anomalies_after = mod._adaptive_hover_controller.anomaly_count

    # 3. 负向安全验证：当目标格并非空槽绿框（如地图仍在格内 / 背包已关 / 画面卡死）时，绝不发送左键并明确提示排查地图是否粘滞
    placed_back[0] = False
    neg_clicks = []
    mod.click_mouse = lambda button="left": (neg_clicks.append((button, cur_pos[0], cur_pos[1])), True)[1]
    mod._capture_slot_bgra = lambda _rect: (normal_map_slot, W, H)
    failed_res = mod.read_current_rolling_target(2900, 1200, attempts=4, currencies_to_verify=("scouring", "alchemy"))
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "aPicked": a_picked,
    "aNormal": a_normal,
    "aStaticGreen": a_static_green,
    "aEmptyNoItem": a_empty_no_item,
    "aGreenWithoutIcon": a_green_without_icon,
    "recoveredMap": recovered_map,
    "recoveryClicks": recovery_clicks,
    "anomaliesBefore": anomalies_before,
    "anomaliesAfter": anomalies_after,
    "opEvents": op_events,
    "negClicks": neg_clicks,
    "failedRes": failed_res,
}, ensure_ascii=False))
`)

  assert.equal(result.aPicked.confirmed, true, `空槽->绿框+图标应确认拾起：${JSON.stringify(result.aPicked)}`)
  assert.equal(result.aNormal.confirmed, false, '正常静止地图绝不得误判为已拾起')
  assert.equal(result.aStaticGreen.confirmed, false, '静态绿色物品绝不得误判为已拾起')
  assert.equal(result.aEmptyNoItem.confirmed, false, '无物品空槽绝不得误判为已拾起')
  assert.equal(result.aGreenWithoutIcon.confirmed, false, '仅绿框无中心图标跳变不得误判为已拾起')

  assert.equal(result.recoveredMap.name, '自愈恢复图')
  assert.equal(result.recoveryClicks.length, 1, '确认地图被拾起后应仅在原位发送 1 次跨帧左键放回')
  assert.deepEqual(result.recoveryClicks[0], ['left', 2900, 1200, 0.045])
  assert.ok(result.anomaliesAfter > result.anomaliesBefore, '触发误拾自愈后应通知自适应控制器记录异常以自动放慢')
  assert.ok(
    result.opEvents.some((e) => e[0] === 'recovery' && e[1] === 'place-back-target' && e[2] === 'recovered'),
    `应发出 place-back-target 恢复日志，实际 ${JSON.stringify(result.opEvents)}`
  )

  assert.deepEqual(result.negClicks, [], '非空槽绿框场景绝不得盲目左键')
  assert.match(result.failedRes.error, /通货\/地图是否粘在鼠标上/)
})

test('洗图读取不放行非地图类别的未腐化传奇物品避免触发 MAP_TARGET_MISMATCH，同时保留传奇地图与腐化传奇跳过语义', () => {
  const result = runPython(`
import json
import map_rolling_template as mod
import crafting_template as craft_mod

orig_map = {
    "is_running": mod.is_running,
    "fatal_error_reason": mod.fatal_error_reason,
    "map_config": mod.map_config,
    "currency_positions": mod.currency_positions,
    "read_and_parse": mod.read_and_parse,
    "wait_for_parse_result": mod.wait_for_parse_result,
    "move_mouse": mod.move_mouse,
    "release_all_keys": mod.release_all_keys,
    "emit_crafting_operation": mod.emit_crafting_operation,
    "record_stale_copy_recheck_update": mod.record_stale_copy_recheck_update,
}
orig_map_sleep = mod.time.sleep
orig_craft = {
    "is_running": craft_mod.is_running,
    "fatal_error_reason": craft_mod.fatal_error_reason,
    "item_position": craft_mod.item_position,
    "_retry_move_mouse": craft_mod._retry_move_mouse,
    "read_current_item": craft_mod.read_current_item,
    "apply_currency": craft_mod.apply_currency,
    "fail_item_preparation": craft_mod.fail_item_preparation,
}

try:
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.map_config = {"targetKind": "atlas", "method": "alchemy"}
    mod.currency_positions = {"alchemy": {"x": 200, "y": 300}, "scouring": {"x": 240, "y": 300}}
    mod.time.sleep = lambda _s: None
    mod.release_all_keys = lambda: None
    mod.emit_crafting_operation = lambda *_a, **_kw: None
    mod.record_stale_copy_recheck_update = lambda **_kw: None

    # 1. 初始扫描遇到未腐化非地图传奇物品（如传奇戒指）：不得直接放行给 process_single_map 触发 MAP_TARGET_MISMATCH
    mod.read_and_parse = lambda *_a, **_kw: 101
    mod.wait_for_parse_result = lambda _rid=None: {"category": "戒指", "rarity": "传奇", "isLegendary": True, "name": "猎首"}
    initial_unique_non_map = mod.read_current_rolling_target(1000, 800, attempts=2, allow_unchanged_text=True, empty_on_copy_failure=True)

    # 2. 通货后重读遇到未腐化非地图传奇物品：触发 last_target_mismatch 跨格离入刷新并恢复读回真实地图
    excursion_moves = []
    mod.move_mouse = lambda x, y, **_kw: (excursion_moves.append((int(x), int(y))), True)[1]
    reread_calls = {"n": 0}
    def fake_reread_parse(*_a, **_kw):
        reread_calls["n"] += 1
        return 200 + reread_calls["n"]
    def fake_reread_wait(rid=None):
        if rid in (201, 202):
            return {"category": "戒指", "rarity": "传奇", "isLegendary": True, "name": "误悬停传奇"}
        return {"category": "异界地图", "rarity": "稀有", "isLegendary": False, "name": "恢复的地图", "itemTier": 16}
    mod.read_and_parse = fake_reread_parse
    mod.wait_for_parse_result = fake_reread_wait
    reread_recovered = mod.read_current_rolling_target(1000, 800, attempts=4, currencies_to_verify=("alchemy",))

    # 3. 初始扫描遇到未腐化传奇地图与腐化传奇（带 error 且缺 category）：均保留跳过能力
    mod.read_and_parse = lambda *_a, **_kw: 301
    mod.wait_for_parse_result = lambda _rid=None: {"category": "异界地图", "rarity": "传奇", "isLegendary": True, "name": "传奇地图"}
    initial_unique_map = mod.read_current_rolling_target(1000, 800, attempts=2, allow_unchanged_text=True, empty_on_copy_failure=True)

    mod.wait_for_parse_result = lambda _rid=None: {"rarity": "传奇", "isLegendary": True, "isCorrupted": True, "error": "腐化的传奇物品无法制作"}
    initial_corrupted_unique = mod.read_current_rolling_target(1000, 800, attempts=2, allow_unchanged_text=True, empty_on_copy_failure=True)

    # 4. crafting_template.prepare_item_for_crafting 鉴定后重读失败但已手动停止（is_running=False）时不得补发 fail_item_preparation
    craft_fail_calls = []
    craft_mod.is_running = True
    craft_mod.fatal_error_reason = None
    craft_mod.item_position = {"x": 500, "y": 500}
    craft_mod._retry_move_mouse = lambda *_a, **_kw: True
    craft_mod.apply_currency = lambda _cur: True
    craft_mod.fail_item_preparation = lambda reason, code="ITEM_PREPARATION_FAILED": (craft_fail_calls.append((code, reason)), None)[1]
    read_seq = {"n": 0}
    def fake_craft_read(*_a, **_kw):
        read_seq["n"] += 1
        if read_seq["n"] == 1:
            return {"isUnidentified": True, "category": "戒指"}
        craft_mod.is_running = False
        return {"error": "读取物品信息失败"}
    craft_mod.read_current_item = fake_craft_read
    prep_stopped_res = craft_mod.prepare_item_for_crafting(identify_unidentified=True)
finally:
    for k, v in orig_map.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_map_sleep
    for k, v in orig_craft.items():
        setattr(craft_mod, k, v)

print(json.dumps({
    "initialUniqueNonMap": initial_unique_non_map,
    "rereadRecovered": reread_recovered,
    "excursionMoves": excursion_moves,
    "initialUniqueMap": initial_unique_map,
    "initialCorruptedUnique": initial_corrupted_unique,
    "prepStoppedRes": prep_stopped_res,
    "craftFailCalls": craft_fail_calls,
}, ensure_ascii=False))
`)

  assert.equal(result.initialUniqueNonMap.error, '解析类别不是当前目标 地图')
  assert.equal(result.rereadRecovered.name, '恢复的地图')
  assert.ok(result.excursionMoves.length >= 1, '重读命中非地图传奇应触发跨格悬停离入刷新')
  assert.equal(result.initialUniqueMap.isLegendary, true)
  assert.equal(result.initialUniqueMap.category, '异界地图')
  assert.equal(result.initialCorruptedUnique.isLegendary, true)
  assert.equal(result.initialCorruptedUnique.error, '腐化的传奇物品无法制作')
  assert.equal(result.prepStoppedRes, null)
  assert.deepEqual(result.craftFailCalls, [], '鉴定后重读期间用户已停止不得补发 fail_item_preparation')
})

test('装备制作防误拾与防重复停机：右键拾取通货执行 24ms/22ms 跨帧保底，左键保持快路径；增幅/富豪/崇高重读期间已停机时不重复 fail_item_runtime', () => {
  const result = runPython(`
import json
import types
import crafting_template as mod
import poe_runtime_common as common

orig = {k: getattr(mod, k, None) for k in (
    "require_game_foreground", "mouse_controller", "Button", "_adaptive_hover_controller",
    "_recovery_click_min_hold_seconds", "apply_currency", "read_current_item",
    "fail_item_runtime", "crafting_options", "is_running", "fatal_error_reason",
    "_smart_exalted_enabled", "_check_smart_exalted_stock_before_apply",
)}
orig_sleep = mod.time.sleep

try:
    # 1. 自动模式下右键拾取通货保底 24ms/22ms，左键保持 18ms/18ms
    sleeps = []
    class DummyMouse:
        def press(self, _btn): pass
        def release(self, _btn): pass

    mod.require_game_foreground = lambda: True
    mod.mouse_controller = DummyMouse()
    mod.Button = types.SimpleNamespace(left="left", right="right")
    mod._recovery_click_min_hold_seconds = None
    mod._adaptive_hover_controller = common.AdaptiveHoverController(
        operation_delay_ms=40.0,
        min_move_delay_ms=22.0,
        default_start_move_delay_ms=28.0,
    )
    mod.time.sleep = lambda s: sleeps.append(round(float(s), 4))

    sleeps.clear()
    mod.click_mouse("right")
    right_sleeps = list(sleeps)

    sleeps.clear()
    mod.click_mouse("left")
    left_sleeps = list(sleeps)

    # 2. 增幅/富豪/崇高在 read_current_item 返回错误但 is_running 已为 False 时不重复 fail_item_runtime
    fail_calls = []
    mod.fail_item_runtime = lambda reason, code="ITEM_READ_FAILED": (fail_calls.append((code, reason)), False)[1]
    mod.apply_currency = lambda _cur: True

    def stop_during_read(*_a, **_kw):
        mod.is_running = False
        return {"error": "循环已停止"}

    mod.read_current_item = stop_during_read
    mod.crafting_options = {"affix": {"mode": "alteration", "enableAugmentation": True, "enableRegal": True, "enableAlterationExalted": False}}

    mod.is_running = True
    mod.fatal_error_reason = None
    aug_ok, _ = mod.augment_single_affix_if_needed({
        "rarity": "魔法", "affixMatch": False, "alterationPlan": {"shouldAugment": True},
        "explicitMods": ["+50 最大生命"],
    })

    mod.is_running = True
    mod.fatal_error_reason = None
    regal_ok, _ = mod.regal_magic_item_if_needed({
        "rarity": "魔法", "affixMatch": False, "alterationPlan": {"shouldRegal": True},
    })

    mod.is_running = True
    mod.fatal_error_reason = None
    mod._smart_exalted_enabled = lambda: True
    mod._check_smart_exalted_stock_before_apply = lambda: True
    ex_ok, _ = mod.exalted_rare_item_if_needed({
        "rarity": "稀有", "affixMatch": False, "exaltedPlan": {"shouldExalted": True},
    })
finally:
    for k, v in orig.items():
        setattr(mod, k, v)
    mod.time.sleep = orig_sleep

print(json.dumps({
    "rightSleeps": right_sleeps,
    "leftSleeps": left_sleeps,
    "augOk": aug_ok,
    "regalOk": regal_ok,
    "exOk": ex_ok,
    "failCalls": fail_calls,
}, ensure_ascii=False))
`)

  assert.ok(result.rightSleeps[0] >= 0.024, `右键按住时长应 >= 24ms，实际 ${result.rightSleeps[0]}`)
  assert.ok(result.rightSleeps[1] >= 0.022, `右键释放结算应 >= 22ms，实际 ${result.rightSleeps[1]}`)
  assert.equal(result.leftSleeps[0], 0.018, '左键按住应保持 18ms 快路径')
  assert.equal(result.leftSleeps[1], 0.018, '左键释放结算应保持 18ms 快路径')
  assert.equal(result.augOk, false)
  assert.equal(result.regalOk, false)
  assert.equal(result.exOk, false)
  assert.deepEqual(result.failCalls, [], '重读期间已停机或已有 fatal_error_reason 时绝不得重复调用 fail_item_runtime')
})
