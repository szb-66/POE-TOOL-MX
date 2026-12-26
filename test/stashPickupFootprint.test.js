import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { CRAFTING_SEASON_BASELINE } from '../shared/seasonBaseline.js'
import {
  ItemFootprintRegistry,
  configureItemFootprintRegistry,
  loadServerFootprintCatalog
} from '../electron/modules/items/footprintRegistry.js'
import { runPython } from './helpers/python.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pythonScript = path.join(projectRoot, 'src/assets/scripts/junfeng_highlight_pickup.py')
const pythonDir = path.dirname(pythonScript)
const fixtureRoot = path.join(projectRoot, 'test/fixtures/stashPickup')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: 'mock:electron-stash-pickup-footprint' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:electron-stash-pickup-footprint') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export const app = {
            isPackaged: false,
            getPath: () => ${JSON.stringify(os.tmpdir())},
            getAppPath: () => ${JSON.stringify(projectRoot)}
          }
          export const BrowserWindow = class {}
          export const ipcMain = { handle() {}, on() {} }
          export default { app, BrowserWindow, ipcMain }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const { StashPickupManager } = await import('../electron/modules/stashPickup/manager.js')

const cnCatalog = new ItemFootprintRegistry(
  loadServerFootprintCatalog({ serverId: 'cn', gameVersion: CRAFTING_SEASON_BASELINE.patch })
).snapshot()

const intlCatalog = new ItemFootprintRegistry(
  loadServerFootprintCatalog({ serverId: 'international', gameVersion: CRAFTING_SEASON_BASELINE.patch })
).snapshot()

