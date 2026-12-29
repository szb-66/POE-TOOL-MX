import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  MAIN_WINDOW_TITLE,
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import { createMainWindowController } from '../electron/modules/window/mainWindow.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import { createCraftingOverlayController } from '../electron/modules/window/craftingOverlay.js'
import { createBagOverlayController } from '../electron/modules/window/bagOverlay.js'
import { createDebugOverlayController } from '../electron/modules/window/debugOverlay.js'
import { createScreenPickerController } from '../electron/modules/window/screenPicker.js'
import { LoadingFeedbackOverlayManager } from '../electron/modules/loadingFeedback/overlay.js'
import { RecognitionFeedbackOverlayManager } from '../electron/modules/window/recognitionFeedbackOverlay.js'
import { MechanicFeedbackOverlayManager } from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import { SanctumOverlay } from '../electron/modules/sanctum/overlay.js'
import { SanctumControlOverlay } from '../electron/modules/sanctum/controlOverlay.js'
import { PoeCnAuthService } from '../electron/modules/chaosRecipe/auth.js'
import { ChallengeSyncService } from '../electron/modules/challenges/syncService.js'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { getPriceCheckOverlayBounds } from '../electron/modules/priceCheck/overlayPosition.js'
import { PriceCheckOverlaySizeController } from '../electron/modules/priceCheck/overlaySize.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walkJsFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) results.push(...walkJsFiles(full))
    else if (full.endsWith('.js') || full.endsWith('.cjs') || full.endsWith('.mjs')) results.push(full)
  }
  return results
}

function createFakeBrowserWindowClass() {
  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.titleUpdates = []
      this.bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 400,
        height: options.height ?? 300
      }
      this.visible = Boolean(options.show ?? true)
      this.opacity = options.opacity ?? 1
      this.focusable = options.focusable ?? true
      this.ignoreMouse = false
      this.alwaysOnTopCalls = []
      this.destroyed = false
      this.focused = false
      this.calls = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: instances.length + 1,
        send: () => {},
        isLoadingMainFrame: () => false,
        setBackgroundThrottling: (value) => this.calls.push(['throttling', value]),
        setWindowOpenHandler: () => {},
        isDevToolsOpened: () => false
      })
      instances.push(this)
    }
    setTitle(value) { this.title = value; this.titleUpdates.push(value) }
    getTitle() { return this.title }
    setAlwaysOnTop(...args) { this.alwaysOnTopCalls.push(args); this.calls.push(['alwaysOnTop', ...args]) }
    isAlwaysOnTop() { return Boolean(this.alwaysOnTopCalls.at(-1)?.[0]) }
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouse = ignore; this.calls.push(['ignoreMouse', ignore, opts]) }
    setFocusable(value) { this.focusable = value; this.calls.push(['focusable', value]) }
    setOpacity(value) { this.opacity = value; this.calls.push(['opacity', value]) }
    setContentProtection(value) { this.contentProtection = value }
    setMinimumSize() {}
    setMaximumSize() {}
    removeMenu() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    isMinimized() { return false }
    isMaximized() { return false }
    isFullScreen() { return false }
    show() { this.visible = true; this.calls.push(['show']) }
    showInactive() { this.visible = true; this.calls.push(['showInactive']) }
    hide() { this.visible = false; this.calls.push(['hide']) }
    focus() { this.focused = true; this.calls.push(['focus']) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
    destroy() { this.destroyed = true; this.visible = false; this.calls.push(['destroy']); this.emit('closed') }
  }
  return { FakeBrowserWindow, instances }
}

function dispatchPageTitleUpdate(win, nextTitle = MAIN_WINDOW_TITLE) {
  let defaultPrevented = false
  win.emit('page-title-updated', {
    preventDefault() { defaultPrevented = true }
  }, nextTitle)
  if (!defaultPrevented) win.title = nextTitle
  return defaultPrevented
}

test('WINDOW_TITLES 仅主窗口使用「流放助手」，其余悬浮窗标题均唯一且互不冲突', () => {
  assert.equal(WINDOW_TITLES.MAIN, '流放助手')
  const nonMainEntries = Object.entries(WINDOW_TITLES).filter(([key]) => key !== 'MAIN')
  assert.ok(nonMainEntries.length >= 16)
  const seen = new Set()
  for (const [key, title] of nonMainEntries) {
    assert.equal(typeof title, 'string', key)
    assert.ok(title.trim().length > 0, key)
    assert.notEqual(title, MAIN_WINDOW_TITLE, `${key} 不得使用主窗口标题`)
    assert.equal(seen.has(title), false, `${key} 标题重复: ${title}`)
    seen.add(title)
  }
})

