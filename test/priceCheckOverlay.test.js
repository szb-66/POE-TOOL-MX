import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession,
  shouldRestoreGameFocus
} from '../electron/modules/priceCheck/overlayFocus.js'
import {
  getDefaultPriceCheckOverlaySize,
  normalizePriceCheckOverlaySize,
  PriceCheckOverlaySizeController,
  resolvePriceCheckOverlaySize
} from '../electron/modules/priceCheck/overlaySize.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import {
  activateWindowsGameWindow,
  WINDOW_ACTIVATION_CODES
} from '../electron/modules/window/activation.js'

// --- 1. Overlay boot & cold-start lifecycle ---
const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
  .replace(/^const moduleDir = .*$/m, '')
  .replace('export class', 'class')
  .replace(/^export \{[^}]+\}\s*$/gm, '')

function bootHarness() {
  const calls = []
  let visible = false
  const window = {
    webContents: { send() {}, setBackgroundThrottling() {} }, isDestroyed: () => false,
    isVisible: () => visible,
    setOpacity: (value) => calls.push(['opacity', value]),
    setFocusable: (value) => calls.push(['focusable', value]),
    setIgnoreMouseEvents: (value) => calls.push(['ignoreMouse', value]),
    setAlwaysOnTop: (...args) => calls.push(['alwaysOnTop', ...args]),
    showInactive: () => { visible = true; calls.push(['showInactive']) },
    hide: () => { visible = false; calls.push(['hide']) },
    focus: () => calls.push(['focus'])
  }
  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    structuredClone, createLoadAwarePublisher, PriceCheckOverlayFocusSession, PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle,
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: {} }) }
  })
  const manager = new Manager({ sizeController: { flush() {} } })
  manager.window = window
  manager.ready = true
  manager.presentation = new PriceCheckOverlayPresentation(window)
  manager.ensureWindow = () => false
  manager.startCursorMonitor = () => {}
  const create = (status) => manager.create({ status }, { reposition: false })
  return { manager, window, calls, create }
}

test('冷启动HTML首帧先显示且不抢焦点，正式物品页面渲染后才恢复交互', () => {
  const { manager, window, calls, create } = bootHarness()
  create('loading')
  assert.deepEqual(calls.filter(([name]) => name === 'opacity'), [])
  assert.equal(manager.markLoadingReady({}), false)
  assert.equal(manager.markLoadingReady(window.webContents), true)
  assert.deepEqual(calls.filter(([name]) => name === 'opacity').at(-1), ['opacity', 1])
  assert.equal(calls.some(([name]) => name === 'showInactive'), true)
  assert.equal(calls.some(([name]) => name === 'focus'), false)
  assert.ok(manager.pendingShowCursor)
  manager.markRendered(window.webContents, manager.displayGeneration)
  assert.equal(manager.loadingRendered, false)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.equal(calls.filter(([name]) => name === 'focus').length, 1)
})

test('预热仅准备静态占位，Vue挂载回执会清除冷启动占位且不提前显示窗口', () => {
  const { manager, window, calls, create } = bootHarness()
  manager.markLoadingReady(window.webContents)
  assert.deepEqual(calls, [])
  assert.equal(manager.markRendered(window.webContents, null), false)
  assert.equal(manager.rendererMounted, true)
  assert.equal(manager.loadingRendered, false)
  assert.deepEqual(calls, [])
  create('loading')
  assert.deepEqual(calls, [])
  assert.equal(manager.presentation.isInteractive(), false)
  manager.markRendered(window.webContents, manager.displayGeneration)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.deepEqual(calls.filter(([name]) => name === 'opacity'), [['opacity', 1]])
})

test('预热未挂载完时有查价请求才显示冷启动占位并在正式渲染后聚焦', () => {
  const { manager, window, calls, create } = bootHarness()
  manager.markLoadingReady(window.webContents)
  assert.deepEqual(calls, [])
  create('loading')
  assert.deepEqual(calls.filter(([name]) => name === 'opacity').at(-1), ['opacity', 1])
  assert.equal(calls.some(([name]) => name === 'showInactive'), true)
  assert.equal(manager.presentation.isInteractive(), false)
  manager.markRendered(window.webContents, manager.displayGeneration)
  assert.equal(manager.presentation.isInteractive(), true)
})

test('关闭后迟到的静态占位回执和旧页面回执均不得重新显示', () => {
  const { manager, window, calls, create } = bootHarness()
  create('loading')
  const previousGeneration = manager.displayGeneration
  manager.close()
  const count = calls.length
  manager.markLoadingReady(window.webContents)
  assert.equal(manager.markRendered(window.webContents, previousGeneration), false)
  assert.equal(calls.length, count)
})

test('正式页面接管后静态占位回执失效，后续查询不暴露旧页面', () => {
  const { manager, window, calls, create } = bootHarness()
  create('ready-to-query')
  manager.markRendered(window.webContents, manager.displayGeneration)
  manager.close()
  create('loading')
  const count = calls.length
  assert.equal(manager.markLoadingReady(window.webContents), false)
  assert.equal(calls.length, count)
  assert.equal(manager.contentRendered, false)
})

// --- 2. Presentation state machine ---
function createWindowBoundary() {
  const calls = []
  let visible = false
  return {
    calls,
    isVisible() { return visible },
    setOpacity(value) { calls.push(['opacity', value]) },
    setIgnoreMouseEvents(value) { calls.push(['ignoreMouse', value]) },
    setFocusable(value) { calls.push(['focusable', value]) },
    setAlwaysOnTop(...args) { calls.push(['alwaysOnTop', ...args]) },
    showInactive() { visible = true; calls.push(['showInactive']) },
    hide() { visible = false; calls.push(['hide']) },
    focus() { calls.push(['focus']) },
    destroy() { visible = false; calls.push(['destroy']) }
  }
}

