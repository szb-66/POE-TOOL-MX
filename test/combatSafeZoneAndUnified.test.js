import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  createDefaultCombatAssist,
  createDefaultCombatAreaGate,
  evaluateCombatAreaGate,
  formatCombatAreaGateStatus,
  hasEnabledAutoFlaskSlot,
  hasEnabledLoopItem,
  hasEnabledPotionEngineTask,
  hasEnabledPotionResource,
  isCombatSafeZoneArea,
  migrateLegacyCombatAssist,
  normalizeCombatAssist,
  validateAutoFlaskAssist,
  validateCombatAssist,
  validateLoopAssist,
  validatePortalAssist,
  validatePotionAssist,
  validatePotionEngineConfig
} from '../shared/combatAssist.js'
import { normalizeAutomationTiming, pythonAutomationTiming } from '../shared/operationDelay.js'
import { createEventLineParser, createTailBuffer } from '../electron/modules/python/pythonEventProcess.js'
import { writeJsonFileSyncSafe } from '../electron/modules/watcher/tempJsonFile.js'
import {
  collectCombatConfigurationIssues,
  CONFIGURATION_ACTIONS
} from '../src/domains/configurationGuide/configurationIssues.js'
import { evaluateCombatStatus } from '../src/domains/dashboard/dashboardStatus.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PYTHON_EXE = process.env.POE_TEST_PYTHON || 'python'
const readSource = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8')

test('默认配置启用安全区自动暂停且默认关闭生命/魔力，旧配置平滑迁移', () => {
  const defaults = createDefaultCombatAssist()
  assert.equal(defaults.autoPauseInSafeZone, true)
  assert.equal(defaults.potion.health.enabled, false)
  assert.equal(defaults.potion.mana.enabled, false)

  // 旧配置（无 autoPauseInSafeZone）：未配置坐标和按键的默认 true 药剂迁移为 false，已配置的保持 true
  const migrated = migrateLegacyCombatAssist({
    potion: {
      health: { enabled: true, point: { x: 0, y: 0 }, keys: [] },
      mana: { enabled: true, point: { x: 1800, y: 900 }, keys: ['2'] }
    },
    loop: { tickMs: 50, items: [{ id: 'a', key: '3', intervalMs: 3000, enabled: true }] }
  })
  assert.equal(migrated.autoPauseInSafeZone, true)
  assert.equal(migrated.potion.health.enabled, false)
  assert.equal(migrated.potion.mana.enabled, true)

  // 新配置（已包含 autoPauseInSafeZone）：保留用户显式开启的未配置药剂以便触发校验提示
  const explicitNew = migrateLegacyCombatAssist({
    autoPauseInSafeZone: false,
    potion: {
      health: { enabled: true, point: { x: 0, y: 0 }, keys: [] },
      mana: { enabled: false, point: { x: 0, y: 0 }, keys: [] }
    }
  })
  assert.equal(explicitNew.autoPauseInSafeZone, false)
  assert.equal(explicitNew.potion.health.enabled, true)
})

test('统一校验仅校验已开启子项且至少需开启一项', () => {
  const empty = createDefaultCombatAssist()
  assert.equal(validateCombatAssist(empty).isValid, false)
  assert.deepEqual(
    collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: empty }).issues.map(item => item.id),
    ['combat.items']
  )

  // 仅开启主动循环，血蓝未配置也能通过统一校验
  const loopOnly = normalizeCombatAssist({
    loop: { items: [{ id: '1', key: '2', intervalMs: 3000, enabled: true }] }
  })
  assert.equal(validateCombatAssist(loopOnly).isValid, true)
  assert.equal(collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: loopOnly }).ok, true)

  // 同时开启未配置的生命药剂与有效循环按键 -> 仅报生命药剂问题
  const mixedInvalid = normalizeCombatAssist({
    potion: { health: { enabled: true, point: { x: 0, y: 0 }, keys: [] } },
    loop: { items: [{ id: '1', key: '2', intervalMs: 3000, enabled: true }] }
  })
  assert.equal(validateCombatAssist(mixedInvalid).isValid, false)
  assert.deepEqual(
    collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: mixedInvalid }).issues.map(item => item.id),
    ['combat.potion.health.position', 'combat.potion.health.keys']
  )

  // 启用但未设按键的循环项被拦截
  const rawBlankLoop = {
    ...createDefaultCombatAssist(),
    loop: { tickMs: 50, items: [{ id: 'blank', key: '', intervalMs: 1000, enabled: true }] }
  }
  assert.equal(validateCombatAssist(rawBlankLoop).isValid, false)
  assert.deepEqual(
    collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: rawBlankLoop }).issues.map(item => item.id),
    ['combat.loop.items']
  )
})

test('安全区判定采用黑名单制：城镇/藏身处/圣域大厅/加载/断线暂停，兽园与所有战斗区恢复，未知状态兜底放行', () => {
  // 安全区列表
  for (const areaId of [
    '1_1_town', '2_10_town', '2_11_endgame_town',
    'HideoutForest', 'HideoutLush', 'GuildHideout',
    'KalguuranSettlersLeague', 'HeistHub', 'HeistHubSolo',
    'DelveHub', 'HallsOfTheDead', 'LabyrinthAirlock', 'SanctumFoyer'
  ]) {
    assert.equal(isCombatSafeZoneArea(areaId), true, `应判定为安全区: ${areaId}`)
    const gate = evaluateCombatAreaGate({ enabled: true, clientState: 'started', gameState: 'in-game', areaId })
    assert.equal(gate.paused, true, areaId)
    assert.equal(gate.reason, 'safe-zone', areaId)
  }

  // 兽园与各类战斗区域均不暂停（黑名单制覆盖新赛季地图）
  for (const areaId of [
    'Menagerie', 'MapWorldsBeach', 'MapWorldsCrimsonTemple',
    'MavenHub', 'AbyssLeague', 'VaalSideArea', 'LabyrinthTrial',
    '1_1_2', '2_6_2', 'NewLeagueArena_01'
  ]) {
    assert.equal(isCombatSafeZoneArea(areaId), false, `应判定为战斗区: ${areaId}`)
    const gate = evaluateCombatAreaGate({ enabled: true, clientState: 'started', gameState: 'in-game', areaId })
    assert.equal(gate.paused, false, areaId)
    assert.equal(gate.reason, 'combat-area', areaId)
  }

  // 过图加载与断线暂停
  const loadingGate = evaluateCombatAreaGate({ enabled: true, clientState: 'started', gameState: 'loading', areaId: 'MapWorldsBeach' })
  assert.equal(loadingGate.paused, true)
  assert.equal(loadingGate.reason, 'loading')
  assert.equal(formatCombatAreaGateStatus(loadingGate), '过图加载中')

  const disconnectedGate = evaluateCombatAreaGate({ enabled: true, clientState: 'started', gameState: 'disconnected' })
  assert.equal(disconnectedGate.paused, true)
  assert.equal(disconnectedGate.reason, 'disconnected')
  assert.equal(formatCombatAreaGateStatus(disconnectedGate), '游戏已断开')

  // 日志未就绪或区域未知 -> 战斗优先兜底继续运行并提示
  const logUnavailable = evaluateCombatAreaGate({ enabled: true, clientState: 'waiting', gameState: 'unknown' })
  assert.equal(logUnavailable.paused, false)
  assert.equal(logUnavailable.reason, 'log-unavailable')
  assert.ok(logUnavailable.warning.includes('Client.txt'))

  const unknownArea = evaluateCombatAreaGate({ enabled: true, clientState: 'started', gameState: 'unknown', areaId: '' })
  assert.equal(unknownArea.paused, false)
  assert.equal(unknownArea.reason, 'area-unknown')
  assert.ok(unknownArea.warning.length > 0)

  // 关闭开关后一律不暂停
  const disabledGate = evaluateCombatAreaGate({ enabled: false, clientState: 'started', gameState: 'in-game', areaId: 'HideoutForest' })
  assert.equal(disabledGate.paused, false)
  assert.equal(disabledGate.reason, 'disabled')
})

test('仪表盘战斗辅助状态正确展示安全区暂停、过图加载与断线状态', () => {
  assert.equal(evaluateCombatStatus({
    validation: { errors: [] },
    running: true,
    focused: true,
    loopRunning: true,
    loopFocused: true,
    areaGate: { paused: true, reason: 'safe-zone', areaName: '苍翠藏身处' }
  }).statusText, '被动喝药 + 主动触发 · 安全区暂停（苍翠藏身处）')

  assert.equal(evaluateCombatStatus({
    validation: { errors: [] },
    loopRunning: true,
    loopFocused: true,
    areaGate: { paused: true, reason: 'loading', areaName: '' }
  }).statusText, '主动触发 · 过图加载中')

  assert.equal(evaluateCombatStatus({
    validation: { errors: [] },
    running: true,
    focused: false,
    areaGate: { paused: true, reason: 'disconnected', areaName: '' }
  }).statusText, '被动喝药 · 游戏已断开')
})

