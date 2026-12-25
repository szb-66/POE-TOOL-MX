import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  POE_HUD_BESTIARY_BOOKMARK,
  POE_HUD_BESTIARY_FIRST_CARD,
  POE_HUD_BESTIARY_OVERLAY_BOX,
  estimateBestiaryBookmarkRegion,
  estimateBestiaryFirstCardPoint,
  estimateBestiaryOverlayAnchor
} from '../shared/poeHudGeometry.js'
import {
  createDefaultBestiarySettings,
  formatBestiaryStopReason,
  hasCustomBestiaryTemplate,
  isInventoryCalibratedForBestiary,
  normalizeBestiaryClickPoint,
  normalizeBestiarySettings,
  resolveBestiaryClickPoint,
  validateBestiaryConfiguration
} from '../shared/bestiaryConfig.js'
import {
  BESTIARY_OVERLAY_HANDLE_INSET,
  BESTIARY_OVERLAY_RIGHT_PADDING,
  BESTIARY_OVERLAY_SIZE,
  BestiaryControlOverlay,
  getBestiaryOverlayBounds,
  getDefaultBestiaryOverlayBounds,
  normalizeBestiaryOverlaySize
} from '../electron/modules/bestiary/overlay.js'
import { ELEVATED_OPERATION_IDS } from '../electron/modules/elevatedAutomation/broker.js'
import {
  SPEED_PROFILE_OPERATION_LABELS,
  SPEED_PROFILE_OPERATION_TYPES
} from '../electron/modules/automation/speedProfileService.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bestiaryScriptPath = path.join(projectRoot, 'src/assets/scripts/bestiary_auto_withdraw.py')
const bagScriptPath = path.join(projectRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const builtinTemplatePath = path.join(projectRoot, 'src/assets/images/bestiary-bookmark-template.png')
const builtinInventoryCrestPath = path.join(projectRoot, 'src/assets/images/bestiary-inventory-crest-template.png')

function resolveTestPython() {
  const candidates = [
    process.env.POE_TEST_PYTHON,
    path.join(projectRoot, '.runtime/python-runtime/python.exe'),
    'python'
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (candidate === 'python' || existsSync(candidate)) return candidate
  }
  return ''
}

const runtimePython = resolveTestPython()

test('魔物园 HUD 归一化几何适配 1080p / 2K / 4K / 21:9 超宽屏', () => {
  const rect1080 = { left: 0, top: 0, width: 1920, height: 1080 }
  const rect2k = { left: 0, top: 0, width: 2560, height: 1440 }
  const rect4kWindowed = { left: 0, top: 40, width: 3840, height: 2036 }
  const rectUltrawide = { left: 0, top: 0, width: 3440, height: 1440 }

  // 1080p 基准值核对
  const bm1080 = estimateBestiaryBookmarkRegion(rect1080)
  assert.equal(bm1080.left, POE_HUD_BESTIARY_BOOKMARK.left)
  assert.equal(bm1080.top, POE_HUD_BESTIARY_BOOKMARK.top)
  assert.equal(bm1080.right, POE_HUD_BESTIARY_BOOKMARK.right)
  assert.equal(bm1080.bottom, POE_HUD_BESTIARY_BOOKMARK.bottom)

  const pt1080 = estimateBestiaryFirstCardPoint(rect1080)
  assert.equal(pt1080.x, POE_HUD_BESTIARY_FIRST_CARD.centerX)
  assert.equal(pt1080.y, POE_HUD_BESTIARY_FIRST_CARD.centerY)

  const ov1080 = estimateBestiaryOverlayAnchor(rect1080)
  assert.equal(ov1080.centerX, Math.round(POE_HUD_BESTIARY_OVERLAY_BOX.centerX))
  assert.equal(ov1080.centerY, Math.round(POE_HUD_BESTIARY_OVERLAY_BOX.centerY))

  // 21:9 超宽屏与 2K 同高度（1440p）时，左侧面板左锚定，推算坐标应完全一致
  const bm2k = estimateBestiaryBookmarkRegion(rect2k)
  const bmUw = estimateBestiaryBookmarkRegion(rectUltrawide)
  assert.deepEqual(bm2k, bmUw)
  assert.deepEqual(estimateBestiaryFirstCardPoint(rect2k), estimateBestiaryFirstCardPoint(rectUltrawide))
  assert.deepEqual(estimateBestiaryOverlayAnchor(rect2k), estimateBestiaryOverlayAnchor(rectUltrawide))

  // 4K 窗口模式 (client_top=40, client_h=2036) 与参考图红框像素精确吻合（误差 <= 2px）
  const pt4k = estimateBestiaryFirstCardPoint(rect4kWindowed)
  assert.ok(Math.abs(pt4k.x - 262) <= 2, `4K first card x=${pt4k.x}`)
  assert.ok(Math.abs(pt4k.y - 617) <= 2, `4K first card y=${pt4k.y}`)

  const ov4k = estimateBestiaryOverlayAnchor(rect4kWindowed)
  assert.ok(Math.abs(ov4k.centerX - 1049) <= 2, `4K overlay centerX=${ov4k.centerX}`)
  assert.ok(Math.abs(ov4k.centerY - 1753) <= 2, `4K overlay centerY=${ov4k.centerY}`)
})

test('魔物园配置归一化、背包校准强制拦截与执行坐标解析', () => {
  const defaults = createDefaultBestiarySettings()
  assert.deepEqual(defaults, {
    enabled: false,
    detectionMode: 'default',
    clickPointMode: 'default',
    customClickPoint: null
  })

  // 未提供有效自定义坐标时自动回退 default
  assert.equal(normalizeBestiaryClickPoint({ x: 0, y: 0 }), null)
  const normalizedFallback = normalizeBestiarySettings({
    enabled: true,
    detectionMode: 'invalid',
    clickPointMode: 'custom',
    customClickPoint: { x: 0, y: 0 }
  })
  assert.equal(normalizedFallback.detectionMode, 'default')
  assert.equal(normalizedFallback.clickPointMode, 'default')
  assert.equal(normalizedFallback.customClickPoint, null)

  // 未校准背包网格必须被拦截并指向 inventory.grid
  assert.equal(isInventoryCalibratedForBestiary(null), false)
  const missingInv = validateBestiaryConfiguration({ settings: { enabled: true }, inventory: {} })
  assert.equal(missingInv.ready, false)
  assert.equal(missingInv.configurationIssueId, 'inventory.grid')

  // 已校准背包后，默认模式零额外配置即就绪
  const validInventory = { startPos: { x: 1300, y: 615 }, slotSize: { w: 52, h: 52 } }
  assert.equal(isInventoryCalibratedForBestiary(validInventory), true)
  const defaultReady = validateBestiaryConfiguration({
    settings: { enabled: true, detectionMode: 'default', clickPointMode: 'default' },
    inventory: validInventory
  })
  assert.equal(defaultReady.ready, true)

  // 自定义识别模式缺少模板时拦截
  assert.equal(hasCustomBestiaryTemplate({}), false)
  const missingCustomTpl = validateBestiaryConfiguration({
    settings: { enabled: true, detectionMode: 'custom' },
    inventory: validInventory,
    templates: {}
  })
  assert.equal(missingCustomTpl.ready, false)
  assert.equal(missingCustomTpl.configurationIssueId, 'template.bestiary-bookmark')

  // 默认执行点按窗口尺寸解析，自定义坐标优先
  const defaultPoint = resolveBestiaryClickPoint({
    settings: { clickPointMode: 'default' },
    gameBounds: { left: 0, top: 0, width: 1920, height: 1080 }
  })
  assert.equal(defaultPoint.mode, 'default')
  assert.equal(defaultPoint.x, 139)
  assert.equal(defaultPoint.y, 306)

  const customPoint = resolveBestiaryClickPoint({
    settings: { clickPointMode: 'custom', customClickPoint: { x: 320, y: 410 } },
    gameBounds: { left: 0, top: 0, width: 1920, height: 1080 }
  })
  assert.equal(customPoint.mode, 'custom')
  assert.equal(customPoint.x, 320)
  assert.equal(customPoint.y, 410)

  assert.match(formatBestiaryStopReason('seal-failed-or-empty'), /魔物园/)
  assert.match(formatBestiaryStopReason('inventory-full'), /放满/)
})

test('魔物园悬浮按钮默认定位、多分辨率适配、防出屏钳制与防闪烁控制', () => {
  const displays1080 = [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
  const bounds1080 = getDefaultBestiaryOverlayBounds(displays1080, BESTIARY_OVERLAY_SIZE, {
    gameBounds: { left: 0, top: 0, width: 1920, height: 1080 }
  })
  // 按钮本体中心（x + HANDLE_INSET + bodyW/2）应对齐图 3 红框 centerX=556.5
  const bodyW = BESTIARY_OVERLAY_SIZE.width - BESTIARY_OVERLAY_HANDLE_INSET - BESTIARY_OVERLAY_RIGHT_PADDING
  const actualCenterX = bounds1080.x + BESTIARY_OVERLAY_HANDLE_INSET + bodyW / 2
  const actualCenterY = bounds1080.y + BESTIARY_OVERLAY_SIZE.height / 2
  assert.ok(Math.abs(actualCenterX - 556.5) <= 2, `actualCenterX=${actualCenterX}`)
  assert.ok(Math.abs(actualCenterY - 908.5) <= 2, `actualCenterY=${actualCenterY}`)

  // 4K 200% DPI (DIP=1920x1080, 物理=3840x2160) 经 screenToDipRect 换算后仍精准落在图 3 红框且不出屏
  const bounds4kDip = getDefaultBestiaryOverlayBounds(displays1080, BESTIARY_OVERLAY_SIZE, {
    gameBounds: { left: 0, top: 0, width: 3840, height: 2160 },
    coordinateApi: {
      screenToDipRect: (_w, rect) => ({
        x: rect.x / 2, y: rect.y / 2, width: rect.width / 2, height: rect.height / 2
      })
    }
  })
  assert.deepEqual(bounds4kDip, bounds1080)

  // 已保存坐标若跑出所有显示器边界应自动回落默认位置
  const recovered = getBestiaryOverlayBounds({ x: 9999, y: 9999 }, displays1080, BESTIARY_OVERLAY_SIZE, {
    gameBounds: { left: 0, top: 0, width: 1920, height: 1080 }
  })
  assert.deepEqual(recovered, bounds1080)

  // 尺寸归一化防越界
  const resized = normalizeBestiaryOverlaySize({ width: 999, height: 10 })
  assert.equal(resized.width, 480)
  assert.equal(resized.height, 72)

  // 悬浮窗显隐防闪烁顺序：showInactive 之前必须先预同步 setIgnoreMouseEvents
  const calls = []
  let visible = false
  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.webContents = {
        id: 77,
        isLoadingMainFrame: () => false,
        once: () => {},
        send: (ch, payload) => calls.push(['send', ch, payload])
      }
    }
    isDestroyed() { return false }
    isVisible() { return visible }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...b } }
    setTitle() {}
    on() {}
    setAlwaysOnTop() {}
    setContentProtection() {}
    loadFile() {}
    loadURL() {}
    setIgnoreMouseEvents(ignore, opts) { calls.push(['ignore', ignore, opts]) }
    showInactive() { visible = true; calls.push(['showInactive']) }
    hide() { visible = false; calls.push(['hide']) }
    destroy() {}
  }

  let detListener = null
  let detState = { foreground: true, bestiaryDetected: true, bestiaryInventoryReady: false, gameBounds: { left: 0, top: 0, width: 1920, height: 1080 } }
  const fakeDetection = {
    getState: () => detState,
    subscribe: (fn) => { detListener = fn; fn(detState); return () => {} }
  }
  const fakeScreen = {
    getAllDisplays: () => displays1080,
    getPrimaryDisplay: () => displays1080[0],
    getCursorScreenPoint: () => ({ x: 0, y: 0 })
  }
  const overlay = new BestiaryControlOverlay({
    BrowserWindow: FakeBrowserWindow,
    screen: fakeScreen,
    loadWindowState: () => ({}),
    saveWindowState: () => {},
    interfaceDetection: fakeDetection,
    automationLock: { getState: () => ({ locked: false, owner: '' }), subscribe: () => () => {} }
  })
  overlay.attachManager({
    runtime: { enabled: true },
    getStatus: () => ({ status: 'idle', withdrawnCount: 0, emptySlotsCount: 0 }),
    getConfigurationAvailability: () => ({ ready: true, reason: '' })
  })
  // 仅打开猎魔笔记但右侧道具背包未开启时，悬浮按钮绝不显示
  assert.equal(overlay.getState().visible, false, '右侧背包未开启时悬浮按钮必须隐藏')
  assert.equal(overlay.window, null, '右侧背包未开启时不应创建并展示悬浮窗')

  // 按 I 打开右侧道具背包后，立即预同步穿透再显示亮金按钮
  detState = { ...detState, bestiaryInventoryReady: true }
  detListener(detState)
  const ignoreIdx = calls.findIndex(c => c[0] === 'ignore')
  const showIdx = calls.findIndex(c => c[0] === 'showInactive')
  assert.ok(ignoreIdx >= 0 && showIdx > ignoreIdx, '应先预同步鼠标穿透再 showInactive 以消除双闪')
  assert.equal(calls[ignoreIdx][2]?.forward, false, '必须禁用 forward: true 防止 WH_MOUSE_LL')
  assert.equal(overlay.window.opts.focusable, false, '悬浮按钮必须不抢游戏焦点')
  overlay.cleanup()
  assert.equal(typeof detListener, 'function')
})

