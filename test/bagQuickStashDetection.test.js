import test from 'node:test'
import assert from 'node:assert/strict'
import EventEmitter from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { normalizeCaptureMetadata, resolveBagDetectionStatus } from '../shared/bagConfig.js'
import { BagRuntimeController, buildBagRuntimeConfigPayload } from '../electron/modules/bag/sessionController.js'
import { getGameClientPhysicalBounds } from '../electron/modules/system/gameDpi.js'
import { createBagOverlayController } from '../electron/modules/window/bagOverlay.js'
import { pythonPath } from './helpers/python.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bagScriptPath = path.join(repoRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const hasCv2 = spawnSync(pythonPath, ['-c', 'import cv2, numpy'], { encoding: 'utf8' }).status === 0

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { shortCircuit: true, url: 'mock:electron-quick-stash' }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:electron-quick-stash') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export const app = {
            isPackaged: false,
            getPath: () => ${JSON.stringify(os.tmpdir())},
            getAppPath: () => ${JSON.stringify(repoRoot)}
          }
          export default { app }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const { InterfaceDetectionCoordinator } = await import('../electron/modules/interfaceDetection/coordinator.js')

function runPythonJson(code) {
  const result = spawnSync(pythonPath, ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout.trim())
}

test('InterfaceMatcher 在窗口化偏移与跨屏拖动后自动跟踪并锁定客户端相对锚点（兼容旧模板无 capture_game_bounds）', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

# 构造具有强纹理特征的背包与仓库标题模板（避免纯色导致相关性退化）
rng = np.random.default_rng(42)
inv_tpl = rng.integers(30, 230, size=(36, 62), dtype=np.uint8)
stash_tpl = rng.integers(30, 230, size=(42, 96), dtype=np.uint8)
cv2.rectangle(inv_tpl, (4, 4), (57, 31), 250, 2)
cv2.rectangle(stash_tpl, (5, 5), (90, 36), 245, 2)

# 模拟旧版绝对坐标：原采集于 client=(0, 40, 1920, 1058)
config = {
    "active_targets": ["inventory", "stash"],
    "match_threshold": 0.8,
    "templates": {
        "inventory_region": {"left": 1566, "top": 53, "right": 1652, "bottom": 113},
        "stash_region": {"left": 253, "top": 46, "right": 373, "bottom": 112},
    },
}

# 当前窗口偏移 dx=-5, dy=+32（client=(-5, 72, 1915, 1090)），原固定区域会完全截断图标
current_scene = {
    "bounds": {"left": -5, "top": 72, "right": 1915, "bottom": 1090, "width": 1920, "height": 1018},
    "inv_pos": (1573, 97),     # 原 1578,65 + (-5, +32)
    "stash_pos": (260, 90),    # 原 265,58 + (-5, +32)
    "inv_open": True,
    "stash_open": True,
}
capture_log = []

def fake_capture(region):
    capture_log.append(dict(region))
    l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
    w, h = r - l, b - t
    if w <= 0 or h <= 0:
        return None
    canvas = np.full((h, w), 12, dtype=np.uint8)
    for is_open, pos, tpl in [
        (current_scene["inv_open"], current_scene["inv_pos"], inv_tpl),
        (current_scene["stash_open"], current_scene["stash_pos"], stash_tpl),
    ]:
        if not is_open:
            continue
        px, py = pos
        th, tw = tpl.shape
        x0 = max(l, px)
        y0 = max(t, py)
        x1 = min(r, px + tw)
        y1 = min(b, py + th)
        if x1 > x0 and y1 > y0:
            canvas[y0 - t:y1 - t, x0 - l:x1 - l] = tpl[y0 - py:y1 - py, x0 - px:x1 - px]
    return canvas

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = config
matcher.templates = {"inventory": inv_tpl, "stash": stash_tpl}
matcher._active_targets = {"inventory", "stash"}
matcher._sct = None
matcher._game_bounds = None
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture

# 1) 不传 game_bounds 时复现旧故障：固定区域截断导致不匹配
legacy_matches, legacy_scores = matcher.check_interface()

# 2) 传入实时 game_bounds 后，首帧自动通过顶部受限区域回退定位背包，并通过位移提示直接命中仓库
capture_log.clear()
matcher.set_game_bounds(current_scene["bounds"])
shifted_matches, shifted_scores = matcher.check_interface()
first_frame_captures = len(capture_log)

# 3) 第二帧直接命中锁定锚点，只需 2 次紧致 ROI 截屏
capture_log.clear()
second_matches, _ = matcher.check_interface()
second_frame_captures = len(capture_log)

# 4) 窗口拖动到副屏（dx=+1925, dy=+48），直接按相对锚点首帧命中，零回退
current_scene["bounds"] = {"left": 1920, "top": 120, "right": 3840, "bottom": 1138, "width": 1920, "height": 1018}
current_scene["inv_pos"] = (1920 + (1573 - (-5)), 120 + (97 - 72))
current_scene["stash_pos"] = (1920 + (260 - (-5)), 120 + (90 - 72))
capture_log.clear()
matcher.set_game_bounds(current_scene["bounds"])
moved_matches, moved_scores = matcher.check_interface()
moved_frame_captures = len(capture_log)

# 5) 背包关闭时连续调用受回退冷却节流，不会每帧全条带扫描
current_scene["inv_open"] = False
current_scene["stash_open"] = False
capture_log.clear()
matcher.check_interface()
captures_closed_1 = len(capture_log)
capture_log.clear()
matcher.check_interface()
captures_closed_2 = len(capture_log)

print(json.dumps({
    "legacyInv": legacy_matches["inventoryMatched"],
    "legacyScore": round(legacy_scores["inventoryScore"], 3),
    "shiftedStash": shifted_matches["stashMatched"],
    "shiftedInvScore": round(shifted_scores["inventoryScore"], 3),
    "shiftedStashScore": round(shifted_scores["stashScore"], 3),
    "firstFrameCaptures": first_frame_captures,
    "secondStash": second_matches["stashMatched"],
    "secondFrameCaptures": second_frame_captures,
    "movedStash": moved_matches["stashMatched"],
    "movedInvScore": round(moved_scores["inventoryScore"], 3),
    "movedFrameCaptures": moved_frame_captures,
    "capturesClosed1": captures_closed_1,
    "capturesClosed2": captures_closed_2,
}))
`)
  assert.equal(payload.legacyInv, false, '无 game_bounds 时固定区域应复现截断失配')
  assert.equal(payload.shiftedStash, true, '带 game_bounds 应自动找回偏移后的背包与仓库')
  assert.ok(payload.shiftedInvScore >= 0.99)
  assert.ok(payload.shiftedStashScore >= 0.99)
  assert.equal(payload.secondStash, true)
  assert.equal(payload.secondFrameCaptures, 2, '锚点锁定后每帧仅需背包与仓库各 1 次紧致 ROI 截屏')
  assert.equal(payload.movedStash, true, '拖动到副屏后应按客户端相对锚点直接命中')
  assert.ok(payload.movedInvScore >= 0.99)
  assert.equal(payload.movedFrameCaptures, 2, '跨屏拖动后无需回退扫描即可直接命中')
  assert.ok(payload.capturesClosed2 <= 2, '背包关闭时受冷却节流，不应反复触发回退扫描')
})

test('InterfaceMatcher 在全屏采集转窗口化高度缩放（2160 -> 2036）时按 capture_game_bounds 等比缩放直接命中', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

rng = np.random.default_rng(7)
inv_tpl = rng.integers(25, 235, size=(72, 124), dtype=np.uint8)
stash_tpl = rng.integers(25, 235, size=(84, 192), dtype=np.uint8)
cv2.rectangle(inv_tpl, (8, 8), (115, 63), 250, 3)
cv2.rectangle(stash_tpl, (8, 8), (183, 75), 245, 3)

# 采集于 4K 无边框全屏 (0, 0, 3840, 2160)
cap_bounds = {"left": 0, "top": 0, "right": 3840, "bottom": 2160, "width": 3840, "height": 2160}
# 运行于 4K 窗口化 (-5, 72, 3835, 2108) -> 高度比例 2036/2160
live_bounds = {"left": -5, "top": 72, "right": 3835, "bottom": 2108, "width": 3840, "height": 2036}
scale = 2036 / 2160.0

inv_live = cv2.resize(inv_tpl, (int(round(124 * scale)), int(round(72 * scale))), interpolation=cv2.INTER_AREA)
stash_live = cv2.resize(stash_tpl, (int(round(192 * scale)), int(round(84 * scale))), interpolation=cv2.INTER_AREA)

# 原采集位置：inv=(3156, 60)..(3280, 132), stash=(530, 56)..(722, 140)
# 右锚定 inv: offset_right = 3840 - 3280 = 560, offset_top = 60
inv_live_right = int(round(live_bounds["right"] - 560 * scale))
inv_live_left = inv_live_right - inv_live.shape[1]
inv_live_top = int(round(live_bounds["top"] + 60 * scale))
# 左锚定 stash: offset_left = 530, offset_top = 56
stash_live_left = int(round(live_bounds["left"] + 530 * scale))
stash_live_top = int(round(live_bounds["top"] + 56 * scale))

config = {
    "active_targets": ["inventory", "stash"],
    "match_threshold": 0.8,
    "templates": {
        "inventory_region": {"left": 3144, "top": 48, "right": 3292, "bottom": 144},
        "stash_region": {"left": 518, "top": 44, "right": 734, "bottom": 152},
        "inventory_capture_game_bounds": cap_bounds,
        "stash_capture_game_bounds": cap_bounds,
    },
}

captures = []
def fake_capture(region):
    captures.append(dict(region))
    l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
    canvas = np.full((b - t, r - l), 15, dtype=np.uint8)
    for (px, py), tpl in [((inv_live_left, inv_live_top), inv_live), ((stash_live_left, stash_live_top), stash_live)]:
        th, tw = tpl.shape
        x0, y0, x1, y1 = max(l, px), max(t, py), min(r, px + tw), min(b, py + th)
        if x1 > x0 and y1 > y0:
            canvas[y0 - t:y1 - t, x0 - l:x1 - l] = tpl[y0 - py:y1 - py, x0 - px:x1 - px]
    return canvas

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = config
matcher.templates = {"inventory": inv_tpl, "stash": stash_tpl}
matcher._active_targets = {"inventory", "stash"}
matcher._sct = None
matcher._game_bounds = None
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture
matcher.set_game_bounds(live_bounds)

matches, scores = matcher.check_interface()
print(json.dumps({
    "stashMatched": matches["stashMatched"],
    "invScore": round(scores["inventoryScore"], 3),
    "stashScore": round(scores["stashScore"], 3),
    "captureCount": len(captures),
}))
`)
  assert.equal(payload.stashMatched, true)
  assert.ok(payload.invScore >= 0.99)
  assert.ok(payload.stashScore >= 0.99)
  assert.equal(payload.captureCount, 2, '有采集期 gameBounds 时切换窗口化首帧即可直接命中')
})

