import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import {
  buildBagRuntimeConfig,
  findBagBlacklistMatch,
  normalizeBagBlacklist,
  normalizeInventoryLayout,
  normalizeBagSettings,
  parseBagItemHeader,
  validateBagRuntimeConfig
} from '../shared/bagConfig.js'
import {
  OPERATION_DELAY,
  OPERATION_TIMING_VERSION,
  migrateOperationDelay,
  normalizeOperationDelay
} from '../shared/operationDelay.js'
import {
  BagSessionController,
  createEventLineParser,
  describeDetectionExit,
  waitForDetectionStartup
} from '../electron/modules/bag/orchestrator.js'
import { detectPythonPathWithModules } from '../electron/modules/python/detector.js'
import { isLegacySharedTemplatePath } from '../electron/modules/bag/templateCapture.js'
import { ItemFootprintRegistry, loadServerFootprintCatalog } from '../electron/modules/items/footprintRegistry.js'
import { pythonPath as runtimePython, runPython } from './helpers/python.js'

const scriptUrl = new URL('../src/assets/scripts/bag_auto_stash_template.py', import.meta.url)
const scriptPath = fileURLToPath(scriptUrl)

test('国际服未知尺寸保留扫描记录但不可批量制作，国服保留单格推断', () => {
  const result = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
events = []
class Clipboard:
    @staticmethod
    def paste(): return "original"
    @staticmethod
    def copy(value): pass
class Controller:
    current = None
    def __init__(self, config): pass
    def move(self, x, y):
        Controller.current = (x, y)
        return True
    def copy_item_text(self, clear_first=False):
        return ("copied", "Item Class: Jewels\\nRarity: Rare\\nUnknown New Jewel\\n--------") if Controller.current == (10, 10) else ("empty", "")
    def release_all(self): pass
module.pyperclip = Clipboard
module.InputController = Controller
module.is_game_foreground = lambda: True
module.classify_inventory_empty_slots = lambda config: (set(), {})
module.emit = lambda event, **payload: events.append({"event": event, **payload})
results = []
for strict in (True, False):
    events.clear()
    module.is_running = True
    status = module.run_inventory_scan({"inventory": {"startPos": {"x": 10, "y": 10}, "slotSize": {"w": 1, "h": 1}, "itemFootprints": {"strictKnownItems": strict}}})
    snapshot = next(event["snapshot"] for event in events if event["event"] == "inventory-scan-completed")
    results.append({"status": status, "item": snapshot["items"][0]})
print(json.dumps(results))
`)
  assert.equal(result[0].status, 0)
  assert.equal(result[0].item.selectable, false)
  assert.equal(result[0].item.issueCode, 'UNKNOWN_FOOTPRINT')
  assert.match(result[0].item.issue, /读取.*仓库/)
  assert.equal(result[1].item.selectable, true)
})

test('批量背包扫描对中英装备类别使用同一分类并拒绝非装备新类别', () => {
  const result = runPython(`
import ast, json
tree = ast.parse(open(${JSON.stringify(scriptPath)}, encoding="utf-8").read())
selected = [node for node in tree.body if (isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "BATCH_CATEGORY_ALIASES" for target in node.targets)) or (isinstance(node, ast.FunctionDef) and node.name == "resolve_batch_category")]
scope = {}
exec(compile(ast.Module(body=selected, type_ignores=[]), "category-test", "exec"), scope)
pairs = [("Helmets", "头盔"), ("Body Armours", "胸甲"), ("Thrusting One Hand Swords", "细剑"), ("Sceptres", "权杖"), ("Amulets", "护身符"), ("Warstaves", "战杖"), ("Cluster Jewels", "星团珠宝"), ("Utility Flasks", "功能药剂")]
resolve = scope["resolve_batch_category"]
assert all(resolve(en) == resolve(zh) and resolve(en)[0] for en, zh in pairs)
assert resolve("Threads")[0] == ""
assert resolve("unknown")[0] == ""
print(json.dumps({"pairs": len(pairs)}))
`)
  assert.equal(result.pairs, 8)
})

test('背包设置只输出当前格式字段并补齐默认黑名单', () => {
  const settings = normalizeBagSettings({
    moduleEnabled: true,
    immediateStash: true,
    showStashButtonOnlyWhenReady: true,
    buttonPosition: { x: 1, y: 2 },
    templates: { stashTitle: 'stash.png', inventoryTitle: 'inventory.png' }
  })
  assert.equal(settings.moduleEnabled, true)
  assert.equal(settings.allflameReceiverEnabled, false)
  assert.equal(settings.forceUniqueStash, false)
  assert.equal('immediateStash' in settings, false)
  assert.equal('showStashButtonOnlyWhenReady' in settings, false)
  assert.equal('transferDelayMs' in settings, false)
  assert.deepEqual(settings.blacklist, [])
  assert.equal('buttonPosition' in settings, false)
  assert.equal(settings.templates.stashTitle, 'stash.png')
  assert.equal(settings.templates.allflameReceiverTitle, '')
  assert.deepEqual(settings.inventoryLayout, {
    extraEnabled: false,
    extraColumns: 6,
    excludedSlots: []
  })
})

test('背包布局限制额外列数并去重合法格子，同时保留隐藏额外列选择', () => {
  assert.deepEqual(normalizeInventoryLayout({
    extraEnabled: false,
    extraColumns: 99,
    excludedSlots: [
      { column: 0, row: 0 },
      { column: 0, row: 0 },
      { column: -6, row: 4 },
      { column: -7, row: 0 },
      { column: 12, row: 0 },
      { column: 1.5, row: 2 },
      { column: 1, row: 5 }
    ]
  }), {
    extraEnabled: false,
    extraColumns: 6,
    excludedSlots: [{ column: 0, row: 0 }, { column: -6, row: 4 }]
  })
  assert.equal(normalizeInventoryLayout({ extraColumns: 0 }).extraColumns, 1)
  assert.equal(normalizeInventoryLayout({ extraColumns: 'invalid' }).extraColumns, 6)
  assert.equal(normalizeInventoryLayout({}).extraColumns, 6)
  assert.equal(normalizeInventoryLayout({ extraColumns: 3 }).extraColumns, 3)
})

test('黑名单规范化仅保留名称、基底和类别的非空规则', () => {
  assert.deepEqual(normalizeBagBlacklist([
    { field: 'name', keyword: '  神圣石 ' },
    { field: 'baseName', keyword: '戒指' },
    { field: 'category', keyword: '通货', enabled: false },
    { field: 'rarity', keyword: '传奇' },
    { field: 'name', keyword: ' ' }
  ]), [
    { field: 'name', keyword: '神圣石', matchMode: 'contains', enabled: true },
    { field: 'baseName', keyword: '戒指', matchMode: 'contains', enabled: true },
    { field: 'category', keyword: '通货', matchMode: 'contains', enabled: false }
  ])
})

test('物品头解析支持中文和英文复制格式', () => {
  assert.deepEqual(parseBagItemHeader('物品类别: 饰品\n稀 有 度: 稀有\n风暴之眼\n紫晶戒指\n--------\n物品等级: 84'), {
    category: '饰品', name: '风暴之眼', baseName: '紫晶戒指'
  })
  assert.deepEqual(parseBagItemHeader('Item Class: Stackable Currency\nRarity: Currency\nChaos Orb\n--------'), {
    category: 'Stackable Currency', name: 'Chaos Orb', baseName: ''
  })
  assert.equal(parseBagItemHeader('普通剪贴板文本'), null)
})

test('黑名单按指定字段和模式做不区分大小写的匹配', () => {
  const item = { name: 'Chaos Orb', baseName: '', category: 'Stackable Currency' }
  assert.deepEqual(findBagBlacklistMatch(item, [{ field: 'name', keyword: ' chaos ' }]), {
    field: 'name', keyword: 'chaos', matchMode: 'contains', enabled: true
  })
  assert.equal(findBagBlacklistMatch(item, [{ field: 'baseName', keyword: 'orb' }]), null)
  assert.deepEqual(findBagBlacklistMatch(item, [{ field: 'category', keyword: 'CURRENCY' }]), {
    field: 'category', keyword: 'CURRENCY', matchMode: 'contains', enabled: true
  })
  const toggledRule = { field: 'name', keyword: 'chaos', matchMode: 'contains', enabled: false }
  assert.equal(findBagBlacklistMatch(item, [toggledRule]), null)
  assert.deepEqual(findBagBlacklistMatch(item, [{ ...toggledRule, enabled: true }]), {
    field: 'name', keyword: 'chaos', matchMode: 'contains', enabled: true
  })

  const mapFragment = { name: '凡人的愤怒', baseName: '瓦尔碎片', category: '地图碎片' }
  assert.equal(findBagBlacklistMatch(mapFragment, [
    { field: 'category', keyword: '地图', matchMode: 'exact' }
  ]), null)
  assert.deepEqual(findBagBlacklistMatch({ ...mapFragment, category: ' 地图 ' }, [
    { field: 'category', keyword: '地图', matchMode: 'exact' }
  ]), { field: 'category', keyword: '地图', matchMode: 'exact', enabled: true })
  assert.ok(findBagBlacklistMatch(mapFragment, [
    { field: 'category', keyword: '地图', matchMode: 'contains' }
  ]))
  assert.equal(normalizeBagBlacklist([
    { field: 'category', keyword: '地图', matchMode: 'unknown' }
  ])[0].matchMode, 'contains')
})

test('运行配置包含模板区域、网格、黑名单和全局自动操作等待', () => {
  const config = buildBagRuntimeConfig({
    forceUniqueStash: true,
    templates: {
      stashTitle: 's.png', inventoryTitle: 'i.png',
      stashRegion: { left: 1, top: 2, right: 3, bottom: 4 },
      inventoryRegion: { left: 5, top: 6, right: 7, bottom: 8 }
    },
    blacklist: [{ field: 'category', keyword: '通货', enabled: false }],
    inventoryLayout: {
      extraEnabled: true,
      extraColumns: 2,
      excludedSlots: [{ column: -2, row: 3 }]
    }
  }, {
    inventory: { startPos: { x: 10, y: 20 }, slotSize: { w: 30, h: 40 } },
    operationDelayMs: 180
  })
  assert.equal(config.templates.inventoryRegion.left, 5)
  assert.deepEqual(config.inventory.slotSize, { w: 30, h: 40 })
  assert.deepEqual(config.inventory.layout, {
    extraEnabled: true,
    extraColumns: 2,
    excludedSlots: [{ column: -2, row: 3 }]
  })
  assert.equal(config.blacklist[0].keyword, '通货')
  assert.equal(config.blacklist[0].matchMode, 'contains')
  assert.equal(config.blacklist[0].enabled, false)
  assert.equal(config.operationDelayMs, 180)
  assert.equal(config.forceUniqueStash, true)
  assert.equal(config.moduleEnabled, false)
  assert.equal(config.allflameReceiverEnabled, false)
  assert.equal('immediateStash' in config, false)
  assert.equal('showStashButtonOnlyWhenReady' in config, false)
  assert.equal('delays' in config, false)
})

test('背包运行配置不再补旧坐标并在输入前拒绝未配置网格', () => {
  const config = buildBagRuntimeConfig({
    templates: {
      stashTitle: 'stash.png',
      inventoryTitle: 'inventory.png',
      stashRegion: { left: 1, top: 1, right: 20, bottom: 20 },
      inventoryRegion: { left: 1, top: 1, right: 20, bottom: 20 }
    }
  }, {})
  assert.deepEqual(config.inventory.startPos, { x: 0, y: 0 })
  assert.deepEqual(config.inventory.slotSize, { w: 0, h: 0 })
  assert.equal(validateBagRuntimeConfig(config), '请先配置背包首格坐标')
})

test('背包页面提供额外背包与逐格禁用布局，并在模块启用后热更新', () => {
  const source = readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  assert.match(source, /背包格子布局/)
  assert.match(source, /inventory-region--extra/)
  assert.match(source, /v-for="column in extraColumns"/)
  assert.match(source, /v-for="column in nativeColumns"/)
  assert.match(source, /toggleExcludedSlot\(column, row\)/)
  assert.match(source, /清空选择/)
  assert.doesNotMatch(source, /:disabled="bagStore\.moduleEnabled"/)
  assert.match(source, /updateBagRuntimeConfig/)
  assert.doesNotMatch(source, /运行中修改从下一轮入库生效/)
  assert.match(source, /extraColumns[\s\S]*index - count/)
  assert.match(source, /BAG_BLACKLIST_MATCH_MODES/)
  assert.match(source, /BAG_BLACKLIST_MATCH_MODE_LABELS/)
  assert.match(source, /<el-table-column label="生效"/)
  assert.match(source, /:model-value="scope\.row\.enabled"/)
  assert.match(source, /@change="toggleBlacklistRule\(scope\.\$index, \$event\)"/)
  assert.match(source, /function toggleBlacklistRule\(index, enabled\)/)
  assert.match(source, /ruleIndex === index \? \{ \.\.\.rule, enabled: Boolean\(enabled\) \} : rule/)
  assert.match(source, /matchMode: draftRule\.value\.matchMode,[\s\S]*enabled: true/)
})

test('存取页面仅保留普通仓库入库并将永火接收舱收纳至过期赛季页', () => {
  const source = readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  const puzzleView = readFileSync(new URL('../src/domains/puzzle/PuzzleView.vue', import.meta.url), 'utf8')
  const allflameTab = readFileSync(new URL('../src/domains/puzzle/AllflameReceiverTab.vue', import.meta.url), 'utf8')
  assert.match(source, /传奇强入/)
  assert.match(source, /bagStore\.forceUniqueStash/)
  assert.match(source, /setForceUniqueStash\(forceUniqueStash\)[\s\S]*applyBagRuntimePatch\(\{ forceUniqueStash \}\)/)
  assert.doesNotMatch(source, /立即执行入库|满足条件显示|immediateStash|showStashButtonOnlyWhenReady/)
  assert.doesNotMatch(source, /active-text|inactive-text|inline-prompt/)
  assert.match(source, /QuestionFilled/)
  assert.match(source, /content="持续检测普通仓库与背包，并在游戏内提供自动入库按钮"/)
  assert.match(source, /aria-label="背包安全入库启用说明"/)
  assert.doesNotMatch(source, /永火接收舱一键入库|allflameReceiverEnabled|allflameReceiverTitle/)
  assert.match(source, /aria-label="传奇强入说明"/)
  assert.match(source, /content="点击格子可切换是否执行自动入库。"/)
  assert.match(source, /aria-label="背包格子布局说明"/)
  assert.doesNotMatch(source, /<el-alert title="点击格子可切换是否执行自动入库。"/)
  assert.match(source, /content="命中任一规则的物品会留在背包；统计按扫描格数计算。"/)
  assert.match(source, /aria-label="物品黑名单说明"/)
  assert.doesNotMatch(source, /运行中修改从下一轮入库生效|新规则从下一轮入库生效|识别模板已移动/)
  assert.match(puzzleView, /过期赛季/)
  assert.match(puzzleView, /S30 海图/)
  assert.match(puzzleView, /S30 永火接收舱/)
  assert.match(puzzleView, /AllflameReceiverTab/)
  assert.match(allflameTab, /永火接收舱一键入库/)
  assert.match(allflameTab, /bagStore\.allflameReceiverEnabled/)
  assert.match(allflameTab, /type="allflameReceiverTitle"/)
  assert.match(allflameTab, /region-key="allflameReceiverRegion"/)
})

test('Python 黑名单支持精确匹配、旧规则迁移和单项启停', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
item = {"name": "凡人的愤怒", "baseName": "瓦尔碎片", "category": "地图碎片"}
exact = module.find_blacklist_match(item, [{"field": "category", "keyword": "地图", "matchMode": "exact"}])
contains = module.find_blacklist_match(item, [{"field": "category", "keyword": "地图", "matchMode": "contains"}])
legacy = module.normalize_blacklist([{"field": "category", "keyword": "地图"}])
invalid = module.normalize_blacklist([{"field": "category", "keyword": "地图", "matchMode": "unknown"}])
disabled_rules = module.normalize_blacklist([{"field": "category", "keyword": "地图", "enabled": False}])
disabled = module.find_blacklist_match(item, [{"field": "category", "keyword": "地图", "matchMode": "contains", "enabled": False}])
reenabled = module.find_blacklist_match(item, [{"field": "category", "keyword": "地图", "matchMode": "contains", "enabled": True}])
print(json.dumps({"exact": exact, "contains": contains, "legacy": legacy, "invalid": invalid, "disabled_rules": disabled_rules, "disabled": disabled, "reenabled": reenabled}, ensure_ascii=False))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    exact: null,
    contains: { field: 'category', keyword: '地图', matchMode: 'contains', enabled: true },
    legacy: [{ field: 'category', keyword: '地图', matchMode: 'contains', enabled: true }],
    invalid: [{ field: 'category', keyword: '地图', matchMode: 'contains', enabled: true }],
    disabled_rules: [{ field: 'category', keyword: '地图', matchMode: 'contains', enabled: false }],
    disabled: null,
    reenabled: { field: 'category', keyword: '地图', matchMode: 'contains', enabled: true }
  })
})

test('自动操作等待补齐默认值、保留用户非负值并按优先级迁移旧配置', () => {
  assert.equal(normalizeOperationDelay(undefined), 40)
  assert.equal(normalizeOperationDelay('invalid'), 40)
  assert.equal(normalizeOperationDelay(null), 40)
  assert.equal(normalizeOperationDelay('  '), 40)
  assert.equal(normalizeOperationDelay(-1), 40)
  assert.equal(normalizeOperationDelay(0), 0)
  assert.equal(normalizeOperationDelay(900), 900)
  assert.equal(normalizeOperationDelay(12.5), 12.5)
  assert.equal(normalizeOperationDelay(125), 125)
  assert.deepEqual(OPERATION_DELAY, { default: 40 })
  assert.equal(OPERATION_TIMING_VERSION, 4)
  assert.equal(migrateOperationDelay({ operationDelayMs: 120 }, { transferDelayMs: 200 }), 120)
  assert.equal(migrateOperationDelay({ operationDelayMs: 80 }), 40)
  assert.equal(migrateOperationDelay({ operationDelayMs: 80, operationTimingVersion: 3 }), 80)
  assert.equal(migrateOperationDelay({}, { transferDelayMs: 200 }), 200)
  assert.equal(migrateOperationDelay({}, { transferDelayMs: 80 }), 40)
  assert.equal(migrateOperationDelay({ delays: { mouseMove: 2000, action: 50, clipboardRead: 100 } }), 100)
  assert.equal(migrateOperationDelay({ delays: { mouseMove: 100, action: 50, clipboardRead: 100 } }), 40)
  assert.equal(migrateOperationDelay({}, {}), 40)
})

test('结构化事件解析器支持跨 chunk 行并忽略普通日志', () => {
  const events = []
  const logs = []
  const parse = createEventLineParser((event) => events.push(event), (line) => logs.push(line))
  parse('普通日志\nEVENT {"event":"stash-pro')
  parse('gress","progress":50}\n')
  assert.deepEqual(events, [{ event: 'stash-progress', progress: 50 }])
  assert.deepEqual(logs, ['普通日志'])
})

test('检测状态只更新手动门禁，不会返回自动启动信号', () => {
  const state = new BagSessionController()
  assert.equal(state.setReady(true), undefined)
  assert.equal(state.beginManual().success, true)
  assert.equal(state.beginManual().success, false)
  state.finishStash()
  state.setReady(false)
  assert.equal(state.beginManual().success, false)
})

test('手动入库要求检测就绪且游戏位于前台', () => {
  const state = new BagSessionController()
  state.setReady(true, false)
  assert.equal(state.beginManual().success, false)
  state.setReady(true, true)
  assert.equal(state.beginManual().success, true)
  state.finishStash()
  assert.equal(state.beginManual().success, true)
})

test('Python 检测状态需要连续两次命中或丢失才切换并过滤单帧抖动', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
state = (False, 0, 0)
changes = []
for matched in [True, False, True, True, False, True, False, False]:
    ready, hits, misses, changed = module.advance_detection_state(*state, matched)
    state = (ready, hits, misses)
    changes.append([ready, changed])
print(json.dumps(changes))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    [false, false], [false, false], [false, false], [true, true],
    [true, false], [true, false], [true, false], [false, true]
  ])
})

test('Python 持续检测在游戏后台跳过截图匹配并在回到前台后重新稳定识别', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
events = []
sleeps = []
focus = iter([False, False, True, True])
class Matcher:
    valid = True
    checks = 0
    def __init__(self, config): pass
    def check_interface(self):
        Matcher.checks += 1
        return True, {"stashScore": 1, "inventoryScore": 1}
module.InterfaceMatcher = Matcher
module.is_game_foreground = lambda: next(focus)
module.get_game_client_bounds = lambda: {"left": 1}
module.emit = lambda event, **payload: events.append({"event": event, **payload})
def sleep(delay):
    sleeps.append(delay)
    if Matcher.checks >= 2:
        module.is_running = False
module.time.sleep = sleep
result = module.run_detection({})
print(json.dumps({"result": result, "checks": Matcher.checks, "events": events, "sleeps": sleeps}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const values = JSON.parse(result.stdout)
  assert.equal(values.result, 0)
  assert.equal(values.checks, 2)
  assert.equal(values.events[0].foreground, false)
  assert.equal(values.events.at(-1).ready, true)
  assert.equal(values.events.at(-1).foreground, true)
  assert.deepEqual(values.sleeps, [0.35, 0.1, 0.1])
})

test('Python 入库启动时只校验游戏前台，运行中失焦会停止且释放输入', () => {
  const source = readFileSync(new URL('../src/assets/scripts/bag_auto_stash_template.py', import.meta.url), 'utf8')
  assert.match(source, /def run_stash\(config\):[\s\S]*?if not is_game_foreground\(\):[\s\S]*?game-not-foreground/)
  assert.match(source, /def move\(self, x, y\):[\s\S]*?if not is_game_foreground\(\):[\s\S]*?stop_for_foreground_loss\(self\)/)
  assert.match(source, /def begin_ctrl\(self\):[\s\S]*?if not is_game_foreground\(\):[\s\S]*?self\.press_key\(Key\.ctrl\)[\s\S]*?if not is_game_foreground\(\):/)
  assert.match(source, /def _send_copy\(self, ctrl_held=False\):[\s\S]*?if not self\.begin_ctrl\(\):/)
  assert.match(source, /def click_with_ctrl\(self\):[\s\S]*?if not self\.begin_ctrl\(\):/)
})

test('Python 检测模式使用 Electron 约定的错误事件名', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps([module.error_event("detect"), module.error_event("stash")]))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['detection-error', 'stash-error'])
})

test('Python 可从中文路径加载仓库和背包标题模板', () => {
  const pythonPath = detectPythonPathWithModules(['cv2', 'numpy'])
  assert.ok(pythonPath, '应找到具备 cv2 和 numpy 的 Python')
  const code = `
import cv2, importlib.util, json, os, sys, tempfile
import numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
with tempfile.TemporaryDirectory(prefix="背包模板-") as root:
    template_dir = os.path.join(root, "标题截图")
    os.makedirs(template_dir)
    paths = [os.path.join(template_dir, "仓库标题.png"), os.path.join(template_dir, "背包标题.png")]
    encoded = cv2.imencode(".png", np.full((8, 12), 127, dtype=np.uint8))[1].tobytes()
    for image_path in paths:
        with open(image_path, "wb") as image_file:
            image_file.write(encoded)
    matcher = module.InterfaceMatcher({"templates": {"stash_title": paths[0], "inventory_title": paths[1]}})
    print(json.dumps({"valid": matcher.valid, "shapes": [list(matcher.templates[name].shape) for name in ("stash", "inventory")]}))
`
  const result = spawnSync(pythonPath, ['-c', code], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { valid: true, shapes: [[8, 12], [8, 12]] })
})

test('Python 独立规范化全局自动操作等待', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps([module.normalize_operation_delay(None), module.normalize_operation_delay(0), module.normalize_operation_delay(900), module.normalize_operation_delay("bad")]))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [40, 0, 900, 40])
})

test('Python 自动操作等待只作为悬停，剪贴板使用固定确认等待', () => {
  const code = `
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.mouse = types.SimpleNamespace(Controller=lambda: object())
module.keyboard = types.SimpleNamespace(Controller=lambda: object())
module.apply_fixed_timing({"fixed_timing":{"clipboard_confirm_ms":10,"release_settle_ms":10}})
controller = module.InputController({"operation_delay_ms": 180})
print(json.dumps([controller.mouse_move_delay, controller.clipboard_delay, controller.release_settle]))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [0.18, 0.01, 0.01])
})

