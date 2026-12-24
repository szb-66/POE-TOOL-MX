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
  assert.match(bagViewSource, /popper-style="max-width: 340px"/)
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
        subgrid_calls.append({"slots": sorted(list(slots)), "threshold": threshold_override})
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
        "subgridThresholds": [c["threshold"] for c in subgrid_calls],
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
  assert.deepEqual(result.directDedup.subgridThresholds, [0.98], '局部复扫必须使用严格阈值 0.98 而非 0.85')

  // 2. 刷图收益复制模式（无静态 footprint 时）：同样仅复制并点击 (2,0) 和 (2,3)，跳过胸甲其余 5 格不空读剪贴板
  assert.equal(result.copyDedup.code, 0)
  assert.deepEqual(result.copyDedup.clicked, [[2, 0], [2, 3]])
  assert.equal(result.copyDedup.cPresses, 2)
  assert.equal(result.copyDedup.skippedOccupiedSlots, 5)
  assert.equal(result.copyDedup.subgridCalls, 1)
  assert.deepEqual(result.copyDedup.subgridThresholds, [0.98])

  // 3. 仓库满格存不进去时：7 个候选格首轮各最多点 1 次 + 尾帧 1 轮复核 = 14 次，绝不死循环
  assert.equal(result.stashFullNoLoop.code, 0)
  assert.equal(result.stashFullNoLoop.clicked.length, 14)
  assert.equal(result.stashFullNoLoop.stashedSlots, 7)
})

