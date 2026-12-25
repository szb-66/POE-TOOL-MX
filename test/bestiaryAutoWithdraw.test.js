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
import {
  BESTIARY_REQUIRED_PYTHON_MODULES,
  BestiaryWithdrawManager
} from '../electron/modules/bestiary/manager.js'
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
  assert.match(formatBestiaryStopReason('bestiary-not-open'), /猎魔笔记/)
  assert.match(formatBestiaryStopReason('place-unconfirmed'), /粘球|落稳/)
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

  // 悬浮按钮严格遵循无快捷键提示、无底部状态条、悬停显抓手与简洁状态文案规范
  assert.match(overlayView, /取出魔物/)
  assert.match(overlayView, /取出中/)
  assert.match(overlayView, /poe-overlay-btn/)
  assert.match(overlayView, /drag-handle/)
  assert.match(overlayView, /is-visible/)
  assert.match(overlayView, /gap:\s*4px/)
  assert.doesNotMatch(overlayView, /Alt\+3|紧急停止|status-bar|status-strip|--overlay-space-1/)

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

  function createManagerHarness({ activateImpl, resolvePyImpl, initialDetection } = {}) {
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
      isPackaged: false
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

# 通用 FakeDriver 与支持 RTT 模拟、卡片切换与防粘球验证的 FakeCapturer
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
        self.actions.append(("move", x, y))
        return True

    def ctrl_left_click(self, **kw):
        self.steps += 1
        self.ctrl_held = True
        self.actions.append(("ctrl_left_click", self.steps, round(self.clock_fn(), 4)))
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
        self.actions.append(("left_click", self.left_clicks, round(self.clock_fn(), 4)))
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
    ):
        self.clock_fn = clock_fn
        self.succeed_seals = succeed_seals
        self.blank_card_after = blank_card_after
        self.seal_rtt_s = float(seal_rtt_s)
        self.place_rtt_s = float(place_rtt_s)
        self.fail_first_place_clicks = int(fail_first_place_clicks)
        self.never_confirm_place = bool(never_confirm_place)
        self.card_epoch = 0
        self.pending_seal_ready_at = None
        self.sealed_count = 0
        self.left_click_count = 0
        self.pending_places = {}  # (cx, cy) -> ready_at
        self.placed_centers = set()

    def on_ctrl_click(self, now):
        if self.sealed_count < self.succeed_seals:
            self.pending_seal_ready_at = now + self.seal_rtt_s

    def on_left_click(self, now, pos):
        self.left_click_count += 1
        if self.never_confirm_place:
            return
        if self.left_click_count <= self.fail_first_place_clicks:
            return
        self.pending_places[pos] = now + self.place_rtt_s

    def _advance(self):
        now = self.clock_fn()
        if self.pending_seal_ready_at is not None and now >= self.pending_seal_ready_at:
            self.pending_seal_ready_at = None
            self.sealed_count += 1
            self.card_epoch += 1
        for pos, ready_at in list(self.pending_places.items()):
            if now >= ready_at:
                self.placed_centers.add(pos)
                self.pending_places.pop(pos, None)

    def _render_card(self, h, w):
        if self.blank_card_after is not None and self.sealed_count >= self.blank_card_after:
            return np.full((h, w, 4), (150, 165, 175, 255), dtype=np.uint8)
        # 每次封印后卡片列表上移，渲染不同主色纹理以确保 card_frame_changed 明显触发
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
        # 背包格中心
        cx = monitor["left"] + monitor["width"] // 2
        cy = monitor["top"] + monitor["height"] // 2
        for px, py in self.placed_centers:
            if abs(px - cx) <= 25 and abs(py - cy) <= 25:
                return np.full((monitor["height"], monitor["width"], 4), (40, 180, 220, 255), dtype=np.uint8)
        return np.full((monitor["height"], monitor["width"], 4), (10, 10, 10, 255), dtype=np.uint8)

    def close(self):
        pass

def run_case(slots, cap_factory, drv_factory=None, fg_fn=lambda: True, inv_open_fn=lambda: True, extra_cfg=None, collector_summary=None):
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
            game_bounds={"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080},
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

# 5. 不在魔物园导致封印失败（连续未确认吸附）立即中止（seal-failed-or-empty），绝不空点背包
code3, ev3, drv3, _ = run_case(
    [(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)],
    lambda clk: FakeCapturer(clk, succeed_seals=0, blank_card_after=None),
)
assert code3 == 2
assert ev3[-1]["event"] == "aborted"
assert ev3[-1]["reason"] == "seal-failed-or-empty"
assert drv3.steps == 2, f"连续 2 次封印未变化应立即停机，实际点击 {drv3.steps} 次"
assert drv3.left_clicks == 0, f"卡片未变化时绝不可空点背包，实际 left_click={drv3.left_clicks}"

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
assert (1235, 637) in [(x, y) for _, x, y in move_targets], f"未消费 alignedBounds: moves={move_targets}"

# 7e. P2-6：左侧负坐标副屏自定义点击点，card_box 不得被截断为无效区域
pt_neg, cb_neg = bw.compute_bestiary_click_point(
    {"click_point_mode": "custom", "custom_click_point": {"x": -1200, "y": 400}},
    game_bounds={"left": 0, "top": 0, "right": 1920, "bottom": 1080, "width": 1920, "height": 1080},
)
assert pt_neg == (-1200, 400), f"负坐标点击点异常: {pt_neg}"
assert cb_neg["left"] < cb_neg["right"] and cb_neg["left"] == -1272 and cb_neg["right"] == -1128, f"负坐标 card_box 异常: {cb_neg}"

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

print("PYTHON_BESTIARY_CHECKS_OK")
`
  const result = spawnSync(runtimePython, ['-c', pyCode], {
    cwd: projectRoot,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, `Python tests failed:\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`)
  assert.match(result.stdout, /PYTHON_BESTIARY_CHECKS_OK/)
})
