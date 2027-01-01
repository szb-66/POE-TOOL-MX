import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createRenderer, h } from 'vue'
import { createPinia } from 'pinia'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { getPriceCheckOverlayBounds } from '../electron/modules/priceCheck/overlayPosition.js'
import { PriceCheckOverlaySizeController } from '../electron/modules/priceCheck/overlaySize.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'

const readRepoFile = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function createOverlayHarness({ renderTimeoutMs = 1500 } = {}) {
  const instances = []
  const timers = []
  let nextTimerId = 1

  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 480, height: options.height ?? 640 }
      this.visible = Boolean(options.show ?? false)
      this.opacity = options.opacity ?? 1
      this.focusable = options.focusable ?? true
      this.destroyed = false
      this.crashed = false
      this.loadingMainFrame = false
      this.calls = []
      this.webContents = Object.assign(new EventEmitter(), {
        sent: [],
        send: (...args) => this.webContents.sent.push(args),
        isLoadingMainFrame: () => this.loadingMainFrame,
        isDestroyed: () => this.destroyed,
        isCrashed: () => this.crashed,
        setBackgroundThrottling: (value) => this.calls.push(['throttling', value])
      })
      instances.push(this)
    }
    setTitle() {}
    setAlwaysOnTop(...args) { this.calls.push(['alwaysOnTop', ...args]) }
    setIgnoreMouseEvents(ignore, opts) { this.calls.push(['ignoreMouse', ignore, opts]) }
    setFocusable(value) { this.focusable = value; this.calls.push(['focusable', value]) }
    setOpacity(value) { this.opacity = value; this.calls.push(['opacity', value]) }
    setMinimumSize() {}
    setMaximumSize() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true; this.calls.push(['showInactive']) }
    hide() { this.visible = false; this.calls.push(['hide']); this.emit('hide') }
    focus() { this.calls.push(['focus']) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    destroy() {
      if (this.destroyed) return
      this.destroyed = true
      this.visible = false
      this.calls.push(['destroy'])
      this.emit('closed')
    }
  }

  const overlaySource = readRepoFile('electron/modules/priceCheck/overlay.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getCursorScreenPoint: () => ({ x: 400, y: 400 }),
      getDisplayNearestPoint: () => display
    },
    path,
    process: { ...process, env: {} },
    setTimeout: (fn, ms) => {
      const entry = { id: nextTimerId++, fn, ms, cleared: false, unref() {} }
      timers.push(entry)
      return entry
    },
    clearTimeout: (entry) => {
      if (entry) entry.cleared = true
    },
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    structuredClone,
    createLoadAwarePublisher,
    PriceCheckOverlayPresentation,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    getPriceCheckOverlayBounds,
    cursorInsideBounds: () => false,
    hasLeftPriceCheckIntent: () => false,
    loadPriceCheckOverlaySize: () => null,
    savePriceCheckOverlaySize: () => {},
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle
  })

  const manager = new Manager({ renderTimeoutMs })
  const flushTimersByDelay = (delayMs) => {
    for (const entry of [...timers]) {
      if (!entry.cleared && entry.ms === delayMs) {
        entry.cleared = true
        entry.fn()
      }
    }
  }
  return { manager, instances, flushTimersByDelay }
}

test('主进程防空窗：close/prepareForRecapture 清空 loadingRendered，无有效快照或 idle 严禁揭幕', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness()

  // 1. 冷启动首查收到 loadingReady 后立即被 prepareForRecapture / close 打断 -> loadingRendered 必须清零
  manager.create({ status: 'parsing', preview: { title: '猎首' } }, { reposition: true })
  const win = instances[0]
  win.emit('ready-to-show')
  flushTimersByDelay(16)
  assert.equal(manager.markLoadingReady(win.webContents), true)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.loadingRendered, true)

  manager.prepareForRecapture()
  assert.equal(win.isVisible(), false)
  assert.equal(manager.getPresentation().parked, true)
  assert.equal(manager.loadingRendered, false, 'prepareForRecapture 必须清零 loadingRendered')

  // 再次进入 loadingReady，然后 close() 也必须清零 loadingRendered
  manager.create({ status: 'parsing', preview: { title: '猎首' } }, { reposition: true })
  assert.equal(win.isVisible(), false, '清零后新 create 在未收到新握手前绝不得提前揭幕')
  assert.equal(manager.markLoadingReady(win.webContents), true)
  assert.equal(win.isVisible(), true)
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
  assert.equal(win.isVisible(), false)
  assert.equal(manager.loadingRendered, false, 'close 必须清零 loadingRendered')

  // 2. showPreparedWindow 在 snapshot 为 null 或 idle 时绝不得揭幕窗口
  manager.loadingRendered = true
  manager.snapshot = null
  manager.showPreparedWindow({ x: 400, y: 400 })
  assert.equal(win.isVisible(), false, 'snapshot 为 null 时 showPreparedWindow 不得揭幕')

  manager.snapshot = { status: 'idle' }
  manager.showPreparedWindow({ x: 400, y: 400 })
  assert.equal(win.isVisible(), false, 'snapshot 为 idle 时 showPreparedWindow 不得揭幕')

  manager.destroy()
})