test('bagOverlay 在显示前重申 screen-saver 置顶层级，且与提权宿主 connected 热升级并存时正常弹出按钮', async () => {
  const actions = []
  let createdWindow = null
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this._visible = false
      this._destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: (channel, data) => actions.push({ type: 'send', channel, visible: data?.visible }),
        setWindowOpenHandler: () => {}
      })
      createdWindow = this
    }
    setTitle() {}
    setAlwaysOnTop(flag, level) { actions.push({ type: 'alwaysOnTop', flag, level }) }
    loadFile() {}
    loadURL() {}
    isDestroyed() { return this._destroyed }
    isVisible() { return this._visible }
    showInactive() { this._visible = true; actions.push({ type: 'showInactive' }) }
    hide() { this._visible = false; actions.push({ type: 'hide' }) }
    getBounds() { return { x: 1479, y: 542, width: 188, height: 64 } }
    close() { this._destroyed = true; this.emit('closed') }
  }

  const fakeScreen = {
    getAllDisplays: () => [{ id: 1, scaleFactor: 1.75, bounds: { x: 0, y: 0, width: 2194, height: 1234 }, workArea: { x: 0, y: 0, width: 2194, height: 1200 } }],
    getPrimaryDisplay: () => ({ id: 1 }),
    dipToScreenPoint: (pt) => ({ x: Math.round(pt.x * 1.75), y: Math.round(pt.y * 1.75) })
  }

  const overlayCtrl = createBagOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen: fakeScreen,
    loadWindowState: () => ({ bagStashOverlayBounds: { x: 1479, y: 542 } }),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })

  const detectionListeners = new Set()
  const fakeDetection = {
    state: { running: true, reloading: false, ready: false, stashReady: false, foreground: false },
    subscribe(fn) { detectionListeners.add(fn); fn(this.state); return () => detectionListeners.delete(fn) },
    async registerConsumer() { return this.state },
    async updateConfig() { return this.state },
    unregisterConsumer() {},
    emitState(patch) {
      this.state = { ...this.state, ...patch }
      for (const fn of detectionListeners) fn(this.state)
    }
  }

  const broker = new EventEmitter()
  broker.currentElevatedCache = false
  broker.hasActiveConnection = () => false
  broker.isConnected = () => false
  broker.hasStandardGameElevationCache = () => false

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-overlay-test-'))
  try {
    const stashPng = path.join(tmpDir, 'stash.png')
    const invPng = path.join(tmpDir, 'inv.png')
    fs.writeFileSync(stashPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    fs.writeFileSync(invPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const controller = new BagRuntimeController({
      app: { isPackaged: false, getPath: () => tmpDir, getAppPath: () => repoRoot },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 100, height: 50 }) }) },
      screen: fakeScreen
    })
    controller.bindDependencies({
      window: { ...overlayCtrl, getMainWindow: () => null },
      shared: { interfaceDetection: fakeDetection, elevatedAutomation: broker, templateDir: tmpDir }
    })

    const startRes = await controller.startDetection({ detectPythonPath: () => '' }, {
      moduleEnabled: true,
      templates: {
        stashTitle: stashPng,
        inventoryTitle: invPng,
        stashRegion: { left: 518, top: 46, right: 735, bottom: 154 },
        inventoryRegion: { left: 3143, top: 53, right: 3290, bottom: 149 }
      },
      inventory: { startPos: { x: 2662, y: 1195 }, slotSize: { w: 101, h: 99 } }
    })
    assert.equal(startRes.success, true)
    assert.ok(createdWindow, '预热应创建隐藏浮窗')
    assert.equal(createdWindow.isVisible(), false)

    // 提权宿主连上触发 connected 热升级，绝不能破坏界面检测或隐藏按钮逻辑
    broker.hasActiveConnection = () => true
    broker.isConnected = () => true
    broker.emit('connected')

    actions.length = 0
    fakeDetection.emitState({
      running: true,
      ready: true,
      stashReady: true,
      inventoryReady: true,
      foreground: true,
      gameBounds: { left: -5, top: 72, right: 3835, bottom: 2108, width: 3840, height: 2036 }
    })

    assert.equal(createdWindow.isVisible(), true, '仓库+背包就绪后一键入库浮窗应立即可见')
    const topIdx = actions.findIndex((a) => a.type === 'alwaysOnTop' && a.level === 'screen-saver')
    const showIdx = actions.findIndex((a) => a.type === 'showInactive')
    assert.ok(topIdx >= 0 && showIdx > topIdx, 'showInactive 前应重申 screen-saver 置顶层级')

    await controller.cleanupBagProcesses()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('normalizeCaptureMetadata 与 buildBagRuntimeConfigPayload 保留并透传 capture_game_bounds，且多消费者协调器指纹一致', () => {
  const captureBounds = { left: -5, top: 72, right: 3835, bottom: 2108, width: 3840, height: 2036 }
  const normalized = normalizeCaptureMetadata({
    displayId: '1',
    scaleFactor: 1.75,
    displayPhysicalSize: { width: 3840, height: 2160 },
    templateSize: { width: 123, height: 72 },
    selectedRegion: { left: 3149, top: 97, right: 3272, bottom: 169 },
    gameBounds: captureBounds,
    capturedAt: '2026-12-20T13:10:00.000Z'
  })
  assert.deepEqual(normalized.gameBounds, captureBounds)

  const payload = buildBagRuntimeConfigPayload({
    moduleEnabled: true,
    templates: {
      stashTitle: 'stash.png',
      inventoryTitle: 'inv.png',
      stashRegion: { left: 518, top: 46, right: 735, bottom: 154 },
      inventoryRegion: { left: 3143, top: 53, right: 3290, bottom: 149 },
      inventoryCapture: normalized
    },
    inventory: { startPos: { x: 2662, y: 1195 }, slotSize: { w: 101, h: 99 } }
  })
  assert.deepEqual(payload.templates.inventory_capture_game_bounds, captureBounds)
  assert.equal('stash_capture_game_bounds' in payload.templates, false)

  const coord = new InterfaceDetectionCoordinator({
    python: { detectPythonPath: () => '' },
    fileWatcher: { getTempDir: () => os.tmpdir() },
    titleRegistryPath: path.join(os.tmpdir(), `coord-test-${Date.now()}.json`)
  })
  coord.consumers.add('bag')
  coord.consumerConfigs.set('bag', payload)
  coord.mergeLatestTemplates(payload)
  coord.consumers.add('stash-pickup')
  coord.consumerConfigs.set('stash-pickup', {
    active_targets: ['inventory', 'stash'],
    templates: {
      stash_title: 'stash.png',
      inventory_title: 'inv.png',
      stash_region: { left: 518, top: 46, right: 735, bottom: 154 },
      inventory_region: { left: 3143, top: 53, right: 3290, bottom: 149 }
    },
    match_threshold: 0.8
  })
  coord.mergeLatestTemplates(coord.consumerConfigs.get('stash-pickup'))
  const effective = coord.effectiveConfig()
  assert.deepEqual(effective.active_targets, ['inventory', 'stash'])
  assert.deepEqual(effective.templates.inventory_capture_game_bounds, captureBounds, '同目标其他消费者未传 capture_game_bounds 时不应清空已有锚点')
})

