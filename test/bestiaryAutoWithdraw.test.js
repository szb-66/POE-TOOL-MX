import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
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
  BESTIARY_ACTION_MODES,
  BESTIARY_WARNING_STOP_REASONS,
  createDefaultBestiarySettings,
  formatBestiaryStopReason,
  getBestiaryStopAlertType,
  hasCustomBestiaryTemplate,
  isBestiaryNoticeStopReason,
  isInventoryCalibratedForBestiary,
  normalizeBestiaryClickPoint,
  normalizeBestiaryMode,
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
import {
  BESTIARY_REQUIRED_PYTHON_MODULES,
  BestiaryWithdrawManager
} from '../electron/modules/bestiary/manager.js'
import { ELEVATED_OPERATION_IDS } from '../electron/modules/elevatedAutomation/broker.js'
import {
  SPEED_PROFILE_OPERATION_LABELS,
  SPEED_PROFILE_OPERATION_TYPES,
  sharedAutomationSpeedProfileService
} from '../electron/modules/automation/speedProfileService.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bestiaryScriptPath = path.join(projectRoot, 'src/assets/scripts/bestiary_auto_withdraw.py')
const bagScriptPath = path.join(projectRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const builtinTemplatePath = path.join(projectRoot, 'src/assets/images/bestiary-bookmark-template.png')
const builtinInventoryCrestPath = path.join(projectRoot, 'src/assets/images/bestiary-inventory-crest-template.png')
const bestiaryClickExamplePath = path.join(projectRoot, 'src/assets/images/title-calibration/bestiary-click-point-example.webp')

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
  assert.match(formatBestiaryStopReason('seal-unconfirmed'), /封印|掉落|魔物园/)
  assert.match(formatBestiaryStopReason('inventory-full'), /放满/)
  assert.match(formatBestiaryStopReason('bestiary-not-open'), /猎魔笔记/)
  assert.match(formatBestiaryStopReason('place-unconfirmed'), /粘球|落稳/)

  // seal-unconfirmed 与 place-unconfirmed 必须按黄色 warning 展示，绝不显示绿色 success
  assert.ok(BESTIARY_WARNING_STOP_REASONS.includes('seal-unconfirmed'))
  assert.ok(BESTIARY_WARNING_STOP_REASONS.includes('place-unconfirmed'))
  assert.equal(getBestiaryStopAlertType('stopped', 'seal-unconfirmed'), 'warning')
  assert.equal(getBestiaryStopAlertType('completed', 'seal-unconfirmed'), 'warning')
  assert.equal(getBestiaryStopAlertType('stopped', 'place-unconfirmed'), 'warning')
  assert.equal(getBestiaryStopAlertType('stopped', 'list-empty'), 'warning')
  assert.equal(getBestiaryStopAlertType('completed', 'list-empty'), 'success')
  assert.equal(getBestiaryStopAlertType('completed', 'inventory-full'), 'success')

  // Item 664：drop-all 模式向后兼容、免背包校准与专属文案/状态分级
  assert.deepEqual(BESTIARY_ACTION_MODES, ['withdraw', 'drop-all'])
  assert.equal(normalizeBestiaryMode(), 'withdraw')
  assert.equal(normalizeBestiaryMode('unknown'), 'withdraw')
  assert.equal(normalizeBestiaryMode('drop-all'), 'drop-all')
  const dropAllNoInv = validateBestiaryConfiguration({
    settings: { enabled: true, detectionMode: 'default', clickPointMode: 'default' },
    inventory: null,
    mode: 'drop-all'
  })
  assert.equal(dropAllNoInv.ready, true, 'drop-all 模式不得要求背包网格校准')
  const dropAllMissingCustomTpl = validateBestiaryConfiguration({
    settings: { enabled: true, detectionMode: 'custom' },
    inventory: null,
    templates: {},
    mode: 'drop-all'
  })
  assert.equal(dropAllMissingCustomTpl.ready, false)
  assert.equal(dropAllMissingCustomTpl.configurationIssueId, 'template.bestiary-bookmark')
  assert.equal(
    formatBestiaryStopReason('list-empty-drop-all', 'drop-all'),
    '魔物列表已清空，最后 1 只保留在鼠标上，请手动丢弃'
  )
  assert.equal(getBestiaryStopAlertType('completed', 'list-empty-drop-all'), 'success')
  assert.equal(isBestiaryNoticeStopReason('list-empty-drop-all'), true)
  assert.equal(isBestiaryNoticeStopReason('mouse-moved'), true)
  assert.equal(isBestiaryNoticeStopReason('user'), false)
  assert.equal(isBestiaryNoticeStopReason('cleanup'), false)
  assert.match(formatBestiaryStopReason('mouse-moved', 'drop-all'), /移动鼠标/)
  assert.match(formatBestiaryStopReason('drop-failed-or-empty', 'drop-all'), /列表为空|魔物园/)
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

  // 尺寸归一化防越界（并排双按钮支持最高 640px 宽度避免缩放裁切）
  const resized = normalizeBestiaryOverlaySize({ width: 999, height: 10 })
  assert.equal(resized.width, 640)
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
    getStatus: () => ({ status: 'idle', mode: 'withdraw', withdrawnCount: 0, droppedCount: 0, emptySlotsCount: 0 }),
    getConfigurationAvailability: (_rt, opts = {}) => (
      opts?.mode === 'drop-all'
        ? { ready: true, reason: '' }
        : { ready: true, reason: '' }
    )
  })
  // 仅打开猎魔笔记但右侧道具背包未开启时：悬浮控制条显示（全部丢弃可用，取出魔物置灰提示开背包），且先预同步穿透再 showInactive 消除双闪
  const stateWithoutInv = overlay.getState()
  assert.equal(stateWithoutInv.visible, true, '仅打开猎魔笔记时悬浮控制条应显示以支持不依赖背包的全部丢弃')
  assert.equal(stateWithoutInv.withdrawDisabled, true, '右侧背包未开启时「取出魔物」必须禁用')
  assert.match(stateWithoutInv.withdrawDisabledReason, /背包/)
  assert.equal(stateWithoutInv.dropAllDisabled, false, '右侧背包未开启时「全部丢弃」必须保持可用')
  const ignoreIdx = calls.findIndex(c => c[0] === 'ignore')
  const showIdx = calls.findIndex(c => c[0] === 'showInactive')
  assert.ok(ignoreIdx >= 0 && showIdx > ignoreIdx, '应先预同步鼠标穿透再 showInactive 以消除双闪')
  assert.equal(calls[ignoreIdx][2]?.forward, false, '必须禁用 forward: true 防止 WH_MOUSE_LL')
  assert.equal(overlay.window.opts.focusable, false, '悬浮按钮必须不抢游戏焦点')

  // 按 I 打开右侧道具背包后：两个并排按钮同时可用
  detState = { ...detState, bestiaryInventoryReady: true }
  detListener(detState)
  const stateWithInv = overlay.getState()
  assert.equal(stateWithInv.withdrawDisabled, false, '打开右侧背包后「取出魔物」应立即可用')
  assert.equal(stateWithInv.dropAllDisabled, false, '打开右侧背包后「全部丢弃」仍可用')

  // 猎魔笔记未打开时悬浮条隐藏
  detState = { ...detState, bestiaryDetected: false, bestiaryInventoryReady: false }
  detListener(detState)
  assert.equal(overlay.getState().visible, false, '未检测到猎魔笔记时悬浮控制条必须隐藏')
  overlay.cleanup()
  assert.equal(typeof detListener, 'function')

  // P2-4：已保存高分屏坐标切至 1080p 显示器后，sync() 必须自动重钳制回可见屏幕，并检查显式 4px gap 对齐
  let currentDisplays = [
    { id: 1, primary: true, bounds: { x: 0, y: 0, width: 3840, height: 2160 }, workArea: { x: 0, y: 0, width: 3840, height: 2120 } }
  ]
  const savedState = { bestiaryOverlayBounds: { x: 2800, y: 1500 } }
  let dispDetListener = null
  const dispDetState = {
    foreground: true,
    bestiaryDetected: true,
    bestiaryInventoryReady: true,
    gameBounds: { left: 0, top: 0, width: 1920, height: 1080 }
  }
  const overlayReclamp = new BestiaryControlOverlay({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => currentDisplays,
      getPrimaryDisplay: () => currentDisplays[0],
      getCursorScreenPoint: () => ({ x: 0, y: 0 })
    },
    loadWindowState: () => savedState,
    saveWindowState: () => {},
    interfaceDetection: {
      getState: () => dispDetState,
      subscribe: (fn) => { dispDetListener = fn; fn(dispDetState); return () => {} }
    },
    automationLock: { getState: () => ({ locked: false, owner: '' }), subscribe: () => () => {} }
  })
  overlayReclamp.attachManager({
    runtime: { enabled: true },
    getStatus: () => ({ status: 'idle', withdrawnCount: 0, emptySlotsCount: 0 }),
    getConfigurationAvailability: () => ({ ready: true, reason: '' })
  })
  assert.equal(overlayReclamp.window.getBounds().x, 2800)
  // 切换为 1080p 显示器后，旧 4K 坐标脱屏，sync() 必须立即重钳制到 1080p 可见范围内
  currentDisplays = displays1080
  dispDetListener(dispDetState)
  const reclamped = overlayReclamp.window.getBounds()
  assert.ok(reclamped.x >= 0 && reclamped.x + reclamped.width <= 1920, `重钳制后 x=${reclamped.x} 必须在 1080p 屏幕内`)
  assert.ok(reclamped.y >= 0 && reclamped.y + reclamped.height <= 1080, `重钳制后 y=${reclamped.y} 必须在 1080p 屏幕内`)
  overlayReclamp.cleanup()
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
  assert.match(bagView, /getBestiaryStopAlertType/)
  assert.match(bagView, /BESTIARY_WARNING_STOP_REASONS/)
  assert.match(bagView, /异常停止/)

  // 悬浮按钮严格遵循无快捷键提示、无底部状态条、悬停显抓手、并排双按钮与简洁状态文案规范
  assert.match(overlayView, /取出魔物/)
  assert.match(overlayView, /取出中/)
  assert.match(overlayView, /全部丢弃/)
  assert.match(overlayView, /停止丢弃/)
  assert.match(overlayView, /poe-overlay-btn--danger/)
  assert.match(overlayView, /poe-overlay-btn--drop-all/)
  assert.match(overlayView, /status-notice/)
  assert.match(overlayView, /visibleStopNotice/)
  assert.match(overlayView, /button-row/)
  assert.match(overlayView, /white-space:\s*nowrap/)
  assert.match(overlayView, /poe-overlay-btn/)
  assert.match(overlayView, /drag-handle/)
  assert.match(overlayView, /is-visible/)
  assert.match(overlayView, /gap:\s*4px/)
  assert.doesNotMatch(overlayView, /Alt\+3|紧急停止|status-bar|status-strip|--overlay-space-1/)

  // Preload / API / IPC 支持向后兼容透传 mode 参数
  const preloadSrc = readFileSync(path.join(projectRoot, 'electron/preload.cjs'), 'utf8')
  const overlayPreloadSrc = readFileSync(path.join(projectRoot, 'electron/overlayPreload.cjs'), 'utf8')
  const electronApiSrc = readFileSync(path.join(projectRoot, 'src/api/electron.js'), 'utf8')
  const bestiaryIpcSrc = readFileSync(path.join(projectRoot, 'electron/modules/ipc/bestiary.js'), 'utf8')
  assert.match(preloadSrc, /startBestiary:\s*\(options\)\s*=>\s*ipcRenderer\.invoke\('bestiary-start',\s*options\)/)
  assert.match(overlayPreloadSrc, /startBestiary:\s*\(options\)\s*=>\s*ipcRenderer\.invoke\('bestiary-start',\s*options\)/)
  assert.match(electronApiSrc, /startBestiary\?\.\(options\s*\?/)
  assert.match(bestiaryIpcSrc, /manager\.start\(\{\s*mode\s*\}\)/)

  // BagView 同步展示全部丢弃运行态、停止按钮与已丢弃计数
  assert.match(bagView, /停止魔物园丢弃/)
  assert.match(bagView, /正在全部丢弃/)
  assert.match(bagView, /已丢弃/)

  // P2-3：切至未就绪自定义识别模式时必须同步停用后端
  const bestiaryStoreSrc = readFileSync(path.join(projectRoot, 'src/stores/bestiary.js'), 'utf8')
  assert.match(bestiaryStoreSrc, /disabledForConfiguration/)
  assert.match(bestiaryStoreSrc, /await sync\(\{ enabled: false, detectionMode: nextMode \}\)/)

  // 提权白名单、速度画像与国际服策略
  assert.ok(ELEVATED_OPERATION_IDS.includes('bestiary.pickup'))
  assert.match(hostPy, /"bestiary\.pickup":\s*OperationSpec\("bestiary_auto_withdraw\.py",\s*releases_modifiers_on_stop=True\)/)
  assert.ok(SPEED_PROFILE_OPERATION_TYPES.includes('bestiary'))
  assert.equal(SPEED_PROFILE_OPERATION_LABELS.bestiary, '魔物园取件')

  const intlCtx = serverContext('international')
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-runtime-update', false, [{ enabled: true }]), null)
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-start', false, []), null)
  assert.equal(serverChannelFailure(intlCtx, 'bestiary-start', false, [{ mode: 'drop-all' }]), null)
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

test('P1-3 & P2-2 回归：cv2 依赖声明、start/stop 异步竞态防脱缰、中途关猎魔笔记停机与空位模型阈值对齐 0.98', async (t) => {
  // 1. 必须声明 cv2 依赖
  assert.ok(BESTIARY_REQUIRED_PYTHON_MODULES.includes('cv2'), 'REQUIRED_MODULES 必须包含 cv2')
  assert.ok(BESTIARY_REQUIRED_PYTHON_MODULES.includes('mss'))
  assert.ok(BESTIARY_REQUIRED_PYTHON_MODULES.includes('numpy'))

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'poe-bestiary-mgr-'))
  t.after(() => rmSync(tempDir, { recursive: true, force: true }))

  function createDeferred() {
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }

  function createFakeChild() {
    const child = new EventEmitter()
    child.pid = null
    child.killed = false
    child.exitCode = null
    child.signalCode = null
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    child.stderr = new EventEmitter()
    child.stderr.setEncoding = () => {}
    child.kill = () => {
      if (child.killed) return
      child.killed = true
      child.exitCode = 0
      child.emit('close', 0)
    }
    return child
  }

  function createManagerHarness({ activateImpl, resolvePyImpl, initialDetection, speedProfileService } = {}) {
    const requestedModules = []
    let lockOwner = ''
    let detListener = null
    let detState = {
      foreground: true,
      running: true,
      reloading: false,
      bestiaryDetected: true,
      bestiaryInventoryReady: true,
      inventoryReady: true,
      gameBounds: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 },
      ...(initialDetection || {})
    }
    const spawnCalls = []
    const mgr = new BestiaryWithdrawManager({
      python: {
        detectPythonPathWithModules: (mods) => { requestedModules.push([...mods]); return 'python.exe' },
        resolvePythonRuntimeAsync: async (mods) => {
          requestedModules.push([...mods])
          if (resolvePyImpl) return resolvePyImpl(mods)
          return { path: 'python.exe' }
        }
      },
      fileWatcher: { getFilePaths: () => ({ tempDir }) },
      getMainWindow: () => null,
      windowActivation: {
        activateGame: async (...args) => (activateImpl ? activateImpl(...args) : { success: true })
      },
      loadingFeedback: { begin: () => 'tok', finish: () => {} },
      interfaceDetection: {
        getState: () => detState,
        subscribe: (fn) => { detListener = fn; return () => {} }
      },
      automationLock: {
        acquire: (owner) => {
          if (lockOwner && lockOwner !== owner) return { success: false, error: `${lockOwner}正在运行` }
          lockOwner = owner
          return { success: true }
        },
        release: (owner) => { if (lockOwner === owner) lockOwner = '' },
        getState: () => ({ locked: Boolean(lockOwner), owner: lockOwner })
      },
      onStatusChange: () => {},
      isPackaged: false,
      ...(speedProfileService ? { speedProfileService } : {})
    })
    mgr.setRuntime({
      enabled: true,
      inventory: { region: { left: 1200, top: 600, right: 1800, bottom: 850 } }
    })
    mgr.spawnProcess = (args, onEvent, pythonExe) => {
      const child = createFakeChild()
      spawnCalls.push({ args, onEvent, pythonExe, child })
      return child
    }
    return {
      mgr,
      spawnCalls,
      requestedModules,
      getLockOwner: () => lockOwner,
      pushDetection: (patch) => {
        detState = { ...detState, ...patch }
        detListener?.(detState)
      }
    }
  }

  // 2. P2-2：writeConfig 输出的 emptySlotModel.threshold 必须对齐 0.98
  {
    const { mgr } = createManagerHarness()
    const cfgPath = mgr.writeConfig()
    const written = JSON.parse(readFileSync(cfgPath, 'utf8'))
    if (written.emptySlotModel) {
      assert.equal(written.emptySlotModel.threshold, 0.98, 'emptySlotModel.threshold 必须与全仓一致为 0.98')
    }
  }

  // 3. P1-3a：start() 在 activateGame 异步挂起期间被急停 stop('shortcut')，绝不脱缰 spawnProcess
  {
    const actDef = createDeferred()
    const { mgr, spawnCalls, getLockOwner } = createManagerHarness({
      activateImpl: () => actDef.promise
    })
    const startPromise = mgr.start()
    await mgr.stop('shortcut')
    actDef.resolve({ success: true })
    await startPromise
    assert.equal(spawnCalls.length, 0, 'activateGame 挂起期被 stop 后严禁继续 spawnProcess')
    assert.equal(getLockOwner(), '', '互斥锁必须被完整释放')
    assert.equal(mgr.getStatus().status, 'stopped')
    assert.equal(mgr.getStatus().reason, 'shortcut')
    await mgr.cleanup()
  }

  // 4. P1-3b：start() 在 resolvePythonPath 异步挂起期间被急停 stop('shortcut')，绝不脱缰 spawnProcess
  {
    const pyDef = createDeferred()
    const { mgr, spawnCalls, requestedModules, getLockOwner } = createManagerHarness({
      resolvePyImpl: () => pyDef.promise
    })
    const startPromise = mgr.start()
    await new Promise(resolve => setTimeout(resolve, 10))
    await mgr.stop('shortcut')
    pyDef.resolve({ path: 'python.exe' })
    await startPromise
    assert.equal(spawnCalls.length, 0, 'resolvePythonPath 挂起期被 stop 后严禁继续 spawnProcess')
    assert.ok(requestedModules.some(m => m.includes('cv2')), '解析 Python 运行时必须请求 cv2 模块')
    assert.equal(getLockOwner(), '', '互斥锁必须被完整释放')
    assert.equal(mgr.getStatus().status, 'stopped')
    assert.equal(mgr.getStatus().reason, 'shortcut')
    await mgr.cleanup()
  }

  // 5. P1-3c：同时开启一键入库（inventoryReady=true）且运行中，左侧猎魔笔记关闭（bestiaryDetected=false）必须立即停机
  {
    const { mgr, spawnCalls, pushDetection, getLockOwner } = createManagerHarness()
    await mgr.start()
    assert.equal(spawnCalls.length, 1)
    assert.equal(mgr.getStatus().status, 'running')
    pushDetection({ bestiaryDetected: false, bestiaryInventoryReady: true, inventoryReady: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(mgr.getStatus().status, 'stopped')
    assert.equal(mgr.getStatus().reason, 'bestiary-not-open')
    assert.equal(spawnCalls[0].child.killed, true)
    assert.equal(getLockOwner(), '')
    await mgr.cleanup()
  }

  // 6. P1-3d：启动前猎魔笔记未打开（bestiaryDetected=false）必须被 ensureReady 拦截
  {
    const { mgr } = createManagerHarness({ initialDetection: { bestiaryDetected: false } })
    await assert.rejects(() => mgr.start(), /猎魔笔记/)
    await mgr.cleanup()
  }

  // 7. 速度画像保存回归：manager 必须调用 speedProfileService.record（而非不存在的 recordRun）
  {
    assert.equal(typeof sharedAutomationSpeedProfileService.record, 'function')
    assert.equal(typeof sharedAutomationSpeedProfileService.recordRun, 'undefined')
    const recorded = []
    const spySpeedProfile = {
      getSnapshot: () => ({ environmentKey: 'test-env::bestiary', profile: null }),
      record: (summary, options) => {
        recorded.push({ summary, options })
        return { profile: summary }
      }
    }
    const { mgr, spawnCalls } = createManagerHarness({ speedProfileService: spySpeedProfile })
    await mgr.start()
    const summaryPayload = {
      environmentKey: 'test-env::bestiary',
      convergedMoveDelayMs: 22.0,
      p95CopyMs: 20.0,
      slotCount: 4,
      anomalyCount: 0,
      operationType: 'bestiary'
    }
    spawnCalls[0].onEvent({
      event: 'completed',
      reason: 'inventory-full',
      withdrawnCount: 4,
      emptySlotsCount: 4,
      remainingSlots: 0,
      speedProfileSummary: summaryPayload
    })
    assert.equal(recorded.length, 1, 'handleEvent 必须调用 speedProfileService.record 保存测速画像')
    assert.deepEqual(recorded[0].summary, summaryPayload)
    assert.deepEqual(recorded[0].options, { operationType: 'bestiary' })
    await mgr.cleanup()
  }

  // 8. Item 664：drop-all 模式不依赖背包校准与背包开启，背包关闭不中断，猎魔笔记关闭/失焦立即停机，计数与完成态同步透传
  {
    const { mgr, spawnCalls, pushDetection, getLockOwner } = createManagerHarness({
      initialDetection: {
        bestiaryDetected: true,
        bestiaryInventoryReady: false,
        inventoryReady: false
      }
    })
    mgr.setRuntime({ enabled: true, inventory: null })
    // withdraw 模式在未校准背包时仍拦截
    await assert.rejects(() => mgr.start({ mode: 'withdraw' }), /背包网格/)
    // drop-all 模式在未校准背包且未打开背包时成功启动
    const started = await mgr.start({ mode: 'drop-all' })
    assert.equal(started.status, 'running')
    assert.equal(started.mode, 'drop-all')
    assert.equal(spawnCalls.length, 1)
    assert.ok(spawnCalls[0].args.includes('--mode') && spawnCalls[0].args.includes('drop-all'))
    const cfgIdx = spawnCalls[0].args.indexOf('--config')
    const writtenCfg = JSON.parse(readFileSync(spawnCalls[0].args[cfgIdx + 1], 'utf8'))
    assert.equal(writtenCfg.mode, 'drop-all')
    assert.equal(writtenCfg.inventory, undefined, 'drop-all 配置不依赖背包几何')

    // drop-all 运行期间收到背包未开启状态不得停机
    pushDetection({ bestiaryDetected: true, bestiaryInventoryReady: false, inventoryReady: false })
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(mgr.getStatus().status, 'running', 'drop-all 模式不得因背包未开而停机')

    // 进度与完成事件同步 mode 与 droppedCount
    spawnCalls[0].onEvent({ event: 'progress', mode: 'drop-all', withdrawnCount: 7, droppedCount: 7 })
    assert.equal(mgr.getStatus().droppedCount, 7)
    assert.equal(mgr.getStatus().mode, 'drop-all')
    spawnCalls[0].onEvent({
      event: 'completed',
      mode: 'drop-all',
      reason: 'list-empty-drop-all',
      withdrawnCount: 9,
      droppedCount: 9
    })
    assert.equal(mgr.getStatus().status, 'completed')
    assert.equal(mgr.getStatus().reason, 'list-empty-drop-all')
    assert.equal(mgr.getStatus().droppedCount, 9)

    // 再次启动后，失焦必须立即停机
    spawnCalls[0].child.kill()
    await mgr.start({ mode: 'drop-all' })
    assert.equal(spawnCalls.length, 2)
    pushDetection({ foreground: false })
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(mgr.getStatus().status, 'stopped')
    assert.equal(mgr.getStatus().reason, 'game-not-foreground')
    assert.equal(spawnCalls[1].child.killed, true)
    assert.equal(getLockOwner(), '')
    await mgr.cleanup()
  }
})