test('主进程连续 create 过期代数自愈：parsing(gen=1) -> loading(gen=2) 收到旧 gen=1 回执时主动补推 gen=2 一次并完成揭幕', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness()
  manager.prepare()
  const win = instances[0]
  win.emit('ready-to-show')
  flushTimersByDelay(16)
  manager.markRendered(win.webContents, null)

  // 模拟 captureAndCheck 先 create(parsing)，1 tick 后 check 再 create(loading)
  manager.create({ status: 'parsing', preview: { title: '法师之血' } }, { reposition: true })
  const gen1 = manager.displayGeneration
  manager.create({ status: 'loading', league: 'S31赛季', model: { item: { name: '法师之血' } } }, { reposition: false })
  const gen2 = manager.displayGeneration
  assert.notEqual(gen1, gen2)

  const sentBeforeStaleAck = win.webContents.sent.length
  // 渲染层仅渲染了 gen1 并回执 rendered(gen1) -> 主进程应主动补推一次 gen2
  assert.equal(manager.markRendered(win.webContents, gen1), false)
  assert.equal(win.webContents.sent.length, sentBeforeStaleAck + 1, '过期回执应触发主进程补推最新快照')
  assert.equal(win.webContents.sent.at(-1)?.[1]?.status, 'loading')
  assert.equal(win.webContents.sent.at(-1)?.[2]?.generation, gen2)
  assert.equal(win.isVisible(), false)

  // 同一 gen:version 再次收到过期回执不得无限重推
  assert.equal(manager.markRendered(win.webContents, gen1), false)
  assert.equal(win.webContents.sent.length, sentBeforeStaleAck + 1, '同版本防重复补推')

  // 渲染层收到补推的 gen2 并回执 -> 立即揭幕
  assert.equal(manager.markRendered(win.webContents, gen2), true)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.presentation.isInteractive(), true)
  manager.destroy()
})

test('主进程 did-start-loading 仅在主框架加载时重置握手态，非主框架事件不误杀可见浮窗', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness()
  manager.prepare()
  const win = instances[0]
  win.emit('ready-to-show')
  flushTimersByDelay(16)
  manager.markRendered(win.webContents, null)

  manager.create({ status: 'ready', league: 'S31赛季' }, { reposition: false })
  manager.markRendered(win.webContents, manager.displayGeneration)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.rendererMounted, true)
  assert.equal(manager.contentRendered, true)

  // isLoadingMainFrame() === false 时触发 did-start-loading 不得误重置或隐藏
  win.loadingMainFrame = false
  win.webContents.emit('did-start-loading')
  assert.equal(win.isVisible(), true)
  assert.equal(manager.rendererMounted, true)
  assert.equal(manager.contentRendered, true)

  // isLoadingMainFrame() === true 时触发 did-start-loading 正常进入重载保护
  win.loadingMainFrame = true
  win.webContents.emit('did-start-loading')
  assert.equal(win.isVisible(), false)
  assert.equal(manager.rendererMounted, false)
  manager.destroy()
})

test('国际服只读策略放行 price-check-overlay-rendered 与 price-check-overlay-loading-ready 握手通道', () => {
  const readonlyIntlContext = {
    id: 'international',
    capabilities: {
      'price-check': { available: true, gameInputAvailable: false }
    }
  }
  assert.equal(serverChannelFailure(readonlyIntlContext, 'price-check-overlay-rendered', false), null)
  assert.equal(serverChannelFailure(readonlyIntlContext, 'price-check-overlay-loading-ready', false), null)
  assert.equal(serverChannelFailure(readonlyIntlContext, 'price-check-overlay-state', false), null)
})