test('Python Ctrl+C 与 Ctrl+点击按固定内部时序且 Ctrl 最后释放', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

clock = [0.0]
events = []
def advance(seconds):
    clock[0] += max(float(seconds), 0.001)
    events.append(("sleep", round(max(float(seconds), 0.001), 3)))
module.time.sleep = advance
module.time.monotonic = lambda: clock[0]
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True

class Keyboard:
    def press(self, key): events.append(("key-down", str(key)))
    def release(self, key): events.append(("key-up", str(key)))
class Mouse:
    def press(self, button): events.append(("mouse-down", str(button)))
    def release(self, button): events.append(("mouse-up", str(button)))

controller = module.InputController.__new__(module.InputController)
controller.keyboard = Keyboard()
controller.mouse = Mouse()
controller.release_settle = module.RELEASE_SETTLE_SECONDS
controller.ctrl_release_delay = controller.release_settle
controller.pressed_keys = set()
controller.pressed_buttons = set()

controller._send_copy()
copy_events = list(events)
copy_sleeps = [seconds for kind, seconds in copy_events if kind == "sleep"]
clock[0] = 0.0
events.clear()
controller.ctrl_click()
click_events = list(events)
click_sleeps = [seconds for kind, seconds in click_events if kind == "sleep"]
controller.release_all()
controller.release_all()
post_cleanup_events = list(events)

print(json.dumps({
    "copy": [[kind, name] for kind, name in copy_events if kind != "sleep"],
    "copySleeps": copy_sleeps,
    "click": [[kind, name] for kind, name in click_events if kind != "sleep"],
    "clickSleeps": click_sleeps,
    "postCleanup": [[kind, name] for kind, name in post_cleanup_events if kind != "sleep"]
}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    copy: [['key-down', 'Key.ctrl'], ['key-down', 'c'], ['key-up', 'c'], ['key-up', 'Key.ctrl']],
    copySleeps: [0.02, 0.015, 0.01, 0.01],
    click: [['key-down', 'Key.ctrl'], ['mouse-down', 'Button.left'], ['mouse-up', 'Button.left'], ['key-up', 'Key.ctrl']],
    clickSleeps: [0.02, 0.015, 0.01, 0.01],
    postCleanup: [['key-down', 'Key.ctrl'], ['mouse-down', 'Button.left'], ['mouse-up', 'Button.left'], ['key-up', 'Key.ctrl']]
  })
})

