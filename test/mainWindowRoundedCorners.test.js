import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import {
  MAIN_WINDOW_BACKGROUND_COLORS,
  createMainWindowController,
  resolveMainWindowBackgroundColor,
  resolveMainWindowChromeState
} from '../electron/modules/window/mainWindow.js'
import {
  WINDOW_FULLSCREEN_CLASS,
  WINDOW_MAXIMIZED_CLASS,
  applyMainWindowChromeClasses,
  installMainWindowChromeSync
} from '../src/theme/mainWindowChrome.js'

function createFakeMainWindowEnv(initialState = {}) {
  const instances = []
  let savedStates = []
  const nativeTheme = { themeSource: 'system' }

  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.backgroundColorHistory = [options.backgroundColor]
      this.maximized = false
      this.fullScreen = false
      this.minimized = false
      this.alwaysOnTop = false
      this.destroyed = false
      this.bounds = { x: options.x ?? 100, y: options.y ?? 100, width: options.width ?? 1200, height: options.height ?? 800 }
      this.sentMessages = []
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, payload) => this.sentMessages.push({ channel, payload }),
        isDestroyed: () => this.destroyed,
        isDevToolsOpened: () => false,
        reload: () => {}
      })
      instances.push(this)
    }
    isDestroyed() { return this.destroyed }
    isMinimized() { return this.minimized }
    isMaximized() { return this.maximized }
    isFullScreen() { return this.fullScreen }
    isAlwaysOnTop() { return this.alwaysOnTop }
    getBounds() { return { ...this.bounds } }
    setSize(w, h) { this.bounds = { ...this.bounds, width: w, height: h } }
    setAlwaysOnTop(value) { this.alwaysOnTop = Boolean(value) }
    setBackgroundColor(color) { this.backgroundColorHistory.push(color) }
    maximize() { this.maximized = true; this.emit('maximize') }
    unmaximize() { this.maximized = false; this.emit('unmaximize') }
    setFullScreen(value) {
      this.fullScreen = Boolean(value)
      this.emit(this.fullScreen ? 'enter-full-screen' : 'leave-full-screen')
    }
    show() { this.emit('show') }
    loadFile() { return Promise.resolve() }
    loadURL() { return Promise.resolve() }
  }

  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
  const controller = createMainWindowController({
    BrowserWindow: FakeBrowserWindow,
    screen: { getAllDisplays: () => [display] },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    nativeTheme,
    loadWindowState: () => ({ ...initialState }),
    saveWindowState: (patch) => savedStates.push(patch),
    setTimer: () => 1,
    clearTimer: () => {}
  })

  return { controller, instances, savedStates, nativeTheme }
}

test('主窗口显式启用原生圆角与 thickFrame，并按持久化主题初始化背景色', () => {
  const lightEnv = createFakeMainWindowEnv({ theme: 'light' })
  lightEnv.controller.createMainWindow()
  const lightWin = lightEnv.instances[0]
  assert.equal(lightWin.options.frame, false)
  assert.equal(lightWin.options.thickFrame, true)
  assert.equal(lightWin.options.roundedCorners, true)
  assert.equal(lightWin.options.hasShadow, true)
  assert.equal(lightWin.options.backgroundColor, MAIN_WINDOW_BACKGROUND_COLORS.light)

  const darkEnv = createFakeMainWindowEnv({})
  darkEnv.controller.createMainWindow()
  const darkWin = darkEnv.instances[0]
  assert.equal(darkWin.options.backgroundColor, resolveMainWindowBackgroundColor('dark'))
})

test('主窗口在最大化、还原、全屏、恢复及刷新时准确同步窗口态并刷新背景表面', () => {
  const env = createFakeMainWindowEnv({ theme: 'dark' })
  const win = env.controller.createMainWindow()

  assert.deepEqual(env.controller.getMainWindowChromeState(), { isMaximized: false, isFullScreen: false })
  assert.deepEqual(resolveMainWindowChromeState(null), { isMaximized: false, isFullScreen: false })

  win.emit('ready-to-show')
  assert.deepEqual(
    win.sentMessages.filter(m => m.channel === 'window-state-changed').at(-1)?.payload,
    { isMaximized: false, isFullScreen: false }
  )

  win.maximize()
  assert.deepEqual(env.controller.getMainWindowChromeState(), { isMaximized: true, isFullScreen: false })
  assert.deepEqual(
    win.sentMessages.filter(m => m.channel === 'window-state-changed').at(-1)?.payload,
    { isMaximized: true, isFullScreen: false }
  )
  assert.equal(win.sentMessages.filter(m => m.channel === 'window-maximized').at(-1)?.payload, true)

  const bgCountBeforeUnmax = win.backgroundColorHistory.length
  win.unmaximize()
  assert.deepEqual(env.controller.getMainWindowChromeState(), { isMaximized: false, isFullScreen: false })
  assert.equal(win.backgroundColorHistory.length, bgCountBeforeUnmax + 1)
  assert.equal(win.sentMessages.filter(m => m.channel === 'window-maximized').at(-1)?.payload, false)

  win.setFullScreen(true)
  assert.deepEqual(
    win.sentMessages.filter(m => m.channel === 'window-state-changed').at(-1)?.payload,
    { isMaximized: false, isFullScreen: true }
  )

  const bgCountBeforeLeaveFs = win.backgroundColorHistory.length
  win.setFullScreen(false)
  assert.equal(win.backgroundColorHistory.length, bgCountBeforeLeaveFs + 1)
  assert.deepEqual(
    win.sentMessages.filter(m => m.channel === 'window-state-changed').at(-1)?.payload,
    { isMaximized: false, isFullScreen: false }
  )

  // resized 无状态变化时不应重复刷屏广播
  const stateMsgCountBeforeResize = win.sentMessages.filter(m => m.channel === 'window-state-changed').length
  win.emit('resized')
  assert.equal(win.sentMessages.filter(m => m.channel === 'window-state-changed').length, stateMsgCountBeforeResize)

  // F5 刷新后 did-finish-load 强制重发最新状态
  win.maximized = true
  win.webContents.emit('did-finish-load')
  assert.deepEqual(
    win.sentMessages.filter(m => m.channel === 'window-state-changed').at(-1)?.payload,
    { isMaximized: true, isFullScreen: false }
  )
})