test('combatService 统一启停按子项开关启停并支持运行中热切换与全部关闭自动停止', async () => {
  const storageMap = new Map()
  const serverStorage = {
    getItem: key => storageMap.has(key) ? storageMap.get(key) : null,
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  const calls = { startPotion: 0, stopPotion: 0, startLoop: 0, stopLoop: 0 }
  const messages = []
  let potionRunning = false
  let loopRunning = false
  const combatStore = {
    running: false,
    loopRunning: false,
    lastError: '',
    loopLastError: '',
    areaGate: { paused: false, reason: 'disabled', areaName: '', areaId: '', warning: '' },
    applyStatus(status = {}) {
      if (status.areaGate) this.areaGate = status.areaGate
      if (status.event === 'area-gate') return
      if (status.origin === 'loop') {
        if (typeof status.running === 'boolean') this.loopRunning = status.running
        if (status.event === 'error') this.loopLastError = status.error || ''
      } else {
        if (typeof status.running === 'boolean') this.running = status.running
        if (status.event === 'error') this.lastError = status.error || ''
      }
    }
  }
  const settingsStore = {
    operationDelayMs: 40,
    fixedTiming: {},
    combatAssist: normalizeCombatAssist({
      autoPauseInSafeZone: true,
      potion: {
        health: { enabled: false, point: { x: 120, y: 900 }, keys: ['1'] },
        mana: { enabled: false, point: { x: 0, y: 0 }, keys: [] }
      },
      loop: { tickMs: 50, items: [{ id: 'a', key: '2', intervalMs: 3000, enabled: true }] }
    })
  }
  const electronApi = {
    combat: {
      onStatus: () => () => {},
      getPotionStatus: async () => ({ running: potionRunning }),
      getLoopStatus: async () => ({ running: loopRunning }),
      updatePotionConfig: async () => ({ success: true }),
      startPotion: async () => { calls.startPotion++; potionRunning = true; return { success: true, processId: 201 } },
      stopPotion: async () => { calls.stopPotion++; potionRunning = false; return { success: true } },
      startLoop: async () => { calls.startLoop++; loopRunning = true; return { success: true, processId: 202 } },
      stopLoop: async () => { calls.stopLoop++; loopRunning = false; return { success: true } }
    }
  }
  const combatText = readSource('src/utils/combatService.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/export\s+async\s+function\s+/g, 'async function ')
    .replace(/export\s+function\s+/g, 'function ')
  const scope = {
    ElMessage: {
      success: text => messages.push(['success', text]),
      warning: text => messages.push(['warning', text]),
      error: text => messages.push(['error', text]),
      info: text => messages.push(['info', text])
    },
    electronApi,
    useSettingsStore: () => settingsStore,
    useCombatStore: () => combatStore,
    hasEnabledLoopItem,
    hasEnabledPotionEngineTask,
    hasEnabledPotionResource,
    validateCombatAssist,
    validatePotionAssist,
    validatePotionEngineConfig,
    validateLoopAssist,
    reportDiagnosticFailure() {},
    reportDiagnosticRecovery() {},
    runWithConfigurationGuide: async () => false,
    canUseGameInput: () => true,
    serverStorage,
    collectCombatConfigurationIssues: ({ actionId, config }) => collectCombatConfigurationIssues({ actionId, config }),
    CONFIGURATION_ACTIONS,
    CONFIGURATION_MODULES: { combat: 'combat' },
    console
  }
  vm.runInNewContext(`${combatText}\nglobalThis.exports = { initCombatAssist, startCombatAssist, stopCombatAssist, syncRunningCombatAssist }`, scope)
  const svc = scope.exports

  // 1. 仅开启循环时统一启动 -> 只拉起 loop，不拉起 potion
  assert.equal(await svc.startCombatAssist(), true)
  assert.equal(calls.startPotion, 0)
  assert.equal(calls.startLoop, 1)
  assert.equal(combatStore.running, false)
  assert.equal(combatStore.loopRunning, true)
  assert.deepEqual(JSON.parse(storageMap.get('combatAssistRuntime')), { potionRunning: false, loopRunning: true })

  // 2. 运行中热打开已配置的生命药剂 -> 自动拉起 potion
  settingsStore.combatAssist.potion.health.enabled = true
  const hotStart = await svc.syncRunningCombatAssist()
  assert.deepEqual({ ...hotStart }, { ok: true, stopped: false })
  assert.equal(calls.startPotion, 1)
  assert.equal(combatStore.running, true)
  assert.equal(combatStore.loopRunning, true)

  // 3. 运行中热关闭循环项 -> 自动停止 loop，保留 potion
  settingsStore.combatAssist.loop.items[0].enabled = false
  const hotStopLoop = await svc.syncRunningCombatAssist()
  assert.deepEqual({ ...hotStopLoop }, { ok: true, stopped: false })
  assert.equal(combatStore.running, true)
  assert.equal(combatStore.loopRunning, false)

  // 4. 运行中关闭最后一项（生命药剂） -> 自动停止整个战斗辅助
  settingsStore.combatAssist.potion.health.enabled = false
  const autoStop = await svc.syncRunningCombatAssist()
  assert.deepEqual({ ...autoStop }, { ok: true, stopped: true })
  assert.equal(combatStore.running, false)
  assert.equal(combatStore.loopRunning, false)
  assert.deepEqual(JSON.parse(storageMap.get('combatAssistRuntime')), { potionRunning: false, loopRunning: false })
  assert.ok(messages.some(([level, text]) => level === 'info' && text.includes('自动停止')))
})

test('Python 战斗脚本在 paused_by_area=True 时完全暂停触发，切回 False 后立即恢复', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-area-pause-'))
  const configPath = path.join(tempDir, 'loop_config.json')
  try {
    const pythonCheck = `
import copy, importlib.util, json, os, threading, time
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def wait_until(predicate, timeout=3.0, step=0.01, desc="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(step)
    assert predicate(), f"等待超时 ({timeout}s): {desc}"

def write_config(path, data):
    prev_mtime_ns = os.stat(path).st_mtime_ns if os.path.exists(path) else 0
    tmp_path = path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp_path, path)
    cur_mtime_ns = os.stat(path).st_mtime_ns
    if cur_mtime_ns <= prev_mtime_ns:
        bumped = prev_mtime_ns + 10_000_000
        os.utime(path, ns=(bumped, bumped))

sent = []
events = []
mod.signal.signal = lambda *a, **k: None
mod.is_game_foreground = lambda: True
mod.send_sequence = lambda keys, **kwargs: (sent.extend(keys), len(keys))[1]
mod.emit = lambda event, **payload: events.append((event, payload))

cfg_path = r"${configPath}"
cfg = {
    "paused_by_area": True,
    "loop": {"tickMs": 15, "items": [{"id": "flask1", "key": "2", "intervalMs": 200, "enabled": True}]}
}
write_config(cfg_path, cfg)

t = threading.Thread(target=mod.run_loop, args=(copy.deepcopy(cfg), cfg_path), daemon=True)
t.start()
wait_until(lambda: any(e == "area_pause" and p.get("paused") is True for e, p in events), desc="run_loop 进入安全区暂停")
time.sleep(0.05)
assert sent == [], f"安全区暂停期间不应发键: {sent}"

resumed_cfg = copy.deepcopy(cfg)
resumed_cfg["paused_by_area"] = False
write_config(cfg_path, resumed_cfg)
wait_until(
    lambda: any(e == "area_pause" and p.get("paused") is False for e, p in events) and len(sent) >= 1,
    desc="run_loop 切回战斗区并恢复发键"
)
mod.stop_running()
t.join(timeout=3)

assert len(sent) >= 1 and sent[0] == "2", f"切回战斗区后应立即恢复发键: {sent}"
pause_events = [p["paused"] for e, p in events if e == "area_pause"]
assert pause_events[:2] == [True, False], f"应按顺序上报暂停与恢复事件: {pause_events}"

# 同时验证 run_potion 在 paused_by_area=True 时不读像素也不发键，False 后立即触发
potion_sent = []
pixel_reads = []
potion_events = []
mod.emit = lambda event, **payload: potion_events.append((event, payload))
mod.read_pixel = lambda pt: (pixel_reads.append(pt), {"r": 10, "g": 10, "b": 10})[1]
mod.send_sequence = lambda keys, **kwargs: (potion_sent.extend(keys), len(keys))[1]
potion_cfg_path = cfg_path + ".potion.json"
potion_cfg = {
    "paused_by_area": True,
    "potion": {
        "scanIntervalMs": 15,
        "maxTriggersPerSecond": 5,
        "protectionCooldownMs": 1000,
        "health": {"enabled": True, "point": {"x": 100, "y": 200}, "threshold": 60, "keys": ["1"], "recoveryMode": "duration", "recoveryCooldownMs": 200, "instantIntervalMs": 100},
        "mana": {"enabled": False}
    }
}
write_config(potion_cfg_path, potion_cfg)

t2 = threading.Thread(target=mod.run_potion, args=(copy.deepcopy(potion_cfg), potion_cfg_path), daemon=True)
t2.start()
wait_until(lambda: any(e == "area_pause" and p.get("paused") is True for e, p in potion_events), desc="run_potion 进入安全区暂停")
time.sleep(0.05)
assert pixel_reads == [] and potion_sent == [], f"安全区暂停期间不应采样或喝药: {pixel_reads}, {potion_sent}"

resumed_potion_cfg = copy.deepcopy(potion_cfg)
resumed_potion_cfg["paused_by_area"] = False
write_config(potion_cfg_path, resumed_potion_cfg)
wait_until(
    lambda: any(e == "area_pause" and p.get("paused") is False for e, p in potion_events) and len(pixel_reads) >= 1 and len(potion_sent) >= 1,
    desc="run_potion 切回战斗区并恢复采样喝药"
)
mod.stop_running()
t2.join(timeout=3)
assert len(pixel_reads) >= 1 and potion_sent[:1] == ["1"], f"切回战斗区后应立即采样并喝药: {pixel_reads}, {potion_sent}"
potion_pause_events = [p["paused"] for e, p in potion_events if e == "area_pause"]
assert potion_pause_events[:2] == [True, False], f"run_potion 应按顺序上报暂停与恢复事件: {potion_pause_events}"
print("OK")
`
    const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
    assert.equal(output.trim(), 'OK')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('Python 战斗脚本在按住 Alt/Ctrl/Win 时暂缓被动喝药与主动循环且不报错，按住 Shift 不受拦截', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-modifier-guard-'))
  const loopPath = path.join(tempDir, 'loop.json')
  const potionPath = path.join(tempDir, 'potion.json')
  try {
    const pythonCheck = `
import copy, importlib.util, json, threading, time
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def wait_until(predicate, timeout=3.0, step=0.01, desc="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(step)
    assert predicate(), f"等待超时 ({timeout}s): {desc}"

# 1. is_blocking_modifier_pressed 精确拦截 Alt/Ctrl/Win，放行 Shift
assert mod.is_blocking_modifier_pressed(lambda vk: 0x8000 if vk == 0x12 else 0) is True   # Alt
assert mod.is_blocking_modifier_pressed(lambda vk: 0x8000 if vk == 0xA4 else 0) is True   # Left Alt
assert mod.is_blocking_modifier_pressed(lambda vk: 0x8000 if vk == 0x11 else 0) is True   # Ctrl
assert mod.is_blocking_modifier_pressed(lambda vk: 0x8000 if vk == 0x5B else 0) is True   # Left Win
assert mod.is_blocking_modifier_pressed(lambda vk: 0x8000 if vk == 0x10 else 0) is False  # Shift 不拦截

# 2. send_sequence 发送中途按下 Alt 时立即中止且标记 abort_state['reason'] == 'modifier'
pressed = []
state = {"alt": False}
def fake_keybd(vk, scan, flags, extra):
    if flags == 0:
        pressed.append(vk)
        state["alt"] = True  # 发送第 1 个键后模拟按下 Alt
abort_state = {}
count = mod.send_sequence(["1", "2", "3"], foreground_check=lambda: True, key_event_sender=fake_keybd, modifier_check=lambda: state["alt"], abort_state=abort_state)
assert count == 1 and len(pressed) == 1, f"中途按 Alt 应停止后续按键: count={count}, pressed={pressed}"
assert abort_state.get("reason") == "modifier", f"应标记 modifier 中止: {abort_state}"

# 3. run_loop 按住 Alt 期间完全暂停且不报错误退出，松开 Alt 后立即恢复
mod.signal.signal = lambda *a, **k: None
mod.is_game_foreground = lambda: True
alt_held = {"value": True}
mod.is_blocking_modifier_pressed = lambda reader=None: alt_held["value"]
loop_sent = []
loop_events = []
loop_errors = []
def _loop_emit(event, **payload):
    loop_events.append((event, payload))
    if event == "error":
        loop_errors.append(payload)
mod.emit = _loop_emit
orig_send = mod.send_sequence
mod.send_sequence = lambda keys, **kwargs: (loop_sent.extend(keys), len(keys))[1]

loop_cfg = {"paused_by_area": False, "loop": {"tickMs": 15, "items": [{"id": "a", "key": "d", "intervalMs": 100, "enabled": True}]}}
with open(r"${loopPath}", "w", encoding="utf-8") as f:
    json.dump(loop_cfg, f)

t = threading.Thread(target=mod.run_loop, args=(copy.deepcopy(loop_cfg), r"${loopPath}"), daemon=True)
t.start()
wait_until(lambda: any(e == "focus" and p.get("active") is True for e, p in loop_events), desc="run_loop 进入主循环")
time.sleep(0.05)
assert loop_sent == [] and loop_errors == [], f"按住 Alt 期间循环不应发键或报错: {loop_sent}, {loop_errors}"

alt_held["value"] = False
wait_until(lambda: len(loop_sent) >= 1, desc="松开 Alt 后 run_loop 恢复发键")
mod.stop_running()
t.join(timeout=3)
assert len(loop_sent) >= 1 and loop_sent[0] == "d", f"松开 Alt 后循环应恢复发键: {loop_sent}"
assert loop_errors == [], f"不应触发任何错误: {loop_errors}"

# 4. run_potion 按住 Alt 期间不触发喝药也不报错，松开 Alt 后立即恢复喝药
alt_held["value"] = True
potion_sent = []
potion_events = []
potion_errors = []
def _potion_emit(event, **payload):
    potion_events.append((event, payload))
    if event == "error":
        potion_errors.append(payload)
mod.emit = _potion_emit
mod.read_pixel = lambda pt: {"r": 10, "g": 10, "b": 10}
mod.send_sequence = lambda keys, **kwargs: (potion_sent.extend(keys), len(keys))[1]

potion_cfg = {
    "paused_by_area": False,
    "potion": {
        "scanIntervalMs": 15,
        "maxTriggersPerSecond": 5,
        "protectionCooldownMs": 1000,
        "health": {"enabled": True, "point": {"x": 100, "y": 200}, "threshold": 60, "keys": ["1"], "recoveryMode": "duration", "recoveryCooldownMs": 200, "instantIntervalMs": 100},
        "mana": {"enabled": False}
    }
}
with open(r"${potionPath}", "w", encoding="utf-8") as f:
    json.dump(potion_cfg, f)

t2 = threading.Thread(target=mod.run_potion, args=(copy.deepcopy(potion_cfg), r"${potionPath}"), daemon=True)
t2.start()
wait_until(lambda: any(e == "focus" and p.get("active") is True for e, p in potion_events), desc="run_potion 进入主循环")
time.sleep(0.05)
assert potion_sent == [] and potion_errors == [], f"按住 Alt 期间被动喝药不应发键或报错: {potion_sent}, {potion_errors}"

alt_held["value"] = False
wait_until(lambda: len(potion_sent) >= 1, desc="松开 Alt 后 run_potion 恢复喝药")
mod.stop_running()
t2.join(timeout=3)
assert len(potion_sent) >= 1 and potion_sent[0] == "1", f"松开 Alt 后被动喝药应立即触发: {potion_sent}"
assert potion_errors == [], f"不应触发任何错误: {potion_errors}"
print("OK")
`
    const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
    assert.equal(output.trim(), 'OK')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('CombatView 与 useDashboard 已整合为单一启停按钮并包含安全区保护开关', () => {
  const combatView = readSource('src/domains/combat/CombatView.vue')
  assert.match(combatView, /v-model="config\.autoPauseInSafeZone"/)
  assert.match(combatView, /进入安全区自动暂停/)
  assert.match(combatView, /@click="startCombatAssist"/)
  assert.match(combatView, /@click="stopCombatAssist"/)
  assert.doesNotMatch(combatView, /startPotionAssist|startLoopAssist/)
  assert.doesNotMatch(combatView, /scrollIntoView/)
  assert.doesNotMatch(combatView, /\bref="(?:passive|loop)"/)
  assert.doesNotMatch(combatView, /executePortalAssist|执行回城/)

  // 喝药运行状态标签与启停按钮归位于「喝药配置」卡片头部，不放在 PrimaryPageShell 顶栏 #tabs-extra
  const tabsExtraMatch = combatView.match(/<template[^>]*#tabs-extra>[\s\S]*?<\/template>/)
  assert.ok(tabsExtraMatch, 'CombatView 应保留玩法洗词运行态急停的 #tabs-extra 条件插槽')
  assert.doesNotMatch(tabsExtraMatch[0], /combatStatusLabel|startCombatAssist|stopCombatAssist|开始喝药|停止喝药/)

  const combatSettingsHeaderMatch = combatView.match(/data-module="combat-settings"[\s\S]*?<template #header>([\s\S]*?)<\/template>/)
  assert.ok(combatSettingsHeaderMatch, 'CombatView 应包含喝药配置卡片头部')
  assert.match(combatSettingsHeaderMatch[1], /<strong>喝药配置<\/strong>/)
  assert.match(combatSettingsHeaderMatch[1], /combatStatusLabel/)
  assert.match(combatSettingsHeaderMatch[1], /class="module-action"[\s\S]*?@click="stopCombatAssist"[\s\S]*?停止喝药[\s\S]*?@click="startCombatAssist"[\s\S]*?开始喝药/)

  const portalSectionMatch = combatView.match(/data-module="portal"[\s\S]*?<\/el-card>/)
  assert.ok(portalSectionMatch, 'CombatView 应包含一键回城卡片')
  assert.doesNotMatch(portalSectionMatch[0], /module-action/)

  assert.match(combatView, /data-module="passive-potion"[\s\S]*?<strong>被动喝药<\/strong>/)
  assert.match(combatView, /data-module="auto-flask"[\s\S]*?<strong>自动喝药<\/strong>/)
  assert.match(combatView, /data-module="active-potion"[\s\S]*?<strong>主动触发<\/strong>/)
  assert.match(combatView, /data-module="portal"[\s\S]*?<strong>一键回城<\/strong>/)
  assert.match(combatView, /saveShortcut\('portal', \$event\)/)

  const scriptService = readSource('src/utils/scriptService.js')
  assert.match(scriptService, /portal:\s*(?:\(\)\s*=>\s*)?executePortalAssist/)

  const dashboard = readSource('src/domains/dashboard/useDashboard.js')
  assert.match(dashboard, /startCombatAssist/)
  assert.match(dashboard, /stopCombatAssist/)
  assert.doesNotMatch(dashboard, /启动被动|启动循环|停止被动|停止循环/)
})

test('低延迟喝药默认参数与老配置平滑迁移仅升级旧默认值，保留用户自定义值', () => {
  const defaults = createDefaultCombatAssist()
  assert.equal(defaults.potion.scanIntervalMs, 20)
  assert.equal(defaults.potion.maxTriggersPerSecond, 10)
  assert.equal(defaults.potion.protectionCooldownMs, 300)
  assert.equal(defaults.potion.health.recoveryCooldownMs, 300)
  assert.equal(defaults.potion.health.instantIntervalMs, 50)
  assert.equal(defaults.potion.mana.instantIntervalMs, 50)

  // 旧配置（沿用旧默认值）平滑升级到新默认值
  const upgraded = migrateLegacyCombatAssist({
    autoPauseInSafeZone: true,
    potion: {
      scanIntervalMs: 100,
      maxTriggersPerSecond: 5,
      protectionCooldownMs: 1000,
      health: { enabled: true, point: { x: 100, y: 900 }, threshold: 80, keys: ['1'], recoveryMode: 'duration', recoveryCooldownMs: 500, instantIntervalMs: 100 },
      mana: { enabled: true, point: { x: 1800, y: 900 }, threshold: 80, keys: ['2'], recoveryMode: 'instant', recoveryCooldownMs: 2000, instantIntervalMs: 100 }
    }
  })
  assert.equal(upgraded.potion.scanIntervalMs, 20)
  assert.equal(upgraded.potion.maxTriggersPerSecond, 10)
  assert.equal(upgraded.potion.protectionCooldownMs, 300)
  assert.equal(upgraded.potion.health.recoveryCooldownMs, 300)
  assert.equal(upgraded.potion.health.instantIntervalMs, 50)
  assert.equal(upgraded.potion.mana.instantIntervalMs, 50)

  // 用户自定义过的值绝不覆盖
  const customized = migrateLegacyCombatAssist({
    autoPauseInSafeZone: true,
    potion: {
      scanIntervalMs: 80,
      maxTriggersPerSecond: 3,
      protectionCooldownMs: 1500,
      health: { enabled: true, point: { x: 100, y: 900 }, threshold: 90, keys: ['1'], recoveryMode: 'duration', recoveryCooldownMs: 1200, instantIntervalMs: 120 },
      mana: { enabled: false, point: { x: 0, y: 0 }, threshold: 80, keys: [], recoveryMode: 'duration', recoveryCooldownMs: 2000, instantIntervalMs: 90 }
    }
  })
  assert.equal(customized.potion.scanIntervalMs, 80)
  assert.equal(customized.potion.maxTriggersPerSecond, 3)
  assert.equal(customized.potion.protectionCooldownMs, 1500)
  assert.equal(customized.potion.health.recoveryCooldownMs, 1200)
  assert.equal(customized.potion.health.instantIntervalMs, 120)
  assert.equal(customized.potion.mana.instantIntervalMs, 90)

  // 已升级过版本的配置，用户手动改回 100ms 不再被覆写
  const manualRevert = migrateLegacyCombatAssist({
    potionResponseVersion: defaults.potionResponseVersion,
    autoPauseInSafeZone: true,
    potion: {
      scanIntervalMs: 100,
      maxTriggersPerSecond: 5,
      protectionCooldownMs: 1000
    }
  })
  assert.equal(manualRevert.potion.scanIntervalMs, 100)
  assert.equal(manualRevert.potion.maxTriggersPerSecond, 5)
  assert.equal(manualRevert.potion.protectionCooldownMs, 1000)
})

test('Python 自动喝药支持血蓝独立限流、未发键不扣配额、硬件扫描码与 deadline 精准调度', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-potion-fast-'))
  const potionPath = path.join(tempDir, 'potion.json')
  try {
    const pythonCheck = `
import copy, importlib.util, json, sys, threading, time
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def wait_until(predicate, timeout=3.0, step=0.01, desc="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(step)
    assert predicate(), f"等待超时 ({timeout}s): {desc}"

# 1. RateLimiter 两阶段 check/record：仅 record 计入配额，未实际发键不触发保护
limiter = mod.RateLimiter(2, 500)
assert limiter.check(1000) == (True, "ok")
assert limiter.check(1010) == (True, "ok")
assert limiter.check(1020) == (True, "ok")  # 未 record 不消耗配额
limiter.record(1020)
limiter.record(1030)
assert limiter.check(1040) == (False, "limit")
assert limiter.check(1200) == (False, "protected")
assert limiter.check(1600) == (True, "ok")

# 2. 蓝药触发频率保护时，血药独立限流不受影响，仍可立即喝药
mod.signal.signal = lambda *a, **k: None
mod.is_game_foreground = lambda: True
mod.is_blocking_modifier_pressed = lambda reader=None: False
events = []
sent = []
health_drop = {"low": False}
def fake_read_pixel(pt):
    if pt.get("x") == 100:  # health
        return {"r": 10 if health_drop["low"] else 200, "g": 20, "b": 20}
    return {"r": 20, "g": 20, "b": 10}  # mana 持续低于阈值

def fake_send(keys, **kwargs):
    sent.extend(keys)
    return len(keys)

mod.read_pixel = fake_read_pixel
orig_send_sequence = mod.send_sequence
mod.send_sequence = fake_send
mod.emit = lambda event, **payload: events.append((event, payload))

cfg = {
    "paused_by_area": False,
    "potion": {
        "scanIntervalMs": 10,
        "maxTriggersPerSecond": 2,
        "protectionCooldownMs": 800,
        "health": {"enabled": True, "point": {"x": 100, "y": 900}, "threshold": 60, "keys": ["1"], "recoveryMode": "instant", "recoveryCooldownMs": 300, "instantIntervalMs": 10},
        "mana": {"enabled": True, "point": {"x": 1800, "y": 900}, "threshold": 80, "keys": ["2"], "recoveryMode": "instant", "recoveryCooldownMs": 300, "instantIntervalMs": 10}
    }
}
with open(r"${potionPath}", "w", encoding="utf-8") as f:
    json.dump(cfg, f)

t = threading.Thread(target=mod.run_potion, args=(copy.deepcopy(cfg), r"${potionPath}"), daemon=True)
t.start()
wait_until(lambda: any(e == "protected" and p.get("resource") == "mana" for e, p in events), desc="蓝药进入频率保护")
health_drop["low"] = True
wait_until(lambda: "1" in sent, desc="蓝药保护期间血药独立触发")
mod.stop_running()
t.join(timeout=3)
assert "1" in sent, f"蓝药进入频率保护期间，血药必须依然立即触发: sent={sent}, events={events}"

# 3. send_sequence 在 Windows 下附带硬件扫描码发送 press/release
mod.send_sequence = orig_send_sequence
captured = []
mod.KEY_HOLD_SECONDS = 0.0
mod.RELEASE_SETTLE_SECONDS = 0.0
count = mod.send_sequence(
    ["1"],
    foreground_check=lambda: True,
    key_event_sender=lambda vk, scan, flags, extra: captured.append((vk, scan, flags, extra)),
    modifier_check=lambda: False
)
assert count == 1 and len(captured) == 2, f"应完整发送按下与释放: {captured}"
assert captured[0][2] == 0 and captured[1][2] == 0x0002
if sys.platform == "win32":
    assert captured[0][1] > 0 and captured[1][1] == captured[0][1], f"Windows 应携带非零硬件扫描码: {captured}"

# 4. _sleep_remaining 在本轮已超时时不叠加额外等待
sleep_calls = []
orig_sleep = mod.time.sleep
mod.time.sleep = lambda sec: sleep_calls.append(sec)
try:
    t0 = time.monotonic()
    mod._sleep_remaining(t0 - 0.1, 20)
    elapsed_ms = (time.monotonic() - t0) * 1000
finally:
    mod.time.sleep = orig_sleep
assert sleep_calls == [], f"超时轮次不应再额外 sleep: {sleep_calls}"
assert elapsed_ms < 50, f"超时轮次耗时异常: {elapsed_ms:.2f}ms"
print("OK")
`
    const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
    assert.equal(output.trim(), 'OK')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('CombatView 数字输入提交态、防覆写竞态、启动前 flush 与被动频率保护默认折叠', () => {
  const combatView = readSource('src/domains/combat/CombatView.vue')

  // 1. 喝药页所有 el-input-number 均使用提交态 :model-value + @change，避免逐键 v-model 触发半截值保存与强钳制
  assert.doesNotMatch(combatView, /<el-input-number[^>]*\bv-model=/)
  assert.match(combatView, /:model-value="item\.intervalMs"[\s\S]*?@change="value => updateNumericField\(item, 'intervalMs', value, 100\)"/)
  assert.match(combatView, /formatIntervalSeconds\(item\.intervalMs\)/)

  // 2. watch(settingsStore.combatAssist) 具备待保存/保存中保护，点击开始喝药前先 await flushCombatSave()
  assert.match(combatView, /if\s*\(suppressConfigWatch \|\| saveTimer != null \|\| inFlightSaves > 0\)\s*return/)
  assert.match(combatView, /async function flushCombatSave\(\)/)
  assert.match(combatView, /async function startCombatAssist\(\)\s*\{\s*await flushCombatSave\(\)\s*return startCombatAssistService\(\)\s*\}/)

  // 3. 被动喝药频率保护默认折叠收起，归属于 passive-potion 卡片且带当前值摘要
  assert.match(combatView, /const passiveAdvancedPanels = ref\(\[\]\)/)
  const passiveCardMatch = combatView.match(/data-module="passive-potion"[\s\S]*?data-module="active-potion"/)
  assert.ok(passiveCardMatch, '应存在 passive-potion 卡片')
  assert.match(passiveCardMatch[0], /data-module="passive-frequency-protection"/)
  assert.match(passiveCardMatch[0], /被动喝药频率保护/)
  assert.match(passiveCardMatch[0], /passiveFrequencySummary/)
  const settingsCardMatch = combatView.match(/data-module="combat-settings"[\s\S]*?data-module="passive-potion"/)
  assert.ok(settingsCardMatch, '应存在 combat-settings 卡片')
  assert.doesNotMatch(settingsCardMatch[0], /frequency-form/)

  // 4. 新手帮助文案不再误称主动喝药受公共频率保护约束
  const beginnerHelp = readSource('src/domains/help/moduleBeginnerHelp.js')
  assert.doesNotMatch(beginnerHelp, /两个功能都受公共频率保护和前台策略约束/)
  assert.match(beginnerHelp, /不受被动喝药频率保护影响/)
})

test('combat-start-loop 异步等待期间并发更新不被旧配置反写，同长度连续写盘推进 mtime 与 _revision', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-loop-race-'))
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))

  const handlers = new Map()
  const launches = []
  let releaseClientEvents = null
  const clientEventsReady = new Promise(resolve => { releaseClientEvents = resolve })
  const moduleUrl = new URL('../electron/modules/ipc/combat.js', import.meta.url)

  const sandbox = {
    fs, path, URL, Buffer, Date, Math, Map, WeakSet, Set, setTimeout, clearTimeout, structuredClone, process, console,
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
    validatePotionEngineConfig,
    normalizeAutomationTiming,
    pythonAutomationTiming,
    getElevatedAutomation: () => null,
    shouldRecordMechanicOcrFailure: () => false,
    MapMechanicRollerManager: null,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    spawnOperationProcess: ({ pythonPath, scriptPath, args = [], fallbackSpawn }) => fallbackSpawn(pythonPath, [scriptPath, ...args]),
    stopPythonProcess: async () => true,
    spawn: (_python, args) => {
      const config = JSON.parse(fs.readFileSync(args[4], 'utf8'))
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.pid = launches.length + 100
      child.exitCode = null
      child.killed = false
      launches.push({ args, config, child })
      return child
    }
  }
  const source = fs.readFileSync(moduleUrl, 'utf8')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function)/g, '')
    .replaceAll('import.meta.url', JSON.stringify(moduleUrl.href))
  vm.runInNewContext(`${source}\nglobalThis.register = registerCombatHandlers`, sandbox)
  sandbox.register(
    { detectPythonPath: () => 'fake-python', killPythonProcessTree: async () => true },
    { activateGameWindow: async () => ({ success: true }), describeGameActivationFailure: () => '', getMainWindow: () => null },
    { getFilePaths: () => ({ tempDir }) },
    {
      clientEvents: {
        snapshot: () => ({ enabled: false, state: 'stopped', gameState: 'unknown' }),
        currentContext: () => ({ areaId: '' }),
        ensureStarted: () => clientEventsReady,
        onSnapshot: () => () => {}
      }
    }
  )

  const staleConfig = normalizeCombatAssist({
    autoPauseInSafeZone: true,
    loop: { tickMs: 50, items: [{ id: 'flask-2', key: '2', intervalMs: 10000, enabled: true }] }
  })
  const freshConfig = normalizeCombatAssist({
    autoPauseInSafeZone: true,
    loop: { tickMs: 50, items: [{ id: 'flask-2', key: '2', intervalMs: 4500, enabled: true }] }
  })

  // 1. 以旧配置 10000ms 发起启动，进入 ensureClientEventsForAutoPause 等待
  const startPromise = handlers.get('combat-start-loop')({}, { config: staleConfig })
  await new Promise(resolve => setTimeout(resolve, 20))

  // 2. 等待期间并发落盘新配置 4500ms
  const updateResult = await handlers.get('combat-update-loop-config')({}, freshConfig)
  assert.equal(updateResult.success, true)
  const loopPath = path.join(tempDir, 'combat_loop_config.json')
  const afterUpdate = JSON.parse(fs.readFileSync(loopPath, 'utf8'))
  assert.equal(afterUpdate.loop.items[0].intervalMs, 4500)

  // 3. 放行等待，验证 combat-start-loop 采用新配置 4500ms 而非反写旧配置 10000ms
  releaseClientEvents()
  const startResult = await startPromise
  assert.equal(startResult.success, true)
  assert.equal(startResult.config.loop.items[0].intervalMs, 4500)
  assert.equal(launches.length, 1)
  assert.equal(launches[0].config.loop.items[0].intervalMs, 4500)
  const persistedAfterStart = JSON.parse(fs.readFileSync(loopPath, 'utf8'))
  assert.equal(persistedAfterStart.loop.items[0].intervalMs, 4500)
  assert.ok(persistedAfterStart._revision > afterUpdate._revision)

  // 4. 同长度、同毫秒连续写盘（10000 -> 20000）：验证 _revision 与 mtime 均严格递增
  const sameLenA = normalizeCombatAssist({
    autoPauseInSafeZone: true,
    loop: { tickMs: 50, items: [{ id: 'flask-2', key: '2', intervalMs: 10000, enabled: true }] }
  })
  const sameLenB = normalizeCombatAssist({
    autoPauseInSafeZone: true,
    loop: { tickMs: 50, items: [{ id: 'flask-2', key: '2', intervalMs: 20000, enabled: true }] }
  })
  await handlers.get('combat-update-loop-config')({}, sameLenA)
  const statA = fs.statSync(loopPath)
  const jsonA = JSON.parse(fs.readFileSync(loopPath, 'utf8'))
  await handlers.get('combat-update-loop-config')({}, sameLenB)
  const statB = fs.statSync(loopPath)
  const jsonB = JSON.parse(fs.readFileSync(loopPath, 'utf8'))
  assert.equal(jsonA.loop.items[0].intervalMs, 10000)
  assert.equal(jsonB.loop.items[0].intervalMs, 20000)
  assert.ok(jsonB._revision > jsonA._revision, '_revision 应严格递增')
  assert.ok(statB.mtimeMs > statA.mtimeMs, `连续写盘 mtimeMs 应严格递增: ${statA.mtimeMs} -> ${statB.mtimeMs}`)
})

test('Python run_loop 运行中热更新 intervalMs（含同长度替换、_revision 校验与瞬时坏文件容错）立即生效', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-loop-hot-interval-'))
  const configPath = path.join(tempDir, 'combat_loop_config.json')
  try {
    const pythonCheck = `
import copy, importlib.util, json, os, threading, time
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def wait_until(predicate, timeout=3.0, step=0.01, desc="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(step)
    assert predicate(), f"等待超时 ({timeout}s): {desc}"

def write_json(path, data, bump_mtime=True):
    prev_ns = os.stat(path).st_mtime_ns if os.path.exists(path) else 0
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)
    if bump_mtime:
        cur_ns = os.stat(path).st_mtime_ns
        if cur_ns <= prev_ns:
            bumped = prev_ns + 20_000_000
            os.utime(path, ns=(bumped, bumped))

cfg_path = r"${configPath}"

# 1. RuntimeConfig: 瞬时半截坏 JSON 不锁死缓存，修复后立即生效；旧 _revision 不回退新配置
init_cfg = {"paused_by_area": False, "_revision": 2, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 10000, "enabled": True}]}}
write_json(cfg_path, init_cfg)
rc = mod.RuntimeConfig(cfg_path, copy.deepcopy(init_cfg))
with open(cfg_path, "w", encoding="utf-8") as f:
    f.write("{broken")
os.utime(cfg_path, ns=(rc.mtime_ns + 20_000_000, rc.mtime_ns + 20_000_000))
assert rc.load()["loop"]["items"][0]["intervalMs"] == 10000, "坏 JSON 时保留旧缓存且不锁死签名"

# 同刻度、不同长度写入应凭 st_size 变化重载
same_tick_cfg = {"paused_by_area": False, "_revision": 3, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 200, "enabled": True}]}}
write_json(cfg_path, same_tick_cfg, bump_mtime=False)
os.utime(cfg_path, ns=(rc.mtime_ns, rc.mtime_ns))
assert rc.load()["loop"]["items"][0]["intervalMs"] == 200, "同 mtime 不同 size 应触发重载"

# 更小 _revision 不得回退
older_rev_cfg = {"paused_by_area": False, "_revision": 1, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 10000, "enabled": True}]}}
write_json(cfg_path, older_rev_cfg)
assert rc.load()["loop"]["items"][0]["intervalMs"] == 200, "旧 _revision 不应回退已生效配置"

# 2. run_loop 实战热更新：10000ms -> 150ms 无需等旧 10 秒冷却即刻连续触发；再改回 5000ms 立即静默
sent = []
events = []
mod.signal.signal = lambda *a, **k: None
mod.is_game_foreground = lambda: True
mod.is_blocking_modifier_pressed = lambda reader=None: False
mod.send_sequence = lambda keys, **kwargs: (sent.extend(keys), len(keys))[1]
mod.emit = lambda event, **payload: events.append((event, payload))

start_cfg = {"paused_by_area": False, "_revision": 10, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 10000, "enabled": True}]}}
write_json(cfg_path, start_cfg)
t = threading.Thread(target=mod.run_loop, args=(copy.deepcopy(start_cfg), cfg_path), daemon=True)
t.start()
wait_until(lambda: len(sent) == 1, desc="首次 10000ms 立即触发一次")
time.sleep(0.18)
assert len(sent) == 1, f"10000ms 冷却期内不应重复触发: {sent}"

fast_cfg = {"paused_by_area": False, "_revision": 11, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 150, "enabled": True}]}}
write_json(cfg_path, fast_cfg)
wait_until(lambda: len(sent) >= 3, timeout=1.5, desc="热更新为 150ms 后应无需等 10 秒立即连续触发")

slow_cfg = {"paused_by_area": False, "_revision": 12, "loop": {"tickMs": 15, "items": [{"id": "f2", "key": "2", "intervalMs": 5000, "enabled": True}]}}
write_json(cfg_path, slow_cfg)
time.sleep(0.06)
count_after_slow = len(sent)
time.sleep(0.32)
assert len(sent) == count_after_slow, f"热更新为 5000ms 后不应继续高频触发: {count_after_slow} -> {len(sent)}"

mod.stop_running()
t.join(timeout=3)
print("OK")
`
    const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
    assert.equal(output.trim(), 'OK')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('一键回城在安全区静默跳过零动作，进图正常触发、切回安全区再次拦截、未知区域安全放行且不破坏喝药开关', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-portal-safe-zone-'))
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))

  const handlers = new Map()
  const launches = []
  const activations = []
  const lockEvents = []
  const usageRecords = []
  const statusEvents = []
  const snapshotListeners = new Set()

  let clientSnapshot = { enabled: true, state: 'started', gameState: 'in-game' }
  let clientContext = { areaId: 'HideoutForest' }
  const setArea = (nextSnapshot, nextContext) => {
    clientSnapshot = { ...clientSnapshot, ...nextSnapshot }
    clientContext = nextContext
    for (const listener of snapshotListeners) listener(clientSnapshot)
  }

  const moduleUrl = new URL('../electron/modules/ipc/combat.js', import.meta.url)
  const sandbox = {
    fs, path, URL, Buffer, Date, Math, Map, WeakSet, Set, setTimeout, clearTimeout, structuredClone, process, console,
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
    validatePotionEngineConfig,
    normalizeAutomationTiming,
    pythonAutomationTiming,
    getElevatedAutomation: () => null,
    shouldRecordMechanicOcrFailure: () => false,
    MapMechanicRollerManager: null,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    spawnOperationProcess: ({ pythonPath, scriptPath, args = [], fallbackSpawn }) => fallbackSpawn(pythonPath, [scriptPath, ...args]),
    stopPythonProcess: async () => true,
    spawn: (_python, args) => {
      const config = JSON.parse(fs.readFileSync(args[4], 'utf8'))
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.pid = launches.length + 500
      child.exitCode = null
      child.killed = false
      launches.push({ args, config, child })
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('{"success":true}\n'))
        child.exitCode = 0
        child.emit('close', 0)
      })
      return child
    }
  }
  const source = fs.readFileSync(moduleUrl, 'utf8')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function)/g, '')
    .replaceAll('import.meta.url', JSON.stringify(moduleUrl.href))
  vm.runInNewContext(`${source}\nglobalThis.__api = { registerCombatHandlers, handlePortalHotkeyInSafeZone }`, sandbox)

  sandbox.__api.registerCombatHandlers(
    { detectPythonPath: () => 'fake-python', killPythonProcessTree: async () => true },
    {
      activateGameWindow: async reason => { activations.push(reason); return { success: true } },
      describeGameActivationFailure: () => '',
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: { send: (ch, payload) => { if (ch === 'combat-status') statusEvents.push(payload) } }
      })
    },
    { getFilePaths: () => ({ tempDir }) },
    {
      clientEvents: {
        snapshot: () => ({ ...clientSnapshot }),
        currentContext: () => (clientSnapshot.gameState === 'in-game' && clientContext ? { ...clientContext } : null),
        onSnapshot: listener => { snapshotListeners.add(listener); return () => snapshotListeners.delete(listener) }
      },
      automationLock: {
        acquire: owner => { lockEvents.push(['acquire', owner]); return { success: true } },
        release: owner => { lockEvents.push(['release', owner]) }
      },
      featureUsage: {
        record: payload => usageRecords.push(payload)
      }
    }
  )

  const executePortal = handlers.get('combat-execute-portal')
  const portalPayload = {
    config: { portal: { openKey: 'T', clickPoint: { x: 960, y: 540 }, waitMs: 300 } }
  }

  // 1. 各类安全区（藏身处/城镇/君锋镇/矿坑营地/黄金港/圣域大厅）全部静默拦截，零动作零加锁零计次
  for (const areaId of ['HideoutForest', '1_1_town', '2_11_endgame_town', 'KalguuranSettlersLeague', 'DelveHub', 'HeistHub', 'SanctumFoyer']) {
    setArea({ state: 'started', gameState: 'in-game' }, { areaId })
    const hotkeyBlock = sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'electron' })
    assert.equal(hotkeyBlock.handled, true, `热键应在安全区拦截: ${areaId}`)
    assert.equal(hotkeyBlock.skipped, true, areaId)
    assert.equal(hotkeyBlock.reason, 'safe-zone', areaId)

    const ipcResult = await executePortal({}, portalPayload)
    assert.equal(ipcResult.success, true, areaId)
    assert.equal(ipcResult.skipped, true, areaId)
    assert.equal(ipcResult.reason, 'safe-zone', areaId)
  }
  assert.equal(launches.length, 0)
  assert.equal(activations.length, 0)
  assert.equal(lockEvents.length, 0)
  assert.equal(usageRecords.length, 0)

  // 2. 即使喝药页关闭了 autoPauseInSafeZone，一键回城在安全区仍保持拦截，且喝药自身安全区门禁保持 disabled
  const potionUpdate = await handlers.get('combat-update-potion-config')({}, normalizeCombatAssist({ autoPauseInSafeZone: false }))
  assert.equal(potionUpdate.success, true)
  assert.equal(potionUpdate.areaGate.paused, false)
  assert.equal(potionUpdate.areaGate.reason, 'disabled')
  setArea({ state: 'started', gameState: 'in-game' }, { areaId: 'HideoutForest' })
  assert.equal(sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'elevated-host' }).handled, true)
  const blockedDespitePotionToggle = await executePortal({}, portalPayload)
  assert.equal(blockedDespitePotionToggle.skipped, true)
  assert.equal(blockedDespitePotionToggle.reason, 'safe-zone')
  assert.equal(launches.length, 0)
  const potionStatus = await handlers.get('combat-get-potion-status')({})
  assert.equal(potionStatus.areaGate.reason, 'disabled')

  // 3. 离开安全区进入战斗地图 -> 正常放行并执行一键回城
  setArea({ state: 'started', gameState: 'in-game' }, { areaId: 'MapWorldsBeach' })
  assert.equal(sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'electron' }).handled, false)
  const mapResult = await executePortal({}, portalPayload)
  assert.equal(mapResult.success, true)
  assert.notEqual(mapResult.skipped, true)
  assert.equal(launches.length, 1)
  assert.equal(activations.length, 1)
  assert.deepEqual(lockEvents, [['acquire', '一键回城'], ['release', '一键回城']])
  assert.equal(usageRecords.length, 1)

  // 4. 切回藏身处/城镇 -> 再次拦截，零动作
  setArea({ state: 'started', gameState: 'in-game' }, { areaId: 'HideoutLush' })
  assert.equal(sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'elevated-host' }).handled, true)
  const backToHideout = await executePortal({}, portalPayload)
  assert.equal(backToHideout.success, true)
  assert.equal(backToHideout.skipped, true)
  assert.equal(backToHideout.reason, 'safe-zone')
  assert.equal(launches.length, 1)

  // 5. 未知区域（Client.txt 未就绪 / 尚未捕获首次进图日志）-> 兜底放行，避免地图中失效
  setArea({ state: 'waiting', gameState: 'unknown' }, null)
  assert.equal(sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'electron' }).handled, false)
  const waitingResult = await executePortal({}, portalPayload)
  assert.equal(waitingResult.success, true)
  assert.notEqual(waitingResult.skipped, true)
  assert.equal(launches.length, 2)

  setArea({ state: 'started', gameState: 'unknown' }, null)
  assert.equal(sandbox.__api.handlePortalHotkeyInSafeZone({ shortcutBackend: 'elevated-host' }).handled, false)
  const unknownAreaResult = await executePortal({}, portalPayload)
  assert.equal(unknownAreaResult.success, true)
  assert.notEqual(unknownAreaResult.skipped, true)
  assert.equal(launches.length, 3)
})