test('Python Ctrl 未实际生效时不发送左键，异常清理先释放鼠标再释放修饰键', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.time.sleep = lambda _seconds: None
module.is_game_foreground = lambda: True

events = []
class Keyboard:
    def press(self, key): events.append(("key-down", str(key)))
    def release(self, key): events.append(("key-up", str(key)))
class Mouse:
    def press(self, button): events.append(("mouse-down", str(button)))
    def release(self, button): events.append(("mouse-up", str(button)))

controller = module.InputController.__new__(module.InputController)
controller.keyboard = Keyboard()
controller.mouse = Mouse()
controller.release_settle = module.RELEASE_SETTLE_SECONDS
controller.ctrl_release_delay = module.MODIFIER_SETTLE_SECONDS
controller.pressed_keys = set()
controller.pressed_buttons = set()

module.is_ctrl_pressed = lambda: False
result = controller.ctrl_click()
rejected_events = list(events)

events.clear()
module.is_ctrl_pressed = lambda: True
def fail_after_mouse_down(_seconds):
    if events and events[-1][0] == "mouse-down":
        raise RuntimeError("injected failure")
module.time.sleep = fail_after_mouse_down
failed_result = controller.ctrl_click()

print(json.dumps({
    "result": result,
    "rejected": rejected_events,
    "failedResult": failed_result,
    "failed": events
}))
`
  const result = runPython(code)
  assert.equal(result.result, false)
  assert.equal(result.rejected.some(([kind]) => kind.startsWith('mouse-down')), false)
  assert.equal(result.failedResult, false)
  const mouseUp = result.failed.findIndex(([kind, name]) => kind === 'mouse-up' && name === 'Button.left')
  const ctrlUp = result.failed.findIndex(([kind, name]) => kind === 'key-up' && name === 'Key.ctrl')
  assert.ok(mouseUp >= 0 && ctrlUp > mouseUp)
})

test('Python 强制入库按鼠标、Shift、Ctrl 顺序释放并覆盖失焦与异常清理', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

def run_case(focus_values, fail_after_mouse=False):
    events = []
    focus = iter(focus_values)
    module.is_running = True
    module.runtime_stop_reason = ""
    module.is_game_foreground = lambda: next(focus, focus_values[-1])
    module.is_ctrl_pressed = lambda: True
    def advance(_seconds):
        if fail_after_mouse and events and events[-1][0] == "mouse-down":
            raise RuntimeError("injected failure")
    module.time.sleep = advance
    class Keyboard:
        def press(self, key): events.append(("key-down", str(key)))
        def release(self, key): events.append(("key-up", str(key)))
    class Mouse:
        def press(self, button): events.append(("mouse-down", str(button)))
        def release(self, button): events.append(("mouse-up", str(button)))
    controller = module.InputController.__new__(module.InputController)
    controller.keyboard = Keyboard()
    controller.mouse = Mouse()
    controller.release_settle = module.RELEASE_SETTLE_SECONDS
    controller.ctrl_release_delay = module.MODIFIER_SETTLE_SECONDS
    controller.pressed_keys = set()
    controller.pressed_buttons = set()
    result = controller.ctrl_shift_click()
    controller.release_all()
    return {"result": result, "reason": module.runtime_stop_reason, "events": events}

print(json.dumps({
    "success": run_case([True, True, True]),
    "blurred": run_case([True, True, False]),
    "failed": run_case([True, True, True], True),
}))
`
  const result = runPython(code)
  assert.equal(result.success.result, true)
  assert.deepEqual(result.success.events, [
    ['key-down', 'Key.ctrl'],
    ['key-down', 'Key.shift'],
    ['mouse-down', 'Button.left'],
    ['mouse-up', 'Button.left'],
    ['key-up', 'Key.shift'],
    ['key-up', 'Key.ctrl']
  ])
  assert.equal(result.blurred.result, false)
  assert.equal(result.blurred.reason, 'game-not-foreground')
  assert.deepEqual(result.blurred.events.slice(-2), [
    ['key-up', 'Key.shift'],
    ['key-up', 'Key.ctrl']
  ])
  assert.equal(result.failed.result, false)
  const mouseUp = result.failed.events.findIndex(([kind, name]) => kind === 'mouse-up' && name === 'Button.left')
  const shiftUp = result.failed.events.findIndex(([kind, name]) => kind === 'key-up' && name === 'Key.shift')
  const ctrlUp = result.failed.events.findIndex(([kind, name]) => kind === 'key-up' && name === 'Key.ctrl')
  assert.ok(mouseUp >= 0 && shiftUp > mouseUp && ctrlUp > shiftUp)
})

test('Python 类型受限物品不会被清理事件拿起并放进第五个判空格', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
restricted = "Item Class: Maps\\nRarity: Rare\\nRestricted Map\\n--------"
state = {"ctrl": False, "held": False, "placed": None, "current": None, "clicks": 0}
class Keyboard:
    def press(self, key):
        if str(key) == "Key.ctrl": state["ctrl"] = True
    def release(self, key):
        if str(key) == "Key.ctrl": state["ctrl"] = False
class Mouse:
    def press(self, button): pass
    def release(self, button):
        if str(button) != "Button.left": return
        state["clicks"] += 1
        if state["ctrl"]:
            return
        if state["held"]:
            state["placed"] = state["current"]
            state["held"] = False
        elif state["current"] == (0, 0):
            state["held"] = True

controller = module.InputController.__new__(module.InputController)
controller.keyboard = Keyboard()
controller.mouse = Mouse()
controller.release_settle = module.RELEASE_SETTLE_SECONDS
controller.ctrl_release_delay = module.MODIFIER_SETTLE_SECONDS
controller.pressed_keys = set()
controller.pressed_buttons = set()
def move(x, y): state["current"] = (x, y); return True
controller.move = move
controller.copy_item_text = lambda: ("copied", restricted) if state["current"] == (0, 0) else ("empty", "")
module.InputController = lambda _config: controller
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: state["ctrl"]
module.emit = lambda *_args, **_kwargs: None
code = module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
    "emptySlotThreshold": 5
}})
print(json.dumps({"code": code, **state}))
`
  const result = runPython(code)
  assert.equal(result.code, 0)
  assert.equal(result.clicks, 1)
  assert.equal(result.held, false)
  assert.equal(result.placed, null)
  assert.deepEqual(result.current, [1, 0])
})

test('Python 复制确认要求内容实际变化，残留旧文本不判为复制到物品', () => {
  const code = `
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
class FakeTime:
    def __init__(self):
        self.now = 0.0
    def monotonic(self):
        self.now += 0.1
        return self.now
    def sleep(self, _value):
        pass
module.time = FakeTime()
module.is_running = True
module.is_game_foreground = lambda: True
module.CLIPBOARD_POLL_INTERVAL_SECONDS = 0.01
controller = module.InputController.__new__(module.InputController)
controller.clipboard_delay = 1.0
controller._send_copy = lambda ctrl_held=False: True
def run(pastes, seqs):
    paste_iter = iter(pastes)
    seq_iter = iter(seqs)
    module.pyperclip = types.SimpleNamespace(paste=lambda: next(paste_iter))
    module.clipboard_sequence_number = lambda: next(seq_iter)
    return controller._copy_item_text_once(False)
print(json.dumps({
    "stale": run(["旧物品文本"] * 20, [1] + [1] * 20),
    "copied": run(["旧物品文本", "新物品文本"], [1, 2]),
    "identical": run(["相同物品文本"] * 20, [1, 2] + [2] * 20),
    "empty": run(["旧物品文本", ""], [1, 2]),
    "empty_no_seq": run(["旧物品文本", ""], [None, None])
}, ensure_ascii=False))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const outcome = JSON.parse(result.stdout)
  assert.deepEqual(outcome.stale, ['no-response', ''])
  assert.deepEqual(outcome.copied, ['copied', '新物品文本'])
  assert.deepEqual(outcome.identical, ['copied', '相同物品文本'])
  assert.deepEqual(outcome.empty, ['empty', ''])
  assert.deepEqual(outcome.empty_no_seq, ['empty', ''])
})

test('Python 永火接收舱与背包连续两次匹配后独立就绪', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
events = []
class Matcher:
    valid = True
    checks = 0
    def __init__(self, config): pass
    def check_interface(self):
        Matcher.checks += 1
        return {
            "stashMatched": False,
            "rewardMatched": False,
            "inventoryMatched": True,
            "allflameReceiverMatched": True
        }, {"stashScore": 0, "inventoryScore": 1, "rewardScore": 0, "allflameReceiverScore": 1}
module.InterfaceMatcher = Matcher
module.is_game_foreground = lambda: True
module.get_game_client_bounds = lambda: {"left": 1}
module.emit = lambda event, **payload: events.append({"event": event, **payload})
def sleep(_delay):
    if Matcher.checks >= 2:
        module.is_running = False
module.time.sleep = sleep
result = module.run_detection({})
print(json.dumps({"result": result, "events": events}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const values = JSON.parse(result.stdout)
  assert.equal(values.result, 0)
  assert.equal(values.events[1].allflameReceiverReady, false)
  assert.equal(values.events.at(-1).ready, false)
  assert.equal(values.events.at(-1).stashReady, false)
  assert.equal(values.events.at(-1).allflameReceiverReady, true)
})

test('永火接收舱设置独立迁移并按已启用目标校验模板', () => {
  const settings = normalizeBagSettings({
    allflameReceiverEnabled: true,
    templates: {
      inventoryTitle: 'inventory.png',
      allflameReceiverTitle: 'receiver.png',
      inventoryRegion: { left: 1, top: 1, right: 10, bottom: 10 },
      allflameReceiverRegion: { left: 2, top: 2, right: 12, bottom: 12 }
    }
  })
  assert.equal(settings.moduleEnabled, false)
  assert.equal(settings.allflameReceiverEnabled, true)
  assert.equal(settings.templates.allflameReceiverCapture, null)

  const config = buildBagRuntimeConfig(settings, {
    inventory: { startPos: { x: 10, y: 20 }, slotSize: { w: 30, h: 40 } }
  })
  assert.equal(validateBagRuntimeConfig(config), '')
  assert.equal(validateBagRuntimeConfig({
    ...config,
    templates: { ...config.templates, allflameReceiverTitle: '' }
  }), '请先配置永火接收舱标题模板')
})

test('Python Ctrl+C 无响应一次即判空格，不再重复确认', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
text = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------"
def run(responses):
    controller = module.InputController.__new__(module.InputController)
    values = iter(responses)
    calls = {"count": 0}
    def attempt(_ctrl_held=False, _clear_first=False):
        calls["count"] += 1
        return next(values)
    controller._copy_item_text_once = attempt
    return [*controller.copy_item_text(), calls["count"]]
print(json.dumps([
    run([("no-response", "")]),
    run([("copied", text)]),
    run([("empty", "")])
]))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    ['empty', '', 1],
    ['copied', 'Item Class: Currency\nRarity: Currency\nChaos Orb\n--------', 1],
    ['empty', '', 1]
  ])
})

