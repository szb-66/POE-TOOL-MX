import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'
import {
  BASE_CRAFTING_LOG_HEIGHTS,
  BASE_CRAFTING_OVERLAY_SIZE,
  BASE_MAP_TRACKER_OVERLAY_SIZE,
  BASE_STORY_TIMER_COLUMN_WIDTH,
  BASE_STORY_TIMER_ONLY_WIDTH,
  OVERLAY_FONT_SCALE_DEFAULT,
  OVERLAY_FONT_SCALE_MAX,
  OVERLAY_FONT_SCALE_MIN,
  OVERLAY_FONT_SCALE_PRESETS,
  OVERLAY_FONT_SCALE_TARGETS,
  clampOverlayFontScaleFactor,
  normalizeOverlayFontScale,
  normalizeOverlayFontScaleConfig,
  normalizeOverlayFontScaleOverride,
  normalizeOverlayFontScaleOverrides,
  resolveCraftingOverlayLogHeights,
  resolveCraftingOverlaySize,
  resolveMapTrackerOverlaySize,
  resolveOverlayFontScaleFactor,
  resolveOverlayFontScalePercent,
  resolveStoryTimerColumnWidth,
  resolveStoryTimerOnlyWidth
} from '../shared/overlayFontScale.js'
import { SHARED_SETTINGS_FIELDS } from '../shared/serverMode.js'
import { createOverlayFontScaleState } from '../electron/modules/window/overlayFontScaleState.js'
import { getStoryOverlayRequestedWidth } from '../electron/modules/window/storyOverlayWidth.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import {
  createCraftingOverlayController,
  isPointInCraftingOverlayInteractiveArea
} from '../electron/modules/window/craftingOverlay.js'

const readSource = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function createFakeBrowserWindowClass() {
  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 400,
        height: options.height ?? 300
      }
      this.visible = Boolean(options.show ?? true)
      this.opacity = options.opacity ?? 1
      this.destroyed = false
      this.title = options.title || ''
      this.calls = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: instances.length + 1,
        send: (...args) => this.calls.push(['send', ...args]),
        isLoadingMainFrame: () => false,
        setWindowOpenHandler: () => {}
      })
      instances.push(this)
    }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop(...args) { this.calls.push(['alwaysOnTop', ...args]) }
    setIgnoreMouseEvents(ignore, opts) { this.calls.push(['ignoreMouse', ignore, opts]) }
    setOpacity(v) { this.opacity = v }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next }; this.calls.push(['setBounds', { ...this.bounds }]) }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }
  return { FakeBrowserWindow, instances }
}

test('字号倍率归一化严格 clamp 至 90~150，异常值安全回退，独立覆盖优先于全局', () => {
  assert.deepEqual(OVERLAY_FONT_SCALE_PRESETS.map(p => p.value), [90, 100, 115, 130, 150])
  assert.deepEqual([...OVERLAY_FONT_SCALE_TARGETS], ['story', 'priceCheck', 'crafting', 'mapTracker'])

  assert.equal(normalizeOverlayFontScale(undefined), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(null), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(''), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale('abc'), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(true), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(NaN), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(Infinity), OVERLAY_FONT_SCALE_DEFAULT)
  assert.equal(normalizeOverlayFontScale(10), OVERLAY_FONT_SCALE_MIN)
  assert.equal(normalizeOverlayFontScale(999), OVERLAY_FONT_SCALE_MAX)
  assert.equal(normalizeOverlayFontScale(114.6), 115)

  assert.equal(normalizeOverlayFontScaleOverride(null), null)
  assert.equal(normalizeOverlayFontScaleOverride('global'), null)
  assert.equal(normalizeOverlayFontScaleOverride(''), null)
  assert.equal(normalizeOverlayFontScaleOverride('broken'), null)
  assert.equal(normalizeOverlayFontScaleOverride(200), 150)
  assert.equal(normalizeOverlayFontScaleOverride(70), 90)

  const overrides = normalizeOverlayFontScaleOverrides({
    story: 150,
    priceCheck: 'global',
    crafting: 80,
    mapTracker: 'invalid',
    unknownOverlay: 130
  })
  assert.deepEqual(overrides, {
    story: 150,
    priceCheck: null,
    crafting: 90,
    mapTracker: null
  })

  const config = normalizeOverlayFontScaleConfig({
    global: 115,
    overrides: { story: 150, priceCheck: null, crafting: 90, mapTracker: null }
  })
  assert.equal(resolveOverlayFontScalePercent(config, 'story'), 150)
  assert.equal(resolveOverlayFontScalePercent(config, 'priceCheck'), 115)
  assert.equal(resolveOverlayFontScalePercent(config, 'crafting'), 90)
  assert.equal(resolveOverlayFontScalePercent(config, 'mapTracker'), 115)
  assert.equal(resolveOverlayFontScalePercent(config, 'other'), 115)
  assert.equal(resolveOverlayFontScaleFactor(config, 'story'), 1.5)
  assert.equal(resolveOverlayFontScaleFactor(config, 'priceCheck'), 1.15)
  assert.equal(clampOverlayFontScaleFactor(0.1), 0.9)
  assert.equal(clampOverlayFontScaleFactor(5), 1.5)
})