test('查价浮窗预热完成后真正隐藏停泊，反复唤起按需无动画显隐并恢复交互', () => {
  const switches = new Set()
  const commandLine = {
    hasSwitch: (key) => switches.has(key),
    appendSwitch: (key) => switches.add(key),
    removeSwitch: (key) => switches.delete(key)
  }
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window, { commandLine })

  presentation.prime()
  assert.equal(presentation.isVisible(), true)
  assert.equal(presentation.finishPrime(), true)
  assert.equal(presentation.isVisible(), false)
  assert.equal(window.isVisible(), false)
  assert.equal(switches.size, 0)

  for (let index = 0; index < 50; index += 1) {
    const display = presentation.beginDisplay()
    assert.equal(display.needsReveal, true)
    assert.equal(presentation.reveal(display.generation), true)
    assert.equal(presentation.isInteractive(), true)
    assert.equal(presentation.isVisible(), true)
    presentation.park()
    assert.equal(presentation.isInteractive(), false)
    assert.equal(presentation.isVisible(), false)
    assert.equal(window.isVisible(), false)
  }

  assert.equal(window.calls.filter(([name]) => name === 'showInactive').length, 51)
  assert.equal(window.calls.filter(([name]) => name === 'hide').length, 51)
  assert.equal(window.calls.filter(([name]) => name === 'focus').length, 50)
  assert.equal(window.calls.some(([name]) => name === 'show'), false)
  assert.deepEqual(window.calls.slice(-4), [
    ['opacity', 0],
    ['ignoreMouse', true],
    ['focusable', false],
    ['hide']
  ])
})

test('查价浮窗拒绝关闭前遗留的渲染回执', () => {
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window)
  presentation.prime()

  const stale = presentation.beginDisplay()
  presentation.park()
  const current = presentation.beginDisplay()
  const callsBeforeStaleReply = window.calls.length

  assert.equal(presentation.reveal(stale.generation), false)
  assert.equal(window.calls.length, callsBeforeStaleReply)
  assert.equal(presentation.reveal(current.generation), true)
  assert.equal(presentation.isInteractive(), true)
})

test('查价浮窗保持显示时更新物品不重复提交原生显示和聚焦', () => {
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window)
  presentation.prime()
  const first = presentation.beginDisplay()
  presentation.reveal(first.generation)
  const callsBeforeUpdate = window.calls.length

  const update = presentation.beginDisplay()

  assert.equal(update.needsReveal, false)
  assert.equal(presentation.isInteractive(), true)
  assert.equal(window.calls.length, callsBeforeUpdate)
})

test('查价浮窗销毁后不再响应遗留显示回执', () => {
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window)
  presentation.prime()
  const display = presentation.beginDisplay()

  presentation.destroy()

  assert.equal(presentation.reveal(display.generation), false)
  assert.deepEqual(window.calls.slice(-1), [['destroy']])
})

test('首次捕获占位可见且不抢焦点或遮挡游戏悬停，读取后恢复交互', () => {
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window)
  presentation.prime()

  const capture = presentation.beginDisplay({ focus: false })
  assert.equal(capture.needsReveal, true)
  assert.equal(presentation.reveal(capture.generation, { focus: false }), true)
  assert.equal(presentation.isInteractive(), false)
  assert.deepEqual(window.calls.filter(([name]) => name === 'opacity').at(-1), ['opacity', 1])
  assert.deepEqual(window.calls.filter(([name]) => name === 'ignoreMouse').at(-1), ['ignoreMouse', true])
  assert.deepEqual(window.calls.filter(([name]) => name === 'focusable').at(-1), ['focusable', false])
  assert.equal(window.calls.filter(([name]) => name === 'focus').length, 0)

  const item = presentation.beginDisplay()
  assert.equal(item.needsReveal, true)
  assert.equal(presentation.reveal(item.generation), true)
  assert.equal(presentation.reveal(item.generation), true)
  assert.equal(presentation.isInteractive(), true)
  assert.deepEqual(window.calls.filter(([name]) => name === 'ignoreMouse').at(-1), ['ignoreMouse', false])
  assert.equal(window.calls.filter(([name]) => name === 'focus').length, 1)
  assert.equal(window.calls.filter(([name]) => name === 'showInactive').length, 1)
})

test('已交互浮窗重新捕获时立即释放焦点资格，旧物品回执不能恢复交互', () => {
  const window = createWindowBoundary()
  const presentation = new PriceCheckOverlayPresentation(window)
  presentation.prime()
  const previous = presentation.beginDisplay()
  presentation.reveal(previous.generation)

  const capture = presentation.beginDisplay({ focus: false })
  assert.equal(presentation.isInteractive(), false)
  assert.deepEqual(window.calls.filter(([name]) => name === 'focusable').at(-1), ['focusable', false])
  const callsBeforeOldReply = window.calls.length
  assert.equal(presentation.reveal(previous.generation), false)
  assert.equal(window.calls.length, callsBeforeOldReply)
  assert.equal(presentation.reveal(capture.generation, { focus: false }), true)
  assert.equal(presentation.isInteractive(), false)
  assert.equal(window.calls.filter(([name]) => name === 'focus').length, 1)

  const item = presentation.beginDisplay()
  assert.equal(presentation.reveal(item.generation), true)
  assert.equal(presentation.isInteractive(), true)
  assert.equal(window.calls.filter(([name]) => name === 'focus').length, 2)
  assert.equal(window.calls.filter(([name]) => name === 'showInactive').length, 1)
})

for (const rendered of [false, true]) {
  test(`捕获占位${rendered ? '显示' : '等待渲染'}时关闭，迟到回执不得复活窗口`, () => {
    const window = createWindowBoundary()
    const presentation = new PriceCheckOverlayPresentation(window)
    presentation.prime()
    const capture = presentation.beginDisplay({ focus: false })
    if (rendered) presentation.reveal(capture.generation, { focus: false })

    presentation.park()
    const callsAfterClose = window.calls.length
    assert.equal(presentation.reveal(capture.generation, { focus: false }), false)
    assert.equal(presentation.reveal(capture.generation), false)
    assert.equal(window.calls.length, callsAfterClose)
    assert.equal(presentation.isInteractive(), false)
    assert.deepEqual(window.calls.filter(([name]) => name === 'opacity').at(-1), ['opacity', 0])
    assert.equal(window.calls.filter(([name]) => name === 'focus').length, 0)
  })
}