test('Python 只确认达到配置阈值的末尾连续空格，零散无响应改记为未识别', () => {
  const code = `
import importlib.util, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
statuses = iter(["empty", "empty", "copied", "empty", "empty", "empty", "empty", "empty"])
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    def __init__(self, config): pass
    def move(self, x, y): return True
    def copy_item_text(self):
        status = next(statuses)
        return (status, "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------" if status == "copied" else "")
    def ctrl_click(self): return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True
raise SystemExit(module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1}, "emptySlotThreshold": 4
}}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const events = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line.slice(6)))
  const completed = events.at(-1)
  assert.equal(completed.event, 'stash-completed')
  assert.equal(completed.reason, 'consecutive-empty-threshold')
  assert.equal(completed.scannedSlots, 7)
  assert.equal(completed.emptySlots, 4)
  assert.equal(completed.unreadableSlots, 2)
  assert.equal(completed.stashedSlots, 1)
  assert.equal('failedSlots' in completed, false)
  assert.equal(events.filter((event) => event.event === 'stash-progress').length, 7)
})

test('Python 扫描计划先原生后额外，并从最左额外列向原生方向排列', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
phases = module.build_scan_phases({"layout": {
    "extraEnabled": True,
    "extraColumns": 6,
    "excludedSlots": [{"column": 0, "row": 0}, {"column": -6, "row": 4}]
}})
print(json.dumps({
    "sizes": [len(phase) for phase in phases],
    "native": [[phases[0][0]["column"], phases[0][0]["row"]], [phases[0][-1]["column"], phases[0][-1]["row"]]],
    "extra": [[phases[1][0]["column"], phases[1][0]["row"]], [phases[1][-1]["column"], phases[1][-1]["row"]]],
    "excluded": [phases[0][0]["excluded"], phases[1][4]["excluded"]]
}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    sizes: [60, 30],
    native: [[0, 0], [11, 4]],
    extra: [[-6, 0], [-1, 4]],
    excluded: [true, true]
  })
})

test('Python 原生完整扫描后按负列坐标扫描额外背包', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
text = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------"
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    moves = []
    confirming = False
    def __init__(self, config): pass
    def move(self, x, y): Controller.moves.append([x, y]); return True
    def copy_item_text(self):
        if Controller.confirming:
            Controller.confirming = False
            return "empty", ""
        return "copied", text
    def ctrl_click(self): Controller.confirming = True; return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True
module.run_stash({"inventory": {
    "startPos": {"x": 100, "y": 200},
    "slotSize": {"w": 10, "h": 20},
    "layout": {"extraEnabled": True, "extraColumns": 2, "excludedSlots": []}
}})
print(json.dumps({
    "count": len(Controller.moves),
    "points": [Controller.moves[0], Controller.moves[59], Controller.moves[60], Controller.moves[-1]]
}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const summary = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.deepEqual(summary, {
    count: 70,
    points: [[100, 200], [210, 280], [80, 200], [90, 280]]
  })
})

test('Python 禁用格零操作并中断空格计数，阶段边界也重置候选空格', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
text = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------"
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    moves = []
    calls = 0
    statuses = []
    confirming = False
    def __init__(self, config): pass
    def move(self, x, y): Controller.moves.append([x, y]); return True
    def copy_item_text(self):
        if Controller.confirming:
            Controller.confirming = False
            return "empty", ""
        status = Controller.statuses[Controller.calls] if Controller.calls < len(Controller.statuses) else "copied"
        Controller.calls += 1
        return status, text if status == "copied" else ""
    def ctrl_click(self): Controller.confirming = True; return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True

Controller.statuses = ["empty", "empty", "empty", "copied"]
module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
    "layout": {"excludedSlots": [{"column": 0, "row": 2}]}
}})
excluded_case = {"moves": len(Controller.moves), "containsExcluded": [0, 2] in Controller.moves}

Controller.moves = []
Controller.calls = 0
Controller.confirming = False
Controller.statuses = ["copied"] * 58 + ["empty", "empty", "empty", "copied"]
module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
    "layout": {"extraEnabled": True, "extraColumns": 2}
}})
boundary_case = {"moves": len(Controller.moves), "extraFirst": Controller.moves[60]}
print(json.dumps({"excluded": excluded_case, "boundary": boundary_case}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const summary = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.deepEqual(summary, {
    excluded: { moves: 59, containsExcluded: false },
    boundary: { moves: 70, extraFirst: [-2, 0] }
  })
})

test('原生阶段连续空格达到配置阈值时不进入额外背包', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    moves = []
    def __init__(self, config): pass
    def move(self, x, y): Controller.moves.append([x, y]); return True
    def copy_item_text(self): return "empty", ""
    def ctrl_click(self): return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True
module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
    "emptySlotThreshold": 4,
    "layout": {"extraEnabled": True, "extraColumns": 6}
}})
print(json.dumps(Controller.moves))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)), [[0, 0], [0, 1], [0, 2], [0, 3]])
})

test('Electron 运行配置显式透传背包布局', () => {
  const source = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(source, /inventory:[\s\S]*layout: config\.inventory\?\.layout \|\| \{\}/)
})

function fakeDetectionChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  return child
}

test('检测进程收到首个状态后才确认启动成功', async () => {
  const child = fakeDetectionChild()
  const startup = waitForDetectionStartup(child, { timeoutMs: 100 })
  child.stdout.emit('data', 'EVENT {"event":"detection-state","ready":false}\n')
  await startup
})

test('检测进程启动阶段保留结构化错误和真实退出信息', async () => {
  const structured = fakeDetectionChild()
  const structuredStartup = waitForDetectionStartup(structured, { timeoutMs: 100 })
  structured.stdout.emit('data', 'EVENT {"event":"detection-error","reason":"Python 依赖缺失: cv2"}\n')
  await assert.rejects(structuredStartup, /Python 依赖缺失: cv2/)

  const exited = fakeDetectionChild()
  const exitedStartup = waitForDetectionStartup(exited, {
    timeoutMs: 100,
    getFailureReason: (code) => describeDetectionExit({ code, stderr: 'import failed' })
  })
  exited.emit('close', 2)
  await assert.rejects(exitedStartup, /import failed/)
  assert.equal(describeDetectionExit({ code: 3 }), '检测进程异常退出（退出码 3）')
  assert.equal(describeDetectionExit({ code: 0 }), 'process-ended')
})

test('Python 探测器选择满足指定模块的解释器并缓存结果', () => {
  const pythonPath = detectPythonPathWithModules(['sys', 'json'])
  assert.ok(pythonPath, '应找到具备标准库的 Python')
  assert.equal(detectPythonPathWithModules(['sys', 'json']), pythonPath)
  const result = spawnSync(pythonPath, ['-c', 'import sys, json'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('检测成功后清除历史停止原因', () => {
  const source = readFileSync(new URL('../src/utils/bagService.js', import.meta.url), 'utf8')
  assert.match(source, /setDetectionStatus\(true\)[\s\S]*setStopReason\(''\)/)
  assert.match(source, /transfer-unconfirmed['"]:\s*['"]无法确认物品已转移，已安全停止/)
})

test('Python 入库对空格、无效文本和安全门禁采用失败关闭策略', () => {
  const source = readFileSync(scriptUrl, 'utf8')
  const action = source.slice(source.indexOf('def run_stash(config):'))
  assert.match(source, /clipboard_sequence_number\(\)/)
  assert.match(source, /copy_status == "empty"[\s\S]*emptySlots/)
  assert.match(source, /item is None:[\s\S]*unreadableSlots/)
  assert.match(source, /transferred, reason = transfer_stash_item\([\s\S]*controller, item, force_unique_stash\)[\s\S]*stashedSlots/)
  assert.doesNotMatch(source, /same_item|failedSlots/)
  assert.match(source, /if not is_game_foreground\(\):[\s\S]*game-not-foreground/)
  assert.doesNotMatch(action, /InterfaceMatcher|check_interface|interface-lost/)
  assert.match(source, /def run_detection\(config\):[\s\S]*InterfaceMatcher\(config\)[\s\S]*check_interface\(\)/)
  assert.match(source, /finally:[\s\S]*controller\.release_all\(\)/)
  assert.ok(source.indexOf('if not is_game_foreground():') < source.indexOf('transfer_stash_item('))
})

test('检测脚本启用 faulthandler 并为异常输出完整堆栈', () => {
  const source = readFileSync(scriptUrl, 'utf8')
  assert.match(source, /import faulthandler[\s\S]*faulthandler\.enable\(\)[\s\S]*import cv2/)
  const detection = source.slice(source.indexOf('def run_detection(config):'), source.indexOf('def abort('))
  assert.match(detection, /print\(traceback\.format_exc\(\), file=sys\.stderr, flush=True\)[\s\S]*emit\("detection-error"/)
  const main = source.slice(source.indexOf('def main():'))
  assert.match(main, /print\(traceback\.format_exc\(\), file=sys\.stderr, flush=True\)/)
})

test('协调器记录检测进程意外退出并透传 exitCode 到诊断事件', () => {
  const coordinator = readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
  assert.match(coordinator, /检测进程意外退出 code=\$\{code\}/)
  assert.match(coordinator, /exitCode: Number\.isFinite\(code\) \? code : null/)
  const bagIpc = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(bagIpc, /exitCode: Number\.isFinite\(state\.exitCode\) \? state\.exitCode : null/)
  const store = readFileSync(new URL('../src/stores/bag.js', import.meta.url), 'utf8')
  assert.match(store, /if \(Number\.isFinite\(exitCode\)\) metadataEntries\.exitCode = exitCode/)
  assert.match(store, /reportDiagnosticFailure\('bag', operation, diagnosticError, fallbackReason, metadata\)/)
})

test('协调器将退出证据持久化到结构化启动日志', () => {
  const coordinator = readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
  assert.match(coordinator, /constructor\(\{ python, fileWatcher, logger = console, titleRegistryPath = '', pythonLogBuffer = null(?:, initialReconcileDelayMs = 0)?(?:, onOcrFailed = null)? \} = \{\}\)/)
  assert.match(coordinator, /this\.logger = logger/)
  assert.match(coordinator, /phase: 'interface-detection-exit'/)
  assert.match(coordinator, /reasonCode: Number\.isFinite\(code\) \? `exit_code_\$\{code\}` : 'exit_code_unknown'/)
  assert.match(coordinator, /message: `code=\$\{code\} reason=\$\{reason\} stderr=\$\{stderr\.slice\(-3500\)\.trim\(\)\}`/)
  assert.match(coordinator, /phase: 'interface-detection-error'/)
  assert.match(coordinator, /message: `failureCode=\$\{event\.failureCode \|\| ''\} \$\{terminalReason\}`/)
  const main = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(main, /new InterfaceDetectionCoordinator\(\{[\s\S]*logger: startupLog[\s\S]*\}\)/)
})

test('协调器不把启动竞态与干净退出误报为异常退出', () => {
  const coordinator = readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
  const startCatch = coordinator.slice(coordinator.indexOf('await waitForDetectionStartup'))
  assert.match(startCatch, /catch \(error\) \{\s*\n\s*if \(this\.child !== child\) return this\.getState\(\)/)
  const closeStart = coordinator.indexOf("child.on('close'")
  const closeHandler = coordinator.slice(closeStart, coordinator.indexOf('try {', closeStart))
  assert.match(closeHandler, /code === 0 \? 'process-ended' : \(terminalReason \|\| describeDetectionExit/)
})

test('Python 物品头可靠识别中英文传奇稀有度', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
samples = [
    "物品类别: 项链\\n稀 有 度: 传奇\\n永恒诅咒\\n海灵护身符\\n--------",
    "Item Class: Rings\\nRarity: Unique\\nBlackheart\\nIron Ring\\n--------",
    "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------",
]
print(json.dumps([module.parse_item_header(text) for text in samples], ensure_ascii=False))
`
  assert.deepEqual(runPython(code), [
    { category: '项链', rarity: 'unique', name: '永恒诅咒', baseName: '海灵护身符', itemLevel: 0 },
    { category: 'Rings', rarity: 'unique', name: 'Blackheart', baseName: 'Iron Ring', itemLevel: 0 },
    { category: 'Currency', rarity: 'Currency', name: 'Chaos Orb', baseName: '', itemLevel: 0 }
  ])
})

test('共享单次转移只点击一次且不执行点击后复制', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Controller:
    def __init__(self, click=True):
        self.click = click
        self.clicks = 0
        self.releases = 0
    def ctrl_click(self):
        self.clicks += 1
        return self.click
    def copy_item_text(self): raise RuntimeError("must-not-copy-after-click")
    def release_all(self): self.releases += 1

cases = []
for click, stop_reason in (
    (True, ""),
    (False, "game-not-foreground"),
):
    module.runtime_stop_reason = stop_reason
    controller = Controller(click)
    confirmed, reason = module.transfer_item_once(controller)
    cases.append([confirmed, reason, controller.clicks, controller.releases])
print(json.dumps(cases))
`
  assert.deepEqual(runPython(code), [
    [true, '', 1, 1],
    [false, 'game-not-foreground', 1, 1]
  ])
})

test('传奇强制入库仅在首次点击后同一传奇持续仍存在时追加一次强制点击', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.time.sleep = lambda _seconds: None

unique_text = "Item Class: Rings\\nRarity: Unique\\nBlackheart\\nIron Ring\\n--------"
other_text = "Item Class: Rings\\nRarity: Unique\\nDoedre's Damning\\nPaua Ring\\n--------"
unique = module.parse_item_header(unique_text)
normal = {"category": "Currency", "rarity": "Currency", "name": "Chaos Orb", "baseName": ""}

class Controller:
    def __init__(self, statuses, click=True, force=True):
        self.statuses = list(statuses) if isinstance(statuses, list) else [statuses]
        self.click = click
        self.force = force
        self.clicks = 0
        self.copies = 0
        self.forced = 0
        self.releases = 0
        self.copy_ctrl_held = []
    def ctrl_click(self):
        self.clicks += 1
        return self.click
    def click_with_ctrl(self):
        self.clicks += 1
        return self.click
    def copy_item_text(self, ctrl_held=False, **kwargs):
        self.copies += 1
        self.copy_ctrl_held.append(ctrl_held)
        index = min(self.copies - 1, len(self.statuses) - 1)
        return self.statuses[index]
    def ctrl_shift_click(self):
        self.forced += 1
        return self.force
    def release_all(self): self.releases += 1

cases = []
for item, enabled, statuses, click, force, stop_reason in (
    (normal, True, ("copied", unique_text), True, True, ""),
    (unique, False, ("copied", unique_text), True, True, ""),
    (unique, True, ("empty", ""), True, True, ""),
    (unique, True, ("copied", other_text), True, True, ""),
    (unique, True, [("copied", unique_text), ("copied", unique_text), ("empty", "")], True, True, ""),
    (unique, True, ("copied", unique_text), True, True, ""),
    (unique, True, ("unreadable", ""), True, True, ""),
    (unique, True, ("copied", "not-an-item"), True, True, ""),
    (unique, True, ("copied", unique_text), False, True, "game-not-foreground"),
    (unique, True, ("copied", unique_text), True, False, "game-not-foreground"),
):
    module.runtime_stop_reason = stop_reason
    controller = Controller(statuses, click, force)
    confirmed, reason = module.transfer_stash_item(controller, item, enabled)
    cases.append([confirmed, reason, controller.clicks, controller.copies, controller.forced, controller.releases, controller.copy_ctrl_held])
print(json.dumps({"attempts": module.UNIQUE_TRANSFER_CONFIRM_ATTEMPTS, "cases": cases}))
`
  const { attempts, cases } = runPython(code)
  assert.equal(attempts, 4)
  assert.deepEqual(cases, [
    [true, '', 1, 0, 0, 1, []],
    [true, '', 1, 0, 0, 1, []],
    [true, '', 1, 1, 0, 1, [true]],
    [true, '', 1, 1, 0, 1, [true]],
    [true, '', 1, 3, 0, 1, [true, true, true]],
    [true, '', 1, 4, 1, 1, [true, true, true, true]],
    [false, 'transfer-unconfirmed', 1, 1, 0, 1, [true]],
    [false, 'transfer-unconfirmed', 1, 1, 0, 1, [true]],
    [false, 'game-not-foreground', 1, 0, 0, 1, []],
    [false, 'game-not-foreground', 1, 4, 1, 1, [true, true, true, true]]
  ])
})

