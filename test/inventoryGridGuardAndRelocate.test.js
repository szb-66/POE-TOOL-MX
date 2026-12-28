import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import {
  INVENTORY_SLOT_ASPECT_RATIO,
  computeInventorySlotCenter,
  deriveInventoryGridFromRegion,
  normalizeInventoryRegion,
  resolveInventoryPreviewRegion,
  validateInventoryGridRegion
} from '../shared/inventorySettings.js'
import { buildCraftingRuntimeConfig, buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { sanitizeOverlayGuideRequest } from '../shared/configurationGuideRequest.js'
import {
  configurationIssueFromFailure,
  isCorrectableConfigurationFailure
} from '../src/domains/configurationGuide/configurationFailures.js'
import { createPinia, setActivePinia } from 'pinia'
import {
  collectInventoryGridConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES,
  suspectedInventoryGridIssue
} from '../src/domains/configurationGuide/configurationIssues.js'
import { useConfigurationGuideStore } from '../src/domains/configurationGuide/configurationGuideStore.js'
import { createInventoryGridPreviewController } from '../electron/modules/window/inventoryGridPreviewOverlay.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import {
  buildGridPreviewStageStyle,
  buildRegionSignature,
  computePreviewAspectRatio,
  shouldAutoRefreshSavedPreview
} from '../src/components/configuration/gridPreviewStage.js'

const mapTemplatePath = fileURLToPath(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url))