// --- 3. Overlay size & width persistence ---
test('查价浮窗宽度偏好只接受有限正数并兼容旧宽高对象', () => {
  for (const value of [null, [], {}, { width: 0 }, { width: -1, height: 700 }, { width: Infinity, height: 700 }, { width: '600', height: 700 }]) {
    assert.equal(normalizePriceCheckOverlaySize(value), null)
  }
  assert.deepEqual(normalizePriceCheckOverlaySize({ width: 600.4 }), { width: 600 })
  assert.deepEqual(normalizePriceCheckOverlaySize({ x: 20, y: 30, width: 600.4, height: 700.6 }), { width: 600 })
})

test('查价浮窗使用默认或保存宽度并始终铺满当前工作区高度', () => {
  assert.deepEqual(getDefaultPriceCheckOverlaySize({ width: 1920, height: 1080 }), { width: 614, height: 1080 })
  assert.deepEqual(resolvePriceCheckOverlaySize(null, { width: 400, height: 300 }), { width: 400, height: 300 })
  assert.deepEqual(resolvePriceCheckOverlaySize({ width: 900, height: 800 }, { width: 700, height: 600 }), { width: 700, height: 600 })
  assert.deepEqual(resolvePriceCheckOverlaySize({ width: 900, height: 800 }, { width: 1920, height: 1080 }), { width: 900, height: 1080 })
})

test('用户连续横向缩放只保存最后宽度且关闭刷新待保存值', () => {
  const callbacks = new Map()
  const cancelled = []
  const saved = []
  let sequence = 0
  const controller = new PriceCheckOverlaySizeController({
    save: (size) => saved.push(size),
    schedule: (callback) => {
      const id = ++sequence
      callbacks.set(id, callback)
      return id
    },
    cancel: (id) => {
      cancelled.push(id)
      callbacks.delete(id)
    }
  })

  assert.equal(controller.queueUserResize({ x: 10, y: 20, width: 620, height: 1080 }), true)
  assert.equal(controller.queueUserResize({ x: 30, y: 40, width: 680, height: 1080 }), true)
  assert.deepEqual(cancelled, [1])
  assert.deepEqual(saved, [])

  assert.equal(controller.flush(), true)
  assert.deepEqual(cancelled, [1, 2])
  assert.deepEqual(saved, [{ width: 680 }])
  assert.equal(controller.flush(), false)
})

test('防抖结束持久化宽度并在不同显示器恢复各自满高布局', () => {
  let preferredSize = { width: 777, height: 666 }
  let scheduled = null
  const first = new PriceCheckOverlaySizeController({
    load: () => preferredSize,
    save: (size) => { preferredSize = size },
    schedule: (callback) => { scheduled = callback; return 1 },
    cancel: () => {}
  })

  assert.deepEqual(first.resolve({ width: 1920, height: 1080 }), { width: 777, height: 1080 })
  first.queueUserResize({ x: 99, y: 88, width: 820, height: 1080 })
  scheduled()
  assert.deepEqual(preferredSize, { width: 820 })

  const afterRestart = new PriceCheckOverlaySizeController({ load: () => preferredSize })
  assert.deepEqual(afterRestart.resolve({ width: 1920, height: 1080 }), { width: 820, height: 1080 })
  assert.deepEqual(afterRestart.resolve({ width: 640, height: 480 }), { width: 640, height: 480 })
  assert.deepEqual(preferredSize, { width: 820 })
})

test('无效或读取失败的宽度配置回退默认宽度和完整工作区高度', () => {
  const invalid = new PriceCheckOverlaySizeController({ load: () => ({ width: 0, height: 700 }) })
  const failed = new PriceCheckOverlaySizeController({ load: () => { throw new Error('broken state') } })
  const workArea = { width: 1600, height: 900 }
  assert.deepEqual(invalid.resolve(workArea), getDefaultPriceCheckOverlaySize(workArea))
  assert.deepEqual(failed.resolve(workArea), getDefaultPriceCheckOverlaySize(workArea))
})