test('传奇强制入库先等待正常放入生效再轮询确认，期间持续持有 Ctrl', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

unique_text = "Item Class: Rings\\nRarity: Unique\\nBlackheart\\nIron Ring\\n--------"
events = []
sleeps = []
clipboard = {"text": "old", "sequence": 0}
module.is_running = True
module.runtime_stop_reason = ""
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True
module.clipboard_sequence_number = lambda: clipboard["sequence"]
module.time.sleep = lambda seconds: sleeps.append(seconds)

class Clipboard:
    def copy(self, value):
        clipboard["text"] = value
        clipboard["sequence"] += 1
    def paste(self): return clipboard["text"]

class Keyboard:
    def press(self, key):
        events.append(("key-down", str(key)))
        if key == "c":
            clipboard["text"] = unique_text
            clipboard["sequence"] += 1
    def release(self, key): events.append(("key-up", str(key)))

class Mouse:
    def press(self, button): events.append(("mouse-down", str(button)))
    def release(self, button): events.append(("mouse-up", str(button)))

module.pyperclip = Clipboard()
controller = module.InputController.__new__(module.InputController)
controller.keyboard = Keyboard()
controller.mouse = Mouse()
controller.clipboard_delay = 0
controller.release_settle = module.RELEASE_SETTLE_SECONDS
controller.ctrl_release_delay = module.MODIFIER_SETTLE_SECONDS
controller.pressed_keys = set()
controller.pressed_buttons = set()

result = module.transfer_stash_item(
    controller, module.parse_item_header(unique_text), True)
print(json.dumps({
    "result": result,
    "events": events,
    "initialSettle": module.UNIQUE_TRANSFER_INITIAL_SETTLE_SECONDS,
    "pollSettle": module.UNIQUE_TRANSFER_CONFIRM_POLL_SECONDS,
    "sleeps": sleeps
}))
`

  const result = runPython(code)
  assert.deepEqual(result.result, [true, ''])
  assert.ok(result.sleeps.includes(result.initialSettle))
  assert.equal(result.sleeps.filter((value) => value === result.pollSettle).length, 3)
  assert.deepEqual(result.events, [
    ['key-down', 'Key.ctrl'],
    ['mouse-down', 'Button.left'],
    ['mouse-up', 'Button.left'],
    ['key-down', 'c'],
    ['key-up', 'c'],
    ['key-down', 'c'],
    ['key-up', 'c'],
    ['key-down', 'c'],
    ['key-up', 'c'],
    ['key-down', 'c'],
    ['key-up', 'c'],
    ['key-down', 'Key.shift'],
    ['mouse-down', 'Button.left'],
    ['mouse-up', 'Button.left'],
    ['key-up', 'Key.shift'],
    ['key-up', 'Key.ctrl']
  ])
})

test('共享取件确认最多三轮并在确认清空后立即停止', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Controller:
    def __init__(self, statuses, click=True):
        self.statuses = iter(statuses)
        self.click = click
        self.clicks = 0
        self.copies = 0
        self.releases = 0
        self.ctrl_sessions = 0
    def begin_ctrl(self):
        self.ctrl_sessions += 1
        return self.click
    def click_with_ctrl(self):
        self.clicks += 1
        return self.click
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        self.copies += 1
        return next(self.statuses)
    def release_all(self): self.releases += 1

item = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------"
cases = []
for statuses, click, stop_reason in (
    ([('empty', '')], True, ''),
    ([('copied', item), ('empty', '')], True, ''),
    ([('copied', item), ('copied', item), ('empty', '')], True, ''),
    ([('copied', item)] * 3, True, ''),
    ([('unreadable', '')], True, ''),
    ([('empty', '')], False, 'game-not-foreground'),
):
    module.runtime_stop_reason = stop_reason
    controller = Controller(statuses, click)
    confirmed, reason = module.transfer_pickup_item(controller)
    cases.append([confirmed, reason, controller.clicks, controller.copies, controller.ctrl_sessions, controller.releases])
print(json.dumps(cases))
`
  assert.deepEqual(runPython(code), [
    [true, '', 1, 1, 1, 1],
    [true, '', 2, 2, 1, 1],
    [true, '', 3, 3, 1, 1],
    [false, 'inventory-full', 3, 3, 1, 1],
    [false, 'transfer-unconfirmed', 1, 1, 1, 1],
    [false, 'game-not-foreground', 0, 0, 1, 1]
  ])
})

test('取件点击与判空共用一次 Ctrl 会话并在内部边界内立即确认', () => {
  const code = `
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

clock = [0.0]
events = []
copies = [0]
def advance(seconds):
    clock[0] += float(seconds)
module.time.sleep = advance
module.time.monotonic = lambda: clock[0]
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True
module.clipboard_sequence_number = lambda: copies[0]
module.pyperclip.copy = lambda _text: None
module.pyperclip.paste = lambda: "" if copies[0] > 0 else "old-text"

class Keyboard:
    def press(self, key): events.append(("key-down", str(key)))
    def release(self, key): events.append(("key-up", str(key)))
class Mouse:
    def press(self, button): events.append(("mouse-down", str(button)))
    def release(self, button): events.append(("mouse-up", str(button)))

module.keyboard = types.SimpleNamespace(Controller=Keyboard)
module.mouse = types.SimpleNamespace(Controller=Mouse)
controller = module.InputController({"operation_delay_ms": 50, "timing_mode": "adaptive", "adaptive_timeout_ms": 100})
module.InputController._send_copy = lambda self, ctrl_held=False: (copies.__setitem__(0, copies[0] + 1) or True)
confirmed, reason = module.transfer_pickup_item(controller)
print(json.dumps({
    "confirmed": confirmed,
    "reason": reason,
    "ctrlDown": events.count(("key-down", "Key.ctrl")),
    "ctrlUp": events.count(("key-up", "Key.ctrl")),
    "clicks": events.count(("mouse-down", "Button.left")),
    "elapsed": round(clock[0], 3)
}))
`
  const result = runPython(code)
  assert.deepEqual({ ...result, elapsed: undefined }, {
    confirmed: true, reason: '', ctrlDown: 1, ctrlUp: 1, clicks: 1, elapsed: undefined
  })
  assert.ok(result.elapsed < 0.35, `自适应输入耗时未降低：${result.elapsed}s`)
})

test('Python 每个安全物品只 Ctrl+点击一次并继续入库', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
text = "Item Class: Currency\\nRarity: Currency\\nChaos Orb\\n--------"
statuses = iter([("copied", text)] + [("empty", "")] * 5)
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    clicks = 0
    def __init__(self, config): pass
    def move(self, x, y): return True
    def copy_item_text(self): return next(statuses)
    def ctrl_click(self): Controller.clicks += 1; return True
    def release_all(self): pass
module.InterfaceMatcher = lambda _config: (_ for _ in ()).throw(RuntimeError("stash-action-must-not-match-title"))
module.InputController = Controller
module.is_game_foreground = lambda: True
code = module.run_stash({"inventory": {"startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1}}})
print(json.dumps({"code": code, "clicks": Controller.clicks}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trim().split(/\r?\n/)
  const summary = JSON.parse(lines.pop())
  const completed = JSON.parse(lines.at(-1).slice(6))
  assert.deepEqual(summary, { code: 0, clicks: 1 })
  assert.equal(completed.emptySlots, 5)
  assert.equal('failedSlots' in completed, false)
  assert.equal(completed.stashedSlots, 1)
})

test('Python 已知 2x3 物品入库后跳过剩余五格且保持逻辑进度', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
body = "Item Class: Body Armour\\nRarity: Rare\\nStorm Shell\\nAstral Plate\\n--------"
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    moves = []
    clicks = 0
    current = None
    removed = False
    def __init__(self, config): pass
    def move(self, x, y):
        Controller.current = (x, y)
        Controller.moves.append([x, y])
        return True
    def copy_item_text(self):
        if not Controller.removed and Controller.current in {(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2)}:
            return "copied", body
        return "empty", ""
    def ctrl_click(self):
        Controller.clicks += 1
        Controller.removed = True
        return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True
catalog = {"schemaVersion": 1, "items": {}, "categories": {
    "body armour": {"key": "body armour", "width": 2, "height": 3, "source": "bundled"}
}}
module.run_stash({"inventory": {
    "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
    "emptySlotThreshold": 60, "itemFootprints": catalog
}})
print(json.dumps({"moves": Controller.moves, "clicks": Controller.clicks}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trim().split(/\r?\n/)
  const summary = JSON.parse(lines.pop())
  const completed = JSON.parse(lines.at(-1).slice(6))
  assert.equal(summary.clicks, 1)
  assert.equal(summary.moves.length, 55)
  for (const point of [[0, 1], [0, 2], [1, 0], [1, 1], [1, 2]]) {
    assert.equal(summary.moves.some((move) => move[0] === point[0] && move[1] === point[1]), false)
  }
  assert.equal(completed.scannedSlots, 60)
  assert.equal(completed.stashedSlots, 1)
  assert.equal(completed.skippedOccupiedSlots, 5)
})

test('Python 占位解析覆盖多尺寸并对未知、越界和更早排除格回退', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
phase = module.build_scan_phases({"layout": {}})[0]
catalog = {"schemaVersion": 1, "items": {
    module.footprint_key("", "双手剑"): {"width": 2, "height": 4},
    module.footprint_key("", "单手剑"): {"width": 1, "height": 3},
    module.footprint_key("", "药剂"): {"width": 1, "height": 2},
    module.footprint_key("", "戒指"): {"width": 1, "height": 1}
}, "categories": {}}
def footprint(name):
    return module.resolve_item_footprint({"category": "测试", "name": name, "baseName": ""}, catalog)
target = {"column": 0, "row": 0, "excluded": False}
result = {
    "sizes": [footprint(name) for name in ["双手剑", "单手剑", "药剂", "戒指", "未知"]],
    "twoHandSlots": len(module.resolved_footprint_slots(target, footprint("双手剑"), phase, set())),
    "outOfBounds": len(module.resolved_footprint_slots(
        {"column": 11, "row": 4, "excluded": False}, footprint("双手剑"), phase, set())),
    "excludedBefore": len(module.resolved_footprint_slots(
        {"column": 1, "row": 1, "excluded": False}, {"width": 2, "height": 2}, phase, {(0, 0)}))
}
print(json.dumps(result, ensure_ascii=False))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    sizes: [
      { width: 2, height: 4 },
      { width: 1, height: 3 },
      { width: 1, height: 2 },
      { width: 1, height: 1 },
      null
    ],
    twoHandSlots: 8,
    outOfBounds: 0,
    excludedBefore: 0
  })
})

test('Python 黑名单多格物品保留且只识别一次', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
flask = "Item Class: Flask\\nRarity: Magic\\nGranite Flask\\n--------"
class Matcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self): return True, {}
class Controller:
    current = None
    moves = []
    clicks = 0
    def __init__(self, config): pass
    def move(self, x, y):
        Controller.current = (x, y)
        Controller.moves.append([x, y])
        return True
    def copy_item_text(self):
        return ("copied", flask) if Controller.current in {(0, 0), (0, 1)} else ("empty", "")
    def ctrl_click(self): Controller.clicks += 1; return True
    def release_all(self): pass
module.InterfaceMatcher = Matcher
module.InputController = Controller
module.is_game_foreground = lambda: True
module.run_stash({
    "blacklist": [{"field": "category", "keyword": "Flask", "matchMode": "exact"}],
    "inventory": {
        "startPos": {"x": 0, "y": 0}, "slotSize": {"w": 1, "h": 1},
        "emptySlotThreshold": 60,
        "itemFootprints": {"schemaVersion": 1, "items": {}, "categories": {
            "flask": {"width": 1, "height": 2}
        }}
    }
})
print(json.dumps({"moves": Controller.moves, "clicks": Controller.clicks}))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trim().split(/\r?\n/)
  const summary = JSON.parse(lines.pop())
  const completed = JSON.parse(lines.at(-1).slice(6))
  assert.equal(summary.clicks, 0)
  assert.equal(summary.moves.some((move) => move[0] === 0 && move[1] === 1), false)
  assert.equal(completed.blacklistedSlots, 1)
  assert.equal(completed.skippedOccupiedSlots, 1)
})

