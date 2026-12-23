import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import {
  buildBagRuntimeConfig,
  createDefaultBagSettings,
  normalizeBagSettings
} from '../shared/bagConfig.js'
import {
  buildStashRunSnapshot,
  canUseDirectClickStash
} from '../electron/modules/bag/orchestrator.js'
import {
  buildBagRuntimeConfigPayload,
  BagRuntimeController
} from '../electron/modules/bag/sessionController.js'
import { runPython } from './helpers/python.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bagScriptPath = fileURLToPath(new URL('../src/assets/scripts/bag_auto_stash_template.py', import.meta.url))
const weightsPath = fileURLToPath(new URL('../src/assets/models/slot-highlight/weights.npz', import.meta.url))

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const target = path.join(ROOT, 'src', specifier.slice(2))
      const resolvedPath = fs.existsSync(target) ? target : `${target}.js`
      return { shortCircuit: true, url: `file:///${resolvedPath.replace(/\\/g, '/')}` }
    }
    return nextResolve(specifier, context)
  }
})

test('配置归一化、Pinia bagStore 持久化、sessionController 与 orchestrator 完整透传 visualOccupancyEnabled', async (t) => {
  // 1. shared/bagConfig.js 默认 false 且布尔归一化
  assert.equal(createDefaultBagSettings().visualOccupancyEnabled, false)
  assert.equal(normalizeBagSettings({}).visualOccupancyEnabled, false)
  assert.equal(normalizeBagSettings({ visualOccupancyEnabled: true }).visualOccupancyEnabled, true)
  assert.equal(normalizeBagSettings({ visualOccupancyEnabled: 1 }).visualOccupancyEnabled, true)
  assert.equal(normalizeBagSettings({ visualOccupancyEnabled: 0 }).visualOccupancyEnabled, false)

  const runtimeDefault = buildBagRuntimeConfig({}, { operationDelayMs: 40 })
  assert.equal(runtimeDefault.visualOccupancyEnabled, false)
  const runtimeEnabled = buildBagRuntimeConfig({ visualOccupancyEnabled: true, speedMode: 'fixed' }, { operationDelayMs: 40 })
  assert.equal(runtimeEnabled.visualOccupancyEnabled, true)
  assert.equal(runtimeEnabled.speedMode, 'fixed')

  // 2. Pinia bagStore 读写与持久化
  const storage = new Map()
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  }
  t.after(() => {
    globalThis.localStorage = prevStorage
  })

  const { useBagStore } = await import('../src/stores/bag.js')
  setActivePinia(createPinia())
  const store = useBagStore()
  assert.equal(store.visualOccupancyEnabled, false)

  store.setVisualOccupancyEnabled(true)
  assert.equal(store.visualOccupancyEnabled, true)
  const savedKey = [...storage.keys()].find((key) => key.endsWith('bagSettings'))
  assert.ok(savedKey, '应写入 bagSettings 持久化键')
  assert.equal(JSON.parse(storage.get(savedKey)).visualOccupancyEnabled, true)

  // 重新实例化 Pinia store 校验重新加载保持开启状态
  setActivePinia(createPinia())
  const reloadedStore = useBagStore()
  assert.equal(reloadedStore.visualOccupancyEnabled, true)

  reloadedStore.resetSettings()
  assert.equal(reloadedStore.visualOccupancyEnabled, false)

  // 3. sessionController & orchestrator 透传
  const payload = buildBagRuntimeConfigPayload({
    moduleEnabled: true,
    speedMode: 'fixed',
    visualOccupancyEnabled: true,
    inventory: { startPos: { x: 100, y: 100 }, slotSize: { w: 40, h: 40 } }
  })
  assert.equal(payload.visual_occupancy_enabled, true)
  assert.equal(payload.speed_mode, 'fixed')

  const payloadDefault = buildBagRuntimeConfigPayload({ moduleEnabled: true })
  assert.equal(payloadDefault.visual_occupancy_enabled, false)

  const snapshot = buildStashRunSnapshot(payload, {
    emptySlotWeightsPath: weightsPath,
    statisticsCollectionActive: false
  })
  assert.equal(snapshot.visual_occupancy_enabled, true)
  assert.equal(snapshot.speed_mode, 'fixed')

  // 4. 直点资格在 visualOccupancyEnabled 开启时与 speedMode 解耦
  assert.equal(canUseDirectClickStash({
    speedMode: 'fixed',
    visualOccupancyEnabled: false,
    emptySlotModelAvailable: true
  }), false)
  assert.equal(canUseDirectClickStash({
    speedMode: 'fixed',
    visualOccupancyEnabled: true,
    emptySlotModelAvailable: true
  }), true)
  assert.equal(canUseDirectClickStash({
    speedMode: 'fixed',
    visualOccupancyEnabled: true,
    statisticsCollectionActive: true,
    emptySlotModelAvailable: true
  }), false)

  // 5. BagRuntimeController.updateRuntimeConfig 热更新透传 visualOccupancyEnabled
  const controller = new BagRuntimeController({
    app: { isPackaged: false, getPath: () => '', getAppPath: () => process.cwd() },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    screen: { getAllDisplays: () => [] }
  })
  const updated = await controller.updateRuntimeConfig({
    moduleEnabled: true,
    visualOccupancyEnabled: true,
    speedMode: 'fixed',
    templates: {
      stashTitle: 's.png',
      inventoryTitle: 'i.png',
      stashRegion: { left: 0, top: 0, right: 50, bottom: 50 },
      inventoryRegion: { left: 100, top: 0, right: 150, bottom: 50 }
    },
    inventory: { startPos: { x: 200, y: 200 }, slotSize: { w: 40, h: 40 } }
  })
  assert.equal(updated.success, true)
  assert.equal(updated.config.visual_occupancy_enabled, true)
  assert.equal(controller.latestConfig.visual_occupancy_enabled, true)

  // 6. BagView.vue 与 bagService.js 契约检查
  const bagViewSource = fs.readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  const bagServiceSource = fs.readFileSync(new URL('../src/utils/bagService.js', import.meta.url), 'utf8')
  assert.match(bagViewSource, /视觉判空/)
  assert.match(bagViewSource, /aria-label="视觉判空说明"/)
  assert.match(bagViewSource, /开启后先通过画面识别背包内有物品的非保护格并逐一存入，不受连续空格数量限制；关闭后按「设置 → 连续空格判空阈值」提前停止/)
  assert.match(bagViewSource, /:model-value="bagStore\.visualOccupancyEnabled"/)
  assert.match(bagViewSource, /function setVisualOccupancyEnabled\(visualOccupancyEnabled\)[\s\S]*applyBagRuntimePatch\(\{ visualOccupancyEnabled \}\)/)
  assert.match(bagServiceSource, /visualOccupancyEnabled: bagStore\.visualOccupancyEnabled/)
  assert.match(bagServiceSource, /if \('visualOccupancyEnabled' in patch\) bagStore\.setVisualOccupancyEnabled\(patch\.visualOccupancyEnabled\)/)
})