test('createOverlayWindowOptions 在 Windows 下附加 toolbar 工具窗类型且跨平台保留独立标题', () => {
  const winOpts = createOverlayWindowOptions({ frame: false, transparent: true }, {
    title: WINDOW_TITLES.PRICE_CHECK_OVERLAY,
    platform: 'win32'
  })
  assert.equal(winOpts.type, 'toolbar')
  assert.equal(winOpts.title, WINDOW_TITLES.PRICE_CHECK_OVERLAY)
  assert.equal(winOpts.frame, false)
  assert.equal(winOpts.transparent, true)

  const linuxOpts = createOverlayWindowOptions({ frame: false }, {
    title: WINDOW_TITLES.PRICE_CHECK_OVERLAY,
    platform: 'linux'
  })
  assert.equal(Object.hasOwn(linuxOpts, 'type'), false)
  assert.equal(linuxOpts.title, WINDOW_TITLES.PRICE_CHECK_OVERLAY)
})

test('lockWindowTitle 设置独立标题并阻止 page-title-updated 覆盖为「流放助手」', () => {
  const { FakeBrowserWindow } = createFakeBrowserWindowClass()
  const win = new FakeBrowserWindow({ title: '' })
  lockWindowTitle(win, WINDOW_TITLES.PRICE_CHECK_OVERLAY)
  assert.equal(win.getTitle(), WINDOW_TITLES.PRICE_CHECK_OVERLAY)

  const prevented = dispatchPageTitleUpdate(win, MAIN_WINDOW_TITLE)
  assert.equal(prevented, true)
  assert.equal(win.getTitle(), WINDOW_TITLES.PRICE_CHECK_OVERLAY)
})