test('syncMainWindowTheme 同步原生 themeSource、窗口背景色并持久化已解析主题', () => {
  const env = createFakeMainWindowEnv({ theme: 'dark' })
  const win = env.controller.createMainWindow()

  const lightResult = env.controller.syncMainWindowTheme({ preference: 'light', resolved: 'light' })
  assert.equal(lightResult.backgroundColor, MAIN_WINDOW_BACKGROUND_COLORS.light)
  assert.equal(env.nativeTheme.themeSource, 'light')
  assert.equal(win.backgroundColorHistory.at(-1), MAIN_WINDOW_BACKGROUND_COLORS.light)
  assert.deepEqual(env.savedStates.at(-1), { theme: 'light' })

  // preference='system' 不得被覆盖为固定 dark/light，同时背景色按 resolved 更新
  const systemDarkResult = env.controller.syncMainWindowTheme({ preference: 'system', resolved: 'dark' })
  assert.equal(systemDarkResult.backgroundColor, MAIN_WINDOW_BACKGROUND_COLORS.dark)
  assert.equal(env.nativeTheme.themeSource, 'system')
  assert.equal(win.backgroundColorHistory.at(-1), MAIN_WINDOW_BACKGROUND_COLORS.dark)
  assert.deepEqual(env.savedStates.at(-1), { theme: 'dark' })
})

test('前端 mainWindowChrome 正确同步最大化/全屏类名并在销毁时清理监听与类名', async () => {
  const classes = new Set()
  const root = {
    classList: {
      toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
      remove: (...names) => names.forEach(n => classes.delete(n))
    }
  }

  let stateHandler = null
  let unsubscribed = 0
  const dispose = installMainWindowChromeSync({
    root,
    windowApi: {
      getState: async () => ({ isMaximized: true, isFullScreen: false }),
      onStateChanged: (cb) => {
        stateHandler = cb
        return () => { unsubscribed += 1 }
      },
      onMaximized: () => () => { unsubscribed += 1 }
    }
  })

  await Promise.resolve()
  assert.equal(classes.has(WINDOW_MAXIMIZED_CLASS), true)
  assert.equal(classes.has(WINDOW_FULLSCREEN_CLASS), false)

  stateHandler({ isMaximized: false, isFullScreen: true })
  assert.equal(classes.has(WINDOW_MAXIMIZED_CLASS), false)
  assert.equal(classes.has(WINDOW_FULLSCREEN_CLASS), true)

  stateHandler({ isMaximized: false, isFullScreen: false })
  assert.equal(classes.has(WINDOW_MAXIMIZED_CLASS), false)
  assert.equal(classes.has(WINDOW_FULLSCREEN_CLASS), false)

  applyMainWindowChromeClasses(root, { isMaximized: true, isFullScreen: false })
  assert.equal(classes.has(WINDOW_MAXIMIZED_CLASS), true)

  dispose()
  assert.equal(unsubscribed, 2)
  assert.equal(classes.has(WINDOW_MAXIMIZED_CLASS), false)
  assert.equal(classes.has(WINDOW_FULLSCREEN_CLASS), false)
})

test('样式与入口源码审计：常态圆角裁剪覆盖主外壳与全屏遮罩，最大化/全屏自动切直角且不影响独立浮窗', () => {
  const commonLess = readFileSync(new URL('../src/styles/common.less', import.meta.url), 'utf8')
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')

  assert.match(commonLess, /html\.main-window-theme\s*\{[\s\S]*--window-corner-radius:\s*8px;/)
  assert.match(commonLess, /html\.main-window-theme\.window-is-maximized,\s*html\.main-window-theme\.window-is-fullscreen\s*\{[\s\S]*--window-corner-radius:\s*0px;/)
  assert.match(commonLess, /html\.main-window-theme \.app-root\.main-window[\s\S]*clip-path:\s*inset\(0 round var\(--window-corner-radius\)\)/)
  assert.match(commonLess, /html\.main-window-theme \.el-overlay[\s\S]*clip-path:\s*inset\(0 round var\(--window-corner-radius\)\)/)
  assert.match(indexHtml, /html\[data-startup-window="main"\] #app-loading[\s\S]*border-radius:\s*var\(--window-corner-radius,\s*8px\)/)
  assert.match(indexHtml, /standalonePaths\s*=\s*new Set\([\s\S]*'\/mechanic-feedback-overlay'/)

  const stateListenerIdx = preload.indexOf('onWindowStateChanged:')
  assert.ok(stateListenerIdx >= 0)
  assert.match(preload.slice(stateListenerIdx, stateListenerIdx + 240), /return \(\) => ipcRenderer\.removeListener/)
})
