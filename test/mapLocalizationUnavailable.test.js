import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { MAP_PRICE_CHECK_FIXTURES } from './fixtures/mapChartItems.js'
import { pythonPath } from './helpers/python.js'

const SCRIPTS_DIR = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))
const mapTemplate = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
const ORIGINATOR_MAP_TEXT = MAP_PRICE_CHECK_FIXTURES.find(item => item.id === 'originator-memory-more-maps-105').text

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

test('国际服离线且本地无只读词库缓存时解析中文地图，抛出明确 LOCALIZATION_UNAVAILABLE 联网提示', () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({ mode: null, mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => runtime.parseItem(ORIGINATOR_MAP_TEXT, ''),
    error => (
      error?.code === 'LOCALIZATION_UNAVAILABLE'
      && /只读/.test(error.message)
      && /第三方汉化/.test(error.message)
      && !/不支持第三方汉化包/.test(error.message)
      && !/已阻止省略条件查询/.test(error.message)
    )
  )
})

test('国际服汉化映射失效或繁体模式下解析中文地图，给出对应状态提示', () => {
  const unavailableRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({
      mode: null,
      mappingState: 'unavailable',
      mappingWarning: 'Steam 游戏版本已改变，旧中文映射已停用；请重新切换游戏语言'
    })
  })
  assert.throws(
    () => unavailableRuntime.parseItem(ORIGINATOR_MAP_TEXT, ''),
    error => (
      error?.code === 'LOCALIZATION_UNAVAILABLE'
      && /Steam 游戏版本已改变/.test(error.message)
    )
  )

  const traditionalRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({ mode: 'traditional', mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => traditionalRuntime.parseItem(ORIGINATOR_MAP_TEXT, ''),
    error => (
      error?.code === 'LOCALIZATION_UNAVAILABLE'
      && /繁体中文/.test(error.message)
    )
  )
})

test('国际服已启用汉化词库但词条未匹配时，保留 LOCALIZATION_UNRESOLVED 且不透传查价提示', () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [{
      id: 'map_monster_life_+%',
      kind: 'stat',
      table: 'map_stat_descriptions',
      field: 'variant:0',
      en: '{0}% more Monster Life',
      cn: '怪物生命总增 {0}%'
    }],
    revision: () => 'rev-1',
    status: () => ({ mode: 'simplified', mappingState: 'active', mappingWarning: '' })
  })
  assert.throws(
    () => runtime.parseItem(ORIGINATOR_MAP_TEXT, 'rev-1'),
    error => (
      error?.code === 'LOCALIZATION_UNRESOLVED'
      && /区域被起源者回忆影响/.test(error.message)
      && !/已阻止省略条件查询/.test(error.message)
    )
  )
})

test('未接入 LocalizationService status 时无活动词库保留 LOCALIZATION_UNRESOLVED，不误报未启用内置汉化', () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => ''
  })
  assert.throws(
    () => runtime.parseItem(ORIGINATOR_MAP_TEXT, ''),
    error => (
      error?.code === 'LOCALIZATION_UNRESOLVED'
      && /未匹配/.test(error.message)
      && !/未启用流放助手内置汉化/.test(error.message)
      && !/已阻止省略条件查询/.test(error.message)
    )
  )
})

test('洗图脚本上报汉化解析失败时不再重复拼接“当前地图解析失败”前缀', () => {
  const targetBlock = block(mapTemplate, 'def rolling_item_level_label(', 'def completed_map_result(')
    + block(mapTemplate, 'def read_current_rolling_target(', 'def update_map_recovery_checkpoint(')
    + block(mapTemplate, 'def start_map_rolling():', 'def process_single_map(')
  const output = runPython(`
import json, types
${targetBlock}

is_running = True
fatal_error_reason = None
current_recovery_checkpoint = None
grid_config = {"startX": 0, "startY": 0, "offsetX": 1, "offsetY": 1, "rows": 1, "cols": 1, "emptySlotThreshold": 2}
map_config = {"targetKind": "atlas"}
recovery_config = {}
GetClipboardSequenceNumber = None
keyboard = types.SimpleNamespace(GlobalHotKeys=lambda _mapping: types.SimpleNamespace(start=lambda: None))
pyperclip = types.SimpleNamespace(paste=lambda: "地图")
time = types.SimpleNamespace(sleep=lambda _value: None)
stop_calls = []

def emit_crafting_operation(*_args, **_kwargs): pass
def is_game_foreground(): return True
def select_currency_stash_tab(_mode): return True
def preflight_required_currencies(): return True
def move_mouse(_x, _y): return True
def get_slot_position(col, row): return col, row
def update_map_recovery_checkpoint(*_args): pass
def release_all_keys(): pass
def play_success_sound(): pass
def play_error_sound(): pass
def rolling_target_label(): return "地图"
def item_matches_rolling_target(_item): return True
def read_and_parse(*_args, **_kwargs): return "req-1"
def wait_for_parse_result(_req_id=None):
    return {
        "error": "当前为国际服模式且未启用流放助手内置汉化，无法解析中文文本（不支持第三方汉化包）",
        "errorCode": "LOCALIZATION_UNAVAILABLE"
    }
def fail_map_runtime(reason, code="MAP_PROCESSING_FAILED"):
    global fatal_error_reason, is_running
    fatal_error_reason = reason
    is_running = False
    stop_calls.append({"code": code, "reason": reason})
    return False

start_map_rolling()
print(json.dumps({"stopCalls": stop_calls}, ensure_ascii=False))
`)
  assert.equal(output.stopCalls.length, 1)
  assert.equal(output.stopCalls[0].code, 'LOCALIZATION_UNAVAILABLE')
  assert.match(output.stopCalls[0].reason, /^当前地图汉化解析失败：当前为国际服模式/)
  assert.doesNotMatch(output.stopCalls[0].reason, /当前地图解析失败：当前地图汉化解析失败/)
})