test('全仓 BrowserWindow 审计：除主窗口外全部具备独立标题并锁定 page-title-updated', () => {
  const electronFiles = walkJsFiles(path.join(repoRoot, 'electron'))
  const windowCreationFiles = []
  for (const filePath of electronFiles) {
    const content = readFileSync(filePath, 'utf8')
    if (/\bnew\s+(?:this\.)?BrowserWindow(?:Class)?\s*\(/.test(content)) {
      const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/')
      windowCreationFiles.push({ rel, content })
    }
  }
  assert.ok(windowCreationFiles.length >= 15, `应扫描到全部窗口创建点，实际 ${windowCreationFiles.length}`)

  const nonOverlayWebWindowFiles = new Set([
    'electron/modules/chaosRecipe/auth.js',
    'electron/modules/window/tradeBrowserWindow.js',
    'electron/modules/challenges/syncService.js'
  ])
  for (const { rel, content } of windowCreationFiles) {
    if (rel === 'electron/modules/window/mainWindow.js') {
      assert.match(content, /title:\s*WINDOW_TITLES\.MAIN/, `${rel} 应显式设置主窗口标题`)
      continue
    }
    assert.match(content, /lockWindowTitle\(/, `${rel} 必须调用 lockWindowTitle 防止前端 <title> 覆盖`)
    if (nonOverlayWebWindowFiles.has(rel)) {
      assert.doesNotMatch(content, /createOverlayWindowOptions\(/, '网页登录窗/内置市集窗/官网挑战同步窗不是工具浮窗，不应设为 toolbar')
    } else {
      assert.match(content, /createOverlayWindowOptions\(/, `${rel} 悬浮窗必须使用 createOverlayWindowOptions`)
    }
  }
})

test('主窗口与全部窗口控制器均按规范设置标题、工具窗样式并拦截标题覆盖', async () => {
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    screenToDipRect: (_w, rect) => rect,
    dipToScreenPoint: (pt) => pt
  }
  const nativeImage = { createFromPath: () => ({ isEmpty: () => true }) }
  const loadWindowState = () => ({})
  const saveWindowState = () => {}
  const installExternalLinkPolicy = () => {}

  // 1. Main window
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const main = createMainWindowController({
      BrowserWindow: FakeBrowserWindow, screen, nativeImage, loadWindowState, saveWindowState
    })
    main.createMainWindow()
    assert.equal(instances[0].options.title, MAIN_WINDOW_TITLE)
    assert.equal(instances[0].options.type, undefined)
  }

  // 2. StoryOverlay, CraftingOverlay, BagOverlay, DebugOverlay
  const overlayChecks = [
    {
      name: 'story',
      expectedTitle: WINDOW_TITLES.STORY_OVERLAY,
      run(FakeBrowserWindow) {
        const ctrl = createStoryOverlayController({
          BrowserWindow: FakeBrowserWindow, screen, loadWindowState, saveWindowState, installExternalLinkPolicy
        })
        ctrl.createStoryOverlayWindow({ act: 1 })
        ctrl.closeStoryOverlayWindow()
      }
    },
    {
      name: 'crafting',
      expectedTitle: WINDOW_TITLES.CRAFTING_OVERLAY,
      run(FakeBrowserWindow) {
        const ctrl = createCraftingOverlayController({
          BrowserWindow: FakeBrowserWindow, screen, nativeImage, loadWindowState, saveWindowState, installExternalLinkPolicy
        })
        ctrl.createOverlayWindow()
        ctrl.closeOverlayWindow()
      }
    },
    {
      name: 'bag',
      expectedTitle: WINDOW_TITLES.BAG_STASH_OVERLAY,
      run(FakeBrowserWindow) {
        const ctrl = createBagOverlayController({
          BrowserWindow: FakeBrowserWindow, screen, loadWindowState, saveWindowState, installExternalLinkPolicy
        })
        ctrl.createBagStashOverlayWindow({ visible: true })
        ctrl.closeBagStashOverlayWindow()
      }
    },
    {
      name: 'debug',
      expectedTitle: WINDOW_TITLES.DEBUG_OVERLAY,
      run(FakeBrowserWindow) {
        const ctrl = createDebugOverlayController({
          BrowserWindow: FakeBrowserWindow, screen, installExternalLinkPolicy
        })
        ctrl.createDebugWindow()
        ctrl.closeDebugWindow()
      }
    },
    {
      name: 'loadingFeedback',
      expectedTitle: WINDOW_TITLES.LOADING_FEEDBACK_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new LoadingFeedbackOverlayManager({ BrowserWindowClass: FakeBrowserWindow, screenApi: screen, platform: 'win32' })
        mgr.ensureWindow()
        mgr.close()
      }
    },
    {
      name: 'recognitionFeedback',
      expectedTitle: WINDOW_TITLES.RECOGNITION_FEEDBACK_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new RecognitionFeedbackOverlayManager({ BrowserWindowClass: FakeBrowserWindow, screenApi: screen })
        mgr.prime()
        mgr.close()
      }
    },
    {
      name: 'faustusFeedback',
      expectedTitle: WINDOW_TITLES.FAUSTUS_FEEDBACK_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new RecognitionFeedbackOverlayManager({
          BrowserWindowClass: FakeBrowserWindow,
          screenApi: screen,
          title: WINDOW_TITLES.FAUSTUS_FEEDBACK_OVERLAY
        })
        mgr.prime()
        mgr.close()
      }
    },
    {
      name: 'mechanicFeedback',
      expectedTitle: WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new MechanicFeedbackOverlayManager({
          BrowserWindowClass: FakeBrowserWindow,
          screenApi: screen,
          platform: 'win32'
        })
        mgr.prime()
        mgr.close()
      }
    },
    {
      name: 'sanctumOverlay',
      expectedTitle: WINDOW_TITLES.SANCTUM_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new SanctumOverlay({
          service: { subscribe: () => () => {}, getState: () => ({}) },
          BrowserWindowClass: FakeBrowserWindow,
          screenApi: screen,
          platform: 'win32',
          setIntervalFn: () => 1,
          clearIntervalFn: () => {}
        })
        mgr.ensureWindow()
        mgr.destroy()
      }
    },
    {
      name: 'sanctumControlOverlay',
      expectedTitle: WINDOW_TITLES.SANCTUM_CONTROL_OVERLAY,
      run(FakeBrowserWindow) {
        const mgr = new SanctumControlOverlay({
          service: { enabled: false, state: {}, subscribe: () => () => {}, getState: () => ({}), publish() {}, persist() {} },
          detection: { subscribe: () => () => {}, getState: () => ({}), registerConsumer() {}, unregisterConsumer() {} },
          automationLock: { subscribe: () => () => {}, getState: () => ({}) },
          BrowserWindowClass: FakeBrowserWindow,
          screenApi: screen
        })
        mgr.ensureWindow()
        mgr.destroy()
      }
    }
  ]

  for (const item of overlayChecks) {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    item.run(FakeBrowserWindow)
    assert.equal(instances.length, 1, item.name)
    const win = instances[0]
    assert.equal(win.options.title, item.expectedTitle, item.name)
    assert.equal(win.getTitle(), item.expectedTitle, item.name)
    assert.notEqual(win.getTitle(), MAIN_WINDOW_TITLE, item.name)
    if (process.platform === 'win32') {
      assert.equal(win.options.type, 'toolbar', `${item.name} 在 win32 应设置 type: toolbar`)
    }
    assert.equal(dispatchPageTitleUpdate(win, MAIN_WINDOW_TITLE), true, `${item.name} 应拦截标题覆盖`)
    assert.equal(win.getTitle(), item.expectedTitle, item.name)
  }

  // 3. ScreenPicker
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const picker = createScreenPickerController({
      BrowserWindow: FakeBrowserWindow,
      screen,
      desktopCapturer: { getSources: async () => [] },
      installExternalLinkPolicy,
      minimizeMainWindowForAutomation: async () => true,
      getWindowActivation: () => ({ activateGame: async () => ({ success: false, code: 'test' }), activateMain: async () => ({ success: true }) }),
      describeGameActivationFailure: () => 'failed'
    })
    await picker.pickScreenCoordinate()
    assert.equal(instances.length, 1)
    assert.equal(instances[0].options.title, WINDOW_TITLES.SCREEN_PICKER)
    assert.equal(dispatchPageTitleUpdate(instances[0], '屏幕选取'), true)
    assert.equal(instances[0].getTitle(), WINDOW_TITLES.SCREEN_PICKER)
  }

  // 4. PoeCnAuthService web login window
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const auth = new PoeCnAuthService({
      session: { cookies: { on() {}, removeListener() {} } },
      BrowserWindow: FakeBrowserWindow,
      server: { origin: 'https://poe.game.qq.com', label: '国服' }
    })
    await auth.openWebLogin()
    assert.equal(instances.length, 1)
    assert.equal(instances[0].options.title, '流放助手 - 登录国服流放之路')
    assert.equal(instances[0].options.type, undefined)
    assert.equal(dispatchPageTitleUpdate(instances[0], MAIN_WINDOW_TITLE), true)
    assert.equal(instances[0].getTitle(), '流放助手 - 登录国服流放之路')
    instances[0].close()
  }

  // 5. ChallengeSyncService interactive web sync window
  {
    const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
    const syncService = new ChallengeSyncService({
      BrowserWindow: FakeBrowserWindow,
      defaultSession: {},
      server: { id: 'cn', origin: 'https://poe.game.qq.com', label: '国服' },
      catalog: { challenges: [] }
    })
    const syncPromise = syncService.runInteractiveChallengeSync({
      server: { id: 'cn', origin: 'https://poe.game.qq.com', label: '国服' },
      targetSession: {},
      startUrl: 'https://poe.game.qq.com/my-account',
      targetCatalog: { challenges: [] }
    })
    assert.equal(instances.length, 1)
    assert.equal(instances[0].options.title, '流放助手 - 同步国服赛季挑战进度')
    assert.equal(instances[0].options.type, undefined)
    assert.equal(dispatchPageTitleUpdate(instances[0], MAIN_WINDOW_TITLE), true)
    assert.equal(instances[0].getTitle(), '流放助手 - 同步国服赛季挑战进度')
    instances[0].close()
    await syncPromise
  }
})