function runPython(code) {
  const result = spawnSync(pythonPath, ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout.trim()
}

test('validateInventoryGridRegion 与 deriveInventoryGridFromRegion 拦截国服额外背包与装备栏误框', () => {
  // 2560x1440 标准原生 12x5 背包（约 840x350，单格 70x70）
  const standard = validateInventoryGridRegion({ left: 1690, top: 780, right: 2530, bottom: 1130 })
  assert.equal(standard.valid, true)
  assert.deepEqual(standard.grid, {
    startPos: { x: 1725, y: 815 },
    slotSize: { w: 70, h: 70 },
    region: { left: 1690, top: 780, right: 2530, bottom: 1130 }
  })
  assert.deepEqual(deriveInventoryGridFromRegion({ left: 1690, top: 780, right: 2530, bottom: 1130 }), standard.grid)

  // 手动框选小幅误差（单格约 73x70，比例 1.04）应放行
  const slightJitter = validateInventoryGridRegion({ left: 1690, top: 780, right: 2566, bottom: 1130 })
  assert.equal(slightJitter.valid, true)
  assert.ok(slightJitter.ratio >= INVENTORY_SLOT_ASPECT_RATIO.min && slightJitter.ratio <= INVENTORY_SLOT_ASPECT_RATIO.max)

  // 误将国服左侧 +2 / +4 / +6 列额外背包一起框入（14x5, 16x5, 18x5）应拦截
  for (const totalCols of [14, 16, 18]) {
    const extraIncluded = validateInventoryGridRegion({ left: 1200, top: 780, right: 1200 + totalCols * 70, bottom: 780 + 5 * 70 })
    assert.equal(extraIncluded.valid, false, `${totalCols}x5 应被比例校验拦截`)
    assert.equal(extraIncluded.code, 'ASPECT_RATIO_INVALID')
    assert.match(extraIncluded.error, /单格宽高比例异常/)
    assert.match(extraIncluded.error, /12×5/)
    assert.match(extraIncluded.error, /额外小背包/)
    assert.equal(deriveInventoryGridFromRegion({ left: 1200, top: 780, right: 1200 + totalCols * 70, bottom: 780 + 5 * 70 }), null)
  }

  // 误把上方装备栏连框进来（12x6 / 12x7）应拦截
  for (const totalRows of [6, 7]) {
    const equipIncluded = validateInventoryGridRegion({ left: 1690, top: 500, right: 1690 + 12 * 70, bottom: 500 + totalRows * 70 })
    assert.equal(equipIncluded.valid, false, `12x${totalRows} 应被比例校验拦截`)
    assert.equal(equipIncluded.code, 'ASPECT_RATIO_INVALID')
    assert.match(equipIncluded.error, /上方装备栏/)
  }

  // 无效选区返回 INVALID_REGION
  assert.equal(validateInventoryGridRegion(null).code, 'INVALID_REGION')
  assert.equal(normalizeInventoryRegion({ left: 100, top: 100, right: 100, bottom: 200 }), null)
})

test('computeInventorySlotCenter 与 resolveInventoryPreviewRegion 消除跨 12 列累积漂移并兼容旧配置', () => {
  // 非整除宽 846px（真实单格宽 70.5px，四舍五入 slotSize.w=71，若用整数步长第 12 列将偏移 +6px）
  const region = { left: 1690, top: 780, right: 2536, bottom: 1133 }
  const derived = deriveInventoryGridFromRegion(region)
  assert.equal(derived.slotSize.w, 71)
  assert.equal(derived.slotSize.h, 71)

  const lastColExact = computeInventorySlotCenter(derived, 11, 4)
  assert.deepEqual(lastColExact, {
    x: Math.round(1690 + 11.5 * 846 / 12),
    y: Math.round(780 + 4.5 * 353 / 5)
  })
  // 对比旧算法漂移：1725 + 11 * 71 = 2506，精确值 = 2501，直接消除 5px 漂移
  assert.equal(lastColExact.x, 2501)
  assert.equal(lastColExact.y, 1098)

  // 无 region 的老配置回退 startPos + col * slotSize
  const legacy = { startPos: { x: 1725, y: 815 }, slotSize: { w: 70, h: 70 } }
  assert.deepEqual(computeInventorySlotCenter(legacy, 11, 4), { x: 2495, y: 1095 })
  assert.deepEqual(resolveInventoryPreviewRegion(legacy), { left: 1690, top: 780, right: 2530, bottom: 1130 })
  assert.deepEqual(resolveInventoryPreviewRegion(derived), region)
})

test('运行配置正确透传 inventory.region 并兼容无 region 老配置', () => {
  const region = { left: 1690, top: 780, right: 2536, bottom: 1133 }
  const mapCfg = buildMapRollingRuntimeConfig({
    globalShortcuts: { end: 'F4' },
    currencyPositions: {},
    inventory: { startPos: { x: 1725, y: 815 }, slotSize: { w: 71, h: 71 }, region },
    mapConfig: { method: 'alchemy' }
  })
  assert.deepEqual(mapCfg.gridConfig.region, region)

  const legacyMapCfg = buildMapRollingRuntimeConfig({
    globalShortcuts: { end: 'F4' },
    currencyPositions: {},
    inventory: { startPos: { x: 1725, y: 815 }, slotSize: { w: 70, h: 70 } },
    mapConfig: { method: 'alchemy' }
  })
  assert.equal('region' in legacyMapCfg.gridConfig, false)

  const craftCfg = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'F4' },
    currencyPositions: {},
    itemPosition: { x: 100, y: 100 },
    preset: { moduleTwo: { enabled: true, mode: 'chaos', affixGroups: [] } },
    batchConfig: {
      enabled: true,
      mode: 'auto-scan',
      categoryIds: ['ring'],
      inventory: { startPos: { x: 1725, y: 815 }, slotSize: { w: 71, h: 71 }, region }
    }
  })
  assert.deepEqual(craftCfg.batchConfig.inventory.region, region)
})

