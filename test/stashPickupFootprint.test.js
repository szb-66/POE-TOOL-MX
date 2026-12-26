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
            it = cell_to_item[(c, r)]
            entry = {
                "column": c, "row": r, "label": "highlighted", "probability": 0.999,
                "decision": "candidate", "searchMode": True,
                "goldFrame": {"column": it["col"], "row": it["row"], "width": it["w"], "height": it["h"]},
            }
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

test('24×24 大型仓库（国际服目录）混合多格装备含贴边 2×4 与相邻 1×1 物品：搜索与无搜索双模式全跳过且零误跳', () => {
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

def run_mode(search_mode):
    cells = []
    cands = []
    for r in range(rows):
        for c in range(cols):
            if (c, r) in cand_set:
                it = cell_to_item[(c, r)]
                entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.999, "decision": "candidate"}
                if search_mode:
                    entry["searchMode"] = True
                    entry["goldFrame"] = {"column": it["col"], "row": it["row"], "width": it["w"], "height": it["h"]}
                cells.append(entry)
                cands.append(entry)
            elif search_mode:
                cells.append({"column": c, "row": r, "label": "dimmed", "probability": 0.95, "decision": "classified", "searchMode": True})
            else:
                cells.append({"column": c, "row": r, "label": "empty", "probability": 0.995, "decision": "classified"})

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
    return {"code": code, "moves": len(moves), "clicks": clicks[0], "pickedIds": sorted(picked_ids), "pickedItems": events[-1].get("pickedItems")}

print(json.dumps({"search": run_mode(True), "unsearched": run_mode(False)}, ensure_ascii=False))
`

  const expectedIds = payload.items.map(i => i.id).sort()
  const res = runPython(code, { input: JSON.stringify(payload) })
  for (const mode of ['search', 'unsearched']) {
    assert.equal(res[mode].code, 0, mode)
    assert.equal(res[mode].pickedItems, 11, mode)
    assert.equal(res[mode].clicks, 11, mode)
    assert.equal(res[mode].moves, 11, `${mode}: 24×24 混合多格与贴边 2×4 应精确移动 11 次`)
    assert.deepEqual(res[mode].pickedIds, expectedIds, mode)
  }
})

test('红队回归 F1：搜索模式被抑制/破边暗左上角、错切 goldFrame 与独立邻格 goldFrame 绝不穿透误跳（含真实 normal-highlight.jpg）', () => {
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

# --- 1. 真实截图 normal-highlight.jpg 复现 Exploit 1：
#     (5,3)..(6,4) 为 2×2 红靴，右侧 (7,3)(7,4) 放置两件独立 1×1 闭合金框高亮物品，
#     将 (5,3) 上边框压暗并在 (5,3)/(6,3) 中缝模拟靴子金饰反光导致错切为 (6,3,1,2)。
rgb = np.asarray(Image.open(os.path.join(data["fixtureRoot"], "normal-highlight.jpg")).convert("RGB"), dtype=np.uint8)
bgr = rgb[:, :, ::-1].copy()
img_h, img_w = bgr.shape[:2]
xs = [int(round(c * img_w / 12)) for c in range(13)]
ys = [int(round(r * img_h / 12)) for r in range(13)]
gold = np.array([95, 195, 240], dtype=np.uint8)

# 复制亮格内容到 (7,3) 与 (7,4) 并画完整 1×1 闭合金框
src_tile = bgr[ys[3] + 2:ys[4] - 2, xs[6] + 2:xs[7] - 2].copy()
for rr in (3, 4):
    h_t, w_t = ys[rr + 1] - ys[rr] - 4, xs[8] - xs[7] - 4
    h_copy = min(h_t, src_tile.shape[0])
    w_copy = min(w_t, src_tile.shape[1])
    bgr[ys[rr] + 2:ys[rr] + 2 + h_copy, xs[7] + 2:xs[7] + 2 + w_copy] = src_tile[:h_copy, :w_copy]
    bgr[ys[rr]:ys[rr] + 2, xs[7]:xs[8]] = gold
    bgr[ys[rr + 1] - 2:ys[rr + 1], xs[7]:xs[8]] = gold
    bgr[ys[rr]:ys[rr + 1], xs[7]:xs[7] + 2] = gold
    bgr[ys[rr]:ys[rr + 1], xs[8] - 2:xs[8]] = gold

# 压暗 (5,3) 上边与左边，并在 x=xs[6] 绘制内部金线将 (6,3)..(6,4) 错切为 1×2 金框
bgr[ys[3] - 3:ys[3] + 4, xs[5]:xs[6]] = (18, 18, 22)
bgr[ys[3]:ys[4], xs[5] - 3:xs[5] + 4] = (18, 18, 22)
bgr[ys[3]:ys[5], xs[6] - 1:xs[6] + 2] = gold

clf = m.load_classifier()
real_cells, real_groups, real_unc = m.classify(bgr, {"grid": {"columns": 12, "rows": 12}}, clf)
real_ordered = m.ordered_candidates(real_groups)
real_cand_keys = {(c["column"], c["row"]) for c in real_ordered}
real_amb = m._build_initial_ambiguous_slots(real_cells, real_cand_keys, real_unc)
real_search_dim = m._collect_search_dimmed_slots(real_cells, real_cand_keys)
cell_5_3 = next(c for c in real_cells if (c["column"], c["row"]) == (5, 3))
cand_6_3 = next((c for c in real_ordered if (c["column"], c["row"]) == (6, 3)), None)
resolved_6_3 = m.resolve_pickup_footprint_slots(
    cand_6_3, {"width": 2, "height": 2}, real_ordered, real_amb, 12, 12, search_dimmed_slots=real_search_dim
) if cand_6_3 else set()

# --- 2. Exploit 1A（2×3 胸甲 (0,0) 为 dimmed/searchMode=True，(1,0) 无 goldFrame，右侧 (2,0..2) 为 3 颗神圣石）
# --- 3. Exploit 1B（2×2 靴子 (1,0) 含错切 1×2 goldFrame，右侧 (2,0..1) 为 2 颗带 1×1 goldFrame 神圣石）
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((120, 120, 3), dtype=np.uint8)
chest_text = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星芒战铠\\n--------"
boots_text = "物品类别: 靴子\\n稀 有 度: 稀有\\n命定的 咒士之靴\\n--------\\n未鉴定"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"

def run_e2e(cells, cands, slot_map):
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
    removed = set()
    picked = []
    class Ctrl:
        def __init__(self, _cfg): self.mouse = mouse_inst
        def _slot(self): return (self.mouse.position[0] // 10, self.mouse.position[1] // 10)
        def move(self, x, y): self.mouse.position = (x, y); return True
        def begin_ctrl(self): return True
        def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
            it = slot_map.get(self._slot())
            return ("copied", it["text"]) if (it and it["id"] not in removed) else ("empty", "")
        def click_with_ctrl(self):
            it = slot_map.get(self._slot())
            if it and it["id"] not in removed:
                removed.add(it["id"])
                picked.append(it["id"])
            return True
        def release_all(self): pass
    m.InputController = Ctrl
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": 120, "bottom": 120},
        "grid": {"columns": 12, "rows": 12},
        "operation_delay_ms": 20,
        "item_footprints": data["catalog"],
    })
    all_ids = sorted({it["id"] for it in slot_map.values()})
    missed = [i for i in all_ids if i not in picked]
    return {"code": code, "picked": sorted(picked), "missed": missed}

# Exploit 1A-suppressed & Exploit 1A-high-prob-dimmed（即便右侧不带 goldFrame 也不得误跳）
def build_1a(dim_prob, suppressed, right_gold_frames):
    slot_map = {}
    chest = {"id": "chest", "text": chest_text}
    for c in range(2):
        for r in range(3):
            slot_map[(c, r)] = chest
    for r in range(3):
        slot_map[(2, r)] = {"id": f"div-{r}", "text": divine_text}
    dim_cell = {"column": 0, "row": 0, "label": "dimmed", "probability": dim_prob, "decision": "classified", "searchMode": True}
    if suppressed:
        dim_cell["borderSuppressed"] = True
    cells = [dim_cell]
    cands = []
    for (c, r) in sorted(slot_map):
        if (c, r) == (0, 0):
            continue
        entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate", "searchMode": True}
        if right_gold_frames and c == 2:
            entry["goldFrame"] = {"column": c, "row": r, "width": 1, "height": 1}
        cells.append(entry)
        cands.append(entry)
    return run_e2e(cells, cands, slot_map)

# Exploit 1B：2×2 靴子 (1,0) 含错切 1×2 goldFrame，右侧 (2,0..1) 为 2 颗带 1×1 goldFrame 神圣石
slot_map_1b = {}
boots = {"id": "boots", "text": boots_text}
for c in range(2):
    for r in range(2):
        slot_map_1b[(c, r)] = boots
for r in range(2):
    slot_map_1b[(2, r)] = {"id": f"div-{r}", "text": divine_text}
cells_1b = [{"column": 0, "row": 0, "label": "dimmed", "probability": 0.92, "decision": "classified", "searchMode": True}]
cands_1b = []
for (c, r) in sorted(slot_map_1b):
    if (c, r) == (0, 0):
        continue
    entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate", "searchMode": True}
    if c == 1:
        entry["goldFrame"] = {"column": 1, "row": 0, "width": 1, "height": 2}
    elif c == 2:
        entry["goldFrame"] = {"column": 2, "row": r, "width": 1, "height": 1}
    cells_1b.append(entry)
    cands_1b.append(entry)
res_1b = run_e2e(cells_1b, cands_1b, slot_map_1b)

print(json.dumps({
    "realCell53": {
        "label": cell_5_3.get("label"),
        "borderSuppressed": bool(cell_5_3.get("borderSuppressed")),
        "inAmbiguous": (5, 3) in real_amb,
    },
    "realCand63GoldFrame": cand_6_3.get("goldFrame") if cand_6_3 else None,
    "realResolved63": sorted([list(x) for x in resolved_6_3]),
    "exp1aSuppressed": build_1a(0.013566, True, True),
    "exp1aHighProbDimNoRightFrame": build_1a(0.92, False, False),
    "exp1bSplitGoldFrame": res_1b,
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.realCell53.label, 'dimmed', '真实截图前置条件：(5,3) 应被压暗并判为 dimmed')
  assert.equal(res.realCell53.borderSuppressed, true, '真实截图前置条件：(5,3) 应带 borderSuppressed=True 标记')
  assert.equal(res.realCell53.inAmbiguous, true, '被抑制或破边暗左上角 (5,3) 必须保留在 ambiguous_slots')
  assert.deepEqual(
    res.realCand63GoldFrame,
    { column: 6, row: 3, width: 1, height: 2 },
    '真实截图前置条件：(6,3) 应命中错切 1×2 goldFrame'
  )
  assert.deepEqual(res.realResolved63, [], '真实截图上错切金框 (6,3) 不得侵占右侧 (7,3)(7,4)')
  assert.deepEqual(res.exp1aSuppressed.missed, [], 'Exploit 1A (suppressed) 不得漏取任何神圣石')
  assert.deepEqual(res.exp1aHighProbDimNoRightFrame.missed, [], 'Exploit 1A (高置信 dimmed 无右金框) 不得漏取任何神圣石')
  assert.deepEqual(res.exp1bSplitGoldFrame.missed, [], 'Exploit 1B (错切 1×2 金框) 不得穿透跳过右侧神圣石')
})

test('红队回归 F2：未知底材 1×1 + 紧邻大件左上角复制失手绝不漏取右侧神圣石；同闭合金框残余格仍精准豁免', () => {
  const payload = { cnCatalog }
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
m.capture = lambda *_a: np.zeros((120, 120, 3), dtype=np.uint8)

unk_text = "物品类别: 盾\\n稀 有 度: 稀有\\n未知未来新盾\\n--------\\n未鉴定"
chest_text = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星芒战铠\\n--------"
boots_text = "物品类别: 靴子\\n稀 有 度: 稀有\\n命定的 咒士之靴\\n--------\\n未鉴定"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"

# 1. Exploit 2：(0,0) 为未知 1×1，(1,0)..(2,2) 为已知 2×3 胸甲且 (1,0) 瞬时复制失手返回空，
#    (3,0)..(3,2) 为 3 颗神圣石 -> (1,0) 必须进入 ambiguous_slots，3 颗神圣石全部取出！
slot_map_e2 = {(0, 0): {"id": "unk-1x1", "text": unk_text}}
chest = {"id": "chest", "text": chest_text}
for c in (1, 2):
    for r in range(3):
        slot_map_e2[(c, r)] = chest
for r in range(3):
    slot_map_e2[(3, r)] = {"id": f"div-{r}", "text": divine_text}
cands_e2 = [{"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"} for (c, r) in sorted(slot_map_e2)]

m.classify = lambda *_a: (cands_e2, m.group_candidates(cands_e2), [])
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
picked = []
missed_1_0 = [False]
class CtrlE2:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self): return (self.mouse.position[0] // 10, self.mouse.position[1] // 10)
    def move(self, x, y): self.mouse.position = (x, y); return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        slot = self._slot()
        if slot == (1, 0) and not missed_1_0[0]:
            missed_1_0[0] = True
            return "empty", ""  # 模拟 (1,0) 瞬时复制失手
        it = slot_map_e2.get(slot)
        return ("copied", it["text"]) if (it and it["id"] not in removed) else ("empty", "")
    def click_with_ctrl(self):
        it = slot_map_e2.get(self._slot())
        if it and it["id"] not in removed:
            removed.add(it["id"])
            picked.append(it["id"])
        return True
    def release_all(self): pass

m.InputController = CtrlE2
events = []
m.emit = lambda event, **kw: events.append({"event": event, **kw})
code_e2 = m.run({
    "grid_region": {"left": 0, "top": 0, "right": 120, "bottom": 120},
    "grid": {"columns": 12, "rows": 12},
    "operation_delay_ms": 20,
    "item_footprints": data["cnCatalog"],
})
all_e2 = sorted({it["id"] for it in slot_map_e2.values()})
missed_e2 = [i for i in all_e2 if i not in picked]

# 2. 同闭合金框豁免：未知 2×2 盾牌带 goldFrame=(0,0,2,2)，右侧 2×2 靴子在 (2,0)..(3,1) 无 goldFrame；
#    (1,0) 与 (0,0) 共享同一金框 -> (1,0) 豁免阻断 -> 右侧 2×2 靴子仍仅移动 1 次！
slot_map_gf = {}
unk_2x2 = {"id": "unk-shield", "text": unk_text}
boots = {"id": "boots", "text": boots_text}
for c in (0, 1):
    for r in (0, 1):
        slot_map_gf[(c, r)] = unk_2x2
for c in (2, 3):
    for r in (0, 1):
        slot_map_gf[(c, r)] = boots
cands_gf = []
for r in (0, 1):
    for c in range(4):
        entry = {"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"}
        if c < 2:
            entry["goldFrame"] = {"column": 0, "row": 0, "width": 2, "height": 2}
        cands_gf.append(entry)
m.classify = lambda *_a: (cands_gf, m.group_candidates(cands_gf), [])
removed_gf = set()
moves_gf = []
picked_gf = []
class CtrlGf:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self): return (self.mouse.position[0] // 10, self.mouse.position[1] // 10)
    def move(self, x, y):
        self.mouse.position = (x, y)
        moves_gf.append(list(self._slot()))
        return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        it = slot_map_gf.get(self._slot())
        return ("copied", it["text"]) if (it and it["id"] not in removed_gf) else ("empty", "")
    def click_with_ctrl(self):
        it = slot_map_gf.get(self._slot())
        if it and it["id"] not in removed_gf:
            removed_gf.add(it["id"])
            picked_gf.append(it["id"])
        return True
    def release_all(self): pass
m.InputController = CtrlGf
events.clear()
code_gf = m.run({
    "grid_region": {"left": 0, "top": 0, "right": 120, "bottom": 120},
    "grid": {"columns": 12, "rows": 12},
    "operation_delay_ms": 20,
    "item_footprints": data["cnCatalog"],
})

print(json.dumps({
    "e2Code": code_e2,
    "e2Picked": sorted(picked),
    "e2Missed": missed_e2,
    "gfCode": code_gf,
    "gfPicked": picked_gf,
    "gfBootsMoves": [p for p in moves_gf if p[0] >= 2],
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.e2Code, 0)
  assert.deepEqual(res.e2Missed, [], 'Exploit 2：未知 1×1 邻侧大件左上角复制失手绝不得漏取右侧 3 颗神圣石')
  assert.deepEqual(res.e2Picked, ['chest', 'div-0', 'div-1', 'div-2', 'unk-1x1'])
  assert.equal(res.gfCode, 0)
  assert.deepEqual(res.gfPicked, ['unk-shield', 'boots'])
  assert.deepEqual(res.gfBootsMoves, [[2, 0]], '共享同一闭合金框的未知大件残余格应安全豁免，右侧已知靴子仅移动 1 次')
})

test('未知底材、偏暗低置信左上角与网格右/下边界越界均保守回退 1×1，绝不误跳邻格', () => {
  const payload = { cnCatalog }
  const code = `
import importlib.util, json, numpy as np, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
import stash_pickup_template as shared
spec = importlib.util.spec_from_file_location("junfeng", ${JSON.stringify(pythonScript)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = json.load(sys.stdin)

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

m.is_game_foreground = lambda: True
m.require_game_foreground = lambda: None
shared.is_game_foreground = lambda: True
m.time.sleep = lambda _s: None
m.validate_classifier = lambda _cfg: (type("Clf", (), {"version": "test"})(), "")
m.capture = lambda *_a: np.zeros((120, 120, 3), dtype=np.uint8)

chest_text = "物品类别: 胸甲\\n稀 有 度: 稀有\\n星芒战铠\\n--------"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"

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

m.classify = lambda *_a: (cells_a, m.group_candidates(cands_a), [])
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
picked_ids = []
class FakeCtrl:
    def __init__(self, _cfg): self.mouse = mouse_inst
    def _slot(self): return (self.mouse.position[0] // 10, self.mouse.position[1] // 10)
    def move(self, x, y): self.mouse.position = (x, y); return True
    def begin_ctrl(self): return True
    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False):
        entry = slot_map_a.get(self._slot())
        return ("copied", entry["text"]) if (entry and entry["id"] not in removed) else ("empty", "")
    def click_with_ctrl(self):
        entry = slot_map_a.get(self._slot())
        if entry and entry["id"] not in removed:
            removed.add(entry["id"])
            picked_ids.append(entry["id"])
        return True
    def release_all(self): pass
m.InputController = FakeCtrl
events = []
m.emit = lambda event, **kw: events.append({"event": event, **kw})
code = m.run({
    "grid_region": {"left": 0, "top": 0, "right": 120, "bottom": 120},
    "grid": {"columns": 12, "rows": 12},
    "operation_delay_ms": 20,
    "item_footprints": data["cnCatalog"],
})
print(json.dumps({
    "edge12Right": len(edge_12_right),
    "edge24Bottom": len(edge_24_bottom),
    "edgeGoldOverflow": len(edge_gold_overflow),
    "code": code,
    "pickedIds": sorted(picked_ids),
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  assert.equal(res.edge12Right, 0)
  assert.equal(res.edge24Bottom, 0)
  assert.equal(res.edgeGoldOverflow, 0)
  assert.equal(res.code, 0)
  assert.deepEqual(res.pickedIds, ['chest', 'div-0', 'div-1', 'div-2'])
})

test('红队回归 F3：真实 automation_timing_mode 下覆盖固定/自适应脏悬停、前格超时迟到写回串读与连续相同物品', () => {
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
m.capture = lambda *_a: np.zeros((60, 60, 3), dtype=np.uint8)

chest_text = "物品类别: 胸甲\\n稀 有 度: 稀有\\n灾变护甲\\n星芒战铠\\n--------\\n物品等级: 85"
sword_text = "物品类别: 双手剑\\n稀 有 度: 稀有\\n风暴之刃\\n艾兹麦巨剑\\n--------\\n物品等级: 85"
white_chest = "物品类别: 胸甲\\n稀 有 度: 普通\\n星芒战铠\\n--------\\n物品等级: 85"
map_text = "物品类别: 异界地图\\n稀 有 度: 普通\\n地图（16 阶）\\n--------\\n地图阶级: 16\\n--------\\n物品等级: 83"
chaos_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n混沌石\\n堆叠数量: 1/20\\n--------"
divine_text = "物品类别: 可堆叠通货\\n稀 有 度: 通货\\n神圣石\\n堆叠数量: 1/20\\n--------"

class FakeKey:
    ctrl = "Key.ctrl"
    shift = "Key.shift"
class FakeButton:
    left = "Button.left"
bag.Key = FakeKey
bag.Button = FakeButton

# 通用 2×3 满铺相邻 6 颗通货的脏悬停测试（同时跑 manual 固定模式与 auto 自适应模式）
def run_stale_hover(timing_mode):
    clock[0] = 0.0
    clip = [sword_text]  # 故意在启动前残留 2×4 武器文本
    seq = [10]
    removed = set()
    picked = []
    stale_injected = [False]
    pos = [0, 0]
    slot_map = {}
    chest = {"id": "chest", "text": chest_text}
    for c in range(2):
        for r in range(3):
            slot_map[(c, r)] = chest
    slot_map[(2, 0)] = {"id": "chaos-2-0", "text": chaos_text}
    for c in (2, 3):
        for r in range(3):
            if (c, r) == (2, 0):
                continue
            slot_map[(c, r)] = {"id": f"div-{c}-{r}", "text": divine_text}

    class Mouse:
        @property
        def position(self): return tuple(pos)
        @position.setter
        def position(self, v): pos[0], pos[1] = v
        def press(self, _b):
            slot = (pos[0] // 10, pos[1] // 10)
            it = slot_map.get(slot)
            if it and it["id"] not in removed:
                removed.add(it["id"])
                picked.append(it["id"])
        def release(self, _b): pass

    class Keyboard:
        def press(self, key):
            if key == "c":
                slot = (pos[0] // 10, pos[1] // 10)
                it = slot_map.get(slot)
                if not it or it["id"] in removed:
                    return
                if slot == (2, 0) and not stale_injected[0]:
                    stale_injected[0] = True
                    clip[0] = chest_text  # 模拟移至 (2,0) 时悬停未刷新，串读上格 2×3 胸甲！
                else:
                    clip[0] = it["text"]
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
        for r in range(3) for c in range(4)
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
        "grid_region": {"left": 0, "top": 0, "right": 60, "bottom": 60},
        "grid": {"columns": 6, "rows": 6},
        "operation_delay_ms": 20,
        "automation_timing_mode": timing_mode,
        "item_footprints": data["catalog"],
    })
    all_ids = sorted({it["id"] for it in slot_map.values()})
    missed = [i for i in all_ids if i not in picked]
    done = events[-1]
    return {
        "code": code,
        "picked": len(picked),
        "missed": missed,
        "staleInjected": stale_injected[0],
        "speedProfileSummary": done.get("speedProfileSummary"),
    }

# 场景 3：自适应模式前格 Ctrl+C 超时判空后，迟到写回落在下一格 clear_first 之后、自身写回之前
def run_late_write_crosstalk():
    clock[0] = 0.0
    clip = [""]
    seq = [200]
    removed = set()
    picked = []
    late_injected = [False]
    pos = [0, 0]
    slot_map = {}
    slot_map[(2, 0)] = {"id": "chaos-2-0", "text": chaos_text}
    for c in (2, 3):
        for r in range(3):
            if (c, r) == (2, 0):
                continue
            slot_map[(c, r)] = {"id": f"div-{c}-{r}", "text": divine_text}

    class Mouse:
        @property
        def position(self): return tuple(pos)
        @position.setter
        def position(self, v): pos[0], pos[1] = v
        def press(self, _b):
            slot = (pos[0] // 10, pos[1] // 10)
            it = slot_map.get(slot)
            if it and it["id"] not in removed:
                removed.add(it["id"])
                picked.append(it["id"])
        def release(self, _b): pass

    class Keyboard:
        def press(self, key):
            if key == "c":
                slot = (pos[0] // 10, pos[1] // 10)
                if slot == (0, 0):
                    return  # 模拟 (0,0) 两次 Ctrl+C 均超时未及时写回
                it = slot_map.get(slot)
                if not it or it["id"] in removed:
                    return
                if slot == (2, 0) and not late_injected[0]:
                    late_injected[0] = True
                    clip[0] = chest_text  # 模拟 (0,0) 的 2×3 胸甲迟到写回恰好撞上 (2,0) 首次拷贝！
                else:
                    clip[0] = it["text"]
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

    # (0,0) 为超时格，右侧 (2,0)..(3,2) 为满铺 6 颗 1×1 通货
    cands = [{"column": 0, "row": 0, "label": "highlighted", "probability": 0.99, "decision": "candidate"}]
    for r in range(3):
        for c in (2, 3):
            cands.append({"column": c, "row": r, "label": "highlighted", "probability": 0.99, "decision": "candidate"})
    m.classify = lambda *_a: (cands, m.group_candidates(cands), [])
    class Grabber:
        def __enter__(self): return self
        def __exit__(self, *_a): return False
    m.mss.MSS = lambda: Grabber()
    events = []
    m.emit = lambda event, **kw: events.append({"event": event, **kw})
    bag.is_running = True
    code = m.run({
        "grid_region": {"left": 0, "top": 0, "right": 60, "bottom": 60},
        "grid": {"columns": 6, "rows": 6},
        "operation_delay_ms": 20,
        "automation_timing_mode": "auto",
        "item_footprints": data["catalog"],
    })
    all_ids = sorted({it["id"] for it in slot_map.values()})
    missed = [i for i in all_ids if i not in picked]
    done = events[-1]
    return {
        "code": code,
        "picked": len(picked),
        "missed": missed,
        "lateInjected": late_injected[0],
        "anomalyCount": (done.get("speedProfileSummary") or {}).get("anomalyCount", 0),
    }

# 场景 4：连续两件完全相同的 2×3 装备 + 两张相同地图 + 两组相同通货（manual & auto 双模式）
def run_consecutive_identical(timing_mode):
    clock[0] = 0.0
    clip = [""]
    seq = [300]
    removed = set()
    picked = []
    moves = []
    pos = [0, 0]
    slot_map = {}
    c1 = {"id": "chest-1", "text": white_chest}
    c2 = {"id": "chest-2", "text": white_chest}
    for c in (0, 1):
        for r in range(3):
            slot_map[(c, r)] = c1
    for c in (2, 3):
        for r in range(3):
            slot_map[(c, r)] = c2
    slot_map[(4, 0)] = {"id": "map-1", "text": map_text}
    slot_map[(5, 0)] = {"id": "map-2", "text": map_text}
    slot_map[(4, 1)] = {"id": "chaos-1", "text": chaos_text}
    slot_map[(5, 1)] = {"id": "chaos-2", "text": chaos_text}

    class Mouse:
        @property
        def position(self): return tuple(pos)
        @position.setter
        def position(self, v):
            pos[0], pos[1] = v
            if v[0] >= 0 and v[1] >= 0:
                slot = [v[0] // 10, v[1] // 10]
                if not moves or moves[-1] != slot:
                    moves.append(slot)
        def press(self, _b):
            slot = (pos[0] // 10, pos[1] // 10)
            it = slot_map.get(slot)
            if it and it["id"] not in removed:
                removed.add(it["id"])
                picked.append(it["id"])
        def release(self, _b): pass

    class Keyboard:
        def press(self, key):
            if key == "c":
                slot = (pos[0] // 10, pos[1] // 10)
                it = slot_map.get(slot)
                if it and it["id"] not in removed:
                    clip[0] = it["text"]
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
        for (c, r) in sorted(slot_map)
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
        "grid_region": {"left": 0, "top": 0, "right": 60, "bottom": 60},
        "grid": {"columns": 6, "rows": 6},
        "operation_delay_ms": 20,
        "automation_timing_mode": timing_mode,
        "item_footprints": data["catalog"],
    })
    return {"code": code, "picked": sorted(picked), "uniqueSlotVisits": len(moves)}

print(json.dumps({
    "fixedStale": run_stale_hover("manual"),
    "adaptiveStale": run_stale_hover("auto"),
    "lateWrite": run_late_write_crosstalk(),
    "identicalManual": run_consecutive_identical("manual"),
    "identicalAuto": run_consecutive_identical("auto"),
}, ensure_ascii=False))
`

  const res = runPython(code, { input: JSON.stringify(payload) })
  // Exploit 3A：固定模式脏悬停必须拦下，5 颗神圣石 + 混沌石 + 胸甲 全部取出
  assert.equal(res.fixedStale.code, 0)
  assert.equal(res.fixedStale.staleInjected, true)
  assert.deepEqual(res.fixedStale.missed, [], '固定模式脏悬停不得漏取右侧 5 颗神圣石')
  assert.equal(res.fixedStale.picked, 7)

  // 自适应模式（真实键名 automation_timing_mode="auto"）：必须真正启用 adaptive 且 anomalyCount >= 1
  assert.equal(res.adaptiveStale.code, 0)
  assert.equal(res.adaptiveStale.staleInjected, true)
  assert.deepEqual(res.adaptiveStale.missed, [], '自适应模式脏悬停不得漏取右侧 5 颗神圣石')
  assert.equal(res.adaptiveStale.picked, 7)
  assert.ok(res.adaptiveStale.speedProfileSummary, '必须真实产出 speedProfileSummary')
  assert.ok(res.adaptiveStale.speedProfileSummary.anomalyCount >= 1, '脏悬停必须记入 anomalyCount >= 1')

  // 前格超时迟到写回串读：右侧 6 颗通货全部取出且记录异常
  assert.equal(res.lateWrite.code, 0)
  assert.equal(res.lateWrite.lateInjected, true)
  assert.deepEqual(res.lateWrite.missed, [], '前格超时迟到写回不得污染下一格导致误跳右侧 5 颗神圣石')
  assert.equal(res.lateWrite.picked, 6)
  assert.ok(res.lateWrite.anomalyCount >= 2, '超时重测与迟到串读复核均应记入异常计数')

  // 连续相同物品（manual & auto 双模式）：6 件全部取出且两件 2×3 胸甲各自仅访问 1 格（总唯一格访问 == 6）
  const expectedIdentical = ['chaos-1', 'chaos-2', 'chest-1', 'chest-2', 'map-1', 'map-2']
  assert.deepEqual(res.identicalManual, { code: 0, picked: expectedIdentical, uniqueSlotVisits: 6 })
  assert.deepEqual(res.identicalAuto, { code: 0, picked: expectedIdentical, uniqueSlotVisits: 6 })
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

test('Electron 主进程 StashPickupManager 通过动态 getServer 按当前区服下发国服/国际服占位目录、server_mode 与汉化规则快照', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-pickup-cfg-'))
  t.after(() => {
    configureItemFootprintRegistry({ serverId: 'cn', gameVersion: CRAFTING_SEASON_BASELINE.patch })
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  const fileWatcher = { getFilePaths: () => ({ tempDir }) }
  let activeServer = { id: 'cn' }
  let activeLocSnapshot = null
  const manager = new StashPickupManager({
    python: {},
    fileWatcher,
    getServer: () => activeServer,
    localizationRuntime: { snapshot: () => activeLocSnapshot },
    analysisRules: { getPythonRulesSnapshot: () => ({ decoration: { stripSquareTags: true } }) }
  })
  manager.setRuntime({
    enabled: true,
    calibration: { root: { left: 10, top: 20, right: 610, bottom: 620 } },
    operationDelayMs: 40
  })

  // 1. 国服配置下发
  configureItemFootprintRegistry({ serverId: 'cn', gameVersion: CRAFTING_SEASON_BASELINE.patch })
  const cnConfigPath = manager.writeConfig()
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

  // 2. 动态切换到国际服：同一 manager 实例应实时读取新 server_mode 与国际服目录
  activeServer = { id: 'international' }
  activeLocSnapshot = { serverId: 'international', nameAliases: { '咒士之靴': 'Warlock Boots' } }
  configureItemFootprintRegistry({ serverId: 'international', gameVersion: CRAFTING_SEASON_BASELINE.patch })
  const intlConfigPath = manager.writeConfig()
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