test('Python 引擎回归：P1-1(高RTT吸附/防粘球)、P1-2(真双通道/黑屏暗地拒识)、P2(暗书签/alignedBounds/负坐标副屏) 与全流程', { skip: !runtimePython }, () => {
  const pyCode = `
import io, json, sys, os
import numpy as np
import cv2

sys.path.insert(0, ${JSON.stringify(path.join(projectRoot, 'src/assets/scripts'))})
import bestiary_auto_withdraw as bw
import bag_auto_stash_template as bag

# 辅助：构造带真实 PoE 12x5 暗沟槽 + 亮金属棱格线的合成背包图（贴近真实 1080p/4K 剖面）
def make_real_grid_inventory(h=250, w=600, item_slots=()):
    img = np.full((h, w, 3), (14, 14, 15), dtype=np.uint8)
    slot_w = w / 12.0
    slot_h = h / 5.0
    # 11 条内竖线：1px 暗沟(2) + 两侧亮棱(52)
    for col in range(1, 12):
        cx = int(round(col * slot_w))
        if 0 <= cx - 1 < w:
            img[:, cx - 1] = (48, 48, 52)
        if 0 <= cx < w:
            img[:, cx] = (2, 2, 2)
        if 0 <= cx + 1 < w:
            img[:, cx + 1] = (52, 52, 56)
    # 4 条内横线：1px 暗沟(2) + 两侧亮棱(52)
    for row in range(1, 5):
        cy = int(round(row * slot_h))
        if 0 <= cy - 1 < h:
            img[cy - 1, :] = (48, 48, 52)
        if 0 <= cy < h:
            img[cy, :] = (2, 2, 2)
        if 0 <= cy + 1 < h:
            img[cy + 1, :] = (52, 52, 56)
    for col, row, color in item_slots:
        x1 = int(round(col * slot_w)) + 8
        x2 = int(round((col + 1) * slot_w)) - 8
        y1 = int(round(row * slot_h)) + 8
        y2 = int(round((row + 1) * slot_h)) - 8
        img[y1:y2, x1:x2] = color
    return img

# 1. 构造 12x5 背包画面：仅 (0,0) 与 (11,4) 有亮色物品，其余为空；并将 (0,1) 设为排除/锁定格
inv_img = make_real_grid_inventory(250, 600, item_slots=[
    (0, 0, (40, 180, 220)),
    (11, 4, (200, 160, 60)),
])

cfg = {
    "inventory": {
        "region": {"left": 1200, "top": 600, "right": 1800, "bottom": 850},
        "layout": {"excludedSlots": [{"column": 0, "row": 1}]},
    },
    "automation_timing_mode": "auto",
    "operation_delay_ms": 20,
    "seal_confirm_timeout_ms": 600,
    "place_confirm_timeout_ms": 600,
}

empty_slots, summary = bw.collect_target_empty_slots(
    cfg,
    capture_image=lambda *a, **kw: inv_img,
)
assert (0, 0) not in empty_slots, "已有物品的 (0,0) 不得被判为空位"
assert (11, 4) not in empty_slots, "已有物品的 (11,4) 不得被判为空位"
assert (0, 1) not in empty_slots, "排除/锁定格 (0,1) 不得进入目标空位"
assert len(empty_slots) == 57, f"expected 57 empty slots, got {len(empty_slots)}"

# 通用 FakeDriver 与支持 RTT 模拟、卡片切换、同模型名称条、Tooltip 污染与防粘球验证的 FakeCapturer
class FakeDriver:
    def __init__(self, clock_fn=None, capturer=None, fail_fg_on_step=None, ctrl_stuck_error=False):
        self.actions = []
        self.ctrl_held = False
        self.released_all = False
        self.steps = 0
        self.left_clicks = 0
        self.fail_fg_on_step = fail_fg_on_step
        self.ctrl_stuck_error = ctrl_stuck_error
        self.clock_fn = clock_fn or (lambda: 0.0)
        self.capturer = capturer
        self.last_move = (0, 0)

    def move(self, x, y, delay_seconds=0.0):
        self.last_move = (x, y)
        self.actions.append(("move", x, y, float(delay_seconds)))
        if self.capturer is not None and hasattr(self.capturer, "on_move"):
            self.capturer.on_move(self.clock_fn(), (x, y), float(delay_seconds))
        return True

    def ctrl_left_click(self, **kw):
        self.steps += 1
        self.ctrl_held = True
        self.actions.append(("ctrl_left_click", self.steps, round(self.clock_fn(), 4), dict(kw)))
        if self.ctrl_stuck_error:
            raise RuntimeError("injected-click-error")
        self.ctrl_held = False
        if self.capturer is not None:
            self.capturer.on_ctrl_click(self.clock_fn())
        if self.fail_fg_on_step is not None and self.steps >= self.fail_fg_on_step:
            return False
        return True

    def left_click(self, **kw):
        self.left_clicks += 1
        self.actions.append(("left_click", self.left_clicks, round(self.clock_fn(), 4), dict(kw)))
        if self.capturer is not None:
            self.capturer.on_left_click(self.clock_fn(), self.last_move)
        return True

    def release_all(self):
        self.ctrl_held = False
        self.released_all = True

class FakeCapturer:
    def __init__(
        self,
        clock_fn,
        succeed_seals=3,
        blank_card_after=None,
        seal_rtt_s=0.0,
        place_rtt_s=0.0,
        fail_first_place_clicks=0,
        never_confirm_place=False,
        same_model_diff_name=False,
        static_card_on_seal=False,
        transient_place_flash_frames=0,
        blue_highlight_only=False,
        tooltip_until_left_move=False,
        cursor_overlay_on_blank=False,
    ):
        self.clock_fn = clock_fn
        self.succeed_seals = succeed_seals
        self.blank_card_after = blank_card_after
        self.seal_rtt_s = float(seal_rtt_s)
        self.place_rtt_s = float(place_rtt_s)
        self.fail_first_place_clicks = int(fail_first_place_clicks)
        self.never_confirm_place = bool(never_confirm_place)
        self.same_model_diff_name = bool(same_model_diff_name)
        self.static_card_on_seal = bool(static_card_on_seal)
        self.transient_place_flash_frames = int(transient_place_flash_frames)
        self.blue_highlight_only = bool(blue_highlight_only)
        self.tooltip_until_left_move = bool(tooltip_until_left_move)
        self.cursor_overlay_on_blank = bool(cursor_overlay_on_blank)
        self.card_epoch = 0
        self.pending_seal_ready_at = None
        self.sealed_count = 0
        self.orb_on_cursor = False
        self.dropped_on_ground = 0
        self.left_click_count = 0
        self.pending_places = {}  # (cx, cy) -> ready_at
        self.placed_centers = set()
        self.flash_remaining = {}  # (cx, cy) -> frames
        self.cursor_pos = (1300, 650)  # 初始偏右，测试 Tooltip 消退顺序

    def on_move(self, _now, pos, _delay):
        self.cursor_pos = pos

    def on_ctrl_click(self, now):
        if self.orb_on_cursor:
            # 模拟 PoE 真实行为：持球状态再 Ctrl+左键直接把球挤落到地上！
            self.dropped_on_ground += 1
            self.orb_on_cursor = False
        if self.sealed_count < self.succeed_seals:
            self.pending_seal_ready_at = now + self.seal_rtt_s

    def on_left_click(self, now, pos):
        self.left_click_count += 1
        if not self.orb_on_cursor:
            # 空手点空背包格：100% 无副作用
            return
        if self.transient_place_flash_frames > 0:
            self.flash_remaining[pos] = self.transient_place_flash_frames
        if self.never_confirm_place:
            return
        if self.left_click_count <= self.fail_first_place_clicks:
            return
        self.orb_on_cursor = False
        self.pending_places[pos] = now + self.place_rtt_s

    def _advance(self):
        now = self.clock_fn()
        if self.pending_seal_ready_at is not None and now >= self.pending_seal_ready_at:
            self.pending_seal_ready_at = None
            self.sealed_count += 1
            self.orb_on_cursor = True
            if not self.static_card_on_seal:
                self.card_epoch += 1
        for pos, ready_at in list(self.pending_places.items()):
            if now >= ready_at:
                self.placed_centers.add(pos)
                self.pending_places.pop(pos, None)

    def _render_card(self, h, w):
        if self.blank_card_after is not None and self.sealed_count >= self.blank_card_after:
            blank = np.full((h, w, 4), (150, 165, 175, 255), dtype=np.uint8)
            if self.cursor_overlay_on_blank and h >= 64 and w >= 64:
                cy, cx = h // 2, w // 2
                blank[cy - 10:cy + 10, cx - 10:cx + 10] = (20, 20, 20, 255)
            return blank
        if self.same_model_diff_name:
            # 上部 70% 魔物模型完全相同，仅底部名称条内有小块文字笔画差异（约占整卡 <1.2%，占名称条 >4%）
            patch = np.full((h, w, 4), (45, 58, 72, 255), dtype=np.uint8)
            patch[:int(h * 0.70):2, ::2] = (70, 95, 115, 255)
            ny0 = int(round(h * 0.76))
            ny1 = min(h - 2, int(round(h * 0.94)))
            patch[ny0:ny1, int(w * 0.06):int(w * 0.94)] = (25, 28, 34, 255)
            # 不同稀有魔物名对应的文字像素块（仅 16x16 像素左右变动）
            shift = (self.card_epoch * 19) % max(16, int(w * 0.65))
            tx0 = int(w * 0.12) + shift
            tx1 = min(int(w * 0.90), tx0 + max(14, int(w * 0.12)))
            ty0 = ny0 + 3
            ty1 = min(ny1 - 2, ty0 + max(8, (ny1 - ny0) // 2))
            patch[ty0:ty1, tx0:tx1] = (110, 225, 245, 255)
            return patch
        palette = [
            ((30, 80, 210, 255), (180, 190, 200, 255)),
            ((210, 140, 40, 255), (40, 50, 70, 255)),
            ((60, 200, 90, 255), (170, 80, 210, 255)),
            ((220, 60, 150, 255), (90, 210, 220, 255)),
        ]
        c1, c2 = palette[self.card_epoch % len(palette)]
        patch = np.zeros((h, w, 4), dtype=np.uint8)
        patch[::2, ::2] = c1
        patch[1::2, 1::2] = c2
        return patch

    def grab(self, monitor):
        self._advance()
        if monitor["width"] > 100:
            return self._render_card(monitor["height"], monitor["width"])
        cx = monitor["left"] + monitor["width"] // 2
        cy = monitor["top"] + monitor["height"] // 2
        # 若测试模拟 Tooltip 污染且光标仍在右侧背包附近，返回亮色悬浮框遮挡
        if self.tooltip_until_left_move and self.cursor_pos[0] > 600:
            return np.full((monitor["height"], monitor["width"], 4), (195, 185, 165, 255), dtype=np.uint8)
        # 1 帧瞬态持球残影 / 蓝框高亮（仅在首次截帧闪现，防抖第 2 帧消失）
        for pos, rem in list(self.flash_remaining.items()):
            if rem > 0 and abs(pos[0] - cx) <= 25 and abs(pos[1] - cy) <= 25:
                self.flash_remaining[pos] = rem - 1
                color = (110, 65, 35, 255) if self.blue_highlight_only else (40, 180, 220, 255)
                return np.full((monitor["height"], monitor["width"], 4), color, dtype=np.uint8)
        for px, py in self.placed_centers:
            if abs(px - cx) <= 25 and abs(py - cy) <= 25:
                return np.full((monitor["height"], monitor["width"], 4), (40, 180, 220, 255), dtype=np.uint8)
        return np.full((monitor["height"], monitor["width"], 4), (10, 10, 10, 255), dtype=np.uint8)

    def close(self):
        pass

def run_case(
    slots,
    cap_factory,
    drv_factory=None,
    fg_fn=lambda: True,
    inv_open_fn=lambda: True,
    extra_cfg=None,
    collector_summary=None,
    game_bounds=None,
    slot_classifier=bw._UNSET,
):
    events = []
    orig_emit = bw.emit
    bw.emit = lambda ev, **p: events.append({"event": ev, **p})
    bw.is_running = True
    bw.stop_reason = ""
    t = [0.0]
    def fake_sleep(sec): t[0] += max(0.01, float(sec))
    def fake_clock(): return t[0]
    cap = cap_factory(fake_clock)
    drv = drv_factory(fake_clock, cap) if drv_factory else FakeDriver(clock_fn=fake_clock, capturer=cap)
    try:
        c = {**cfg, **(extra_cfg or {})}
        code = bw.run_bestiary_withdraw(
            c,
            driver=drv,
            capturer=cap,
            foreground_check=fg_fn,
            inventory_open_check=inv_open_fn,
            empty_slots_collector=lambda _c: (list(slots), dict(collector_summary or {"mode": "heuristic"})),
            slot_classifier=slot_classifier,
            game_bounds=game_bounds or {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080},
            sleep_fn=fake_sleep,
            clock_fn=fake_clock,
        )
        return code, events, drv, cap
    finally:
        bw.emit = orig_emit

# 2. P1-1a：模拟国际服 250ms 高 RTT（吸附延迟 250ms + 放包延迟 250ms）必须 3/3 稳定取满，绝不空点背包
code_rtt, ev_rtt, drv_rtt, _ = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3, seal_rtt_s=0.25, place_rtt_s=0.25),
)
assert code_rtt == 0, f"国际服 250ms RTT 应成功完成，实际 code={code_rtt}, ev={ev_rtt}"
assert ev_rtt[-1]["event"] == "completed"
assert ev_rtt[-1]["reason"] == "inventory-full"
assert ev_rtt[-1]["withdrawnCount"] == 3
assert ev_rtt[-1]["speedProfileSummary"]["operationType"] == "bestiary"
assert drv_rtt.steps == 3 and drv_rtt.left_clicks == 3, f"应恰好 3 次封印 3 次放包，实际 ctrl={drv_rtt.steps}, left={drv_rtt.left_clicks}"
assert drv_rtt.released_all is True and drv_rtt.ctrl_held is False

# 2b. P1-1b：放包首轮超时但已持球（holding_orb=True），重试必须直接补点目标格，绝不带球回点猎魔笔记
code_retry, ev_retry, drv_retry, _ = run_case(
    [(0, 0), (0, 1)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, seal_rtt_s=0.05, place_rtt_s=0.05, fail_first_place_clicks=1),
)
assert code_retry == 0, f"持球补点放包后应继续取满: ev={ev_retry}"
assert ev_retry[-1]["reason"] == "inventory-full"
assert ev_retry[-1]["withdrawnCount"] == 2
assert drv_retry.steps == 2, f"持球期间绝不可多点一次 ctrl_left_click，实际 {drv_retry.steps}"
assert drv_retry.left_clicks == 3, f"首格失败补点 1 次 + 第 2 格 1 次，共 3 次 left_click，实际 {drv_retry.left_clicks}"
retry_left_clicks = [a for a in drv_retry.actions if a[0] == "left_click"]
assert retry_left_clicks[1][3]["hold_seconds"] >= 0.032 and retry_left_clicks[1][3]["release_settle"] >= 0.028, f"补点必须放宽脉宽: {retry_left_clicks[1]}"

# 2c. P1-1c：放包始终未确认时必须以 place-unconfirmed 安全停机，且绝不再次 ctrl_left_click 猎魔笔记
code_sticky, ev_sticky, drv_sticky, _ = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3, seal_rtt_s=0.02, never_confirm_place=True),
)
assert code_sticky == 2
assert ev_sticky[-1]["event"] == "aborted"
assert ev_sticky[-1]["reason"] == "place-unconfirmed"
assert drv_sticky.steps == 1, f"持球未落稳绝不可再点第 2 次魔物，实际 ctrl_left_click={drv_sticky.steps}"
assert drv_sticky.released_all is True and drv_sticky.ctrl_held is False

# 3. 背包无空位直接安全停止（no-empty-slots），零点击
code0, ev0, drv0, _ = run_case([], lambda clk: FakeCapturer(clk, succeed_seals=0))
assert code0 == 0
assert ev0[-1]["reason"] == "no-empty-slots"
assert not any(a[0] == "ctrl_left_click" for a in drv0.actions)

# 4. 列表取空（第 2 只后变空白羊皮纸）立即自动停止（list-empty），不空点剩余格子
code2, ev2, drv2, _ = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, blank_card_after=2),
)
assert code2 == 0
assert ev2[-1]["event"] == "completed"
assert ev2[-1]["reason"] == "list-empty"
assert ev2[-1]["withdrawnCount"] == 2
assert drv2.steps == 2, f"卡片变空白羊皮纸后应在点击前直接停止，实际点击 {drv2.steps} 次"

# 5. 不在魔物园导致非空白卡片封印失败：先经无害空格探测确认空手后安全重试 1 次，仍失败报 aborted: seal-unconfirmed（绝不伪报 list-empty）
code3, ev3, drv3, cap3 = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)],
    lambda clk: FakeCapturer(clk, succeed_seals=0, blank_card_after=None),
)
assert code3 == 2
assert ev3[-1]["event"] == "aborted"
assert ev3[-1]["reason"] == "seal-unconfirmed", f"非空白卡封印失败应上报 seal-unconfirmed，实际 {ev3[-1]}"
assert drv3.steps == 2, f"无害探测确认空手后安全重试 1 次应共 2 次 ctrl_left_click，实际 {drv3.steps}"
assert drv3.left_clicks == 2, f"每次卡片未变化应做 1 次无害空格试放探测，实际 left_click={drv3.left_clicks}"
assert cap3.dropped_on_ground == 0, "空手试放不得产生任何掉落"

# 5b. 已取多只后卡片仍非空白但封印失败：严禁伪报 completed: list-empty，必须报 aborted: seal-unconfirmed
code3b, ev3b, drv3b, cap3b = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, blank_card_after=None),
)
assert code3b == 2
assert ev3b[-1]["event"] == "aborted", f"非空白卡片绝不得伪报 completed: {ev3b[-1]}"
assert ev3b[-1]["reason"] == "seal-unconfirmed", f"已取 2 只后非空白卡失败必须报 seal-unconfirmed，实际 {ev3b[-1]}"
assert ev3b[-1]["withdrawnCount"] == 2
assert cap3b.dropped_on_ground == 0

# 5c. 方案 A 名称条快路径：同模型不同名魔物（上部 70% 完全一致，仅底部名称条微变）走 20~80ms 快路径，无需空格试放
code_nm, ev_nm, drv_nm, cap_nm = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3, same_model_diff_name=True, seal_rtt_s=0.02, place_rtt_s=0.02),
)
assert code_nm == 0, f"同模型不同名魔物应走名称条快路径全部取出: {ev_nm}"
assert ev_nm[-1]["reason"] == "inventory-full"
assert ev_nm[-1]["withdrawnCount"] == 3
assert drv_nm.steps == 3 and drv_nm.left_clicks == 3
assert cap_nm.dropped_on_ground == 0
assert ev_nm[-1]["speedProfileSummary"]["p95CopyMs"] <= 40.0, f"应命中快路径低延迟: {ev_nm[-1]}"

# 5d. 方案 A 无害空格试放探测兜底：极端同模型同名魔物（卡片像素完全静态），严禁第二次 Ctrl+左键挤球，试放空背包格真占用确认后零掉落继续
code_probe, ev_probe, drv_probe, cap_probe = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3, static_card_on_seal=True, seal_rtt_s=0.02, place_rtt_s=0.02),
)
assert code_probe == 0, f"无害空格试放兜底应 3/3 全部安全入包: {ev_probe}"
assert ev_probe[-1]["reason"] == "inventory-full"
assert ev_probe[-1]["withdrawnCount"] == 3
assert drv_probe.steps == 3 and drv_probe.left_clicks == 3, f"严禁多点 Ctrl+左键挤球: ctrl={drv_probe.steps}, left={drv_probe.left_clicks}"
assert cap_probe.dropped_on_ground == 0, f"无害空格试放必须零掉落，实际掉落 {cap_probe.dropped_on_ground}"

# 5e. 60fps 单帧边界时序下限 + 真实 AIMD 健康度（低 RTT 收敛不低于 22ms，高 RTT 绝不虚假截断 24ms 加速）
timing_low = bw._build_timing({
    "automation_timing_mode": "auto",
    "operation_delay_ms": 10,
    "fixed_timing": {"modifier_settle_ms": 8, "button_hold_ms": 8, "release_settle_ms": 5},
    "adaptive_profile": {"stableMoveDelayMs": 10.0},
})
assert timing_low["modifier_settle"] >= 0.022
assert timing_low["button_hold"] >= 0.022
assert timing_low["release_settle"] >= 0.020
assert timing_low["adaptive"].min_move_delay_ms == 22.0
assert timing_low["adaptive"].move_delay_ms >= 22.0

code_fast, ev_fast, drv_fast, _ = run_case(
    [(0, r) for r in range(5)] + [(1, r) for r in range(5)],
    lambda clk: FakeCapturer(clk, succeed_seals=10, seal_rtt_s=0.01, place_rtt_s=0.01),
    extra_cfg={"operation_delay_ms": 40},
)
assert code_fast == 0
assert ev_fast[-1]["speedProfileSummary"]["convergedMoveDelayMs"] >= 22.0, "AIMD 绝不可跌破 22ms"
# 验证所有点击脉宽与放包离格等待均稳跨 60fps 单帧界
for act in drv_fast.actions:
    if act[0] == "ctrl_left_click":
        assert act[3]["modifier_settle"] >= 0.022
        assert act[3]["button_hold"] >= 0.022
        assert act[3]["release_settle"] >= 0.020
    elif act[0] == "left_click":
        assert act[3]["hold_seconds"] >= 0.022
        assert act[3]["release_settle"] >= 0.020
# 放包后移回左侧 click_point 的离格等待必须 >= 22ms
post_place_moves = [a for a in drv_fast.actions if a[0] == "move" and a[1] == 139 and a[2] == 306]
assert all(a[3] >= 0.022 for a in post_place_moves), f"所有左侧移动与放包离格等待必须 >= 22ms: {post_place_moves}"

# 高 RTT (80ms) 连续 8 轮成功：严禁因旧 L921 24ms 虚假截断而加速压低 move_delay
code_high_rtt, ev_high_rtt, _, _ = run_case(
    [(0, r) for r in range(5)] + [(1, 0), (1, 1), (1, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=8, seal_rtt_s=0.08, place_rtt_s=0.08),
    extra_cfg={"operation_delay_ms": 40},
)
assert code_high_rtt == 0
sp_high = ev_high_rtt[-1]["speedProfileSummary"]
assert sp_high["p95CopyMs"] >= 75.0, f"AIMD 必须上报真实单步确认耗时而非虚假 24ms 截断: {sp_high}"
assert sp_high["convergedMoveDelayMs"] >= 40.0, f"80ms 高 RTT 下 AIMD 不应减速压低 move_delay: {sp_high}"

# 5f. BestiaryInputDriver.move() 调用 nudge_mouse_hover，键鼠优先 SendInput 并在失败时回退 keybd_event/mouse_event
driver_calls = []
class FakeUser32:
    def __init__(self, send_input_ok=True):
        self.send_input_ok = send_input_ok
    def SetCursorPos(self, x, y):
        driver_calls.append(("SetCursorPos", x, y))
        return 1
    def MapVirtualKeyW(self, vk, _mode):
        return 0x1D
    def SendInput(self, count, _ptr, _size):
        driver_calls.append(("SendInput", int(count), self.send_input_ok))
        return 1 if self.send_input_ok else 0
    def keybd_event(self, vk, scan, flags, _extra):
        driver_calls.append(("keybd_event", int(vk), int(flags)))
    def mouse_event(self, flags, *_args):
        driver_calls.append(("mouse_event", int(flags)))
    def GetAsyncKeyState(self, _vk):
        return 0

bw.is_running = True
nudges = []
real_drv = bw.BestiaryInputDriver(
    foreground_check=lambda: True,
    sleep_fn=lambda _s: None,
    nudge_hover_fn=lambda x, y: nudges.append((x, y)),
)
real_drv._user32 = FakeUser32(send_input_ok=True)
assert real_drv.move(182, 411, 0.022) is True
assert ("SetCursorPos", 182, 411) in driver_calls and nudges == [(182, 411)], f"move 后必须调用 nudge_mouse_hover: {driver_calls}, {nudges}"
assert real_drv.ctrl_left_click() is True
assert sum(1 for c in driver_calls if c[0] == "SendInput") >= 4, f"优先使用 SendInput: {driver_calls}"
assert not any(c[0] in ("keybd_event", "mouse_event") for c in driver_calls)

driver_calls.clear()
real_drv._user32 = FakeUser32(send_input_ok=False)
assert real_drv.ctrl_left_click() is True
assert any(c[0] == "keybd_event" for c in driver_calls), f"SendInput 失败应回退 keybd_event: {driver_calls}"
assert any(c[0] == "mouse_event" for c in driver_calls), f"SendInput 失败应回退 mouse_event: {driver_calls}"

# 5g. Tooltip 污染隔离 + 1 帧残影/蓝框高亮两帧防抖防假阳性 + CNN/启发式真占用确认 + 零跳格
code_tt, ev_tt, drv_tt, cap_tt = run_case(
    [(0, 0), (0, 1)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, tooltip_until_left_move=True, fail_first_place_clicks=1, transient_place_flash_frames=1),
)
assert code_tt == 0, f"Tooltip 与 1 帧残影干扰下必须不跳格且重试入包成功: {ev_tt}"
assert ev_tt[-1]["withdrawnCount"] == 2
assert drv_tt.steps == 2 and drv_tt.left_clicks == 3
assert cap_tt.dropped_on_ground == 0, "1 帧残影绝不可触发假阳性导致持球回点掉地上"

# 蓝框高亮空位（CNN P(empty) >= 0.25）持续闪现且未落包：绝不可假阳性跳过空格
code_bh, ev_bh, drv_bh, cap_bh = run_case(
    [(0, 0), (0, 1)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, never_confirm_place=True, transient_place_flash_frames=10, blue_highlight_only=True),
)
assert code_bh == 2
assert ev_bh[-1]["reason"] == "place-unconfirmed"
assert ev_bh[-1]["withdrawnCount"] == 0
assert drv_bh.steps == 1, f"蓝框高亮假阳性必须被 CNN 真占用拦截，严禁跳过空格点下一只: ctrl={drv_bh.steps}"
assert cap_bh.dropped_on_ground == 0

# 无权重启发式回退（slot_classifier=None）：纯暗空格判 False、亮色魔物球判 True
empty_patch = np.full((36, 36, 3), (10, 10, 10), dtype=np.uint8)
orb_patch = np.full((36, 36, 3), (40, 180, 220), dtype=np.uint8)
assert bw.slot_is_occupied(empty_patch, classifier=None) is False
assert bw.slot_is_occupied(orb_patch, classifier=None) is True

# 5h. 高 RTT 晚到落包（超过首轮 750ms 在 770ms 才落包）：重试补点前真占用复查命中，绝不再点第二次把球吸起
code_late, ev_late, drv_late, cap_late = run_case(
    [(0, 0), (0, 1)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, seal_rtt_s=0.02, place_rtt_s=0.77),
    extra_cfg={"place_confirm_timeout_ms": 750},
)
assert code_late == 0, f"770ms 晚到落包应在补点前复查确认成功: {ev_late}"
assert ev_late[-1]["withdrawnCount"] == 2
assert drv_late.steps == 2 and drv_late.left_clicks == 2, f"晚到落包严禁再发补点把球吸起，实际 left_clicks={drv_late.left_clicks}"
assert cap_late.dropped_on_ground == 0

# 5i. custom 模式等比缩放卡片框/名称框（2K 窗口化 scale≈1.276）+ 启用空白羊皮纸检测（含中心光标遮挡兜底）
gb_2k = {"left": 0, "top": 0, "right": 2560, "bottom": 1378, "width": 2560, "height": 1378}
pt_2k, cb_2k = bw.compute_bestiary_click_point(
    {"click_point_mode": "custom", "custom_click_point": {"x": 182, "y": 411}},
    game_bounds=gb_2k,
)
assert pt_2k == (182, 411)
assert (cb_2k["right"] - cb_2k["left"]) >= 210 and (cb_2k["bottom"] - cb_2k["top"]) >= 235, f"2K custom 模式卡框应随高度等比缩放而非 144x144: {cb_2k}"
nb_2k = bw.bestiary_card_name_box(cb_2k)
assert nb_2k is not None and nb_2k["top"] <= 480 and nb_2k["bottom"] >= 525, f"2K custom 名称框应完整覆盖底部名称条 (y≈480..525): {nb_2k}"

code_custom_empty, ev_custom_empty, drv_custom_empty, _ = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3)],
    lambda clk: FakeCapturer(clk, succeed_seals=2, blank_card_after=2, cursor_overlay_on_blank=True),
    extra_cfg={"click_point_mode": "custom", "custom_click_point": {"x": 182, "y": 411}},
    game_bounds=gb_2k,
)
assert code_custom_empty == 0
assert ev_custom_empty[-1]["event"] == "completed"
assert ev_custom_empty[-1]["reason"] == "list-empty", f"custom 模式空白羊皮纸必须能正常触发 list-empty: {ev_custom_empty[-1]}"
assert ev_custom_empty[-1]["withdrawnCount"] == 2
assert drv_custom_empty.steps == 2

# 5j. 真实 PoE 猎魔笔记截图（bestiary-click-point-example.webp）第 1 列左侧装订暗角空白羊皮纸 vs 真实魔物卡片回归
example_bgr = cv2.imdecode(np.fromfile(${JSON.stringify(bestiaryClickExamplePath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
assert example_bgr is not None and example_bgr.shape[:2] == (320, 460), f"真实示例图加载异常: {None if example_bgr is None else example_bgr.shape}"
# 正例：第 1 列带真实左侧书页装订暗角渐变（gray_std≈22, left mean≈95）的空白羊皮纸及全卡尺寸（含中心光标遮挡）
col1_top_blank = example_bgr[85:107, 35:132]
col1_bot_blank = example_bgr[231:245, 35:132]
col1_left_strip = example_bgr[115:185, 35:46]
col2_blank = example_bgr[240:318, 157:253]
col3_blank = example_bgr[240:318, 278:374]
assert bw.is_blank_parchment_patch(col1_top_blank) is True, "第 1 列上方带装订暗角空白羊皮纸必须判 True"
assert bw._is_uniform_parchment(col1_bot_blank.astype(np.float32)) is True, "第 1 列下方带装订暗角空白羊皮纸必须判 True"
assert bw._is_uniform_parchment(col1_left_strip.astype(np.float32), min_mean=78.0, min_right_mean=78.0) is True, "第 1 列左暗角条带必须判 True"
assert bw.is_blank_parchment_patch(col2_blank) is True, "第 2 列空白羊皮纸必须判 True"
assert bw.is_blank_parchment_patch(col3_blank) is True, "第 3 列空白羊皮纸必须判 True"
col1_full_blank = cv2.resize(example_bgr[85:107, 31:136], (174, 190), interpolation=cv2.INTER_LINEAR)
assert bw.is_blank_parchment_patch(col1_full_blank) is True, "第 1 列整卡尺寸带真实左侧暗角空白羊皮纸必须判 True"
col1_full_blank_cursor = col1_full_blank.copy()
col1_full_blank_cursor[80:110, 72:102] = (20, 20, 20)
assert bw.is_blank_parchment_patch(col1_full_blank_cursor) is True, "第 1 列带真实左侧暗角且中心叠光标的空白羊皮纸必须判 True"

# 反例：真实魔物卡片（整卡与名称框）、纯暗屏与高饱和色块均必须判 False
assert bw.is_blank_parchment_patch(example_bgr[111:228, 31:136]) is False, "真实魔物卡片 1 整卡必须判 False"
assert bw.is_blank_parchment_patch(example_bgr[192:228, 35:132]) is False, "真实魔物卡片 1 名称框必须判 False"
assert bw.is_blank_parchment_patch(example_bgr[111:228, 153:258]) is False, "真实魔物卡片 2 整卡必须判 False"
assert bw.is_blank_parchment_patch(example_bgr[192:228, 157:253]) is False, "真实魔物卡片 2 名称框必须判 False"
assert bw.is_blank_parchment_patch(example_bgr[111:228, 274:379]) is False, "真实魔物卡片 3 整卡必须判 False"
assert bw.is_blank_parchment_patch(np.full((190, 174, 3), (30, 32, 35), dtype=np.uint8)) is False, "纯暗屏必须判 False"
assert bw.is_blank_parchment_patch(np.full((190, 174, 3), (220, 140, 40), dtype=np.uint8)) is False, "高饱和蓝色界面必须判 False"

# 端到端回归：default 模式在第 2 只取完后变为真实第 1 列带暗角空白羊皮纸，必须立刻报 completed: list-empty（零多余点击）
class RealVignetteCapturer(FakeCapturer):
    def _render_card(self, h, w):
        if self.blank_card_after is not None and self.sealed_count >= self.blank_card_after:
            blank = cv2.resize(example_bgr[85:107, 31:136], (w, h), interpolation=cv2.INTER_LINEAR)
            if self.cursor_overlay_on_blank and h >= 64 and w >= 64:
                cy, cx = h // 2, w // 2
                blank[cy - 10:cy + 10, cx - 10:cx + 10] = (20, 20, 20)
            return cv2.cvtColor(blank, cv2.COLOR_BGR2BGRA)
        real_cards = [
            example_bgr[111:228, 31:136],
            example_bgr[111:228, 153:258],
            example_bgr[111:228, 274:379],
        ]
        card = cv2.resize(real_cards[self.card_epoch % len(real_cards)], (w, h), interpolation=cv2.INTER_LINEAR)
        return cv2.cvtColor(card, cv2.COLOR_BGR2BGRA)

code_real_empty, ev_real_empty, drv_real_empty, _ = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3)],
    lambda clk: RealVignetteCapturer(clk, succeed_seals=2, blank_card_after=2, cursor_overlay_on_blank=True),
)
assert code_real_empty == 0, f"真实第 1 列书页暗角取空应正常完成而非误报 seal-unconfirmed: {ev_real_empty}"
assert ev_real_empty[-1]["event"] == "completed"
assert ev_real_empty[-1]["reason"] == "list-empty"
assert ev_real_empty[-1]["withdrawnCount"] == 2
assert drv_real_empty.steps == 2 and drv_real_empty.left_clicks == 2, f"取空后不得多余点击: ctrl={drv_real_empty.steps}, left={drv_real_empty.left_clicks}"

# 6. 运行中游戏失焦：立即停止并在 finally 释放 Ctrl 键
fg_state = [True]
drv4_holder = [None]
def make_drv4(clk, cap):
    d = FakeDriver(clock_fn=clk, capturer=cap)
    drv4_holder[0] = d
    return d
def fg_drops():
    if drv4_holder[0] is not None and drv4_holder[0].steps >= 1:
        fg_state[0] = False
    return fg_state[0]
code4, ev4, drv4, _ = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3),
    drv_factory=make_drv4,
    fg_fn=fg_drops,
)
assert code4 == 2
assert ev4[-1]["reason"] == "game-not-foreground"
assert drv4.released_all is True and drv4.ctrl_held is False

# 7. 点击异常时 finally 仍必须释放 Ctrl 键
drv5_holder = [None]
def make_drv5(clk, cap):
    d = FakeDriver(clock_fn=clk, capturer=cap, ctrl_stuck_error=True)
    drv5_holder[0] = d
    return d
try:
    run_case([(0, 0)], lambda clk: FakeCapturer(clk, succeed_seals=1), drv_factory=make_drv5)
    assert False, "should raise"
except RuntimeError:
    pass
assert drv5_holder[0].released_all is True and drv5_holder[0].ctrl_held is False

# 7b. 启动前右侧道具背包未开启：必须零点击拦截并上报 inventory-not-open
code_closed, ev_closed, drv_closed, _ = run_case(
    [(0, 0), (0, 1)],
    lambda clk: FakeCapturer(clk, succeed_seals=2),
    inv_open_fn=lambda: False,
)
assert code_closed == 2
assert ev_closed[-1]["event"] == "aborted"
assert ev_closed[-1]["reason"] == "inventory-not-open"
assert drv_closed.steps == 0, "未开背包绝不得点击魔物"

# 7c. 执行中途右侧背包关闭：立即停止并释放 Ctrl 键
drv_mid_holder = [None]
def make_drv_mid(clk, cap):
    d = FakeDriver(clock_fn=clk, capturer=cap)
    drv_mid_holder[0] = d
    return d
code_mid, ev_mid, drv_mid, _ = run_case(
    [(0, 0), (0, 1), (0, 2)],
    lambda clk: FakeCapturer(clk, succeed_seals=3),
    drv_factory=make_drv_mid,
    inv_open_fn=lambda: drv_mid_holder[0] is None or drv_mid_holder[0].steps < 1,
)
assert code_mid == 2
assert ev_mid[-1]["reason"] == "inventory-not-open"
assert drv_mid.steps == 1
assert drv_mid.released_all is True and drv_mid.ctrl_held is False

# 7d. P2-5：scan_summary.alignedBounds 必须修正实际放包落点坐标
code_al, ev_al, drv_al, _ = run_case(
    [(0, 0)],
    lambda clk: FakeCapturer(clk, succeed_seals=1),
    collector_summary={"mode": "heuristic", "alignedBounds": [1210, 612, 1810, 862]},
)
assert code_al == 0
move_targets = [a for a in drv_al.actions if a[0] == "move"]
# 放包目标点应落在 (1210 + 25, 612 + 25) = (1235, 637) 而非未对齐的 (1225, 625)
assert (1235, 637) in [(x, y) for _, x, y, *_ in move_targets], f"未消费 alignedBounds: moves={move_targets}"

# 7e. P2-6：左侧负坐标副屏自定义点击点，card_box 按 client_height/1080 等比缩放且不被截断为无效区域
pt_neg, cb_neg = bw.compute_bestiary_click_point(
    {"click_point_mode": "custom", "custom_click_point": {"x": -1200, "y": 400}},
    game_bounds={"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080},
)
assert pt_neg == (-1200, 400), f"负坐标点击点异常: {pt_neg}"
assert cb_neg["left"] < cb_neg["right"] and cb_neg["left"] == -1287 and cb_neg["right"] == -1113, f"负坐标 card_box 异常: {cb_neg}"

# 8. P1-2 & P2-1：真双通道（盾徽 + 12x5 格线）防外观特效页签误判、黑屏/暗色地面拒识、50% 暗化书签拒识
bag.ensure_vision_dependencies()
tpl_bgr = cv2.imdecode(np.fromfile(${JSON.stringify(builtinTemplatePath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
crest_bgr = cv2.imdecode(np.fromfile(${JSON.stringify(builtinInventoryCrestPath)}, dtype=np.uint8), cv2.IMREAD_COLOR)
assert tpl_bgr is not None and tpl_bgr.shape[0] > 50 and tpl_bgr.shape[1] > 40
assert crest_bgr is not None and crest_bgr.shape[0] > 40 and crest_bgr.shape[1] > 80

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
assert matcher.valid is True
matcher.set_game_bounds({"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080})
matcher._capture_color = lambda r: canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()
matcher._capture = lambda r: cv2.cvtColor(canvas[r["top"]:r["bottom"], r["left"]:r["right"]], cv2.COLOR_BGR2GRAY)
ok, score = matcher._match_bestiary_builtin()
assert ok is True and score >= 0.90, f"1080p 模拟帧应高分命中内置兽骨模板: ok={ok}, score={score}"

# P2-1：将橙色书签压暗至 50% 亮度（模拟未选中但仍带暗橙色的书签），必须被亮度门禁拒识
dim_canvas = (canvas.astype(np.float32) * 0.5).astype(np.uint8)
matcher._capture_color = lambda r: dim_canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()
ok_dim, _ = matcher._match_bestiary_builtin()
assert ok_dim is False, "50% 压暗的非选中暗橙色书签必须被亮度门禁拒识"
matcher._capture_color = lambda r: canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()

# 仅开猎魔笔记、右侧未贴盾徽也无格线：bestiaryInventoryMatched 必须为 False
m_no_inv, _ = matcher.check_interface()
assert m_no_inv["bestiaryMatched"] is True
assert m_no_inv["bestiaryInventoryMatched"] is False

# P1-2a：贴上顶部盾徽，但下方填充为「外观特效页签」（无 12x5 格线）——双通道必须拦住，绝不误判背包开启！
cw, ch_c = int(round(crest_bgr.shape[1] * scale_ratio)), int(round(crest_bgr.shape[0] * scale_ratio))
resized_crest = cv2.resize(crest_bgr, (cw, ch_c), interpolation=cv2.INTER_AREA)
crest_x = 1920 - 368
canvas[6:6+ch_c, crest_x:crest_x+cw] = resized_crest
# 在右侧背包区绘制“外观特效页签”风格的深色卡片，没有 12x5 暗沟+亮棱格线
canvas[588:851, 1272:1902] = (18, 16, 15)
m_mtx, _ = matcher.check_interface()
assert m_mtx["bestiaryMatched"] is True
assert m_mtx["bestiaryInventoryMatched"] is False, "仅有顶部盾徽而无 12x5 格线（如外观特效页签）必须被双通道拒识"

# 同时验证执行脚本侧 verify_inventory_panel_open 同样拒识「有盾徽但无 12x5 格线」的外观特效页签
class CanvasCapturer:
    def __init__(self, img): self.img = img
    def grab(self, r):
        crop = self.img[r["top"]:r["top"]+r["height"], r["left"]:r["left"]+r["width"]]
        return cv2.cvtColor(crop, cv2.COLOR_BGR2BGRA)
inv_geom_1080 = {"left": 1272, "top": 588, "right": 1902, "bottom": 851, "width": 630, "height": 263}
gb_1080 = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
assert bw.verify_inventory_panel_open(
    CanvasCapturer(canvas),
    inv_geom_1080,
    game_bounds=gb_1080,
    crest_template_path=${JSON.stringify(builtinInventoryCrestPath)},
) is False, "verify_inventory_panel_open 必须拒识有盾徽但无 12x5 格线的外观特效页签"

# P1-2b：在右侧背包区绘入真实 12x5 格线（含满格彩色装备），双通道均应稳定通过
full_items = [(c, r, (50 + (c * 17) % 180, 60 + (r * 35) % 170, 190 - (c * 11) % 120)) for c in range(12) for r in range(5)]
canvas[588:851, 1272:1902] = make_real_grid_inventory(263, 630, item_slots=full_items)
m_with_inv, s_with_inv = matcher.check_interface()
assert m_with_inv["bestiaryMatched"] is True
assert m_with_inv["bestiaryInventoryMatched"] is True and s_with_inv["bestiaryInventoryScore"] >= 0.90
assert bw.verify_inventory_panel_open(
    CanvasCapturer(canvas),
    inv_geom_1080,
    game_bounds=gb_1080,
    crest_template_path=${JSON.stringify(builtinInventoryCrestPath)},
) is True, "真实盾徽 + 满格 12x5 格线必须通过双通道校验"

# 灰度无橙色书签拒识
gray_canvas = cv2.cvtColor(cv2.cvtColor(canvas, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
matcher._capture_color = lambda r: gray_canvas[r["top"]:r["bottom"], r["left"]:r["right"]].copy()
ok_gray, _ = matcher._match_bestiary_builtin()
assert ok_gray is False, "未选中的无橙色暗色书签必须被色度门禁拒识"

# P1-2c：12x5 背包格线结构严格拒识黑屏、纯暗底、暗色低方差地面、随机噪点
assert bw.is_inventory_grid_lines_present(inv_img) is True
assert bw.is_inventory_grid_lines_present(np.zeros((250, 600, 3), dtype=np.uint8)) is False, "纯黑屏必须判 False"
assert bw.is_inventory_grid_lines_present(np.full((250, 600, 3), 10, dtype=np.uint8)) is False, "单调暗背景必须判 False"
rng = np.random.default_rng(7)
dark_ground = rng.integers(8, 16, size=(250, 600, 3), dtype=np.uint8)
assert bw.is_inventory_grid_lines_present(dark_ground) is False, "暗色随机地面必须判 False"
noisy_scene = rng.integers(0, 255, size=(250, 600, 3), dtype=np.uint8)
assert bw.is_inventory_grid_lines_present(noisy_scene) is False, "随机杂乱场景必须判 False"

# 9. Item 664：drop-all 全部丢地上模式深度回归（按住 Ctrl 连点 / 光标球遮挡防误判 / 微移双帧复核 / 免背包 / 急停 / 移鼠 / 失焦 / 异常释放 Ctrl）
class DropAllDriver:
    def __init__(self, clock_fn, capturer, *, raise_on_click=None, fg_fail_on_click=None):
        self.clock_fn = clock_fn
        self.capturer = capturer
        self.raise_on_click = raise_on_click
        self.fg_fail_on_click = fg_fail_on_click
        self.actions = []
        self.ctrl_held = False
        self.press_ctrl_calls = 0
        self.release_ctrl_calls = 0
        self.released_all = False
        self.left_clicks = 0
        self.clicks_with_ctrl = 0
        self.clicks_outside_card = 0
        self.cursor_pos = (500, 500)

    def move(self, x, y, delay_seconds=0.0):
        self.cursor_pos = (int(x), int(y))
        self.actions.append(("move", int(x), int(y), float(delay_seconds), self.ctrl_held))
        if self.capturer is not None:
            self.capturer.cursor_pos = self.cursor_pos
        return True

    def press_ctrl(self, settle_seconds=0.022):
        self.press_ctrl_calls += 1
        self.ctrl_held = True
        self.actions.append(("press_ctrl", float(settle_seconds)))
        return True

    def release_ctrl(self, settle_seconds=0.020):
        self.release_ctrl_calls += 1
        self.ctrl_held = False
        self.actions.append(("release_ctrl", float(settle_seconds)))

    def left_click(self, hold_seconds=0.022, release_settle=0.020):
        self.left_clicks += 1
        if self.ctrl_held:
            self.clicks_with_ctrl += 1
        if self.capturer is not None and not self.capturer.is_cursor_on_card():
            self.clicks_outside_card += 1
        self.actions.append(("left_click", self.left_clicks, float(hold_seconds), float(release_settle), self.ctrl_held, self.cursor_pos))
        if self.raise_on_click is not None and self.left_clicks >= self.raise_on_click:
            raise RuntimeError("injected-drop-click-error")
        if self.capturer is not None:
            self.capturer.on_drop_click(self.ctrl_held)
        if self.fg_fail_on_click is not None and self.left_clicks >= self.fg_fail_on_click:
            return False
        return True

    def release_all(self):
        self.ctrl_held = False
        self.released_all = True
        self.actions.append(("release_all",))

class DropAllCapturer:
    def __init__(self, card_box, total_beasts=4, *, false_blank_peek_times=0, cursor_orb_blocks_center=True):
        self.card_box = dict(card_box)
        self.total_beasts = int(total_beasts)
        self.false_blank_peek_times = int(false_blank_peek_times)
        self.cursor_orb_blocks_center = bool(cursor_orb_blocks_center)
        self.cursor_pos = (500, 500)
        self.clicks_received = 0
        self.orb_on_cursor = False
        self.dropped_to_ground = 0
        self.peek_grabs = 0
        self.false_blank_triggered = 0

    def is_cursor_on_card(self):
        x, y = self.cursor_pos
        return (
            self.card_box["left"] <= x <= self.card_box["right"]
            and self.card_box["top"] <= y <= self.card_box["bottom"]
        )

    def on_drop_click(self, ctrl_held):
        assert ctrl_held is True, "全部丢弃每次点击都必须在 Ctrl 按住状态下执行"
        self.clicks_received += 1
        if self.orb_on_cursor:
            self.dropped_to_ground += 1
        if self.clicks_received <= self.total_beasts:
            self.orb_on_cursor = True
        else:
            self.orb_on_cursor = False

    def grab(self, monitor):
        h, w = int(monitor["height"]), int(monitor["width"])
        on_card = self.is_cursor_on_card()
        # 模拟 RTT 波动：第 2 次点击后首帧在卡上疑似空白，但微移复核时下一只魔物补位出来（非空）
        if (
            self.false_blank_peek_times > 0
            and self.clicks_received == 2
            and self.false_blank_triggered < self.false_blank_peek_times
        ):
            if on_card:
                blank = np.full((h, w, 4), (156, 170, 180, 255), dtype=np.uint8)
                cy, cx = h // 2, w // 2
                blank[cy - 24:cy + 24, cx - 24:cx + 24] = (30, 35, 45, 255)
                return blank
            self.peek_grabs += 1
            self.false_blank_triggered += 1
            # 移出后整卡显示真实魔物（中心深色 + 名称条文字），证明只是 RTT 波动
            patch = np.full((h, w, 4), (42, 54, 68, 255), dtype=np.uint8)
            patch[::3, ::3] = (180, 140, 65, 255)
            return patch

        if self.clicks_received >= self.total_beasts:
            # 列表已空：裸羊皮纸底色
            blank = np.full((h, w, 4), (156, 170, 180, 255), dtype=np.uint8)
            if on_card and self.cursor_orb_blocks_center and self.orb_on_cursor:
                # 关键：光标上正粘着最后一只魔物球，大面积遮挡卡片中心！
                # 这会使整卡 _is_uniform_parchment 为 False，验证不能靠裸判整卡而必须靠边缘疑似+微移双帧复核！
                cy, cx = h // 2, w // 2
                blank[cy - 28:cy + 28, cx - 28:cx + 28] = (25, 20, 180, 255)
            elif not on_card:
                self.peek_grabs += 1
            return blank

        # 有魔物时的正常卡片（带底部深色名称条与复杂画面）
        patch = np.full((h, w, 4), (40, 52, 66, 255), dtype=np.uint8)
        patch[::2, ::2] = (190, 150, 70, 255)
        ny0 = int(round(h * 0.72))
        patch[ny0:h - 2, int(w * 0.05):int(w * 0.95)] = (22, 24, 30, 255)
        return patch

    def close(self):
        pass

def run_drop_all_case(
    total_beasts=4,
    *,
    extra_cfg=None,
    fg_fn=lambda: True,
    emergency_fn=None,
    cursor_override=None,
    raise_on_click=None,
    fg_fail_on_click=None,
    false_blank_peek_times=0,
    game_bounds=None,
):
    events = []
    orig_emit = bw.emit
    bw.emit = lambda ev, **p: events.append({"event": ev, **p})
    bw.is_running = True
    bw.stop_reason = ""
    t = [0.0]
    def fake_sleep(sec): t[0] += max(0.01, float(sec))
    def fake_clock(): return t[0]
    gb = game_bounds or {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
    c = {
        "mode": "drop-all",
        "click_point_mode": "default",
        "operation_delay_ms": 20,
        "drop_empty_recheck_ms": 60,
        **(extra_cfg or {}),
    }
    _, card_box = bw.compute_bestiary_click_point(c, game_bounds=gb)
    cap = DropAllCapturer(card_box, total_beasts=total_beasts, false_blank_peek_times=false_blank_peek_times)
    drv = DropAllDriver(fake_clock, cap, raise_on_click=raise_on_click, fg_fail_on_click=fg_fail_on_click)
    def read_cur():
        if cursor_override is not None:
            over = cursor_override(drv)
            if over is not None:
                return over
        return drv.cursor_pos
    try:
        code = bw.run_bestiary_withdraw(
            c,
            driver=drv,
            capturer=cap,
            foreground_check=fg_fn,
            cursor_getter=read_cur,
            emergency_stop_check=emergency_fn or (lambda: False),
            game_bounds=gb,
            sleep_fn=fake_sleep,
            clock_fn=fake_clock,
        )
        return code, events, drv, cap
    finally:
        bw.emit = orig_emit

# 9a. 核心全流程：无背包配置、按住 Ctrl 持续左键、光标粘着最后 1 只魔物球遮挡中心时边缘触发微移双帧复核、停机释放 Ctrl 且最后 1 只保留在鼠标上
code_d1, ev_d1, drv_d1, cap_d1 = run_drop_all_case(total_beasts=4)
assert code_d1 == 0, f"drop-all 应成功清空停机: code={code_d1}, ev={ev_d1}"
assert ev_d1[-1]["event"] == "completed"
assert ev_d1[-1]["mode"] == "drop-all"
assert ev_d1[-1]["reason"] == "list-empty-drop-all"
assert ev_d1[-1]["droppedCount"] == 4 and ev_d1[-1]["withdrawnCount"] == 4
assert drv_d1.press_ctrl_calls == 1, f"Ctrl 应全程按住仅 press 1 次，实际 {drv_d1.press_ctrl_calls}"
assert drv_d1.left_clicks == 4 and drv_d1.clicks_with_ctrl == 4
assert drv_d1.clicks_outside_card == 0, "微移复核期间严禁点击！"
assert cap_d1.orb_on_cursor is True and cap_d1.dropped_to_ground == 3, "最后 1 只魔物应完好保留在鼠标上由用户手动丢弃"
assert cap_d1.peek_grabs >= 2, f"疑似为空时必须微移出卡片做双帧复核，实际 peek_grabs={cap_d1.peek_grabs}"
assert drv_d1.released_all is True and drv_d1.ctrl_held is False, "完成退出必须 100% 释放 Ctrl"
# 校验微移点在左栏安全区内且在按住 Ctrl 状态下微移，且所有点击脉宽 >= 22ms / 20ms
peek_moves = [a for a in drv_d1.actions if a[0] == "move" and (a[1] != 139 or a[2] != 306)]
assert len(peek_moves) >= 1 and peek_moves[0][4] is True, f"微移复核必须在保持 Ctrl 按住状态下执行: {peek_moves}"
assert 20 <= peek_moves[0][1] <= 580 and 96 <= peek_moves[0][2] <= 860, f"微移点必须在左栏安全区内: {peek_moves[0]}"
for act in drv_d1.actions:
    if act[0] == "left_click":
        assert act[2] >= 0.022 and act[3] >= 0.020, f"drop-all 点击脉宽必须跨 60fps 帧界: {act}"

# 9b. RTT 波动伪空恢复：微移复核发现非空后不松 Ctrl 移回继续丢弃直到真正清空
code_d2, ev_d2, drv_d2, cap_d2 = run_drop_all_case(total_beasts=4, false_blank_peek_times=1)
assert code_d2 == 0 and ev_d2[-1]["reason"] == "list-empty-drop-all"
assert ev_d2[-1]["droppedCount"] == 4
assert drv_d2.press_ctrl_calls == 1 and drv_d2.clicks_outside_card == 0
assert drv_d2.released_all is True and drv_d2.ctrl_held is False

# 9c. custom 执行坐标共用 + 无背包配置
code_d3, ev_d3, drv_d3, cap_d3 = run_drop_all_case(
    total_beasts=3,
    extra_cfg={"click_point_mode": "custom", "custom_click_point": {"x": 200, "y": 350}},
)
assert code_d3 == 0 and ev_d3[-1]["reason"] == "list-empty-drop-all" and ev_d3[-1]["droppedCount"] == 3
assert any(a[0] == "move" and a[1] == 200 and a[2] == 350 for a in drv_d3.actions)
assert drv_d3.released_all is True and drv_d3.ctrl_held is False

# 9d. 急停（Alt+2 / emergency_stop_check）立即中止并 100% 释放 Ctrl
code_d4, ev_d4, drv_d4, _ = run_drop_all_case(
    total_beasts=20,
    emergency_fn=lambda: False,
)
# 上面验证全量；下面注入第 2 次点击后触发 Alt+2 急停
em_clicks = [0]
def em_trigger():
    return em_clicks[0] >= 2
events_em = []
orig_emit_em = bw.emit
bw.emit = lambda ev, **p: (events_em.append({"event": ev, **p}), em_clicks.__setitem__(0, p.get("droppedCount", em_clicks[0])))
bw.is_running = True
bw.stop_reason = ""
gb_em = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
_, cb_em = bw.compute_bestiary_click_point({"click_point_mode": "default"}, game_bounds=gb_em)
cap_em = DropAllCapturer(cb_em, total_beasts=20)
drv_em = DropAllDriver(lambda: 0.0, cap_em)
try:
    t_em = [0.0]
    code_em = bw.run_bestiary_withdraw(
        {"mode": "drop-all", "operation_delay_ms": 20},
        driver=drv_em,
        capturer=cap_em,
        foreground_check=lambda: True,
        cursor_getter=lambda: drv_em.cursor_pos,
        emergency_stop_check=em_trigger,
        game_bounds=gb_em,
        sleep_fn=lambda s: t_em.__setitem__(0, t_em[0] + max(0.01, float(s))),
        clock_fn=lambda: t_em[0],
    )
finally:
    bw.emit = orig_emit_em
assert code_em == 2 and events_em[-1]["event"] == "aborted" and events_em[-1]["reason"] == "shortcut"
assert drv_em.left_clicks == 2 and drv_em.released_all is True and drv_em.ctrl_held is False

# 同时验证 BestiaryInputDriver.is_emergency_hotkey_pressed 在按着 Ctrl 时仍能命中 Alt+2
class FakeAlt2User32:
    def GetAsyncKeyState(self, vk):
        # 模拟 Ctrl + Alt + 2 同时按下
        if vk in (bw.VK_LCONTROL, bw.VK_CONTROL, bw.VK_MENU, bw.VK_LMENU, 0x32):
            return -32768
        return 0
em_drv = bw.BestiaryInputDriver(foreground_check=lambda: True, sleep_fn=lambda _s: None)
em_drv._user32 = FakeAlt2User32()
assert em_drv.is_emergency_hotkey_pressed(bw._resolve_emergency_stop_combos({})) is True

# 9e. 移鼠中止：用户手动移开鼠标后立即停机并释放 Ctrl（程序微移绝不误报）
code_mm, ev_mm, drv_mm, _ = run_drop_all_case(
    total_beasts=20,
    cursor_override=lambda d: (d.cursor_pos[0] + 65, d.cursor_pos[1]) if d.left_clicks >= 2 else None,
)
assert code_mm == 2 and ev_mm[-1]["event"] == "aborted" and ev_mm[-1]["reason"] == "mouse-moved"
assert drv_mm.left_clicks == 2 and drv_mm.released_all is True and drv_mm.ctrl_held is False

# 9f. 失焦中止 & 点击异常：两种路径下 100% 释放 Ctrl
code_fg, ev_fg, drv_fg, _ = run_drop_all_case(total_beasts=10, fg_fail_on_click=2)
assert code_fg == 2 and ev_fg[-1]["event"] == "aborted" and drv_fg.released_all is True and drv_fg.ctrl_held is False

exc_caught = False
drv_exc_holder = [None]
try:
    bw.is_running = True
    bw.stop_reason = ""
    gb_ex = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
    _, cb_ex = bw.compute_bestiary_click_point({"click_point_mode": "default"}, game_bounds=gb_ex)
    cap_ex = DropAllCapturer(cb_ex, total_beasts=10)
    drv_ex = DropAllDriver(lambda: 0.0, cap_ex, raise_on_click=2)
    drv_exc_holder[0] = drv_ex
    t_ex = [0.0]
    bw.run_bestiary_withdraw(
        {"mode": "drop-all", "operation_delay_ms": 20},
        driver=drv_ex,
        capturer=cap_ex,
        foreground_check=lambda: True,
        cursor_getter=lambda: drv_ex.cursor_pos,
        emergency_stop_check=lambda: False,
        game_bounds=gb_ex,
        sleep_fn=lambda s: t_ex.__setitem__(0, t_ex[0] + max(0.01, float(s))),
        clock_fn=lambda: t_ex[0],
    )
except RuntimeError:
    exc_caught = True
assert exc_caught is True and drv_exc_holder[0].released_all is True and drv_exc_holder[0].ctrl_held is False

# 9g. 初始即为空列表：零点击、零按 Ctrl，直接上报 drop-failed-or-empty
code_empty0, ev_empty0, drv_empty0, _ = run_drop_all_case(total_beasts=0)
assert code_empty0 == 2 and ev_empty0[-1]["event"] == "aborted" and ev_empty0[-1]["reason"] == "drop-failed-or-empty"
assert drv_empty0.left_clicks == 0 and drv_empty0.press_ctrl_calls == 0 and drv_empty0.released_all is True

# 9h. 真实 PoE 猎魔笔记第 1 列左暗角空白羊皮纸 + 真实魔物卡片 + 纹理魔物球遮挡：drop-all 端到端零多余点击清空停机
orb_tex = cv2.resize(example_bgr[125:185, 55:115], (48, 48))
col1_vignette_orb = col1_full_blank.copy()
col1_vignette_orb[71:119, 63:111] = orb_tex
assert bw.is_card_perimeter_suspect_blank(col1_vignette_orb) is True, "第 1 列真实暗角空白羊皮纸+中心魔物球应判疑似空白"
assert bw.is_full_card_blank_parchment(col1_vignette_orb) is False, "中心被真实纹理魔物球遮挡时整卡复核必须判 False（强制微移复核）"
col1_vignette_high_orb = col1_full_blank.copy()
col1_vignette_high_orb[10:58, 63:111] = orb_tex
assert bw.is_card_perimeter_suspect_blank(col1_vignette_high_orb) is True, "第 1 列真实暗角+偏上魔物球应由左右侧条带（含左暗角放宽）命中疑似空白"
real_card1_orb = cv2.resize(example_bgr[111:228, 31:136], (174, 190), interpolation=cv2.INTER_LINEAR)
real_card1_orb[71:119, 63:111] = orb_tex
assert bw.is_card_perimeter_suspect_blank(real_card1_orb) is False, "真实魔物卡片 1 叠魔物球不得误判疑似空白"

class RealVignetteDropAllCapturer(DropAllCapturer):
    def grab(self, monitor):
        h, w = int(monitor["height"]), int(monitor["width"])
        on_card = self.is_cursor_on_card()
        if self.clicks_received >= self.total_beasts:
            blank = cv2.resize(example_bgr[85:107, 31:136], (w, h), interpolation=cv2.INTER_LINEAR)
            if on_card and self.cursor_orb_blocks_center and self.orb_on_cursor:
                cy, cx = h // 2, w // 2
                oh, ow = min(48, h // 2), min(48, w // 2)
                blank[cy - oh // 2:cy - oh // 2 + oh, cx - ow // 2:cx - ow // 2 + ow] = cv2.resize(orb_tex, (ow, oh))
            elif not on_card:
                self.peek_grabs += 1
            return cv2.cvtColor(blank, cv2.COLOR_BGR2BGRA)
        real_cards = [
            example_bgr[111:228, 31:136],
            example_bgr[111:228, 153:258],
            example_bgr[111:228, 274:379],
        ]
        card = cv2.resize(real_cards[self.clicks_received % len(real_cards)], (w, h), interpolation=cv2.INTER_LINEAR)
        if on_card and self.orb_on_cursor:
            cy, cx = h // 2, w // 2
            oh, ow = min(48, h // 2), min(48, w // 2)
            card[cy - oh // 2:cy - oh // 2 + oh, cx - ow // 2:cx - ow // 2 + ow] = cv2.resize(orb_tex, (ow, oh))
        return cv2.cvtColor(card, cv2.COLOR_BGR2BGRA)

events_rv = []
orig_emit_rv = bw.emit
bw.emit = lambda ev, **p: events_rv.append({"event": ev, **p})
bw.is_running = True
bw.stop_reason = ""
gb_rv = {"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080}
_, cb_rv = bw.compute_bestiary_click_point({"click_point_mode": "default"}, game_bounds=gb_rv)
cap_rv = RealVignetteDropAllCapturer(cb_rv, total_beasts=3)
drv_rv = DropAllDriver(lambda: 0.0, cap_rv)
try:
    t_rv = [0.0]
    code_rv = bw.run_bestiary_withdraw(
        {"mode": "drop-all", "operation_delay_ms": 20, "drop_empty_recheck_ms": 60},
        driver=drv_rv,
        capturer=cap_rv,
        foreground_check=lambda: True,
        cursor_getter=lambda: drv_rv.cursor_pos,
        emergency_stop_check=lambda: False,
        game_bounds=gb_rv,
        sleep_fn=lambda s: t_rv.__setitem__(0, t_rv[0] + max(0.01, float(s))),
        clock_fn=lambda: t_rv[0],
    )
finally:
    bw.emit = orig_emit_rv
assert code_rv == 0 and events_rv[-1]["event"] == "completed" and events_rv[-1]["reason"] == "list-empty-drop-all"
assert events_rv[-1]["droppedCount"] == 3 and drv_rv.left_clicks == 3 and drv_rv.clicks_outside_card == 0
assert cap_rv.orb_on_cursor is True and cap_rv.dropped_to_ground == 2 and cap_rv.peek_grabs >= 2
assert drv_rv.press_ctrl_calls == 1 and drv_rv.released_all is True and drv_rv.ctrl_held is False

print("PYTHON_BESTIARY_CHECKS_OK")
`
  const result = spawnSync(runtimePython, ['-'], {
    cwd: projectRoot,
    input: pyCode,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, `Python tests failed:\nERROR:\n${result.error}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`)
  assert.match(result.stdout, /PYTHON_BESTIARY_CHECKS_OK/)
})
