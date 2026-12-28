import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as Vue from 'vue'
import { parse as parseSfc, compileScript, compileTemplate } from '@vue/compiler-sfc'

import {
  POE_HUD_FAUSTUS_INFO_ICON,
  POE_HUD_FAUSTUS_LOG_ICON,
  POE_HUD_FAUSTUS_OVERLAY_BOX,
  POE_HUD_REFERENCE_HEIGHT,
  estimateFaustusInfoIconRegion,
  estimateFaustusLogIconRegion,
  estimateFaustusOverlayAnchor
} from '../shared/poeHudGeometry.js'
import {
  FAUSTUS_OVERLAY_STORAGE_KEY,
  createDefaultFaustusOverlaySettings,
  createFaustusOverlaySettingsRepository,
  hasCustomFaustusMerchantTemplate,
  normalizeFaustusOverlaySettings,
  validateFaustusOverlayDetection,
  validateFaustusOverlayRunReadiness
} from '../shared/faustusOverlayConfig.js'
import {
  FAUSTUS_OVERLAY_HANDLE_INSET,
  FAUSTUS_OVERLAY_RIGHT_PADDING,
  FAUSTUS_OVERLAY_SIZE,
  FaustusRepriceOverlay,
  getDefaultFaustusOverlayBounds,
  getFaustusOverlayBounds,
  normalizeFaustusOverlaySize
} from '../electron/modules/faustus/overlay.js'
import {
  FaustusManager,
  resolveFaustusBuiltinInfoTemplatePath,
  resolveFaustusBuiltinLogTemplatePath
} from '../electron/modules/faustus/manager.js'
import {
  RECOGNITION_FEEDBACK_CHANNEL,
  RecognitionFeedbackOverlayManager
} from '../electron/modules/window/recognitionFeedbackOverlay.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bagScriptPath = path.join(projectRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const builtinInfoTemplatePath = path.join(projectRoot, 'src/assets/images/faustus-merchant-info-template.png')
const builtinLogTemplatePath = path.join(projectRoot, 'src/assets/images/faustus-merchant-log-template.png')
const stashTitleExamplePath = path.join(projectRoot, 'src/assets/images/title-calibration/stash-title-example.webp')

const readRepo = (rel) => readFileSync(path.join(projectRoot, rel), 'utf8')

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

function validPricingConfig() {
  return {
    version: 2,
    chaosPerDivine: '200',
    autoWithdraw: { enabled: false, rules: [] },
    maxPrice: { value: '', currency: 'divine' },
    bands: [{ id: 'b1', start: '10', rangeCurrency: 'chaos', retainPercent: '90', outputCurrency: 'chaos' }],
    gridCalibration: { left: 16, top: 158, right: 648, bottom: 790, displayId: 'display-1', scaleFactor: 1 }
  }
}

function createMockCommandLine() {
  const switches = new Set()
  return {
    switches,
    hasSwitch: key => switches.has(key),
    appendSwitch: key => switches.add(key),
    removeSwitch: key => switches.delete(key)
  }
}

function childProcess() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = signal => {
    child.killed = true
    child.signalCode = signal
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0, signal))
    return true
  }
  return child
}

test('浮士德浮窗配置默认值、持久化与前置检测/执行就绪校验', () => {
  const defaults = createDefaultFaustusOverlaySettings()
  assert.deepEqual(defaults, { enabled: false, detectionMode: 'default' })

  const normalized = normalizeFaustusOverlaySettings({ enabled: 1, detectionMode: 'invalid-mode' })
  assert.deepEqual(normalized, { enabled: true, detectionMode: 'default' })

  const disk = new Map()
  const storage = {
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, String(value))
  }
  const repo = createFaustusOverlaySettingsRepository(storage)
  assert.deepEqual(repo.load(), { enabled: false, detectionMode: 'default' })
  repo.save({ enabled: true, detectionMode: 'custom' })
  assert.ok(disk.has(FAUSTUS_OVERLAY_STORAGE_KEY))
  assert.deepEqual(repo.load(), { enabled: true, detectionMode: 'custom' })

  // 损毁 JSON 回退默认值
  disk.set(FAUSTUS_OVERLAY_STORAGE_KEY, '{broken')
  assert.deepEqual(repo.load(), { enabled: false, detectionMode: 'default' })

  // 检测配置校验：默认模式零额外配置即就绪；自定义模式缺少模板时拦截
  assert.equal(validateFaustusOverlayDetection({ overlaySettings: { enabled: true, detectionMode: 'default' } }).ready, true)
  assert.equal(hasCustomFaustusMerchantTemplate({}), false)
  const missingCustom = validateFaustusOverlayDetection({
    overlaySettings: { enabled: true, detectionMode: 'custom' },
    templates: {}
  })
  assert.equal(missingCustom.ready, false)
  assert.equal(missingCustom.configurationIssueId, 'template.faustus-merchant-title')

  const validCustom = validateFaustusOverlayDetection({
    overlaySettings: { enabled: true, detectionMode: 'custom' },
    templates: {
      faustusMerchantTitle: 'C:/templates/faustus_merchant_title.png',
      faustusMerchantRegion: { left: 220, top: 50, right: 440, bottom: 90 }
    }
  })
  assert.equal(validCustom.ready, true)

  // 运行就绪校验：无配置、无网格校准、无效价格规则均拦截并给明确原因
  assert.equal(validateFaustusOverlayRunReadiness(null).ready, false)
  const noGrid = validateFaustusOverlayRunReadiness({ ...validPricingConfig(), gridCalibration: null })
  assert.equal(noGrid.ready, false)
  assert.match(noGrid.reason, /网格/)
  const badRatio = validateFaustusOverlayRunReadiness({ ...validPricingConfig(), chaosPerDivine: '' })
  assert.equal(badRatio.ready, false)
  assert.match(badRatio.reason, /神圣石/)
  assert.equal(validateFaustusOverlayRunReadiness(validPricingConfig()).ready, true)
})