function createMinimalVDom() {
  const makeNode = (type, props = {}) => ({
    type,
    props,
    text: '',
    children: [],
    parent: null,
    listeners: {}
  })
  const renderer = createRenderer({
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && typeof next === 'function') {
        el.listeners[key.slice(2).toLowerCase()] = next
      } else {
        el.props[key] = next
      }
    },
    insert(child, parent, anchor) {
      child.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child.parent) return
      const idx = child.parent.children.indexOf(child)
      if (idx >= 0) child.parent.children.splice(idx, 1)
      child.parent = null
    },
    createElement: (tag) => makeNode(tag),
    createText: (text) => Object.assign(makeNode('#text'), { text: String(text) }),
    createComment: (text) => Object.assign(makeNode('#comment'), { text: String(text) }),
    setText: (node, text) => { node.text = String(text) },
    setElementText: (el, text) => { el.children = []; el.text = String(text) },
    parentNode: (node) => node.parent,
    nextSibling: (node) => {
      if (!node.parent) return null
      const idx = node.parent.children.indexOf(node)
      return idx >= 0 ? (node.parent.children[idx + 1] || null) : null
    },
    querySelector: () => null,
    setScopeId() {},
    cloneNode: (node) => ({ ...node, children: [...node.children] })
  })

  const collectText = (node) => {
    if (!node) return ''
    if (node.type === '#text') return node.text
    const selfText = node.text || ''
    return selfText + (node.children || []).map(collectText).join('')
  }
  const findAll = (node, pred, out = []) => {
    if (!node) return out
    if (pred(node)) out.push(node)
    for (const child of node.children || []) findAll(child, pred, out)
    return out
  }
  return { renderer, makeNode, collectText, findAll }
}

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