test('普通热键与提权宿主 host.py 转发热键均覆盖一键回城安全区拦截且不产生触发失败遥测', async () => {
  const { toElectronAccelerator } = await import('../shared/electronAccelerator.js')
  const { isDefaultShortcutAccelerator } = await import('../electron/modules/onboardingTelemetry/shortcutRegistration.js')

  const ipcIndexSource = readSource('electron/modules/ipc/index.js')
  assert.match(ipcIndexSource, /handlePortalHotkeyInSafeZone/)
  assert.match(ipcIndexSource, /if \(key === 'portal'\)[\s\S]*?handlePortalHotkeyInSafeZone\(\{\s*shortcutBackend\s*\}\)/)

  const registeredGlobal = new Map()
  const ipcHandlers = new Map()
  const sentToRenderer = []
  const triggerFailures = []
  let elevatedOnTriggered = null
  let elevatedAvailable = false
  let inSafeZone = true

  const sandbox = {
    globalShortcut: {
      register: (acc, cb) => { registeredGlobal.set(acc, cb); return true },
      unregister: acc => { registeredGlobal.delete(acc) }
    },
    toElectronAccelerator,
    ipcMain: { handle: (name, cb) => ipcHandlers.set(name, cb) },
    isDefaultShortcutAccelerator,
    console,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Boolean,
    Number
  }

  const stripModule = file => readSource(file).replace(/^import .*$/gm, '').replace(/^export /gm, '')
  const manager = vm.runInNewContext(
    `${stripModule('electron/modules/shortcuts/manager.js')}\n;({ setConfiguredShortcuts, registerConfiguredShortcut, unregisterConfiguredShortcut, setScopeEnabled, setScopeActive, setScopeAvailable, setCaptureSuspended, getScopeState, registerGlobalShortcut, unregisterGlobalShortcut, probeShortcutAvailability, setElevatedHotkeyBridge })`,
    sandbox
  )
  manager.setScopeEnabled(false)

  const registerShortcutHandlers = vm.runInNewContext(
    `${stripModule('electron/modules/ipc/shortcut.js')}\nregisterShortcutHandlers`,
    sandbox
  )
  registerShortcutHandlers(
    manager,
    {
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: { send: (ch, ...args) => sentToRenderer.push([ch, ...args]) }
      })
    },
    {
      onboardingTelemetry: {
        recordShortcutTriggerFailure: (key, reason) => triggerFailures.push([key, reason])
      },
      onTriggered: key => {
        if (key === 'portal' && inSafeZone) {
          return { handled: true, skipped: true, reason: 'safe-zone' }
        }
      }
    }
  )

  await ipcHandlers.get('init-shortcuts-from-settings')({}, { portal: 'Alt+X' })

  // 1. 普通 Electron globalShortcut 路径：安全区静默拦截，进图放行
  assert.ok(registeredGlobal.has('Alt+X'))
  inSafeZone = true
  registeredGlobal.get('Alt+X')()
  assert.equal(sentToRenderer.filter(([ch]) => ch === 'shortcut-triggered').length, 0)
  assert.equal(triggerFailures.length, 0)

  inSafeZone = false
  registeredGlobal.get('Alt+X')()
  assert.equal(sentToRenderer.filter(([ch, key]) => ch === 'shortcut-triggered' && key === 'portal').length, 1)

  // 2. 提权宿主 host.py 转发路径（elevatedHotkeyBridge）：安全区静默拦截，进图放行，切回安全区再次拦截
  elevatedAvailable = true
  manager.setElevatedHotkeyBridge({
    isAvailable: () => elevatedAvailable,
    syncHotkeys: async shortcuts => ({
      supported: true,
      connected: true,
      registered: shortcuts.map(item => item.accelerator),
      failedDetails: []
    }),
    onTriggered: cb => { elevatedOnTriggered = cb; return () => { elevatedOnTriggered = null } },
    onAvailabilityChange: () => () => {}
  })
  assert.equal(typeof elevatedOnTriggered, 'function')

  inSafeZone = true
  elevatedOnTriggered({ key: 'portal', accelerator: 'Alt+X' })
  assert.equal(sentToRenderer.filter(([ch, key]) => ch === 'shortcut-triggered' && key === 'portal').length, 1)
  assert.equal(triggerFailures.length, 0)

  inSafeZone = false
  elevatedOnTriggered({ key: 'portal', accelerator: 'Alt+X' })
  assert.equal(sentToRenderer.filter(([ch, key]) => ch === 'shortcut-triggered' && key === 'portal').length, 2)

  inSafeZone = true
  elevatedOnTriggered({ key: 'portal', accelerator: 'Alt+X' })
  assert.equal(sentToRenderer.filter(([ch, key]) => ch === 'shortcut-triggered' && key === 'portal').length, 2)
  assert.equal(triggerFailures.length, 0)
})