test('2/2 防抖与状态感知动态轮询：单帧抖动不误切换，空闲 200ms、待确认/已打开 100ms、后台 350ms 且覆盖全共用目标', () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# 1) advance_detection_state 2/2 防抖：单帧闪烁/遮挡不切换，连续 2 帧才切换
state = (False, 0, 0)
transitions = []
for matched in [True, False, True, True, False, True, False, False]:
    ready, hits, misses, changed = module.advance_detection_state(*state, matched)
    state = (ready, hits, misses)
    transitions.append([ready, hits, misses, changed])

# 2) run_detection 全流程状态感知轮询：空闲 -> 单帧闪烁 -> 连续2帧打开 -> 单帧遮挡 -> 连续2帧关闭 -> 回到空闲 -> 后台立即隐藏
frames = [
    (True, False),   # 空闲未命中 -> 0.2s
    (True, True),    # 单帧闪烁第1帧（待确认）-> 0.1s
    (True, False),   # 闪烁回落为空闲 -> 0.2s
    (True, True),    # 打开第1帧（待确认）-> 0.1s
    (True, True),    # 打开第2帧（ready=True）-> 0.1s
    (True, False),   # 单帧遮挡（ready仍True）-> 0.1s
    (True, True),    # 遮挡恢复（ready仍True）-> 0.1s
    (True, False),   # 关闭第1帧（ready仍True）-> 0.1s
    (True, False),   # 关闭第2帧（ready=False，回空闲）-> 0.2s
    (True, True),    # 再次打开第1帧 -> 0.1s
    (True, True),    # 再次打开第2帧（ready=True）-> 0.1s
    (False, False),  # 切后台：立即归零隐藏 -> 0.35s
]
idx = {"i": 0}
events = []
sleeps = []
focus_values = [True] + [f[0] for f in frames]
focus_iter = iter(focus_values)

class FakeMatcher:
    valid = True
    def __init__(self, config): pass
    def check_interface(self):
        matched = frames[idx["i"]][1]
        idx["i"] += 1
        return {
            "stashMatched": matched,
            "rewardMatched": False,
            "inventoryMatched": matched,
            "allflameReceiverMatched": False,
        }, {"stashScore": 0.95 if matched else 0.1, "inventoryScore": 0.95 if matched else 0.1}

module.InterfaceMatcher = FakeMatcher
module.is_game_foreground = lambda: next(focus_iter)
module.get_game_client_bounds = lambda: {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
module.emit = lambda event, **data: events.append({"event": event, **data})

def fake_sleep(delay):
    sleeps.append(round(delay, 3))
    if len(sleeps) >= len(frames):
        module.is_running = False

module.time.sleep = fake_sleep
module.is_running = True
module.run_detection({})

# 3) 共用目标（君锋镇 reward、永火接收舱 allflame_receiver、圣所 sanctum-map）独立触发动态节拍
shared_intervals = {
    "background": module.compute_detection_poll_interval(False, ready_states=(True,)),
    "idle": module.compute_detection_poll_interval(True, ready_states=(False, False, False), pending_match_counts=(0, 0, 0), active_interfaces={"sanctum-map": {"matched": False}}),
    "rewardPending": module.compute_detection_poll_interval(True, ready_states=(False, False, False), pending_match_counts=(0, 1, 0)),
    "allflameReady": module.compute_detection_poll_interval(True, ready_states=(False, False, True), pending_match_counts=(0, 0, 0)),
    "sanctumActive": module.compute_detection_poll_interval(True, ready_states=(False, False, False), pending_match_counts=(0, 0, 0), active_interfaces={"sanctum-map": {"matched": True}}),
}

print(json.dumps({
    "transitions": transitions,
    "sleeps": sleeps,
    "readySequence": [e.get("ready") for e in events if e.get("event") == "detection-state"],
    "lastForeground": events[-1].get("foreground"),
    "lastReady": events[-1].get("ready"),
    "sharedIntervals": shared_intervals,
}))
`)
  assert.deepEqual(payload.transitions, [
    [false, 1, 0, false],
    [false, 0, 1, false],
    [false, 1, 0, false],
    [true, 2, 0, true],
    [true, 0, 1, false],
    [true, 1, 0, false],
    [true, 0, 1, false],
    [false, 0, 2, true]
  ])
  assert.deepEqual(payload.sleeps, [0.2, 0.1, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.2, 0.1, 0.1, 0.35])
  assert.equal(payload.lastForeground, false)
  assert.equal(payload.lastReady, false)
  assert.deepEqual(payload.sharedIntervals, {
    background: 0.35,
    idle: 0.2,
    rewardPending: 0.1,
    allflameReady: 0.1,
    sanctumActive: 0.1
  })
})

test('InterfaceMatcher 已锁锚点关闭瞬间不撞大条带、窗口变化仍可快速自愈，且剪枝被超集包含的冗余二次截屏', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

rng = np.random.default_rng(99)
inv_tpl = rng.integers(30, 230, size=(36, 62), dtype=np.uint8)
cv2.rectangle(inv_tpl, (4, 4), (57, 31), 250, 2)

bounds_a = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
# 原始 region（±10px 边距）完全被 _project_anchor 生成的 primary_region（±16px 边距）包含
inv_pos = [1578, 65]
raw_region = {"left": 1568, "top": 55, "right": 1650, "bottom": 111}
scene = {"open": True, "pos": list(inv_pos)}
captures = []
now = [100.0]
module.time.monotonic = lambda: now[0]

def fake_capture(region):
    captures.append(dict(region))
    l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
    canvas = np.full((b - t, r - l), 14, dtype=np.uint8)
    if scene["open"]:
        px, py = scene["pos"]
        th, tw = inv_tpl.shape
        x0, y0, x1, y1 = max(l, px), max(t, py), min(r, px + tw), min(b, py + th)
        if x1 > x0 and y1 > y0:
            canvas[y0 - t:y1 - t, x0 - l:x1 - l] = inv_tpl[y0 - py:y1 - py, x0 - px:x1 - px]
    return canvas

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = {
    "active_targets": ["inventory"],
    "match_threshold": 0.8,
    "templates": {"inventory_region": raw_region},
}
matcher.templates = {"inventory": inv_tpl}
matcher._active_targets = {"inventory"}
matcher._sct = None
matcher._game_bounds = None
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture
matcher.set_game_bounds(bounds_a)

# 1) 打开并命中，锁定当前 bounds_a 锚点
ok_open, _ = matcher._match("inventory", raw_region)

# 2) 关闭界面，在 0.1s、0.2s、1.5s 连续检测：既不重复截 raw_region（超集剪枝），也不撞顶部大条带（锁定冷却 2.8s）
scene["open"] = False
closed_capture_widths = []
for dt in (0.1, 0.2, 1.5):
    now[0] = 100.0 + dt
    captures.clear()
    matched, _ = matcher._match("inventory", raw_region)
    assert matched is False
    closed_capture_widths.append([c["right"] - c["left"] for c in captures])

# 3) 超过 LOCKED_FALLBACK_SEARCH_INTERVAL_SECONDS (2.8s) 后允许 1 次兜底大条带
now[0] = 103.0
captures.clear()
matcher._match("inventory", raw_region)
after_locked_cooldown_widths = [c["right"] - c["left"] for c in captures]

# 4) 窗口 bounds 发生变化且目标发生非线性位移导致锚点投影未命中：首帧立即触发大条带自愈
bounds_b = {"left": 100, "top": 40, "right": 1700, "bottom": 940, "width": 1600, "height": 900}
matcher.set_game_bounds(bounds_b)
scene["open"] = True
scene["pos"] = [1320, 120]  # 故意偏离原锚点投影位置，检验大条带自愈
now[0] = 103.1
captures.clear()
ok_healed, _ = matcher._match("inventory", raw_region)
healed_widths = [c["right"] - c["left"] for c in captures]

# 5) 当 primary_region 未完全包含 raw_region 时，不剪枝原始 region 回退
matcher.set_game_bounds(bounds_a)
matcher._tracked_anchors["inventory"] = {
    "edge": "right",
    "offset_x": 400.0,
    "offset_y": 65.0,
    "game_height": 1080,
    "scale": 1.0,
    "tpl_w": 62,
    "tpl_h": 36,
    "bounds": dict(bounds_a),
}
matcher._last_fallback_bounds["inventory"] = dict(bounds_a)
matcher._last_fallback_at["inventory"] = 200.0
now[0] = 200.1
scene["open"] = True
scene["pos"] = list(inv_pos)  # 位于 raw_region 内，但不在偏移后的 primary_region 内
captures.clear()
ok_raw_fallback, _ = matcher._match("inventory", raw_region)
raw_fallback_count = len(captures)

print(json.dumps({
    "okOpen": ok_open,
    "closedCaptureWidths": closed_capture_widths,
    "afterLockedCooldownWidths": after_locked_cooldown_widths,
    "okHealed": ok_healed,
    "healedWidths": healed_widths,
    "okRawFallback": ok_raw_fallback,
    "rawFallbackCount": raw_fallback_count,
}))
`)
  assert.equal(payload.okOpen, true)
  // 关闭后 0.1s、0.2s、1.5s 每帧都只截 1 次紧致小 ROI（宽度 = 62 + 32 = 94），不二次截 raw_region、不撞大条带
  assert.deepEqual(payload.closedCaptureWidths, [[94], [94], [94]])
  // 超过 2.8s 冷却后触发 1 次小 ROI + 1 次大条带兜底
  assert.equal(payload.afterLockedCooldownWidths.length, 2)
  assert.ok(payload.afterLockedCooldownWidths[1] >= 600)
  // 窗口 bounds 变化首帧无视冷却立刻自愈命中
  assert.equal(payload.okHealed, true)
  assert.ok(payload.healedWidths.some((w) => w >= 500), 'bounds 变化后应立即通过顶部大条带自愈找回标题')
  // primary_region 未包含 raw_region 时保留原始 region 回退
  assert.equal(payload.okRawFallback, true)
  assert.equal(payload.rawFallbackCount, 2)
})