test('前端端到端挂载：主进程先显示后写入、多轮短间隔自动同步、全部耗尽后手动重新同步、可见重臂与快关快开竞态', async (t) => {
  const rootDir = fileURLToPath(new URL('..', import.meta.url))
  const vuePlugin = vue({ isProduction: true })
  const clientVuePlugin = {
    ...vuePlugin,
    transform(code, id, options) {
      if (id.includes('.vue')) {
        return vuePlugin.transform.call(this, code, id, { ...(options || {}), ssr: false })
      }
      return vuePlugin.transform.call(this, code, id, options)
    }
  }
  const server = await createServer({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    plugins: [clientVuePlugin],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': path.resolve(rootDir, 'src') } },
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom'
  })
  t.after(() => server.close())

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevLocalStorage = globalThis.localStorage
  const prevRaf = globalThis.requestAnimationFrame

  const docListeners = new Map()
  const winListeners = new Map()
  let overlayStateHandler = null
  const renderedCalls = []
  let getStateImpl = async () => ({ success: true, data: null, presentation: null })

  const mockDocument = {
    hidden: false,
    activeElement: null,
    documentElement: { style: { setProperty() {}, removeProperty() {} } },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
    emit(type) {
      for (const fn of [...(docListeners.get(type) || [])]) fn()
    }
  }

  const mockWindow = {
    innerWidth: 569,
    innerHeight: 1040,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn)
    },
    electronAPI: {
      serverContext: { id: 'cn' },
      getOverlayFontScale: async () => ({ success: true, data: { global: 1, overrides: {} } }),
      onOverlayFontScaleChanged: () => () => {},
      getPriceCheckOverlayState: () => getStateImpl(),
      onPriceCheckOverlayState: (cb) => {
        overlayStateHandler = cb
        return () => { overlayStateHandler = null }
      },
      onPriceCheckSettingsChanged: () => () => {},
      onPriceCheckOverlaySideWingState: () => () => {},
      notifyPriceCheckOverlayRendered: (gen) => renderedCalls.push(gen),
      closePriceCheckOverlay: async () => ({ success: true }),
      setPriceCheckOverlaySideWing: async () => ({ success: true, data: { expanded: false } })
    }
  }

  const storageMap = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  }
  globalThis.window = mockWindow
  globalThis.document = mockDocument
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

  t.after(() => {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    globalThis.localStorage = prevLocalStorage
    globalThis.requestAnimationFrame = prevRaf
  })

  const { default: PriceCheckOverlayView } = await server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')
  const { renderer, makeNode, collectText, findAll } = createMinimalVDom()

  const mountView = () => {
    const container = makeNode('root')
    const app = renderer.createApp(PriceCheckOverlayView)
    app.use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    app.mount(container)
    return { app, container }
  }

  // 预热、停泊时即使 Chromium 仍报告可见，也不应启动补拉或显示故障。
  let parkedPulls = 0
  getStateImpl = async () => {
    parkedPulls += 1
    return { success: true, data: null, presentation: { parked: true } }
  }
  const parked = mountView()
  await new Promise((r) => setTimeout(r, 140))
  assert.equal(parkedPulls, 1)
  assert.doesNotMatch(collectText(parked.container), /同步|重试/)
  parked.app.unmount()

  // 场景 A：主进程先展示窗口，首次 load() 与第 1 次短间隔拉取时 snapshot 尚未写入，第 2 次自动拉取成功恢复
  let pullCount = 0
  getStateImpl = async () => {
    pullCount += 1
    if (pullCount <= 2) return { success: true, data: null, presentation: null }
    return {
      success: true,
      data: {
        status: 'ready-to-query',
        league: 'S31赛季',
        model: {
          item: { rarity: '传奇', category: '腰带', name: '猎首', baseType: '皮革腰带' },
          identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', categoryLabel: '腰带', nameEnabled: true },
          stateFilters: {},
          properties: [],
          stats: []
        }
      },
      presentation: { generation: 2, version: 3, sideWingSessionId: 1 }
    }
  }

  const { app: appA, container: containerA } = mountView()
  const assertInitialLayout = () => {
    assert.match(collectText(containerA), /状态过滤.*搜索.*网页市集/s)
    assert.doesNotMatch(collectText(containerA), /同步|重试|关闭返回游戏|猎首|魔血/)
  }
  assertInitialLayout()
  await flushMicrotasks()
  // 首次 load() 拿空后立即进入自动同步周期，不闪烁“查价内容尚未同步”
  assert.equal(pullCount, 1)
  assertInitialLayout()

  // 等待第 1 轮(80ms) + 第 2 轮(200ms) 自动短间隔拉取完成 -> 自动恢复为猎首并上报 rendered(2)
  await new Promise((r) => setTimeout(r, 420))
  await flushMicrotasks()
  assert.ok(pullCount >= 3, `应触发多轮短间隔自动拉取，实际=${pullCount}`)
  assert.match(collectText(containerA), /猎首/)
  assert.doesNotMatch(collectText(containerA), /查价内容尚未同步/)
  assert.ok(renderedCalls.includes(2), '自动自愈恢复后必须回传当前 displayGeneration')

  // 场景 B：快关快开竞态——旧帧 await nextTick 挂起期间收到 idle reset，不得回传旧帧 rendered，且重置后可见恢复重臂自动自愈
  renderedCalls.length = 0
  let stalePushCount = 0
  // 推送一个新状态（generation=5, version=6），不 await 立即紧跟一个显式 reset 帧（version=7）
  overlayStateHandler({
    status: 'parsing',
    league: 'S31赛季',
    preview: { title: '魔血' }
  }, { generation: 5, version: 6, sideWingSessionId: 2 })
  overlayStateHandler({
    status: 'idle',
    shortcut: 'Ctrl+D'
  }, { generation: null, version: 7, sideWingSessionId: 3, reset: true })
  await new Promise((r) => setTimeout(r, 40))
  await flushMicrotasks()
  assertInitialLayout()
  stalePushCount = renderedCalls.filter((g) => g === 5).length
  assert.equal(stalePushCount, 0, 'idle reset 必须递增 renderGeneration 作废挂起中的旧帧 rendered(5) 回执')

  // 模拟隐藏后再恢复可见，且主进程此时持续抛错 直至 4 轮自动重试耗尽 -> 显示“查价内容尚未同步”
  mockDocument.hidden = true
  mockDocument.emit('visibilitychange')
  getStateImpl = async () => { throw new Error('IPC failed') }
  mockDocument.hidden = false
  mockDocument.emit('visibilitychange')
  await new Promise((r) => setTimeout(r, 350))
  assertInitialLayout()
  await new Promise((r) => setTimeout(r, 1400))
  await flushMicrotasks()
  assert.match(collectText(containerA), /查价内容尚未同步/)

  // 随后主进程有了权威快照（即使 version/generation 小于旧值），点击「重新同步」强制同步成功！
  getStateImpl = async () => ({
    success: true,
    data: {
      status: 'ready-to-query',
      league: 'S31赛季',
      model: {
        item: { rarity: '传奇', category: '腰带', name: '法师之血', baseType: '重革腰带' },
        identity: { name: '法师之血', type: '重革腰带', category: 'accessory.belt', categoryLabel: '腰带', nameEnabled: true },
        stateFilters: {},
        properties: [],
        stats: []
      }
    },
    presentation: { generation: 1, version: 2, sideWingSessionId: 4 }
  })
  const syncBtn = findAll(containerA, (n) => n.type === 'button' && collectText(n).includes('重新同步'))[0]
  assert.ok(syncBtn, '应渲染「重新同步」按钮')
  syncBtn.listeners.click()
  await new Promise((r) => setTimeout(r, 50))
  await flushMicrotasks()
  assert.match(collectText(containerA), /法师之血/, '点击「重新同步」应无视陈旧版本号强制同步主进程权威快照')
  assert.doesNotMatch(collectText(containerA), /查价内容尚未同步/)

  // 场景 C（盲审 P1-1 回归 1）：triggerIdleSelfHeal 在途期间收到通货 ready-to-query 实时推送，滞后 parsing 回包绝不倒退覆写或拉低版本号
  overlayStateHandler({
    status: 'idle',
    shortcut: 'Ctrl+D'
  }, { generation: null, version: 10, sideWingSessionId: 5, reset: true })
  let resolveStaleCurrencyPull = null
  getStateImpl = () => new Promise((resolve) => {
    resolveStaleCurrencyPull = resolve
  })
  // 等待 80ms 首轮自动自愈触发并在 getOverlayState() 挂起
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(typeof resolveStaleCurrencyPull, 'function', '自动自愈应已发起在途 getOverlayState()')

  // 在途期间：主进程推送通货最终态 ready-to-query (ver=12, gen=6)
  overlayStateHandler({
    status: 'ready-to-query',
    league: 'S31赛季',
    model: {
      item: { rarity: '通货', category: '可堆叠通货', name: '神圣石', baseType: '神圣石' },
      identity: { name: '', type: '神圣石', category: 'currency', categoryLabel: '通货', nameEnabled: true },
      stateFilters: {},
      properties: [],
      stats: []
    },
    localPrice: {
      matched: true,
      unitChaos: 335,
      unitDivine: 1,
      stackSize: 1,
      confidence: { level: 'high', label: '高置信', reason: '样本充足' },
      autoSkippedOfficialQuery: true
    }
  }, { generation: 6, version: 12, sideWingSessionId: 5 })
  await flushMicrotasks()
  assert.match(collectText(containerA), /神圣石/)

  // 滞后的 getOverlayState() 携旧 parsing (ver=11, gen=6) 返回 -> 绝不得倒退为骨架屏，也不得倒退 latestSnapshotVersion
  resolveStaleCurrencyPull({
    success: true,
    data: {
      status: 'parsing',
      league: 'S31赛季',
      preview: { title: '正在读取旧通货…' }
    },
    presentation: { generation: 6, version: 11, sideWingSessionId: 5 }
  })
  await flushMicrotasks()
  assert.match(collectText(containerA), /神圣石/, '滞后自愈回包绝不得将已就绪通货结果倒退覆写为 parsing 骨架')
  assert.doesNotMatch(collectText(containerA), /正在读取旧通货/)

  // 验证 latestSnapshotVersion 仍保持 12（未被倒退为 11）：随后再发一条旧 ver=11 推送仍被版本守卫拒绝
  overlayStateHandler({
    status: 'parsing',
    league: 'S31赛季',
    preview: { title: '过期低版本推送' }
  }, { generation: 6, version: 11, sideWingSessionId: 5 })
  await flushMicrotasks()
  assert.match(collectText(containerA), /神圣石/)
  assert.doesNotMatch(collectText(containerA), /过期低版本推送/)

  // 场景 D（盲审 P1-1 回归 2）：triggerIdleSelfHeal 在途期间收到显式 idle reset，滞后旧物品回包绝不复活旧物品
  let resolveResetRacePull = null
  getStateImpl = () => new Promise((resolve) => {
    resolveResetRacePull = resolve
  })
  overlayStateHandler({
    status: 'idle',
    shortcut: 'Ctrl+D'
  }, { generation: null, version: 13, sideWingSessionId: 6, reset: true })
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(typeof resolveResetRacePull, 'function', '显式 reset 后自动自愈应已发起在途拉取')

  // 在途期间再次收到新一轮显式 idle reset（如快关/切物品 prepareForRecapture）
  overlayStateHandler({
    status: 'idle',
    shortcut: 'Ctrl+D'
  }, { generation: null, version: 14, sideWingSessionId: 7, reset: true })
  await flushMicrotasks()

  // 滞后回包携旧物品「猎首」返回 -> 因 snapshotMutationSeq 已变化，绝不得通过 force: true 复活旧物品
  resolveResetRacePull({
    success: true,
    data: {
      status: 'ready-to-query',
      league: 'S31赛季',
      model: {
        item: { rarity: '传奇', category: '腰带', name: '猎首', baseType: '皮革腰带' },
        identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', categoryLabel: '腰带', nameEnabled: true },
        stateFilters: {},
        properties: [],
        stats: []
      }
    },
    presentation: { generation: 7, version: 13, sideWingSessionId: 6 }
  })
  await flushMicrotasks()
  assert.doesNotMatch(collectText(containerA), /猎首/, '在途收到显式 reset 后，滞后旧物品回包绝不得复活旧物品')

  // 场景 E（盲审 P1-1 回归 3）：triggerIdleSelfHeal 在途期间窗口变为隐藏，滞后回包绝不在隐藏停泊窗复活旧物品
  let resolveHiddenRacePull = null
  getStateImpl = () => new Promise((resolve) => {
    resolveHiddenRacePull = resolve
  })
  mockDocument.hidden = true
  mockDocument.emit('visibilitychange')
  mockDocument.hidden = false
  mockDocument.emit('visibilitychange')
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(typeof resolveHiddenRacePull, 'function', '恢复可见后应已发起在途自愈拉取')

  // 在途期间窗口隐藏
  mockDocument.hidden = true
  mockDocument.emit('visibilitychange')
  resolveHiddenRacePull({
    success: true,
    data: {
      status: 'ready-to-query',
      league: 'S31赛季',
      model: {
        item: { rarity: '传奇', category: '戒指', name: '卡兰德之触', baseType: '戒指' },
        identity: { name: '卡兰德之触', type: '戒指', category: 'accessory.ring', categoryLabel: '戒指', nameEnabled: true },
        stateFilters: {},
        properties: [],
        stats: []
      }
    },
    presentation: { generation: 8, version: 15, sideWingSessionId: 8 }
  })
  await flushMicrotasks()
  assert.doesNotMatch(collectText(containerA), /卡兰德之触/, '窗口隐藏后滞后回包绝不得复活旧物品残影')

  // 场景 F（盲审 P2-1 回归）：triggerIdleSelfHeal 在途期间组件卸载，回包后不再创建重试定时器或发送 rendered
  mockDocument.hidden = false
  mockDocument.emit('visibilitychange')
  let unmountPullCalls = 0
  let resolveUnmountRacePull = null
  getStateImpl = () => {
    unmountPullCalls += 1
    return new Promise((resolve) => {
      resolveUnmountRacePull = resolve
    })
  }
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(typeof resolveUnmountRacePull, 'function')
  const renderedBeforeUnmount = renderedCalls.length
  appA.unmount()
  resolveUnmountRacePull({ success: true, data: null, presentation: null })
  await new Promise((r) => setTimeout(r, 250))
  await flushMicrotasks()
  assert.equal(unmountPullCalls, 1, '卸载后不得再由滞后回包排程新的自愈重试定时器')
  assert.equal(renderedCalls.length, renderedBeforeUnmount, '卸载后不得再发送 rendered 握手')
})