test('combatService.executePortalAssist 在安全区静默跳过时不弹报错、不报成功、不触发诊断失败遥测', async () => {
  const messages = []
  const feedbacks = []
  const failures = []
  const portalFailureCalls = []
  const combatStore = {
    applyPortalFailure: failure => portalFailureCalls.push(failure)
  }
  const settingsStore = {
    timingMode: 'smart',
    operationDelayMs: 40,
    fixedTiming: {},
    globalShortcuts: { end: 'Alt+3', portal: 'Alt+X' },
    combatAssist: normalizeCombatAssist({
      portal: { openKey: 'T', clickPoint: { x: 960, y: 540 }, waitMs: 300 }
    })
  }
  let portalResponse = { success: true, skipped: true, reason: 'safe-zone', areaId: 'HideoutForest', areaName: '苍翠藏身处' }
  const combatText = readSource('src/utils/combatService.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/export\s+async\s+function\s+/g, 'async function ')
    .replace(/export\s+function\s+/g, 'function ')
  const scope = {
    ElMessage: {
      success: text => messages.push(['success', text]),
      warning: text => messages.push(['warning', text]),
      error: text => messages.push(['error', text]),
      info: text => messages.push(['info', text])
    },
    electronApi: {
      combat: {
        executePortal: async () => portalResponse
      }
    },
    useSettingsStore: () => settingsStore,
    useCombatStore: () => combatStore,
    hasEnabledLoopItem,
    hasEnabledPotionEngineTask,
    hasEnabledPotionResource,
    validateCombatAssist,
    validatePotionAssist,
    validatePotionEngineConfig,
    validateLoopAssist,
    reportDiagnosticFailure: (...args) => failures.push(args),
    reportDiagnosticRecovery() {},
    recordFeatureUsage() {},
    runWithConfigurationGuide: async () => false,
    canUseGameInput: () => true,
    serverStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    collectCombatConfigurationIssues: () => ({ ok: true, issues: [] }),
    CONFIGURATION_ACTIONS,
    CONFIGURATION_MODULES: { combat: 'combat' },
    formatAutomationLockBusyDetail: () => '',
    isAutomationLockBusyResult: () => false,
    notifyGameShortcutFeedback: payload => feedbacks.push(payload),
    console
  }
  vm.runInNewContext(`${combatText}\nglobalThis.executePortalAssist = executePortalAssist`, scope)

  const skipped = await scope.executePortalAssist({ triggeredByHotkey: true })
  assert.equal(skipped, false)
  assert.deepEqual(portalFailureCalls, [null])
  assert.deepEqual(messages, [])
  assert.deepEqual(feedbacks, [])
  assert.deepEqual(failures, [])

  // 非安全区正常返回 success 时仍正常提示成功
  portalResponse = { success: true }
  const executed = await scope.executePortalAssist({ triggeredByHotkey: true })
  assert.equal(executed, true)
  assert.deepEqual(messages, [['success', '回城流程已执行']])
  assert.deepEqual(failures, [])

  // 前端回城页签 tooltip 已同步说明安全区自动跳过
  const combatView = readSource('src/domains/combat/CombatView.vue')
  assert.match(combatView, /data-module="portal"[\s\S]*?非安全区时生效[\s\S]*?安全区自动跳过/)
})

test('CombatView saveCombatConfig 在运行中热切换校验失败同步早退时不触发 run TDZ，且正确清理 activeSavePromise', async () => {
  const combatView = readSource('src/domains/combat/CombatView.vue')
  const fnMatch = combatView.match(/function saveCombatConfig\([\s\S]*?\n\}\r?\n(?=\r?\nasync function pickCoordinate)/)
  assert.ok(fnMatch, '应能在 CombatView.vue 中找到 saveCombatConfig 定义')
  const flushMatch = combatView.match(/async function flushCombatSave\([\s\S]*?\n\}/)
  assert.ok(flushMatch, '应能在 CombatView.vue 中找到 flushCombatSave 定义')

  const warnings = []
  const errors = []
  const replaced = []
  let updateCallCount = 0
  let resolveFirstUpdate = null
  let syncCallCount = 0

  const scope = {
    JSON,
    Promise,
    clearTimeout() {},
    config: { loop: { items: [{ id: '1', key: '', enabled: true }] } },
    combatStore: { active: true },
    settingsStore: {
      combatAssist: { loop: { items: [{ id: '1', key: '2', enabled: true }] } },
      updateCombatAssist: async () => {
        updateCallCount += 1
        if (updateCallCount === 1) {
          return await new Promise(resolve => { resolveFirstUpdate = () => resolve({ success: true }) })
        }
        return { success: true }
      }
    },
    validateHotToggleCandidate: candidate => (
      candidate.loop.items.some(item => item.enabled && !item.key) ? '请先选择主动触发按键' : ''
    ),
    replaceLocalConfig: next => replaced.push(next),
    syncRunningCombatAssist: async () => { syncCallCount += 1 },
    ElMessage: {
      warning: text => warnings.push(text),
      error: text => errors.push(text)
    }
  }

  vm.runInNewContext(
    `let saveTimer = null
let inFlightSaves = 0
let activeSavePromise = null
${flushMatch[0]}
${fnMatch[0]}
globalThis.saveCombatConfig = saveCombatConfig
globalThis.flushCombatSave = flushCombatSave
globalThis.getState = () => ({ inFlightSaves, activeSavePromise })`,
    scope
  )

  // 1. 运行中热切换校验失败（首个 await 前同步 return false）：绝不可抛出 ReferenceError: Cannot access 'run' before initialization
  const earlyResult = await scope.saveCombatConfig()
  assert.equal(earlyResult, false)
  assert.equal(updateCallCount, 0)
  assert.equal(replaced.length, 1)
  assert.deepEqual(warnings, ['请先选择主动触发按键，请先完成配置后再开启'])
  assert.deepEqual(errors, [])
  assert.equal(scope.getState().inFlightSaves, 0)
  assert.equal(scope.getState().activeSavePromise, null)

  // 2. 随后调用 flushCombatSave 应直接正常结束，不存在残留 activeSavePromise
  await scope.flushCombatSave()
  assert.equal(scope.getState().inFlightSaves, 0)
  assert.equal(scope.getState().activeSavePromise, null)

  // 3. 并发连续两次异步保存时，先完成的旧任务不得误清正在进行的新 activeSavePromise
  scope.config = { loop: { items: [{ id: '1', key: '2', enabled: true }] } }
  const firstRun = scope.saveCombatConfig()
  const secondRun = scope.saveCombatConfig()
  assert.equal(scope.getState().inFlightSaves, 2)
  assert.equal(scope.getState().activeSavePromise, secondRun)
  assert.equal(await secondRun, true)
  // secondRun 先结束，清空 activeSavePromise；firstRun 仍在飞行
  assert.equal(scope.getState().inFlightSaves, 1)
  assert.equal(scope.getState().activeSavePromise, null)
  resolveFirstUpdate()
  assert.equal(await firstRun, true)
  assert.equal(scope.getState().inFlightSaves, 0)
  assert.equal(scope.getState().activeSavePromise, null)
  assert.equal(syncCallCount, 2)
})

test('combat 与 window 坐标/bounds IPC 优先使用 resolvePythonRuntimeAsync，避免同步 execFileSync 阻塞主进程事件循环', () => {
  const combatIpcSrc = fs.readFileSync(path.join(ROOT, 'electron/modules/ipc/combat.js'), 'utf8')
  const windowIpcSrc = fs.readFileSync(path.join(ROOT, 'electron/modules/ipc/window.js'), 'utf8')

  assert.match(combatIpcSrc, /async function resolvePythonPathAsync\(python\)/)
  assert.match(combatIpcSrc, /await python\.resolvePythonRuntimeAsync\(\)/)
  assert.doesNotMatch(combatIpcSrc, /ipcMain\.handle\('combat-sample-pixel'[\s\S]{0,600}python\.detectPythonPath\(\)/)
  assert.doesNotMatch(combatIpcSrc, /ipcMain\.handle\('combat-execute-portal'[\s\S]{0,1200}python\.detectPythonPath\(\)/)
  assert.match(combatIpcSrc, /ipcMain\.handle\('combat-start-potion'[\s\S]{0,1600}await resolvePythonPathAsync\(processTools\?\.python\)/)
  assert.match(combatIpcSrc, /ipcMain\.handle\('combat-start-loop'[\s\S]{0,1600}await resolvePythonPathAsync\(processTools\?\.python\)/)

  assert.match(windowIpcSrc, /await python\.resolvePythonRuntimeAsync\(\)/)
  assert.doesNotMatch(windowIpcSrc, /ipcMain\.handle\('pick-screen-coordinate'[\s\S]{0,600}python\?\.detectPythonPath\?\.\(\)/)
  assert.doesNotMatch(windowIpcSrc, /ipcMain\.handle\('window-get-game-client-bounds'[\s\S]{0,400}python\?\.detectPythonPath\?\.\(\)/)
})

test('combat_assist_template 完整支持前端 KeyCaptureInput 可录入的所有导航/功能/小键盘按键（含 End 回城键）', async () => {
  const { keyboardEventToActionKey } = await import('../src/utils/keyCapture.js')
  const capturedActionKeys = [
    { key: 'End', code: 'End' },
    { key: 'Home', code: 'Home' },
    { key: 'Insert', code: 'Insert' },
    { key: 'PageUp', code: 'PageUp' },
    { key: 'PageDown', code: 'PageDown' },
    { key: 'ArrowUp', code: 'ArrowUp' },
    { key: 'ArrowDown', code: 'ArrowDown' },
    { key: 'ArrowLeft', code: 'ArrowLeft' },
    { key: 'ArrowRight', code: 'ArrowRight' },
    { key: ' ', code: 'Space' },
    { key: 'Enter', code: 'Enter' },
    { key: 'Tab', code: 'Tab' },
    { key: 'F1', code: 'F1' },
    { key: 'F12', code: 'F12' },
    { key: 'F24', code: 'F24' },
    { key: '0', code: 'Numpad0' },
    { key: '9', code: 'Numpad9' },
    { key: 't', code: 'KeyT' },
    { key: '5', code: 'Digit5' }
  ].map(evt => keyboardEventToActionKey(evt))

  assert.equal(capturedActionKeys.every(Boolean), true)
  assert.equal(capturedActionKeys[0], 'End')

  const extraAliasKeys = ['Delete', 'Del', 'Backspace', 'num0', 'num9', 'NumpadDivide', 'NumpadAdd', 'CapsLock', 'NumLock']
  const allKeys = [...capturedActionKeys, ...extraAliasKeys]

  const script = `
import importlib.util, io, json, contextlib
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

keys = json.loads(${JSON.stringify(JSON.stringify(allKeys))})
resolved = {k: mod.key_to_virtual_code(k) for k in keys}

# 验证 run_portal 使用 End 作为 openKey 时能完成发键与点击，不抛 ValueError("不支持的按键: End")
sent = []
clicked = []
mod.is_game_foreground = lambda: True
mod.click_point = lambda pt: (clicked.append(pt), True)[1]
orig_send_sequence = mod.send_sequence
def wrapped_send_sequence(ks, **kwargs):
    return orig_send_sequence(
        ks,
        foreground_check=lambda: True,
        key_event_sender=lambda vk, sc, flags, extra: sent.append((vk, flags, vk in mod._EXTENDED_VIRTUAL_CODES)),
        modifier_check=lambda: False,
    )
mod.send_sequence = wrapped_send_sequence
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = mod.run_portal({
        "portal": {"openKey": "End", "clickPoint": {"x": 960, "y": 540}, "waitMs": 0},
        "fixed_timing": {"key_hold_ms": 0, "button_hold_ms": 0, "release_settle_ms": 0},
    })
print(json.dumps({"resolved": resolved, "rc": rc, "out": json.loads(buf.getvalue().strip()), "sent": sent, "clicked": clicked}))
`
  const output = execFileSync(PYTHON_EXE, ['-c', script], { encoding: 'utf8' })
  const payload = JSON.parse(output.trim())
  assert.equal(payload.resolved.End, 0x23)
  assert.equal(payload.resolved.Home, 0x24)
  assert.equal(payload.resolved.Insert, 0x2D)
  assert.equal(payload.resolved.Delete, 0x2E)
  assert.equal(payload.resolved.PageUp, 0x21)
  assert.equal(payload.resolved.PageDown, 0x22)
  assert.equal(payload.resolved.Backspace, 0x08)
  assert.equal(payload.resolved.Numpad0, 0x60)
  assert.equal(payload.resolved.num9, 0x69)
  assert.equal(payload.rc, 0)
  assert.deepEqual(payload.out, { success: true })
  assert.deepEqual(payload.sent, [
    [0x23, 0, true],
    [0x23, 0x0002, true]
  ])
  assert.deepEqual(payload.clicked, [{ x: 960, y: 540 }])
})