test('浮士德 HUD 归一化几何与按钮默认位适配 1080p / 2K / 4K / 21:9 超宽屏 / 多 DPI / 切屏重钳制', () => {
  const rect1080 = { left: 0, top: 0, width: 1920, height: 1080 }
  const rect2k = { left: 0, top: 0, width: 2560, height: 1440 }
  const rect4k = { left: 0, top: 0, width: 3840, height: 2160 }
  const rectUltrawide = { left: 0, top: 0, width: 3440, height: 1440 }
  const rectRefShot = { left: 0, top: 21, width: 2000, height: 1060 }

  // 1080p 基准值
  const info1080 = estimateFaustusInfoIconRegion(rect1080)
  assert.equal(info1080.left, POE_HUD_FAUSTUS_INFO_ICON.left)
  assert.equal(info1080.top, POE_HUD_FAUSTUS_INFO_ICON.top)
  const log1080 = estimateFaustusLogIconRegion(rect1080)
  assert.equal(log1080.left, POE_HUD_FAUSTUS_LOG_ICON.left)
  assert.equal(log1080.top, POE_HUD_FAUSTUS_LOG_ICON.top)
  const anchor1080 = estimateFaustusOverlayAnchor(rect1080)
  assert.equal(anchor1080.centerX, Math.round(POE_HUD_FAUSTUS_OVERLAY_BOX.centerX))
  assert.equal(anchor1080.centerY, Math.round(POE_HUD_FAUSTUS_OVERLAY_BOX.centerY))

  // 21:9 超宽屏与 2K 同高度时，左侧面板左锚定，识别区与按钮锚点完全一致
  assert.deepEqual(estimateFaustusInfoIconRegion(rect2k), estimateFaustusInfoIconRegion(rectUltrawide))
  assert.deepEqual(estimateFaustusLogIconRegion(rect2k), estimateFaustusLogIconRegion(rectUltrawide))
  assert.deepEqual(estimateFaustusOverlayAnchor(rect2k), estimateFaustusOverlayAnchor(rectUltrawide))

  // 与实机参考截图 (client_top=21, client_h=1060) 图 2 红框中心 (553, 844.5) 误差 <= 2px
  const anchorRef = estimateFaustusOverlayAnchor(rectRefShot)
  assert.ok(Math.abs(anchorRef.centerX - 553) <= 2, `ref centerX=${anchorRef.centerX}`)
  assert.ok(Math.abs(anchorRef.centerY - 845) <= 2, `ref centerY=${anchorRef.centerY}`)

  // 多分辨率 + DPI 默认按钮位置均位于游戏可视区内，且按钮本体中心精准对齐红框中心
  const scenarios = [
    {
      name: '1080p @ 100%',
      game: rect1080,
      scale: 1,
      displays: [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
    },
    {
      name: '2K @ 125%',
      game: rect2k,
      scale: 1.25,
      displays: [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 2048, height: 1152 }, workArea: { x: 0, y: 0, width: 2048, height: 1112 } }]
    },
    {
      name: '4K @ 150%',
      game: rect4k,
      scale: 1.5,
      displays: [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, workArea: { x: 0, y: 0, width: 2560, height: 1400 } }]
    },
    {
      name: '21:9 3440×1440 @ 100%',
      game: rectUltrawide,
      scale: 1,
      displays: [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 3440, height: 1440 }, workArea: { x: 0, y: 0, width: 3440, height: 1400 } }]
    }
  ]

  for (const s of scenarios) {
    const coordApi = {
      screenToDipRect: (_win, r) => ({
        x: Math.round(r.x / s.scale),
        y: Math.round(r.y / s.scale),
        width: Math.round(r.width / s.scale),
        height: Math.round(r.height / s.scale)
      })
    }
    const bounds = getDefaultFaustusOverlayBounds(s.displays, FAUSTUS_OVERLAY_SIZE, {
      gameBounds: s.game,
      coordinateApi: coordApi
    })
    const dipH = Math.round(s.game.height / s.scale)
    const hudScale = dipH / POE_HUD_REFERENCE_HEIGHT
    const bodyWidth = FAUSTUS_OVERLAY_SIZE.width - FAUSTUS_OVERLAY_HANDLE_INSET - FAUSTUS_OVERLAY_RIGHT_PADDING
    const bodyCenterX = bounds.x + FAUSTUS_OVERLAY_HANDLE_INSET + bodyWidth / 2
    const bodyCenterY = bounds.y + bounds.height / 2
    assert.ok(Math.abs(bodyCenterX - POE_HUD_FAUSTUS_OVERLAY_BOX.centerX * hudScale) <= 2, `${s.name} centerX 偏差过大`)
    assert.ok(Math.abs(bodyCenterY - POE_HUD_FAUSTUS_OVERLAY_BOX.centerY * hudScale) <= 2, `${s.name} centerY 偏差过大`)
    assert.ok(bounds.x >= 0 && bounds.y >= 0, `${s.name} 不应出屏`)
  }

  // 切换显示器后旧记忆坐标失联时自动回落默认位置；仍可见时保留记忆坐标并钳制
  const singleDisplay = [{ id: 1, primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
  const remembered = getFaustusOverlayBounds({ x: 600, y: 720 }, singleDisplay, FAUSTUS_OVERLAY_SIZE, { gameBounds: rect1080 })
  assert.equal(remembered.x, 600)
  assert.equal(remembered.y, 720)
  const offscreenReset = getFaustusOverlayBounds({ x: 3500, y: 400 }, singleDisplay, FAUSTUS_OVERLAY_SIZE, { gameBounds: rect1080 })
  const expectedDefault = getDefaultFaustusOverlayBounds(singleDisplay, FAUSTUS_OVERLAY_SIZE, { gameBounds: rect1080 })
  assert.deepEqual(offscreenReset, expectedDefault)

  assert.deepEqual(normalizeFaustusOverlaySize({ width: 50, height: 20 }), FAUSTUS_OVERLAY_SIZE)
})

