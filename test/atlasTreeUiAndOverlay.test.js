import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import { buildAtlasGraph, decodeAtlasTreeUrl, encodeAtlasTreeUrl } from '../src/utils/atlasTree/index.js'
import { ATLAS_TREE_STORAGE_KEY, ATLAS_TREE_VERSION, useAtlasTreeStore } from '../src/stores/atlasTree.js'
import { createAtlasTreeOverlayController } from '../electron/modules/window/atlasTreeOverlay.js'
import { MAIN_WINDOW_TITLE, WINDOW_TITLES } from '../electron/modules/window/createAppWindow.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
const GRAPH = buildAtlasGraph(SNAPSHOT)

function readRepo(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8')
}

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    dump: () => Object.fromEntries(map.entries())
  }
}

function createFakeBrowserWindowClass() {
  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 460,
        height: options.height ?? 360
      }
      this.visible = Boolean(options.show ?? true)
      this.opacity = options.opacity ?? 1
      this.ignoreMouse = false
      this.destroyed = false
      this.calls = []
      this.sentMessages = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: instances.length + 1,
        send: (channel, payload) => this.sentMessages.push({ channel, payload }),
        isLoadingMainFrame: () => false,
        setWindowOpenHandler: () => {}
      })
      instances.push(this)
    }
    setTitle(value) { this.title = value }
    getTitle() { return this.title }
    setAlwaysOnTop(...args) { this.calls.push(['alwaysOnTop', ...args]) }
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouse = ignore; this.calls.push(['ignoreMouse', ignore, opts]) }
    setOpacity(value) { this.opacity = value; this.calls.push(['opacity', value]) }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true; this.calls.push(['showInactive']) }
    hide() { this.visible = false; this.calls.push(['hide']) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }
  return { FakeBrowserWindow, instances }
}

function extractExposedApiFromPreload(relPath) {
  const code = readRepo(relPath)
  let exposedName = null
  let exposedApi = null
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposedName = name
        exposedApi = api
      }
    },
    ipcRenderer: {
      invoke: () => Promise.resolve(null),
      send: () => {},
      sendSync: () => ({ id: 'cn', capabilities: {} }),
      on: () => {},
      removeListener: () => {}
    },
    webUtils: { getPathForFile: () => '' }
  }
  const sandbox = {
    require: (id) => {
      if (id === 'electron') return mockElectron
      throw new Error(`Unexpected require: ${id}`)
    },
    module: { exports: {} },
    exports: {},
    console,
    process
  }
  vm.runInNewContext(code, sandbox, { filename: relPath })
  return { exposedName, exposedApi }
}