test('InterfaceMatcher._capture 优先走零拷贝 grab_gray，并保持 cv2 单线程配置', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

threads_after_init = cv2.getNumThreads()

# 1) 支持 grab_gray 时直出灰度，不调用 grab()
calls = []
class ZeroCopyScreen:
    def grab_gray(self, monitor):
        calls.append(("grab_gray", monitor))
        return np.full((monitor["height"], monitor["width"]), 77, dtype=np.uint8)
    def grab(self, monitor):
        calls.append(("grab", monitor))
        raise AssertionError("should not call grab when grab_gray is available")
    def close(self): pass

matcher = object.__new__(module.InterfaceMatcher)
matcher._sct = ZeroCopyScreen()
gray1 = matcher._capture({"left": 10, "top": 20, "right": 30, "bottom": 35})

# 2) 回退到带 .bgra 的 mss 风格 shot 时直接 frombuffer 零拷贝转灰度
class FakeShot:
    def __init__(self, w, h):
        self.width = w
        self.height = h
        buf = bytearray(w * h * 4)
        for i in range(0, len(buf), 4):
            buf[i] = 10
            buf[i + 1] = 20
            buf[i + 2] = 30
            buf[i + 3] = 255
        self.bgra = bytes(buf)

class FallbackScreen:
    def grab(self, monitor):
        calls.append(("fallback_grab", monitor))
        return FakeShot(monitor["width"], monitor["height"])
    def close(self): pass

matcher._sct = FallbackScreen()
gray2 = matcher._capture({"left": 0, "top": 0, "right": 8, "bottom": 6})

print(json.dumps({
    "threads": threads_after_init,
    "calls": [c[0] for c in calls],
    "shape1": list(gray1.shape),
    "val1": int(gray1[0, 0]),
    "shape2": list(gray2.shape),
    "val2": int(gray2[0, 0]),
}))
`)
  assert.equal(payload.threads, 1, 'ensure_vision_dependencies 应保持 cv2.setNumThreads(1)')
  assert.deepEqual(payload.calls, ['grab_gray', 'fallback_grab'])
  assert.deepEqual(payload.shape1, [15, 20])
  assert.equal(payload.val1, 77)
  assert.deepEqual(payload.shape2, [6, 8])
  assert.equal(payload.val2, 22)
})

test('InterfaceMatcher 在 3440x1440 显示器切至 1600x900 窗口模式且旧模板无 capture_game_bounds 时通过缩放回退命中', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

rng = np.random.default_rng(2026)
inv_tpl = rng.integers(25, 235, size=(56, 112), dtype=np.uint8)
stash_tpl = rng.integers(25, 235, size=(60, 140), dtype=np.uint8)
cv2.rectangle(inv_tpl, (6, 6), (105, 49), 250, 2)
cv2.rectangle(stash_tpl, (6, 6), (133, 53), 245, 2)

# 旧模板采集于 3440x1440 全屏，无 capture_game_bounds；当前在 3440x1440 显示器上切到 1600x900 窗口模式（ratio=0.625 < 0.75）
live_bounds = {"left": 920, "top": 270, "right": 2520, "bottom": 1170, "width": 1600, "height": 900}
scale = 900.0 / 1440.0
inv_live = cv2.resize(inv_tpl, (int(round(inv_tpl.shape[1] * scale)), int(round(inv_tpl.shape[0] * scale))), interpolation=cv2.INTER_AREA)
stash_live = cv2.resize(stash_tpl, (int(round(stash_tpl.shape[1] * scale)), int(round(stash_tpl.shape[0] * scale))), interpolation=cv2.INTER_AREA)

inv_live_pos = (live_bounds["right"] - 220, live_bounds["top"] + 42)
stash_live_pos = (live_bounds["left"] + 180, live_bounds["top"] + 40)

class FakeScreen:
    monitors = [
        {"left": 0, "top": 0, "width": 3440, "height": 1440},
        {"left": 0, "top": 0, "width": 3440, "height": 1440},
    ]

def fake_capture(region):
    l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
    canvas = np.full((b - t, r - l), 14, dtype=np.uint8)
    for (px, py), tpl in [(inv_live_pos, inv_live), (stash_live_pos, stash_live)]:
        th, tw = tpl.shape
        x0, y0, x1, y1 = max(l, px), max(t, py), min(r, px + tw), min(b, py + th)
        if x1 > x0 and y1 > y0:
            canvas[y0 - t:y1 - t, x0 - l:x1 - l] = tpl[y0 - py:y1 - py, x0 - px:x1 - px]
    return canvas

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = {
    "active_targets": ["inventory", "stash"],
    "match_threshold": 0.8,
    "templates": {
        "inventory_region": {"left": 3000, "top": 40, "right": 3180, "bottom": 120},
        "stash_region": {"left": 300, "top": 40, "right": 500, "bottom": 120},
    },
}
matcher.templates = {"inventory": inv_tpl, "stash": stash_tpl}
matcher._active_targets = {"inventory", "stash"}
matcher._sct = FakeScreen()
matcher._game_bounds = None
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture
matcher.set_game_bounds(live_bounds)

cands = matcher._fallback_scale_candidates(live_bounds, 0.2)
matches, scores = matcher.check_interface()
print(json.dumps({
    "cands": [round(c, 4) for c in cands],
    "stashMatched": matches["stashMatched"],
    "inventoryMatched": matches["inventoryMatched"],
    "invScore": round(scores["inventoryScore"], 3),
    "stashScore": round(scores["stashScore"], 3),
}))
`)
  assert.deepEqual(payload.cands, [0.625], '900/1440 窗口缩放比例应进入回退候选')
  assert.equal(payload.inventoryMatched, true)
  assert.equal(payload.stashMatched, true)
  assert.ok(payload.invScore >= 0.95)
  assert.ok(payload.stashScore >= 0.95)
})