test('视觉判空开启时前6格全空也能存入第9~11列散落物品（覆盖 adaptive/fixed 与 刷图收益开关），且严格跳过保护格；关闭时按原阈值早停', () => {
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

START_X, START_Y, SLOT_W, SLOT_H = 100, 100, 40, 40
def coord_to_slot(pos):
    return ((pos[0] - START_X) // SLOT_W, (pos[1] - START_Y) // SLOT_H)

# 第 9~11 列散落 4 件物品（列 0~8 前 45 格全空！），其中 (10, 2) 标记为保护格不得入库
scattered_items = {
    (9, 1): "Item Class: Stackable Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 5/20\\n--------",
    (10, 2): "Item Class: Stackable Currency\\nRarity: Currency\\nMirror of Kalandra\\nStack Size: 1/10\\n--------",
    (10, 4): "Item Class: Stackable Currency\\nRarity: Currency\\nDivine Orb\\nStack Size: 1/20\\n--------",
    (11, 3): "Item Class: Stackable Currency\\nRarity: Currency\\nExalted Orb\\nStack Size: 2/20\\n--------",
}
excluded_slots = [{"column": 10, "row": 2}]
all_native = {(c, r) for c in range(12) for r in range(5)}

def run_scenario(speed_mode, visual_enabled, stats_active, empty_threshold=3):
    moved_slots = []
    clicked_slots = []
    transferred_names = []
    emitted = []
    c_presses = [0]
    remaining = dict(scattered_items)
    seq = [1]
    clip = [""]

    class Keyboard:
        def press(self, key):
            if key == "c":
                c_presses[0] += 1
                slot = coord_to_slot(mouse_inst.position)
                if slot in remaining:
                    clip[0] = remaining[slot]
                    seq[0] += 1
                else:
                    clip[0] = ""
        def release(self, _k): pass

    class Mouse:
        def __init__(self):
            self._pos = (0, 0)
        @property
        def position(self):
            return self._pos
        @position.setter
        def position(self, val):
            self._pos = val
            if val[0] >= START_X and val[1] >= START_Y:
                moved_slots.append(coord_to_slot(val))
        def press(self, _b):
            slot = coord_to_slot(self._pos)
            clicked_slots.append(slot)
            remaining.pop(slot, None)
        def release(self, _b): pass

    mouse_inst = Mouse()
    module.Key = FakeKey
    module.Button = FakeButton
    module.keyboard = types.SimpleNamespace(Controller=Keyboard)
    module.mouse = types.SimpleNamespace(Controller=lambda: mouse_inst)
    module.clipboard_sequence_number = lambda: seq[0]
    module.pyperclip = types.SimpleNamespace(paste=lambda: clip[0], copy=lambda v: clip.__setitem__(0, v))
    module.emit = lambda event, **payload: (
        emitted.append({"event": event, **payload}),
        transferred_names.append(payload["item"]["name"]) if event == "stash-item-transferred" else None,
    )
    module.is_running = True

    def fake_classify(_cfg):
        return all_native - set(remaining.keys()), {"mode": "model", "skippedModelEmpty": len(all_native - set(remaining.keys())), "fallbackReason": ""}

    module.classify_inventory_empty_slots = fake_classify

    code = module.run_stash({
        "speed_mode": speed_mode,
        "visual_occupancy_enabled": visual_enabled,
        "statistics_collection_active": stats_active,
        "operation_delay_ms": 20,
        "force_unique_stash": False,
        "blacklist": [],
        "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98, "tailThreshold": 0.85},
        "inventory": {
            "startPos": {"x": START_X, "y": START_Y},
            "slotSize": {"w": SLOT_W, "h": SLOT_H},
            "emptySlotThreshold": empty_threshold,
            "layout": {"extraEnabled": False, "extraColumns": 6, "excludedSlots": excluded_slots},
        },
    })
    completed = next((e for e in emitted if e["event"] == "stash-completed"), {})
    return {
        "code": code,
        "clickedSlots": [list(s) for s in clicked_slots],
        "movedSlots": [list(s) for s in moved_slots],
        "cPresses": c_presses[0],
        "transferredNames": transferred_names,
        "reason": completed.get("reason", ""),
        "stashedSlots": completed.get("stashedSlots", 0),
        "emptySlots": completed.get("emptySlots", 0),
    }

out = {
    "visualAdaptiveDirect": run_scenario("adaptive", True, False, empty_threshold=3),
    "visualFixedDirect": run_scenario("fixed", True, False, empty_threshold=3),
    "visualAdaptiveStats": run_scenario("adaptive", True, True, empty_threshold=5),
    "visualFixedStats": run_scenario("fixed", True, True, empty_threshold=5),
    "offAdaptiveEarlyStop": run_scenario("adaptive", False, False, empty_threshold=5),
    "offFixedEarlyStop": run_scenario("fixed", False, False, empty_threshold=3),
}
print(json.dumps(out))
`)

  const expectedSlots = [[9, 1], [10, 4], [11, 3]]
  // 1. 视觉判空 + adaptive + 无统计 -> 极速直点，跳过前段全部空格与保护格 (10,2)，0 次 Ctrl+C
  assert.equal(result.visualAdaptiveDirect.code, 0)
  assert.deepEqual(result.visualAdaptiveDirect.clickedSlots, expectedSlots)
  assert.equal(result.visualAdaptiveDirect.cPresses, 0)
  assert.equal(result.visualAdaptiveDirect.stashedSlots, 3)
  assert.notEqual(result.visualAdaptiveDirect.reason, 'consecutive-empty-threshold')

  // 2. 视觉判空 + fixed + 无统计 -> 同样与速度模式解耦，极速直点存入第 9~11 列，跳过保护格
  assert.equal(result.visualFixedDirect.code, 0)
  assert.deepEqual(result.visualFixedDirect.clickedSlots, expectedSlots)
  assert.equal(result.visualFixedDirect.cPresses, 0)
  assert.equal(result.visualFixedDirect.stashedSlots, 3)
  assert.notEqual(result.visualFixedDirect.reason, 'consecutive-empty-threshold')

  // 3. 视觉判空 + adaptive + 刷图收益统计开启 -> 仅对 3 个非保护有物品格发 Ctrl+C 记账并入库
  assert.equal(result.visualAdaptiveStats.code, 0)
  assert.deepEqual(result.visualAdaptiveStats.clickedSlots, expectedSlots)
  assert.equal(result.visualAdaptiveStats.cPresses, 3, '只应对 3 个非空格发 Ctrl+C，跳过所有空格')
  assert.deepEqual(result.visualAdaptiveStats.transferredNames, ['Chaos Orb', 'Divine Orb', 'Exalted Orb'])

  // 4. 视觉判空 + fixed + 刷图收益统计开启 -> 同样跳过所有空格，仅复制记账并存入 3 件物品
  assert.equal(result.visualFixedStats.code, 0)
  assert.deepEqual(result.visualFixedStats.clickedSlots, expectedSlots)
  assert.equal(result.visualFixedStats.cPresses, 3)
  assert.deepEqual(result.visualFixedStats.transferredNames, ['Chaos Orb', 'Divine Orb', 'Exalted Orb'])

  // 5. 关闭视觉判空 -> 严格维持原有连续空格阈值早停行为
  assert.equal(result.offAdaptiveEarlyStop.code, 0)
  assert.equal(result.offAdaptiveEarlyStop.reason, 'consecutive-empty-threshold')
  assert.deepEqual(result.offAdaptiveEarlyStop.clickedSlots, [])
  assert.equal(result.offAdaptiveEarlyStop.emptySlots, 5)

  assert.equal(result.offFixedEarlyStop.code, 0)
  assert.equal(result.offFixedEarlyStop.reason, 'consecutive-empty-threshold')
  assert.deepEqual(result.offFixedEarlyStop.clickedSlots, [])
  assert.equal(result.offFixedEarlyStop.emptySlots, 3)
})

test('多占格大件装备（2×3 胸甲）点击首格后自动局部复扫跳过剩余5格不重复点击/空读，且仓库满格时绝不死循环', () => {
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

START_X, START_Y, SLOT_W, SLOT_H = 100, 100, 40, 40
def coord_to_slot(pos):
    return ((pos[0] - START_X) // SLOT_W, (pos[1] - START_Y) // SLOT_H)

all_native = {(c, r) for c in range(12) for r in range(5)}
chest_cells = {(2, 0), (2, 1), (2, 2), (3, 0), (3, 1), (3, 2)}
adjacent_orb = (2, 3)  # 紧邻 2×3 胸甲正下方的 1×1 通货，绝不可误跳过

def run_multislot_case(stats_active, stash_full=False):
    occupied = set(chest_cells) | {adjacent_orb}
    clicked = []
    c_presses = [0]
    subgrid_calls = []
    emitted = []
    seq = [1]
    clip = [""]

    class Keyboard:
        def press(self, key):
            if key == "c":
                c_presses[0] += 1
                slot = coord_to_slot(mouse_inst.position)
                if slot in occupied:
                    if slot in chest_cells:
                        clip[0] = "Item Class: Body Armours\\nRarity: Rare\\nUnknown Armour Name\\nUnknown Custom Base\\n--------"
                    else:
                        clip[0] = "Item Class: Stackable Currency\\nRarity: Currency\\nChaos Orb\\nStack Size: 1/20\\n--------"
                    seq[0] += 1
                else:
                    clip[0] = ""
        def release(self, _k): pass

    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, _b):
            slot = coord_to_slot(self.position)
            clicked.append(slot)
            if not stash_full:
                if slot in chest_cells:
                    occupied.difference_update(chest_cells)
                else:
                    occupied.discard(slot)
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

    module.classify_inventory_empty_slots = lambda _cfg: (
        all_native - set(occupied),
        {"mode": "model", "skippedModelEmpty": len(all_native - set(occupied)), "fallbackReason": ""},
    )

    def fake_subgrid(_cfg, slots, threshold_override=None):
        subgrid_calls.append(sorted(list(slots)))
        empty_in_sub = {s for s in slots if s not in occupied}
        return empty_in_sub, {"mode": "model", "skippedModelEmpty": len(empty_in_sub)}

    module.classify_inventory_subgrid_empty_slots = fake_subgrid

    code = module.run_stash({
        "speed_mode": "adaptive",
        "visual_occupancy_enabled": True,
        "statistics_collection_active": stats_active,
        "operation_delay_ms": 20,
        "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98, "tailThreshold": 0.85},
        "inventory": {
            "startPos": {"x": START_X, "y": START_Y},
            "slotSize": {"w": SLOT_W, "h": SLOT_H},
            "emptySlotThreshold": 5,
            "itemFootprints": {},  # 故意不提供静态尺寸表，验证纯视觉局部复扫去重
        },
    })
    completed = next((e for e in emitted if e["event"] == "stash-completed"), {})
    return {
        "code": code,
        "clicked": [list(s) for s in clicked],
        "cPresses": c_presses[0],
        "subgridCalls": len(subgrid_calls),
        "skippedOccupiedSlots": completed.get("skippedOccupiedSlots", 0),
        "stashedSlots": completed.get("stashedSlots", 0),
    }

print(json.dumps({
    "directDedup": run_multislot_case(stats_active=False, stash_full=False),
    "copyDedup": run_multislot_case(stats_active=True, stash_full=False),
    "stashFullNoLoop": run_multislot_case(stats_active=False, stash_full=True),
}))
`)

  // 1. 极速直点模式：点 (2,0) 后局部复扫跳过剩余 5 格，仅再点下方邻格 (2,3) -> 总点击 2 次！
  assert.equal(result.directDedup.code, 0)
  assert.deepEqual(result.directDedup.clicked, [[2, 0], [2, 3]])
  assert.equal(result.directDedup.cPresses, 0)
  assert.equal(result.directDedup.skippedOccupiedSlots, 5)
  assert.equal(result.directDedup.subgridCalls, 1)

  // 2. 刷图收益复制模式（无静态 footprint 时）：同样仅复制并点击 (2,0) 和 (2,3)，跳过胸甲其余 5 格不空读剪贴板
  assert.equal(result.copyDedup.code, 0)
  assert.deepEqual(result.copyDedup.clicked, [[2, 0], [2, 3]])
  assert.equal(result.copyDedup.cPresses, 2)
  assert.equal(result.copyDedup.skippedOccupiedSlots, 5)
  assert.equal(result.copyDedup.subgridCalls, 1)

  // 3. 仓库满格存不进去时：7 个候选格首轮各最多点 1 次 + 尾帧 1 轮复核 = 14 次，绝不死循环
  assert.equal(result.stashFullNoLoop.code, 0)
  assert.equal(result.stashFullNoLoop.clicked.length, 14)
  assert.equal(result.stashFullNoLoop.stashedSlots, 7)
})