test('AtlasTree Store: 策略求解、多方案保存/切换/重命名/删除、官方链接导入导出与双语切换', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const store = useAtlasTreeStore()

  await store.ensureLoaded({ graphOverride: GRAPH, storageOverride: storage })

  assert.equal(store.loaded, true)
  assert.equal(store.plans.length, 1)
  assert.ok(store.usedPoints > 0 && store.usedPoints <= 125)
  assert.equal(store.activePlan.treeVersion, ATLAS_TREE_VERSION)
  assert.ok(store.activePlan.hash.length > 10)

  // 1. 切换主玩法与点数预算实时重算
  store.selectMainStrategy('essence')
  assert.equal(store.mainStrategyId, 'essence')
  assert.equal(store.mode, 'guided')
  assert.ok(store.usedPoints <= 125)

  store.setBudget(65)
  assert.equal(store.budget, 65)
  assert.ok(store.usedPoints <= 65)

  // 2. 副模块互斥自动消解（红王 vs 蓝王）
  store.toggleSecondaryModule('eater_of_worlds')
  assert.ok(store.secondaryModuleIds.includes('eater_of_worlds'))
  store.toggleSecondaryModule('searing_exarch')
  assert.ok(store.secondaryModuleIds.includes('searing_exarch'))
  assert.equal(store.secondaryModuleIds.includes('eater_of_worlds'), false)
  assert.ok(store.conflictNotes.length > 0)

  // 3. 多方案 CRUD 与持久化（同步保存 hash、语义配置、treeVersion）
  const created = store.createPlan('精华开荒 65 点')
  assert.equal(store.plans.length, 2)
  assert.equal(store.activePlanId, created.id)
  assert.equal(created.treeVersion, '3.30')
  assert.equal(created.hash, store.encodedLink.hash)

  assert.equal(store.renamePlan(created.id, '精华速刷方案'), true)
  assert.equal(store.activePlan.name, '精华速刷方案')

  const firstPlanId = store.plans.find((p) => p.id !== created.id).id
  assert.equal(store.selectPlan(firstPlanId), true)
  assert.equal(store.activePlanId, firstPlanId)

  const persisted = JSON.parse(storage.getItem(ATLAS_TREE_STORAGE_KEY))
  assert.equal(persisted.treeVersion, '3.30')
  assert.equal(persisted.plans.length, 2)
  assert.ok(persisted.plans.every((p) => p.treeVersion === '3.30' && typeof p.hash === 'string'))

  assert.equal(store.deletePlan(created.id), true)
  assert.equal(store.plans.length, 1)
  assert.equal(store.deletePlan(firstPlanId), false, '最后一个方案不得删除')

  // 4. 手动点亮、取消、33 变体切换与撤销
  store.clearBoard()
  assert.equal(store.usedPoints, 0)
  assert.equal(store.mode, 'manual')

  // 点亮变体大点 44063（占卜宝库）自动补齐最短路径
  const addRes = store.toggleNode('44063')
  assert.equal(addRes.changed, true)
  assert.equal(addRes.action, 'add')
  assert.ok(store.allocatedSet.has('44063'))
  const variantNode = GRAPH.getNode('44063')
  const altEffect = variantNode.variantEffects.find((ef) => ef.effect !== store.variants['44063'])
  assert.ok(altEffect, '变体大点 44063 应存在多个可选效果')

  assert.equal(store.setVariantEffect('44063', altEffect.effect), true)
  assert.equal(store.variants['44063'], altEffect.effect)
  assert.equal(store.overlaySnapshot.variants['44063'], altEffect.effect)

  // 导出官方链接并重新导入校验无损还原
  const exportedUrl = store.encodedLink.intlUrl
  const decoded = decodeAtlasTreeUrl(exportedUrl, GRAPH)
  assert.equal(decoded.ok, true)
  assert.equal(decoded.variants['44063'], altEffect.effect)

  store.clearBoard()
  assert.equal(store.usedPoints, 0)
  const imported = store.importOfficialUrl(exportedUrl)
  assert.equal(imported.ok, true)
  assert.ok(store.allocatedSet.has('44063'))
  assert.equal(store.variants['44063'], altEffect.effect)

  // 撤销恢复到清空态
  assert.equal(store.undo(), true)
  assert.equal(store.usedPoints, 0)

  // 双语切换同步到统计摘要与悬浮窗快照
  store.selectMainStrategy('strongboxes')
  store.setLang('en')
  assert.equal(store.lang, 'en')
  assert.equal(store.overlaySnapshot.lang, 'en')
  assert.ok(store.statsSummary.length > 0)
  assert.match(store.statsSummary[0].label, /[A-Za-z]/)

  store.setLang('zh')
  assert.equal(store.lang, 'zh')
  assert.match(store.statsSummary[0].label, /[\u4e00-\u9fa5]/)
})

test('Electron Preload 对称暴露断言: preload.cjs 与 overlayPreload.cjs 完整对称暴露 atlasTreeOverlay API', () => {
  const mainPreload = extractExposedApiFromPreload('electron/preload.cjs')
  const overlayPreload = extractExposedApiFromPreload('electron/overlayPreload.cjs')

  assert.equal(mainPreload.exposedName, 'electronAPI')
  assert.equal(overlayPreload.exposedName, 'electronAPI')
  assert.ok(mainPreload.exposedApi.atlasTreeOverlay, 'preload.cjs 必须暴露 atlasTreeOverlay')
  assert.ok(overlayPreload.exposedApi.atlasTreeOverlay, 'overlayPreload.cjs 必须对称暴露 atlasTreeOverlay')

  const mainKeys = Object.keys(mainPreload.exposedApi.atlasTreeOverlay).sort()
  const overlayKeys = Object.keys(overlayPreload.exposedApi.atlasTreeOverlay).sort()
  assert.deepEqual(overlayKeys, mainKeys, 'preload.cjs 与 overlayPreload.cjs 的 atlasTreeOverlay 方法集合必须完全对称')

  for (const key of [
    'open',
    'close',
    'update',
    'getState',
    'setOpacity',
    'setClickThrough',
    'move',
    'onState',
    'onStatus'
  ]) {
    assert.equal(typeof mainPreload.exposedApi.atlasTreeOverlay[key], 'function', `preload.cjs 缺少 ${key}`)
    assert.equal(typeof overlayPreload.exposedApi.atlasTreeOverlay[key], 'function', `overlayPreload.cjs 缺少 ${key}`)
  }
})