test('全局操作等待同步接口只更新下一轮运行配置，不重启检测器或重置会话', () => {
  const ipcSource = readFileSync(new URL('../electron/modules/ipc/bag.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const controllerSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const preloadSource = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const apiSource = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  assert.match(ipcSource, /ipcMain\.handle\('update-bag-operation-delay'[^\n]*updateOperationDelay\(value\)/)
  const handler = controllerSource.match(/updateOperationDelay\(value\) \{[\s\S]*?\n  \}/)?.[0] || ''
  assert.match(handler, /normalizeOperationDelay\(value\)/)
  assert.match(handler, /updateBagAutomationTiming\(\{/)
  assert.doesNotMatch(handler, /startDetectionProcess|reloadDetection|session\.reset/)
  assert.match(preloadSource, /updateBagOperationDelay/)
  assert.match(apiSource, /updateOperationDelay/)
})

test('完整背包运行时配置热更新检测并保留当前入库进程快照', () => {
  const ipcSource = readFileSync(new URL('../electron/modules/ipc/bag.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const controllerSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const preloadSource = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const apiSource = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  const bagView = readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  assert.match(ipcSource, /ipcMain\.handle\('update-bag-runtime-config'[^\n]*updateRuntimeConfig\(config\)/)
  const handler = controllerSource.match(/async updateRuntimeConfig\(config = \{\}\) \{[\s\S]*?\n  \}/)?.[0] || ''
  assert.match(handler, /interfaceDetection\.updateConfig\(candidate, 'bag'\)/)
  assert.match(handler, /detectionChanged/)
  assert.match(handler, /latestConfig = candidate/)
  assert.match(handler, /bagConfigRevision \+= 1/)
  assert.doesNotMatch(handler, /stopChild\(this\.stashProcess\)|this\.stashProcess = null/)
  assert.match(controllerSource, /const frozenConfig = (?:structuredClone|buildStashRunSnapshot)\(this\.latestConfig/)
  assert.match(preloadSource, /updateBagRuntimeConfig/)
  assert.match(apiSource, /updateRuntimeConfig/)
  assert.doesNotMatch(bagView, /:disabled="bagStore\.moduleEnabled"/)
  assert.doesNotMatch(bagView, /请先关闭模块再修改黑名单/)
  assert.doesNotMatch(bagView, /新规则从下一轮入库生效/)
})

test('本地背包扫描按列优先跳过已知占位，并阻塞相邻相同文本歧义区', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
helmet = "物品类别: 头盔\\n稀 有 度: 稀有\\n铁锻重盔\\n--------\\n物品等级: 84"
ring = "物品类别: 戒指\\n稀 有 度: 稀有\\n金光戒指\\n--------\\n物品等级: 82"
events = []
clipboard = {"value": "用户原剪贴板"}
class Clipboard:
    @staticmethod
    def paste(): return clipboard["value"]
    @staticmethod
    def copy(value): clipboard["value"] = value
class Controller:
    current = None
    moves = []
    released = False
    def __init__(self, config): pass
    def move(self, x, y):
        Controller.current = (x - 10, y - 10)
        Controller.moves.append(Controller.current)
        return True
    def copy_item_text(self, clear_first=False):
        if Controller.current == (0, 0): return "copied", helmet
        if Controller.current in {(3, 0), (3, 1)}: return "copied", ring
        return "empty", ""
    def release_all(self): Controller.released = True
module.pyperclip = Clipboard
module.InputController = Controller
module.is_game_foreground = lambda: True
module.is_game_foreground = lambda: True
module.is_running = True
module.resolve_item_footprint = lambda parsed, catalog: ({"width": 2, "height": 2} if "铁锻重盔" in (parsed.get("baseName"), parsed.get("name")) else None)
module.classify_inventory_empty_slots = lambda config: ({(2, 4)}, {
  "mode": "model", "modelVersion": "test-model", "threshold": 0.995,
  "skippedModelEmpty": 1, "skippedOccupied": 0, "fallbackReason": ""
})
module.emit = lambda event, **payload: events.append({"event": event, **payload})
status = module.run_inventory_scan({"inventory": {"startPos": {"x": 10, "y": 10}, "slotSize": {"w": 1, "h": 1}}})
snapshot = next(event["snapshot"] for event in events if event["event"] == "inventory-scan-completed")
print(json.dumps({
  "status": status, "moves": Controller.moves, "released": Controller.released,
  "clipboard": clipboard["value"], "snapshot": snapshot
}, ensure_ascii=False))
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const payload = JSON.parse(result.stdout.trim())
  assert.equal(payload.status, 0)
  assert.equal(payload.released, true)
  assert.equal(payload.clipboard, '用户原剪贴板')
  assert.deepEqual(payload.snapshot.layout, { columns: 12, rows: 5 })
  assert.equal(payload.moves.some(([x, y]) => (x === 0 && y === 1) || (x === 1 && y < 2)), false)
  assert.equal(payload.moves.some(([x, y]) => x === 2 && y === 4), false)
  assert.equal(payload.snapshot.scanOptimization.skippedModelEmpty, 1)
  assert.equal(payload.snapshot.scanOptimization.skippedOccupied, 3)
  assert.equal(payload.snapshot.items[0].width, 2)
  const ambiguous = payload.snapshot.items.find(item => item.issueCode === 'AMBIGUOUS_FOOTPRINT')
  assert.deepEqual({ x: ambiguous.x, y: ambiguous.y, width: ambiguous.width, height: ambiguous.height }, { x: 3, y: 0, width: 1, height: 2 })
  assert.equal(ambiguous.selectable, false)
  assert.equal('identityFingerprint' in ambiguous, false)
  assert.doesNotMatch(JSON.stringify(payload.snapshot), /物品类别: 头盔/)
})

test('背包模型判空只选择高置信度空格并在配置缺失时安全回退', () => {
  const code = `
import hashlib, importlib.util, json, os, sys, tempfile
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
weights_file = tempfile.NamedTemporaryFile(suffix=".npz", delete=False)
weights_file.write(b"weights-fixture")
weights_file.close()
class Classifier:
    version = "test-weights"
    def predict_proba(self, images):
        probs = module.np.zeros((len(images), 3), dtype=module.np.float32)
        probs[:, 1] = 0.999
        probs[0] = [0.001, 0.001, 0.998]
        probs[1] = [0.05, 0.25, 0.70]
        return probs
config = {
  "inventory": {"startPos": {"x": 100, "y": 100}, "slotSize": {"w": 10, "h": 10}},
  "emptySlotModel": {"weightsPath": weights_file.name, "threshold": 0.98}
}
try:
    skipped, summary = module.classify_inventory_empty_slots(
        config,
        capture_image=lambda *args: module.np.zeros((50, 120, 3), dtype=module.np.uint8),
        classifier_factory=lambda _path: Classifier())
    fallback, fallback_summary = module.classify_inventory_empty_slots({})
    print(json.dumps({
      "skipped": sorted([list(value) for value in skipped]), "summary": summary,
      "fallback": sorted([list(value) for value in fallback]), "fallbackSummary": fallback_summary,
      "hasCv2": "cv2" in sys.modules, "hasOrt": "onnxruntime" in sys.modules
    }))
finally:
    os.unlink(weights_file.name)
`
  const result = spawnSync(runtimePython, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(result.status, 0, result.stderr)
  const payload = JSON.parse(result.stdout.trim())
  assert.deepEqual(payload.skipped, [[0, 0]])
  assert.equal(payload.summary.mode, 'model')
  assert.equal(payload.summary.skippedModelEmpty, 1)
  assert.deepEqual(payload.fallback, [])
  assert.equal(payload.fallbackSummary.mode, 'fallback')
  assert.equal(payload.fallbackSummary.fallbackReason, 'model-config-missing')
})

test('扫描控制只聚焦和读取既有页面，不发送背包快捷键或切换仓库页', () => {
  const source = readFileSync(scriptUrl, 'utf8')
  const scanBody = source.slice(source.indexOf('def run_inventory_scan('), source.indexOf('def load_config('))
  assert.match(scanBody, /for column in range\(12\):[\s\S]*for row in range\(5\):/)
  assert.match(scanBody, /pyperclip\.copy\(original_clipboard\)/)
  assert.doesNotMatch(scanBody, /select_currency_stash_tab|ctrl_click|keyboard\.press|keyboard\.send|open_inventory|open_stash/)
})

test('普通入库与永火接收舱共用单一检测消费者和执行接口并由各自模块托管启停', () => {
  const ipcSource = readFileSync(new URL('../electron/modules/ipc/bag.js', import.meta.url), 'utf8')
  const controllerSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  const serviceSource = readFileSync(new URL('../src/utils/bagService.js', import.meta.url), 'utf8')
  const action = readFileSync(scriptUrl, 'utf8').slice(readFileSync(scriptUrl, 'utf8').indexOf('def run_stash'))
  assert.match(controllerSource, /config\?\.module_enabled && \(state\?\.stashReady \?\? state\?\.ready\)/)
  assert.match(controllerSource, /config\?\.allflame_receiver_enabled && state\?\.allflameReceiverReady/)
  assert.match(controllerSource, /applyDetectionState\(state\)/)
  assert.match(serviceSource, /suspendNormalBagRuntime/)
  assert.match(serviceSource, /suspendAllflameReceiverRuntime/)
  assert.match(serviceSource, /currentConfig\(\{ moduleEnabled: false \}\)/)
  assert.match(serviceSource, /currentConfig\(\{ allflameReceiverEnabled: false \}\)/)
  assert.equal((ipcSource.match(/ipcMain\.handle\('start-bag-stash'/g) || []).length, 1)
  assert.doesNotMatch(action, /allflame|receiver|InterfaceMatcher|check_interface/)
})

test('正式包携带背包脚本并从稳定路径解析', () => {
  const packageConfig = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(packageConfig.build.extraResources.some((entry) => entry.to === 'bag_auto_stash_template.py'))
  assert.ok(packageConfig.build.files.includes('shared/**/*'), '正式包缺少 shared/**/* 共享目录')
  for (const sharedModule of [
    'shared/bagConfig.js',
    'shared/electronAccelerator.js',
    'shared/inventorySettings.js',
    'shared/operationDelay.js'
  ]) {
    assert.ok(existsSync(new URL(`../${sharedModule}`, import.meta.url)), `共享主进程依赖不存在：${sharedModule}`)
  }
  const ipcSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(ipcSource, /process\.resourcesPath/)
  assert.match(ipcSource, /path\.resolve\(moduleDir, '\.\.\/\.\.\/\.\.\/src\/assets\/scripts\/bag_auto_stash_template\.py'\)/)
  assert.match(ipcSource, /candidates\.find\(\(candidate\) => fs\.existsSync\(candidate\)\)/)
})

test('制作进度穿透浮窗使用统一指针抓手拖动', () => {
  const source = readFileSync(new URL('../src/domains/overlay/components/OverlayContent.vue', import.meta.url), 'utf8')
  assert.match(source, /class="overlay-drag-handle"/)
  assert.match(source, /createOverlayDrag/)
  assert.match(source, /@pointerdown="drag\.pointerDown"/)
  assert.match(source, /cursor: grab/)
  assert.match(source, /cursor: grabbing/)
  assert.match(source, /-webkit-app-region: no-drag/)
  assert.doesNotMatch(source, /activateDragHandle|deactivateDragHandle|@mouseenter/)
  assert.doesNotMatch(source, /getWindowPosition|setWindowPosition|handleMouseDown/)
  assert.doesNotMatch(source, /class="overlay-content"[^>]*@mouseenter/)
})

test('模板替换允许运行态更新并重载检测器', () => {
  const ipcSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  const settingsSource = readFileSync(new URL('../src/domains/settings/InterfaceDetectionSettings.vue', import.meta.url), 'utf8')
  const fieldSource = readFileSync(new URL('../src/components/configuration/TemplateCaptureConfigurationField.vue', import.meta.url), 'utf8')
  const coordinatorSource = readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
  assert.match(ipcSource, /reloadDetectionForTemplateChange/)
  assert.match(ipcSource, /updateRuntimeTemplate\(type, targetPath/)
  assert.match(ipcSource, /interfaceDetection\.updateConfig\(this\.latestConfig, 'bag'\)/)
  assert.match(coordinatorSource, /async restart\(\)[\s\S]*stopChild\(previous\)[\s\S]*return this\.start\(\)/)
  assert.match(coordinatorSource, /if \(this\.child !== child\) return/)
  assert.match(ipcSource, /reloadError/)
  assert.match(settingsSource, /TemplateCaptureConfigurationField/)
  assert.match(fieldSource, /async function captureTemplate\(\)/)
  assert.match(fieldSource, /electronApi\.bag\.captureTemplate\(props\.type\)/)
  assert.match(fieldSource, /store\.applyTemplateCapture\(props\.type, result\)/)
  assert.match(fieldSource, /if \(result\?\.canceled\) return/)
  assert.match(settingsSource, /游戏界面检测/)
})

test('背包自动存仓脚本按已签名品质前缀模板解析精良药剂与精良地图', async () => {
  const { createHash } = await import('node:crypto')
  const { LocalizationRuntime } = await import('../electron/modules/localization/runtime.js')
  const hash = value => createHash('sha256').update(value).digest('hex')
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    revision: () => 'rev-1',
    entries: () => [
      { kind: 'dat', table: 'clientstrings', id: 'QualityItem', field: 'Text', en: 'Superior {0}', cn: '精良的 {0}', tw: '精良的 {0}', sourceHash: hash('Superior {0}') },
      { kind: 'dat', table: 'clientstrings', id: 'SynthesisedItem', field: 'Text', en: 'Synthesised {0}', cn: '忆境 {0}', tw: '追憶之 {0}', sourceHash: hash('Synthesised {0}') },
      { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Flasks/FlaskUtility13', field: 'Name', en: 'Sulphur Flask', cn: '硫磺药剂', tw: '硫磺藥劑', sourceHash: hash('Sulphur Flask') },
      { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring6', field: 'Name', en: 'Sapphire Ring', cn: '蓝玉戒指', tw: '藍玉戒指', sourceHash: hash('Sapphire Ring') }
    ]
  })
  const snapshot = runtime.snapshot()
  const result = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.localization_snapshot = json.loads(${JSON.stringify(JSON.stringify(snapshot))})
flask = module.parse_item_header("物品类别: 功能药剂\\n稀 有 度: 普通\\n精良的 硫磺药剂\\n--------\\n品质: +16% (augmented)\\n--------\\n物品等级: 83")
ring = module.parse_item_header("物品类别: 戒指\\n稀 有 度: 普通\\n精良的 忆境 蓝玉戒指\\n--------\\n物品等级: 85")
amap = module.parse_item_header("物品类别: 异界地图\\n稀 有 度: 普通\\n精良的 地图（16 阶）\\n--------\\n地图阶级: 16\\n--------\\n物品等级: 83")
tw_map = module.parse_item_header("物品種類: 地圖\\n稀有度: 普通\\n地圖（階級 16）\\n--------\\n物品等級: 84")
tw_blighted = module.parse_item_header("物品種類: 地圖\\n稀有度: 普通\\n凋落的 地圖（階級 16）\\n--------\\n物品等級: 84")
tw_sup_map = module.parse_item_header("物品種類: 地圖\\n稀有度: 普通\\n精良的 地圖（階級 16）\\n--------\\n物品等級: 84")
unknown = module.parse_item_header("物品类别: 功能药剂\\n稀 有 度: 普通\\n精良的 未知药剂\\n--------\\n物品等级: 83")
print(json.dumps({"flask": flask, "ring": ring, "map": amap, "twMap": tw_map, "twBlighted": tw_blighted, "twSupMap": tw_sup_map, "unknown": unknown}, ensure_ascii=False))
`)
  assert.equal(result.flask.name, 'Superior Sulphur Flask')
  assert.equal(result.flask.category, 'Utility Flasks')
  assert.equal(result.ring.name, 'Superior Synthesised Sapphire Ring')
  assert.equal(result.map.name, 'Superior Map (Tier 16)')
  assert.equal(result.twMap.name, 'Map (Tier 16)')
  assert.equal(result.twBlighted.name, 'Blighted Map (Tier 16)')
  assert.equal(result.twSupMap.name, 'Superior Map (Tier 16)')
  assert.equal(result.unknown, null)
})

test('游戏客户区与前台探测显式声明 64 位 HWND 类型且 DPI 异常时安全回退', () => {
  const script = readFileSync(scriptUrl, 'utf8')
  assert.match(script, /def is_game_foreground\(\):[\s\S]*?user32\.GetForegroundWindow\.restype = wintypes\.HWND/)
  assert.match(script, /def _client_bounds_for_hwnd\(hwnd\):[\s\S]*?user32\.GetClientRect\.argtypes = \[wintypes\.HWND/)
  assert.match(script, /def get_game_client_bounds\(\):[\s\S]*?user32\.GetForegroundWindow\.restype = wintypes\.HWND/)

  const result = runPython(`
import ctypes, importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class FakeFn:
    def __init__(self, impl):
        self.impl = impl
        self.argtypes = None
        self.restype = None
    def __call__(self, *args):
        return self.impl(*args)

def fake_rect(_hwnd, rect_ptr):
    rect = ctypes.cast(rect_ptr, ctypes.POINTER(module.wintypes.RECT)).contents
    rect.left, rect.top, rect.right, rect.bottom = 0, 0, 1920, 1080
    return 1

def fake_origin(_hwnd, point_ptr):
    pt = ctypes.cast(point_ptr, ctypes.POINTER(module.wintypes.POINT)).contents
    pt.x, pt.y = 100, 50
    return 1

def fake_dpi(_hwnd):
    raise OSError("dpi unavailable")

fake_user32 = types.SimpleNamespace(
    GetClientRect=FakeFn(fake_rect),
    ClientToScreen=FakeFn(fake_origin),
    GetDpiForWindow=FakeFn(fake_dpi),
)
orig_sys_platform = module.sys.platform
orig_user32 = module.ctypes.windll.user32
try:
    module.sys.platform = "win32"
    module.ctypes.windll.user32 = fake_user32
    bounds = module._client_bounds_for_hwnd(0x0000000180000001)
finally:
    module.sys.platform = orig_sys_platform
    module.ctypes.windll.user32 = orig_user32
print(json.dumps({"bounds": bounds, "dpiArgtypesMatched": fake_user32.GetDpiForWindow.argtypes == [module.wintypes.HWND]}))
`)
  assert.deepEqual(result.bounds, {
    left: 100, top: 50, right: 2020, bottom: 1130, width: 1920, height: 1080, dpi: 96
  })
  assert.equal(result.dpiArgtypesMatched, true)
})


test('双服模板目录与圣所公共标题按服隔离，并识别国际服残留旧版共享模板路径', () => {
  const sharedDir = 'C:\\Users\\A\\AppData\\Roaming\\流放助手\\templates'
  const intlDir = 'C:\\Users\\A\\AppData\\Roaming\\流放助手\\servers\\international\\templates'

  assert.equal(
    isLegacySharedTemplatePath('c:\\users\\a\\appdata\\roaming\\流放助手\\templates\\stash_title.png', intlDir, sharedDir, 'win32'),
    true
  )
  assert.equal(
    isLegacySharedTemplatePath(`${intlDir}\\stash_title.png`, intlDir, sharedDir, 'win32'),
    false
  )
  assert.equal(
    isLegacySharedTemplatePath(`${sharedDir}\\stash_title.png`, sharedDir, sharedDir, 'win32'),
    false
  )
  assert.equal(
    isLegacySharedTemplatePath('', intlDir, sharedDir, 'win32'),
    false
  )

  const mainSource = [
    readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../electron/bootstrap/registerAllIpc.js', import.meta.url), 'utf8')
  ].join('\n')
  assert.match(mainSource, /new InterfaceDetectionCoordinator\(\{[\s\S]*titleRegistryPath:\s*serverMode\.dataPath\('interface-titles\.json'\)/)
  assert.match(mainSource, /templateDir:\s*serverMode\.dataPath\('templates'\)/)

  const coordinatorSource = readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
  assert.match(coordinatorSource, /new InterfaceTitleRegistry\(titleRegistryPath \|\| path\.join\(app\.getPath\('userData'\), 'interface-titles\.json'\)\)/)

  const bagIpcSource = readFileSync(new URL('../electron/modules/bag/sessionController.js', import.meta.url), 'utf8')
  assert.match(bagIpcSource, /isLegacySharedTemplatePath\(templatePath, this\.activeTemplateDir, sharedTemplateDir\)/)
  assert.match(bagIpcSource, /仍指向旧版共享模板且尺寸与采集记录不一致（可能已被另一服务器覆盖），请重新框选/)
  assert.match(bagIpcSource, /仍指向旧版共享模板目录，建议重新框选以隔离双服模板/)

  const windowManagerSource = readFileSync(new URL('../electron/modules/window/screenPicker.js', import.meta.url), 'utf8')
  assert.match(windowManagerSource, /const actualSize = template\.getSize\(\)[\s\S]*?const size = actualSize\.width > 0 && actualSize\.height > 0 \? actualSize : crop\.targetSize/)
})

test('传奇强入覆盖药剂与繁体传奇物品，且自适应模式下剪贴板延迟响应时仍先尝试正常入库再强入', () => {
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_input_dependencies()

flask_cn = "物品类别: 功能药剂\\n稀 有 度: 传奇\\n瓶中信仰\\n硫磺药剂\\n--------\\n品质: +20% (augmented)"
flask_tw = "物品種類：功能藥劑\\n稀有度：傳奇\\n瓶中信仰\\n硫磺藥劑\\n--------"
jewel_cn = "物品类别: 珠宝\\n稀 有 度: 传奇\\n纯才\\n翠绿珠宝\\n--------"

parsed = [
    module.parse_item_header(flask_cn),
    module.parse_item_header(flask_tw),
    module.parse_item_header(jewel_cn),
]

def run_adaptive_case(item_text, stays_in_slot, copy_delay_polls=3):
    now = [0.0]
    events = []
    clipboard = {"text": "old", "sequence": 1, "pending_polls": 0, "pending_text": ""}
    module.is_running = True
    module.runtime_stop_reason = ""
    module.is_game_foreground = lambda: True
    module.is_ctrl_pressed = lambda: True
    module.time.monotonic = lambda: now[0]
    def fake_sleep(seconds):
        now[0] += float(seconds)
    module.time.sleep = fake_sleep
    def fake_seq():
        if clipboard["pending_polls"] > 0:
            clipboard["pending_polls"] -= 1
            if clipboard["pending_polls"] == 0 and clipboard["pending_text"]:
                clipboard["text"] = clipboard["pending_text"]
                clipboard["sequence"] += 1
        return clipboard["sequence"]
    module.clipboard_sequence_number = fake_seq

    class Clipboard:
        def copy(self, value):
            clipboard["text"] = value
            clipboard["sequence"] += 1
        def paste(self):
            return clipboard["text"]

    class Keyboard:
        def press(self, key):
            events.append(("key-down", str(key)))
            if key == "c" and stays_in_slot:
                clipboard["pending_text"] = item_text
                clipboard["pending_polls"] = copy_delay_polls
        def release(self, key):
            events.append(("key-up", str(key)))

    class Mouse:
        def press(self, button):
            events.append(("mouse-down", str(button)))
        def release(self, button):
            events.append(("mouse-up", str(button)))

    module.pyperclip = Clipboard()
    controller = module.InputController.__new__(module.InputController)
    controller.keyboard = Keyboard()
    controller.mouse = Mouse()
    controller.clipboard_delay = 0.01
    controller.release_settle = module.RELEASE_SETTLE_SECONDS
    controller.ctrl_release_delay = module.MODIFIER_SETTLE_SECONDS
    controller.pressed_keys = {module.Key.ctrl}
    controller.pressed_buttons = set()
    controller.ctrl_session_held = True
    controller.adaptive_controller = module.AdaptiveSpeedController(operation_delay_ms=40, clipboard_confirm_ms=10)
    controller.rate_limiter = None
    controller._native_input = None

    item = module.parse_item_header(item_text)
    result = module.transfer_stash_item(controller, item, True)
    shift_downs = sum(1 for kind, key in events if kind == "key-down" and key == "Key.shift")
    clicks = sum(1 for kind, btn in events if kind == "mouse-down" and btn == "Button.left")
    copies = sum(1 for kind, key in events if kind == "key-down" and key == "c")
    return {"result": result, "clicks": clicks, "copies": copies, "shiftDowns": shift_downs, "ctrlStillHeld": controller.ctrl_session_held}

print(json.dumps({
    "parsed": parsed,
    "uniqueFlags": [module.is_unique_item(item) for item in parsed],
    "flaskStays": run_adaptive_case(flask_cn, True, copy_delay_polls=3),
    "flaskMovedNormally": run_adaptive_case(flask_cn, False, copy_delay_polls=3),
    "flaskTwStays": run_adaptive_case(flask_tw, True, copy_delay_polls=2),
}, ensure_ascii=False))
`
  const result = runPython(code)
  assert.deepEqual(result.uniqueFlags, [true, true, true])
  assert.equal(result.parsed[0].rarity, 'unique')
  assert.equal(result.parsed[1].rarity, 'unique')
  assert.equal(result.parsed[1].category, '功能藥劑')
  assert.equal(result.parsed[2].rarity, 'unique')

  // 传奇药剂正常点击后仍留在背包 -> 经 4 次确认后追加 1 次 Ctrl+Shift+左键强入（总计 2 次点击）
  assert.deepEqual(result.flaskStays.result, [true, ''])
  assert.equal(result.flaskStays.clicks, 2)
  assert.equal(result.flaskStays.copies, 4)
  assert.equal(result.flaskStays.shiftDowns, 1)
  assert.equal(result.flaskStays.ctrlStillHeld, true)

  // 传奇药剂首次正常入库即成功 -> 只点 1 次普通 Ctrl+左键，不触发 Shift 强入
  assert.deepEqual(result.flaskMovedNormally.result, [true, ''])
  assert.equal(result.flaskMovedNormally.clicks, 1)
  assert.equal(result.flaskMovedNormally.copies, 1)
  assert.equal(result.flaskMovedNormally.shiftDowns, 0)
  assert.equal(result.flaskMovedNormally.ctrlStillHeld, true)

  // 繁体传奇药剂同样先正常入库一次，入不了再强入
  assert.deepEqual(result.flaskTwStays.result, [true, ''])
  assert.equal(result.flaskTwStays.clicks, 2)
  assert.equal(result.flaskTwStays.copies, 4)
  assert.equal(result.flaskTwStays.shiftDowns, 1)
})

test('一键入库 Python 端对国服与国际服全部四部位及带等阶内脏准确解析 2x2 并跳过其余 3 格', () => {
  const cnCatalog = new ItemFootprintRegistry(loadServerFootprintCatalog({ serverId: 'cn', gameVersion: '3.30.0' })).snapshot()
  const intlCatalog = new ItemFootprintRegistry(loadServerFootprintCatalog({ serverId: 'international', gameVersion: '3.30.0' })).snapshot()
  const payload = {
    cnCatalog,
    intlCatalog,
    cnSamples: [
      '物品类别: 内脏\n斗士头盔\n--------\n头部\n--------\n物品等级: 83\n--------\n{ 基底属性 }\n格挡时 19(10-20)% 的几率获得耐力球\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。\n--------\n出售获得通货:非绑定',
      '物品类别: 内脏\n熔岩之核\n--------\n躯干\n--------\n物品等级: 83\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。',
      '物品类别: 内脏\n染血之臂\n--------\n上肢\n--------\n物品等级: 83\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。',
      '物品类别: 内脏\n猿猴之足\n--------\n下肢\n--------\n物品等级: 83\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。',
      '物品类别: 内脏\n高级 斗士头盔\n--------\n头部\n--------\n物品等级: 83\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。',
      '物品类别: 内脏\n次级 猿猴之足\n--------\n下肢\n--------\n物品等级: 83\n--------\n将此物带到城镇或藏身处的柳条人处进行附着。'
    ],
    intlSamples: [
      "Item Class: Viscera\nPit Fighter's Helm\n--------\nHead\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.",
      'Item Class: Viscera\nMolten Core\n--------\nTorso\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.',
      'Item Class: Viscera\nScorched Arm\n--------\nUpper Limb\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.',
      'Item Class: Viscera\nPrimate Foot\n--------\nLower Limb\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.',
      "Item Class: Viscera\nGreater Pit Fighter's Helm\n--------\nHead\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.",
      'Item Class: Viscera\nLesser Primate Foot\n--------\nLower Limb\n--------\nItem Level: 83\n--------\nTake this to the Wickerman in a town or hideout to attach it.'
    ]
  }
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
data = json.load(sys.stdin)
phase = [{"column": c, "row": r, "excluded": False} for c in range(12) for r in range(5)]
target = {"column": 0, "row": 0, "excluded": False}

def check_all(samples, catalog, server_id):
    module.apply_runtime_localization_snapshot({"localizationSnapshot": {"serverId": server_id}})
    out = []
    for text in samples:
        parsed = module.parse_item_header(text)
        fp = module.resolve_item_footprint(parsed, catalog)
        slots = sorted(module.resolved_footprint_slots(target, fp, phase, set()))
        out.append({"category": parsed["category"], "name": parsed["name"], "fp": fp, "slots": slots})
    return out

print(json.dumps({
    "cn": check_all(data["cnSamples"], data["cnCatalog"], "cn"),
    "intl": check_all(data["intlSamples"], data["intlCatalog"], "international")
}, ensure_ascii=False))
`
  const result = runPython(code, { input: JSON.stringify(payload) })
  for (const entry of [...result.cn, ...result.intl]) {
    assert.deepEqual(entry.fp, { width: 2, height: 2 }, entry.name)
    assert.deepEqual(entry.slots, [[0, 0], [0, 1], [1, 0], [1, 1]], entry.name)
  }
})

test('一键入库与仓库取件共享占位解析支持命定的咒士之靴、多层前缀、可变武器盾牌与靴子类别兜底', () => {
  const cnCatalog = new ItemFootprintRegistry(loadServerFootprintCatalog({ serverId: 'cn', gameVersion: '3.30.0' })).snapshot()
  const intlCatalog = new ItemFootprintRegistry(loadServerFootprintCatalog({ serverId: 'international', gameVersion: '3.30.0' })).snapshot()
  const fatedBoots = [
    '物品类别: 靴子',
    '稀 有 度: 稀有',
    '命定的 咒士之靴',
    '--------',
    '能量护盾: 72',
    '--------',
    '物品等级: 85',
    '--------',
    '未鉴定',
    '--------',
    '塑界之器'
  ].join('\n')
  const payload = {
    cnCatalog,
    intlCatalog,
    cnSamples: [
      { text: fatedBoots, expected: { width: 2, height: 2 } },
      { text: '物品类别: 盾\n稀 有 度: 稀有\n精良的 忆境 巨型塔盾\n--------\n未鉴定', expected: { width: 2, height: 4 } },
      { text: '物品类别: 盾\n稀 有 度: 稀有\n残存的 威能鸢盾\n--------\n未鉴定', expected: { width: 2, height: 3 } },
      { text: '物品类别: 盾\n稀 有 度: 稀有\n测试盾\n忆境 巨型塔盾\n--------\n物品等级: 85', expected: { width: 2, height: 4 } },
      { text: '物品类别: 盾\n稀 有 度: 魔法\n精良的 坚固之巨型塔盾\n--------\n物品等级: 85', expected: { width: 2, height: 4 } },
      { text: '物品类别: 靴子\n稀 有 度: 稀有\n未知未来新靴\n--------\n未鉴定', expected: { width: 2, height: 2 } },
      { text: '物品类别: 盾\n稀 有 度: 稀有\n未知未来新盾\n--------\n未鉴定', expected: null },
      { text: '物品类别: 盾\n稀 有 度: 稀有\n未知狂风\n--------\n未鉴定', expected: null }
    ],
    intlSamples: [
      { text: 'Item Class: Boots\nRarity: Rare\nFated Warlock Boots\n--------\nUnidentified', expected: { width: 2, height: 2 } },
      { text: 'Item Class: Shields\nRarity: Rare\nSuperior Synthesised Colossal Tower Shield\n--------\nUnidentified', expected: { width: 2, height: 4 } },
      { text: 'Item Class: Boots\nRarity: Rare\nFated Unknown Future Boots\n--------\nUnidentified', expected: null },
      { text: 'Item Class: Boots\nRarity: Rare\nFated Unknown Keyring\n--------\nUnidentified', expected: null },
      { text: 'Item Class: Boots\nRarity: Magic\nWarlock Boots of Acclimatisation\n--------\nItem Level: 85', expected: { width: 2, height: 2 } },
      { text: 'Item Class: Body Armours\nRarity: Magic\nVaal Regalia of the Enlightened\n--------\nItem Level: 85', expected: { width: 2, height: 3 } },
      { text: 'Item Class: Body Armours\nRarity: Magic\nVaal Regalia of the Gladiator\n--------\nItem Level: 85', expected: { width: 2, height: 3 } },
      { text: 'Item Class: Bows\nRarity: Magic\nShort Bow of the Dragon\n--------\nItem Level: 85', expected: { width: 2, height: 3 } },
      { text: 'Item Class: One Hand Swords\nRarity: Magic\nRusted Sword of Acclimatisation\n--------\nItem Level: 85', expected: { width: 1, height: 3 } },
      { text: "Item Class: One Hand Swords\nRarity: Magic\nWarlord's Sabre\n--------\nItem Level: 85", expected: { width: 1, height: 3 } },
      { text: "Item Class: Claws\nRarity: Magic\nWarlord's Awl\n--------\nItem Level: 85", expected: { width: 2, height: 2 } },
      { text: 'Item Class: Shields\nRarity: Magic\nOak Buckler of the Summoner\n--------\nItem Level: 85', expected: { width: 2, height: 2 } },
      { text: 'Item Class: Boots\nRarity: Magic\nUnknown Future Boots of the Fox\n--------\nItem Level: 85', expected: null },
      { text: "Item Class: Shields\nRarity: Magic\nWarlord's Unknown Shield\n--------\nItem Level: 85", expected: null }
    ]
  }
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
data = json.load(sys.stdin)
phase = [{"column": c, "row": r, "excluded": False} for c in range(12) for r in range(5)]
target = {"column": 0, "row": 0, "excluded": False}

def check_all(samples, catalog, server_id):
    module.apply_runtime_localization_snapshot({"localizationSnapshot": {"serverId": server_id}})
    out = []
    for sample in samples:
        parsed = module.parse_item_header(sample["text"])
        fp = module.resolve_item_footprint(parsed, catalog)
        slots = sorted(module.resolved_footprint_slots(target, fp, phase, set())) if fp else []
        out.append({"fp": fp, "expected": sample["expected"], "slots": slots})
    return out

module.apply_runtime_localization_snapshot({"localizationSnapshot": {"serverId": "international"}})
preserved_case = module.resolve_catalog_base_type(
    {"category": "Shields", "rarity": "Rare", "name": "Synthesised Colossal Tower Shield", "baseName": ""},
    data["intlCatalog"]
)
no_cross_card = module.resolve_catalog_base_type(
    {"category": "盾", "rarity": "稀有", "name": "未知狂风", "baseName": ""},
    data["cnCatalog"]
)
no_cross_ring = module.resolve_catalog_base_type(
    {"category": "Boots", "rarity": "Rare", "name": "Fated Unknown Keyring", "baseName": ""},
    data["intlCatalog"]
)

print(json.dumps({
    "cn": check_all(data["cnSamples"], data["cnCatalog"], "cn"),
    "intl": check_all(data["intlSamples"], data["intlCatalog"], "international"),
    "bootsCategory": list(module.resolve_batch_category("靴子")),
    "shoeCategory": list(module.resolve_batch_category("鞋")),
    "twHelmetCategory": list(module.resolve_batch_category("頭盔")),
    "preservedCase": preserved_case,
    "noCrossCard": no_cross_card,
    "noCrossRing": no_cross_ring
}, ensure_ascii=False))
`
  const result = runPython(code, { input: JSON.stringify(payload) })
  for (const entry of [...result.cn, ...result.intl]) {
    assert.deepEqual(entry.fp, entry.expected)
  }
  assert.deepEqual(result.cn[0].slots, [[0, 0], [0, 1], [1, 0], [1, 1]])
  assert.deepEqual(result.bootsCategory, ['boots', '鞋子'])
  assert.deepEqual(result.shoeCategory, ['boots', '鞋子'])
  assert.deepEqual(result.twHelmetCategory, ['helmet', '头盔'])
  assert.equal(result.preservedCase, 'Colossal Tower Shield')
  assert.equal(result.noCrossCard, '未知狂风')
  assert.equal(result.noCrossRing, 'Fated Unknown Keyring')
})

test('CJK 魔法双后缀实验底材在背包底材识别与占位匹配中支持头部空白边界（含显示前缀）', () => {
  const catalog = {
    schemaVersion: 1,
    categories: {},
    items: {
      '戒指\u001f戒指': { width: 1, height: 1 },
      '戒指\u001f齿轮戒指': { width: 1, height: 1 },
      '戒指\u001f螺纹戒指': { width: 1, height: 1 },
      '戒指\u001f戒指:暮色': { width: 1, height: 1 },
      '盾\u001f巨型塔盾': { width: 2, height: 4 }
    }
  }
  const samples = [
    {
      text: '物品类别: 戒指\n稀 有 度: 魔法\n齿轮戒指 哈斯特之 岩浆之\n--------\n物品等级: 85',
      expectedBase: '齿轮戒指',
      expectedFp: { width: 1, height: 1 }
    },
    {
      text: '物品类别: 戒指\n稀 有 度: 魔法\n精良的 齿轮戒指 哈斯特之 岩浆之\n--------\n物品等级: 85',
      expectedBase: '齿轮戒指',
      expectedFp: { width: 1, height: 1 }
    },
    {
      text: '物品类别: 戒指\n稀 有 度: 魔法\n螺纹戒指 哈斯特之 岩浆之\n--------\n物品等级: 85',
      expectedBase: '螺纹戒指',
      expectedFp: { width: 1, height: 1 }
    },
    {
      text: '物品类别: 戒指\n稀 有 度: 魔法\n戒指：暮色 哈斯特之 岩浆之\n--------\n物品等级: 85',
      expectedBase: '戒指:暮色',
      expectedFp: { width: 1, height: 1 }
    },
    {
      text: '物品类别: 盾\n稀 有 度: 魔法\n精良的 坚固之巨型塔盾\n--------\n物品等级: 85',
      expectedBase: '巨型塔盾',
      expectedFp: { width: 2, height: 4 }
    }
  ]
  const code = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(scriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
data = json.load(sys.stdin)
module.apply_runtime_localization_snapshot({"localizationSnapshot": {"serverId": "cn"}})
out = []
for sample in data["samples"]:
    parsed = module.parse_item_header(sample["text"])
    out.append({
        "base": module.resolve_catalog_base_type(parsed, data["catalog"]),
        "fp": module.resolve_item_footprint(parsed, data["catalog"]),
        "expectedBase": sample["expectedBase"],
        "expectedFp": sample["expectedFp"]
    })
print(json.dumps(out, ensure_ascii=False))
`
  const result = runPython(code, { input: JSON.stringify({ catalog, samples }) })
  for (const row of result) {
    assert.equal(row.base, row.expectedBase)
    assert.deepEqual(row.fp, row.expectedFp)
  }

  // [P2-1] JS 侧 ItemFootprintRegistry.resolve 与 Python 保持 100% 同口径（无固定 categories 兜底目录亦可命中）
  const jsRegistry = new ItemFootprintRegistry({
    schemaVersion: 1,
    categories: [],
    items: [
      { category: '戒指', name: '戒指', width: 1, height: 1 },
      { category: '戒指', name: '齿轮戒指', width: 1, height: 1 },
      { category: '戒指', name: '螺纹戒指', width: 1, height: 1 },
      { category: '戒指', name: '戒指：暮色', width: 1, height: 1 },
      { category: '盾', name: '巨型塔盾', width: 2, height: 4 }
    ]
  })
  assert.deepEqual(jsRegistry.resolve('戒指', '齿轮戒指 哈斯特之 岩浆之', { rarity: '魔法' }), { width: 1, height: 1, source: 'bundled' })
  assert.deepEqual(jsRegistry.resolve('戒指', '精良的 齿轮戒指 哈斯特之 岩浆之', { rarity: '魔法' }), { width: 1, height: 1, source: 'bundled' })
  assert.deepEqual(jsRegistry.resolve('戒指', '螺纹戒指 哈斯特之 岩浆之', { rarity: '魔法' }), { width: 1, height: 1, source: 'bundled' })
  assert.deepEqual(jsRegistry.resolve('戒指', '戒指：暮色 哈斯特之 岩浆之', { rarity: '魔法' }), { width: 1, height: 1, source: 'bundled' })
  assert.deepEqual(jsRegistry.resolve('盾', '精良的 坚固之巨型塔盾', { rarity: '魔法' }), { width: 2, height: 4, source: 'bundled' })

  // [P2-2] 纯通配符目录（无分类键 has_categorized_items == False）禁止句首跨类匹配，防止“奉献 未知塔盾”误命中 *\x1f奉献
  const wildcardOnlyCatalog = {
    schemaVersion: 1,
    categories: {},
    items: {
      '*\u001f奉献': { width: 1, height: 1 }
    }
  }
  const wildcardCheck = runPython(code, {
    input: JSON.stringify({
      catalog: wildcardOnlyCatalog,
      samples: [
        {
          text: '物品类别: 盾\n稀 有 度: 魔法\n奉献 未知塔盾\n--------\n物品等级: 85',
          expectedBase: '奉献 未知塔盾',
          expectedFp: null
        }
      ]
    })
  })
  assert.equal(wildcardCheck[0].base, '奉献 未知塔盾')
  assert.equal(wildcardCheck[0].fp, null)

  const jsWildcardRegistry = new ItemFootprintRegistry({
    schemaVersion: 1,
    categories: [],
    items: [{ categories: [], name: '奉献', width: 1, height: 1 }]
  })
  assert.equal(jsWildcardRegistry.resolve('盾', '奉献 未知塔盾', { rarity: '魔法' }), null)
})