test('captureBagTemplate 在检测未启动时自动补采游戏窗口 clientRect 作为 gameBounds，且支持限时降级与拒绝外框回退', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-capture-bounds-'))
  try {
    const controller = new BagRuntimeController({
      app: { isPackaged: false, getPath: () => tmpDir, getAppPath: () => repoRoot },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 100, height: 48 }) }) },
      screen: { getAllDisplays: () => [] }
    })
    const gameClientRect = { left: 200, top: 100, right: 2120, bottom: 1180, width: 1920, height: 1080 }
    const fakePython = { detectPythonPath: () => 'python.exe' }
    const shared = { templateDir: tmpDir }
    const pickInBounds = {
      pickScreenRegion: async () => ({
        success: true,
        png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        displayId: '1',
        scaleFactor: 1,
        displayPhysicalBounds: { x: 0, y: 0, width: 3440, height: 1440 },
        templateSize: { width: 100, height: 48 },
        selectedRegion: { left: 1700, top: 140, right: 1800, bottom: 188 }
      })
    }

    // 1) 框选区域在游戏窗口内：应透传短超时与 strictClientRect，并持久化精确 clientRect
    let capturedProbeOptions = null
    const inBoundsRes = await controller.captureBagTemplate(
      pickInBounds,
      shared,
      'inventoryTitle',
      fakePython,
      async (opts) => {
        capturedProbeOptions = opts
        return { success: true, clientRect: gameClientRect, clientRectIsExact: true }
      }
    )
    assert.equal(inBoundsRes.success, true)
    assert.deepEqual(inBoundsRes.metadata.gameBounds, gameClientRect)
    assert.equal(capturedProbeOptions?.strictClientRect, true)
    assert.equal(capturedProbeOptions?.timeoutMs, 1200)

    // 2) 框选区域不在游戏窗口内：不误挂无关的 gameBounds
    const outOfBoundsRes = await controller.captureBagTemplate(
      {
        pickScreenRegion: async () => ({
          success: true,
          png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          displayId: '1',
          scaleFactor: 1,
          displayPhysicalBounds: { x: 0, y: 0, width: 3440, height: 1440 },
          templateSize: { width: 100, height: 48 },
          selectedRegion: { left: 10, top: 10, right: 110, bottom: 58 }
        })
      },
      shared,
      'stashTitle',
      fakePython,
      async () => ({ success: true, clientRect: gameClientRect, clientRectIsExact: true })
    )
    assert.equal(outOfBoundsRes.success, true)
    assert.equal('gameBounds' in outOfBoundsRes.metadata, false)

    // 3) P2-1：getBounds 慢响应或卡死时，按短超时限时降级为 null，不阻塞保存
    const t0 = Date.now()
    const timedOutRes = await controller.captureBagTemplate(
      pickInBounds,
      shared,
      'inventoryTitle',
      fakePython,
      () => new Promise(() => {}),
      { boundsProbeTimeoutMs: 40 }
    )
    const elapsedMs = Date.now() - t0
    assert.equal(timedOutRes.success, true)
    assert.equal('gameBounds' in timedOutRes.metadata, false)
    assert.ok(elapsedMs < 500, `超时降级不应阻塞保存，实际耗时 ${elapsedMs}ms`)

    // 4) P2-2：严禁把缺失 clientRect 的外框 bounds / windowRect（如 1936x1120）当成物理客户区写入
    const outerOnlyRes = await controller.captureBagTemplate(
      pickInBounds,
      shared,
      'inventoryTitle',
      fakePython,
      async () => ({
        success: true,
        bounds: { left: 192, top: 68, right: 2128, bottom: 1188, width: 1936, height: 1120 }
      })
    )
    assert.equal(outerOnlyRes.success, true)
    assert.equal('gameBounds' in outerOnlyRes.metadata, false)

    const fallbackWindowRectRes = await controller.captureBagTemplate(
      pickInBounds,
      shared,
      'inventoryTitle',
      fakePython,
      async () => ({
        success: true,
        clientRect: { left: 192, top: 68, right: 2128, bottom: 1188, width: 1936, height: 1120 },
        clientRectIsExact: false
      })
    )
    assert.equal(fallbackWindowRectRes.success, true)
    assert.equal('gameBounds' in fallbackWindowRectRes.metadata, false)

    // 5) 真实 getGameClientPhysicalBounds(strictClientRect=true)：底层仅返回 windowRect 无 clientRect 时拒绝回退外框
    let seenExecTimeout = null
    const strictDpiRes = await getGameClientPhysicalBounds({
      platform: 'win32',
      pythonPath: 'python.exe',
      timeoutMs: 1200,
      strictClientRect: true,
      execFileImpl: async (_cmd, _args, options) => {
        seenExecTimeout = options?.timeout
        return {
          stdout: JSON.stringify([{
            title: '流放之路',
            processName: 'PathOfExile_x64Tencent.exe',
            executablePath: 'C:\\PoE\\PathOfExile_x64Tencent.exe',
            foreground: true,
            minimized: false,
            area: 1936 * 1120,
            dpi: 96,
            style: 0x00C00000,
            windowRect: { left: 192, top: 68, right: 2128, bottom: 1188 },
            clientRect: null,
            monitorRect: { left: 0, top: 0, right: 3440, bottom: 1440 },
            notificationState: 5
          }])
        }
      }
    })
    assert.equal(seenExecTimeout, 1200)
    assert.equal(strictDpiRes.success, false)
    assert.equal(strictDpiRes.code, 'GAME_WINDOW_MINIMIZED')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('InterfaceMatcher 过滤缩放后退化为常数/低标准差或尺寸过小的模板候选，避免 TM_CCOEFF_NORMED 1.0 假命中', { skip: !hasCv2 }, () => {
  const payload = runPythonJson(`
import importlib.util, json, sys
import cv2, numpy as np
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("bag", ${JSON.stringify(bagScriptPath)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.ensure_vision_dependencies()

# 1) 1px 棋盘模板（原图 std=50），按 0.5x INTER_AREA 缩小后所有像素坍缩为常数 150（std=0）
checker = np.indices((40, 80)).sum(axis=0) % 2
checker_tpl = np.where(checker == 0, 100, 200).astype(np.uint8)
orig_std = float(np.std(checker_tpl))

# 2) 随机噪声场景（1600x720 窗口跑在 3440x1440 显示器上，ratio=0.5）
rng = np.random.default_rng(12345)
noise_canvas = rng.integers(10, 240, size=(720, 1600), dtype=np.uint8)
live_bounds = {"left": 0, "top": 0, "right": 1600, "bottom": 720, "width": 1600, "height": 720}

class FakeScreen:
    monitors = [
        {"left": 0, "top": 0, "width": 3440, "height": 1440},
        {"left": 0, "top": 0, "width": 3440, "height": 1440},
    ]

def fake_capture(region):
    l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
    w, h = max(0, r - l), max(0, b - t)
    if w <= 0 or h <= 0:
        return None
    return noise_canvas[:h, :w].copy()

matcher = object.__new__(module.InterfaceMatcher)
matcher.config = {
    "active_targets": ["inventory"],
    "match_threshold": 0.8,
    "templates": {"inventory_region": {"left": 2800, "top": 40, "right": 2920, "bottom": 100}},
}
matcher.templates = {"inventory": checker_tpl, "tiny": rng.integers(20, 230, size=(12, 12), dtype=np.uint8)}
matcher._active_targets = {"inventory"}
matcher._sct = FakeScreen()
matcher._game_bounds = None
matcher._tracked_anchors = {}
matcher._resized_templates = {}
matcher._last_fallback_at = {}
matcher._last_fallback_bounds = {}
matcher._last_translation_hint = None
matcher._capture = fake_capture
matcher.set_game_bounds(live_bounds)

scaled_checker = matcher._template_for_scale("inventory", 0.5)
scaled_tiny = matcher._template_for_scale("tiny", 0.5)  # 12 * 0.5 = 6 < 8px
matched, score = matcher._match("inventory", matcher.config["templates"]["inventory_region"])
flat_score, flat_box = matcher._match_in_image(noise_canvas[:80, :120], {"left": 0, "top": 0, "right": 120, "bottom": 80}, np.full((20, 40), 150, dtype=np.uint8))

print(json.dumps({
    "origStd": round(orig_std, 2),
    "scaledCheckerIsNone": scaled_checker is None,
    "scaledTinyIsNone": scaled_tiny is None,
    "matched": matched,
    "score": round(score, 4),
    "flatScore": round(flat_score, 4),
    "flatBoxIsNone": flat_box is None,
}))
`)
  assert.equal(payload.origStd, 50)
  assert.equal(payload.scaledCheckerIsNone, true, '缩半塌缩为常数的退化模板应被过滤')
  assert.equal(payload.scaledTinyIsNone, true, '缩放后小于最小有效尺寸的模板应被过滤')
  assert.equal(payload.matched, false, '退化缩放模板不得在随机噪声上产生 1.0 假命中')
  assert.ok(payload.score < 0.8)
  assert.equal(payload.flatScore, 0)
  assert.equal(payload.flatBoxIsNone, true)
})