test('剧情浮窗透明度设为 0 时真正隐藏窗口，恢复非 0 透明度后重新不抢焦点显示', () => {
  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 0, y: 0 })
  }
  const story = createStoryOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen,
    loadWindowState: () => ({}),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })

  story.createStoryOverlayWindow({ act: 1 }, { opacity: 80 })
  const win = instances[0]
  win.webContents.emit('did-finish-load')
  assert.equal(win.isVisible(), true)
  assert.equal(win.opacity, 0.8)

  story.setStoryOverlayOpacity(0)
  assert.equal(win.opacity, 0)
  assert.equal(win.isVisible(), false, '透明度 0 时必须真正 hide，不能保持 Visible=True + Alpha=0')

  story.setStoryOverlayOpacity(65)
  assert.equal(win.opacity, 0.65)
  assert.equal(win.isVisible(), true)
  assert.equal(win.calls.some(([name]) => name === 'show'), false, '恢复显示不得抢焦点')

  story.closeStoryOverlayWindow()
})

test('PriceCheckOverlayManager 预热结束后真正隐藏停泊，并锁定独立标题与 toolbar 样式', async () => {
  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const scheduled = []
  const switches = new Set()
  const commandLine = {
    hasSwitch: (key) => switches.has(key),
    appendSwitch: (key) => switches.add(key),
    removeSwitch: (key) => switches.delete(key)
  }
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getCursorScreenPoint: () => ({ x: 500, y: 500 }),
      getDisplayNearestPoint: () => display
    },
    path,
    process: { ...process, env: {} },
    setTimeout: (fn, ms) => {
      const entry = { fn, ms }
      scheduled.push(entry)
      return { unref() {} }
    },
    clearInterval,
    setInterval,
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

  const manager = new Manager({ commandLine })
  manager.prepare()
  assert.equal(instances.length, 1)
  const win = instances[0]
  assert.equal(win.options.title, WINDOW_TITLES.PRICE_CHECK_OVERLAY)
  if (process.platform === 'win32') {
    assert.equal(win.options.type, 'toolbar')
  }
  assert.equal(dispatchPageTitleUpdate(win, MAIN_WINDOW_TITLE), true)
  assert.equal(win.getTitle(), WINDOW_TITLES.PRICE_CHECK_OVERLAY)
  assert.equal(win.isVisible(), false)

  // ready-to-show -> prime() -> 16ms 后 finishPrime() 真正 hide()
  win.emit('ready-to-show')
  assert.equal(win.isVisible(), true)
  assert.equal(win.opacity, 0)
  assert.equal(win.focusable, false)
  assert.equal(scheduled.length, 1)

  scheduled[0].fn()
  assert.equal(manager.ready, true)
  assert.equal(win.isVisible(), false, '预热完成且无待显示请求时应真正隐藏停泊')
  assert.equal(win.focusable, false)
  assert.equal(switches.size, 0)

  // 触发查价并渲染完成 -> showInactive + setOpacity(1) + focus + screen-saver 置顶
  manager.create({ status: 'ready' }, { reposition: false })
  manager.markRendered(win.webContents, manager.displayGeneration)
  assert.equal(win.isVisible(), true)
  assert.equal(win.opacity, 1)
  assert.equal(win.focusable, true)
  assert.equal(win.ignoreMouse, false)
  assert.deepEqual(win.alwaysOnTopCalls.at(-1), [true, 'screen-saver'])

  // 关闭 -> park() 真正隐藏且释放焦点/置为穿透
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
  assert.equal(win.isVisible(), false)
  assert.equal(win.opacity, 0)
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.equal(manager.presentation.isInteractive(), false)

  manager.destroy()
})