test('Python map_rolling_template 使用 region 浮点插值消除累积漂移并兼容老配置', () => {
  const out = runPython(`
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("map_tpl", ${JSON.stringify(mapTemplatePath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

mod.grid_config = {
    "rows": 5, "cols": 12,
    "startX": 1725, "startY": 815, "offsetX": 71, "offsetY": 71,
    "region": {"left": 1690, "top": 780, "right": 2536, "bottom": 1133}
}
p0 = mod.get_slot_position(0, 0)
p_last = mod.get_slot_position(11, 4)

mod.grid_config = {"rows": 5, "cols": 12, "startX": 1725, "startY": 815, "offsetX": 70, "offsetY": 70}
p_legacy = mod.get_slot_position(11, 4)
print(json.dumps({"p0": p0, "p_last": p_last, "p_legacy": p_legacy}))
`)
  const parsed = JSON.parse(out)
  assert.deepEqual(parsed.p0, [1725, 815])
  assert.deepEqual(parsed.p_last, [2501, 1098])
  assert.deepEqual(parsed.p_legacy, [2495, 1095])
})

test('Python 洗图解析失败与 0 张地图空扫均发出 inventory.grid 配置异常，汉化错误与手动停止不误报', () => {
  const out = runPython(`
import importlib.util, io, json, sys, types
from contextlib import redirect_stdout
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("map_tpl", ${JSON.stringify(mapTemplatePath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def run_case(read_results, manual_stop=False):
    mod.grid_config = {"rows": 1, "cols": 4, "startX": 100, "startY": 100, "offsetX": 50, "offsetY": 50, "emptySlotThreshold": 2}
    mod.map_config = {"targetKind": "atlas"}
    mod.recovery_config = {}
    mod.current_recovery_checkpoint = None
    mod.fatal_error_reason = None
    mod.GetClipboardSequenceNumber = None
    mod.keyboard = types.SimpleNamespace(GlobalHotKeys=lambda mapping: types.SimpleNamespace(start=lambda: None))
    mod.time = types.SimpleNamespace(sleep=lambda v: None)
    mod.is_game_foreground = lambda: True
    mod.select_currency_stash_tab = lambda mode: True
    mod.preflight_required_currencies = lambda: True
    mod.move_mouse = lambda x, y: True
    mod.release_all_keys = lambda: None
    mod.play_success_sound = lambda: None
    mod.play_error_sound = lambda: None
    mod.update_map_stats = lambda *a: None
    mod.update_map_recovery_checkpoint = lambda *a: None
    it = iter(read_results)
    def fake_read(*a, **kw):
        if manual_stop:
            mod.is_running = False
            return {"empty": True}
        return next(it, {"empty": True})
    mod.read_current_rolling_target = fake_read
    buf = io.StringIO()
    with redirect_stdout(buf):
        ok = mod.start_map_rolling()
    events = [json.loads(line[6:]) for line in buf.getvalue().splitlines() if line.startswith("EVENT ")]
    return {"ok": ok, "events": events}

c_parse_fail = run_case([{"error": "解析类别不是当前目标 地图"}])
c_loc_fail = run_case([{"error": "词库未就绪", "errorCode": "LOCALIZATION_UNAVAILABLE"}])
c_empty = run_case([{"empty": True}, {"empty": True}])
c_manual = run_case([{"empty": True}], manual_stop=True)
print(json.dumps({"parse": c_parse_fail, "loc": c_loc_fail, "empty": c_empty, "manual": c_manual}, ensure_ascii=False))
`)
  const res = JSON.parse(out)

  assert.equal(res.parse.ok, false)
  const parseStop = res.parse.events.find(e => e.event === 'crafting-runtime-stopped')
  assert.equal(parseStop.code, 'MAP_PARSE_FAILED')
  assert.equal(parseStop.failureCode, 'MAP_PARSE_FAILED')
  assert.equal(parseStop.configurationIssueId, 'inventory.grid')
  assert.match(parseStop.reason, /背包网格/)

  assert.equal(res.loc.ok, false)
  const locStop = res.loc.events.find(e => e.event === 'crafting-runtime-stopped')
  assert.equal(locStop.code, 'LOCALIZATION_UNAVAILABLE')
  assert.equal(locStop.configurationIssueId, undefined)

  assert.equal(res.empty.ok, false)
  const emptyStop = res.empty.events.find(e => e.event === 'crafting-runtime-stopped')
  assert.equal(emptyStop.code, 'MAP_NOT_FOUND_IN_INVENTORY')
  assert.equal(emptyStop.failureCode, 'MAP_NOT_FOUND_IN_INVENTORY')
  assert.equal(emptyStop.configurationIssueId, 'inventory.grid')
  assert.match(emptyStop.reason, /12×5/)
  assert.equal(res.empty.events.some(e => e.event === 'crafting-completed'), false)

  // 手动停止不能误报 MAP_NOT_FOUND_IN_INVENTORY
  assert.equal(res.manual.events.some(e => e.code === 'MAP_NOT_FOUND_IN_INVENTORY'), false)
})