test('resolveBagDetectionStatus 与 bagStore 仅在非重载、未就绪且显式 foreground=false 且未识别背包时显示等待切回游戏窗口', () => {
  // 1) 显式非重载 + 未就绪 + foreground=false + inventoryMatched=false -> 等待切回游戏窗口
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: false, gameForeground: false, inventoryMatched: false }),
    { type: 'info', text: '等待切回游戏窗口' }
  )
  // 2) foreground 缺失（undefined / null）-> 不误报等待切回游戏窗口
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: false, gameForeground: undefined, inventoryMatched: false }),
    { type: 'warning', text: '等待仓库与背包同时打开' }
  )
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: false, gameForeground: null, inventoryMatched: false }),
    { type: 'warning', text: '等待仓库与背包同时打开' }
  )
  // 3) reloading=true（即使 foreground=false）-> 不误报等待切回游戏窗口
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: true, gameForeground: false, inventoryMatched: false }),
    { type: 'warning', text: '等待仓库与背包同时打开' }
  )
  // 4) inventoryMatched=true（即使 foreground=false）-> 已识别背包，等待打开仓库/接收舱
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: false, gameForeground: false, inventoryMatched: true }),
    { type: 'warning', text: '已识别背包，等待打开仓库' }
  )
  assert.deepEqual(
    resolveBagDetectionStatus({ enabled: true, detecting: true, reloading: false, gameForeground: false, inventoryMatched: true, targetLabel: '接收舱' }),
    { type: 'warning', text: '已识别背包，等待打开接收舱' }
  )
  // 5) 源码接线核对：bagStore 保持三态 isGameForeground 与 isReloading，两视图复用 resolveBagDetectionStatus
  const storeSource = fs.readFileSync(path.join(repoRoot, 'src/stores/bag.js'), 'utf8')
  const bagViewSource = fs.readFileSync(path.join(repoRoot, 'src/domains/bag/BagView.vue'), 'utf8')
  const receiverTabSource = fs.readFileSync(path.join(repoRoot, 'src/domains/puzzle/AllflameReceiverTab.vue'), 'utf8')
  assert.match(storeSource, /isGameForeground\.value = typeof detail\.foreground === 'boolean' \? detail\.foreground : null/)
  assert.match(storeSource, /isReloading\.value = Boolean\(detail\.reloading\)/)
  assert.match(bagViewSource, /resolveBagDetectionStatus\(/)
  assert.match(receiverTabSource, /resolveBagDetectionStatus\(/)
})