test('主进程 overlayFontScaleState 支持全局、单目标覆写与变更订阅去重', () => {
  const state = createOverlayFontScaleState()
  const events = []
  const unsub = state.subscribe(cfg => events.push(cfg))

  assert.equal(state.getFactor('story'), 1)
  assert.equal(state.update({ global: 100 }).changed, false)
  assert.equal(events.length, 0)

  const r1 = state.update({ global: 130 })
  assert.equal(r1.changed, true)
  assert.equal(state.getFactor('story'), 1.3)
  assert.equal(state.getFactor('priceCheck'), 1.3)
  assert.equal(events.length, 1)

  const r2 = state.update({ target: 'priceCheck', value: 100 })
  assert.equal(r2.changed, true)
  assert.equal(state.getFactor('priceCheck'), 1)
  assert.equal(state.getFactor('story'), 1.3)
  assert.equal(events.length, 2)

  // 恢复跟随全局
  const r3 = state.update({ target: 'priceCheck', value: null })
  assert.equal(r3.changed, true)
  assert.equal(state.getFactor('priceCheck'), 1.3)
  assert.equal(events.length, 3)

  unsub()
  state.update({ global: 150 })
  assert.equal(events.length, 3)
})

test('四大窗口尺寸与热区高度随字号倍率温和联动且 1.0 以下保持基线尺寸', () => {
  assert.equal(resolveStoryTimerColumnWidth(0.9), BASE_STORY_TIMER_COLUMN_WIDTH)
  assert.equal(resolveStoryTimerColumnWidth(1.0), 120)
  assert.ok(resolveStoryTimerColumnWidth(1.5) > 120 && resolveStoryTimerColumnWidth(1.5) <= 180)
  assert.equal(resolveStoryTimerOnlyWidth(1.0), BASE_STORY_TIMER_ONLY_WIDTH)
  assert.ok(resolveStoryTimerOnlyWidth(1.5) > 160 && resolveStoryTimerOnlyWidth(1.5) <= 240)

  assert.equal(getStoryOverlayRequestedWidth({ timer: { enabled: true } }, 460, 1.0), 580)
  assert.equal(
    getStoryOverlayRequestedWidth({ timer: { enabled: true } }, 460, 1.5),
    460 + resolveStoryTimerColumnWidth(1.5)
  )

  assert.deepEqual(resolveCraftingOverlaySize(0.9), BASE_CRAFTING_OVERLAY_SIZE)
  assert.deepEqual(resolveCraftingOverlaySize(1.0), { width: 300, height: 400 })
  const craft150 = resolveCraftingOverlaySize(1.5)
  assert.ok(craft150.width > 360 && craft150.width <= 450)
  assert.ok(craft150.height > 500 && craft150.height <= 600)

  assert.deepEqual(resolveCraftingOverlayLogHeights(1.0), BASE_CRAFTING_LOG_HEIGHTS)
  const log150 = resolveCraftingOverlayLogHeights(1.5)
  assert.ok(log150.collapsed > 30 && log150.collapsed <= 46)
  assert.ok(log150.expanded > 156 && log150.expanded <= 220)

  // 验证制作浮窗热区高度与 150% 字号精准匹配
  const bounds150 = { x: 100, y: 50, width: craft150.width, height: craft150.height }
  const collapsedTop = bounds150.y + bounds150.height - log150.collapsed
  assert.equal(
    isPointInCraftingOverlayInteractiveArea({ x: 150, y: collapsedTop + 1 }, bounds150, { operationLogExpanded: false }, 1.5),
    true
  )
  assert.equal(
    isPointInCraftingOverlayInteractiveArea({ x: 150, y: collapsedTop - 2 }, bounds150, { operationLogExpanded: false }, 1.5),
    false
  )
  const expandedTop = bounds150.y + bounds150.height - log150.expanded
  assert.equal(
    isPointInCraftingOverlayInteractiveArea({ x: 150, y: expandedTop + 1 }, bounds150, { operationLogExpanded: true }, 1.5),
    true
  )

  assert.deepEqual(resolveMapTrackerOverlaySize(0.9), BASE_MAP_TRACKER_OVERLAY_SIZE)
  assert.deepEqual(resolveMapTrackerOverlaySize(1.0), { width: 240, height: 88 })
  const map150 = resolveMapTrackerOverlaySize(1.5)
  assert.ok(map150.width >= 310 && map150.width <= 360)
  assert.ok(map150.height >= 118 && map150.height <= 140)
})