test('configurationFailures、sanitizeOverlayGuideRequest 与 ConfigurationGuideDialog 支持 inventory.grid 一键重定位', () => {
  for (const failureCode of ['MAP_PARSE_FAILED', 'MAP_NOT_FOUND_IN_INVENTORY']) {
    const issue = configurationIssueFromFailure({
      moduleId: 'map',
      actionId: 'start',
      failureCode,
      configurationIssueId: 'inventory.grid',
      message: '请重新定位背包网格'
    })
    assert.equal(issue?.id, 'inventory.grid')
    assert.equal(issue?.editorId, 'inventory.grid')
    assert.equal(issue?.state, 'suspect')
    assert.equal(isCorrectableConfigurationFailure({ moduleId: 'map', actionId: 'start', failureCode }), true)
  }

  assert.deepEqual(sanitizeOverlayGuideRequest({
    moduleId: 'map',
    actionId: 'start',
    focusIssueId: 'inventory.grid',
    extra: 'ignored'
  }), {
    moduleId: 'map',
    actionId: 'start',
    focusIssueId: 'inventory.grid'
  })

  const suspect = suspectedInventoryGridIssue('map', 'start')
  assert.equal(suspect.id, 'inventory.grid')
  assert.equal(suspect.state, 'suspect')
  assert.match(suspect.message, /12×5/)

  const dialogSource = readFileSync(new URL('../src/domains/configurationGuide/ConfigurationGuideDialog.vue', import.meta.url), 'utf8')
  assert.match(dialogSource, /focusIssueId === 'inventory\.grid'/)
  assert.match(dialogSource, /suspectedInventoryGridIssue/)
  assert.match(dialogSource, /重新定位背包网格/)
})

