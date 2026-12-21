import test from 'node:test'
import assert from 'node:assert/strict'
import EventEmitter from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { normalizeCaptureMetadata } from '../shared/bagConfig.js'
import { BagRuntimeController, buildBagRuntimeConfigPayload } from '../electron/modules/bag/sessionController.js'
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