test('浮士德悬浮按钮防闪烁、无 forward:true 穿透、抓手悬停通知、记忆位置与状态联动', () => {
  const commandLine = createMockCommandLine()
  const display = { id: 1, primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  let savedState = {}
  let cursor = { x: 20, y: 20 }
  let detectionListener = null
  let lockListener = null
  let lockState = { locked: false, owner: '' }
  let managerStatus = { status: 'idle', stage: '', reasonCode: '', processed: 0, total: 0 }
  let managerReady = { ready: false, reason: '请先在浮士德改价页框选 12×12 市集网格区域' }
  const windows = []

  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.ignoreCalls = []
      this.events = []
      this.sent = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 77,
        isLoadingMainFrame: () => false,
        send: (ch, payload) => this.sent.push({ ch, payload: structuredClone(payload) })
      })
      windows.push(this)
    }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...next }; this.events.push(['setBounds', next]) }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop(...args) { this.events.push(['alwaysOnTop', ...args]) }
    setContentProtection(v) { this.events.push(['contentProtection', Boolean(v)]) }
    setIgnoreMouseEvents(ignore, opts) {
      this.ignoreCalls.push({ ignore, opts, visible: this.visible })
      this.events.push(['ignoreMouse', ignore, opts, this.visible])
    }
    showInactive() {
      this.events.push(['showInactive', commandLine.hasSwitch('wm-window-animations-disabled')])
      this.visible = true
    }
    hide() { this.visible = false; this.events.push(['hide']) }
    loadFile() {}
    loadURL() {}
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const overlay = new FaustusRepriceOverlay({
    BrowserWindow: MockWindow,
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor
    },
    loadWindowState: () => savedState,
    saveWindowState: patch => { savedState = { ...savedState, ...patch } },
    installExternalLinkPolicy: () => {},
    interfaceDetection: {
      getState: () => ({ foreground: false, faustusDetected: false, gameBounds: null }),
      subscribe: fn => { detectionListener = fn; fn({ foreground: false, faustusDetected: false, gameBounds: null }); return () => {} }
    },
    automationLock: {
      getState: () => lockState,
      subscribe: fn => { lockListener = fn; return () => {} }
    },
    commandLine
  })

  overlay.attachManager({
    overlayRuntime: { enabled: true },
    getStatus: () => managerStatus,
    getOverlayStartReadiness: () => managerReady
  })

  // 未在前台或未检测到商人面板时不创建窗口
  assert.equal(windows.length, 0)

  // 游戏前台且识别到商人面板 -> 创建窗口、隐藏态预同步穿透（绝无 forward:true）、无动画 showInactive
  detectionListener({ foreground: true, faustusDetected: true, gameBounds: { left: 0, top: 0, width: 1920, height: 1080 } })
  assert.equal(windows.length, 1)
  const win = windows[0]
  assert.equal(win.options.focusable, false)
  assert.equal(win.visible, true)
  assert.ok(win.events.some(e => e[0] === 'contentProtection' && e[1] === true))
  assert.ok(win.ignoreCalls.length >= 1)
  assert.equal(win.ignoreCalls[0].visible, false, '应在隐藏态预同步穿透属性防双闪')
  assert.ok(win.ignoreCalls.every(c => !c.opts?.forward), '严禁启用 forward: true')

  // 未校准网格时呈禁用态且带清晰原因
  const firstState = win.sent.findLast(m => m.ch === 'faustus-overlay-state').payload
  assert.equal(firstState.visible, true)
  assert.equal(firstState.disabled, true)
  assert.match(firstState.disabledReason, /网格/)
  assert.equal(firstState.label, '批量改价')

  // 配置就绪后变为可用态
  managerReady = { ready: true, reason: '' }
  overlay.sync()
  const readyState = win.sent.findLast(m => m.ch === 'faustus-overlay-state').payload
  assert.equal(readyState.disabled, false)
  assert.equal(readyState.disabledReason, '')

  // 悬停到按钮热区触发 faustus-overlay-hover=true
  overlay.handleInteractiveRects(77, [{ left: 40, top: 10, right: 184, bottom: 62 }])
  cursor = { x: win.bounds.x + 100, y: win.bounds.y + 30 }
  overlay.passthrough.sync()
  assert.equal(win.sent.findLast(m => m.ch === 'faustus-overlay-hover')?.payload, true)

  // 其他自动化占锁时禁用并标明占用者
  lockState = { locked: true, owner: '魔物园自动取件' }
  lockListener()
  const lockedState = win.sent.findLast(m => m.ch === 'faustus-overlay-state').payload
  assert.equal(lockedState.disabled, true)
  assert.match(lockedState.disabledReason, /魔物园自动取件/)

  // 运行中态：label 切换为「改价中」且即使短暂失配仍保持可见方便点击停止
  lockState = { locked: true, owner: '浮士德市集改价' }
  managerStatus = { status: 'running', stage: 'scanning', reasonCode: '', processed: 2, total: 10 }
  detectionListener({ foreground: true, faustusDetected: false, gameBounds: { left: 0, top: 0, width: 1920, height: 1080 } })
  const runState = win.sent.findLast(m => m.ch === 'faustus-overlay-state').payload
  assert.equal(runState.visible, true)
  assert.equal(runState.running, true)
  assert.equal(runState.disabled, false)
  assert.equal(runState.label, '改价中')

  // 切出游戏时立即隐藏
  detectionListener({ foreground: false, faustusDetected: false, gameBounds: { left: 0, top: 0, width: 1920, height: 1080 } })
  assert.equal(win.visible, false)

  // 拖拽保存与恢复默认位置
  detectionListener({ foreground: true, faustusDetected: true, gameBounds: { left: 0, top: 0, width: 1920, height: 1080 } })
  const orig = { ...win.bounds }
  assert.equal(overlay.handleMove(77, { phase: 'start', screenX: 500, screenY: 500 }), true)
  assert.equal(overlay.handleMove(77, { phase: 'move', screenX: 540, screenY: 460 }), true)
  assert.equal(overlay.handleMove(77, { phase: 'end' }), true)
  assert.deepEqual(savedState.faustusOverlayBounds, { x: orig.x + 40, y: orig.y - 40 })
  overlay.resetPosition()
  assert.equal(savedState.faustusOverlayBounds, null)
  assert.equal(win.bounds.x, orig.x)
  assert.equal(win.bounds.y, orig.y)

  overlay.cleanup()
})