test('国服额外背包（extraColumns）视觉判空全扫、可视左边界校验、0物品快速结束及缺权重保守启发式回退', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

module.ensure_scan_vision_dependencies()
np = module.np

# 1. 国服额外背包截屏范围与屏幕左边界裁剪验证
grabbed_boxes = []
class FakeShot:
    def __init__(self, w, h, fill=10):
        self.width = w
        self.height = h
        arr = np.full((h, w, 4), fill, dtype=np.uint8)
        arr[:, :, 3] = 255
        self._arr = arr
    @property
    def bgra(self):
        return self._arr.tobytes()

def make_screen(mon_left, mon_w, paint_fn=None):
    class FakeScreen:
        monitors = [
            {"left": mon_left, "top": 0, "width": mon_w, "height": 1080},
            {"left": mon_left, "top": 0, "width": mon_w, "height": 1080},
        ]
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def grab(self, box):
            grabbed_boxes.append(dict(box))
            shot = FakeShot(box["width"], box["height"], fill=12)
            if paint_fn is not None:
                paint_fn(shot._arr, box)
            return shot
    return FakeScreen()

# 1a. 正常 1440p 坐标，开启 extraColumns=3，全部在可视边界内（native left=1200, slot_w=50 -> extra left=1050 >= 0）
grabbed_boxes.clear()
module.mss_capture_context = lambda: make_screen(0, 2560)
img_full, valid_full = module._capture_inventory_grid_extended(
    1225, 225, 50, 50, region={"left": 1200, "top": 200, "right": 1800, "bottom": 450}, extra_columns=3
)
box_full = grabbed_boxes[-1]

# 1b. 背包紧贴屏幕左侧（native left=100, slot_w=50），请求 extraColumns=6 -> 仅列 -2..-1 合法，-6..-3 被边界保护拦截
grabbed_boxes.clear()
module.mss_capture_context = lambda: make_screen(0, 1920)
img_clipped, valid_clipped = module._capture_inventory_grid_extended(
    125, 225, 50, 50, region={"left": 100, "top": 200, "right": 700, "bottom": 450}, extra_columns=6
)
box_clipped = grabbed_boxes[-1]

# 2. 权重缺失时的保守视觉像素启发式回退 + 额外背包坐标映射（在 (-2, 1) 与 (11, 4) 绘制彩色物品块）
def paint_items(arr, box):
    # total 14 cols (extra=-2..-1, native=0..11), 5 rows; cell_w=50, cell_h=50
    for tile_col, row, bgr in ((0, 1, (40, 180, 230)), (13, 4, (220, 140, 50))):
        x0, x1 = tile_col * 50 + 8, (tile_col + 1) * 50 - 8
        y0, y1 = row * 50 + 8, (row + 1) * 50 - 8
        arr[y0:y1, x0:x1, 0] = bgr[0]
        arr[y0:y1, x0:x1, 1] = bgr[1]
        arr[y0:y1, x0:x1, 2] = bgr[2]

module.mss_capture_context = lambda: make_screen(0, 2560, paint_fn=paint_items)
empty_h, summary_h = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": "C:/non-existent-weights-file-for-test.npz"},
    "inventory": {
        "region": {"left": 1200, "top": 200, "right": 1800, "bottom": 450},
        "layout": {"extraEnabled": True, "extraColumns": 2, "excludedSlots": []},
    },
})
all_14 = {(c, r) for c in range(-2, 12) for r in range(5)}
non_empty_h = sorted([list(s) for s in (all_14 - empty_h)])