test('查价浮窗锁定工作区高度且仅从用户缩放事件保存宽度', async () => {
  const [overlay, state] = await Promise.all([
    readFile('electron/modules/priceCheck/overlay.js', 'utf8'),
    readFile('electron/modules/window/state.js', 'utf8')
  ])
  assert.match(overlay, /\.on\('will-resize',[\s\S]*sizeController\.queueUserResize\(newBounds\)/)
  assert.equal((overlay.match(/queueUserResize/g) || []).length, 1)
  assert.match(overlay, /lockPriceCheckOverlayHeight\(this\.window, area\)/)
  assert.equal((overlay.match(/sizeController\.flush\(\)/g) || []).length, 3)
  const persistedSize = state.match(/priceCheckOverlaySize:\s*\{[\s\S]*?\}/)?.[0] || ''
  assert.match(persistedSize, /width: size\?\.width/)
  assert.doesNotMatch(persistedSize, /\bheight:|\bx:|\by:/)
})

// --- 4. Focus restore ---
test('查价浮窗仅在用户关闭或鼠标离开时允许归还游戏焦点', () => {
  const reasons = PRICE_CHECK_OVERLAY_CLOSE_REASONS
  assert.equal(shouldRestoreGameFocus(reasons.USER_DISMISS), true)
  assert.equal(shouldRestoreGameFocus(reasons.POINTER_LEAVE), true)
  assert.equal(shouldRestoreGameFocus(reasons.BLUR), false)
  assert.equal(shouldRestoreGameFocus(reasons.EXTERNAL_ACTION), false)
  assert.equal(shouldRestoreGameFocus(reasons.SYSTEM), false)
  assert.equal(shouldRestoreGameFocus('unknown'), false)
})

test('查价浮窗焦点会话抑制外部动作并保证每次显示最多恢复一次', () => {
  const reasons = PRICE_CHECK_OVERLAY_CLOSE_REASONS
  const session = new PriceCheckOverlayFocusSession()

  assert.equal(session.consumeRestoreRequest(reasons.USER_DISMISS), false)
  session.begin()
  assert.equal(session.consumeRestoreRequest(reasons.USER_DISMISS), false)
  session.begin()
  session.markShown()
  assert.equal(session.consumeRestoreRequest(reasons.USER_DISMISS), true)
  assert.equal(session.consumeRestoreRequest(reasons.POINTER_LEAVE), false)

  session.begin()
  session.markShown()
  session.preserveForExternalAction()
  assert.equal(session.consumeRestoreRequest(reasons.POINTER_LEAVE), false)

  session.begin()
  session.markShown()
  assert.equal(session.consumeRestoreRequest(reasons.BLUR), false)
  assert.equal(session.consumeRestoreRequest(reasons.POINTER_LEAVE), false)
})

test('Windows 游戏聚焦仅在脚本成功验证目标前台后返回成功', async () => {
  let invocation = null
  const execFileImpl = (pythonPath, args, options, callback) => {
    invocation = { pythonPath, args, options }
    callback(null, JSON.stringify({ title: '流放之路', processName: 'PathOfExile_x64.exe' }))
  }
  const result = await activateWindowsGameWindow({
    pythonPath: 'python.exe',
    titles: ['流放之路'],
    processNames: ['PathOfExile_x64.exe'],
    execFileImpl
  })
  assert.equal(result.success, true)
  assert.equal(result.code, WINDOW_ACTIVATION_CODES.GAME_ACTIVATED)
  assert.equal(invocation.pythonPath, 'python.exe')
  assert.equal(invocation.options.windowsHide, true)
  const script = invocation.args[1]
  assert.equal(invocation.args.at(-2), JSON.stringify(['流放之路']))
  assert.equal(invocation.args.at(-1), JSON.stringify(['PathOfExile_x64.exe']))
  assert.match(script, /process_names/)
  assert.match(script, /EnumWindows/)
  assert.match(script, /SetForegroundWindow/)
  assert.match(script, /GetForegroundWindow\(\) != hwnd_value/)
})

test('Windows 游戏聚焦区分目标缺失、权限、系统拒绝和目标变化', async () => {
  const expectedCodes = new Map([
    [23, WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND],
    [24, WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH],
    [25, WINDOW_ACTIVATION_CODES.FOCUS_REFUSED],
    [26, WINDOW_ACTIVATION_CODES.TARGET_CHANGED],
    ['EPERM', WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR]
  ])
  for (const [exitCode, expected] of expectedCodes) {
    const execFileImpl = (_pythonPath, _args, _options, callback) => {
      const error = new Error('focus failed')
      error.code = exitCode
      callback(error)
    }
    const result = await activateWindowsGameWindow({ pythonPath: 'python.exe', execFileImpl })
    assert.deepEqual(result, { success: false, code: expected })
  }
  const throwingExec = () => { throw new Error('spawn failed') }
  assert.deepEqual(await activateWindowsGameWindow({ pythonPath: 'python.exe', execFileImpl: throwingExec }), {
    success: false,
    code: WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
  })
  assert.deepEqual(await activateWindowsGameWindow({ pythonPath: '' }), {
    success: false,
    code: WINDOW_ACTIVATION_CODES.PYTHON_UNAVAILABLE
  })
})

// --- 5. Identity label & metadata rendering ---
test('查价浮窗非传奇勾选框显示底材名、随机名移入元数据区且国际服双语与传奇场景均不重复', async (t) => {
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
  const { default: PriceCheckOverlayView } = await vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')

  const renderOverlay = async (previewState) => {
    const app = createSSRApp(PriceCheckOverlayView, {
      previewMode: true,
      previewState: {
        status: 'ready-to-query',
        league: 'Covens',
        ...previewState,
        model: {
          stateFilters: {},
          properties: [],
          stats: [],
          ...previewState.model
        }
      }
    }).use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  // 1. 稀有装备：勾选框显示实际查询底材名，下方元数据改显示随机名，不重复出现底材名
  const rare = await renderOverlay({
    model: {
      item: { rarity: '稀有', category: '法杖', name: '鲜血 灵唤', baseType: '亵渎法杖' },
      identity: { name: '', type: '亵渎法杖', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true }
    }
  })
  assert.equal(rare('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(rare('.identity-meta').text().trim(), '稀有 · 法杖 · 鲜血 灵唤 · Covens')
  assert.equal(rare('.identity-name').attr('title'), '选中或取消底材名称筛选')
  assert.equal(rare('.identity-pin-btn').attr('aria-label'), '固定底材名称筛选习惯')
  assert.equal((rare('.panel.identity').text().match(/亵渎法杖/g) || []).length, 1)

  // 2. 魔法装备：勾选框显示底材名，元数据行显示带词缀完整名
  const magic = await renderOverlay({
    model: {
      item: { rarity: '魔法', category: '法杖', name: '炙热的 亵渎法杖', baseType: '亵渎法杖' },
      identity: { name: '', type: '亵渎法杖', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true }
    }
  })
  assert.equal(magic('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(magic('.identity-meta').text().trim(), '魔法 · 法杖 · 炙热的 亵渎法杖 · Covens')

  // 3. 普通装备（name === baseType）：勾选框显示底材名，元数据行不重复且不出现空分隔符
  const normal = await renderOverlay({
    model: {
      item: { rarity: '普通', category: '法杖', name: '亵渎法杖', baseType: '亵渎法杖' },
      identity: { name: '', type: '亵渎法杖', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true }
    }
  })
  assert.equal(normal('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(normal('.identity-meta').text().trim(), '普通 · 法杖 · Covens')
  assert.equal((normal('.panel.identity').text().match(/亵渎法杖/g) || []).length, 1)

  // 4. 传奇装备：保持原逻辑，勾选框显示传奇名，元数据行显示底材名
  const unique = await renderOverlay({
    model: {
      item: { rarity: '传奇', category: '法杖', name: '虚空电池', baseType: '亵渎法杖' },
      identity: { name: '虚空电池', type: '亵渎法杖', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true }
    }
  })
  assert.equal(unique('.identity-name strong').text().trim(), '虚空电池')
  assert.equal(unique('.identity-meta').text().trim(), '传奇 · 法杖 · 亵渎法杖 · Covens')
  assert.equal(unique('.identity-name').attr('title'), '选中或取消具体物品名称')
  assert.equal(unique('.identity-pin-btn').attr('aria-label'), '固定物品名称筛选习惯')

  // 5. 未鉴定传奇与地图/专用 displayName 静态标题分支：元数据行仍按原逻辑显示底材名
  const unidUnique = await renderOverlay({
    model: {
      item: { rarity: '传奇', category: '头盔', name: '节庆之面', baseType: '节庆之面', unidentified: true },
      identity: { name: '', type: '节庆之面', category: 'armour.helmet', categoryLabel: '头盔', nameEnabled: true }
    }
  })
  assert.equal(unidUnique('.identity-name').length, 0)
  assert.equal(unidUnique('.identity-static-name').text().trim(), '节庆之面')
  assert.equal(unidUnique('.identity-meta').text().trim(), '传奇 · 头盔 · 节庆之面 · Covens')

  const mapItem = await renderOverlay({
    model: {
      item: { rarity: '稀有', category: '异界地图', name: '腐化尖塔', baseType: '墓地地图' },
      identity: { name: '', type: '地图', displayName: '菌潮地图（墓地）', category: 'map', categoryLabel: '地图', nameEnabled: true }
    }
  })
  assert.equal(mapItem('.identity-name').length, 0)
  assert.equal(mapItem('.identity-static-name').text().trim(), '菌潮地图（墓地）')
  assert.equal(mapItem('.identity-meta').text().trim(), '稀有 · 地图 · 墓地地图 · Covens')

  // 6. 大类不可用（不可取消勾选）：禁用按钮仍显示底材名与语义自洽提示，元数据行显示随机名
  const noCategory = await renderOverlay({
    model: {
      item: { rarity: '稀有', category: '', name: '鲜血 灵唤', baseType: '亵渎法杖' },
      identity: { name: '', type: '亵渎法杖', category: '', categoryLabel: '', nameEnabled: true }
    }
  })
  assert.equal(noCategory('.identity-name').is('[disabled]'), true)
  assert.equal(noCategory('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(noCategory('.identity-name small').text().trim(), '大类不可用，底材名称必须保留')
  assert.equal(noCategory('.identity-name').attr('title'), '无法识别物品大类，必须保留底材名称')
  assert.equal(noCategory('.identity-meta').text().trim(), '稀有 · 未知大类 · 鲜血 灵唤 · Covens')

  // 7. 国际服汉化/双语模式（gameText）：渲染后对比去重准确
  const intlRareCn = await renderOverlay({
    model: {
      item: { rarity: '稀有', category: '法杖', name: 'Blood Call', baseType: 'Profane Wand' },
      identity: { name: '', type: 'Profane Wand', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true },
      presentation: {
        language: 'cn',
        texts: {
          '稀有': '稀有',
          '法杖': '法杖',
          'Profane Wand': '亵渎法杖',
          'Blood Call': '鲜血 灵唤'
        }
      }
    }
  })
  assert.equal(intlRareCn('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(intlRareCn('.identity-meta').text().trim(), '稀有 · 法杖 · 鲜血 灵唤 · Covens')
  assert.equal((intlRareCn('.panel.identity').text().match(/亵渎法杖/g) || []).length, 1)

  const intlNormalMixed = await renderOverlay({
    model: {
      item: { rarity: '普通', category: '法杖', name: '亵渎法杖', baseType: 'Profane Wand' },
      identity: { name: '', type: 'Profane Wand', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true },
      presentation: {
        language: 'cn',
        texts: {
          '普通': '普通',
          '法杖': '法杖',
          'Profane Wand': '亵渎法杖'
        }
      }
    }
  })
  assert.equal(intlNormalMixed('.identity-name strong').text().trim(), '亵渎法杖')
  assert.equal(intlNormalMixed('.identity-meta').text().trim(), '普通 · 法杖 · Covens')
  assert.equal((intlNormalMixed('.panel.identity').text().match(/亵渎法杖/g) || []).length, 1)

  const intlRareEn = await renderOverlay({
    model: {
      item: { rarity: '稀有', category: '法杖', name: 'Blood Call', baseType: 'Profane Wand' },
      identity: { name: '', type: 'Profane Wand', category: 'weapon.wand', categoryLabel: '法杖', nameEnabled: true },
      presentation: {
        language: 'en',
        texts: {
          '稀有': 'Rare',
          '法杖': 'Wands',
          'Profane Wand': 'Profane Wand',
          'Blood Call': 'Blood Call'
        }
      }
    }
  })
  assert.equal(intlRareEn('.identity-name strong').text().trim(), 'Profane Wand')
  assert.equal(intlRareEn('.identity-meta').text().trim(), 'Rare · Wands · Blood Call · Covens')

  // 8. 词缀筛选行不显示属性标签（stat.tags），但保留词缀来源、T阶、文案与等价提示，并渲染底部雕花层
  const polished = await renderOverlay({
    model: {
      item: { rarity: '传奇', category: '胸甲', name: '维多里奥之绝响', baseType: '漆彩束衣' },
      identity: { name: '维多里奥之绝响', type: '漆彩束衣', category: 'armour.chest', categoryLabel: '胸甲', nameEnabled: true },
      stats: [
        {
          key: 'explicit:aura-gem',
          id: 'explicit.stat_aura_gem',
          type: 'explicit',
          text: '此物品上装备的光环技能石等级 +1',
          tags: ['光环', '宝石'],
          tier: null,
          enabled: false
        },
        {
          key: 'explicit:life',
          id: 'explicit.stat_life',
          type: 'explicit',
          text: '+131 最大生命',
          tags: ['生命', '防御'],
          tier: 4,
          enabled: true,
          queryVariants: [{ id: 'a' }, { id: 'b' }]
        }
      ]
    }
  })
  assert.equal(polished('.overlay-bottom-ornament').length, 1)
  assert.equal(polished('.overlay-bottom-ornament').attr('aria-hidden'), 'true')
  const statRows = polished('.stat-row')
  assert.equal(statRows.length, 2)
  assert.equal(statRows.eq(0).find('.stat-source').text().trim(), '外延')
  assert.equal(statRows.eq(0).find('.filter-name').text().trim(), '此物品上装备的光环技能石等级 +1')
  assert.equal(statRows.eq(0).find('.filter-name small').length, 0)
  assert.doesNotMatch(statRows.eq(0).find('.filter-name').text(), /光环、宝石/)
  assert.equal(statRows.eq(1).find('.tier').text().trim(), 'T4')
  assert.equal(statRows.eq(1).find('.filter-name small').length, 1)
  assert.equal(statRows.eq(1).find('.filter-name .equivalence-hint').text().trim(), '已合并多个官方同文案过滤项')
  assert.doesNotMatch(statRows.eq(1).find('.filter-name').text(), /生命、防御/)

  // 9. 词缀筛选区不重复渲染，且状态过滤缺失字段（如旧规则包缺少 vestigial「退化」）默认回退为 'any' 而非 undefined/Select
  const stateSelectModels = {}
  const compatApp = createSSRApp(PriceCheckOverlayView, {
    previewMode: true,
    previewState: {
      status: 'ready-to-query',
      league: 'S31赛季',
      model: {
        item: { rarity: '稀有', category: '地图', name: '刺骨渐进', baseType: '地图' },
        identity: { name: '', type: '地图', category: 'map', categoryLabel: '地图', nameEnabled: true },
        // 故意省略 vestigial（模拟旧云端规则包返回的 stateFilters）
        stateFilters: { identified: 'any', corrupted: 'any' },
        properties: [],
        stats: [
          { key: 'explicit:hexproof', id: 'explicit.stat_hexproof', type: 'explicit', text: '怪物免疫诅咒', tier: 1, enabled: false },
          { key: 'explicit:twinned', id: 'explicit.stat_twinned', type: 'explicit', text: '区域内有两个传奇首领', tier: 1, enabled: false },
          { key: 'explicit:dmg', id: 'explicit.stat_dmg', type: 'explicit', text: '怪物伤害提高 24%', tier: 1, enabled: false }
        ],
        unknownStats: [
          { key: 'explicit:0:unmapped-1', type: 'explicit', text: '怪物的攻击击中施加缓速', tier: 1, reason: '官方交易目录没有对应过滤项' },
          { key: 'explicit:1:unmapped-2', type: 'explicit', text: '怪物的法术击中施加缓速', tier: 1, reason: '官方交易目录没有对应过滤项' }
        ]
      }
    }
  }).use(createPinia())
  compatApp.component('el-icon', { render() { return h('div', this.$slots.default?.()) } })
  compatApp.component('el-option', { render() { return h('div', this.$slots.default?.()) } })
  compatApp.component('el-input-number', { render() { return h('div', this.$slots.default?.()) } })
  compatApp.component('el-select', {
    props: ['modelValue'],
    render() {
      return h('div', { class: 'mock-select', 'data-value': String(this.modelValue) }, this.$slots.default?.())
    }
  })
  const $compat = load(await renderToString(compatApp))
  $compat('.state-filter-grid label').each((_, el) => {
    const label = $compat(el).find('.state-filter-label-text').text().trim()
    stateSelectModels[label] = $compat(el).find('.mock-select').attr('data-value')
  })
  assert.equal(stateSelectModels['退化'], 'any', '旧规则包缺失 vestigial 时退化下拉框应默认绑定 any（任意），不得为空/Select')
  assert.equal(Object.values(stateSelectModels).every((v) => v && v !== 'undefined'), true)
  assert.equal($compat('.filter-row.stat-row').length, 3, '已识别词缀应精确渲染 3 行，不重复')
  assert.equal($compat('.filter-row.unknown').length, 2, '未映射词缀应独立渲染 2 行')
})

test('查价浮窗 5 项界面精修：藏身处悬浮保留红底提亮、原生下拉弹窗严格隔离、目录行留白、底部暗纹与隐藏词缀属性标签', () => {
  const view = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  const ornamentUrl = new URL('../src/domains/priceCheck/art/bottom-ornament.png', import.meta.url)

  // 1. 藏身处按钮悬浮与焦点态必须显式保留 portal.png 背景与无边框，仅在原图上提亮
  assert.match(
    view,
    /\.listing \.travel-btn:hover:not\(:disabled\),\s*\.listing \.travel-btn:focus-visible:not\(:disabled\)\s*\{[^}]*background:\s*url\('\.\/art\/portal\.png'\)\s*center\s*\/\s*contain\s*no-repeat;[^}]*border:\s*none;[^}]*filter:\s*brightness\(1\.\d+\);/s
  )
  assert.match(
    view,
    /\.listing \.travel-btn:active:not\(:disabled\)\s*\{[^}]*background:\s*url\('\.\/art\/portal\.png'\)\s*center\s*\/\s*contain\s*no-repeat;[^}]*border:\s*none;[^}]*filter:\s*brightness\(\.85\);/s
  )

  // 2. 所有 <el-select> 统一使用 poe-price-select-popper 与 :show-arrow="false"，且非 scoped 样式严格隔离在 .poe-price-select-popper 内
  const selectTags = view.match(/<el-select\b[^>]*>/g) || []
  assert.equal(selectTags.length, 3, '查价浮窗移除内联设置抽屉后剩余 3 处 <el-select>（稀有度/状态/属性选项）均应被检查')
  for (const tag of selectTags) {
    assert.match(tag, /popper-class="poe-price-select-popper"/, `缺少专属 popper-class: ${tag}`)
    assert.match(tag, /:show-arrow="false"/, `缺少 :show-arrow="false": ${tag}`)
    assert.match(tag, /:offset="[02]"/, `缺少紧凑 offset: ${tag}`)
  }
  const unscopedStyle = view.match(/<style>\s*([\s\S]*?)<\/style>\s*$/)?.[1] || ''
  assert.ok(unscopedStyle.length > 0, '应存在独立的非 scoped 弹窗样式块')
  assert.match(unscopedStyle, /border-radius:\s*0;/)
  assert.match(unscopedStyle, /border:\s*1px solid #846037;/)
  assert.match(unscopedStyle, /rgba\(6,\s*5,\s*4,\s*0\.94\)/)
  assert.match(unscopedStyle, /rgba\(116,\s*87,\s*49,\s*0\.35\)/)
  assert.match(unscopedStyle, /#8f6537/)
  const ruleSelectors = [...unscopedStyle.matchAll(/(^|\})\s*([^{}]+?)\s*\{/g)].map((m) => m[2].trim())
  assert.ok(ruleSelectors.length >= 6)
  for (const selectorGroup of ruleSelectors) {
    for (const selector of selectorGroup.split(',')) {
      assert.match(selector.trim(), /\.poe-price-select-popper\b/, `非 scoped 规则不得越界污染外部组件: ${selector.trim()}`)
    }
  }

  // 3. 底部目录与云端规则信息行具备上下呼吸间距
  assert.match(view, /\.catalog-status\s*\{[^}]*margin:\s*[6-8]px 0;/)

  // 4. 底部暗纹素材已入库（有效 720×304 PNG），且位于内容层之下、不可交互并向上渐隐
  assert.equal(existsSync(ornamentUrl), true, 'bottom-ornament.png 应存在')
  const png = readFileSync(ornamentUrl)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.deepEqual({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }, { width: 720, height: 304 })
  assert.match(view, /\.overlay-bottom-ornament\s*\{[^}]*pointer-events:\s*none;[^}]*z-index:\s*0;[^}]*bottom-ornament\.png[^}]*mask-image:\s*linear-gradient\(to top,/s)

  // 5. 词缀筛选行模板不再渲染 stat.tags
  assert.doesNotMatch(view, /stat\.tags\?\.length|stat\.tags\.join/)
})

test('查价浮窗全部带图纹路元素在悬浮与交互态下保留原图纹路并具备提亮反馈', () => {
  const view = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  const previewCard = readFileSync(new URL('../src/domains/priceCheck/ListingItemPreviewCard.vue', import.meta.url), 'utf8')

  // 1. 状态过滤折叠标题栏（group.png）：悬浮/焦点/按下均保留 group.png 且无纯色覆盖，提亮/压暗反馈明确
  assert.match(
    view,
    /\.panel \.panel-heading:hover:not\(:disabled\),\s*\.panel \.panel-heading:focus-visible:not\(:disabled\)\s*\{[^}]*background:\s*url\('\.\/art\/group\.png'\)\s*center\s*\/\s*100%\s*100%;[^}]*border:\s*0;[^}]*filter:\s*brightness\(1\.2[0-9]\);/s
  )
  assert.match(
    view,
    /\.panel \.panel-heading:active:not\(:disabled\)\s*\{[^}]*background:\s*url\('\.\/art\/group\.png'\)\s*center\s*\/\s*100%\s*100%;[^}]*border:\s*0;[^}]*filter:\s*brightness\(0\.9[0-9]\);/s
  )

  // 2. 筛选行（stat-row / property-row / identity-name，使用 row.png）：严禁使用纯色 background 简写覆盖 row.png
  assert.doesNotMatch(
    view,
    /\.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\):hover:not\(:disabled\)\s*\{\s*background:\s*#[0-9a-f]+;\s*\}/i
  )
  assert.match(
    view,
    /\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\):not\(\.enabled\):hover:not\(:disabled\):not\(\.disabled\),\s*\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\):not\(\.enabled\):focus-visible:not\(:disabled\):not\(\.disabled\)\s*\{[^}]*linear-gradient\([^)]*rgba\([^}]*url\('\.\/art\/row\.png'\)\s*center\s*\/\s*100%\s*100%;/s
  )
  assert.match(
    view,
    /\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\)\.enabled\s*\{[^}]*linear-gradient\([^)]*rgba\([^}]*url\('\.\/art\/row\.png'\)\s*center\s*\/\s*100%\s*100%;[^}]*--row-text:\s*#ffdc84;/s
  )
  assert.match(
    view,
    /\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\)\.enabled:hover:not\(:disabled\):not\(\.disabled\),\s*\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\)\.enabled:focus-visible:not\(:disabled\):not\(\.disabled\)\s*\{[^}]*linear-gradient\([^)]*rgba\([^}]*url\('\.\/art\/row\.png'\)\s*center\s*\/\s*100%\s*100%;/s
  )
  assert.match(
    view,
    /\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\)\.disabled:hover\s*\{[^}]*url\('\.\/art\/row\.png'\)\s*center\s*\/\s*100%\s*100%;/s
  )
  assert.match(
    view,
    /\.overlay-shell \.filter-row:is\(\.stat-row,\s*\.property-row,\s*\.identity-name\)\.enabled\.disabled:hover\s*\{[^}]*url\('\.\/art\/row\.png'\)\s*center\s*\/\s*100%\s*100%;/s
  )

  // 3. 关闭按钮（覆盖在 market.png 右上角圆形 X 热点上）：透明无边框，悬浮/焦点通过圆形微光与 backdrop-filter 提亮，禁用与按下不盖纯色方框
  assert.match(
    view,
    /\.market-heading \.close-button:hover:not\(:disabled\),\s*\.market-heading \.close-button:focus-visible:not\(:disabled\)\s*\{[^}]*radial-gradient\([^}]*border:\s*0;[^}]*border-radius:\s*50%;[^}]*backdrop-filter:\s*brightness\(1\.2[0-9]\);/s
  )
  assert.match(
    view,
    /\.market-heading \.close-button:active:not\(:disabled\)\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;[^}]*backdrop-filter:\s*brightness\(0\.8[0-9]\);/s
  )
  assert.match(
    view,
    /\.market-heading \.close-button:disabled,\s*\.market-heading \.close-button:disabled:hover\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;/s
  )

  // 4. 琥珀色主操作按钮（amber.png）：悬浮/焦点/按下/禁用均保持 background: transparent 与 border-color: transparent，严禁使用 border: 简写隐式清空 border-image
  assert.match(
    view,
    /\.action-row button:hover:not\(:disabled\)\s*\{[^}]*background:\s*transparent;[^}]*border-color:\s*transparent;[^}]*filter:\s*brightness\(1\.4\);/s
  )
  assert.match(
    view,
    /\.action-row button:focus-visible:not\(:disabled\)\s*\{[^}]*background:\s*transparent;[^}]*border-color:\s*transparent;[^}]*filter:\s*brightness\(1\.3[0-9]\);/s
  )
  assert.match(
    view,
    /\.action-row button:active:not\(:disabled\)\s*\{[^}]*background:\s*transparent;[^}]*border-color:\s*transparent;[^}]*filter:\s*brightness\(0\.9[0-9]\);/s
  )
  assert.match(
    view,
    /\.action-row button:disabled\s*\{[^}]*background:\s*transparent;[^}]*border-color:\s*transparent;[^}]*filter:\s*grayscale\(\.65\);/s
  )
  assert.doesNotMatch(
    view,
    /\.action-row button:(?:hover|focus-visible|active|disabled)[^{]*\{[^}]*\bborder:\s*(?:0|none)\b/
  )

  // 5. 勾选圆点（empty.png / check.png）仅替换 background-image 且保留尺寸定位；预览卡片 6 张标题底图无悬浮覆盖
  assert.match(view, /\.check-label input\[type="checkbox"\]:checked\s*\{\s*background-image:\s*var\(--checked\);\s*\}/)
  assert.match(view, /\.check-label input\[type="checkbox"\]:hover\s*\{\s*filter:\s*brightness\(1\.3\);\s*\}/)
  assert.match(view, /\.filter-row\.enabled::before\s*\{\s*background-image:\s*var\(--checked\);\s*\}/)
  assert.doesNotMatch(previewCard, /:hover|:focus|:active/)
})