test('浮士德浮窗启动链路：未就绪拒绝启动、浮窗启动不抢回主窗口焦点、准备期急停防脱缰竞态', async () => {
  let resolvePython
  const pendingPython = new Promise(resolve => { resolvePython = resolve })
  let pythonCalls = 0
  const children = []
  const locks = []
  const mainActivations = []
  const overlaySyncs = []

  const manager = new FaustusManager({
    python: {
      resolvePythonRuntimeAsync: () => (++pythonCalls === 1 ? pendingPython : Promise.resolve({ ready: true, path: 'python.exe' }))
    },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    fileSystem: { existsSync: () => true, mkdirSync() {}, writeFileSync() {}, rmSync() {} },
    scriptPath: () => 'fixed-faustus.py',
    windowActivation: {
      activateGame: async () => ({ success: true }),
      activateMain: async opts => { mainActivations.push(opts); return { success: true } }
    },
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: {
      acquire: owner => { locks.push(['acquire', owner]); return { success: true } },
      release: owner => { locks.push(['release', owner]) }
    },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
    processFactory: () => { const c = childProcess(); children.push(c); return c },
    onStatusChange: () => overlaySyncs.push(manager.getStatus().status)
  })

  // 未校准配置时从浮窗点击启动明确报错，不静默无反应
  await assert.rejects(() => manager.startFromOverlay(), /校准|配置/)

  // 同步完整配置后发起浮窗启动，在异步准备阶段按急停 -> 绝不脱缰启动
  manager.setOverlayRuntime({ enabled: true, detectionMode: 'default', config: validPricingConfig() })
  const cancelledStart = manager.startFromOverlay()
  assert.equal(manager.getStatus().status, 'preparing')
  manager.stop('shortcut')
  resolvePython({ ready: true, path: 'python.exe' })
  const cancelledStatus = await cancelledStart
  assert.equal(cancelledStatus.status, 'stopped')
  assert.equal(children.length, 0, '准备期急停后绝不应继续启动子进程')
  assert.equal(mainActivations.length, 0, '浮窗触发并停止时不应抢回主窗口焦点')

  // 正常从浮窗启动并完成 -> 不切回主窗口，通知浮窗同步状态
  await manager.startFromOverlay()
  assert.equal(children.length, 1)
  assert.equal(manager.getStatus().status, 'running')
  manager.stop('user')
  assert.equal(manager.getStatus().status, 'stopped')
  assert.equal(mainActivations.length, 0, '浮窗触发停止后应留在游戏前台')
  assert.ok(overlaySyncs.includes('running') && overlaySyncs.includes('stopped'))

  // 模板路径解析与检测配置构造
  const detectionCfg = manager.buildDetectionConfig()
  assert.deepEqual(detectionCfg.active_targets, ['faustus'])
  assert.equal(detectionCfg.templates.faustus_use_builtin, true)
  assert.ok(existsSync(resolveFaustusBuiltinInfoTemplatePath({ isPackaged: false })))
  assert.ok(existsSync(resolveFaustusBuiltinLogTemplatePath({ isPackaged: false })))
})