test('魔物园 UI 契约、跨服策略、提权白名单与打包清单完整一致', () => {
  const bagView = readFileSync(path.join(projectRoot, 'src/domains/bag/BagView.vue'), 'utf8')
  const overlayView = readFileSync(path.join(projectRoot, 'src/domains/bag/BestiaryControlOverlayView.vue'), 'utf8')
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const manifest = JSON.parse(readFileSync(path.join(projectRoot, 'scripts/runtime/manifest.json'), 'utf8'))
  const hostPy = readFileSync(path.join(projectRoot, 'src/assets/elevated-automation-host/host.py'), 'utf8')

  // 存取页必须包含魔物园前置提示、入口、背包校准依赖、坐标拾取与无多余页面级帮助按钮
  assert.match(bagView, /魔物园自动取件/)
  assert.match(bagView, /传送至魔物园/)
  assert.match(bagView, /点击获取当前位置坐标/)
  assert.match(bagView, /默认推荐（橙色兽骨书签）/)

  // 悬浮按钮严格遵循无快捷键提示、无底部状态条、悬停显抓手与简洁状态文案规范
  assert.match(overlayView, /取出魔物/)
  assert.match(overlayView, /取出中/)
  assert.match(overlayView, /poe-overlay-btn/)
  assert.match(overlayView, /drag-handle/)
  assert.match(overlayView, /is-visible/)
  assert.doesNotMatch(overlayView, /Alt\+3|紧急停止|status-bar|status-strip/)

  // 提权白名单、速度画像与国际服策略
  assert.ok(ELEVATED_OPERATION_IDS.includes('bestiary.pickup'))
  assert.match(hostPy, /"bestiary\.pickup":\s*OperationSpec\("bestiary_auto_withdraw\.py",\s*releases_modifiers_on_stop=True\)/)
  assert.ok(SPEED_PROFILE_OPERATION_TYPES.includes('bestiary'))
  assert.equal(SPEED_PROFILE_OPERATION_LABELS.bestiary, '魔物园取件')

  const intlCtx = serverContext('international')
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-runtime-update', false, [{ enabled: true }]), null)
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-start', false, []), null)
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-status', false, []), null)

  // 打包清单与内置模板文件存在
  assert.ok(existsSync(bestiaryScriptPath))
  assert.ok(existsSync(builtinTemplatePath))
  assert.ok(existsSync(builtinInventoryCrestPath))
  assert.ok(pkg.build.extraResources.some(e => e.to === 'bestiary_auto_withdraw.py'))
  assert.ok(pkg.build.extraResources.some(e => e.to === 'bestiary-bookmark-template.png'))
  assert.ok(pkg.build.extraResources.some(e => e.to === 'bestiary-inventory-crest-template.png'))
  assert.ok(manifest.requiredScripts.includes('src/assets/scripts/bestiary_auto_withdraw.py'))
})