test('纯展示浮窗使用 forward:false 鼠标穿透，避免额外挂载全局鼠标钩子', () => {
  // 1. DebugOverlay 运行时验证
  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 0, y: 0 })
  }
  const debugCtrl = createDebugOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen,
    installExternalLinkPolicy: () => {}
  })
  debugCtrl.createDebugWindow()
  assert.equal(instances.length, 1)
  const ignoreCalls = instances[0].calls.filter(([name]) => name === 'ignoreMouse')
  assert.deepEqual(ignoreCalls, [['ignoreMouse', true, { forward: false }]])
  debugCtrl.closeDebugWindow()

  // 2. 源码审计：所有悬浮窗与拖拽穿透控制器均不得使用 forward: true（杜绝 Windows WH_MOUSE_LL 全局鼠标钩子）
  for (const rel of [
    'electron/modules/window/debugOverlay.js',
    'electron/modules/window/overlayDrag.js',
    'electron/modules/window/craftingOverlay.js',
    'electron/modules/window/storyOverlay.js',
    'electron/modules/mapTracker/overlay.js',
    'electron/modules/chaosRecipe/overlay.js'
  ]) {
    const content = readFileSync(path.join(repoRoot, rel), 'utf8')
    assert.doesNotMatch(content, /setIgnoreMouseEvents\([^)]*forward:\s*true/, `${rel} 不应使用 { forward: true }`)
  }
})