# 3. 使用仓库内置真实 weights.npz 校验 slot-highlight-v2 模型对 14×5（含 2 列额外背包）的批量分类
module.mss_capture_context = lambda: make_screen(0, 2560, paint_fn=paint_items)
empty_real, summary_real = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
    "inventory": {
        "region": {"left": 1200, "top": 200, "right": 1800, "bottom": 450},
        "layout": {"extraEnabled": True, "extraColumns": 2, "excludedSlots": []},
    },
})

# 4. 完整 run_stash 覆盖额外背包 + 主背包全空末尾不短路 + 0物品零移动快速结束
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

def run_extra_case(occupied_slots, extra_cols=2, classified_extra=2):
    clicked = []
    key_downs = []
    emitted = []
    class Keyboard:
        def press(self, key): key_downs.append(str(key))
        def release(self, _k): pass
    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, _b):
            col = int(round((self.position[0] - 1200) / 50.0 - 0.5))
            row = int(round((self.position[1] - 200) / 50.0 - 0.5))
            clicked.append([col, row])
            occupied_slots.discard((col, row))
        def release(self, _b): pass
    module.Key = FakeKey
    module.Button = FakeButton
    module.keyboard = types.SimpleNamespace(Controller=Keyboard)
    module.mouse = types.SimpleNamespace(Controller=Mouse)
    module.emit = lambda event, **payload: emitted.append({"event": event, **payload})
    module.is_running = True
    all_slots = {(c, r) for c in range(-classified_extra, 12) for r in range(5)}
    module.classify_inventory_empty_slots = lambda _cfg: (
        all_slots - set(occupied_slots),
        {
            "mode": "model",
            "skippedModelEmpty": len(all_slots - set(occupied_slots)),
            "extraColumnsRequested": extra_cols,
            "extraColumnsClassified": classified_extra,
            "fallbackReason": "",
        },
    )
    code = module.run_stash({
        "speed_mode": "fixed",
        "visual_occupancy_enabled": True,
        "operation_delay_ms": 20,
        "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
        "inventory": {
            "region": {"left": 1200, "top": 200, "right": 1800, "bottom": 450},
            "emptySlotThreshold": 3,
            "layout": {"extraEnabled": True, "extraColumns": extra_cols, "excludedSlots": [{"column": -1, "row": 0}]},
        },
    })
    completed = next((e for e in emitted if e["event"] == "stash-completed"), {})
    return {
        "code": code,
        "clicked": clicked,
        "keyDowns": key_downs,
        "stashedSlots": completed.get("stashedSlots", 0),
        "emptySlots": completed.get("emptySlots", 0),
        "progress": completed.get("progress", 0),
    }