test('AtlasTreeOverlayController: 独立标题、透明度、点击穿透顶栏自动解锁与无 forward:true 钩子合规', () => {
  const overlaySrc = readRepo('electron/modules/window/atlasTreeOverlay.js')
  assert.doesNotMatch(overlaySrc, /setIgnoreMouseEvents\([^)]*forward:\s*true/, 'atlasTreeOverlay.js 不得使用 setIgnoreMouseEvents(..., { forward: true })')
  assert.match(overlaySrc, /createOverlayWindowOptions\(/, '必须使用 createOverlayWindowOptions')
  assert.match(overlaySrc, /lockWindowTitle\(/, '必须锁定独立标题')

  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const mainWindow = new FakeBrowserWindow({ title: MAIN_WINDOW_TITLE })
  let cursorPoint = { x: 100, y: 100 }
  const saved = {}
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => cursorPoint
  }

  const ctrl = createAtlasTreeOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen,
    loadWindowState: () => saved,
    saveWindowState: (patch) => Object.assign(saved, patch),
    installExternalLinkPolicy: () => {},
    getMainWindow: () => mainWindow
  })

  const snapshot = { usedPoints: 125, maxPoints: 150, allocatedNodeIds: ['8132'], variants: {}, lang: 'zh' }
  ctrl.openAtlasTreeOverlay(snapshot, { opacity: 80 })
  const win = instances.at(-1)
  assert.equal(win.options.title, WINDOW_TITLES.ATLAS_TREE_OVERLAY)
  assert.equal(win.getTitle(), WINDOW_TITLES.ATLAS_TREE_OVERLAY)
  assert.equal(win.options.resizable, true)
  assert.equal(win.options.maximizable, false, '迷你悬浮参考窗必须禁用双击最大化')
  if (process.platform === 'win32') {
    assert.equal(win.options.type, 'toolbar')
  }

  win.webContents.emit('did-finish-load')
  assert.equal(win.isVisible(), true)
  assert.equal(win.opacity, 0.8)

  // 开启点击穿透：鼠标在画布主体区域 -> 穿透生效；鼠标移入顶栏控制条 -> 自动解除穿透以防锁死
  const bounds = win.getBounds()
  cursorPoint = { x: bounds.x + 120, y: bounds.y + 180 }
  ctrl.setAtlasTreeOverlayClickThrough(true)
  assert.equal(win.ignoreMouse, true, '鼠标在画布区域时应启用点击穿透')

  cursorPoint = { x: bounds.x + 120, y: bounds.y + 16 }
  ctrl.setAtlasTreeOverlayClickThrough(true)
  assert.equal(win.ignoreMouse, false, '鼠标移至顶栏控制条时必须自动解除穿透以保证随时可操作')

  ctrl.setAtlasTreeOverlayOpacity(75)
  assert.equal(win.opacity, 0.75)
  assert.equal(saved.atlasTreeOverlayOpacity, 75)

  // 推送新快照至悬浮窗（含完整 variants 映射）
  const variantSnapshot = {
    ...snapshot,
    usedPoints: 130,
    allocatedNodeIds: ['8132', '12826'],
    variants: { '12826': 13897 }
  }
  ctrl.updateAtlasTreeOverlay(variantSnapshot)
  const sentVariantMsg = win.sentMessages.find(
    (m) => m.channel === 'atlas-tree-overlay:state' && m.payload.snapshot?.usedPoints === 130
  )
  assert.ok(sentVariantMsg, '浮窗应收到更新后的状态快照')
  assert.deepEqual(sentVariantMsg.payload.snapshot.variants, { '12826': 13897 }, '推送给浮窗的 variants 必须完整无损到达')

  // 关闭穿透恢复画布交互
  cursorPoint = { x: bounds.x + 120, y: bounds.y + 180 }
  ctrl.setAtlasTreeOverlayClickThrough(false)
  assert.equal(win.ignoreMouse, false)

  // 关闭窗口后状态回传主窗口
  ctrl.closeAtlasTreeOverlay()
  assert.equal(win.isDestroyed(), true)
  assert.equal(ctrl.getAtlasTreeOverlayState().open, false)
  assert.ok(mainWindow.sentMessages.some((m) => m.channel === 'atlas-tree-overlay:status' && m.payload.open === false))
})