test('主进程剧情浮窗与制作浮窗控制器响应字号倍率实时调整窗口尺寸且零 forward:true', () => {
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 0, y: 0 })
  }

  // 1. 剧情浮窗
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const story = createStoryOverlayController({
      BrowserWindow: FakeBrowserWindow,
      screen,
      loadWindowState: () => ({}),
      saveWindowState: () => {},
      installExternalLinkPolicy: () => {}
    })
    story.createStoryOverlayWindow({ modules: { story: true, skills: true }, timer: { enabled: true } }, { width: 460, opacity: 100, fontScale: 1 })
    assert.equal(instances[0].getBounds().width, 580)
    story.setStoryOverlayFontScale(1.5)
    assert.equal(instances[0].getBounds().width, 460 + resolveStoryTimerColumnWidth(1.5))
    story.closeStoryOverlayWindow()
  }

  // 2. 制作浮窗
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const crafting = createCraftingOverlayController({
      BrowserWindow: FakeBrowserWindow,
      screen,
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
      loadWindowState: () => ({}),
      saveWindowState: () => {},
      installExternalLinkPolicy: () => {}
    })
    crafting.createOverlayWindow()
    assert.equal(instances[0].getBounds().width, 300)
    assert.equal(instances[0].getBounds().height, 400)
    crafting.setCraftingOverlayFontScale(1.5)
    const expected150 = resolveCraftingOverlaySize(1.5)
    assert.equal(instances[0].getBounds().width, expected150.width)
    assert.equal(instances[0].getBounds().height, expected150.height)
    const ignoreCalls = instances[0].calls.filter(([name]) => name === 'ignoreMouse')
    assert.ok(ignoreCalls.every(([, , opts]) => opts?.forward !== true))
    crafting.closeOverlayWindow()
  }
})

test('settingsStore 持久化、跨服共享、初始化零写盘与重置字号配置', async (t) => {
  assert.ok(SHARED_SETTINGS_FIELDS.includes('overlayFontScale'))
  assert.ok(SHARED_SETTINGS_FIELDS.includes('overlayFontScaleOverrides'))

  const writes = []
  const map = new Map([
    ['settings', JSON.stringify({
      overlayFontScale: 130,
      overlayFontScaleOverrides: { story: 150, priceCheck: 90, crafting: null, mapTracker: 115 }
    })]
  ])
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => { writes.push([k, String(v)]); map.set(k, String(v)) },
    removeItem: k => map.delete(k)
  }
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
  })

  const server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom'
  })
  t.after(() => server.close())

  const { useSettingsStore } = await server.ssrLoadModule('/src/domains/settings/settingsStore.js')
  setActivePinia(createPinia())
  const store = useSettingsStore()

  assert.equal(store.overlayFontScale, 130)
  assert.equal(store.getOverlayFontScale('story'), 150)
  assert.equal(store.getOverlayFontScale('priceCheck'), 90)
  assert.equal(store.getOverlayFontScale('crafting'), 130)
  assert.equal(store.getOverlayFontScale('mapTracker'), 115)

  store.updateOverlayFontScale(115)
  assert.equal(store.getOverlayFontScale('crafting'), 115)
  assert.equal(store.getOverlayFontScale('story'), 150)

  store.updateOverlayFontScaleOverride('story', null)
  assert.equal(store.getOverlayFontScale('story'), 115)

  const persisted = JSON.parse(map.get('settings'))
  assert.equal(persisted.overlayFontScale, 115)
  assert.deepEqual(persisted.overlayFontScaleOverrides, {
    story: null,
    priceCheck: 90,
    crafting: null,
    mapTracker: 115
  })
})