test('校准预览叠层严禁 forward:true、正确执行物理到 DIP 换算并自动定时与 Esc 清理', async () => {
  const createdWindows = []
  const mainListeners = new Map()
  const fakeMainWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      on: (event, fn) => mainListeners.set(event, fn),
      removeListener: (event, fn) => {
        if (mainListeners.get(event) === fn) mainListeners.delete(event)
      }
    }
  }

  class FakeBrowserWindow {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.closed = false
      this.shownInactive = false
      this.ignoreMouseCalls = []
      this.boundsCalls = []
      this.loadedFile = null
      this.listeners = new Map()
      this.webContents = { isDestroyed: () => this.destroyed }
      createdWindows.push(this)
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push({ ignore, opts }) }
    setBounds(bounds) { this.boundsCalls.push(bounds) }
    showInactive() { this.shownInactive = true }
    loadFile(filePath) { this.loadedFile = filePath }
    isDestroyed() { return this.destroyed }
    once(event, fn) { this.listeners.set(`once:${event}`, fn) }
    on(event, fn) { this.listeners.set(`on:${event}`, fn) }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.closed = true
      this.listeners.get('on:closed')?.()
    }
  }

  const screenCalls = []
  const fakeScreen = {
    screenToDipRect: (_win, rect) => {
      screenCalls.push(rect)
      // 模拟 150% DPI 缩放
      return {
        x: Math.round(rect.x / 1.5),
        y: Math.round(rect.y / 1.5),
        width: Math.round(rect.width / 1.5),
        height: Math.round(rect.height / 1.5)
      }
    }
  }

  const controller = createInventoryGridPreviewController({
    BrowserWindow: FakeBrowserWindow,
    screen: fakeScreen,
    installExternalLinkPolicy: () => {},
    getMainWindow: () => fakeMainWindow,
    platform: 'win32'
  })

  // 未配置有效区域时返回明确错误
  const bad = controller.previewCalibrationOverlay({ mode: 'grid', region: { left: 0, top: 0, right: 0, bottom: 0 } })
  assert.equal(bad.success, false)

  // 正常预览
  const res = controller.previewCalibrationOverlay({
    mode: 'grid',
    region: { left: 1690, top: 780, right: 2530, bottom: 1130 },
    cols: 12,
    rows: 5,
    durationMs: 1200
  })
  assert.equal(res.success, true)
  assert.equal(createdWindows.length, 1)
  const win = createdWindows[0]
  assert.deepEqual(win.ignoreMouseCalls, [{ ignore: true, opts: { forward: false } }])
  assert.equal(win.options.focusable, false)
  assert.equal(screenCalls.length, 1)
  assert.deepEqual(screenCalls[0], { x: 1690, y: 780, width: 840, height: 350 })

  // ready-to-show 触发 showInactive
  win.listeners.get('once:ready-to-show')?.()
  assert.equal(win.shownInactive, true)

  // Esc 立即关闭并移除主窗口监听
  const escHandler = mainListeners.get('before-input-event')
  assert.equal(typeof escHandler, 'function')
  escHandler({ preventDefault() {} }, { type: 'keyDown', key: 'Escape' })
  assert.equal(win.closed, true)
  assert.equal(controller.getInventoryGridPreviewWindow(), null)
  assert.equal(mainListeners.has('before-input-event'), false)

  // 自动关闭定时器校验（1000ms 下限）
  const res2 = controller.previewCalibrationOverlay({
    mode: 'grid',
    region: { left: 1690, top: 780, right: 2530, bottom: 1130 },
    cols: 12,
    rows: 5,
    durationMs: 1000
  })
  assert.equal(res2.success, true)
  const win2 = createdWindows[1]
  await new Promise(resolve => setTimeout(resolve, 1150))
  assert.equal(win2.closed, true)
  assert.equal(controller.getInventoryGridPreviewWindow(), null)
})

test('国服与国际服 IPC 策略均放行画面网格预览与校准预览叠层通道，且废弃闪框预览通道已清理', () => {
  const cn = serverContext('cn')
  const intl = serverContext('international')
  assert.equal(serverChannelFailure(cn, 'window-capture-region-preview', false, [{}]), null)
  assert.equal(serverChannelFailure(intl, 'window-capture-region-preview', false, [{}]), null)
  assert.equal(serverChannelFailure(cn, 'window-preview-calibration', false, [{}]), null)
  assert.equal(serverChannelFailure(intl, 'window-preview-calibration', false, [{}]), null)
  assert.equal(serverChannelFailure(cn, 'window-close-calibration-preview', false, []), null)
  assert.equal(serverChannelFailure(intl, 'window-close-calibration-preview', false, []), null)
  const preloadSrc = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const windowIpcSrc = readFileSync(new URL('../electron/modules/ipc/window.js', import.meta.url), 'utf8')
  assert.doesNotMatch(preloadSrc, /preview-inventory-grid|close-inventory-grid-preview/)
  assert.doesNotMatch(windowIpcSrc, /preview-inventory-grid|close-inventory-grid-preview/)
})

