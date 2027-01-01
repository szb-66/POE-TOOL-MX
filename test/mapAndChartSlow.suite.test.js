import _m0_test from 'node:test'
import _m0_assert from 'node:assert/strict'
import { readFileSync as _m0_readFileSync } from 'node:fs'
import { spawnSync as _m0_spawnSync } from 'node:child_process'
import { parseItemInfo as _m0_parseItemInfo } from '../electron/modules/item/parser.js'
import { matchMapRequirements as _m0_matchMapRequirements } from '../electron/modules/item/matcher.js'
import { rareInvitation as _m0_rareInvitation, normalInvitation as _m0_normalInvitation } from './fixtures/breachstoneInvitations.js'
import { pythonPath as _m0_pythonPath } from './helpers/python.js'
import { fileURLToPath as _m1_fileURLToPath } from 'node:url'
import _m2_test from 'node:test'
import _m2_assert from 'node:assert/strict'
import { readFileSync as _m2_readFileSync } from 'node:fs'
import { spawnSync as _m2_spawnSync } from 'node:child_process'
import { createPinia as _m2_createPinia, setActivePinia as _m2_setActivePinia } from 'pinia'
import { parseItemInfo as _m2_parseItemInfo } from '../electron/modules/item/parser.js'
import { matchMapRequirements as _m2_matchMapRequirements } from '../electron/modules/item/matcher.js'
import { createDefaultHeistConfig as _m2_createDefaultHeistConfig, cleanMigratedHeistConfig as _m2_cleanMigratedHeistConfig, getActiveMapRollingConfig as _m2_getActiveMapRollingConfig, HEIST_BASE_STATS as _m2_HEIST_BASE_STATS } from '../src/utils/mapPresetMigration.js'
import { validateMapRecovery as _m2_validateMapRecovery } from '../src/utils/craftingRecovery.js'
import { usePresetStore as _m2_usePresetStore } from '../src/stores/preset.js'
import { pythonPath as _m2_pythonPath } from './helpers/python.js'
import _m3_test from 'node:test'
import _m3_assert from 'node:assert/strict'
import { readFileSync as _m3_readFileSync } from 'node:fs'
import { spawnSync as _m3_spawnSync } from 'node:child_process'
import { buildMapRollingRuntimeConfig as _m3_buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { LocalizationRuntime as _m3_LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { pythonPath as _m3_pythonPath } from './helpers/python.js'
import _m4_test from 'node:test'
import _m4_assert from 'node:assert/strict'
import { readFileSync as _m4_readFileSync } from 'node:fs'
import { spawnSync as _m4_spawnSync } from 'node:child_process'
import { createLocalizationDictionary as _m4_createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { statVariantApplies as _m4_statVariantApplies } from '../electron/modules/localization/statVariants.js'
import { LocalizationRuntime as _m4_LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { matchMapRequirements as _m4_matchMapRequirements } from '../electron/modules/item/matcher.js'
import { mapStatVariants as _m4_mapStatVariants } from './fixtures/internationalMapStatVariants.js'
import { pythonPath as _m4_pythonPath } from './helpers/python.js'
import _m5_test from 'node:test'
import _m5_assert from 'node:assert/strict'
import { readFileSync as _m5_readFileSync } from 'node:fs'
import { spawnSync as _m5_spawnSync } from 'node:child_process'
import { pythonPath as _m5_pythonPath } from './helpers/python.js'
import _m6_test from 'node:test'
import _m6_assert from 'node:assert/strict'
import { readFileSync as _m6_readFileSync } from 'node:fs'
import { spawnSync as _m6_spawnSync } from 'node:child_process'
import { pythonPath as _m6_pythonPath } from './helpers/python.js'
import _m7_test from 'node:test'
import _m7_assert from 'node:assert/strict'
import { readFileSync as _m7_readFileSync } from 'node:fs'
import { spawnSync as _m7_spawnSync } from 'node:child_process'
import { pythonPath as _m7_pythonPath } from './helpers/python.js'

// === Merged from breachstoneRolling.test.js ===
await (async () => {
  const test = _m0_test
  const assert = _m0_assert
  const readFileSync = _m0_readFileSync
  const spawnSync = _m0_spawnSync
  const parseItemInfo = _m0_parseItemInfo
  const matchMapRequirements = _m0_matchMapRequirements
  const rareInvitation = _m0_rareInvitation
  const normalInvitation = _m0_normalInvitation
  const pythonPath = _m0_pythonPath
const rare = parseItemInfo(rareInvitation)
const normal = parseItemInfo(normalInvitation)
const template = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
const block = (start, end) => template.slice(template.indexOf(start), template.indexOf(end, template.indexOf(start)))
const helpers = block('def rolling_target_label():', 'def fail_map_runtime(')
const runtime = block('def _explicit_affix_count(', 'if __name__ == "__main__":')
const config = { targetKind: 'atlas', method: 'alchemy', match: {}, autoStash: false, vaal: { enabled: false } }
function python(source) {
  const result = spawnSync(pythonPath, ['-'], {
    input: `import json\n${helpers}\n${runtime}\n${source}`,
    encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}
const literal = value => `json.loads(${JSON.stringify(JSON.stringify(value))})`

test('邀请样本解析等级、数量、名称及三前两后；排除说明和背景描述', () => {
  assert.equal(rare.name, '众星 鼓动')
  assert.equal(rare.baseName, '蠕动的邀请')
  assert.equal(normal.name, '咆哮的邀请')
  assert.ok(!normal.baseName.includes('-'))
  assert.equal(rare.level, 83)
  assert.equal(normal.level, 83)
  assert.equal(rare.itemQuantity, 68)
  assert.equal(rare.itemRarity, 41)
  assert.deepEqual(rare.detailedMods.map(mod => mod.type), ['prefix', 'prefix', 'prefix', 'suffix', 'suffix'])
  assert.deepEqual(rare.detailedMods[2].lines, ['+25% 怪物的混沌抗性', '+40% 怪物的元素抗性'])
  assert.equal(rare.explicitMods.length, 6)
  assert.deepEqual(normal.explicitMods, [])
})

test('类别、黑白名单及缺失属性在两端一致，邀请等级不显示T0', () => {
  const cases = [
    [rare, config, true], [normal, config, true],
    [{ ...rare, category: '任务物品' }, config, false],
    [{ ...rare, isQuestItem: true }, config, false],
    [rare, { ...config, targetKind: 'chart' }, false],
    [rare, { ...config, targetKind: 'heist' }, false],
    [rare, { ...config, match: { listPriority: 'whitelist', blacklist: ['脆弱'], whitelist: ['脆弱'] } }, true],
    [rare, { ...config, match: { listPriority: 'blacklist', blacklist: ['脆弱'], whitelist: ['脆弱'] } }, false],
    [rare, { ...config, match: { blacklist: ['无限饥饿'], whitelist: ['脆弱'] } }, true],
    [rare, { ...config, match: { requiredMods: ['脆弱'], requiredMode: 'all' } }, true],
    [rare, { ...config, match: { requiredMods: ['脆弱', '不存在词缀'], requiredMode: 'all' } }, false],
    [rare, { ...config, match: { requiredMods: ['脆弱', '不存在词缀'], requiredMode: 'atLeast', requiredCount: 1 } }, true],
    [rare, { ...config, match: { mandatoryStats: { quantity: { enabled: true, value: 68 }, rarity: { enabled: true, value: 41 } } } }, true],
    [rare, { ...config, match: { mandatoryStats: { packSize: { enabled: true, value: 1 } } } }, false]
  ]
  for (const [item, settings, expected] of cases) assert.equal(matchMapRequirements(item, settings).isMatch, expected)
  const result = python(`
cases = ${literal(cases)}
results = []
for item, map_config, expected in cases:
    results.append(item_matches_rolling_target(item) and check_map_requirements(item))
map_config = ${literal(config)}
print(json.dumps({"matches": results, "level": rolling_item_level_label(${literal(rare)})}))
`)
  assert.deepEqual(result.matches, cases.map(row => row[2]))
  assert.equal(result.level, '物品等级 83')
})

test('邀请复用点金、混沌、崇高及瓦尔流程；不可修改和传奇不消耗通货', () => {
  const result = python(`
import copy
normal = ${literal(normal)}
rare = ${literal(rare)}
is_running = True
fatal_error_reason = ""
def stash_item(x, y): events.append("stash")
def apply_currency_and_read(currency, x, y):
    global state
    events.append(currency)
    if currency in ("alchemy", "chaos"):
        state = copy.deepcopy(rare)
        state["itemQuantity"] = 100
    elif currency == "exalted":
        state["detailedMods"].append({"type": "suffix"})
    elif currency == "vaal":
        state["isCorrupted"] = True
    else:
        raise AssertionError(currency)
    return copy.deepcopy(state)
def run(item, method="alchemy", finish=False):
    global state, map_config, events
    events = []
    state = copy.deepcopy(item)
    map_config = ${literal(config)}
    map_config.update({"method": method, "exalted": {"enabled": finish}, "vaal": {"enabled": finish}})
    if method == "chaos":
        map_config["match"] = {"mandatoryStats": {"quantity": {"enabled": True, "value": 100}}}
    outcome = process_single_map(copy.deepcopy(state), 10, 20)
    return {"events": events, "outcome": outcome}
print(json.dumps({
    "normal": run(normal), "chaos": run(rare, "chaos"),
    "finish": run(rare, finish=True),
    "locked": run({**rare, "isUnmodifiable": True}),
    "unique": run({**rare, "rarity": "传奇"}),
    "quest": run({**normal, "category": "任务物品"})
}))
`)
  assert.deepEqual(result.normal.events, ['alchemy'])
  assert.deepEqual(result.chaos.events, ['chaos'])
  assert.deepEqual(result.finish.events, ['exalted', 'vaal'])
  for (const key of ['normal', 'chaos', 'finish']) assert.equal(result[key].outcome.qualified, true)
  for (const key of ['locked', 'unique', 'quest']) assert.deepEqual(result[key].events, [])
})
})()

// === Merged from heistRolling.test.js ===
await (async () => {
  const test = _m2_test
  const assert = _m2_assert
  const readFileSync = _m2_readFileSync
  const spawnSync = _m2_spawnSync
  const createPinia = _m2_createPinia
  const setActivePinia = _m2_setActivePinia
  const parseItemInfo = _m2_parseItemInfo
  const matchMapRequirements = _m2_matchMapRequirements
  const createDefaultHeistConfig = _m2_createDefaultHeistConfig
  const cleanMigratedHeistConfig = _m2_cleanMigratedHeistConfig
  const getActiveMapRollingConfig = _m2_getActiveMapRollingConfig
  const HEIST_BASE_STATS = _m2_HEIST_BASE_STATS
  const validateMapRecovery = _m2_validateMapRecovery
  const usePresetStore = _m2_usePresetStore
  const pythonPath = _m2_pythonPath
// Synthetic clipboard fixtures; live client text should be checked separately.
const clipboard = (category = '契约', extra = '', stats = true) => `物品类别: ${category}
稀 有 度: 稀有
危险的目标
${category}：堡垒
--------
区域等级: 83
赏金目标：宝物
发现的侧厅: 1/3
需要 工程学 (等级 3)
${stats ? '物品数量: +40%\n物品稀有度: +20%\n警戒值降低: +12%\n封锁前时间: +15%\n最大存活援军数量: -5%' : ''}
--------
物品等级: 83
--------
怪物造成额外火焰伤害
${extra}`
const config = () => ({ ...createDefaultHeistConfig(), targetKind: 'heist' })
const enable = (c, key, value, group = 'mandatoryStats') => { c.match[group][key] = { enabled: true, value }; return c }

test('契约蓝图解析五项百分比，固定信息不进入词缀', () => {
  for (const category of ['契约', '蓝图']) {
    const item = parseItemInfo(clipboard(category))
    assert.equal(item.category, category)
    assert.equal(item.areaLevel, 83)
    assert.deepEqual(item.heistStats, { quantity: 40, rarity: 20, alertLevelReduction: 12, timeBeforeLockdown: 15, maximumAliveReinforcements: -5 })
    assert.equal(item.isQuestItem, false)
    assert.ok(item.explicitMods.includes('怪物造成额外火焰伤害'))
    assert.ok(item.explicitMods.every(mod => !/发现的|需要|赏金目标|封锁|警戒/.test(mod)))
  }
})

test('任务契约、未鉴定、不可改变及异常数值', () => {
  assert.equal(parseItemInfo(clipboard('契约', '客户: 奈尼特')).isQuestItem, true)
  assert.equal(parseItemInfo(clipboard().replace('稀 有 度: 稀有', '稀 有 度: 任务')).isQuestItem, true)
  assert.equal(parseItemInfo(clipboard('蓝图', '未鉴定')).isUnidentified, true)
  assert.equal(parseItemInfo(clipboard('蓝图', '不可改变')).isUnmodifiable, true)
  assert.equal(parseItemInfo(clipboard().replace('+12%', '+0%')).heistStats.alertLevelReduction, 0)
  assert.equal(parseItemInfo(clipboard().replace('+12%', '未知')).heistStats.alertLevelReduction, null)
  assert.equal(parseItemInfo(clipboard('蓝图', '', false)).heistStats.quantity, null)
})

test('四项有效属性固定大于等于，相等通过，未知指标拒绝', () => {
  const item = parseItemInfo(clipboard())
  for (const key of Object.values(HEIST_BASE_STATS)) {
    const value = item.heistStats[key]
    const c = enable(config(), key, value)
    assert.equal(matchMapRequirements(item, c).isMatch, true, key)
    c.match.mandatoryStats[key].value += 1
    assert.equal(matchMapRequirements(item, c).isMatch, false, key)
    item.heistStats[key] = null
    assert.equal(matchMapRequirements(item, enable(config(), key, 0)).reason, 'unreadable-stat')
    item.heistStats[key] = value
  }
})

test('契约蓝图与异界地图统一必出词缀和黑白名单优先级语义', () => {
  const item = parseItemInfo(clipboard())
  const c = enable(enable(config(), 'alertLevelReduction', 12), 'rarity', 20, 'optionalStats')
  assert.equal(matchMapRequirements(item, c).isMatch, true)
  c.match.selectedCount = 2
  assert.equal(matchMapRequirements(item, c).isMatch, false)
  c.match.selectedCount = 1
  // 必出词缀全部/至少N条均需与基底同时满足
  c.match.requiredMods = ['冰霜']
  assert.equal(matchMapRequirements(item, c).reason, 'required')
  c.match.requiredMods = ['火焰']
  assert.equal(matchMapRequirements(item, c).isMatch, true)
  c.match.requiredMods = ['火焰', '冰霜']
  c.match.requiredMode = 'all'
  assert.equal(matchMapRequirements(item, c).reason, 'required')
  c.match.requiredMode = 'atLeast'
  c.match.requiredCount = 1
  assert.equal(matchMapRequirements(item, c).isMatch, true)
  // 白名单优先时无视黑名单、基底与必出词缀直接放行
  c.match.blacklist = ['火焰']
  c.match.whitelist = ['火焰']
  c.match.listPriority = 'whitelist'
  assert.equal(matchMapRequirements(item, c).reason, 'whitelist')
  // 黑名单优先时同时命中黑名单与白名单由黑名单拦截
  c.match.listPriority = 'blacklist'
  assert.equal(matchMapRequirements(item, c).reason, 'blacklist')
})

test('独立预设默认值、规范化和恢复隔离', () => {
  const c = config()
  assert.equal(Object.keys(c.match.mandatoryStats).length, 4)
  assert.ok(Object.values(c.match.mandatoryStats).every(s => !s.enabled && s.value === 0))
  const migrated = cleanMigratedHeistConfig({ ...c, vaal: { enabled: true }, exalted: { enabled: true } })
  assert.equal(migrated.vaal.enabled, false)
  assert.equal(migrated.exalted.enabled, false)
  assert.equal(getActiveMapRollingConfig(c).targetKind, 'heist')
  const checkpoint = { targetKind: 'heist', col: 0, row: 1, processedCount: 1, qualifiedCount: 1 }
  assert.equal(validateMapRecovery(checkpoint, { targetKind: 'heist', rows: 5, cols: 12 }).valid, true)
  assert.equal(validateMapRecovery(checkpoint, { targetKind: 'atlas', rows: 5, cols: 12 }).valid, false)
})

test('预设增删改及重启持久化不会修改异界地图预设', () => {
  const data = new Map()
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) }
  try {
    setActivePinia(createPinia())
    let store = usePresetStore()
    const maps = JSON.stringify(store.mapPresets)
    const preset = store.addHeistPreset('测试契约')
    store.setMapRollingKind('heist')
    store.currentHeistPreset.heist.match.mandatoryStats.rarity = { enabled: true, value: 50 }
    store.updateCurrentHeistPreset({ name: '重命名' })
    setActivePinia(createPinia())
    store = usePresetStore()
    assert.equal(store.mapRollingKind, 'heist')
    assert.equal(store.currentHeistPreset.name, '重命名')
    assert.equal(store.currentHeistPreset.heist.match.mandatoryStats.rarity.value, 50)
    assert.equal(JSON.stringify(store.mapPresets), maps)
    assert.equal(store.deleteHeistPreset(preset.id), true)
    assert.equal(store.currentHeistPresetId, 'default')
    assert.equal(store.deleteHeistPreset('default'), false)
  } finally { globalThis.localStorage = previous }
})

const template = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
const block = (start, end) => template.slice(template.indexOf(start), template.indexOf(end))
const source = [
  block('def rolling_target_label():', 'def fail_map_runtime('),
  block('def fill_rare_map_affixes(', 'def read_and_parse('),
  block('def check_map_base(', 'if __name__ == "__main__":')
].join('\n')
function runScenario(c, items, stop = false) {
  const script = `import json\n${source}\nmap_config = json.loads(${JSON.stringify(JSON.stringify(c))})\nitems = json.loads(${JSON.stringify(JSON.stringify(items))})\nis_running = ${stop ? 'False' : 'True'}\nfatal_error_reason = ''\nevents = []\ndef apply_currency_and_read(currency, x, y):\n    events.append(currency)\n    return items.pop(0) if items else {"error": "读取失败"}\ndef stash_item(x, y):\n    events.append('stash')\noutcome = process_single_map(items.pop(0), 10, 20)\nprint(json.dumps({"outcome": outcome, "events": events}, ensure_ascii=False))\n`
  const result = spawnSync(pythonPath, ['-'], { input: script, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

test('运行时点金／混沌重洗、鉴定、合格存仓和异常停止', () => {
  const good = parseItemInfo(clipboard())
  const bad = { ...good, heistStats: { ...good.heistStats, rarity: 1 } }
  const normal = { ...good, rarity: '普通', heistStats: {} }
  for (const method of ['alchemy', 'chaos']) {
    const c = { ...enable(config(), 'rarity', 20), method, autoStash: true }
    const result = runScenario(c, method === 'alchemy' ? [bad, normal, good] : [bad, good])
    assert.deepEqual(result.events, method === 'alchemy' ? ['scouring', 'alchemy', 'stash'] : ['chaos', 'stash'])
    assert.equal(result.outcome.qualified, true)
    const unreadable = runScenario(c, [{ ...good, heistStats: {} }])
    assert.equal(unreadable.outcome.code, 'HEIST_STATS_UNREADABLE')
    assert.deepEqual(unreadable.events, [])
    const failed = runScenario(c, [bad, { error: '读取失败' }])
    assert.equal(failed.outcome.status, 'failed')
    assert.equal(failed.events.length, 1)
  }
  const identified = runScenario(config(), [{ ...good, isUnidentified: true }, good])
  assert.deepEqual(identified.events, ['wisdom'])
  assert.equal(identified.outcome.qualified, true)
  for (const item of [{ ...good, isQuestItem: true }, { ...good, isLegendary: true }, { ...good, isUnmodifiable: true }]) {
    assert.deepEqual(runScenario(config(), [item]).events, [])
  }
  assert.deepEqual(runScenario(config(), [good], true).events, [])
  const wrongTarget = runScenario({ ...config(), method: 'chaos' }, [normal, { ...good, category: '地图' }])
  assert.equal(wrongTarget.outcome.code, 'MAP_TARGET_MISMATCH')
  assert.deepEqual(wrongTarget.events, ['alchemy'])
  assert.equal(runScenario(config(), [{ ...good, category: '蓝图' }]).outcome.qualified, true)
})

test('初始扫描跳过非目标，通货后读到非目标则停止', () => {
  const reader = block('def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
  const script = `import json\n${block('def rolling_target_label():', 'def completed_map_result(')}\n${reader}\nmap_config = {"targetKind": "heist"}\nis_running = True\ndef read_and_parse(*args, **kwargs): return "request"\ndef wait_for_parse_result(request): return {"category": "地图"}\ninitial = read_current_rolling_target(0, 0, attempts=1, empty_on_copy_failure=True)\nafter = read_current_rolling_target(0, 0, attempts=1)\nprint(json.dumps({"initial": initial, "after": after}))`
  const result = spawnSync(pythonPath, ['-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const outcome = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(outcome.initial.skip, true)
  assert.ok(outcome.after.error)
})

test('契约蓝图 JavaScript 与 Python 条件结果一致', () => {
  const item = parseItemInfo(clipboard())
  const cases = [config(), enable(config(), 'rarity', 20), enable(config(), 'rarity', 21), enable(config(), 'timeBeforeLockdown', 15, 'optionalStats')]
  const white = config(); white.match.whitelist = ['冰霜']; cases.push(white)
  const conflict = enable(enable(config(), 'rarity', 15), 'rarity', 21, 'optionalStats'); cases.push(conflict)
  for (const c of cases) {
    const script = `import json\n${block('def check_map_base(', 'if __name__ == "__main__":')}\nmap_config = json.loads(${JSON.stringify(JSON.stringify(c))})\nitem = json.loads(${JSON.stringify(JSON.stringify(item))})\nprint(json.dumps(check_map_requirements(item)))`
    const result = spawnSync(pythonPath, ['-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)), matchMapRequirements(item, c).isMatch)
  }
})

test('混合背包从恢复格继续，跳过其他类别且只统计契约蓝图', () => {
  const script = `import json, types
${block('def rolling_item_level_label(', 'def completed_map_result(')}
${block('def start_map_rolling():', 'def process_single_map(')}
events = []
grid_config = {"rows": 5, "cols": 1, "emptySlotThreshold": 1}
map_config = {"targetKind": "heist"}
recovery_config = {"targetKind": "heist", "col": 0, "row": 1, "processedCount": 2, "qualifiedCount": 1}
fatal_error_reason = None
GetClipboardSequenceNumber = None
keyboard = types.SimpleNamespace(GlobalHotKeys=lambda _: types.SimpleNamespace(start=lambda: None))
time = types.SimpleNamespace(sleep=lambda _: None)
def is_game_foreground(): return True
def select_currency_stash_tab(_): return True
def preflight_required_currencies(): return True
def move_mouse(x, y): events.append(["move", x, y]); return True
def get_slot_position(col, row): return col, row
items = [{"skip": True, "category": "地图"}, {"category": "契约", "areaLevel": 83}, {"category": "蓝图", "areaLevel": 83}, {"empty": True}]
def read_current_rolling_target(*args, **kwargs): return items.pop(0)
def process_single_map(item, x, y): events.append(["process", item["category"]]); return {"qualified": True}
def count_affix_stats(item): return {}, {}
def update_map_stats(*args): events.append(["stats", *args])
def update_map_recovery_checkpoint(*args): events.append(["checkpoint", *args])
def release_all_keys(): pass
def play_success_sound(): pass
start_map_rolling()
print(json.dumps(events, ensure_ascii=False))`
  const result = spawnSync(pythonPath, ['-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const events = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.deepEqual(events.filter(e => e[0] === 'process'), [['process', '契约'], ['process', '蓝图']])
  assert.deepEqual(events.find(e => e[0] === 'move'), ['move', 0, 1])
  assert.deepEqual(events.filter(e => e[0] === 'stats').at(-1).slice(1, 3), [4, 3])
})

test('国服实物蓝图：52/31/20/20/20，四条词缀与固定说明隔离', () => {
  const text = readFileSync(new URL('./fixtures/heistBlueprintCn.txt', import.meta.url), 'utf8')
  for (const input of [text, text.replace(/^## /gm, '').replace(/^-{3,}$/gm, '--------')]) {
    const item = parseItemInfo(input)
    assert.equal(item.name, '暮色 经书')
    assert.equal(item.baseName, '蓝图：珍宝之地')
    assert.equal(item.areaLevel, 83)
    assert.equal(item.level, 85)
    assert.equal(item.isQuestItem, false)
    assert.deepEqual(item.heistStats, { quantity: 52, rarity: 31, alertLevelReduction: 20, timeBeforeLockdown: 20, maximumAliveReinforcements: 20 })
    assert.deepEqual(item.explicitMods, ['稀有怪物的数量增加22%', '怪物的技能附加 2 次连锁弹射', '怪物生命总增 40%', '区域内有腐化地面'])
    const c = config()
    for (const [key, value] of Object.entries(item.heistStats)) enable(c, key, value)
    assert.equal(matchMapRequirements(item, c).isMatch, true)
    assert.equal(runScenario(c, [item]).outcome.qualified, true)
    c.match.blacklist = ['连锁弹射']
    assert.equal(matchMapRequirements(item, c).reason, 'blacklist')
  }
  const metadataOnly = parseItemInfo(text.replace(/\{ 前缀属性[\s\S]*?--------/, '--------'))
  assert.deepEqual(metadataOnly.explicitMods, [])
})
})()

// === Merged from internationalMapCategoriesRuntime.test.js ===
await (async () => {
  const test = _m3_test
  const assert = _m3_assert
  const readFileSync = _m3_readFileSync
  const spawnSync = _m3_spawnSync
  const buildMapRollingRuntimeConfig = _m3_buildMapRollingRuntimeConfig
  const LocalizationRuntime = _m3_LocalizationRuntime
  const pythonPath = _m3_pythonPath
  const fileURLToPath = _m1_fileURLToPath
const templatePath=fileURLToPath(new URL('../src/assets/scripts/map_rolling_template.py',import.meta.url))
const snapshot=()=>new LocalizationRuntime({serverId:'international'}).snapshot()
const categories=['Maps (Low)','Maps (Mid)','Maps (Top)','Maps (Uber)']
const item=(category,extra={})=>({category,mapTier:17,quality:20,rarity:'普通',good:false,explicitMods:[],...extra})

// Load the fixed production template and apply JSON runtime config in memory.
// Every input boundary is replaced in memory, so the module never creates an OS controller.
function replay(method,cases,localizationSnapshot=snapshot()) {
  const runtimeConfig=buildMapRollingRuntimeConfig({serverId:'international',localizationSnapshot,globalShortcuts:{end:'F12'},currencyPositions:{wisdom:{x:1,y:1},scouring:{x:2,y:2},alchemy:{x:3,y:3},chaos:{x:4,y:4}},filePaths:{},mapConfig:{targetKind:'atlas',method,autoStash:true,vaal:{enabled:false},exalted:{enabled:false},match:{mandatoryStats:{},optionalStats:{}}}})
  const code=`import importlib.util,json,sys,types
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('map_tpl',${JSON.stringify(templatePath)})
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
results=[]
for case in json.loads(${JSON.stringify(JSON.stringify(cases))}):
    events=[]
    state=dict(case['item'])
    def apply(currency,x,y):
        events.append(currency)
        if case.get('readError'): return {'error':'unconfirmed'}
        if currency=='wisdom': state['isUnidentified']=False
        elif currency=='scouring': state.update(rarity='普通',good=False)
        else: state.update(rarity='稀有',good=True)
        return dict(state)
    mod.is_running=True
    mod.fatal_error_reason=''
    mod.apply_currency=None
    mod.apply_currency_and_read=apply
    mod.stash_item=lambda x,y:events.append('stash')
    mod.check_map_base=lambda value:value.get('good',False)
    mod.check_map_mods=lambda value:value.get('good',False)
    outcome=mod.process_single_map(dict(state),10,20)
    mod.read_and_parse=lambda *args,**kwargs:'request'
    mod.wait_for_parse_result=lambda request:dict(state)
    batch=mod.read_current_rolling_target(10,20,attempts=1)
    header=mod.copied_item_header('物品種類: '+str(state['category'])+'\\n稀有度: 稀有\\nKnown Map\\n--------')
    results.append({'outcome':outcome,'events':events,'batchAccepted':not bool(batch.get('error')),'copiedName':mod.detected_item_name(header)})
clipboard={'sequence':1,'currency':None,'failure':None}
def move(x,y):
    clipboard['currency']=next(currency for currency,position in mod.currency_positions.items() if position=={'x':x,'y':y})
    return True
def copy(*args,**kwargs):
    clipboard['sequence']+=1
    name=mod.currency_expected_names[clipboard['currency']]
    if isinstance(name,list): name=name[0]
    return '物品種類: 可堆疊通貨\\n稀有度: 通貨\\n'+name+'[1c]\\n--------'
def fail(currency,reason,actual='',failure_code='CONFIGURATION_MISSING'):
    clipboard['failure']=failure_code
    return False
mod.verified_currency_types=set()
mod.GetClipboardSequenceNumber=lambda:clipboard['sequence']
mod.move_mouse=move
mod.pyperclip=types.SimpleNamespace(paste=lambda:'')
mod.send_copy_command=copy
mod.fail_currency_preflight=fail
preflight=mod.preflight_required_currencies()
def wrong_copy(*args,**kwargs):
    clipboard['sequence']+=1
    return 'Item Class: Maps (Uber)\\nRarity: Normal\\nKnown Map\\n--------'
mod.send_copy_command=wrong_copy
wrong_preflight=mod.preflight_required_currencies()
print(json.dumps({'results':results,'requiredCurrencies':mod.required_currency_types,'preflight':preflight,'wrongPreflight':wrong_preflight,'wrongCode':clipboard['failure']},ensure_ascii=False))`
  const result=spawnSync(pythonPath,['-'],{input:code,encoding:'utf8',env:{...process.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'}})
  assert.equal(result.status,0,result.stderr)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

test('真实生成脚本四类地图按实际稀有度走统一点金/混沌策略，不因17阶跳过',()=>{
  for(const method of ['alchemy','chaos']) {
    const cases=categories.flatMap(category=>[
      {item:item(category)},
      {item:item(category,{rarity:'魔法'})},
      {item:item(category,{rarity:'稀有'})},
      {item:item(category,{rarity:'稀有',good:true})}
    ])
    const result=replay(method,cases)
    assert.equal(result.preflight,true)
    assert.equal(result.wrongPreflight,false)
    assert.equal(result.wrongCode,'CURRENCY_TYPE_MISMATCH')
    assert.deepEqual(result.requiredCurrencies,method==='alchemy'?['wisdom','scouring','alchemy']:['wisdom','scouring','alchemy','chaos'])
    result.results.forEach((value,index)=>{
      const expected= index%4===0?['alchemy','stash']:index%4===1?['scouring','alchemy','stash']:index%4===2?(method==='alchemy'?['scouring','alchemy','stash']:['chaos','stash']):['stash']
      assert.deepEqual(value.events,expected,`${method}/${cases[index].item.category}/${index%4}`)
      assert.equal(value.outcome.qualified,true)
      assert.equal(value.batchAccepted,true)
      assert.equal(value.copiedName,'Known Map')
    })
  }
})

test('四类中英文简繁snapshot别名用于批量识别，未知类别和安全状态仍阻止制作',()=>{
  const current=snapshot()
  const aliases=Object.entries(current.structureAliases).filter(([,canonical])=>canonical==='Maps').map(([alias])=>alias)
  assert.ok(categories.every(category=>aliases.includes(category)),'共享四类结构别名已注入生成快照')
  assert.ok(aliases.some(alias=>alias.includes('地图') && alias.includes('Low')))
  assert.ok(aliases.some(alias=>alias.includes('地圖') && alias.includes('Uber')))
  const normal=replay('alchemy',aliases.map(category=>({item:item(category)})),current)
  assert.ok(normal.results.every(value=>value.outcome.qualified && value.batchAccepted))
  const states=[{category:'Maps (Unknown)'},{category:'Body Armours'},{isQuestItem:true},{isLegendary:true},{isUnmodifiable:true},{isCorrupted:true},{isCorrupted:true,good:true}]
  const guarded=replay('alchemy',states.map(extra=>({item:item('Maps (Uber)',extra)})))
  guarded.results.forEach(value=>assert.deepEqual(value.events,value.outcome.qualified?['stash']:[]))
  assert.equal(guarded.results[0].outcome.code,'MAP_TARGET_MISMATCH')
  assert.equal(guarded.results[1].outcome.code,'MAP_TARGET_MISMATCH')
  const failed=replay('alchemy',[{item:item('Maps (Uber)'),readError:true}]).results[0]
  assert.equal(failed.outcome.code,'MAP_REREAD_FAILED')
  assert.deepEqual(failed.events,['alchemy'])
})

test('无汉化快照四类英文也可制作，统一类别不按地图阶级或品质分流',()=>{
  const cases=categories.flatMap(category=>[0,1,16,17,20].map(mapTier=>({item:item(category,{mapTier,quality:mapTier})})))
  const values=replay('alchemy',cases,{}).results
  assert.ok(values.every(value=>value.outcome.qualified && value.batchAccepted))
  values.forEach(value=>assert.deepEqual(value.events,['alchemy','stash']))
})

test('国际服加载与导入地图及契约预设时保留中文黑白名单词缀，不自动转为英文', () => {
  const probe = `
    import assert from 'node:assert/strict'
    import { createPinia, setActivePinia } from 'pinia'
    import { serverContext } from './shared/serverMode.js'
    const storageMap = new Map()
    globalThis.localStorage = {
      getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
      setItem: (key, value) => { storageMap.set(key, String(value)) },
      removeItem: key => { storageMap.delete(key) }
    }
    globalThis.window = { electronAPI: { serverContext: serverContext('international') } }
    const { createDefaultMapConfig, createDefaultHeistConfig } = await import('./src/utils/mapPresetMigration.js')
    const { usePresetStore } = await import('./src/stores/preset.js')
    const { planPresetImport } = await import('./src/domains/settings/configTransfer/presets.js')

    const mapCfg = createDefaultMapConfig()
    mapCfg.match.blacklist = ['稀有怪物有无常之核', '避免元素异常状态']
    mapCfg.match.whitelist = ['被怪物击中时中毒']
    const heistCfg = createDefaultHeistConfig()
    heistCfg.match.blacklist = ['被怪物击中时中毒']
    heistCfg.match.whitelist = ['避免元素异常状态']
    localStorage.setItem('mapPresets', JSON.stringify([{ id: 'default', name: '默认预设', map: mapCfg }]))
    localStorage.setItem('heistPresets', JSON.stringify([{ id: 'default', name: '默认预设', heist: heistCfg }]))

    setActivePinia(createPinia())
    const store = usePresetStore()
    assert.deepEqual(store.currentMapPreset.map.match.blacklist, ['稀有怪物有无常之核', '避免元素异常状态'])
    assert.deepEqual(store.currentMapPreset.map.match.whitelist, ['被怪物击中时中毒'])
    assert.deepEqual(store.currentHeistPreset.heist.match.blacklist, ['被怪物击中时中毒'])
    assert.deepEqual(store.currentHeistPreset.heist.match.whitelist, ['避免元素异常状态'])

    store.loadPresets()
    assert.deepEqual(store.currentMapPreset.map.match.blacklist, ['稀有怪物有无常之核', '避免元素异常状态'])
    assert.deepEqual(store.currentMapPreset.map.match.whitelist, ['被怪物击中时中毒'])
    assert.deepEqual(store.currentHeistPreset.heist.match.blacklist, ['被怪物击中时中毒'])
    assert.deepEqual(store.currentHeistPreset.heist.match.whitelist, ['避免元素异常状态'])

    const importedMap = planPresetImport('preset.map', { items: [{ recordKey: 'm1', name: '中文地图预设', data: mapCfg }] }, [])
    assert.deepEqual(importedMap.imported[0].map.match.blacklist, ['稀有怪物有无常之核', '避免元素异常状态'])
    assert.deepEqual(importedMap.imported[0].map.match.whitelist, ['被怪物击中时中毒'])
    const importedHeist = planPresetImport('preset.heist', { items: [{ recordKey: 'h1', name: '中文蓝图预设', data: heistCfg }] }, [])
    assert.deepEqual(importedHeist.imported[0].heist.match.blacklist, ['被怪物击中时中毒'])
    assert.deepEqual(importedHeist.imported[0].heist.match.whitelist, ['避免元素异常状态'])
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('国际服保留中文黑白名单时 Python 地图制作脚本可匹配英文词缀并保留中文统计键名', () => {
  const runtimeConfig = buildMapRollingRuntimeConfig({
    serverId: 'international',
    localizationSnapshot: {},
    globalShortcuts: { end: 'F12' },
    currencyPositions: { wisdom: { x: 1, y: 1 }, scouring: { x: 2, y: 2 }, alchemy: { x: 3, y: 3 }, chaos: { x: 4, y: 4 } },
    filePaths: {},
    mapConfig: {
      targetKind: 'atlas',
      method: 'alchemy',
      autoStash: true,
      vaal: { enabled: false },
      exalted: { enabled: false },
      match: {
        blacklist: ['稀有怪物有无常之核'],
        whitelist: ['避免元素异常状态'],
        mandatoryStats: {},
        optionalStats: {}
      }
    }
  })
  const code = `import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('map_tpl', ${JSON.stringify(templatePath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
black_item = {'explicitMods': ['Rare Monsters have Volatile Cores']}
white_item = {'explicitMods': ['Monsters have 50% chance to Avoid Elemental Ailments']}
black_ok = mod.check_map_mods(black_item)
white_ok = mod.check_map_mods(white_item)
black_stats, _ = mod.count_affix_stats(black_item)
_, white_stats = mod.count_affix_stats(white_item)
print(json.dumps({'black_ok': black_ok, 'white_ok': white_ok, 'black_stats': black_stats, 'white_stats': white_stats}, ensure_ascii=False))`
  const result = spawnSync(pythonPath, ['-'], {
    input: code,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' }
  })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.black_ok, false)
  assert.equal(parsed.white_ok, true)
  assert.deepEqual(parsed.black_stats, { '稀有怪物有无常之核': 1 })
  assert.deepEqual(parsed.white_stats, { '避免元素异常状态': 1 })
})
})()

// === Merged from internationalMapLocalizationVariants.test.js ===
await (async () => {
  const test = _m4_test
  const assert = _m4_assert
  const readFileSync = _m4_readFileSync
  const spawnSync = _m4_spawnSync
  const createLocalizationDictionary = _m4_createLocalizationDictionary
  const statVariantApplies = _m4_statVariantApplies
  const LocalizationRuntime = _m4_LocalizationRuntime
  const matchMapRequirements = _m4_matchMapRequirements
  const mapStatVariants = _m4_mapStatVariants
  const pythonPath = _m4_pythonPath
const dictionary = createLocalizationDictionary(mapStatVariants)
const map = mod => `Item Class: Maps\nRarity: Rare\nDoom Domain\nFortress Map\n--------\nMap Tier: 17\nAtlas Drops: +140%\n--------\nItem Level: 84\n--------\n{ Prefix Modifier "Fixture" (Tier: 1) }\n${mod}`
const blacklist = term => ({ targetKind: 'atlas', match: { blacklist: [term] } })

test('真实地图同stat单复数按条件和variant顺序选择，不再把合法汉化词缀当歧义', () => {
  for (const number of [1, 2, 0, -2]) {
    const suffix = number === 1 ? '' : 's'
    for (const input of [`每个稀有怪物额外具有 ${number} 个词缀`, `每個稀有怪物有 ${number} 個額外詞綴`]) {
      assert.equal(dictionary.toEnglish(input, { strict: true }), `Rare Monsters each have ${number} additional Modifier${suffix}`)
    }
    assert.equal(dictionary.toEnglish(`怪物击中时施加 ${number} 缓速藤蔓`, { strict: true }), `Monsters inflict ${number} Grasping Vine${suffix} on Hit`)
  }
  // Input order cannot replace the game's recorded variant order.
  assert.equal(createLocalizationDictionary([...mapStatVariants].reverse()).toEnglish('每个稀有怪物额外具有 1 个词缀'), 'Rare Monsters each have 1 additional Modifier')
})

test('具体数量别名执行相同条件，抽象别名仅在相同可信单复数模板族内兼容', () => {
  assert.ok(dictionary.aliasesFor('Rare Monsters each have 1 additional Modifier').includes('每个稀有怪物额外具有 1 个词缀'))
  assert.ok(dictionary.aliasesFor('Rare Monsters each have 1 additional Modifier').includes('Rare Monsters each have # additional Modifiers'))
  assert.ok(dictionary.aliasesFor('Rare Monsters each have # additional Modifiers').includes('每个稀有怪物额外具有 # 个词缀'))
  assert.deepEqual(dictionary.aliasesFor('Rare Monsters each have 1 additional Modifiers'), ['Rare Monsters each have 1 additional Modifiers'])
  assert.deepEqual(dictionary.aliasesFor('Rare Monsters each have 2 additional Modifier'), ['Rare Monsters each have 2 additional Modifier'])
  assert.equal(dictionary.aliasesFor('20% increased Attack Speed').some(alias => alias.includes('reduced Attack Speed')), false)
})

test('反伤和数量1/2黑名单在真实JS解析及未修改Python alias循环中一致，固定数字不串', () => {
  const runtime = new LocalizationRuntime({ serverId: 'international', entries: () => mapStatVariants, revision: () => 'fixture' })
  const items = [1, 2].map(number => runtime.parseItem(map(`每个稀有怪物额外具有 ${number} 个词缀`), 'fixture'))
  const reflection = runtime.parseItem(map('怪物会反射 18% 物理伤害'), 'fixture')
  for (const item of items) assert.equal(matchMapRequirements(item, blacklist('Rare Monsters each have # additional Modifiers')).reason, 'blacklist')
  assert.equal(matchMapRequirements(items[0], blacklist('Rare Monsters each have 2 additional Modifiers')).isMatch, true)
  assert.equal(matchMapRequirements(items[1], blacklist('Rare Monsters each have 1 additional Modifier')).isMatch, true)
  assert.equal(matchMapRequirements(items[0], blacklist('Rare Monsters each have 1 additional Modifier')).reason, 'blacklist')
  assert.equal(matchMapRequirements(reflection, blacklist('Monsters reflect #% of Physical Damage')).reason, 'blacklist')
  const template = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
  const helpers = template.slice(template.indexOf('def map_term_matches('), template.indexOf('def check_map_requirements('))
  const script = `import json,sys\n${helpers}\nitems=json.load(sys.stdin)\nmap_config={'match':{'blacklist':['Rare Monsters each have # additional Modifiers'],'whitelist':[]}}\nresults=[check_map_mods(item) for item in items]\nmap_config['match']['blacklist']=['Rare Monsters each have 2 additional Modifiers']\nresults.append(check_map_mods(items[0]))\nprint(json.dumps(results))`
  const result = spawnSync(pythonPath, ['-c', script], { input: JSON.stringify(items), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout.trim()), [false, false, true])
})

test('正负数handler、区间、!0和详细范围严格约束已适用模板', () => {
  assert.equal(dictionary.toEnglish('攻击速度加快 20%'), '20% increased Attack Speed')
  assert.equal(dictionary.toEnglish('攻击速度减慢 20%'), '20% reduced Attack Speed')
  for (const input of ['攻击速度加快 0%', '攻击速度加快 -20%', '攻击速度减慢 0%', '攻击速度减慢 -20%']) {
    assert.throws(() => dictionary.toEnglish(input, { strict: true }), /未匹配/)
  }
  assert.equal(dictionary.toEnglish('攻击速度加快 90（80—99）%'), '90(80—99)% increased Attack Speed')
  assert.equal(dictionary.toEnglish('攻击速度加快 79（80—99）%'), '79(80—99)% increased Attack Speed')
  assert.throws(() => dictionary.toEnglish('攻击速度加快 0（80—99）%', { strict: true }), /未匹配/)
  const range = structuredClone(mapStatVariants[0])
  range.stats.variants = [{ condition: '2|5', handlers: '', placeholders: ['{0}'] }]
  for (const number of [2, 5]) assert.equal(statVariantApplies(range, new Map([['0', String(number)]])), true)
  for (const number of [-2, 0, 1, 6]) assert.equal(statVariantApplies(range, new Map([['0', String(number)]])), false)
  range.stats.variants[0].condition = '!0'
  assert.equal(statVariantApplies(range, new Map([['0', '0']])), false)
  assert.equal(statVariantApplies(range, new Map([['0', '-2']])), true)
  const dualHashNegate = {
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'spell_damage_+%_per_10_int',
    field: 'variant:1',
    en: '{0}% reduced Spell Damage per 10 Intelligence',
    cn: '每 10 点智慧会使法术伤害降低 {0}%',
    tw: '每 10 智慧減少 {0}% 法術傷害',
    stats: {
      ids: ['spell_damage_+%_per_10_int'],
      variants: [
        { condition: '#', handlers: '', placeholders: ['%', '{0}'] },
        { condition: '#', handlers: 'negate 1', placeholders: ['%', '{0}'] }
      ]
    }
  }
  assert.equal(statVariantApplies(dualHashNegate), true)
  assert.equal(statVariantApplies(dualHashNegate, new Map([['0', '10']])), true)
  const markupSibling = {
    kind: 'stat',
    table: 'metadata/statdescriptions/necropolis_stat_descriptions.csd',
    id: 'necropolis_can_roll_exclusive_mods',
    field: 'variant:1',
    en: 'Armour can roll Haunted Modifiers',
    cn: '护甲可以选取纠缠词缀',
    stats: {
      ids: ['necropolis_can_roll_exclusive_mods'],
      variants: [
        { condition: '#', handlers: 'markup', placeholders: [] },
        { condition: '#', handlers: '', placeholders: [] }
      ]
    }
  }
  assert.equal(statVariantApplies(markupSibling), true)
})

test('不把不同stat、不同handler或未支持元数据的真实歧义伪装成单复数同义', () => {
  const different = structuredClone(mapStatVariants[1])
  different.id = 'different-source-stat'
  different.en = 'Other Monsters have {0} additional Modifiers'
  different.sourceHash = undefined
  assert.throws(() => createLocalizationDictionary([...mapStatVariants, different]).toEnglish('每个稀有怪物额外具有 2 个词缀'), error => error.code === 'LOCALIZATION_AMBIGUOUS')
  const unknown = structuredClone(mapStatVariants.slice(0, 2))
  for (const entry of unknown) entry.stats.variants.forEach(variant => { variant.handlers = 'unrecognised_handler 1' })
  assert.throws(() => createLocalizationDictionary(unknown).toEnglish('每个稀有怪物额外具有 2 个词缀'), error => error.code === 'LOCALIZATION_AMBIGUOUS')
})
})()

// === Merged from mapExaltedFinishing.test.js ===
await (async () => {
  const test = _m5_test
  const assert = _m5_assert
  const readFileSync = _m5_readFileSync
  const spawnSync = _m5_spawnSync
  const pythonPath = _m5_pythonPath
const template = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
const view = readFileSync(new URL('../src/domains/map/MapView.vue', import.meta.url), 'utf8')

function block(start, end) {
  const from = template.indexOf(start)
  const to = template.indexOf(end, from)
  assert.ok(from >= 0 && to > from, `${start} -> ${end}`)
  return template.slice(from, to)
}

function runPython(source) {
  const result = spawnSync(pythonPath, ['-'], {
    input: source,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr || String(result.error || ''))
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

const affixCounter = `
def _explicit_affix_count(result):
    if not isinstance(result, dict) or result.get("affixFormatUnsupported"):
        return None
    detailed = result.get("detailedMods")
    if isinstance(detailed, list) and detailed:
        return sum(1 for modifier in detailed if isinstance(modifier, dict) and modifier.get("type") in ("prefix", "suffix"))
    explicit = result.get("explicitMods")
    if isinstance(explicit, list) and len(explicit) == 0:
        return 0
    return None
`

test('顶部配置栏崇高石位于瓦尔左侧、带问号说明与双模式，并提供黑白名单优先级切换', () => {
  const header = readFileSync(new URL('../src/domains/map/components/MapRollingHeader.vue', import.meta.url), 'utf8')
  const exalted = header.indexOf('profile.exalted?.enabled')
  const vaal = header.indexOf('profile.vaal?.enabled')
  const stash = header.indexOf('profile.autoStash')
  assert.ok(exalted >= 0 && exalted < vaal && vaal < stash)
  assert.match(header, /crafting-currency\/exalted\.png/)
  assert.match(header, /达标后补满/)
  assert.match(header, /补满冲基底/)
  assert.match(header, /黑白名单优先级/)
  assert.match(header, /白名单优先/)
  assert.match(header, /黑名单优先/)
})

test('六词缀门禁覆盖 4→5→6、5→6、已有六词缀和安全失败', () => {
  const helper = block('def fill_rare_map_affixes(', 'def process_single_map(')
  const result = runPython(`
import json
${affixCounter}
${helper}
is_running = True
map_config = {"exalted": {"enabled": True}}
events = []
state = [None]

def item(count):
    return {
        "category": "地图", "rarity": "稀有", "explicitMods": [f"词缀{i}" for i in range(count)],
        "detailedMods": [{"type": "prefix" if i % 2 == 0 else "suffix"} for i in range(count)]
    }

def apply_currency_and_read(currency, _x, _y):
    before = state[0]
    events.append([currency, _explicit_affix_count(before)])
    if globals().get("fail_next"):
        return {"error": "结果未确认", "code": "TRANSITION_UNCONFIRMED"}
    count = _explicit_affix_count(before)
    state[0] = {**before, "explicitMods": before["explicitMods"] + [f"词缀{count}"], "detailedMods": before["detailedMods"] + [{"type": "suffix"}]}
    return state[0]

def run(count):
    start = len(events)
    state[0] = item(count)
    outcome = fill_rare_map_affixes(state[0], 10, 20)
    return {"outcome": outcome, "events": events[start:]}

four = run(4)
five = run(5)
six = run(6)
missing = fill_rare_map_affixes({"rarity": "稀有", "explicitMods": ["无法归组"], "detailedMods": []}, 10, 20)
fail_next = True
failed = run(4)
print(json.dumps({"four": four, "five": five, "six": six, "missing": missing, "failed": failed}, ensure_ascii=False))
`)

  assert.deepEqual(result.four.events, [['exalted', 4], ['exalted', 5]])
  assert.equal(result.four.outcome.result.detailedMods.length, 6)
  assert.deepEqual(result.five.events, [['exalted', 5]])
  assert.deepEqual(result.six.events, [])
  assert.equal(result.missing.ok, false)
  assert.equal(result.missing.code, 'MAP_EXALTED_AFFIX_COUNT_UNAVAILABLE')
  assert.deepEqual(result.failed.events, [['exalted', 4]])
  assert.equal(result.failed.outcome.ok, false)
  assert.equal(result.failed.outcome.code, 'TRANSITION_UNCONFIRMED')
})

test('每颗崇高石后严格确认稀有度和显式词缀递增，异常时不再使用下一颗', () => {
  const helper = block('def fill_rare_map_affixes(', 'def process_single_map(')
  const result = runPython(`
import json
${affixCounter}
${helper}
is_running = True
map_config = {"exalted": {"enabled": True}}
events = []
mode = "normal"

def item(count, rarity="稀有", detailed=True):
    return {
        "rarity": rarity,
        "explicitMods": [f"词缀{i}" for i in range(count)],
        "detailedMods": ([{"type": "prefix" if i % 2 == 0 else "suffix"} for i in range(count)] if detailed else [])
    }

def apply_currency_and_read(currency, _x, _y):
    before = current_state[0]
    events.append([currency, _explicit_affix_count(before)])
    count = _explicit_affix_count(before)
    if mode == "unchanged": return before
    if mode == "rarity": return item(count + 1, "魔法")
    if mode == "missing": return {"rarity": "稀有", "explicitMods": ["无法归组"], "detailedMods": []}
    if mode == "overflow": return item(7)
    current_state[0] = item(count + 1)
    return current_state[0]

def run(case, start=4):
    global mode, events
    mode = case
    events = []
    current_state[0] = item(start)
    outcome = fill_rare_map_affixes(current_state[0], 10, 20)
    return {"outcome": outcome, "events": list(events)}

current_state = [None]
normal = run("normal")
unchanged = run("unchanged")
rarity = run("rarity")
missing = run("missing")
overflow = run("overflow")
invalid_start = run("normal", 7)
print(json.dumps({
    "normal": normal, "unchanged": unchanged, "rarity": rarity,
    "missing": missing, "overflow": overflow, "invalidStart": invalid_start
}, ensure_ascii=False))
`)

  assert.deepEqual(result.normal.events, [['exalted', 4], ['exalted', 5]])
  assert.equal(result.normal.outcome.ok, true)

  for (const [key, code] of [
    ['unchanged', 'MAP_EXALTED_AFFIX_COUNT_NOT_INCREASED'],
    ['rarity', 'MAP_EXALTED_RARITY_CHANGED'],
    ['missing', 'MAP_EXALTED_AFFIX_COUNT_UNAVAILABLE'],
    ['overflow', 'MAP_EXALTED_AFFIX_COUNT_INVALID']
  ]) {
    assert.deepEqual(result[key].events, [['exalted', 4]], key)
    assert.equal(result[key].outcome.ok, false, key)
    assert.equal(result[key].outcome.code, code, key)
  }

  assert.deepEqual(result.invalidStart.events, [])
  assert.equal(result.invalidStart.outcome.ok, false)
  assert.equal(result.invalidStart.outcome.code, 'MAP_EXALTED_AFFIX_COUNT_INVALID')
})

test('崇高石返回 unchanged 时先退避复读恢复，仍未变化报词缀未增加而非误报稀有度变化，且破碎占槽词缀不重复点崇高', () => {
  const helper = block('def _explicit_affix_count(', 'def process_single_map(')
  const result = runPython(`
import json
${helper}
is_running = True
map_config = {"exalted": {"enabled": True}}
STALE_COPY_BACKOFF_SECONDS = 0
bumped = []
def record_stale_copy_recheck_update(): bumped.append(True)

def item(count, extra_fractured=False):
    mods = [{"type": "prefix" if i % 2 == 0 else "suffix", "affixType": "prefix" if i % 2 == 0 else "suffix"} for i in range(count)]
    if extra_fractured:
        mods.append({"type": "fractured", "affixType": "suffix"})
    return {
        "rarity": "稀有",
        "explicitMods": [f"词缀{i}" for i in range(len(mods))],
        "detailedMods": [m for m in mods if m["type"] in ("prefix", "suffix")],
        "modifiers": mods
    }

# 1. 5 条普通 + 1 条破碎 = 已满 6 词，绝不点崇高
calls = []
def apply_currency_and_read(currency, _x, _y):
    calls.append(currency)
    return {"unchanged": True}
fractured_six = fill_rare_map_affixes(item(5, extra_fractured=True), 10, 20)
fractured_calls = list(calls)

# 2. 崇高返回 unchanged，但复读确认已经变成 6 词 → 无缝成功，且复读透传 currencies_to_verify=('exalted',)
calls = []
recheck_kwargs = []
recheck_target = [item(6)]
def read_current_rolling_target(_x, _y, **kwargs):
    recheck_kwargs.append(kwargs)
    return recheck_target[0]
recovered = fill_rare_map_affixes(item(5), 10, 20)

# 3. 崇高返回 unchanged 且复读依然 unchanged → 报 MAP_EXALTED_AFFIX_COUNT_NOT_INCREASED 而非 MAP_EXALTED_RARITY_CHANGED
recheck_target[0] = {"unchanged": True}
still_unchanged = fill_rare_map_affixes(item(5), 10, 20)

# 4. 崇高返回 unchanged 且复读明确失败（如剪贴板占用 / 移鼠失败 / 崇高耗尽）→ 精准透传细分子码，不吞成裸 MAP_EXALTED_READ_FAILED
recheck_target[0] = {"error": "复制当前目标失败（系统剪贴板持续被其他软件占用）", "errorCode": "CLIPBOARD_LOCKED"}
recheck_locked = fill_rare_map_affixes(item(5), 10, 20)

recheck_target[0] = {"error": "崇高石已用完", "errorCode": "CURRENCY_DEPLETED"}
recheck_depleted = fill_rare_map_affixes(item(5), 10, 20)

print(json.dumps({
    "fracturedSix": fractured_six,
    "fracturedCalls": fractured_calls,
    "recovered": recovered,
    "stillUnchanged": still_unchanged,
    "recheckLocked": recheck_locked,
    "recheckDepleted": recheck_depleted,
    "recheckVerifyArgs": [list(kw.get("currencies_to_verify") or []) for kw in recheck_kwargs],
    "bumpedCount": len(bumped)
}, ensure_ascii=False))
`)

  assert.equal(result.fracturedSix.ok, true)
  assert.deepEqual(result.fracturedCalls, [])
  assert.equal(result.recovered.ok, true)
  assert.equal(result.recovered.result.detailedMods.length, 6)
  assert.equal(result.stillUnchanged.ok, false)
  assert.equal(result.stillUnchanged.code, 'MAP_EXALTED_AFFIX_COUNT_NOT_INCREASED')
  assert.equal(result.recheckLocked.ok, false)
  assert.equal(result.recheckLocked.code, 'CLIPBOARD_LOCKED')
  assert.equal(result.recheckDepleted.ok, false)
  assert.equal(result.recheckDepleted.code, 'CURRENCY_DEPLETED')
  assert.equal(result.recheckVerifyArgs.length >= 4, true)
  assert.equal(result.recheckVerifyArgs.every(arr => arr.length === 1 && arr[0] === 'exalted'), true)
  assert.ok(result.bumpedCount >= 2)
})

test('洗图速度优化：光标已在目标格时跳过冗余移动空等，点金重铸流水线跳过中间白图读取并重叠等待', () => {
  const moveBlock = block('def move_mouse(', 'def click_mouse(')
  const processBlock = block('def _explicit_affix_count(', 'def read_and_parse(')
  const modHelpers = block('def map_term_matches(', 'def count_affix_stats(')
  const result = runPython(`
import json, types
sleeps = []
time = types.SimpleNamespace(sleep=lambda s: sleeps.append(round(float(s), 4)))
use_windows_api = True
dpi_scale_factor = 1.0
mouse_move_delay = 0.04
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01
POST_CURRENCY_SETTLE_MIN_SECONDS = 0.08
cursor = [100, 200]
set_calls = []
def require_game_foreground(): return True
def get_cursor_pos_windows_api(): return tuple(cursor)
def set_cursor_pos_windows_api(x, y):
    set_calls.append((x, y))
    cursor[0], cursor[1] = x, y
    return True
${moveBlock}
# 1. 已在目标 2px 内跳过移动与 sleep；偏离目标正常移动并等待
ok_same = move_mouse(101, 199)
same_sleeps = list(sleeps)
same_sets = list(set_calls)
ok_far = move_mouse(300, 400)
far_sleeps = list(sleeps)
far_sets = list(set_calls)

# 2. 点金模式重铸+点金流水线：仅触发一次 read_current_rolling_target，仅重叠点金右键前的单程移鼠并保留重铸帧结算底线
${processBlock}
${modHelpers}
is_running = True
events = []
sleeps.clear()
map_config = {"targetKind": "atlas", "method": "alchemy", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": False}, "match": {}}
state = [{"category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16, "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False, "explicitMods": [], "good": False}]
def item_matches_rolling_target(_i): return True
def rolling_target_label(): return "地图"
def rolling_item_level_label(_i): return "T16"
def completed_map_result(qualified=False): return {"status": "completed", "qualified": bool(qualified)}
def failed_map_result(reason, code="ERR"): return {"status": "failed", "reason": reason, "code": code}
def check_map_base(c): return bool(c.get("good"))
def stash_item(_x, _y): events.append(("stash",)); return True
def apply_currency(currency, _x, _y, wait_after_apply=True):
    events.append(("apply", currency, bool(wait_after_apply)))
    if currency == "scouring": state[0] = {**state[0], "rarity": "普通", "good": False}
    elif currency == "alchemy": state[0] = {**state[0], "rarity": "稀有", "good": True}
    return True
def read_current_rolling_target(_x, _y, **kwargs):
    events.append(("read", state[0]["rarity"]))
    return dict(state[0])
def apply_currency_and_read(currency, x, y):
    apply_currency(currency, x, y, True)
    return read_current_rolling_target(x, y)

outcome_default_delay = process_single_map(dict(state[0]), 10, 20)
events_default = list(events)
sleeps_default = list(sleeps)

# 3. 当 mouse_move_delay=0 时，流水线自动补足重铸生效差额，不丢服务端等待保护
events.clear()
sleeps.clear()
mouse_move_delay = 0.0
state[0]["good"] = False
outcome_zero_delay = process_single_map(dict(state[0]), 10, 20)
sleeps_zero = list(sleeps)

print(json.dumps({
    "okSame": ok_same, "sameSleeps": same_sleeps, "sameSets": same_sets,
    "okFar": ok_far, "farSleeps": far_sleeps, "farSets": far_sets,
    "outcomeDefault": outcome_default_delay, "eventsDefault": events_default, "sleepsDefault": sleeps_default,
    "outcomeZero": outcome_zero_delay, "sleepsZero": sleeps_zero
}, ensure_ascii=False))
`)

  assert.equal(result.okSame, true)
  assert.deepEqual(result.sameSleeps, [])
  assert.deepEqual(result.sameSets, [])
  assert.equal(result.okFar, true)
  assert.deepEqual(result.farSleeps, [0.04])
  assert.deepEqual(result.farSets, [[300, 400]])

  assert.equal(result.outcomeDefault.qualified, true)
  assert.deepEqual(result.eventsDefault, [
    ['apply', 'scouring', false],
    ['apply', 'alchemy', true],
    ['read', '稀有'],
    ['stash']
  ])
  assert.equal(result.sleepsDefault.length, 1)
  assert.ok(Math.abs(result.sleepsDefault[0] - 0.065) < 1e-6, `40ms 移鼠仅应重叠点金右键前 15ms（40-25），剩余等待 65ms，实际 ${result.sleepsDefault}`)
  assert.equal(result.outcomeZero.qualified, true)
  assert.ok(result.sleepsZero.length === 1 && Math.abs(result.sleepsZero[0] - 0.08) < 1e-6 && result.sleepsZero[0] > result.sleepsDefault[0])
})

test('通货耗尽智能停止：库存归零前置核验、点金耗尽防误重铸、unchanged 实时反查耗尽立即停机', () => {
  const commonSource = readFileSync(new URL('../src/assets/scripts/poe_runtime_common.py', import.meta.url), 'utf8')
  const stackStart = commonSource.indexOf('def parse_currency_stack_size(')
  const stackEnd = commonSource.indexOf('def copied_item_header(', stackStart)
  assert.ok(stackStart > 0 && stackEnd > stackStart, 'poe_runtime_common.py 缺少 parse_currency_stack_size')
  const stackRegexLine = commonSource.match(/^_STACK_SIZE_RE\s*=.*$/m)?.[0]
  assert.ok(stackRegexLine, 'poe_runtime_common.py 缺少 _STACK_SIZE_RE')
  const parseStackBlock = `${stackRegexLine}\n${commonSource.slice(stackStart, stackEnd)}`
  const depletionBlock = block('def record_currency_stack_size(', 'def _quick_probe_currency_at_position(')
  const processBlock = block('def _explicit_affix_count(', 'def read_and_parse(')
  const modHelpers = block('def map_term_matches(', 'def count_affix_stats(')
  const result = runPython(`
import json, re, types
time = types.SimpleNamespace(sleep=lambda _s: None)
CURRENCY_NAMES = {"scouring": "重铸石", "alchemy": "点金石", "chaos": "混沌石", "exalted": "崇高石", "vaal": "瓦尔宝珠"}
currency_positions = {"scouring": {"x": 10, "y": 10}, "alchemy": {"x": 20, "y": 20}, "chaos": {"x": 30, "y": 30}, "exalted": {"x": 40, "y": 40}, "vaal": {"x": 50, "y": 50}}
currency_remaining_counts = {}
last_currency_error = None
STALE_COPY_BACKOFF_SECONDS = 0
${parseStackBlock}
${depletionBlock}
${processBlock}
${modHelpers}

# 1. 堆叠数量解析覆盖简/繁/英文与千分位
parsed_stacks = [
    parse_currency_stack_size("物品类别: 可堆叠通货\\n堆叠数量: 1,234/5,000"),
    parse_currency_stack_size("堆疊數量：42/20"),
    parse_currency_stack_size("Stack Size: 1/20"),
    parse_currency_stack_size("无堆叠行")
]

is_running = True
def item_matches_rolling_target(_i): return True
def rolling_target_label(): return "地图"
def rolling_item_level_label(_i): return "T16"
def completed_map_result(qualified=False): return {"status": "completed", "qualified": bool(qualified)}
def failed_map_result(reason, code="ERR"): return {"status": "failed", "reason": reason, "code": code}
def check_map_base(c): return bool(c.get("good"))
def stash_item(_x, _y): return True

# 2. 点金流水线：点金石库存归零且核验已用完时，在重铸前拦截，绝不消耗重铸石把稀有图变白图
real_stock = {"scouring": 5, "alchemy": 0, "chaos": 0, "exalted": 0, "vaal": 0}
currency_remaining_counts.clear()
currency_remaining_counts.update({"scouring": 5, "alchemy": 0})
applied = []
def verify_currency_available(currency):
    if real_stock.get(currency, 0) <= 0:
        currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0}
    currency_remaining_counts[currency] = real_stock[currency]
    return {"available": True, "depleted": False, "remaining": real_stock[currency]}
def apply_currency(currency, _x, _y, wait_after_apply=True):
    applied.append(currency)
    return True
def read_current_rolling_target(_x, _y, **kwargs):
    return {"unchanged": True}
def apply_currency_and_read(currency, x, y):
    applied.append(currency)
    return {"unchanged": True}

map_config = {"targetKind": "atlas", "method": "alchemy", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": False}, "match": {}}
rare_bad = {"category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16, "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False, "explicitMods": [], "good": False}
alch_depleted_outcome = process_single_map(dict(rare_bad), 100, 100)
alch_depleted_applied = list(applied)

# 3. 内存归零但实际仓库补了新库存（real_stock["alchemy"] = 10）→ 自动刷新计数不误停
real_stock["alchemy"] = 10
currency_remaining_counts["alchemy"] = 0
refreshed_ok = ensure_currency_available("alchemy")
refreshed_count = currency_remaining_counts["alchemy"]

# 4. 混沌模式中途被手工拿走（内存仍有库存，点击返回 unchanged）→ 实时反查立刻报 CURRENCY_DEPLETED，不等 3 次重试
applied.clear()
real_stock["chaos"] = 0
currency_remaining_counts["chaos"] = 50
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": False}, "match": {}}
chaos_depleted_outcome = process_single_map(dict(rare_bad), 100, 100)
chaos_depleted_applied = list(applied)

# 5. 崇高石中途用完返回 unchanged → 实时反查报 CURRENCY_DEPLETED
applied.clear()
real_stock["exalted"] = 0
currency_remaining_counts["exalted"] = 10
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": True, "timing": "afterMatch"}, "vaal": {"enabled": False}, "match": {}}
rare_good_5 = {**rare_bad, "good": True, "detailedMods": [{"type": "prefix"} for _ in range(5)], "explicitMods": [f"m{i}" for i in range(5)]}
exalt_depleted_outcome = process_single_map(dict(rare_good_5), 100, 100)

# 6. 瓦尔宝珠用完返回 unchanged → 实时反查报 CURRENCY_DEPLETED
real_stock["vaal"] = 0
currency_remaining_counts["vaal"] = 10
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": False}, "vaal": {"enabled": True}, "match": {}}
vaal_depleted_outcome = process_single_map(dict({**rare_bad, "good": True}), 100, 100)

print(json.dumps({
    "parsedStacks": parsed_stacks,
    "alchDepleted": {"outcome": alch_depleted_outcome, "applied": alch_depleted_applied},
    "refreshed": {"ok": refreshed_ok, "count": refreshed_count},
    "chaosDepleted": {"outcome": chaos_depleted_outcome, "applied": chaos_depleted_applied},
    "exaltDepleted": exalt_depleted_outcome,
    "vaalDepleted": vaal_depleted_outcome
}, ensure_ascii=False))
`)

  assert.deepEqual(result.parsedStacks, [1234, 42, 1, null])
  assert.equal(result.alchDepleted.outcome.code, 'CURRENCY_DEPLETED')
  assert.match(result.alchDepleted.outcome.reason, /点金石已用完/)
  assert.deepEqual(result.alchDepleted.applied, [])
  assert.equal(result.refreshed.ok, true)
  assert.equal(result.refreshed.count, 10)
  assert.equal(result.chaosDepleted.outcome.code, 'CURRENCY_DEPLETED')
  assert.match(result.chaosDepleted.outcome.reason, /混沌石已用完/)
  assert.deepEqual(result.chaosDepleted.applied, ['chaos'])
  assert.equal(result.exaltDepleted.code, 'CURRENCY_DEPLETED')
  assert.match(result.exaltDepleted.reason, /崇高石已用完/)
  assert.equal(result.vaalDepleted.code, 'CURRENCY_DEPLETED')
  assert.match(result.vaalDepleted.reason, /瓦尔宝珠已用完/)
})

test('崇高石双模式与白名单跳瓦尔：达标后补满省通货，补满冲基底先拦黑名单与必出词缀', () => {
  const process = block('def fill_rare_map_affixes(', 'def check_map_base(')
  const modHelpers = block('def map_term_matches(', 'def count_affix_stats(')
  const result = runPython(`
import json
${affixCounter}
${process}
${modHelpers}
is_running = True
events = []
state = [None]

def item(count, mods=None, base_ok=True, **extra):
    actual_mods = list(mods) if mods is not None else [f"词缀{i}" for i in range(count)]
    return {
        "category": "地图", "rarity": "稀有", "quality": 0, "mapTier": 16, "base_ok": base_ok,
        "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False,
        "explicitMods": actual_mods,
        "detailedMods": [{"type": "prefix" if i % 2 == 0 else "suffix"} for i in range(count)],
        **extra
    }

def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "地图"
def rolling_item_level_label(_item): return "T16"
def completed_map_result(qualified=False): return {"status": "completed", "qualified": bool(qualified)}
def failed_map_result(reason, code="MAP_PROCESSING_FAILED"): return {"status": "failed", "reason": reason, "code": code}
def check_map_base(candidate): events.append(["base", _explicit_affix_count(candidate)]); return bool(candidate.get("base_ok", True))
def stash_item(_x, _y): events.append(["stash"]); return True

# 场景 1: 默认 afterMatch（达标后补满）+ 未达标绝不上崇高 + 达标后再补满并瓦尔
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": True, "timing": "afterMatch"}, "vaal": {"enabled": True}, "match": {"blacklist": ["反伤"], "requiredMods": ["额外宝箱"], "whitelist": []}}
state[0] = item(4, ["普通词缀"], base_ok=False)
def apply_currency_and_read(currency, _x, _y):
    before = state[0]
    events.append(["currency", currency, _explicit_affix_count(before)])
    if currency == "chaos":
        state[0] = item(4, ["额外宝箱"], base_ok=True)
        return state[0]
    if currency == "vaal":
        state[0] = {**before, "isCorrupted": True}
        return state[0]
    count = _explicit_affix_count(before)
    state[0] = {**before, "explicitMods": before["explicitMods"] + [f"补满{count}"], "detailedMods": before["detailedMods"] + [{"type": "suffix"}]}
    return state[0]
after_match_outcome = process_single_map(state[0], 10, 20)
after_match_events = list(events)

# 场景 2: 命中白名单时（默认白名单优先无视黑名单和基底），先补满崇高石，再跳过瓦尔宝珠直接存仓
events = []
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": True, "timing": "afterMatch"}, "vaal": {"enabled": True}, "match": {"listPriority": "whitelist", "blacklist": ["反伤"], "requiredMods": ["额外宝箱"], "whitelist": ["极品白名单"]}}
state[0] = item(4, ["反伤", "极品白名单"], base_ok=False)
whitelist_outcome = process_single_map(state[0], 10, 20)
whitelist_events = list(events)

# 场景 3: 补满冲基底（beforeBase）在命中黑名单时不消耗崇高石，重洗无黑名单且出必出词缀后才补满 6 词并检验基底
events = []
map_config = {"targetKind": "atlas", "method": "chaos", "autoStash": True, "exalted": {"enabled": True, "timing": "beforeBase"}, "vaal": {"enabled": False}, "match": {"listPriority": "blacklist", "blacklist": ["反伤"], "requiredMods": ["额外宝箱"], "whitelist": ["极品白名单"]}}
state[0] = item(4, ["反伤", "极品白名单"], base_ok=False)
before_base_outcome = process_single_map(state[0], 10, 20)
before_base_events = list(events)

print(json.dumps({
    "afterMatch": {"outcome": after_match_outcome, "events": after_match_events},
    "whitelistSkipVaal": {"outcome": whitelist_outcome, "events": whitelist_events},
    "beforeBase": {"outcome": before_base_outcome, "events": before_base_events}
}, ensure_ascii=False))
`)

  assert.deepEqual(
    result.afterMatch.events.filter(([k]) => k === 'currency').map(([, c, n]) => [c, n]),
    [['chaos', 4], ['exalted', 4], ['exalted', 5], ['vaal', 6]]
  )
  assert.equal(result.afterMatch.events.at(-1)[0], 'stash')

  // 白名单放行：补满 6 词，但不执行 vaal，直接存仓
  assert.deepEqual(
    result.whitelistSkipVaal.events.filter(([k]) => k === 'currency').map(([, c, n]) => [c, n]),
    [['exalted', 4], ['exalted', 5]]
  )
  assert.equal(result.whitelistSkipVaal.events.at(-1)[0], 'stash')
  assert.equal(result.whitelistSkipVaal.outcome.qualified, true)

  // beforeBase + 黑名单优先：首张命中黑名单不消耗崇高直接混沌，次张无黑名单且出必出词缀后补满 6 词并存仓
  assert.deepEqual(
    result.beforeBase.events.filter(([k]) => k === 'currency').map(([, c, n]) => [c, n]),
    [['chaos', 4], ['exalted', 4], ['exalted', 5]]
  )
  assert.equal(result.beforeBase.events.at(-1)[0], 'stash')
  assert.equal(result.beforeBase.outcome.qualified, true)
})

test('点金与混沌在 beforeBase 模式下重洗后的无黑名单候选仍先补满再判断', () => {
  const process = block('def fill_rare_map_affixes(', 'def check_map_base(')
  const modHelpers = block('def map_term_matches(', 'def count_affix_stats(')
  const result = runPython(`
import json
${affixCounter}
${process}
${modHelpers}
is_running = True
events = []
state = [None]

def item(count, matched):
    return {
        "category": "海图", "rarity": "稀有", "quality": 0, "areaLevel": 83, "match": matched,
        "isCorrupted": False, "isUnmodifiable": False, "isLegendary": False,
        "explicitMods": [f"词缀{i}" for i in range(count)],
        "detailedMods": [{"type": "prefix" if i % 2 == 0 else "suffix"} for i in range(count)]
    }

def item_matches_rolling_target(_item): return True
def rolling_target_label(): return "航海海图"
def rolling_item_level_label(_item): return "区域等级 83"
def completed_map_result(qualified=False): return {"status": "completed", "qualified": bool(qualified)}
def failed_map_result(reason, code="MAP_PROCESSING_FAILED"): return {"status": "failed", "reason": reason, "code": code}
def check_map_base(candidate): events.append(["check", _explicit_affix_count(candidate), candidate.get("match")]); return candidate.get("match")
def stash_item(_x, _y): events.append(["stash"]); return True
def apply_currency_and_read(currency, _x, _y):
    before = state[0]
    events.append(["currency", currency, _explicit_affix_count(before)])
    if currency == "chaos": state[0] = item(5, True); return state[0]
    if currency == "scouring": state[0] = {**item(0, False), "rarity": "普通"}; return state[0]
    if currency == "alchemy": state[0] = item(4, True); return state[0]
    count = _explicit_affix_count(before)
    state[0] = {**before, "explicitMods": before["explicitMods"] + [f"词缀{count}"], "detailedMods": before["detailedMods"] + [{"type": "suffix"}]}
    return state[0]

def run(method, count):
    global map_config, events, is_running
    is_running = True
    events = []
    map_config = {"targetKind": "chart", "method": method, "autoStash": True, "exalted": {"enabled": True, "timing": "beforeBase"}, "vaal": {"enabled": False}, "match": {}}
    state[0] = item(count, False)
    outcome = process_single_map(state[0], 10, 20)
    return {"outcome": outcome, "events": list(events)}

chaos = run("chaos", 4)
alchemy = run("alchemy", 5)
print(json.dumps({"chaos": chaos, "alchemy": alchemy}, ensure_ascii=False))
`)

  assert.deepEqual(
    result.chaos.events.filter(([kind]) => kind === 'currency').map(([, currency, count]) => [currency, count]),
    [['exalted', 4], ['exalted', 5], ['chaos', 6], ['exalted', 5]]
  )
  assert.deepEqual(
    result.alchemy.events.filter(([kind]) => kind === 'currency').map(([, currency, count]) => [currency, count]),
    [['exalted', 5], ['scouring', 6], ['alchemy', 0], ['exalted', 4], ['exalted', 5]]
  )
  for (const run of [result.chaos, result.alchemy]) {
    assert.ok(run.events.filter(([kind]) => kind === 'check').every(([, count]) => count === 6))
    assert.equal(run.events.at(-1)[0], 'stash')
    assert.deepEqual(run.outcome, { status: 'completed', qualified: true })
  }
})
})()

// === Merged from mapRollingForeground.test.js ===
await (async () => {
  const test = _m6_test
  const assert = _m6_assert
  const readFileSync = _m6_readFileSync
  const spawnSync = _m6_spawnSync
  const pythonPath = _m6_pythonPath
const mapTemplate = readFileSync(
  new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url),
  'utf8'
)
const craftingTemplate = readFileSync(
  new URL('../src/assets/scripts/crafting_template.py', import.meta.url),
  'utf8'
)

function runRuntimeForegroundGate(template) {
  const start = template.indexOf('def require_game_foreground():')
  const end = template.indexOf('\ndef ', start + 5)
  const block = template.slice(start, end)
  const code = `
import json
${block}
events = []
released = []
focus = iter([True, False])
is_running = True
fatal_error_reason = None
foreground_failure_emitted = False
current_recovery_checkpoint = None
def is_game_foreground(): return next(focus)
def release_all_keys(): released.append(True)
print(json.dumps({"first": require_game_foreground(), "second": require_game_foreground(),
  "running": is_running, "reason": fatal_error_reason, "released": len(released)}))
`
  const result = spawnSync(pythonPath, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trim().split(/\r?\n/)
  return { event: JSON.parse(lines[0].slice(6)), result: JSON.parse(lines.at(-1)) }
}

function runMapStart(foregroundResult) {
  const start = mapTemplate.indexOf('def start_map_rolling():')
  const end = mapTemplate.indexOf('def process_single_map(')
  const block = mapTemplate.slice(start, end)
  const code = `
import json, types
${block}
events = []
grid_config = {"startX": 0, "startY": 0, "offsetX": 1, "offsetY": 1, "rows": 1, "cols": 1, "emptySlotThreshold": 1}
map_config = {"targetKind": "atlas"}
recovery_config = {}
current_recovery_checkpoint = None
fatal_error_reason = None
GetClipboardSequenceNumber = None
keyboard = types.SimpleNamespace(GlobalHotKeys=lambda mapping: types.SimpleNamespace(start=lambda: None))
pyperclip = types.SimpleNamespace(paste=lambda: "")
time = types.SimpleNamespace(sleep=lambda value: None)
def is_game_foreground(): events.append("guard"); return ${foregroundResult ? 'True' : 'False'}
def select_currency_stash_tab(mode): events.append("stash"); return True
def preflight_required_currencies(): events.append("preflight"); return True
def move_mouse(x, y): events.append("move"); return True
def get_slot_position(col, row): return col, row
def read_clipboard_to_file(): events.append("copy"); return False
def wait_for_parse_result(): return {"error": "unexpected"}
def read_current_rolling_target(*args, **kwargs): events.append("copy"); return {"empty": True}
def process_single_map(result, x, y): return True
def count_affix_stats(result): return {}, {}
def update_map_stats(*args): pass
def update_map_recovery_checkpoint(*args): pass
def release_all_keys(): pass
def play_success_sound(): pass
start_map_rolling()
print(json.dumps(events))
`
  const result = spawnSync('python', ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr)
  return {
    events: JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)),
    output: result.stdout
  }
}

test('地图洗练启动时只校验游戏前台，再执行鼠标与复制操作', () => {
  const result = runMapStart(true)
  assert.deepEqual(result.events, ['guard', 'stash', 'preflight', 'move', 'copy'])
})

test('地图洗练不再自行枚举和激活窗口，只保留标题与进程双重前台门禁', () => {
  const commonTemplate = readFileSync(new URL('../src/assets/scripts/poe_runtime_common.py', import.meta.url), 'utf8')
  assert.match(commonTemplate, /GAME_WINDOW_TITLES = \("流放之路", "Path of Exile", "流亡黯道"\)/)
  assert.match(commonTemplate, /def inspect_window_match\([\s\S]*window_process_name[\s\S]*def window_matches_game\(hwnd\):[\s\S]*inspect_window_match\(hwnd\)/)
  assert.match(mapTemplate, /from poe_runtime_common import[\s\S]*GAME_WINDOW_TITLES[\s\S]*window_matches_game/)
  assert.doesNotMatch(mapTemplate, /def (?:find_game_window|focus_game_window)|SetForegroundWindow/)

  const start = mapTemplate.indexOf('def start_map_rolling():')
  const focus = mapTemplate.indexOf('if not is_game_foreground():', start)
  const scan = mapTemplate.indexOf('while is_running and current_col', start)
  assert.ok(start < focus && focus < scan)
})

test('地图洗练无法激活游戏时安全停止，不进入鼠标和剪贴板判空流程', () => {
  const result = runMapStart(false)
  assert.deepEqual(result.events, ['guard'])
  assert.match(result.output, /无法激活游戏窗口|不在前台/)
  assert.doesNotMatch(result.output, /连续空格候选/)
})

test('物品与地图制作运行中失焦时释放输入并发出统一停止事件', () => {
  for (const [mode, template] of [['items', craftingTemplate], ['map', mapTemplate]]) {
    const values = runRuntimeForegroundGate(template)
    assert.equal(values.result.first, true)
    assert.equal(values.result.second, false)
    assert.equal(values.result.running, false)
    assert.equal(values.result.released, 1)
    assert.equal(values.event.event, 'crafting-runtime-stopped')
    assert.equal(values.event.mode, mode)
    assert.equal(values.event.code, 'GAME_NOT_FOREGROUND')
    assert.match(values.result.reason, /失去前台/)
    assert.match(template, /def move_mouse\(x, y(?:, force_hover=False)?\):[\s\S]*?if not require_game_foreground\(\):/)
    assert.match(template, /def click_mouse\(button="left"\):[\s\S]*?if not require_game_foreground\(\):/)
    assert.match(template, /def send_copy_command\(before_seq=None, before_text=""(?:, result_timeout=None)?, allow_unchanged_text=False\):[\s\S]*?if not require_game_foreground\(\):/)
  }
})
})()

// === Merged from mapRuntimeTemplate.test.js ===
await (async () => {
  const test = _m7_test
  const assert = _m7_assert
  const readFileSync = _m7_readFileSync
  const spawnSync = _m7_spawnSync
  const pythonPath = _m7_pythonPath
const template = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')

function functionBlock(start, end) {
  return template.slice(template.indexOf(start), template.indexOf(end))
}

const runtimeSource = [
  functionBlock('def check_map_base(item_data):', 'def check_map_mods(item_data):'),
  functionBlock('def get_stat_value(item_data, key):', 'if __name__ == "__main__":')
].join('\n')

function evaluate(config, item) {
  const script = `${runtimeSource}\nmap_config = ${JSON.stringify(config)}\nitem = ${JSON.stringify(item)}\nprint(check_map_base(item))\n`
    .replaceAll('true', 'True')
    .replaceAll('false', 'False')
    .replaceAll('null', 'None')
  const result = spawnSync(pythonPath, ['-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split(/\r?\n/).at(-1) === 'True'
}

const stat = (enabled, value) => ({ enabled, value })

test('地图运行时使用同一流程匹配完整六项基底', () => {
  const mandatoryStats = Object.fromEntries([
    ['quantity', 100], ['rarity', 50], ['packSize', 30],
    ['moreMaps', 20], ['moreScarabs', 40], ['moreCurrency', 10]
  ].map(([key, value]) => [key, stat(true, value)]))

  assert.equal(evaluate({ match: { mandatoryStats, optionalStats: {} } }, {
    itemQuantity: 110,
    itemRarity: 60,
    monsterPackSize: 35,
    moreMaps: 25,
    moreScarabs: 45,
    moreCurrency: 15
  }), true)
})

test('地图运行时将三字段地图缺失的更多属性按零处理', () => {
  assert.equal(evaluate({ match: {
    mandatoryStats: { moreMaps: stat(true, 1) },
    optionalStats: {}
  } }, { itemQuantity: 80, itemRarity: 40, monsterPackSize: 20 }), false)
})

test('同一地图基底在必选和挑选中冲突时使用更严格阈值且不重复计数', () => {
  const config = { match: {
    selectedCount: 1,
    mandatoryStats: { quantity: stat(true, 80) },
    optionalStats: { quantity: stat(true, 100) }
  } }

  assert.equal(evaluate(config, { itemQuantity: 90 }), false)
  assert.equal(evaluate(config, { itemQuantity: 100 }), true)
})

test('地图运行模板不再引用旧地图类型字段', () => {
  const checkBlock = functionBlock('def check_map_base(item_data):', 'def check_map_mods(item_data):')
  assert.equal(checkBlock.includes("map_config['tiers']"), false)
  assert.equal(checkBlock.includes('Normal'), false)
  assert.equal(checkBlock.includes('T17'), false)
})

test('航海海图运行时仅匹配四项奖励并支持亡者硫磺', () => {
  assert.equal(evaluate({ targetKind: 'chart', match: {
    mandatoryStats: { deadmanSulphur: stat(true, 30) },
    optionalStats: {
      quantity: stat(true, 100),
      packSize: stat(true, 15),
      moreMaps: stat(true, 999)
    },
    selectedCount: 2
  } }, {
    itemQuantity: 110,
    monsterPackSize: 16,
    deadmanSulphur: 30
  }), true)
})

test('地图运行模板按活动目标隔离物品类别并使用区域等级日志', () => {
  assert.match(template, /map_config\.get\("targetKind"\) == "chart"/)
  assert.match(template, /return category in \("海图", "海圖"\)/)
  assert.match(template, /不是当前目标/)
  assert.match(template, /区域等级/)
  assert.match(template, /apply_currency_and_read\("vaal"/)
  assert.match(template, /MAP_VAAL_READ_FAILED/)
  assert.match(template, /if current_result\.get\("isUnidentified", False\):\s*\n\s*continue/)
  assert.match(template, /MAP_RARITY_UNSUPPORTED/)

  const targetHelpers = functionBlock('def rolling_target_label():', 'def completed_map_result(')
  const probe = spawnSync(pythonPath, ['-c', `
import json
${targetHelpers}
localization_snapshot = {}
results = {}
map_config = {"targetKind": "chart"}
results["chartCn"] = item_matches_rolling_target({"category": "海图"})
results["chartTw"] = item_matches_rolling_target({"category": "海圖"})
results["chartRejectsMap"] = item_matches_rolling_target({"category": "异界地图"})
results["chartRejectsHeist"] = item_matches_rolling_target({"category": "契约"})
results["chartAreaLevel"] = rolling_item_level_label({"category": "海图", "areaLevel": 83})
map_config = {"targetKind": "atlas"}
results["atlasRejectsChartCn"] = item_matches_rolling_target({"category": "海图"})
results["atlasRejectsChartTw"] = item_matches_rolling_target({"category": "海圖"})
results["atlasAcceptsMap"] = item_matches_rolling_target({"category": "异界地图"})
map_config = {"targetKind": "heist"}
results["heistRejectsChart"] = item_matches_rolling_target({"category": "海图"})
results["heistAreaLevel"] = rolling_item_level_label({"category": "契约", "areaLevel": 81})
print(json.dumps(results, ensure_ascii=False))
`], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(probe.status, 0, probe.stderr)
  assert.deepEqual(JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)), {
    chartCn: true,
    chartTw: true,
    chartRejectsMap: false,
    chartRejectsHeist: false,
    chartAreaLevel: '区域等级 83',
    atlasRejectsChartCn: false,
    atlasRejectsChartTw: false,
    atlasAcceptsMap: true,
    heistRejectsChart: false,
    heistAreaLevel: '区域等级 81'
  })
})
})()