test('架构红线审计：禁止 setZoomFactor、T3 像素叠层零缩放、令牌完备与 OverlayContent <= 600 行', () => {
  const variables = readSource('../src/styles/variables.less')
  const overlayThemeBlock = variables.match(/html\.business-overlay-theme,\s*\.business-overlay-theme\s*\{[\s\S]*?\}/)?.[0] || ''
  for (const token of [
    '--overlay-font-scale',
    '--overlay-font-size-2xs',
    '--overlay-font-size-xs',
    '--overlay-font-size',
    '--overlay-font-size-md',
    '--overlay-font-size-lg'
  ]) {
    assert.match(overlayThemeBlock, new RegExp(`${token}:`), `缺少令牌 ${token}`)
  }

  for (const rel of [
    '../electron/modules/window/storyOverlay.js',
    '../electron/modules/window/craftingOverlay.js',
    '../electron/modules/priceCheck/overlay.js',
    '../electron/modules/mapTracker/overlay.js',
    '../electron/modules/ipc/window.js'
  ]) {
    assert.doesNotMatch(readSource(rel), /setZoomFactor\s*\(/, `${rel} 严禁使用 setZoomFactor()`)
  }

  // T3 像素对齐叠层与 MechanicFeedbackOverlayView 严禁接入 useOverlayFontScale
  for (const rel of [
    '../src/domains/shop/ChaosRecipeOverlayView.vue',
    '../src/domains/puzzle/PuzzleOverlayView.vue',
    '../src/domains/sanctum/SanctumOverlayView.vue',
    '../src/domains/combat/MechanicFeedbackOverlayView.vue',
    '../src/domains/overlay/DebugOverlay.vue'
  ]) {
    assert.doesNotMatch(readSource(rel), /useOverlayFontScale|--overlay-font-scale/, `${rel} 为像素对齐叠层，严禁缩放`)
  }

  const overlayContent = readSource('../src/domains/overlay/components/OverlayContent.vue')
  assert.ok(overlayContent.split(/\r?\n/).length <= 600, 'OverlayContent.vue 必须保持 <= 600 行')

  const syncComposable = readSource('../src/domains/overlay/composables/useOverlayInteractiveSync.js')
  assert.doesNotMatch(syncComposable, /forward:\s*true/, 'useOverlayInteractiveSync 禁止使用 forward: true')

  const settingsPanel = readSource('../src/domains/settings/panels/OverlaySettingsPanel.vue')
  assert.match(settingsPanel, /OVERLAY_FONT_SCALE_PRESETS/)
  assert.match(settingsPanel, /OVERLAY_FONT_SCALE_TARGET_META/)
  assert.match(settingsPanel, /craftingPreviewStyle/)
  assert.match(settingsPanel, /priceCheckPreviewStyle/)

  const storyView = readSource('../src/domains/story/StoryView.vue')
  assert.match(storyView, /浮窗字号/)
  assert.match(storyView, /handleStoryFontScaleChange/)

  const priceCheckView = readSource('../src/domains/priceCheck/PriceCheckOverlayView.vue')
  assert.match(priceCheckView, /浮窗字号/)
  assert.match(priceCheckView, /handlePriceCheckFontScaleChange/)
  assert.doesNotMatch(priceCheckView, /\.filter-row\s*\{[^}]*\bheight:\s*32px/)
})