test('存取入库页背包网格重校准入口仅收集 inventory.grid 且支持已校准/未校准双向流程', async () => {
  const unconfigured = collectInventoryGridConfigurationIssues({
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    inventory: { startPos: { x: 0, y: 0 }, slotSize: { w: 0, h: 0 } }
  })
  assert.equal(unconfigured.ok, false)
  assert.deepEqual(unconfigured.issues.map(item => item.id), ['inventory.grid'])
  assert.equal(unconfigured.issues[0].state, 'missing')

  const validInventory = { startPos: { x: 1725, y: 815 }, slotSize: { w: 70, h: 70 } }
  const configured = collectInventoryGridConfigurationIssues({
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    inventory: validInventory
  })
  assert.equal(configured.ok, true)
  assert.equal(configured.issues.length, 0)

  // 已校准状态主动点击重新校准：强制打开弹窗，仅聚焦 inventory.grid，校准后可一键完成
  setActivePinia(createPinia())
  const guide = useConfigurationGuideStore()
  let completedCount = 0
  let currentInventory = { ...validInventory }
  const openRes = guide.open({
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '重新校准背包网格',
    continueLabel: '完成',
    closeOnly: true,
    focusIssueId: 'inventory.grid',
    forcedIssues: [suspectedInventoryGridIssue(CONFIGURATION_MODULES.bag, CONFIGURATION_ACTIONS.start)],
    collect: () => collectInventoryGridConfigurationIssues({
      moduleId: CONFIGURATION_MODULES.bag,
      actionId: CONFIGURATION_ACTIONS.start,
      inventory: currentInventory
    }),
    onComplete: () => { completedCount += 1 }
  })
  assert.equal(openRes.configurationRequired, true)
  assert.equal(guide.visible, true)
  assert.equal(guide.remainingCount, 1)
  assert.deepEqual(guide.issues.map(item => item.id), ['inventory.grid'])
  assert.equal(guide.issues[0].state, 'suspect')
  assert.equal(guide.canContinue, false)

  // 模拟用户在弹窗内重新定位或框选保存背包网格
  currentInventory = { startPos: { x: 1730, y: 820 }, slotSize: { w: 71, h: 71 } }
  guide.markIssueConfigured('inventory.grid')
  assert.equal(guide.remainingCount, 0)
  assert.equal(guide.canContinue, true)
  const finishRes = await guide.continueAction()
  assert.equal(finishRes.success, true)
  assert.equal(guide.visible, false)
  assert.equal(completedCount, 1)

  // 未校准状态点击校准网格：不需要 forcedIssues，写入新网格后即可完成
  currentInventory = { startPos: { x: 0, y: 0 }, slotSize: { w: 0, h: 0 } }
  guide.open({
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '校准背包网格',
    continueLabel: '完成',
    closeOnly: true,
    focusIssueId: 'inventory.grid',
    forcedIssues: [],
    collect: () => collectInventoryGridConfigurationIssues({
      moduleId: CONFIGURATION_MODULES.bag,
      actionId: CONFIGURATION_ACTIONS.start,
      inventory: currentInventory
    })
  })
  assert.equal(guide.visible, true)
  assert.equal(guide.issues[0].state, 'missing')
  currentInventory = { startPos: { x: 1725, y: 815 }, slotSize: { w: 70, h: 70 } }
  guide.markIssueConfigured('inventory.grid')
  assert.equal(guide.canContinue, true)
  await guide.continueAction()
  assert.equal(guide.visible, false)

  // 校验 BagView.vue 与 InventoryGridConfigurationField.vue 集成约定
  const bagViewSrc = readFileSync(new URL('../src/domains/bag/BagView.vue', import.meta.url), 'utf8')
  assert.match(bagViewSrc, /label="本机画像"\s+class="module-summary-item"/)
  assert.match(bagViewSrc, /背包网格[\s\S]*?openInventoryGridRecalibration/)
  assert.match(bagViewSrc, /runWithConfigurationGuide/)
  assert.match(bagViewSrc, /collectInventoryGridConfigurationIssues/)
  assert.match(bagViewSrc, /isInventoryGridConfigured \? '重新校准' : '校准网格'/)

  const fieldSrc = readFileSync(new URL('../src/components/configuration/InventoryGridConfigurationField.vue', import.meta.url), 'utf8')
  assert.match(fieldSrc, /一键重新定位…/)
  assert.match(fieldSrc, /手动重新框选/)
  assert.match(fieldSrc, /画面网格预览/)
  assert.doesNotMatch(fieldSrc, /游戏内闪框预览/)
})

