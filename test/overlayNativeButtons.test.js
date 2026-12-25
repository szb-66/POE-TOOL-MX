import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { load } from 'cheerio'
import {
  CHAOS_CONTROL_DIP_SIZE,
  CHAOS_CONTROL_MAX_DIP_SIZE,
  normalizeControlDipSize
} from '../electron/modules/chaosRecipe/controlOverlayPosition.js'
import {
  BAG_OVERLAY_MAX_SIZE,
  BAG_OVERLAY_SIZE,
  createBagOverlayController,
  normalizeBagOverlaySize
} from '../electron/modules/window/bagOverlay.js'
import {
  interactiveRectsEqual,
  isPointInInteractiveRects,
  normalizeInteractiveRects
} from '../electron/modules/window/overlayDrag.js'
import {
  SANCTUM_CONTROL_DEFAULT_SIZE,
  SANCTUM_CONTROL_MAX_SIZE,
  SanctumControlOverlay,
  normalizeSanctumControlSize
} from '../electron/modules/sanctum/controlOverlay.js'

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')
const readBinary = (relativePath) => readFileSync(new URL(relativePath, import.meta.url))

function readPngDimensions(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', '文件应为有效 PNG')
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  }
}

test('游戏原生风格独立浮窗按钮素材已裁切入库、三态对齐且移除未使用图标素材', () => {
  const wideAssets = [
    '../src/assets/images/overlay-buttons/poe-btn-wide-normal.png',
    '../src/assets/images/overlay-buttons/poe-btn-wide-hover.png',
    '../src/assets/images/overlay-buttons/poe-btn-wide-pressed.png'
  ]
  for (const rel of wideAssets) {
    assert.equal(existsSync(new URL(rel, import.meta.url)), true, `${rel} 应存在`)
    assert.deepEqual(readPngDimensions(readBinary(rel)), { width: 608, height: 112 }, '长按钮三态应裁切并统一缩放至 608×112 像素对齐')
  }

  // P2-3：未使用的方形图标素材应已彻底清理，避免打入构建产物
  assert.equal(existsSync(new URL('../src/assets/images/overlay-buttons/poe-btn-icon-normal.png', import.meta.url)), false)
})

test('overlay-buttons.less 通过 border-image 三段切片实现端帽不拉伸、字号自适应与三态/禁用态样式', () => {
  const indexLess = readSource('../src/styles/index.less')
  const btnLess = readSource('../src/styles/overlay-buttons.less')

  assert.match(indexLess, /@import '\.\/overlay-buttons\.less';/)
  assert.match(btnLess, /--poe-btn-font-size:\s*var\(--overlay-font-size,\s*12px\);/)
  assert.match(btnLess, /--poe-btn-height:\s*calc\(var\(--poe-btn-font-size\)\s*\*\s*2\.5\);/)
  assert.match(btnLess, /--poe-btn-cap-width:\s*calc\(var\(--poe-btn-height\)\s*\*\s*0\.25\);/)
  assert.match(btnLess, /border-image-slice:\s*0 28 0 28 fill;/)
  assert.match(btnLess, /border-image-width:\s*0 var\(--poe-btn-cap-width\);/)
  assert.match(btnLess, /poe-btn-wide-normal\.png/)
  assert.match(btnLess, /poe-btn-wide-hover\.png/)
  assert.match(btnLess, /poe-btn-wide-pressed\.png/)
  assert.match(btnLess, /filter:\s*saturate\(0\.2\)\s*brightness\(0\.62\)/)
  assert.doesNotMatch(btnLess, /poe-btn-icon-normal\.png/)
  assert.doesNotMatch(btnLess, /\.poe-overlay-icon-btn/)
})