test('Python 真实检测器校验：浮士德商人面板跨分辨率命中，普通仓库面板与残缺特征严格拒判', { skip: !runtimePython }, () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'poe-faustus-detect-'))
  try {
    const pyCode = `
import importlib.util, json, os, sys
import cv2, numpy as np

spec = importlib.util.spec_from_file_location("bag_mod", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

info_tpl_path, log_tpl_path, stash_ex_path, tmp_dir = sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
def imread_unicode(p):
    return cv2.imdecode(np.fromfile(p, dtype=np.uint8), cv2.IMREAD_COLOR)
info_tpl = imread_unicode(info_tpl_path)
log_tpl = imread_unicode(log_tpl_path)
stash_ex = imread_unicode(stash_ex_path)

def make_canvas(ch, cw):
    return np.full((ch, cw, 3), (24, 20, 16), dtype=np.uint8)

def paste_scaled(canvas, patch, x_1080, y_1080, ref_h=1060.0):
    ch = canvas.shape[0]
    hud_s = ch / 1080.0
    tpl_s = ch / ref_h
    th = max(4, int(round(patch.shape[0] * tpl_s)))
    tw = max(4, int(round(patch.shape[1] * tpl_s)))
    resized = cv2.resize(patch, (tw, th), interpolation=cv2.INTER_AREA if tpl_s < 1 else cv2.INTER_CUBIC)
    x = int(round(x_1080 * hud_s))
    y = int(round(y_1080 * hud_s))
    canvas[y:y+th, x:x+tw] = resized

def run_matcher(scene_bgr, custom_cfg=None):
    ch, cw = scene_bgr.shape[:2]
    cfg = custom_cfg or {
        "active_targets": ["faustus"],
        "match_threshold": 0.8,
        "templates": {
            "faustus_use_builtin": True,
            "faustus_info_builtin_template": info_tpl_path,
            "faustus_log_builtin_template": log_tpl_path,
        },
    }
    matcher = mod.InterfaceMatcher(cfg)
    assert matcher.valid, "matcher should be valid"
    matcher.set_game_bounds({"left": 0, "top": 0, "right": cw, "bottom": ch, "width": cw, "height": ch})
    def fake_capture_color(region):
        l, t, r, b = int(region["left"]), int(region["top"]), int(region["right"]), int(region["bottom"])
        return scene_bgr[max(0, t):min(ch, b), max(0, l):min(cw, r)].copy()
    def fake_capture_gray(region):
        bgr = fake_capture_color(region)
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.size else None
    matcher._capture_color = fake_capture_color
    matcher._capture = fake_capture_gray
    return matcher.check_interface()

results = {}

# 1. 浮士德商人面板：1080p / 1440p / 2160p / 21:9 均命中
for name, (cw, ch) in [("1080p", (1920, 1080)), ("1440p", (2560, 1440)), ("4k", (3840, 2160)), ("ultrawide", (3440, 1440))]:
    canvas = make_canvas(ch, cw)
    paste_scaled(canvas, info_tpl, 21.4, 55.02)
    paste_scaled(canvas, log_tpl, 630.68, 8.15)
    matches, scores = run_matcher(canvas)
    results[f"merchant_{name}"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

# 2. 普通仓库面板（含真实 stash-title-example 宝箱徽章 +「仓库」标题，但无商人双图标）-> 绝不误识别
stash_canvas = make_canvas(1080, 1920)
sh, sw = stash_ex.shape[:2]
stash_canvas[6:6+sh, 90:90+sw] = stash_ex
matches, scores = run_matcher(stash_canvas)
results["normal_stash"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

# 3. 仅有左上角橙色 (i) 无右上角羽毛笔 -> 拒判
only_info = make_canvas(1080, 1920)
paste_scaled(only_info, info_tpl, 21.4, 55.02)
matches, scores = run_matcher(only_info)
results["only_info"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

# 4. 仅有右上角羽毛笔但左上角去色变灰 -> 拒判
gray_info = cv2.cvtColor(cv2.cvtColor(info_tpl, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
desat_canvas = make_canvas(1080, 1920)
paste_scaled(desat_canvas, gray_info, 21.4, 55.02)
paste_scaled(desat_canvas, log_tpl, 630.68, 8.15)
matches, scores = run_matcher(desat_canvas)
results["gray_info"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

# 5. 自定义模板模式：框选标题后命中商人、拒绝仓库
custom_tpl = np.zeros((40, 140, 3), dtype=np.uint8)
cv2.rectangle(custom_tpl, (4, 4), (135, 35), (140, 180, 210), 2)
cv2.putText(custom_tpl, "MERCHANT", (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (20, 20, 20), 2)
custom_tpl_path = os.path.join(tmp_dir, "custom_merchant.png")
cv2.imwrite(custom_tpl_path, custom_tpl)
custom_cfg = {
    "active_targets": ["faustus"],
    "match_threshold": 0.8,
    "templates": {
        "faustus_use_builtin": False,
        "faustus_merchant_title": custom_tpl_path,
        "faustus_merchant_region": {"left": 240, "top": 52, "right": 420, "bottom": 96},
    },
}
custom_hit_canvas = make_canvas(1080, 1920)
custom_hit_canvas[54:94, 260:400] = custom_tpl
matches, scores = run_matcher(custom_hit_canvas, custom_cfg)
results["custom_hit"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

matches, scores = run_matcher(stash_canvas, custom_cfg)
results["custom_vs_stash"] = [bool(matches["faustusMatched"]), round(float(scores["faustusScore"]), 4)]

print(json.dumps(results))
`
    const run = spawnSync(runtimePython, ['-c', pyCode, bagScriptPath, builtinInfoTemplatePath, builtinLogTemplatePath, stashTitleExamplePath, tmpDir], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000
    })
    assert.equal(run.status, 0, `Python 校验脚本失败: ${run.stderr || run.stdout}`)
    const parsed = JSON.parse(run.stdout.trim())
    assert.equal(parsed.merchant_1080p[0], true, `1080p 未命中: ${JSON.stringify(parsed.merchant_1080p)}`)
    assert.equal(parsed.merchant_1440p[0], true, `1440p 未命中: ${JSON.stringify(parsed.merchant_1440p)}`)
    assert.equal(parsed.merchant_4k[0], true, `4K 未命中: ${JSON.stringify(parsed.merchant_4k)}`)
    assert.equal(parsed.merchant_ultrawide[0], true, `21:9 未命中: ${JSON.stringify(parsed.merchant_ultrawide)}`)
    assert.equal(parsed.normal_stash[0], false, `普通仓库误触发: ${JSON.stringify(parsed.normal_stash)}`)
    assert.equal(parsed.only_info[0], false, `仅 (i) 图标误触发: ${JSON.stringify(parsed.only_info)}`)
    assert.equal(parsed.gray_info[0], false, `去色灰图误触发: ${JSON.stringify(parsed.gray_info)}`)
    assert.equal(parsed.custom_hit[0], true, `自定义模板未命中: ${JSON.stringify(parsed.custom_hit)}`)
    assert.equal(parsed.custom_vs_stash[0], false, `自定义模板在普通仓库误触发: ${JSON.stringify(parsed.custom_vs_stash)}`)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('浮士德浮窗规范静态护栏：原生按钮样式、无快捷键提示/下方状态条、跨服策略与打包清单完整', () => {
  const overlayView = readRepo('src/domains/faustus/FaustusRepriceOverlayView.vue')
  assert.match(overlayView, /poe-overlay-btn/)
  assert.match(overlayView, /useOverlayFontScale/)
  assert.match(overlayView, /collectVisibleInteractiveRects/)
  assert.match(overlayView, /padding:\s*10px 14px 10px 8px;/)
  assert.match(overlayView, /批量改价/)
  assert.match(overlayView, /改价中/)
  assert.doesNotMatch(overlayView, /overlay-kbd|急停|快捷键|状态信息条/)

  const faustusView = readRepo('src/domains/faustus/FaustusView.vue')
  assert.match(faustusView, /TemplateCaptureConfigurationField/)
  assert.match(faustusView, /faustusMerchantTitle/)
  assert.match(faustusView, /<TemplateCaptureConfigurationField[\s\S]*?faustusMerchantTitle[\s\S]*?show-guide/)
  assert.match(faustusView, /重置按钮默认位置/)

  const pkg = readRepo('package.json')
  const smoke = readRepo('scripts/release/smokePackage.js')
  assert.match(pkg, /faustus-merchant-info-template\.png/)
  assert.match(pkg, /faustus-merchant-log-template\.png/)
  assert.match(smoke, /faustus-merchant-info-template\.png/)
  assert.match(smoke, /faustus-merchant-log-template\.png/)

  // 跨服策略：关闭浮窗与只读状态查询在国际服/切服均放行
  const intl = serverContext('international')
  assert.equal(serverChannelFailure(intl, 'faustus-overlay-state', false), null)
  assert.equal(serverChannelFailure(intl, 'faustus-runtime-update', true, [{ enabled: false }]), null)
  assert.equal(serverChannelFailure(intl, 'faustus-overlay-stop', true), null)
})