extra_run = run_extra_case({(11, 4), (-2, 1), (-1, 0), (-3, 0)}, extra_cols=4, classified_extra=2)
zero_run = run_extra_case(set(), extra_cols=2, classified_extra=2)

print(json.dumps({
    "validFull": valid_full,
    "boxFull": box_full,
    "validClipped": valid_clipped,
    "boxClipped": box_clipped,
    "heuristicMode": summary_h["mode"],
    "heuristicExtraClassified": summary_h.get("extraColumnsClassified"),
    "heuristicNonEmpty": non_empty_h,
    "realModelMode": summary_real["mode"],
    "realModelVersion": summary_real["modelVersion"],
    "realExtraClassified": summary_real.get("extraColumnsClassified"),
    "realNonEmptyContainsItems": ((-2, 1) not in empty_real) and ((11, 4) not in empty_real),
    "extraRun": extra_run,
    "zeroRun": zero_run,
}))
`)

  assert.equal(result.validFull, 3)
  assert.deepEqual(result.boxFull, { left: 1050, top: 200, width: 750, height: 250 })

  assert.equal(result.validClipped, 2, '越出屏幕左边界的额外列必须被截断')
  assert.deepEqual(result.boxClipped, { left: 0, top: 200, width: 700, height: 250 })

  assert.equal(result.heuristicMode, 'heuristic')
  assert.equal(result.heuristicExtraClassified, 2)
  assert.deepEqual(result.heuristicNonEmpty, [[-2, 1], [11, 4]])

  assert.equal(result.realModelMode, 'model')
  assert.ok(result.realModelVersion.length > 0)
  assert.equal(result.realExtraClassified, 2)
  assert.equal(result.realNonEmptyContainsItems, true)

  // 额外背包 (-2, 1) 与主背包 (11, 4) 均存入；保护格 (-1, 0) 跳过；越界列 (-3, 0) 不点击
  assert.equal(result.extraRun.code, 0)
  assert.deepEqual(result.extraRun.clicked, [[11, 4], [-2, 1]])
  assert.equal(result.extraRun.stashedSlots, 2)

  // 全盘 0 个有物品格：0 次按键、0 次点击，直接 100% 完成
  assert.equal(result.zeroRun.code, 0)
  assert.deepEqual(result.zeroRun.clicked, [])
  assert.deepEqual(result.zeroRun.keyDowns, [])
  assert.equal(result.zeroRun.progress, 100)
})