test('仅独立悬浮按钮浮窗采用游戏原生风格，带面板浮窗与主窗口/设置页保持原样', () => {
  const bagView = readSource('../src/domains/bag/BagStashOverlayView.vue')
  const chaosView = readSource('../src/domains/shop/ChaosRecipeControlOverlayView.vue')
  const sanctumView = readSource('../src/domains/sanctum/SanctumControlOverlayView.vue')

  for (const [name, src] of [['BagStashOverlayView', bagView], ['ChaosRecipeControlOverlayView', chaosView], ['SanctumControlOverlayView', sanctumView]]) {
    assert.match(src, /poe-overlay-btn/, `${name} 应使用 .poe-overlay-btn`)
    assert.match(src, /useOverlayFontScale/, `${name} 应响应全局浮窗字号缩放（P2-2）`)
    assert.match(src, /collectVisibleInteractiveRects/, `${name} 应上报可见交互矩形以支持透明缝隙穿透（P2-1）`)
  }

  // P0-1：取件浮窗配方菜单自适应内容宽度并联合上报窗口尺寸
  assert.match(chaosView, /ref="recipeMenu"/)
  assert.match(chaosView, /grid-template-columns:\s*repeat\(7,\s*max-content\)/)
  assert.doesNotMatch(chaosView, /min-width:\s*350px/)
  assert.match(chaosView, /recipeMenu\.value\?\.getBoundingClientRect/)

  // P1-2：取件浮窗 scoped 样式不得覆写危险态与禁用态主按钮文字色；仓库取件运行态保持相近暖金形态与稳定宽度
  assert.doesNotMatch(chaosView, /button\.primary\s*\{\s*color:/m)
  assert.match(chaosView, /button\.primary:not\(:disabled\):not\(\.danger\):not\(:hover\):not\(:active\)/)
  assert.match(chaosView, /button\.primary\.is-running,\s*button\.primary\.is-running:disabled/s)
  assert.match(chaosView, /button\.stash-pickup-btn/)

  // P1-1 / P2-2：背包与圣所按钮高度随字号动态缩放，容器自适应 max-content，背包入库中不再附带快捷键提示
  assert.match(bagView, /--poe-btn-height:\s*max\(52px,\s*calc\(var\(--overlay-font-size/)
  assert.match(bagView, /min-width:\s*max\(144px,/)
  assert.doesNotMatch(bagView, /overlay-kbd|stashing-text|急停/)
  assert.match(bagView, /resizeOverlay/)
  assert.match(sanctumView, /--poe-btn-height:\s*max\(48px,\s*calc\(var\(--overlay-font-size/)
  assert.match(sanctumView, /resizeControlOverlay/)

  // P2-4：圣所采集运行中态采用暖金呼吸态，与不可用禁用态区分
  assert.match(sanctumView, /'is-running':\s*state\.running\s*\|\|\s*starting/)
  assert.match(sanctumView, /button\.is-running,\s*button\.is-running:disabled/s)
  assert.match(sanctumView, /@keyframes\s+sanctum-running-breathe/)

  // 带面板浮窗与主窗口/设置页保持原样，不混入 .poe-overlay-btn
  for (const rel of [
    '../src/domains/priceCheck/PriceCheckOverlayView.vue',
    '../src/domains/overlay/components/OverlayContent.vue',
    '../src/domains/overlay/components/OverlayMapStats.vue',
    '../src/domains/overlay/components/OverlayFailureBanner.vue',
    '../src/domains/settings/CoordinatePickerView.vue',
    '../src/domains/settings/panels/OverlaySettingsPanel.vue',
    '../src/domains/settings/panels/GeneralSettingsPanel.vue',
    '../src/domains/bag/BagView.vue',
    '../src/domains/shop/ChaosRecipePanel.vue',
    '../src/components/Layout/MainLayout.vue'
  ]) {
    assert.doesNotMatch(readSource(rel), /poe-overlay-(?:icon-)?btn/, `${rel} 不应混入独立浮窗按钮样式`)
  }

  // 确认拖拽与点击防穿透契约保持不变
  assert.match(bagView, /-webkit-app-region:\s*no-drag/)
  assert.match(bagView, /@pointerdown\.stop\.prevent="startStashFromPointer"/)
  assert.match(chaosView, /ResizeObserver\(reportContentSize\)/)
})

test('三处独立浮窗主进程尺寸规范化支持 150% 字号与长文案扩容且兼容默认尺寸', () => {
  // 取件浮窗：默认上限保持 560x88，弹性上限允许 150% 字号与 7 项带计数菜单完整展开
  assert.deepEqual(normalizeControlDipSize({ width: 900, height: 120 }), CHAOS_CONTROL_DIP_SIZE)
  assert.deepEqual(normalizeControlDipSize({ width: 880, height: 112 }, CHAOS_CONTROL_MAX_DIP_SIZE), { width: 880, height: 112 })
  assert.deepEqual(normalizeControlDipSize({ width: 9999, height: 9999 }, CHAOS_CONTROL_MAX_DIP_SIZE), CHAOS_CONTROL_MAX_DIP_SIZE)

  // 背包入库浮窗：保底 188x64，入库中急停提示/长快捷键/150% 字号可联动扩容至 480x120
  assert.deepEqual(normalizeBagOverlaySize({ width: 120, height: 40 }), BAG_OVERLAY_SIZE)
  assert.deepEqual(normalizeBagOverlaySize({ width: 268, height: 84 }), { width: 268, height: 84 })
  assert.deepEqual(normalizeBagOverlaySize({ width: 999, height: 999 }), BAG_OVERLAY_MAX_SIZE)

  // 圣所采集浮窗：支持 220..520 x 48..120 联动缩放
  assert.deepEqual(normalizeSanctumControlSize({ width: 340, height: 78 }), { width: 340, height: 78 })
  assert.deepEqual(normalizeSanctumControlSize({ width: 999, height: 999 }), SANCTUM_CONTROL_MAX_SIZE)
  assert.deepEqual(normalizeSanctumControlSize(null), SANCTUM_CONTROL_DEFAULT_SIZE)
})

test('交互命中矩形工具准确区分按钮热区与透明缝隙，并支持空列表兜底', () => {
  const bounds = { x: 100, y: 200, width: 300, height: 80 }
  assert.equal(isPointInInteractiveRects({ x: 150, y: 240 }, bounds, []), true)
  assert.equal(isPointInInteractiveRects({ x: 50, y: 240 }, bounds, []), false)

  const rects = normalizeInteractiveRects([
    { x: 4.2, y: 8.9, width: 22.1, height: 50.4 },
    { x: 34, y: 8, width: 120, height: 36 },
    { x: 0, y: 0, width: 0, height: 20 }
  ])
  assert.equal(rects.length, 2)
  assert.equal(interactiveRectsEqual(rects, [{ x: 4, y: 8, width: 23, height: 51 }, { x: 34, y: 8, width: 120, height: 36 }]), true)

  // 命中拖动柄与按钮
  assert.equal(isPointInInteractiveRects({ x: 112, y: 220 }, bounds, rects), true)
  assert.equal(isPointInInteractiveRects({ x: 180, y: 220 }, bounds, rects), true)
  // 命中拖动柄与按钮之间的透明缝隙 -> 返回 false（应穿透给游戏）
  assert.equal(isPointInInteractiveRects({ x: 130, y: 220 }, bounds, rects), false)
  // 命中右侧透明留白 -> 返回 false（应穿透给游戏）
  assert.equal(isPointInInteractiveRects({ x: 360, y: 250 }, bounds, rects), false)
})

test('背包入库浮窗控制器支持内容联动扩容、边界夹取与透明缝隙穿透（禁用 forward: true）', (t) => {
  let cursor = { x: 1715, y: 520 }
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
  const windows = []
  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.ignoreCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 11,
        isLoadingMainFrame: () => false,
        send() {}
      })
      windows.push(this)
    }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...b } }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore, options) { this.ignoreCalls.push({ ignore, options }) }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    loadURL() {}
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const display = { id: 1, workArea }
  const ctrl = createBagOverlayController({
    BrowserWindow: MockWindow,
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor
    },
    loadWindowState: () => ({ bagStashOverlayBounds: { x: 1780, y: 500 } }),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })
  t.after(() => ctrl.closeBagStashOverlayWindow())

  ctrl.updateBagStashOverlay({ visible: true, stashing: false, disabled: false, label: '自动入库' })
  const win = windows[0]
  // 历史保存坐标 x=1780 加上 188 宽会冲出 1920 右边界，创建时即自动钳制回可见区域 x=1732
  assert.deepEqual(win.getBounds(), { x: 1732, y: 500, width: 188, height: 64 })

  // P1-1：切换到入库中长文案时扩容至 260x64，且自动向左夹取避免冲出 1920 右边界
  ctrl.resizeBagStashOverlay({ width: 260, height: 64 })
  assert.deepEqual(win.getBounds(), { x: 1660, y: 500, width: 260, height: 64 })
  assert.deepEqual(ctrl.getBagStashOverlaySize(), { width: 260, height: 64 })

  // P2-1：上报可见交互矩形后，透明缝隙穿透、按钮热区可点击，且一律 forward: false
  ctrl.setBagStashOverlayInteractiveRects([
    { x: 6, y: 6, width: 28, height: 52 },
    { x: 42, y: 6, width: 210, height: 52 }
  ])
  cursor = { x: 1660 + 38, y: 500 + 20 } // 拖动柄与按钮之间的透明缝隙
  ctrl.setBagStashOverlayDragging(false)
  assert.deepEqual(win.ignoreCalls.at(-1), { ignore: true, options: { forward: false } })

  cursor = { x: 1660 + 120, y: 500 + 30 } // 按钮本体
  ctrl.setBagStashOverlayDragging(false)
  assert.deepEqual(win.ignoreCalls.at(-1), { ignore: false, options: { forward: false } })

  // 绝不允许出现 forward: true
  assert.equal(win.ignoreCalls.some((c) => c.options?.forward === true), false)

  ctrl.closeBagStashOverlayWindow()
  assert.deepEqual(ctrl.getBagStashOverlaySize(), BAG_OVERLAY_SIZE)
})

test('圣所控制浮窗支持动态尺寸联动与透明缝隙穿透（禁用 forward: true）', (t) => {
  let cursor = { x: 100, y: 100 }
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { id: 1, workArea }
  const windows = []
  const switches = new Set()
  const commandLine = {
    hasSwitch: k => switches.has(k),
    appendSwitch: k => switches.add(k),
    removeSwitch: k => switches.delete(k)
  }
  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.ignoreCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 22,
        isLoadingMainFrame: () => false,
        send() {}
      })
      windows.push(this)
    }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...b } }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop() {}
    setContentProtection() {}
    setIgnoreMouseEvents(ignore, options) { this.ignoreCalls.push({ ignore, options }) }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    loadURL() {}
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }
  const now = Date.now()
  const service = {
    enabled: true,
    state: { controlOverlayBounds: { x: 1700, y: 200 } },
    getState: () => ({
      enabled: true,
      running: true,
      observation: { foreground: true, interfaceMatched: true, receivedAt: now }
    }),
    subscribe: () => () => {},
    persist: () => {}
  }
  const overlay = new SanctumControlOverlay({
    service,
    detection: { subscribe: () => () => {}, registerConsumer() {}, unregisterConsumer() {}, getState: () => ({}) },
    automationLock: { subscribe: () => () => {}, getState: () => ({}) },
    BrowserWindowClass: MockWindow,
    screenApi: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor
    },
    commandLine
  })
  t.after(() => overlay.destroy())

  const win = windows[0]
  assert.ok(win)
  // 150% 字号下扩大到 360x78，自动向左夹取不越 1920 右边界
  overlay.resize(win.webContents, { width: 360, height: 78 })
  assert.deepEqual(win.getBounds(), { x: 1560, y: 200, width: 360, height: 78 })

  overlay.setInteractiveRects(win.webContents, [
    { x: 2, y: 2, width: 28, height: 74 },
    { x: 34, y: 2, width: 320, height: 74 }
  ])
  // 光标在透明缝隙 -> 穿透
  cursor = { x: 1560 + 31, y: 200 + 20 }
  overlay.passthrough.sync()
  assert.deepEqual(win.ignoreCalls.at(-1), { ignore: true, options: { forward: false } })
  // 光标在按钮上 -> 拦截
  cursor = { x: 1560 + 100, y: 200 + 30 }
  overlay.passthrough.sync()
  assert.deepEqual(win.ignoreCalls.at(-1), { ignore: false, options: { forward: false } })
  assert.equal(win.ignoreCalls.some((c) => c.options?.forward === true), false)
})