test('红队回归[P0/P1/P2]：真实 weights.npz 满仓/高延迟 Tooltip 遮挡不误跳邻格、尾帧补点兜底、2×4 连通性收窄、0 物品不污染画像与右/下贴边不丢额外列', () => {
  const result = runPython(`
import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

module.ensure_scan_vision_dependencies()
np = module.np

# ---------- 1. [P0] 使用真实 weights.npz 验证满仓/高延迟暗色 Tooltip 遮挡邻格（神圣石）不会被误跳 ----------
CELL_W, CELL_H = 52, 52
REG = {"left": 1000, "top": 200, "right": 1000 + 12 * CELL_W, "bottom": 200 + 5 * CELL_H}

def make_inventory_frame(item_slots, tooltip_slots=()):
    frame = np.full((5 * CELL_H, 12 * CELL_W, 3), 10, dtype=np.uint8)
    for col, row in item_slots:
        x0, x1 = col * CELL_W + 6, (col + 1) * CELL_W - 6
        y0, y1 = row * CELL_H + 6, (row + 1) * CELL_H - 6
        # 模拟亮色物品图标 + PoE 蓝底背景
        frame[y0:y1, x0:x1] = (90, 45, 35)
        frame[y0 + 8:y1 - 8, x0 + 8:x1 - 8] = (70, 200, 240)
    for col, row in tooltip_slots:
        x0, x1 = col * CELL_W, (col + 1) * CELL_W
        y0, y1 = row * CELL_H, (row + 1) * CELL_H
        # 模拟 PoE 物品暗黑 Tooltip 面板（近黑底色 + 极细浅灰字线），实测易被 weights.npz 判空
        frame[y0:y1, x0:x1] = (14, 14, 16)
        frame[y0 + 14:y0 + 16, x0 + 10:x1 - 10] = (46, 46, 50)
        frame[y0 + 26:y0 + 28, x0 + 12:x1 - 14] = (42, 42, 46)
    return frame

class FrameShot:
    def __init__(self, bgr):
        h, w, _ = bgr.shape
        self.width = w
        self.height = h
        bgra = np.empty((h, w, 4), dtype=np.uint8)
        bgra[:, :, :3] = bgr
        bgra[:, :, 3] = 255
        self.bgra = bgra.tobytes()

def run_tooltip_occlusion_case(stats_active):
    # 场景：格 (2,0) 是满仓/高RTT未立即消失的物品，右侧邻格 (3,0) 是神圣石；点击 (2,0) 15ms 后原格仍在且暗色 Tooltip 盖住了 (3,0)
    current_items = {(2, 0), (3, 0)}
    tooltip_active = [False]
    clicked = []
    c_presses = [0]
    emitted = []
    seq = [1]
    clip = [""]
    clock = [0.0]
    module.time.sleep = lambda s: clock.__setitem__(0, clock[0] + float(s))
    module.time.monotonic = lambda: clock[0]
    module.is_game_foreground = lambda: True
    module.is_ctrl_pressed = lambda: True
    module.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)

    def make_screen():
        class DynamicScreen:
            monitors = [{"left": 0, "top": 0, "width": 2560, "height": 1440}] * 2
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def grab(self, box):
                full = make_inventory_frame(current_items, tooltip_slots={(3, 0)} if tooltip_active[0] else ())
                lx = max(0, box["left"] - REG["left"])
                ty = max(0, box["top"] - REG["top"])
                crop = full[ty:ty + box["height"], lx:lx + box["width"]]
                return FrameShot(crop)
        return DynamicScreen()

    module.mss_capture_context = make_screen
    module.classify_inventory_empty_slots = module._DEFAULT_CLASSIFY_INVENTORY_EMPTY_SLOTS
    module.classify_inventory_subgrid_empty_slots = module._DEFAULT_CLASSIFY_INVENTORY_SUBGRID_EMPTY_SLOTS

    class FakeKey:
        ctrl = "Key.ctrl"
        shift = "Key.shift"
    class FakeButton:
        left = "Button.left"
    class Keyboard:
        def press(self, key):
            if key == "c":
                c_presses[0] += 1
                col = int(round((mouse_inst.position[0] - REG["left"]) / float(CELL_W) - 0.5))
                row = int(round((mouse_inst.position[1] - REG["top"]) / float(CELL_H) - 0.5))
                if (col, row) == (2, 0):
                    clip[0] = "Item Class: Body Armours\\nRarity: Rare\\nUnmapped Chest\\nCustom Base\\n--------"
                    seq[0] += 1
                elif (col, row) == (3, 0):
                    clip[0] = "Item Class: Stackable Currency\\nRarity: Currency\\nDivine Orb\\nStack Size: 1/20\\n--------"
                    seq[0] += 1
                else:
                    clip[0] = ""
        def release(self, _k): pass
    class Mouse:
        def __init__(self): self.position = (0, 0)
        def press(self, _b):
            col = int(round((self.position[0] - REG["left"]) / float(CELL_W) - 0.5))
            row = int(round((self.position[1] - REG["top"]) / float(CELL_H) - 0.5))
            clicked.append([col, row])
            if (col, row) == (2, 0):
                # 模拟国际服高延迟/满仓：点击 (2,0) 后原格仍在且弹出暗色 Tooltip 盖住 (3,0)
                tooltip_active[0] = True
            elif (col, row) == (3, 0):
                # 移到 (3,0) 点击神圣石：神圣石成功入库且 Tooltip 移走
                tooltip_active[0] = False
                current_items.discard((3, 0))
                current_items.discard((2, 0))  # 模拟随后延迟回包 (2,0) 也入库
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

    # 先验证暗色 Tooltip 格 (3,0) 确实会被真实 weights.npz 判为空格（确认红队复现条件成立）
    tooltip_frame = make_inventory_frame({(2, 0)}, tooltip_slots={(3, 0)})
    from slot_highlight_classifier import classify_empty_slots, load_classifier
    real_clf = load_classifier(${JSON.stringify(weightsPath)})
    probs, _ = classify_empty_slots(tooltip_frame, 12, 5, real_clf, empty_threshold=0.98, order="column-major")
    p_empty_origin = float(probs[2 * 5 + 0][2])
    p_empty_tooltip = float(probs[3 * 5 + 0][2])

    code = module.run_stash({
        "speed_mode": "adaptive",
        "visual_occupancy_enabled": True,
        "statistics_collection_active": stats_active,
        "operation_delay_ms": 20,
        "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98, "tailThreshold": 0.85},
        "inventory": {"region": REG, "emptySlotThreshold": 5, "itemFootprints": {}},
    })
    return {
        "code": code,
        "clicked": clicked,
        "cPresses": c_presses[0],
        "pEmptyOrigin": round(p_empty_origin, 4),
        "pEmptyTooltip": round(p_empty_tooltip, 4),
        "divineStashed": [3, 0] in clicked,
    }

p0_direct = run_tooltip_occlusion_case(stats_active=False)
p0_copy = run_tooltip_occlusion_case(stats_active=True)

# ---------- 2. [P0-②] 尾帧无遮挡兜底覆盖被局部复扫跳过的格子 ----------
tail_recovery_clicked = []
emitted_tail = []
clock_t = [0.0]
module.time.sleep = lambda s: clock_t.__setitem__(0, clock_t[0] + float(s))
module.time.monotonic = lambda: clock_t[0]
module.is_game_foreground = lambda: True
module.is_ctrl_pressed = lambda: True
module.is_running = True
module.emit = lambda event, **payload: emitted_tail.append({"event": event, **payload})

class FakeKeyT:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButtonT:
    left = "Button.left"
class KeyboardT:
    def press(self, _k): pass
    def release(self, _k): pass
class MouseT:
    def __init__(self): self.position = (0, 0)
    def press(self, _b):
        col = int(round((self.position[0] - REG["left"]) / float(CELL_W) - 0.5))
        row = int(round((self.position[1] - REG["top"]) / float(CELL_H) - 0.5))
        tail_recovery_clicked.append([col, row])
    def release(self, _b): pass

module.Key = FakeKeyT
module.Button = FakeButtonT
module.keyboard = types.SimpleNamespace(Controller=KeyboardT)
module.mouse = types.SimpleNamespace(Controller=MouseT)

all_native = {(c, r) for c in range(12) for r in range(5)}
classify_calls = [0]
def fake_classify_tail_safety(_cfg):
    classify_calls[0] += 1
    if classify_calls[0] == 1:
        # 开局：(2,0) 和 (3,0) 均有物品
        return all_native - {(2, 0), (3, 0)}, {"mode": "model", "skippedModelEmpty": 58, "fallbackReason": ""}
    # 尾帧（光标已移出背包零遮挡）：发现此前被局部复扫误跳的 (3,0) 仍有神圣石残留！
    return all_native - {(3, 0)}, {"mode": "model", "skippedModelEmpty": 59, "fallbackReason": ""}

# 模拟极端异常帧撕裂：局部复扫把 (2,0) 和 (3,0) 都误报为空，导致主循环跳过 (3,0)
module.classify_inventory_empty_slots = fake_classify_tail_safety
module.classify_inventory_subgrid_empty_slots = lambda _cfg, slots, threshold_override=None: (set(slots), {"mode": "model"})

tail_code = module.run_stash({
    "speed_mode": "adaptive",
    "visual_occupancy_enabled": True,
    "operation_delay_ms": 20,
    "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98, "tailThreshold": 0.85},
    "inventory": {"region": REG, "emptySlotThreshold": 5},
})
tail_done = next(e for e in emitted_tail if e["event"] == "stash-completed")
tail_recovery_snapshot = list(tail_recovery_clicked)

# ---------- 3. [P1] 2×4 连通性收窄：孤立 1×1 与跨空格独立物品零局部复扫 ----------
isolated_neighbors = module._find_potential_multislot_neighbors(
    0, 0, {(0, 2), (1, 1), (1, 3)}, 0, 11, excluded_slots=set(), empty_slots=set()
)
gap_neighbors = module._find_potential_multislot_neighbors(
    0, 0, {(0, 1), (0, 3)}, 0, 11, excluded_slots=set(), empty_slots={(0, 2)}
)
chest_neighbors = module._find_potential_multislot_neighbors(
    2, 0, {(2, 1), (2, 2), (3, 0), (3, 1), (3, 2), (2, 4)}, 0, 11, excluded_slots=set(), empty_slots=set()
)

# 孤立 1×1 散货完整 run_stash 零次局部复扫
iso_subgrid_calls = [0]
module.classify_inventory_empty_slots = lambda _cfg: (
    all_native - {(0, 0), (0, 2), (1, 1), (4, 4)},
    {"mode": "model", "skippedModelEmpty": 56, "fallbackReason": ""},
)
def count_subgrid(_cfg, slots, threshold_override=None):
    iso_subgrid_calls[0] += 1
    return set(), {"mode": "model"}
module.classify_inventory_subgrid_empty_slots = count_subgrid
module.is_running = True
iso_code = module.run_stash({
    "speed_mode": "adaptive",
    "visual_occupancy_enabled": True,
    "operation_delay_ms": 20,
    "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
    "inventory": {"region": REG, "emptySlotThreshold": 5},
})

# ---------- 4. [P2-1] 0 物品快速结束不上报 speedProfileSummary ----------
emitted_zero = []
module.emit = lambda event, **payload: emitted_zero.append({"event": event, **payload})
module.classify_inventory_empty_slots = lambda _cfg: (all_native, {"mode": "model", "skippedModelEmpty": 60, "fallbackReason": ""})
module.is_running = True
zero_adaptive_code = module.run_stash({
    "speed_mode": "adaptive",
    "visual_occupancy_enabled": True,
    "operation_delay_ms": 40,
    "emptySlotModel": {"weightsPath": "fake.npz", "threshold": 0.98},
    "inventory": {"region": REG, "emptySlotThreshold": 5},
    "environment_key": "env-zero",
    "adaptive_profile": {"stableMoveDelayMs": 12.0, "emaCopyMs": 6.0},
})
zero_completed = next(e for e in emitted_zero if e["event"] == "stash-completed")

# ---------- 5. [P2-2] 额外背包左扩展仅校验左边界 cand_left < v_left ----------
# 原生背包右缘/底缘轻微越出屏幕 2px (right=1922 > 1920, bottom=1082 > 1080)，左侧额外列完全在屏内 (>=0)
edge_bounds, edge_valid_extra = module._resolve_inventory_capture_bounds(
    1347, 855, 50, 50,
    region={"left": 1322, "top": 832, "right": 1922, "bottom": 1082},
    extra_columns=3,
    visible_bounds=(0, 0, 1920, 1080),
)

print(json.dumps({
    "p0Direct": p0_direct,
    "p0Copy": p0_copy,
    "tailCode": tail_code,
    "tailRecoveryClicked": tail_recovery_snapshot,
    "tailStashedSlots": tail_done.get("stashedSlots"),
    "tailSkippedOccupied": tail_done.get("skippedOccupiedSlots"),
    "isolatedNeighbors": isolated_neighbors,
    "gapNeighbors": gap_neighbors,
    "chestNeighbors": chest_neighbors,
    "isoCode": iso_code,
    "isoSubgridCalls": iso_subgrid_calls[0],
    "zeroAdaptiveCode": zero_adaptive_code,
    "zeroHasSpeedSummary": "speedProfileSummary" in zero_completed,
    "edgeValidExtra": edge_valid_extra,
    "edgeBounds": list(edge_bounds),
}))
`)

  // [P0] 真实 weights.npz 下暗色 Tooltip 确有高判空概率，但原格变空硬门控拦截了误跳，神圣石 (3,0) 100% 入库！
  assert.equal(result.p0Direct.code, 0)
  assert.ok(result.p0Direct.pEmptyTooltip >= 0.85, `暗色 Tooltip 应确实被模型高概率判空以复现红队场景: ${result.p0Direct.pEmptyTooltip}`)
  assert.ok(result.p0Direct.pEmptyOrigin < 0.5, `原格物品仍在时不得被判空: ${result.p0Direct.pEmptyOrigin}`)
  assert.equal(result.p0Direct.divineStashed, true, '直点模式下满仓/高延迟 Tooltip 遮挡绝不得漏存神圣石')

  assert.equal(result.p0Copy.code, 0)
  assert.equal(result.p0Copy.divineStashed, true, '刷图收益复制模式下 Tooltip 遮挡绝不得漏存神圣石')
  assert.equal(result.p0Copy.cPresses, 2)

  // [P0-②] 尾帧兜底找回主循环被局部复扫误跳的 (3,0)
  assert.equal(result.tailCode, 0)
  assert.deepEqual(result.tailRecoveryClicked, [[2, 0], [3, 0]])
  assert.equal(result.tailStashedSlots, 2)
  assert.equal(result.tailSkippedOccupied, 0)

  // [P1] 2×4 连通性收窄
  assert.deepEqual(result.isolatedNeighbors, [], '孤立 1×1（无紧邻右侧或下方占用格）直接返回空')
  assert.deepEqual(result.gapNeighbors, [[0, 1]], '不跨越空格把独立物品 (0,3) 纳入复扫')
  assert.deepEqual(result.chestNeighbors, [[2, 1], [2, 2], [3, 0], [3, 1], [3, 2]], '2×3 连通块限制在 2×4 窗口内不含 (2,4)')
  assert.equal(result.isoCode, 0)
  assert.equal(result.isoSubgridCalls, 0, '孤立 1×1 散货零次局部复扫')

  // [P2-1] 0 物品快速结束不上报 speedProfileSummary
  assert.equal(result.zeroAdaptiveCode, 0)
  assert.equal(result.zeroHasSpeedSummary, false, '0 物品快速结束不得上报未实测的 speedProfileSummary')

  // [P2-2] 原生背包右/下轻微贴边越界不连坐丢弃左侧屏内额外列
  assert.equal(result.edgeValidExtra, 3)
  assert.deepEqual(result.edgeBounds, [1172, 832, 1922, 1082])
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

test('顶/底行（row=0/row=4）纵向格线自对齐与格芯内缩：4K/1080p 真实空背包抗偏移与外框侵入 0 误报，真实全品类物品 0 漏存且子网格复扫一致', () => {
  const examplePath = fileURLToPath(new URL('../src/assets/images/title-calibration/inventory-grid-example.webp', import.meta.url))
  const normalStashPath = fileURLToPath(new URL('./fixtures/stashPickup/normal-unsearched.jpg', import.meta.url))
  const quadStashPath = fileURLToPath(new URL('./fixtures/stashPickup/quad-highlight.jpg', import.meta.url))

  const result = runPython(`
import importlib.util, json, sys, cv2
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

module.ensure_scan_vision_dependencies()
np = module.np
from slot_highlight_classifier import classify_empty_slots, load_classifier

clf = load_classifier(${JSON.stringify(weightsPath)})

class FrameShot:
    def __init__(self, bgr):
        h, w, _ = bgr.shape
        self.width = w
        self.height = h
        bgra = np.empty((h, w, 4), dtype=np.uint8)
        bgra[:, :, :3] = bgr
        bgra[:, :, 3] = 255
        self.bgra = bgra.tobytes()

def make_screen_from_image(full_bgr):
    H, W = full_bgr.shape[:2]
    class ImgScreen:
        monitors = [{"left": 0, "top": 0, "width": W, "height": H}] * 2
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def grab(self, box):
            l, t = int(box["left"]), int(box["top"])
            w, h = int(box["width"]), int(box["height"])
            crop = full_bgr[t:t + h, l:l + w]
            return FrameShot(crop)
    return ImgScreen()

# 1. 真实 PoE 1 空背包实图（inventory-grid-example.webp），分别缩放到 4K (cell=99.4px) 与 1080p (cell=52.5px)
ex = cv2.imdecode(np.fromfile(${JSON.stringify(examplePath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
scale4k = 99.4 / 36.5
ex4k = cv2.resize(ex, (int(round(ex.shape[1] * scale4k)), int(round(ex.shape[0] * scale4k))), interpolation=cv2.INTER_CUBIC)
L0, T0, R0, B0 = int(round(11 * scale4k)), int(round(194.5 * scale4k)), int(round(449 * scale4k)), int(round(377 * scale4k))

scale1080 = 52.5 / 36.5
ex1080 = cv2.resize(ex, (int(round(ex.shape[1] * scale1080)), int(round(ex.shape[0] * scale1080))), interpolation=cv2.INTER_AREA)
L1, T1, R1, B1 = int(round(11 * scale1080)), int(round(194.5 * scale1080)), int(round(449 * scale1080)), int(round(377 * scale1080))

def eval_empty_scenario(full_bgr, region_tuple):
    l, t, r, b = region_tuple
    module.mss_capture_context = lambda: make_screen_from_image(full_bgr)
    empties, summary = module.classify_inventory_empty_slots({
        "visual_occupancy_enabled": True,
        "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
        "inventory": {"region": {"left": l, "top": t, "right": r, "bottom": b}},
    })
    fp_by_row = [sum(1 for c in range(12) if (c, row) not in empties) for row in range(5)]
    return {"fpByRow": fp_by_row, "totalEmpty": len(empties), "alignedBounds": summary.get("alignedBounds")}

empty_cases = {
    "4kExact": eval_empty_scenario(ex4k, (L0, T0, R0, B0)),
    "4kDyPlus6": eval_empty_scenario(ex4k, (L0, T0 + 6, R0, B0 + 6)),
    "4kDyMinus6": eval_empty_scenario(ex4k, (L0, T0 - 6, R0, B0 - 6)),
    "4kDyPlus33": eval_empty_scenario(ex4k, (L0, T0 + 33, R0, B0 + 33)),
    "4kDyMinus25": eval_empty_scenario(ex4k, (L0, T0 - 25, R0, B0 - 25)),
    "4kOuterPad18": eval_empty_scenario(ex4k, (L0 - 12, T0 - 18, R0 + 12, B0 + 18)),
    "4kStepHPlus6": eval_empty_scenario(ex4k, (L0, T0 - 15, R0, B0 + 15)),
    "1080pDyPlus16": eval_empty_scenario(ex1080, (L1, T1 + 16, R1, B1 + 16)),
    "1080pOuterPad10": eval_empty_scenario(ex1080, (L1, T1 - 10, R1, B1 + 10)),
}

# 2. 真实全品类物品零漏存压测（normal-unsearched 71件 + quad-highlight 547件）+ 将真实物品贴入空背包 row=0/row=4 验证偏移下仍零漏存且子网格一致
stash_un = cv2.imdecode(np.fromfile(${JSON.stringify(normalStashPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
stash_q = cv2.imdecode(np.fromfile(${JSON.stringify(quadStashPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)

p_un_base, _ = classify_empty_slots(stash_un, 12, 12, clf, empty_threshold=0.98, order="row-major", margin_ratio=0.08)
occ_un = p_un_base[:, 2] < 0.5
p_un_new, _ = classify_empty_slots(stash_un, 12, 12, clf, empty_threshold=0.98, order="row-major", margin_ratio=module.INVENTORY_EMPTY_MARGIN_RATIO)
un_missed = int((p_un_new[occ_un, 2] >= 0.98).sum())

p_q_base, _ = classify_empty_slots(stash_q, 24, 24, clf, empty_threshold=0.98, order="row-major", margin_ratio=0.08)
occ_q = p_q_base[:, 2] < 0.5
p_q_new, _ = classify_empty_slots(stash_q, 24, 24, clf, empty_threshold=0.98, order="row-major", margin_ratio=module.INVENTORY_EMPTY_MARGIN_RATIO)
q_missed = int((p_q_new[occ_q, 2] >= 0.98).sum())

# 在 4K 空背包的 row=0 (2,0)、row=1 (2,1) 与 row=4 (9,4) 放入真实仓库里的 1×1 物品，施加 +33px 偏移测试整盘与子网格一致性
mixed = ex4k.copy()
H_s, W_s = stash_un.shape[:2]
real_item_patches = []
for idx in range(144):
    if occ_un[idx]:
        r_s, c_s = divmod(idx, 12)
        sx0, sy0, sx1, sy1 = int(round(c_s * W_s / 12)), int(round(r_s * H_s / 12)), int(round((c_s + 1) * W_s / 12)), int(round((r_s + 1) * H_s / 12))
        real_item_patches.append(stash_un[sy0 + 4:sy1 - 4, sx0 + 4:sx1 - 4])
        if len(real_item_patches) >= 4:
            break

placed_items = [(2, 0), (2, 1), (9, 4), (5, 2)]
for (col, row), patch in zip(placed_items, real_item_patches):
    cx0 = L0 + int(round(col * (R0 - L0) / 12.0)) + 5
    cx1 = L0 + int(round((col + 1) * (R0 - L0) / 12.0)) - 5
    cy0 = T0 + int(round(row * (B0 - T0) / 5.0)) + 5
    cy1 = T0 + int(round((row + 1) * (B0 - T0) / 5.0)) - 5
    mixed[cy0:cy1, cx0:cx1] = cv2.resize(patch, (cx1 - cx0, cy1 - cy0), interpolation=cv2.INTER_AREA)

module.mss_capture_context = lambda: make_screen_from_image(mixed)
mixed_cfg = {
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
    "inventory": {"region": {"left": L0, "top": T0 + 33, "right": R0, "bottom": B0 + 33}},
}
mixed_empty, mixed_summary = module.classify_inventory_empty_slots(mixed_cfg)
all60 = {(c, r) for c in range(12) for r in range(5)}
mixed_detected_items = sorted([list(s) for s in (all60 - mixed_empty)])

# 使用 alignedBounds 复扫局部子网格 [(2,0), (2,1), (3,0), (3,1)]：验证 (2,0)(2,1) 仍判非空，(3,0)(3,1) 判空
sub_inv = dict(mixed_cfg["inventory"])
sub_inv["_alignedBounds"] = mixed_summary.get("alignedBounds")
sub_empty, sub_summary = module.classify_inventory_subgrid_empty_slots(
    {**mixed_cfg, "inventory": sub_inv},
    [(2, 0), (2, 1), (3, 0), (3, 1)],
    threshold_override=0.98,
)

# 3. 合成平色帧与噪声帧必须返回 None（严禁误触发自对齐）
flat_frame = np.full((260, 624, 3), 10, dtype=np.uint8)
flat_frame[6:46, 110:150] = (70, 200, 240)
rng = np.random.default_rng(7)
noise_frame = rng.integers(0, 255, size=(500, 1200, 3), dtype=np.uint8)
flat_aln = module._detect_inventory_vertical_alignment(flat_frame, 52.0)
noise_aln = module._detect_inventory_vertical_alignment(noise_frame, 100.0)

print(json.dumps({
    "emptyCases": empty_cases,
    "unOccupiedCount": int(occ_un.sum()),
    "unMissed": un_missed,
    "quadOccupiedCount": int(occ_q.sum()),
    "quadMissed": q_missed,
    "mixedDetectedItems": mixed_detected_items,
    "mixedHasAlignedBounds": bool(mixed_summary.get("alignedBounds")),
    "subEmpty": sorted([list(s) for s in sub_empty]),
    "subMode": sub_summary.get("mode"),
    "flatAln": flat_aln,
    "noiseAln": noise_aln,
}))
`)

  for (const [name, c] of Object.entries(result.emptyCases)) {
    assert.deepEqual(c.fpByRow, [0, 0, 0, 0, 0], `${name} 各行（尤其 row=0 与 row=4）必须 0 误报`)
    assert.equal(c.totalEmpty, 60, `${name} 应准确识别全部 60 个空格`)
  }
  assert.ok(result.emptyCases['4kDyPlus33'].alignedBounds, '偏移 +33px 应触发纵向格线自对齐')
  assert.ok(result.emptyCases['4kOuterPad18'].alignedBounds, '外框多框 ±18px 应触发纵向格线自对齐')
  assert.equal(result.unMissed, 0, `normal-unsearched ${result.unOccupiedCount} 件真实物品必须 0 漏存`)
  assert.equal(result.quadMissed, 0, `quad-highlight ${result.quadOccupiedCount} 件真实物品必须 0 漏存`)
  assert.equal(result.mixedHasAlignedBounds, true)
  assert.deepEqual(result.mixedDetectedItems, [[2, 0], [2, 1], [5, 2], [9, 4]], '偏移 +33px 下 row=0 与 row=4 真实物品必须 100% 检出且其余 56 个空格 0 误报')
  assert.equal(result.subMode, 'model')
  assert.deepEqual(result.subEmpty, [[3, 0], [3, 1]], '子网格复扫必须与整盘预扫复用同一 alignedBounds 与内缩比例')
  assert.equal(result.flatAln, null, '平色合成帧严禁误触发自对齐')
  assert.equal(result.noiseAln, null, '随机噪声帧严禁误触发自对齐')
})

test('红队回归[P0/P1/P2]：满包 2×3/2×2 与对抗横纹零误漂移（205 真实图标零漏存）、尾帧 alignedBounds 协同与非背包画面防护', () => {
  const examplePath = fileURLToPath(new URL('../src/assets/images/title-calibration/inventory-grid-example.webp', import.meta.url))
  const relicAltarPath = fileURLToPath(new URL('./fixtures/sanctum/relic-altar.png', import.meta.url))
  const materialsDir = fileURLToPath(new URL('../src/assets/images/crafting-materials', import.meta.url))
  const currencyDir = fileURLToPath(new URL('../src/assets/images/crafting-currency', import.meta.url))
  const sanctumCurrencyDir = fileURLToPath(new URL('../electron/assets/sanctum/currency', import.meta.url))
  const mapCurrencyDir = fileURLToPath(new URL('../electron/assets/map-mechanic-currency', import.meta.url))

  const result = runPython(`
import glob, importlib.util, json, os, sys, types, cv2
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

module.ensure_scan_vision_dependencies()
np = module.np
from slot_highlight_classifier import classify_empty_slots, load_classifier

clf = load_classifier(${JSON.stringify(weightsPath)})

class FrameShot:
    def __init__(self, bgr):
        h, w, _ = bgr.shape
        self.width = w
        self.height = h
        bgra = np.empty((h, w, 4), dtype=np.uint8)
        bgra[:, :, :3] = bgr
        bgra[:, :, 3] = 255
        self.bgra = bgra.tobytes()

def make_screen(full_bgr):
    H, W = full_bgr.shape[:2]
    class ImgScreen:
        monitors = [{"left": 0, "top": 0, "width": W, "height": H}] * 2
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def grab(self, box):
            l, t = int(box["left"]), int(box["top"])
            w, h = int(box["width"]), int(box["height"])
            return FrameShot(full_bgr[t:t + h, l:l + w])
    return ImgScreen()

ex = cv2.imdecode(np.fromfile(${JSON.stringify(examplePath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
sc4 = 99.4 / 36.5
ex4k = cv2.resize(ex, (int(round(ex.shape[1] * sc4)), int(round(ex.shape[0] * sc4))), interpolation=cv2.INTER_CUBIC)
L0, T0, R0, B0 = int(round(11 * sc4)), int(round(194.5 * sc4)), int(round(449 * sc4)), int(round(377 * sc4))

sc1 = 52.5 / 36.5
ex1080 = cv2.resize(ex, (int(round(ex.shape[1] * sc1)), int(round(ex.shape[0] * sc1))), interpolation=cv2.INTER_AREA)
L1, T1, R1, B1 = int(round(11 * sc1)), int(round(194.5 * sc1)), int(round(449 * sc1)), int(round(377 * sc1))

def paint_item(img, L, T, R, B, col0, row0, wc, hc, shift_frac=0.0, bright=True):
    cw = (R - L) / 12.0
    ch = (B - T) / 5.0
    x0 = L + int(round(col0 * cw)) + 2
    x1 = L + int(round((col0 + wc) * cw)) - 2
    y0 = T + int(round(row0 * ch)) + 2
    y1 = T + int(round((row0 + hc) * ch)) - 2
    img[y0:y1, x0:x1] = (55, 28, 22)
    img[y0 + 6:y1 - 6, x0 + 8:x1 - 8] = (75, 82, 95)
    for k in range(1, hc + 1):
        ys = T + int(round((row0 + k + shift_frac) * ch))
        if y0 + 5 <= ys < y1 - 5:
            img[max(y0, ys - 5):min(y1, ys + 6), x0 + 4:x1 - 4] = (14, 14, 16)
            img[ys - 1:ys + 2, x0 + 4:x1 - 4] = (180, 175, 165) if bright else (52, 50, 48)

def build_adv_scene(base, L, T, R, B, mode, bright=True):
    im = base.copy()
    if mode == "full_2x3_2x2":
        for c in range(0, 12, 2):
            paint_item(im, L, T, R, B, c, 0, 2, 3, 0.0, bright)
            paint_item(im, L, T, R, B, c, 3, 2, 2, 0.0, bright)
    elif mode == "8cols_2x3_2x2":
        for c in range(0, 8, 2):
            paint_item(im, L, T, R, B, c, 0, 2, 3, 0.0, bright)
            paint_item(im, L, T, R, B, c, 3, 2, 2, 0.0, bright)
    elif mode == "top3_2x3":
        for c in range(0, 12, 2):
            paint_item(im, L, T, R, B, c, 0, 2, 3, 0.0, bright)
    elif mode == "adv_10cols_shift38":
        for c in range(0, 10, 2):
            paint_item(im, L, T, R, B, c, 0, 2, 3, -0.38, bright)
            paint_item(im, L, T, R, B, c, 3, 2, 2, -0.38, bright)
    return im

# ---------- 1. [P0-1] 4 类对抗场景（4K & 1080p，亮纹 & 暗灰金属纹）：|dy| <= 2px 且无高度畸变 ----------
p0_failures = []
for res_lbl, base, L, T, R, B in (("4K", ex4k, L0, T0, R0, B0), ("1080p", ex1080, L1, T1, R1, B1)):
    cw = (R - L) / 12.0
    for mode in ("full_2x3_2x2", "8cols_2x3_2x2", "top3_2x3", "adv_10cols_shift38"):
        for bright in (True, False):
            sc_img = build_adv_scene(base, L, T, R, B, mode, bright=bright)
            det = module._detect_inventory_vertical_alignment(sc_img[T:B, L:R], cw)
            if det is not None:
                dy, ah, _sc = det
                if abs(dy) > 2 or abs((dy + ah) - (B - T)) > 4:
                    p0_failures.append({"res": res_lbl, "mode": mode, "bright": bright, "det": [dy, ah]})

# 8cols_2x3_2x2 右侧 4 列（20 空格）零误报校验
sc_8cols = build_adv_scene(ex4k, L0, T0, R0, B0, "8cols_2x3_2x2", bright=True)
module.mss_capture_context = lambda: make_screen(sc_8cols)
emp_8cols, _ = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
    "inventory": {"region": {"left": L0, "top": T0, "right": R0, "bottom": B0}},
})
right_empty_expected = {(c, r) for c in range(8, 12) for r in range(5)}
fp_8cols = sorted([list(s) for s in (right_empty_expected - emp_8cols)])

# 205 真实 PoE 图标逐一置于 adv_10cols_shift38 的 (10,4)（最严苛无底色暗背景）：零漏存 + 右侧 9 空格零误报
icons = sorted(set(
    glob.glob(os.path.join(${JSON.stringify(materialsDir)}, "*.png"))
    + glob.glob(os.path.join(${JSON.stringify(currencyDir)}, "*.png"))
    + glob.glob(os.path.join(${JSON.stringify(sanctumCurrencyDir)}, "*.png"))
    + glob.glob(os.path.join(${JSON.stringify(mapCurrencyDir)}, "*.png"))
))[:205]
adv_base = build_adv_scene(ex4k, L0, T0, R0, B0, "adv_10cols_shift38", bright=False)
cw4 = (R0 - L0) / 12.0
ch4 = (B0 - T0) / 5.0
missed_icons = []
max_adv_fp = 0
empty_9 = {(10, 0), (10, 1), (10, 2), (10, 3), (11, 0), (11, 1), (11, 2), (11, 3), (11, 4)}
for icon_path in icons:
    ic = cv2.imdecode(np.fromfile(icon_path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if ic is None:
        continue
    frame = adv_base.copy()
    cx0 = L0 + int(round(10 * cw4)) + 8
    cx1 = L0 + int(round(11 * cw4)) - 8
    cy0 = T0 + int(round(4 * ch4)) + 8
    cy1 = T0 + int(round(5 * ch4)) - 8
    ic_r = cv2.resize(ic, (cx1 - cx0, cy1 - cy0), interpolation=cv2.INTER_AREA)
    if ic_r.ndim == 3 and ic_r.shape[2] == 4:
        alpha = ic_r[:, :, 3:4].astype(np.float32) / 255.0
        frame[cy0:cy1, cx0:cx1] = np.clip(
            ic_r[:, :, :3] * alpha + frame[cy0:cy1, cx0:cx1].astype(np.float32) * (1.0 - alpha), 0, 255
        ).astype(np.uint8)
    else:
        frame[cy0:cy1, cx0:cx1] = ic_r[:, :, :3]
    module.mss_capture_context = lambda f=frame: make_screen(f)
    emp_set, _ = module.classify_inventory_empty_slots({
        "visual_occupancy_enabled": True,
        "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
        "inventory": {"region": {"left": L0, "top": T0, "right": R0, "bottom": B0}},
    })
    if (10, 4) in emp_set:
        missed_icons.append(os.path.basename(icon_path))
    max_adv_fp = max(max_adv_fp, len(empty_9 - emp_set))

# ---------- 2. [P1-1] 尾帧复核与预筛 alignedBounds 协同 ----------
# 2a) 预筛在 dy=+33px 锁定 alignedBounds，尾帧即使背包满仓未清空仍稳定复用同一 alignedBounds
module.mss_capture_context = lambda: make_screen(ex4k)
pre_emp, pre_sum = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
    "inventory": {"region": {"left": L0, "top": T0 + 33, "right": R0, "bottom": B0 + 33}},
})
prescan_aligned = pre_sum.get("alignedBounds")
full_shifted = build_adv_scene(ex4k, L0, T0, R0, B0, "full_2x3_2x2", bright=True)
module.mss_capture_context = lambda: make_screen(full_shifted)
_, tail_reused_sum = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.85},
    "inventory": {
        "region": {"left": L0, "top": T0 + 33, "right": R0, "bottom": B0 + 33},
        "_prescanAlignedBounds": prescan_aligned,
    },
})

# 2b) 预筛满包遮挡未能检出格线（prescan_aligned=None），尾帧清空后露出真实 +33px 偏移格线可自动对齐
module.mss_capture_context = lambda: make_screen(full_shifted)
_, occluded_pre_sum = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.98},
    "inventory": {"region": {"left": L0, "top": T0 + 33, "right": R0, "bottom": B0 + 33}},
})
module.mss_capture_context = lambda: make_screen(ex4k)
tail_recovered_emp, tail_recovered_sum = module.classify_inventory_empty_slots({
    "visual_occupancy_enabled": True,
    "emptySlotModel": {"weightsPath": ${JSON.stringify(weightsPath)}, "threshold": 0.85},
    "inventory": {"region": {"left": L0, "top": T0 + 33, "right": R0, "bottom": B0 + 33}},
})

# ---------- 3. [P2-1] 非背包画面（relic-altar.png 与周期地砖）严格返回 None ----------
ra = cv2.imdecode(np.fromfile(${JSON.stringify(relicAltarPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
ra_4k = cv2.resize(ra, (1193, 497), interpolation=cv2.INTER_AREA)
ra_det = module._detect_inventory_vertical_alignment(ra_4k, 99.4)
tiles_bright = np.full((497, 1193, 3), 85, dtype=np.uint8)
tiles_dark = np.full((497, 1193, 3), 20, dtype=np.uint8)
for y in range(23, 497, 96):
    tiles_bright[max(0, y - 4):min(497, y + 5), :] = (18, 22, 26)
    tiles_bright[max(0, y - 1):min(497, y + 2), :] = (55, 62, 68)
    tiles_dark[max(0, y - 4):min(497, y + 5), :] = (8, 8, 9)
    tiles_dark[max(0, y - 1):min(497, y + 2), :] = (48, 50, 52)
tiles_bright_det = module._detect_inventory_vertical_alignment(tiles_bright, 99.4)
tiles_dark_det = module._detect_inventory_vertical_alignment(tiles_dark, 99.4)

print(json.dumps({
    "p0Failures": p0_failures,
    "fp8cols": fp_8cols,
    "iconCount": len(icons),
    "missedIcons": missed_icons,
    "maxAdvFp": max_adv_fp,
    "prescanAligned": prescan_aligned,
    "tailReusedAligned": tail_reused_sum.get("alignedBounds"),
    "occludedPreAligned": occluded_pre_sum.get("alignedBounds"),
    "tailRecoveredAligned": tail_recovered_sum.get("alignedBounds"),
    "tailRecoveredEmptyCount": len(tail_recovered_emp),
    "raDet": ra_det,
    "tilesBrightDet": tiles_bright_det,
    "tilesDarkDet": tiles_dark_det,
}))
`)

  assert.deepEqual(result.p0Failures, [], '所有 4K/1080p 多占格与对抗横纹场景不得发生 |dy|>2px 误漂移或高度畸变')
  assert.deepEqual(result.fp8cols, [], '8/12 列放 2×3+2×2 装备时，右侧 4 列 20 个空格必须 0 误报')
  assert.equal(result.iconCount, 205, '应压测完整 205 个真实 PoE 图标')
  assert.deepEqual(result.missedIcons, [], '对抗横纹下 205 个真实 PoE 图标置入 row=4 必须 0 漏存')
  assert.equal(result.maxAdvFp, 0, '对抗横纹场景右侧其余 9 个空格必须 0 误报')
  assert.ok(Array.isArray(result.prescanAligned), '预筛偏移 +33px 应锁定 alignedBounds')
  assert.deepEqual(result.tailReusedAligned, result.prescanAligned, '尾帧复核应稳定复用预筛 alignedBounds，绝不因满仓发生分叉或二次漂移')
  assert.equal(result.occludedPreAligned, null, '预筛满包遮挡大件时应保守不误漂移')
  assert.ok(Array.isArray(result.tailRecoveredAligned), '尾帧清空露出真格线后应自动锁定 alignedBounds')
  assert.equal(result.tailRecoveredEmptyCount, 60, '尾帧清空后 60/60 空格必须全部识别为空')
  assert.equal(result.raDet, null, 'relic-altar.png 非背包画面严禁误触发自对齐')
  assert.equal(result.tilesBrightDet, null, '亮色周期地砖严禁误触发自对齐')
  assert.equal(result.tilesDarkDet, null, '暗色单向周期地砖严禁误触发自对齐')
})