test('端到端回归：InterfaceDetectionCoordinator 收到缺失 foreground 的 EVENT 经 sessionController 传至 bagStore/resolveBagDetectionStatus 不误报等待切回游戏窗口', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-e2e-fg-null-'))
  const fakeScriptPath = path.join(tmpDir, 'fake_detector.cjs')
  const stashPng = path.join(tmpDir, 'stash.png')
  const invPng = path.join(tmpDir, 'inv.png')
  fs.writeFileSync(stashPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  fs.writeFileSync(invPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  fs.writeFileSync(fakeScriptPath, [
    'const emit = (payload) => process.stdout.write("EVENT " + JSON.stringify(payload) + "\\n")',
    '// 1) 缺 foreground 字段的 detection-state',
    'emit({ event: "detection-state", ready: false, stashReady: false, inventoryReady: false })',
    '// 2) 显式 foreground=false 且未识别背包',
    'setTimeout(() => emit({ event: "detection-state", ready: false, stashReady: false, inventoryReady: false, foreground: false }), 60)',
    '// 3) 显式 foreground=true 且仅识别背包',
    'setTimeout(() => emit({ event: "detection-state", ready: false, stashReady: false, inventoryReady: true, foreground: true }), 120)',
    'setInterval(() => {}, 1000)'
  ].join('\n'), 'utf8')

  const coord = new InterfaceDetectionCoordinator({
    python: { detectPythonPath: () => process.execPath },
    fileWatcher: { getFilePaths: () => ({ tempDir: tmpDir }) },
    titleRegistryPath: path.join(tmpDir, 'interface-titles.json')
  })
  coord.scriptPath = () => fakeScriptPath

  const sentEvents = []
  const fakeMainWindow = {
    isDestroyed: () => false,
    webContents: {
      send: (channel, payload) => {
        if (channel === 'bag-detection-match') sentEvents.push(structuredClone(payload))
      }
    }
  }
  const fakeOverlayApi = {
    getMainWindow: () => fakeMainWindow,
    createBagStashOverlayWindow: () => {},
    updateBagStashOverlay: () => {},
    closeBagStashOverlayWindow: () => {}
  }

  const controller = new BagRuntimeController({
    app: { isPackaged: false, getPath: () => tmpDir, getAppPath: () => repoRoot },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 80, height: 40 }) }) },
    screen: { getAllDisplays: () => [] }
  })
  controller.bindDependencies({
    window: fakeOverlayApi,
    shared: { interfaceDetection: coord, templateDir: tmpDir }
  })

  t.after(async () => {
    await controller.cleanupBagProcesses()
    coord.cleanup()
    await coord.draining
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const startRes = await controller.startDetection({ detectPythonPath: () => '' }, {
    moduleEnabled: true,
    templates: {
      stashTitle: stashPng,
      inventoryTitle: invPng,
      stashRegion: { left: 100, top: 40, right: 300, bottom: 120 },
      inventoryRegion: { left: 1400, top: 40, right: 1600, bottom: 120 }
    },
    inventory: { startPos: { x: 1200, y: 600 }, slotSize: { w: 50, h: 50 } }
  })
  assert.equal(startRes.success, true)

  const waitUntil = async (predicate, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('等待 detection-state 端到端事件超时')
  }

  await waitUntil(() => sentEvents.some(e => e.inventoryReady === true))

  // 模拟 bagStore.setMatchedStatus -> resolveBagDetectionStatus 的完整转换
  const toStatus = (payload) => resolveBagDetectionStatus({
    enabled: true,
    matched: Boolean(payload.stashReady ?? payload.ready),
    detecting: true,
    reloading: Boolean(payload.reloading),
    gameForeground: typeof payload.foreground === 'boolean' ? payload.foreground : null,
    inventoryMatched: Boolean(payload.inventoryReady),
    targetLabel: '仓库'
  })

  const missingFgEvent = sentEvents.find(e => e.running === true && e.foreground === null && !e.inventoryReady)
  assert.ok(missingFgEvent, `应保留缺 foreground 时的 null 未知态，实际收到: ${JSON.stringify(sentEvents)}`)
  assert.deepEqual(
    toStatus(missingFgEvent),
    { type: 'warning', text: '等待仓库与背包同时打开' },
    '上游缺失 foreground 时绝不得误报等待切回游戏窗口'
  )

  const explicitBgEvent = sentEvents.find(e => e.foreground === false && !e.inventoryReady)
  assert.ok(explicitBgEvent, '应透传显式 foreground=false')
  assert.deepEqual(
    toStatus(explicitBgEvent),
    { type: 'info', text: '等待切回游戏窗口' }
  )

  const invOnlyEvent = sentEvents.find(e => e.inventoryReady === true && !e.stashReady)
  assert.ok(invOnlyEvent, '应透传 inventoryReady=true')
  assert.deepEqual(
    toStatus(invOnlyEvent),
    { type: 'warning', text: '已识别背包，等待打开仓库' }
  )
})