test('查价浮窗移除 topbar 与内联设置抽屉，全部 7 项设置收口至软件主窗口且与浮窗实时同步', async (t) => {
  const overlaySrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  const pageSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckView.vue', import.meta.url), 'utf8')
  const overlaySettingsSrc = readFileSync(new URL('../src/domains/settings/panels/OverlaySettingsPanel.vue', import.meta.url), 'utf8')

  // 1. 浮窗彻底移除 .topbar 整行与内联设置抽屉
  assert.doesNotMatch(overlaySrc, /<header\s+class="topbar"|settingsCollapsed|class="[^"]*settings-grid|class="icon-button"|class="settings-icon"|class="dc-rate"|class="preview-badge"|class="shortcut"|syncSetting\(/)
  assert.match(overlaySrc, /\.market-heading\s*\{[^}]*cursor:\s*grab;[^}]*-webkit-app-region:\s*drag;/s)
  assert.match(overlaySrc, /\.close-button\s*\{[^}]*-webkit-app-region:\s*no-drag;/)
  assert.match(overlaySrc, /useOverlayFontScale\('priceCheck',\s*\{\s*applyToRoot:\s*!props\.previewMode,\s*enabled:\s*!props\.previewMode\s*\}\)/)
  assert.match(overlaySrc, /electronApi\.priceCheck\.onSettingsChanged\(\(snapshot\)\s*=>/)

  // 2. 主窗口查价页承接全部原浮窗 7 项设置（含迁移的浮窗字号）且无重复入口
  for (const label of ['在线状态', '挂单时间', '通货', '词缀初始勾选', '浮窗字号', '合并重复挂单', '价格分布自动抓取']) {
    assert.match(pageSrc, new RegExp(`label="${label}"`), `PriceCheckView 应包含「${label}」`)
  }
  assert.match(pageSrc, /appSettings\.updateOverlayFontScaleOverride\('priceCheck', value === 'global' \? null : value\)/)
  assert.match(overlaySettingsSrc, /OVERLAY_FONT_SCALE_TARGET_META/)
  assert.doesNotMatch(overlaySettingsSrc, /collapseListings|autoLoadDistribution|initialSelection/)

  // 3. SSR 验证浮窗预览与主窗口查价页均正常渲染且共享同一份 settingsStore 字号配置源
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
    { default: PriceCheckOverlayView },
    { createPriceCheckPreview },
    { useSettingsStore }
  ] = await Promise.all([
    vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/priceCheck/priceCheckPreview.js'),
    vite.ssrLoadModule('/src/domains/settings/settingsStore.js')
  ])

  const pinia = createPinia()
  const preview = createPriceCheckPreview()
  const overlayApp = createSSRApp(PriceCheckOverlayView, {
    previewMode: true,
    previewState: preview.state,
    previewOptions: preview.options
  }).use(pinia)
  for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
    overlayApp.component(name, { render() { return h('div', this.$slots.default?.()) } })
  }
  const $overlay = load(await renderToString(overlayApp))
  assert.equal($overlay('.topbar').length, 0)
  assert.equal($overlay('.settings-grid').length, 0)
  assert.equal($overlay('.market-heading strong').text().trim(), '市集查价')
  assert.equal($overlay('.panel.identity').length, 1)

  const settingsStore = useSettingsStore(pinia)
  assert.equal(settingsStore.overlayFontScaleOverrides.priceCheck, null)
  settingsStore.updateOverlayFontScaleOverride('priceCheck', 130)
  assert.equal(settingsStore.overlayFontScaleOverrides.priceCheck, 130)
  assert.equal(settingsStore.getOverlayFontScale('priceCheck'), 130)
  settingsStore.updateOverlayFontScaleOverride('priceCheck', null)
  assert.equal(settingsStore.overlayFontScaleOverrides.priceCheck, null)
})