const THIRD_PARTY_RING_TEXT = [
  '物品类别: 戒指',
  '稀 有 度: 稀有',
  '雷霆[8.02d] 灵指',
  '紫晶戒指',
  '--------',
  '需求:',
  '等级: 64',
  '--------',
  '物品等级: 84',
  '--------',
  '{ 基底词缀 — 混沌, 抗性 }',
  '+19(13-19)% 混沌抗性',
  '--------',
  '{ ▲ 前缀词缀 "丰腴的" (等阶：2) — 生命 }',
  '+96(85-99) 最大生命'
].join('\n')

function createInternationalPriceCheckService({
  entries = [],
  revision = '',
  statusProvider = null,
  overlay = null
} = {}) {
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {}
    },
    catalog: { items: [], stats: [], static: [], currencyLabels: {} },
    catalogStatus: { provider: 'official', gameVersion: 'live', degraded: false, stale: false },
    overlay,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => revision,
    localizationStatusProvider: statusProvider
  })
  service.runtime.enabled = true
  return service
}

test('国际服查价无本地只读词库缓存时解析第三方中文物品，抛出 LOCALIZATION_UNAVAILABLE 联网提示', async () => {
  let overlaySnapshot = null
  const service = createInternationalPriceCheckService({
    entries: [],
    revision: '',
    statusProvider: () => ({ mode: null, mappingState: 'none', mappingWarning: '' }),
    overlay: { create(snapshot) { overlaySnapshot = snapshot } }
  })
  assert.throws(
    () => service.parse(THIRD_PARTY_RING_TEXT),
    error => (
      error?.code === 'LOCALIZATION_UNAVAILABLE'
      && /只读/.test(error.message)
      && !/不支持第三方汉化包/.test(error.message)
      && !/已阻止省略条件查询/.test(error.message)
    )
  )
  await assert.rejects(
    () => service.check({ text: THIRD_PARTY_RING_TEXT, league: 'Covens' }),
    error => error?.code === 'LOCALIZATION_UNAVAILABLE' && /只读/.test(error.message) && !/不支持第三方汉化包/.test(error.message)
  )
  assert.equal(overlaySnapshot?.status, 'error')
  assert.equal(overlaySnapshot?.error?.code, 'LOCALIZATION_UNAVAILABLE')
  assert.match(overlaySnapshot?.error?.message || '', /只读/)
})

test('国际服查价在汉化映射失效或繁体模式下无可用词库时，给出对应 LOCALIZATION_UNAVAILABLE 提示', () => {
  const unavailableService = createInternationalPriceCheckService({
    entries: [],
    revision: '',
    statusProvider: () => ({
      mode: null,
      mappingState: 'unavailable',
      mappingWarning: 'Steam 游戏版本已改变，旧中文映射已停用；请重新切换游戏语言'
    })
  })
  assert.throws(
    () => unavailableService.parse(THIRD_PARTY_RING_TEXT),
    error => error?.code === 'LOCALIZATION_UNAVAILABLE' && /Steam 游戏版本已改变/.test(error.message)
  )

  const traditionalService = createInternationalPriceCheckService({
    entries: [],
    revision: '',
    statusProvider: () => ({ mode: 'traditional', mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => traditionalService.parse(THIRD_PARTY_RING_TEXT),
    error => error?.code === 'LOCALIZATION_UNAVAILABLE' && /繁体中文/.test(error.message)
  )
})

test('国际服查价已加载词库但底材未匹配或未接入汉化状态时，保留 LOCALIZATION_UNRESOLVED', () => {
  const withDictionary = createInternationalPriceCheckService({
    entries: [{
      id: 'Metadata/Items/Rings/Ring1',
      kind: 'dat',
      table: 'baseitemtypes',
      field: 'Name',
      en: 'Iron Ring',
      cn: '铁戒指'
    }],
    revision: 'rev-1',
    statusProvider: () => ({ mode: 'simplified', mappingState: 'active', mappingWarning: '' })
  })
  assert.throws(
    () => withDictionary.parse(THIRD_PARTY_RING_TEXT),
    error => error?.code === 'LOCALIZATION_UNRESOLVED' && /紫晶戒指/.test(error.message)
  )

  const withoutStatus = createInternationalPriceCheckService({
    entries: [],
    revision: '',
    statusProvider: null
  })
  assert.throws(
    () => withoutStatus.parse(THIRD_PARTY_RING_TEXT),
    error => error?.code === 'LOCALIZATION_UNRESOLVED' && /紫晶戒指/.test(error.message)
  )
})