test('Python 引擎回归：背包空位识别/排除格、批量取出、取满自动停、取空/封印失败自动停、失焦释放 Ctrl 与内置兽骨模板匹配', { skip: !runtimePython }, () => {
  const pyCode = `
import io, json, sys, os
import numpy as np
import cv2

sys.path.insert(0, ${JSON.stringify(path.join(projectRoot, 'src/assets/scripts'))})
import bestiary_auto_withdraw as bw
import bag_auto_stash_template as bag

# 1. 构造 12x5 背包画面：仅 (0,0) 与 (11,4) 有亮色物品，其余为空；并将 (0,1) 设为排除/锁定格
inv_h, inv_w = 250, 600
inv_img = np.full((inv_h, inv_w, 3), 10, dtype=np.uint8)
# 在 (0,0) 放一个彩色物品块
inv_img[10:40, 10:40] = (40, 180, 220)
# 在 (11,4) 放一个彩色物品块
inv_img[210:240, 560:590] = (200, 160, 60)

cfg = {
    "inventory": {
        "region": {"left": 1200, "top": 600, "right": 1800, "bottom": 850},
        "layout": {"excludedSlots": [{"column": 0, "row": 1}]},
    },
    "automation_timing_mode": "auto",
    "operation_delay_ms": 20,
    "place_confirm_timeout_ms": 60,
}

empty_slots, summary = bw.collect_target_empty_slots(
    cfg,
    capture_image=lambda *a, **kw: inv_img,
)
assert (0, 0) not in empty_slots, "已有物品的 (0,0) 不得被判为空位"
assert (11, 4) not in empty_slots, "已有物品的 (11,4) 不得被判为空位"
assert (0, 1) not in empty_slots, "排除/锁定格 (0,1) 不得进入目标空位"
assert len(empty_slots) == 57, f"expected 57 empty slots, got {len(empty_slots)}"

# 通用 FakeDriver 与 FakeCapturer
class FakeDriver:
    def __init__(self, fail_fg_on_step=None, ctrl_stuck_error=False):
        self.actions = []
        self.ctrl_held = False
        self.released_all = False
        self.steps = 0
        self.fail_fg_on_step = fail_fg_on_step
        self.ctrl_stuck_error = ctrl_stuck_error

    def move(self, x, y, delay_seconds=0.0):
        self.actions.append(("move", x, y))
        return True

    def ctrl_left_click(self, **kw):
        self.steps += 1
        self.ctrl_held = True
        self.actions.append(("ctrl_left_click", self.steps))
        if self.ctrl_stuck_error:
            raise RuntimeError("injected-click-error")
        self.ctrl_held = False
        if self.fail_fg_on_step is not None and self.steps >= self.fail_fg_on_step:
            return False
        return True

    def left_click(self, **kw):
        self.actions.append(("left_click", self.steps))
        return True

    def release_all(self):
        self.ctrl_held = False
        self.released_all = True

class FakeCapturer:
    def __init__(self, succeed_count=3, blank_card_after=None):
        self.succeed_count = succeed_count
        self.blank_card_after = blank_card_after
        self.grabs = {}
        self.placed_slots = set()
        self.completed_places = 0

    def grab(self, monitor):
        key = (monitor["left"], monitor["top"], monitor["width"], monitor["height"])
        # 卡片区域判定：宽 > 100
        if monitor["width"] > 100:
            if self.blank_card_after is not None and self.completed_places >= self.blank_card_after:
                # 空白羊皮纸
                return np.full((monitor["height"], monitor["width"], 4), (150, 165, 175, 255), dtype=np.uint8)
            # 有魔物卡片（高纹理）
            patch = np.zeros((monitor["height"], monitor["width"], 4), dtype=np.uint8)
            patch[::2, ::2] = (30, 80, 210, 255)
            patch[1::2, 1::2] = (180, 190, 200, 255)
            return patch
        # 背包格：第 1 次抓是放入前（暗色），后续抓判断是否已放入成功
        count = self.grabs.get(key, 0)
        self.grabs[key] = count + 1
        if count == 0:
            return np.full((monitor["height"], monitor["width"], 4), (10, 10, 10, 255), dtype=np.uint8)
        if key not in self.placed_slots and self.completed_places < self.succeed_count:
            self.placed_slots.add(key)
            self.completed_places += 1
        if key in self.placed_slots:
            # 放入后变为亮色魔物球
            return np.full((monitor["height"], monitor["width"], 4), (40, 180, 220, 255), dtype=np.uint8)
        return np.full((monitor["height"], monitor["width"], 4), (10, 10, 10, 255), dtype=np.uint8)

    def close(self):
        pass

def run_case(slots, cap, drv, fg_fn=lambda: True, inv_open_fn=lambda: True, extra_cfg=None):
    events = []
    orig_emit = bw.emit
    bw.emit = lambda ev, **p: events.append({"event": ev, **p})
    bw.is_running = True
    bw.stop_reason = ""
    t = [0.0]
    def fake_sleep(sec): t[0] += max(0.01, float(sec))
    def fake_clock(): return t[0]
    try:
        c = {**cfg, **(extra_cfg or {})}
        code = bw.run_bestiary_withdraw(
            c,
            driver=drv,
            capturer=cap,
            foreground_check=fg_fn,
            inventory_open_check=inv_open_fn,
            empty_slots_collector=lambda _c: (list(slots), {"mode": "heuristic"}),
            game_bounds={"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080},
            sleep_fn=fake_sleep,
            clock_fn=fake_clock,
        )
        return code, events
    finally:
        bw.emit = orig_emit

# 2. 正常取满 3 个空位自动停机（inventory-full），且包含 speedProfileSummary
drv = FakeDriver()
cap = FakeCapturer(succeed_count=3)
code, events = run_case([(0, 0), (0, 1), (0, 2)], cap, drv)
assert code == 0
assert events[-1]["event"] == "completed"
assert events[-1]["reason"] == "inventory-full"
assert events[-1]["withdrawnCount"] == 3
assert events[-1]["speedProfileSummary"]["operationType"] == "bestiary"
assert drv.released_all is True and drv.ctrl_held is False

# 3. 背包无空位直接安全停止（no-empty-slots），零点击
drv0 = FakeDriver()
code0, ev0 = run_case([], FakeCapturer(0), drv0)
assert code0 == 0
assert ev0[-1]["reason"] == "no-empty-slots"
assert not any(a[0] == "ctrl_left_click" for a in drv0.actions)

# 4. 列表取空（第 2 只后变空白羊皮纸）立即自动停止（list-empty），不空点剩余格子
drv2 = FakeDriver()
cap2 = FakeCapturer(succeed_count=2, blank_card_after=2)
code2, ev2 = run_case([(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)], cap2, drv2)
assert code2 == 0
assert ev2[-1]["event"] == "completed"
assert ev2[-1]["reason"] == "list-empty"
assert ev2[-1]["withdrawnCount"] == 2
assert drv2.steps == 3, f"应在发现空白羊皮纸后立刻停止，实际点击 {drv2.steps} 次"

# 5. 不在魔物园导致封印失败（连续未确认）立即中止（seal-failed-or-empty），绝不空点全部 5 格
drv3 = FakeDriver()
cap3 = FakeCapturer(succeed_count=0, blank_card_after=None)
code3, ev3 = run_case([(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)], cap3, drv3)
assert code3 == 2
assert ev3[-1]["event"] == "aborted"
assert ev3[-1]["reason"] == "seal-failed-or-empty"
assert drv3.steps == 2, f"连续 2 次未确认应立即停机，实际点击 {drv3.steps} 次"

# 6. 运行中游戏失焦：立即停止并在 finally 释放 Ctrl 键
fg_state = [True]
drv4 = FakeDriver()
def fg_drops():
    if drv4.steps >= 1:
        fg_state[0] = False
    return fg_state[0]
code4, ev4 = run_case([(0, 0), (0, 1), (0, 2)], FakeCapturer(3), drv4, fg_fn=fg_drops)
assert code4 == 2
assert ev4[-1]["reason"] == "game-not-foreground"
assert drv4.released_all is True and drv4.ctrl_held is False

# 7. 点击异常时 finally 仍必须释放 Ctrl 键
drv5 = FakeDriver(ctrl_stuck_error=True)
try:
    run_case([(0, 0)], FakeCapturer(1), drv5)
    assert False, "should raise"
except RuntimeError:
    pass
assert drv5.released_all is True and drv5.ctrl_held is False

# 7b. 启动前右侧道具背包未开启：必须零点击拦截并上报 inventory-not-open
drv_closed = FakeDriver()
code_closed, ev_closed = run_case([(0, 0), (0, 1)], FakeCapturer(2), drv_closed, inv_open_fn=lambda: False)
assert code_closed == 2
assert ev_closed[-1]["event"] == "aborted"
assert ev_closed[-1]["reason"] == "inventory-not-open"
assert drv_closed.steps == 0, "未开背包绝不得点击魔物"

# 7c. 执行中途右侧背包关闭：立即停止并释放 Ctrl 键
drv_mid_close = FakeDriver()
code_mid, ev_mid = run_case(
    [(0, 0), (0, 1), (0, 2)],
    FakeCapturer(3),
    drv_mid_close,
    inv_open_fn=lambda: drv_mid_close.steps < 1,
)
assert code_mid == 2
assert ev_mid[-1]["reason"] == "inventory-not-open"
assert drv_mid_close.steps == 1
assert drv_mid_close.released_all is True and drv_mid_close.ctrl_held is False

# 8. 内置橙色兽骨书签模板 & 道具背包盾徽模板跨分辨率匹配、未选中灰暗书签拒识、未开背包拒识
bag.ensure_vision_dependencies()
tpl_bgr = cv2.imdecode(np.fromfile(${JSON.stringify(builtinTemplatePath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
crest_bgr = cv2.imdecode(np.fromfile(${JSON.stringify(builtinInventoryCrestPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
assert tpl_bgr is not None and tpl_bgr.shape[0] > 50 and tpl_bgr.shape[1] > 40
assert crest_bgr is not None and crest_bgr.shape[0] > 40 and crest_bgr.shape[1] > 80
# 构造一张 1920x1080 模拟帧，把缩放后的橙色书签贴在推荐位置
canvas = np.zeros((1080, 1920, 3), dtype=np.uint8)
scale_ratio = 1080.0 / 2036.0
tw, th = int(round(tpl_bgr.shape[1] * scale_ratio)), int(round(tpl_bgr.shape[0] * scale_ratio))
resized_tpl = cv2.resize(tpl_bgr, (tw, th), interpolation=cv2.INTER_AREA)
canvas[639:639+th, 592:592+tw] = resized_tpl

matcher = bag.InterfaceMatcher({
    "active_targets": ["bestiary"],
    "match_threshold": 0.8,
    "templates": {
        "bestiary_use_builtin": True,
        "bestiary_builtin_template": ${JSON.stringify(builtinTemplatePath)},
        "bestiary_inventory_builtin_template": ${JSON.stringify(builtinInventoryCrestPath)},
    },
})
assert matcher.valid is True, "仅启用 bestiary 时 InterfaceMatcher 必须合法"
matcher.set_game_bounds({"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080})
matcher._capture_color = lambda r: canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()
matcher._capture = lambda r: cv2.cvtColor(canvas[r["top"]:r["bottom"], r["left"]:r["right"]], cv2.COLOR_BGR2GRAY)
ok, score = matcher._match_bestiary_builtin()
assert ok is True and score >= 0.90, f"1080p 模拟帧应高分命中内置兽骨模板: ok={ok}, score={score}"

# 仅开猎魔笔记、右侧未贴背包盾徽时：bestiaryMatched=True 但 bestiaryInventoryMatched=False
m_no_inv, _s_no_inv = matcher.check_interface()
assert m_no_inv["bestiaryMatched"] is True
assert m_no_inv["bestiaryInventoryMatched"] is False, "未开启右侧背包时 bestiaryInventoryMatched 必须为 False"

# 贴上右侧道具背包盾徽后：双双命中
cw, ch_c = int(round(crest_bgr.shape[1] * scale_ratio)), int(round(crest_bgr.shape[0] * scale_ratio))
resized_crest = cv2.resize(crest_bgr, (cw, ch_c), interpolation=cv2.INTER_AREA)
crest_x = 1920 - 368
canvas[6:6+ch_c, crest_x:crest_x+cw] = resized_crest
m_with_inv, s_with_inv = matcher.check_interface()
assert m_with_inv["bestiaryMatched"] is True
assert m_with_inv["bestiaryInventoryMatched"] is True and s_with_inv["bestiaryInventoryScore"] >= 0.90

# 将书签转为灰度（模拟未选中的暗淡状态），颜色门禁必须拒识
gray_canvas = cv2.cvtColor(cv2.cvtColor(canvas, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
matcher._capture_color = lambda r: gray_canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()
ok_gray, _score_gray = matcher._match_bestiary_builtin()
assert ok_gray is False, "未选中的无橙色暗色书签必须被色度门禁拒识"

# 12x5 背包格线结构兜底校验：规整格线判开、随机杂乱场景判未开
assert bw.is_inventory_grid_lines_present(inv_img) is True
rng = np.random.default_rng(7)
noisy_scene = rng.integers(0, 255, size=(250, 600, 3), dtype=np.uint8)
assert bw.is_inventory_grid_lines_present(noisy_scene) is False

print("PYTHON_BESTIARY_CHECKS_OK")
`
  const result = spawnSync(runtimePython, ['-c', pyCode], {
    cwd: projectRoot,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, `Python tests failed:\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`)
  assert.match(result.stdout, /PYTHON_BESTIARY_CHECKS_OK/)
})