test('MapTrackerOverlayManager.update() 仅在窗口未显示时调用 showInactive()', () => {
  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const overlaySource = readFileSync(new URL('../electron/modules/mapTracker/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace(/export const /g, 'const ')
    .replace('export class', 'class')

  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const Manager = vm.runInNewContext(`${overlaySource}\nMapTrackerOverlayManager`, {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 })
    },
    path,
    process: { ...process, env: {} },
    structuredClone,
    defaultMapTrackerOverlayBounds: () => ({ x: 100, y: 100, width: 228, height: 36 }),
    shouldShowMapTrackerOverlay: (snapshot) => Boolean(snapshot?.show),
    OverlayDragPassthroughController: class {
      start() {}
      stop() {}
      setDragging() {}
    },
    OverlayDragSession: class {
      constructor() { this.active = false }
    },
    getFixedOverlayDragBounds: (point, _area, size) => ({ x: point.x, y: point.y, ...size }),
    BASE_MAP_TRACKER_OVERLAY_SIZE: Object.freeze({ width: 228, height: 36 }),
    clampOverlayFontScaleFactor: (factor) => Number.isFinite(Number(factor)) ? Math.max(0.9, Math.min(1.5, Number(factor))) : 1,
    resolveMapTrackerOverlaySize: () => ({ width: 228, height: 36 }),
    isPointInLeftOverlayDragHandle: () => false,
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle
  })

  let listener = null
  const manager = new Manager({
    service: {
      onSnapshot: (fn) => { listener = fn; return () => {} },
      snapshot: () => ({ show: true, settings: { overlay: {} } }),
      updateSettings: async () => {}
    }
  })

  listener({ show: true, settings: { overlay: {} } })
  assert.equal(instances.length, 1)
  const win = instances[0]
  assert.equal(win.isVisible(), true)
  assert.equal(win.calls.filter(([name]) => name === 'showInactive').length, 1)

  // 已可见状态下连续收到多次快照更新，不得重复调用 showInactive()
  listener({ show: true, count: 2, settings: { overlay: {} } })
  listener({ show: true, count: 3, settings: { overlay: {} } })
  assert.equal(win.calls.filter(([name]) => name === 'showInactive').length, 1)

  // 隐藏后再次显示，才重新调用 showInactive()
  listener({ show: false, settings: { overlay: {} } })
  assert.equal(win.isVisible(), false)
  listener({ show: true, count: 4, settings: { overlay: {} } })
  assert.equal(win.isVisible(), true)
  assert.equal(win.calls.filter(([name]) => name === 'showInactive').length, 2)

  manager.destroy()
})

test('index.html standalonePaths 覆盖全部 noLayout 独立浮窗路由，且 RecognitionFeedbackOverlayManager 使用最小化 overlayPreload 并在加载失败时自动重建', () => {
  const routerSrc = readFileSync(path.join(repoRoot, 'src/router/index.js'), 'utf8')
  const indexHtml = readFileSync(path.join(repoRoot, 'index.html'), 'utf8')
  const noLayoutPaths = [...routerSrc.matchAll(/path:\s*'([^']+)'[\s\S]{0,200}?noLayout:\s*true/g)].map(m => m[1])
  const standaloneBlock = indexHtml.match(/const standalonePaths = new Set\(\[([\s\S]*?)\]\)/)?.[1] || ''
  const standalonePaths = new Set([...standaloneBlock.matchAll(/'([^']+)'/g)].map(m => m[1]))

  assert.ok(noLayoutPaths.length >= 15)
  for (const routePath of noLayoutPaths) {
    assert.equal(standalonePaths.has(routePath), true, `index.html standalonePaths 缺少独立浮窗路由 ${routePath}`)
  }

  const { FakeBrowserWindow, instances } = createFakeBrowserWindowClass()
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    screenToDipRect: (_w, rect) => rect
  }
  const mgr = new RecognitionFeedbackOverlayManager({
    BrowserWindowClass: FakeBrowserWindow,
    screenApi: screen
  })
  mgr.prime()
  assert.equal(instances.length, 1)
  const firstWin = instances[0]
  assert.match(firstWin.options.webPreferences.preload.replace(/\\/g, '/'), /electron\/overlayPreload\.cjs$/)

  // 忽略正常导航取消 (-3)，真实主框架加载失败 (-2) 时销毁坏窗口并允许下次 prime 重建
  firstWin.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', '', true)
  assert.equal(firstWin.isDestroyed(), false)
  assert.equal(mgr.window, firstWin)

  firstWin.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', '', true)
  assert.equal(firstWin.isDestroyed(), true)
  assert.equal(mgr.window, null)

  mgr.prime()
  assert.equal(instances.length, 2)
  mgr.close()
})