test('三处独立悬浮按钮浮窗 SSR 渲染验证类名与精简布局结构', async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const [
    { default: BagStashOverlayView },
    { default: SanctumControlOverlayView },
    { default: ChaosRecipeControlOverlayView }
  ] = await Promise.all([
    vite.ssrLoadModule('/src/domains/bag/BagStashOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/sanctum/SanctumControlOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/shop/ChaosRecipeControlOverlayView.vue')
  ])

  const bagHtml = load(await renderToString(createSSRApp(BagStashOverlayView)))
  assert.equal(bagHtml('button.poe-overlay-btn').length, 1)
  assert.equal(bagHtml('.overlay-kbd').length, 0)

  const sanctumHtml = load(await renderToString(createSSRApp(SanctumControlOverlayView)))
  assert.equal(sanctumHtml('button.poe-overlay-btn').length, 1)

  const chaosHtml = load(await renderToString(createSSRApp(ChaosRecipeControlOverlayView)))
  assert.equal(chaosHtml('.control-shell .control-stack .button-row').length, 1)
  // 未开启商店配方（含仅仓库取件模式）时，不渲染工具行与破坏排版的下方状态信息条
  assert.equal(chaosHtml('.control-shell .control-stack .utility-row').length, 0)
  assert.equal(chaosHtml('.control-shell .control-stack .status-message').length, 0)
})