test('12×12 普通仓库混合多格装备（含未鉴定命定的咒士之靴）与相邻 1×1 物品：每件仅取一次、占格全跳、邻格 0 误跳', () => {
  const payload = {
    catalog: cnCatalog,
    columns: 12,
    rows: 12,
    items: [
      { id: '2h-sword', col: 0, row: 0, w: 2, h: 4, text: '物品类别: 双手剑\n稀 有 度: 稀有\n风暴之刃\n艾兹麦巨剑\n--------\n物品等级: 85' },
      { id: 'body-armour', col: 2, row: 0, w: 2, h: 3, text: '物品类别: 胸甲\n稀 有 度: 稀有\n灾变护甲\n星芒战铠\n--------\n物品等级: 85' },
      { id: 'fated-boots', col: 4, row: 0, w: 2, h: 2, text: '物品类别: 靴子\n稀 有 度: 稀有\n命定的 咒士之靴\n--------\n能量护盾: 72\n--------\n物品等级: 85\n--------\n未鉴定' },
      { id: 'wand', col: 6, row: 0, w: 1, h: 3, text: '物品类别: 法杖\n稀 有 度: 稀有\n虚空之语\n异教法杖\n--------\n物品等级: 84' },
      { id: 'flask', col: 7, row: 0, w: 1, h: 2, text: '物品类别: 功能药剂\n稀 有 度: 魔法\n精良的 硫磺药剂\n--------\n物品等级: 83' },
      { id: 'belt', col: 8, row: 0, w: 2, h: 1, text: '物品类别: 腰带\n稀 有 度: 稀有\n巨力之带\n重革腰带\n--------\n物品等级: 84' },
      { id: 'adj-chaos', col: 10, row: 0, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n混沌石\n堆叠数量: 10/20\n--------' },
      { id: 'adj-divine', col: 0, row: 4, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n神圣石\n堆叠数量: 1/20\n--------' },
      { id: 'adj-exalt', col: 2, row: 3, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n崇高石\n堆叠数量: 2/20\n--------' },
      { id: 'adj-vaal', col: 4, row: 2, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n瓦尔宝珠\n堆叠数量: 3/20\n--------' },
      { id: 'adj-fusing', col: 7, row: 2, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n链结石\n堆叠数量: 5/20\n--------' },
      { id: 'adj-chance', col: 8, row: 1, w: 1, h: 1, text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n机会石\n堆叠数量: 4/20\n--------' }
    ],
    // 在周围放入搜索模式下的灰暗不匹配物品，验证不会误阻断相邻多格装备的占位跳过
    dimmedCells: [[11, 0], [1, 4], [3, 3], [5, 2], [6, 3], [9, 1]]
  }

  const code = `
import importlib.util, json, numpy as np, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)
cols, rows = data["columns"], data["rows"]
cell_size = 10

m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((rows * cell_size, cols * cell_size, 3), dtype=np.uint8)

cell_to_item = {}
cand_set = set()
for item in data["items"]:
    for dx in range(item["w"]):
        for dy in range(item["h"]):
            key = (item["col"] + dx, item["row"] + dy)
            cell_to_item[key] = item
            cand_set.add(key)

dim_set = {tuple(p) for p in data["dimmedCells"]}
cells = []
cands = []
for r in range(rows):
    for c in range(cols):
        if (c, r) in cand_set:
            entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.999, "decision": "candidate", "searchMode": True}
            cells.append(entry)
            cands.append(entry)
        elif (c, r) in dim_set:
            cells.append({"column": c, "row": r, "label": "dimmed", "probability": 0.96, "decision": "classified", "searchMode": True})
        else:
            cells.append({"column": c, "row": r, "label": "empty", "probability": 0.995, "decision": "classified", "searchMode": True})

m.classify = lambda *_a: (cells, m.group_candidates(cands), [])

class Grabber:
    def __enter__(self): return self
    def __exit__(self, *_a): return False
m.mss.MSS = lambda: Grabber()

class Mouse:
    def __init__(self): self.position = (0, 0)
mouse_inst = Mouse()
import pynput.mouse
pynput.mouse.Controller = lambda: mouse_inst

removed_ids = set()
moves = []
picked_ids = []
clicks = [0]

class FakeController:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self):
        return (self.mouse.position[0] // cell_size, self.mouse.position[1] // cell_size)
    def move(self, x, y):
        self.mouse.position = (x, y)
        moves.append(list(self._slot()))
        return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        item = cell_to_item.get(self._slot())
        if item and item["id"] not in removed_ids:
            return "copied", item["text"]
        return "empty", ""
    def click_with_ctrl(self):
        clicks[0] += 1
        item = cell_to_item.get(self._slot())
        if item and item["id"] not in removed_ids:
            removed_ids.add(item["id"])
            picked_ids.append(item["id"])
        return True
    def release_all(self): pass

m.InputController = FakeController
events = []
m.emit = lambda event, **kw: events.append({"event": event, **kw})

code = m.run({
    "grid_region": {"left": 0, "top": 0, "right": cols * cell_size, "bottom": rows * cell_size},
    "grid": {"columns": cols, "rows": rows},
    "operation_delay_ms": 20,
    "item_footprints": data["catalog"],
})
print(json.dumps({
    "code": code,
    "moves": moves,
    "clicks": clicks[0],
    "pickedIds": picked_ids,
    "lastEvent": events[-1],
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.code, 0)
  assert.equal(res.lastEvent.event, 'completed')
  assert.equal(res.lastEvent.pickedItems, 12)
  assert.equal(res.clicks, 12, '12 件物品每件仅点击 1 次')
  assert.equal(res.moves.length, 12, '全部多格占格均跳过，移动次数应严格等于物品件数 12')
  assert.deepEqual(
    res.pickedIds.slice().sort(),
    payload.items.map(i => i.id).sort(),
    '6 件多格装备与 6 件相邻 1×1 通货应全部精准取出，0 误跳'
  )
})

test('24×24 大型仓库（国际服目录）混合多格装备含贴边 2×4 与相邻 1×1 物品：全跳过且零误跳', () => {
  const payload = {
    catalog: intlCatalog,
    columns: 24,
    rows: 24,
    items: [
      { id: '2h-sword', col: 0, row: 0, w: 2, h: 4, text: 'Item Class: Two Hand Swords\nRarity: Rare\nDoom Edge\nEzomyte Blade\n--------\nItem Level: 85' },
      { id: 'body-armour', col: 2, row: 0, w: 2, h: 3, text: 'Item Class: Body Armours\nRarity: Rare\nStorm Shell\nAstral Plate\n--------\nItem Level: 85' },
      { id: 'fated-boots', col: 4, row: 0, w: 2, h: 2, text: 'Item Class: Boots\nRarity: Rare\nFated Warlock Boots\n--------\nItem Level: 85\n--------\nUnidentified' },
      { id: 'wand', col: 6, row: 0, w: 1, h: 3, text: 'Item Class: Wands\nRarity: Rare\nBrimstone Bane\nProphecy Wand\n--------\nItem Level: 84' },
      { id: 'flask', col: 7, row: 0, w: 1, h: 2, text: 'Item Class: Utility Flasks\nRarity: Magic\nSuperior Sulphur Flask\n--------\nItem Level: 83' },
      { id: 'belt', col: 8, row: 0, w: 2, h: 1, text: 'Item Class: Belts\nRarity: Rare\nRapture Buckle\nHeavy Belt\n--------\nItem Level: 84' },
      { id: 'adj-top', col: 10, row: 0, w: 1, h: 1, text: 'Item Class: Stackable Currency\nRarity: Currency\nChaos Orb\nStack Size: 10/20\n--------' },
      { id: 'adj-below', col: 0, row: 4, w: 1, h: 1, text: 'Item Class: Stackable Currency\nRarity: Currency\nDivine Orb\nStack Size: 1/20\n--------' },
      // 紧贴 24×24 右下角的 2×4 双手武器及其左侧/上方相邻 1×1 物品
      { id: 'corner-above', col: 22, row: 19, w: 1, h: 1, text: 'Item Class: Stackable Currency\nRarity: Currency\nExalted Orb\nStack Size: 1/20\n--------' },
      { id: 'corner-left', col: 21, row: 20, w: 1, h: 1, text: 'Item Class: Stackable Currency\nRarity: Currency\nVaal Orb\nStack Size: 2/20\n--------' },
      { id: 'corner-2h', col: 22, row: 20, w: 2, h: 4, text: 'Item Class: Two Hand Swords\nRarity: Rare\nCorner Edge\nEzomyte Blade\n--------\nItem Level: 86' }
    ]
  }

  const code = `
import importlib.util, json, numpy as np, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)
cols, rows = data["columns"], data["rows"]
cell_size = 10

m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((rows * cell_size, cols * cell_size, 3), dtype=np.uint8)

cell_to_item = {}
cand_set = set()
for item in data["items"]:
    for dx in range(item["w"]):
        for dy in range(item["h"]):
            key = (item["col"] + dx, item["row"] + dy)
            cell_to_item[key] = item
            cand_set.add(key)

cells = []
cands = []
for r in range(rows):
    for c in range(cols):
        if (c, r) in cand_set:
            entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.999, "decision": "candidate", "searchMode": True}
            cells.append(entry)
            cands.append(entry)
        else:
            cells.append({"column": c, "row": r, "label": "dimmed", "probability": 0.95, "decision": "classified", "searchMode": True})

m.classify = lambda *_a: (cells, m.group_candidates(cands), [])

class Grabber:
    def __enter__(self): return self
    def __exit__(self, *_a): return False
m.mss.MSS = lambda: Grabber()

class Mouse:
    def __init__(self): self.position = (0, 0)
mouse_inst = Mouse()
import pynput.mouse
pynput.mouse.Controller = lambda: mouse_inst

removed_ids = set()
moves = []
picked_ids = []
clicks = [0]

class FakeController:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self):
        return (self.mouse.position[0] // cell_size, self.mouse.position[1] // cell_size)
    def move(self, x, y):
        self.mouse.position = (x, y)
        moves.append(list(self._slot()))
        return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        item = cell_to_item.get(self._slot())
        if item and item["id"] not in removed_ids:
            return "copied", item["text"]
        return "empty", ""
    def click_with_ctrl(self):
        clicks[0] += 1
        item = cell_to_item.get(self._slot())
        if item and item["id"] not in removed_ids:
            removed_ids.add(item["id"])
            picked_ids.append(item["id"])
        return True
    def release_all(self): pass

m.InputController = FakeController
events = []
m.emit = lambda event, **kw: events.append({"event": event, **kw})

code = m.run({
    "grid_region": {"left": 0, "top": 0, "right": cols * cell_size, "bottom": rows * cell_size},
    "grid": {"columns": cols, "rows": rows},
    "operation_delay_ms": 20,
    "server_mode": "international",
    "item_footprints": data["catalog"],
})
print(json.dumps({
    "code": code,
    "moves": moves,
    "clicks": clicks[0],
    "pickedIds": picked_ids,
    "lastEvent": events[-1],
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.code, 0)
  assert.equal(res.lastEvent.event, 'completed')
  assert.equal(res.lastEvent.pickedItems, 11)
  assert.equal(res.clicks, 11)
  assert.equal(res.moves.length, 11, '24×24 混合多格与贴边 2×4 应精确移动 11 次')
  assert.deepEqual(res.pickedIds.slice().sort(), payload.items.map(i => i.id).sort())
})

test('未知底材、解析失败、偏暗非左上角首命中与右/下边界越界均保守回退 1×1，绝不误跳邻格且不链式污染后续多格装备', () => {
  const payload = { cnCatalog, intlCatalog }
  const code = `
import importlib.util, json, numpy as np, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)

# 1. 边界夹紧测试（12×12 与 24×24 右下角越界必须返回空集，保守回退 1×1）
edge_12_right = m.resolve_pickup_footprint_slots(
    {"column": 11, "row": 0}, {"width": 2, "height": 4},
    [{"column": 11, "row": 0}, {"column": 11, "row": 1}], set(), 12, 12
)
edge_24_bottom = m.resolve_pickup_footprint_slots(
    {"column": 22, "row": 22}, {"width": 2, "height": 4},
    [{"column": c, "row": r} for r in range(22, 24) for c in range(22, 24)], set(), 24, 24
)
edge_gold_overflow = m.resolve_pickup_footprint_slots(
    {"column": 11, "row": 10, "goldFrame": {"column": 11, "row": 10, "width": 2, "height": 3}},
    {"width": 2, "height": 3},
    [{"column": 11, "row": 10}], set(), 12, 12
)

# 2. 暗左上角保护：2×3 胸甲位于 (0,0)..(1,2)，但 (0,0) 偏暗被模型判为低置信空格 (0.72 < 0.98)
#    右侧 (2,0)..(2,2) 为 3 颗高置信神圣石 -> 先命中 (1,0) 时绝不得误跳 (2,0)..(2,2)！
m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((120, 120, 3), dtype=np.uint8)

chest_text = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星芒战铠\\n--------"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"
unknown_shield = "物品类别: 盾\\n稀 有 度: 稀有\\n未知未来新盾\\n--------\\n未鉴定"
boots_text = "物品类别: 靴子\\n稀 有 度: 稀有\\n命定的 咒士之靴\\n--------\\n未鉴定"

def run_sim(cells, cands, unc, slot_map, catalog, cols=12, rows=12):
    m.classify = lambda *_a: (cells, m.group_candidates(cands), unc)
    class Grabber:
        def __enter__(self): return self
        def __exit__(self, *_a): return False
    m.mss.MSS = lambda: Grabber()
    class Mouse:
        def __init__(self): self.position = (0, 0)
    mouse_inst = Mouse()
    import pynput.mouse
    pynput.mouse.Controller = lambda: mouse_inst
    removed = set()
    moves = []
    picked_ids = []
    class FakeCtrl:
        def __init__(self, _cfg): self.mouse = mouse_inst
        def _slot(self): return (self.mouse.position[0] // 10, self.mouse.position[1] // 10)
        def move(self, x, y):
            self.mouse.position = (x, y)
            moves.append(list(self._slot()))
            return True
        def begin_ctrl(self): return True
        def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
            entry = slot_map.get(self._slot())
            if entry and entry["id"] not in removed:
                return "copied", entry["text"]
            return "empty", ""
        def click_with_ctrl(self):
            entry = slot_map.get(self._slot())
            if entry and entry["id"] not in removed:
                removed.add(entry["id"])
                picked_ids.append(entry["id"])
            return True
        def release_all(self): pass
    m.InputController = FakeCtrl
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": cols * 10, "bottom": rows * 10},
        "grid": {"columns": cols, "rows": rows},
        "operation_delay_ms": 20,
        "item_footprints": catalog,
    })
    return {"code": code, "moves": moves, "pickedIds": picked_ids, "pickedItems": events[-1].get("pickedItems", 0)}

# 场景 A：暗左上角 (0,0) 误判为低置信空格 (p=0.72)，先命中 (1,0)，右侧 (2,0)(2,1)(2,2) 为 3 颗神圣石
slot_map_a = {}
chest_item = {"id": "chest", "text": chest_text}
for c in range(2):
    for r in range(3):
        slot_map_a[(c, r)] = chest_item
for r in range(3):
    slot_map_a[(2, r)] = {"id": f"div-{r}", "text": divine_text}
cells_a = [{"column": 0, "row": 0, "label": "empty", "probability": 0.72, "decision": "classified"}]
cands_a = []
for (c, r) in sorted(slot_map_a):
    if (c, r) == (0, 0):
        continue
    e = {"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"}
    cells_a.append(e)
    cands_a.append(e)
res_dark_tl = run_sim(cells_a, cands_a, [], slot_map_a, data["cnCatalog"])

# 场景 B：未知底材 2×2 盾牌在 (0,0)..(1,1)，紧邻右侧 (2,0)..(3,1) 为已知 2×2 命定的咒士之靴
# 验证：未知盾牌保守逐格判空不误跳，且取走后不污染右侧已知 2×2 靴子（靴子仍只移动 1 次！）
slot_map_b = {}
unk_item = {"id": "unk-shield", "text": unknown_shield}
boots_item = {"id": "boots", "text": boots_text}
for c in range(2):
    for r in range(2):
        slot_map_b[(c, r)] = unk_item
for c in range(2, 4):
    for r in range(2):
        slot_map_b[(c, r)] = boots_item
cands_b = [{"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"} for r in range(2) for c in range(4)]
res_unk_then_known = run_sim(cands_b, cands_b, [], slot_map_b, data["cnCatalog"])

print(json.dumps({
    "edge12Right": len(edge_12_right),
    "edge24Bottom": len(edge_24_bottom),
    "edgeGoldOverflow": len(edge_gold_overflow),
    "darkTopLeft": res_dark_tl,
    "unkThenKnown": res_unk_then_known,
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.edge12Right, 0)
  assert.equal(res.edge24Bottom, 0)
  assert.equal(res.edgeGoldOverflow, 0)

  // 场景 A：胸甲和全部 3 颗紧邻神圣石均被取出，0 误跳
  assert.equal(res.darkTopLeft.code, 0)
  assert.deepEqual(res.darkTopLeft.pickedIds.slice().sort(), ['chest', 'div-0', 'div-1', 'div-2'])

  // 场景 B：未知盾牌保守检查自身残格不误跳，且右侧已知 2×2 命定的咒士之靴仅移动一次（只访问 [2,0]，不访问 [3,0][2,1][3,1]）
  assert.equal(res.unkThenKnown.code, 0)
  assert.deepEqual(res.unkThenKnown.pickedIds, ['unk-shield', 'boots'])
  const bootsMoves = res.unkThenKnown.moves.filter(([c, r]) => c >= 2)
  assert.deepEqual(bootsMoves, [[2, 0]], '未知底材取走后不得链式污染相邻已知多格装备的占位跳过')
})

test('剪贴板防串读：固定模式清剪贴板阻断启动残留，自适应模式拦截悬停未刷新脏文本防误跳 1×1 通货', () => {
  const payload = { catalog: cnCatalog }
  const code = `
import importlib.util, json, numpy as np, sys, types
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
import bag_auto_stash_template as bag
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)

clock = [0.0]
def advance(s): clock[0] += float(s)
m.time.sleep = advance
m.time.monotonic = lambda: clock[0]
bag.time.sleep = advance
bag.time.monotonic = lambda: clock[0]
m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
bag.is_game_foreground = lambda: True
bag.is_ctrl_pressed = lambda: True
bag.sys = types.SimpleNamespace(platform="test", stderr=sys.stderr, stdout=sys.stdout)
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((40, 40, 3), dtype=np.uint8)

sword_text = "物品类别: 双手剑\\n稀 有 度: 稀有\\n风暴之刃\\n艾兹麦巨剑\\n--------\\n物品等级: 85"
chaos_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n堆叠数量: 1/20\\n--------"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"

class FakeKey:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButton:
    left = "Button.left"
bag.Key = FakeKey
bag.Button = FakeButton

# 场景 1（固定模式）：启动前剪贴板残留 2×4 双手剑，但 (0,0) 是 1×1 混沌石、(1,0) 是 1×1 神圣石
# 且模拟 (0,0) 首次拷贝时如果没清空剪贴板就会读到残留双手剑 -> 验证 clear_first=True 彻底清空！
def run_fixed_crosstalk_guard():
    clip = [sword_text]
    seq = [10]
    clear_calls = [0]
    removed = set()
    clicked = []
    pos = [0, 0]
    slot_texts = {(0, 0): chaos_text, (1, 0): divine_text}
    class Mouse:
        @property
        def position(self): return tuple(pos)
        @position.setter
        def position(self, v): pos[0], pos[1] = v
        def press(self, _b):
            slot = (pos[0] // 10, pos[1] // 10)
            clicked.append(list(slot))
            removed.add(slot)
        def release(self, _b): pass
    class Keyboard:
        def press(self, key):
            if key == "c":
                slot = (pos[0] // 10, pos[1] // 10)
                if slot in slot_texts and slot not in removed:
                    clip[0] = slot_texts[slot]
                    seq[0] += 1
        def release(self, _k): pass
    def fake_copy(v):
        if v == "": clear_calls[0] += 1
        clip[0] = v
        seq[0] += 1
    bag.keyboard = types.SimpleNamespace(Controller=Keyboard)
    bag.mouse = types.SimpleNamespace(Controller=Mouse)
    bag.pyperclip = types.SimpleNamespace(copy=fake_copy, paste=lambda: clip[0])
    bag.clipboard_sequence_number = lambda: seq[0]
    m.get_clipboard_sequence_number = lambda: seq[0]
    import pynput.mouse
    pynput.mouse.Controller = Mouse
    cands = [
        {"column": 0, "row": 0, "label": "highlighted", "probability": 0.99, "decision": "candidate"},
        {"column": 1, "row": 0, "label": "highlighted", "probability": 0.99, "decision": "candidate"},
    ]
    m.classify = lambda *_a: (cands, [cands], [])
    class Grabber:
        def __enter__(self): return self
        def __exit__(self, *_a): return False
    m.mss.MSS = lambda: Grabber()
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    bag.is_running = True
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": 40, "bottom": 40},
        "grid": {"columns": 4, "rows": 4},
        "operation_delay_ms": 20,
        "timing_mode": "manual",
        "item_footprints": data["catalog"],
    })
    return {"code": code, "clicked": clicked, "clearCalls": clear_calls[0], "pickedItems": events[-1].get("pickedItems")}

# 场景 2（自适应模式）：(0,0)..(1,3) 为 2×4 稀有双手剑，紧邻右侧 (2,0) 为 1×1 神圣石、(3,0) 为 1×1 混沌石
# 模拟移到 (2,0) 时游戏悬停延迟 1 帧，首次 Ctrl+C 串读回上一格双手剑文本，重悬停后读出真实神圣石 -> 绝不误跳 (3,0)！
def run_adaptive_stale_hover_guard():
    clip = [""]
    seq = [100]
    removed = set()
    clicked = []
    stale_injected = [False]
    pos = [0, 0]
    sword_cells = {(c, r) for c in range(2) for r in range(4)}
    class Mouse:
        @property
        def position(self): return tuple(pos)
        @position.setter
        def position(self, v): pos[0], pos[1] = v
        def press(self, _b):
            slot = (pos[0] // 10, pos[1] // 10)
            clicked.append(list(slot))
            if slot in sword_cells:
                removed.update(sword_cells)
            else:
                removed.add(slot)
        def release(self, _b): pass
    class Keyboard:
        def press(self, key):
            if key == "c":
                slot = (pos[0] // 10, pos[1] // 10)
                if slot in sword_cells and slot not in removed:
                    clip[0] = sword_text
                    seq[0] += 1
                elif slot == (2, 0) and slot not in removed:
                    if not stale_injected[0]:
                        stale_injected[0] = True
                        clip[0] = sword_text  # 模拟脏悬停串读上一格 2×4 武器！
                    else:
                        clip[0] = divine_text
                    seq[0] += 1
                elif slot == (3, 0) and slot not in removed:
                    clip[0] = chaos_text
                    seq[0] += 1
        def release(self, _k): pass
    def fake_copy(v):
        clip[0] = v
        seq[0] += 1
    bag.keyboard = types.SimpleNamespace(Controller=Keyboard)
    bag.mouse = types.SimpleNamespace(Controller=Mouse)
    bag.pyperclip = types.SimpleNamespace(copy=fake_copy, paste=lambda: clip[0])
    bag.clipboard_sequence_number = lambda: seq[0]
    m.get_clipboard_sequence_number = lambda: seq[0]
    import pynput.mouse
    pynput.mouse.Controller = Mouse
    cands = [
        {"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"}
        for r in range(4) for c in range(4)
        if (c, r) in sword_cells or (c, r) in {(2, 0), (3, 0)}
    ]
    m.classify = lambda *_a: (cands, m.group_candidates(cands), [])
    class Grabber:
        def __enter__(self): return self
        def __exit__(self, *_a): return False
    m.mss.MSS = lambda: Grabber()
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    bag.is_running = True
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": 40, "bottom": 40},
        "grid": {"columns": 4, "rows": 4},
        "operation_delay_ms": 20,
        "timing_mode": "auto",
        "item_footprints": data["catalog"],
    })
    return {"code": code, "clicked": clicked, "staleInjected": stale_injected[0], "pickedItems": events[-1].get("pickedItems")}

print(json.dumps({
    "fixed": run_fixed_crosstalk_guard(),
    "adaptive": run_adaptive_stale_hover_guard(),
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.fixed.code, 0)
  assert.deepEqual(res.fixed.clicked, [[0, 0], [1, 0]])
  assert.equal(res.fixed.pickedItems, 2)
  assert.ok(res.fixed.clearCalls >= 3, '固定模式在启动前及每次复制前应清空剪贴板')

  assert.equal(res.adaptive.code, 0)
  assert.equal(res.adaptive.staleInjected, true)
  assert.deepEqual(res.adaptive.clicked, [[0, 0], [2, 0], [3, 0]], '脏悬停串读必须被拦截重测，(3,0) 混沌石绝不被误跳')
  assert.equal(res.adaptive.pickedItems, 3)
})

test('大件装备因背包空间不足未移走时不重复点剩余占格、不误计数并保留 inventory-full 停机逻辑', () => {
  const payload = { catalog: cnCatalog }
  const code = `
import importlib.util, json, numpy as np, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)

m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((40, 40, 3), dtype=np.uint8)

sword_text = "物品类别: 双手剑\\n稀 有 度: 稀有\\n风暴之刃\\n艾兹麦巨剑\\n--------\\n物品等级: 85"
cands = [{"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"} for r in range(4) for c in range(2)]
m.classify = lambda *_a: (cands, [cands], [])

class Grabber:
    def __enter__(self): return self
    def __exit__(self, *_a): return False
m.mss.MSS = lambda: Grabber()
class Mouse:
    def __init__(self): self.position = (0, 0)
mouse_inst = Mouse()
import pynput.mouse
pynput.mouse.Controller = lambda: mouse_inst

moves = []
clicks = []
releases = [0]

class FullBagController:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self): return [self.mouse.position[0] // 10, self.mouse.position[1] // 10]
    def move(self, x, y):
        self.mouse.position = (x, y)
        moves.append(self._slot())
        return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        # 背包放不下：每次点击后原格仍有该双手剑
        return "copied", sword_text
    def click_with_ctrl(self):
        clicks.append(self._slot())
        return True
    def release_all(self):
        releases[0] += 1

m.InputController = FullBagController
events = []
m.emit = lambda event, **kw: events.append({"event": event, **kw})
code = m.run({
    "grid_region": {"left": 0, "top": 0, "right": 40, "bottom": 40},
    "grid": {"columns": 4, "rows": 4},
    "operation_delay_ms": 20,
    "item_footprints": data["catalog"],
})
print(json.dumps({
    "code": code,
    "moves": moves,
    "clicks": clicks,
    "releases": releases[0],
    "lastEvent": events[-1],
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.code, 2)
  assert.equal(res.lastEvent.event, 'aborted')
  assert.equal(res.lastEvent.reason, 'inventory-full')
  assert.equal(res.lastEvent.pickedItems, 0, '未移走的装备不得计入 pickedItems')
  assert.deepEqual(res.moves, [[0, 0]], '仅访问锚点格 (0,0)，不得移动到剩余 7 个占位格')
  assert.deepEqual(res.clicks, [[0, 0], [0, 0], [0, 0]], '最多在首格确认 3 次即停机，绝不狂点 4~8 次')
  assert.ok(res.releases >= 2, '异常退出必须释放所有修饰键')
})

test('真实仓库高亮截图（12×12 与 24×24 含大量灰暗格）端到端跳过全部多格占位', () => {
  const payload = { catalog: cnCatalog, fixtureRoot }
  const code = `
import importlib.util, json, os, sys
from PIL import Image
import numpy as np
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)

m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None

item_by_size = {
    (2, 2): "物品类别: 靴子\\n稀 有 度: 稀有\\n命定的 咒士之靴\\n--------\\n未鉴定",
    (2, 3): "物品类别: 胸甲\\n稀 有 度: 稀有\\n灾变护甲\\n星芒战铠\\n--------",
    (1, 3): "物品类别: 法杖\\n稀 有 度: 稀有\\n虚空之语\\n异教法杖\\n--------",
}

def run_fixture(filename, cols):
    rgb = np.asarray(Image.open(os.path.join(data["fixtureRoot"], filename)).convert("RGB"), dtype=np.uint8)
    bgr = rgb[:, :, ::-1].copy()
    h, w, _ = bgr.shape
    clf = m.load_classifier()
    _mask, _he, _ve, rects = m.classify_grid.__globals__["detect_gold_frames"](bgr, cols, cols)
    slot_map = {}
    for idx, (c0, r0, rw, rh, *_rest) in enumerate(rects):
        entry = {"id": f"item-{idx}", "text": item_by_size[(rw, rh)]}
        for dx in range(rw):
            for dy in range(rh):
                slot_map[(c0 + dx, r0 + dy)] = entry

    m.capture = lambda *_a: bgr
    class Grabber:
        def __enter__(self): return self
        def __exit__(self, *_a): return False
    m.mss.MSS = lambda: Grabber()
    class Mouse:
        def __init__(self): self.position = (0, 0)
    mouse_inst = Mouse()
    import pynput.mouse
    pynput.mouse.Controller = lambda: mouse_inst

    removed = set()
    moves = []
    clicks = [0]
    class FakeCtrl:
        def __init__(self, _cfg): self.mouse = mouse_inst
        def _slot(self):
            return (int(self.mouse.position[0] * cols / w), int(self.mouse.position[1] * cols / h))
        def move(self, x, y):
            self.mouse.position = (x, y)
            moves.append(list(self._slot()))
            return True
        def begin_ctrl(self): return True
        def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
            entry = slot_map.get(self._slot())
            if entry and entry["id"] not in removed:
                return "copied", entry["text"]
            return "empty", ""
        def click_with_ctrl(self):
            clicks[0] += 1
            entry = slot_map.get(self._slot())
            if entry:
                removed.add(entry["id"])
            return True
        def release_all(self): pass

    m.InputController = FakeCtrl
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": w, "bottom": h},
        "grid": {"columns": cols, "rows": cols},
        "operation_delay_ms": 20,
        "item_footprints": data["catalog"],
    })
    return {
        "code": code,
        "expectedItems": len(rects),
        "moves": len(moves),
        "clicks": clicks[0],
        "pickedItems": events[-1].get("pickedItems"),
        "candidateItems": events[-1].get("candidateItems"),
    }

print(json.dumps({
    "normal": run_fixture("normal-highlight.jpg", 12),
    "quad": run_fixture("quad-highlight.jpg", 24),
}))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.deepEqual(res.normal, {
    code: 0, expectedItems: 4, moves: 4, clicks: 4, pickedItems: 4, candidateItems: 20
  })
  assert.deepEqual(res.quad, {
    code: 0, expectedItems: 9, moves: 9, clicks: 9, pickedItems: 9, candidateItems: 27
  })
})

test('Electron 主进程 StashPickupManager 按当前区服正确下发国服/国际服占位目录、server_mode 与汉化规则快照', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-pickup-cfg-'))
  t.after(() => {
    configureItemFootprintRegistry({ serverId: 'cn', gameVersion: CRAFTING_SEASON_BASELINE.patch })
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  const fileWatcher = { getFilePaths: () => ({ tempDir }) }

  // 1. 国服配置下发
  configureItemFootprintRegistry({ serverId: 'cn', gameVersion: CRAFTING_SEASON_BASELINE.patch })
  const cnManager = new StashPickupManager({
    python: {},
    fileWatcher,
    server: { id: 'cn' },
    analysisRules: { getPythonRulesSnapshot: () => ({ decoration: { stripSquareTags: true } }) }
  })
  cnManager.setRuntime({
    enabled: true,
    calibration: { root: { left: 10, top: 20, right: 610, bottom: 620 } },
    operationDelayMs: 40
  })
  const cnConfigPath = cnManager.writeConfig()
  const cnConfig = JSON.parse(fs.readFileSync(cnConfigPath, 'utf8'))
  assert.equal(cnConfig.server_mode, 'cn')
  assert.equal(cnConfig.operation_type, 'pickup')
  assert.equal(cnConfig.item_footprints.schemaVersion, 1)
  assert.equal(Boolean(cnConfig.item_footprints.strictKnownItems), false)
  assert.deepEqual(
    { width: cnConfig.item_footprints.items['boots\u001f咒士之靴']?.width, height: cnConfig.item_footprints.items['boots\u001f咒士之靴']?.height },
    { width: 2, height: 2 }
  )
  assert.equal(cnConfig.pythonRules?.decoration?.stripSquareTags, true)

  // 2. 国际服配置下发
  configureItemFootprintRegistry({ serverId: 'international', gameVersion: CRAFTING_SEASON_BASELINE.patch })
  const intlManager = new StashPickupManager({
    python: {},
    fileWatcher,
    server: { id: 'international' },
    localizationRuntime: { snapshot: () => ({ serverId: 'international', nameAliases: { '咒士之靴': 'Warlock Boots' } }) },
    analysisRules: { getPythonRulesSnapshot: () => ({ decoration: { stripSquareTags: true } }) }
  })
  intlManager.setRuntime({
    enabled: true,
    calibration: { folder: { left: 10, top: 60, right: 610, bottom: 660 } },
    operationDelayMs: 60
  })
  const intlConfigPath = intlManager.writeConfig()
  const intlConfig = JSON.parse(fs.readFileSync(intlConfigPath, 'utf8'))
  assert.equal(intlConfig.server_mode, 'international')
  assert.equal(intlConfig.item_footprints.schemaVersion, 1)
  assert.equal(intlConfig.item_footprints.strictKnownItems, true)
  assert.deepEqual(
    { width: intlConfig.item_footprints.items['boots\u001fwarlock boots']?.width, height: intlConfig.item_footprints.items['boots\u001fwarlock boots']?.height },
    { width: 2, height: 2 }
  )
  assert.equal(intlConfig.localizationSnapshot?.serverId, 'international')
  assert.equal(intlConfig.localizationSnapshot?.nameAliases?.['咒士之靴'], 'Warlock Boots')
})