test('地图页新 Tab 注册、懒加载隔离与纯只读悬浮参考窗契约校验', () => {
  const mapView = readRepo('src/domains/map/MapView.vue')
  assert.match(mapView, /name:\s*'atlas',\s*label:\s*'异界地图'/)
  assert.match(mapView, /name:\s*'heist',\s*label:\s*'契约蓝图'/)
  assert.match(mapView, /name:\s*'atlas-tree',\s*label:\s*'异界天赋'/)
  assert.match(mapView, /defineAsyncComponent\(\(\)\s*=>\s*import\('\.\/components\/AtlasTreeWorkspace\.vue'\)\)/, '异界天赋页必须按需懒加载')
  assert.doesNotMatch(mapView, /<h1\b/i)
  assert.doesNotMatch(mapView, /<select\b|<input[^>]*type=["']range["']/i)

  const wizardSrc = readRepo('src/domains/map/components/AtlasTreeWizardPanel.vue')
  assert.doesNotMatch(wizardSrc, /<select\b|<input[^>]*type=["']range["']|<h1\b/i, '向导面板不得使用原生 select/range 或 h1')
  assert.match(wizardSrc, /<el-slider\b/, '点数微调必须使用 el-slider')
  assert.match(wizardSrc, /<el-select\b/, '方案选择必须使用 el-select')
  assert.doesNotMatch(wizardSrc, /startMapRolling|mapTracker|priceCheck|stashValuation/i, '异界天赋页须完全独立，不得耦合洗图/地图追踪/市价库')

  // 主操作 CTA 断言：游戏内参考窗作为独立暖金主操作展示，且不重复出现在小按钮排中
  assert.match(wizardSrc, /class="overlay-primary-cta"/, '必须提供独立醒目的游戏内参考窗主按钮 CTA')
  assert.match(wizardSrc, /打开游戏内参考窗/, '主按钮文案应清晰提示打开游戏内参考窗')
  assert.match(wizardSrc, /<Monitor \/>/, '主按钮应带清晰显示器图标')
  const toolbarSection = wizardSrc.match(/<div class="toolbar-actions">[\s\S]*?<\/div>/)?.[0] || ''
  assert.doesNotMatch(toolbarSection, /迷你参考窗|参考窗|handleToggleOverlay/, '小按钮排不得再保留重复的低权重迷你参考窗入口')

  // 紧凑 3 行纯只读「刷图配套」卡片契约：位于 ③ 下方、④ 上方，纯只读不绑点击复制，且不进入迷你参考窗
  const idxSecondary = wizardSrc.indexOf('③ 副玩法与通用增益')
  const idxMapSetup = wizardSrc.indexOf('wizard-section--map-setup')
  const idxMetrics = wizardSrc.indexOf('④ 实时指标与汇总')
  assert.ok(idxSecondary > 0 && idxMapSetup > idxSecondary && idxMetrics > idxMapSetup, '刷图配套卡片必须位于 ③ 副玩法下方、④ 实时指标上方')
  const mapSetupSection = wizardSrc.match(/<section class="wizard-section wizard-section--map-setup">[\s\S]*?<\/section>/)?.[0] || ''
  assert.ok(mapSetupSection.length > 0)
  assert.doesNotMatch(mapSetupSection, /@click|clipboard|copy/i, '刷图配套卡片必须为纯只读展示，不得添加点击复制')

  // 画布多选变体防误选、只读悬浮窗已选变体渲染与右键排除契约
  const canvasSrc = readRepo('src/domains/map/components/AtlasTreeCanvas.vue')
  const variantClickBlock = canvasSrc.match(/if \(hit\.isVariant\) \{[\s\S]*?return\s*\}/)?.[0] || ''
  assert.ok(variantClickBlock.includes('openVariantPopoverForNode(hit.id)'), '点击变体节点应打开变体浮层')
  assert.doesNotMatch(variantClickBlock, /emit\('toggle-node'/, '点击未点亮变体大点绝不得提前点亮节点')
  assert.match(canvasSrc, /activeVariantSelectedEffectId\s*===\s*opt\.effect/, '变体选项选中态必须基于已点亮节点的已选变体判定，未点亮时全部呈未选中态')
  assert.match(canvasSrc, /v-if="activeVariantIsAllocated"[\s\S]*?取消此节点/, '未点亮变体预览浮层不得显示取消此节点按钮')
  assert.match(canvasSrc, /event\.key === 'Escape'/, '变体浮层应支持按 Esc 关闭')
  assert.match(canvasSrc, /@contextmenu\.prevent="handleContextMenu"/, '画布应拦截右键菜单并处理节点排除')
  assert.match(canvasSrc, /v-if="readonly && hoveredTooltip\.isVariant"[\s\S]*?selectedVariantSummary\.label/, '只读迷你参考窗悬停多选变体节点必须展示具体已选变体名')
  assert.match(canvasSrc, /variants:\s*props\.variants/, 'drawFrame 必须将 variants 传递给 canvasRenderer')

  const rendererSrc = readRepo('src/utils/atlasTree/canvasRenderer.js')
  assert.match(rendererSrc, /getNodeSelectedVariantShortLabel/, '缩放短标签必须为多选变体大点附带具体已选变体名')
  assert.match(rendererSrc, /isExcluded/, '渲染引擎必须绘制右键排除节点的红色禁用标记')

  const overlayView = readRepo('src/domains/map/AtlasTreeOverlayView.vue')
  assert.doesNotMatch(overlayView, /mapSetup|刷图配套/, '刷图配套不得放入迷你悬浮参考窗')
  assert.match(overlayView, /:readonly="true"/, '迷你悬浮参考窗必须以 readonly=true 复用 AtlasTreeCanvas')
  assert.doesNotMatch(overlayView, /-webkit-app-region:\s*drag\b/, '迷你悬浮窗顶栏不得使用 -webkit-app-region: drag，避免拦截 createOverlayDrag 的 pointerdown')
  assert.match(overlayView, /\.atlas-overlay__header\s*\{[\s\S]*?touch-action:\s*none;[\s\S]*?-webkit-app-region:\s*no-drag;/, '迷你悬浮窗顶栏必须声明 touch-action: none 与 -webkit-app-region: no-drag')
  assert.doesNotMatch(overlayView, /generateAndExecuteScript|startMapRolling|sendKeys|mouseClick|autoClick/i, '迷你悬浮窗严禁包含任何自动点击或键鼠模拟调用')
  assert.doesNotMatch(overlayView, /overflow-y:\s*auto|overflow:\s*scroll/i, '迷你悬浮参考窗必须零滚动条')
  assert.match(overlayView, /setClickThrough/, '迷你悬浮窗必须支持点击穿透切换')
  assert.match(overlayView, /setOpacity/, '迷你悬浮窗必须支持透明度调节')

  const overlayCtrlSrc = readRepo('electron/modules/window/atlasTreeOverlay.js')
  assert.match(overlayCtrlSrc, /maximizable:\s*false/, 'atlasTreeOverlay.js 创建窗口时必须显式设置 maximizable: false')

  const routerSrc = readRepo('src/router/index.js')
  assert.match(routerSrc, /path:\s*'\/atlas-tree-overlay'/, '路由必须注册 /atlas-tree-overlay')
  const themeSrc = readRepo('src/theme/mainWindowTheme.js')
  assert.match(themeSrc, /'\/atlas-tree-overlay'/, '主题配置必须包含 /atlas-tree-overlay')

  // 确认零外链 CDN
  for (const rel of [
    'src/utils/atlasTree/sprites.js',
    'src/utils/atlasTree/loader.js',
    'src/utils/atlasTree/canvasRenderer.js',
    'src/domains/map/components/AtlasTreeCanvas.vue',
    'src/domains/map/AtlasTreeOverlayView.vue'
  ]) {
    assert.doesNotMatch(readRepo(rel), /https?:\/\/.*poecdn/i, `${rel} 严禁引用任何外部 CDN`)
  }
})

test('AtlasTree Store 撤销一致性回归: 切换主玩法/预算/互斥副模块后 undo 完整回滚且切方案与重载不丢状态', async () => {
  const storage = createMemoryStorage()
  setActivePinia(createPinia())
  const store = useAtlasTreeStore()
  await store.ensureLoaded({ graphOverride: GRAPH, storageOverride: storage })

  // 记录初始「保险箱暴富」完整基线
  const origPlanId = store.activePlanId
  const origStrategy = store.mainStrategyId
  const origSecondaries = [...store.secondaryModuleIds]
  const origBudget = store.budget
  const origNodes = [...store.allocatedNodeIds]
  const origHash = store.encodedLink.hash

  // 1. 切换主玩法 -> undo：mainStrategyId / secondaryModuleIds / allocatedNodeIds 全部回滚
  store.selectMainStrategy('essence')
  assert.equal(store.mainStrategyId, 'essence')
  assert.notDeepEqual(store.allocatedNodeIds, origNodes)

  assert.equal(store.undo(), true)
  assert.equal(store.mainStrategyId, origStrategy, 'undo 后主玩法必须回滚')
  assert.deepEqual(store.secondaryModuleIds, origSecondaries, 'undo 后副模块必须回滚')
  assert.deepEqual(store.allocatedNodeIds, origNodes, 'undo 后盘面节点必须回滚')
  assert.equal(store.encodedLink.hash, origHash)

  // 2. 切换其他方案再切回：必须仍保持撤销后的原方案，不得被静默覆盖为 essence
  const secondPlan = store.createPlan('临时方案')
  store.selectMainStrategy('blight')
  assert.equal(store.mainStrategyId, 'blight')

  assert.equal(store.selectPlan(origPlanId), true)
  assert.equal(store.mainStrategyId, origStrategy)
  assert.deepEqual(store.secondaryModuleIds, origSecondaries)
  assert.deepEqual(store.allocatedNodeIds, origNodes)
  assert.equal(store.deletePlan(secondPlan.id), true)

  // 3. 切换预算 -> undo：预算与盘面均完整回滚
  store.setBudget(65)
  assert.equal(store.budget, 65)
  assert.ok(store.usedPoints <= 65)
  assert.equal(store.undo(), true)
  assert.equal(store.budget, origBudget)
  assert.deepEqual(store.allocatedNodeIds, origNodes)

  // 4. 切换互斥副模块（蓝王 -> 红王）-> undo：必须回到仅蓝王、绝无互斥双亮
  assert.ok(store.secondaryModuleIds.includes('eater_of_worlds'))
  assert.equal(store.secondaryModuleIds.includes('searing_exarch'), false)

  store.toggleSecondaryModule('searing_exarch')
  assert.ok(store.secondaryModuleIds.includes('searing_exarch'))
  assert.equal(store.secondaryModuleIds.includes('eater_of_worlds'), false)

  assert.equal(store.undo(), true)
  assert.ok(store.secondaryModuleIds.includes('eater_of_worlds'), 'undo 后应恢复原蓝王副模块')
  assert.equal(store.secondaryModuleIds.includes('searing_exarch'), false, 'undo 后不得残留红王导致互斥双亮')
  assert.deepEqual(store.allocatedNodeIds, origNodes)

  // 5. 模拟应用重启从 localStorage 重载：撤销后的状态必须 100% 持久化保留
  setActivePinia(createPinia())
  const reloaded = useAtlasTreeStore()
  await reloaded.ensureLoaded({ graphOverride: GRAPH, storageOverride: storage })
  assert.equal(reloaded.mainStrategyId, origStrategy)
  assert.deepEqual(reloaded.secondaryModuleIds, origSecondaries)
  assert.equal(reloaded.budget, origBudget)
  assert.deepEqual(reloaded.allocatedNodeIds, origNodes)
  assert.equal(reloaded.encodedLink.hash, origHash)
})

test('AtlasTree Store: 未点亮多选变体明确选择后才点亮 + 右键排除避让/撤销/多方案持久化', async () => {
  const storage = createMemoryStorage()
  setActivePinia(createPinia())
  const store = useAtlasTreeStore()
  await store.ensureLoaded({ graphOverride: GRAPH, storageOverride: storage, skipAutoMarketLoad: true })

  // 1. 未点亮变体 12826（树木栽培）：清空盘面后直接明确选择「原始根须」(13897) 才一次性点亮并应用
  store.clearBoard()
  assert.equal(store.allocatedSet.has('12826'), false)
  assert.equal(store.variants['12826'], undefined)

  assert.equal(store.setVariantEffect('12826', 13897), true)
  assert.equal(store.allocatedSet.has('12826'), true, '明确选中具体变体后应自动最短路径点亮节点')
  assert.equal(store.variants['12826'], 13897)
  assert.equal(store.overlaySnapshot.variants['12826'], 13897)

  // 一次撤销即完整回到未点亮空盘面（单步原子回滚）
  assert.equal(store.undo(), true)
  assert.equal(store.allocatedSet.has('12826'), false)
  assert.equal(store.usedPoints, 0)

  // 2. 右键排除已点亮核心大点：同步取消点亮、重算/切预算/切副玩法严格绕开
  store.selectMainStrategy('strongboxes')
  assert.ok(store.allocatedSet.has('60117'), '保险箱主玩法默认应包含双重诱惑(60117)')

  const exRes = store.toggleExcludeNode('60117')
  assert.equal(exRes.changed, true)
  assert.equal(exRes.action, 'exclude')
  assert.ok(store.excludedSet.has('60117'))
  assert.equal(store.allocatedSet.has('60117'), false, '右键排除已点亮节点后应立即取消点亮')

  // 点击重算、切换预算、切换副玩法均必须严格避开 60117
  store.reapplyGuidedStrategy()
  assert.equal(store.allocatedSet.has('60117'), false, 'reapplyGuidedStrategy 重算不得再点亮已排除节点')
  store.setBudget(150)
  assert.equal(store.allocatedSet.has('60117'), false, '切换预算重算不得再点亮已排除节点')
  store.toggleSecondaryModule('mirage')
  assert.equal(store.allocatedSet.has('60117'), false, '切换副玩法重算不得再点亮已排除节点')
  assert.ok(store.allocatedSet.has('20929'), '勾选沙海幻境副模块应点亮海市蜃楼(20929)')

  // 3. 方案切换与重载持久化保留 excludedNodeIds
  const planAId = store.activePlanId
  const planB = store.createPlan('排除测试方案B')
  store.clearExcludedNodes()
  assert.equal(store.excludedNodeIds.length, 0)

  assert.equal(store.selectPlan(planAId), true)
  assert.ok(store.excludedSet.has('60117'), '切回原方案应保留其排除节点列表')

  setActivePinia(createPinia())
  const reloaded = useAtlasTreeStore()
  await reloaded.ensureLoaded({ graphOverride: GRAPH, storageOverride: storage, skipAutoMarketLoad: true })
  assert.ok(reloaded.excludedSet.has('60117'), '重载后应完整恢复排除节点列表')

  // 4. 再次右键解除排除，并验证左键点击已排除节点自动解除排除后正常点亮，以及撤销回滚
  const unexRes = reloaded.toggleExcludeNode('60117')
  assert.equal(unexRes.action, 'unexclude')
  assert.equal(reloaded.excludedSet.has('60117'), false)

  // 撤销恢复排除状态，再左键主动点击 60117 -> 自动解除排除并点亮
  assert.equal(reloaded.undo(), true)
  assert.ok(reloaded.excludedSet.has('60117'))
  const leftClickRes = reloaded.toggleNode('60117')
  assert.equal(leftClickRes.changed, true)
  assert.equal(reloaded.excludedSet.has('60117'), false, '左键点击已排除节点应自动解除排除')
  assert.equal(reloaded.allocatedSet.has('60117'), true)

  // 起点 29045 不可排除
  assert.equal(reloaded.toggleExcludeNode('29045').changed, false)
  assert.equal(reloaded.deletePlan(planB.id), true)
})