test('gridPreviewStage: 预览网格舞台锁定截图自然宽高比杜绝横向拉伸，且手动框选更新后自动刷新已展开预览', () => {
  // 1) 正方形 12×12 仓库截图（含 28px padding -> 1256×1256）严格锁定 1:1
  const squareRatio = computePreviewAspectRatio({ left: 2, top: 260, right: 1258, bottom: 1516 }, 1)
  assert.equal(squareRatio, 1)
  assert.deepEqual(buildGridPreviewStageStyle(squareRatio), {
    aspectRatio: '1',
    width: 'min(100%, calc(36vh * 1))'
  })

  // 2) 君锋镇 12×11 奖励网格（1262×1158）与 12×5 原生背包（1256×556）按实际裁剪框锁定比例
  const junfengRatio = computePreviewAspectRatio({ left: 0, top: 0, right: 1262, bottom: 1158 }, 12 / 11)
  assert.ok(Math.abs(junfengRatio - 1262 / 1158) < 1e-5)
  const invRatio = computePreviewAspectRatio({ left: 0, top: 0, right: 1256, bottom: 556 }, 12 / 5)
  assert.ok(Math.abs(invRatio - 1256 / 556) < 1e-5)
  assert.equal(computePreviewAspectRatio(null, 12 / 5), 12 / 5)

  // 3) 区域签名与自动刷新状态机：手动框选更新 region -> refresh；一键定位同区确认 -> keep；清空 -> clear；未展开 -> none
  const autoSig = buildRegionSignature({ left: 30, top: 288, right: 1230, bottom: 1488 })
  const manualSig = buildRegionSignature({ left: 32, top: 294, right: 1219, bottom: 1484 })
  assert.equal(autoSig, '30,288,1230,1488')
  assert.notEqual(autoSig, manualSig)
  assert.equal(shouldAutoRefreshSavedPreview({ hasPreview: false, previewRegionSignature: autoSig, nextRegionSignature: manualSig }), 'none')
  assert.equal(shouldAutoRefreshSavedPreview({ hasPreview: true, previewRegionSignature: autoSig, nextRegionSignature: autoSig }), 'keep')
  assert.equal(shouldAutoRefreshSavedPreview({ hasPreview: true, previewRegionSignature: autoSig, nextRegionSignature: manualSig }), 'refresh')
  assert.equal(shouldAutoRefreshSavedPreview({ hasPreview: true, previewRegionSignature: autoSig, nextRegionSignature: '' }), 'clear')

  // 4) 全项目三大网格预览组件契约护栏：严禁再使用 object-fit: contain 导致黑边错位，必须接入自动刷新
  for (const rel of [
    '../src/components/configuration/StashGridConfigurationField.vue',
    '../src/components/configuration/InventoryGridConfigurationField.vue',
    '../src/domains/faustus/FaustusView.vue'
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.match(src, /class="grid-preview-viewport"/, `${rel} 应包裹 .grid-preview-viewport 居中黑底视口`)
    assert.match(src, /buildGridPreviewStageStyle/, `${rel} 应通过 buildGridPreviewStageStyle 锁定舞台宽高比`)
    assert.match(src, /shouldAutoRefreshSavedPreview/, `${rel} 应在已保存区域变更时自动刷新已展开预览`)
    assert.doesNotMatch(src, /\.grid-preview-stage[\s\S]{0,180}object-fit:\s*contain/, `${rel} 禁止在 .grid-preview-stage 内使用 object-fit: contain`)
  }
})