test('浮士德顶部识别反馈浮窗全链路闭环（Item 604 回归）：路由/standalonePaths/Preload/electronApi/组件真实挂载零报错', async (t) => {
  // 1. 路由一致性：recognitionFeedbackOverlay.js、src/router/index.js、index.html standalonePaths、mainWindowTheme.js 四处一致
  const overlayMgrSrc = readRepo('electron/modules/window/recognitionFeedbackOverlay.js')
  const routerSrc = readRepo('src/router/index.js')
  const indexHtml = readRepo('index.html')
  const themeSrc = readRepo('src/theme/mainWindowTheme.js')

  assert.match(overlayMgrSrc, /loadURL\(`\$\{devServerUrl\}#\/recognition-feedback-overlay`\)/)
  assert.match(overlayMgrSrc, /hash:\s*'\/recognition-feedback-overlay'/)
  assert.match(routerSrc, /path:\s*'\/recognition-feedback-overlay'[\s\S]*?RecognitionFeedbackOverlayView\.vue/)
  const standaloneBlock = indexHtml.match(/const standalonePaths = new Set\(\[([\s\S]*?)\]\)/)?.[1] || ''
  assert.match(standaloneBlock, /'\/recognition-feedback-overlay'/)
  assert.match(standaloneBlock, /'\/faustus-reprice-overlay'/)
  assert.match(themeSrc, /'\/recognition-feedback-overlay'/)

  // 2. 运行时校验 preload.cjs 与 overlayPreload.cjs 对称暴露 onRecognitionFeedbackUpdated，且通道名严格等于 RECOGNITION_FEEDBACK_CHANNEL
  function loadPreloadApi(relPath) {
    const listeners = new Map()
    let exposedName = ''
    let exposedApi = null
    const ipcRenderer = {
      on(channel, fn) {
        if (!listeners.has(channel)) listeners.set(channel, new Set())
        listeners.get(channel).add(fn)
      },
      removeListener(channel, fn) {
        listeners.get(channel)?.delete(fn)
      },
      invoke: () => Promise.resolve(null),
      send: () => {},
      sendSync: () => ({ id: 'cn', label: '国服', capabilities: {} })
    }
    const sandbox = {
      require: (id) => {
        if (id === 'electron') {
          return {
            contextBridge: {
              exposeInMainWorld(name, api) {
                exposedName = name
                exposedApi = api
              }
            },
            ipcRenderer,
            webUtils: { getPathForFile: () => '' }
          }
        }
        throw new Error(`unexpected require: ${id}`)
      }
    }
    vm.runInNewContext(readRepo(relPath), sandbox)
    return { exposedName, exposedApi, listeners }
  }

  const mainPreload = loadPreloadApi('electron/preload.cjs')
  const overlayPreload = loadPreloadApi('electron/overlayPreload.cjs')
  assert.equal(mainPreload.exposedName, 'electronAPI')
  assert.equal(overlayPreload.exposedName, 'electronAPI')
  assert.equal(typeof mainPreload.exposedApi.onRecognitionFeedbackUpdated, 'function')
  assert.equal(typeof overlayPreload.exposedApi.onRecognitionFeedbackUpdated, 'function')

  // 校验 RecognitionFeedbackOverlayManager 实际加载 overlayPreload.cjs 且发送通道一致
  const createdWindows = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: (channel, payload) => this.sent.push({ channel, payload })
      })
      this.sent = []
      this.loaded = []
      createdWindows.push(this)
    }
    isDestroyed() { return false }
    setTitle() {}
    setAlwaysOnTop() {}
    setFocusable() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    setBounds() {}
    showInactive() {}
    hide() {}
    close() { this.emit('closed') }
    destroy() { this.emit('closed') }
    loadURL(url) { this.loaded.push(['url', url]); return Promise.resolve() }
    loadFile(file, opts) { this.loaded.push(['file', file, opts]); return Promise.resolve() }
  }
  const manager = new RecognitionFeedbackOverlayManager({
    BrowserWindowClass: FakeBrowserWindow,
    screenApi: { screenToDipRect: (_w, rect) => rect }
  })
  manager.showRunning({
    scope: 'faustus',
    displayBounds: { x: 0, y: 0, width: 1920, height: 1080 },
    label: '正在加载浮士德市集识别组件'
  })
  assert.equal(createdWindows.length, 1)
  assert.match(createdWindows[0].options.webPreferences.preload.replace(/\\/g, '/'), /electron\/overlayPreload\.cjs$/)
  assert.equal(createdWindows[0].loaded[0][2]?.hash, '/recognition-feedback-overlay')
  assert.equal(createdWindows[0].sent[0].channel, RECOGNITION_FEEDBACK_CHANNEL)
  manager.close()

  // 3. 模拟 overlayPreload.cjs 注入的 window.electronAPI，导入真实 src/api/electron.js 并挂载 RecognitionFeedbackOverlayView.vue
  const prevWindow = globalThis.window
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })
  globalThis.window = { electronAPI: overlayPreload.exposedApi }
  const electronModuleUrl = `${pathToFileURL(path.join(projectRoot, 'src/api/electron.js')).href}?test=${Date.now()}`
  const { electronApi } = await import(electronModuleUrl)
  assert.equal(typeof electronApi.overlay?.onRecognitionFeedbackUpdated, 'function')
  assert.equal(typeof electronApi.overlay?.updateSettings, 'function')

  const sfcSource = readRepo('src/domains/overlay/RecognitionFeedbackOverlayView.vue')
  const { descriptor } = parseSfc(sfcSource, { filename: 'RecognitionFeedbackOverlayView.vue' })
  const compiledScript = compileScript(descriptor, { id: 'recognition-feedback-test', inlineTemplate: false })
  const compiledTemplate = compileTemplate({
    source: descriptor.template.content,
    filename: 'RecognitionFeedbackOverlayView.vue',
    id: 'recognition-feedback-test',
    compilerOptions: { bindingMetadata: compiledScript.bindings }
  })

  const toVueDestructure = (specifiers) => specifiers.replace(/\s+as\s+/g, ': ')
  const setupCode = compiledScript.content
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, (_m, spec) => `const {${toVueDestructure(spec)}} = Vue`)
    .replace(/import\s*\{\s*electronApi\s*\}\s*from\s*['"][^'"]+['"]/, '')
    .replace(/export\s+default\s+/, 'return ')
  const renderCode = compiledTemplate.code
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, (_m, spec) => `const {${toVueDestructure(spec)}} = Vue`)
    .replace(/export\s+function\s+render/, 'return function render')

  const compDef = new Function('Vue', 'electronApi', setupCode)(Vue, electronApi)
  compDef.render = new Function('Vue', renderCode)(Vue)

  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: (type) => node(type),
    createText: (text) => node('text', text),
    createComment: () => node('comment'),
    setText: (target, text) => { target.text = text },
    setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, _prev, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(idx < 0 ? parent.children.length : idx, 0, target)
    },
    remove(target) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
    },
    parentNode: (target) => target.parent,
    nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })
  const collectText = (el) => {
    if (!el) return ''
    if (el.type === 'text') return String(el.text || '')
    return String(el.text || '') + (el.children || []).map(collectText).join('')
  }

  const mountErrors = []
  const root = node('root')
  const app = renderer.createApp(compDef)
  app.config.errorHandler = (err) => mountErrors.push(err)
  app.mount(root)

  assert.deepEqual(mountErrors, [], '组件挂载不得抛出任何异常')
  const channelListeners = overlayPreload.listeners.get(RECOGNITION_FEEDBACK_CHANNEL)
  assert.equal(channelListeners?.size, 1, '挂载后必须注册 recognition-feedback-updated 监听')

  // 模拟主进程推送浮士德改价进度
  for (const listener of channelListeners) {
    listener({}, {
      kind: 'running',
      scope: 'faustus',
      stage: 'grid',
      current: 5,
      total: 12,
      label: '正在扫描并处理市集物品',
      detail: '改价正在游戏内执行，请勿操作鼠标和键盘'
    })
  }
  await Vue.nextTick()
  const runningText = collectText(root)
  assert.match(runningText, /正在扫描并处理市集物品/)
  assert.match(runningText, /5\/12/)
  assert.match(runningText, /改价正在游戏内执行，请勿操作鼠标和键盘/)

  // 模拟主进程推送结果态
  for (const listener of channelListeners) {
    listener({}, {
      kind: 'result',
      scope: 'faustus',
      status: 'success',
      message: '已处理 12 件物品'
    })
  }
  await Vue.nextTick()
  const resultText = collectText(root)
  assert.match(resultText, /价格识别完成/)
  assert.match(resultText, /已处理 12 件物品/)

  app.unmount()
  assert.equal(overlayPreload.listeners.get(RECOGNITION_FEEDBACK_CHANNEL)?.size, 0, '卸载后必须清理 IPC 监听')
})
