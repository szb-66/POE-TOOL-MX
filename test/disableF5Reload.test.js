import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import * as Vue from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createMainWindowController } from '../electron/modules/window/mainWindow.js'
import { TradeBrowserWindowManager } from '../electron/modules/window/tradeBrowserWindow.js'
import { interpretCaptureEvent } from '../src/utils/keyCapture.js'
import { validateShortcuts } from '../src/utils/shortcutValidator.js'
import { installDisableF5RefreshGuard, isF5KeyEvent } from '../src/utils/disableF5Refresh.js'

const readRepoFile = (relativePath) => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

function createFakeMainWindowEnv() {
  const instances = []
  let reloadCalls = 0
  let reloadIgnoringCacheCalls = 0
  let forceRefreshCalls = 0
  let openDevToolsCalls = 0

  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.destroyed = false
      this.maximized = false
      this.fullScreen = false
      this.alwaysOnTop = false
      this.bounds = { x: 100, y: 100, width: 1200, height: 800 }
      this.webContents = Object.assign(new EventEmitter(), {
        send: () => {},
        isDestroyed: () => this.destroyed,
        isDevToolsOpened: () => false,
        openDevTools: () => { openDevToolsCalls += 1 },
        closeDevTools: () => {},
        reload: () => { reloadCalls += 1 },
        reloadIgnoringCache: () => { reloadIgnoringCacheCalls += 1 }
      })
      instances.push(this)
    }
    isDestroyed() { return this.destroyed }
    isMinimized() { return false }
    isMaximized() { return this.maximized }
    isFullScreen() { return this.fullScreen }
    isAlwaysOnTop() { return this.alwaysOnTop }
    getBounds() { return { ...this.bounds } }
    setAlwaysOnTop(value) { this.alwaysOnTop = Boolean(value) }
    setBackgroundColor() {}
    show() {}
    loadFile() { return Promise.resolve() }
    loadURL() { return Promise.resolve() }
  }

  const controller = createMainWindowController({
    BrowserWindow: FakeBrowserWindow,
    screen: { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    loadWindowState: () => ({ theme: 'dark' }),
    saveWindowState: () => {},
    setTimer: () => 1,
    clearTimer: () => {}
  })

  const win = controller.createMainWindow({
    requestForceRefresh: () => { forceRefreshCalls += 1 }
  })

  return {
    win,
    instances,
    counts: () => ({
      reloadCalls,
      reloadIgnoringCacheCalls,
      forceRefreshCalls,
      openDevToolsCalls
    })
  }
}

function createFakeDomWindow() {
  const listeners = new Map()
  const keyOf = (type, capture) => `${type}:${capture ? 'capture' : 'bubble'}`

  const addEventListener = (type, fn, options = false) => {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const bucketKey = keyOf(type, capture)
    if (!listeners.has(bucketKey)) listeners.set(bucketKey, new Set())
    listeners.get(bucketKey).add(fn)
  }

  const removeEventListener = (type, fn, options = false) => {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    listeners.get(keyOf(type, capture))?.delete(fn)
  }

  const dispatchKeydown = (key, extra = {}) => {
    let defaultPrevented = false
    let propagationStopped = false
    const event = {
      type: 'keydown',
      key,
      code: extra.code ?? (key.toUpperCase() === 'F5' ? 'F5' : ''),
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ...extra,
      get defaultPrevented() {
        return defaultPrevented
      },
      preventDefault() {
        defaultPrevented = true
      },
      stopPropagation() {
        propagationStopped = true
      }
    }

    // 真实浏览器事件顺序：先捕获阶段，若未被 stopPropagation 再执行冒泡阶段
    for (const fn of Array.from(listeners.get(keyOf('keydown', true)) || [])) {
      fn(event)
    }
    if (!propagationStopped) {
      for (const fn of Array.from(listeners.get(keyOf('keydown', false)) || [])) {
        fn(event)
      }
    }
    return { event, defaultPrevented, propagationStopped }
  }

  return {
    addEventListener,
    removeEventListener,
    dispatchKeydown
  }
}

function mountKeyCaptureInput({ props = {}, fakeWindow, electronApi }) {
  const source = readRepoFile('src/components/common/KeyCaptureInput.vue')
  const { descriptor } = parse(source)
  const compiled = compileScript(descriptor, {
    id: 'key-capture-f5-test',
    inlineTemplate: true,
    genDefaultAs: 'component'
  }).content
    .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
    .replace(/^import .*$/gm, '')

  const fakeDocument = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  const component = new Function(
    'Vue',
    'interpretCaptureEvent',
    'electronApi',
    'window',
    'document',
    `${compiled}; return component`
  )(Vue, interpretCaptureEvent, electronApi, fakeWindow, fakeDocument)

  const node = (type, text = '') => ({
    type,
    text,
    props: {},
    children: [],
    parent: null,
    focus: () => {},
    blur: () => {},
    contains: () => true
  })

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
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
    },
    parentNode: (target) => target.parent,
    nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })

  const emitted = { update: [], change: [] }
  const root = node('root')
  const app = renderer.createApp({
    render: () => Vue.h(component, {
      ...props,
      'onUpdate:modelValue': (value) => emitted.update.push(value),
      onChange: (value) => emitted.change.push(value)
    })
  })
  app.component('el-button', {
    setup: (_, { attrs, slots }) => () => Vue.h('button', attrs, slots.default?.())
  })
  app.mount(root)

  const captureBox = root.children.find(child => child.type === 'div')
  return { app, root, captureBox, emitted }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Vue.nextTick()
}

test('主进程启动显式移除默认应用菜单且市集窗口工具栏不包含 F5 刷新加速器', () => {
  const createServicesSource = readRepoFile('electron/bootstrap/createServices.js')
  assert.match(createServicesSource, /Menu\.setApplicationMenu\(null\)/)

  let capturedTemplate = null
  class FakeTradeWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: () => {},
        reload: () => {}
      })
    }
    setTitle() {}
    setMenu() {}
    isDestroyed() { return false }
  }
  const manager = new TradeBrowserWindowManager({
    BrowserWindow: FakeTradeWindow,
    Menu: {
      buildFromTemplate: (template) => {
        capturedTemplate = template
        return { template }
      }
    },
    session: {}
  })
  manager.createWindow()

  assert.ok(Array.isArray(capturedTemplate) && capturedTemplate.length > 0)
  for (const item of capturedTemplate) {
    assert.notEqual(String(item.role || '').toLowerCase(), 'reload')
    assert.notEqual(String(item.role || '').toLowerCase(), 'forcereload')
    assert.doesNotMatch(String(item.accelerator || ''), /f5/i)
  }
})

test('主窗口 before-input-event 对 F5 绝不触发刷新且不阻止透传，同时保留 Ctrl+R 与 Ctrl+Shift+R', () => {
  const env = createFakeMainWindowEnv()

  const f5Inputs = [
    { type: 'keyDown', key: 'F5', control: false, shift: false, alt: false, meta: false },
    { type: 'keyDown', key: 'f5', control: false, shift: false, alt: false, meta: false },
    { type: 'keyDown', key: 'F5', control: true, shift: false, alt: false, meta: false },
    { type: 'keyDown', key: 'F5', control: false, shift: true, alt: false, meta: false },
    { type: 'keyDown', key: 'F5', control: false, shift: false, alt: true, meta: false },
    { type: 'keyUp', key: 'F5', control: false, shift: false, alt: false, meta: false }
  ]

  for (const input of f5Inputs) {
    let prevented = false
    env.win.webContents.emit('before-input-event', {
      preventDefault: () => { prevented = true }
    }, input)
    assert.equal(prevented, false, `主进程不得拦截 ${JSON.stringify(input)}，否则渲染层无法录制 F5`)
  }

  assert.deepEqual(env.counts(), {
    reloadCalls: 0,
    reloadIgnoringCacheCalls: 0,
    forceRefreshCalls: 0,
    openDevToolsCalls: 0
  })

  // Ctrl+R 普通刷新仍正常工作
  let ctrlRPrevented = false
  env.win.webContents.emit('before-input-event', {
    preventDefault: () => { ctrlRPrevented = true }
  }, { type: 'keyDown', key: 'r', control: true, shift: false, alt: false, meta: false })
  assert.equal(ctrlRPrevented, true)
  assert.equal(env.counts().reloadCalls, 1)
  assert.equal(env.counts().reloadIgnoringCacheCalls, 0)

  // Ctrl+Shift+R 强制刷新仍只请求重启
  let ctrlShiftRPrevented = false
  env.win.webContents.emit('before-input-event', {
    preventDefault: () => { ctrlShiftRPrevented = true }
  }, { type: 'keyDown', key: 'R', control: true, shift: true, alt: false, meta: false })
  assert.equal(ctrlShiftRPrevented, true)
  assert.equal(env.counts().forceRefreshCalls, 1)
  assert.equal(env.counts().reloadCalls, 1)
  assert.equal(env.counts().reloadIgnoringCacheCalls, 0)
})

test('渲染进程入口安装 F5 刷新守卫，非录制态按下 F5 阻止默认刷新且不误伤其他按键', () => {
  const mainEntrySource = readRepoFile('src/main.js')
  assert.match(mainEntrySource, /installDisableF5RefreshGuard\(\)/)

  assert.equal(isF5KeyEvent({ key: 'F5' }), true)
  assert.equal(isF5KeyEvent({ key: 'f5' }), true)
  assert.equal(isF5KeyEvent({ key: 'Unidentified', code: 'F5' }), true)
  assert.equal(isF5KeyEvent({ key: 'F6', code: 'F6' }), false)

  const fakeWindow = createFakeDomWindow()
  const dispose = installDisableF5RefreshGuard(fakeWindow)

  const f5Result = fakeWindow.dispatchKeydown('F5')
  assert.equal(f5Result.defaultPrevented, true)

  const ctrlF5Result = fakeWindow.dispatchKeydown('F5', { ctrlKey: true })
  assert.equal(ctrlF5Result.defaultPrevented, true)

  const normalKeyResult = fakeWindow.dispatchKeydown('a', { code: 'KeyA' })
  assert.equal(normalKeyResult.defaultPrevented, false)

  dispose()
  const afterDispose = fakeWindow.dispatchKeydown('F5')
  assert.equal(afterDispose.defaultPrevented, false)
})

test('KeyCaptureInput 快捷键录制框按下 F5 / Ctrl+F5 / action 模式均能正常录入且页面绝不刷新', async (t) => {
  const fakeWindow = createFakeDomWindow()
  const disposeGuard = installDisableF5RefreshGuard(fakeWindow)
  t.after(() => disposeGuard())

  let beginCalls = 0
  let endCalls = 0
  const electronApi = {
    shortcut: {
      beginCapture: async () => { beginCalls += 1; return { success: true } },
      endCapture: async () => { endCalls += 1; return { success: true } }
    }
  }

  // 1. shortcut 模式：非录制态按 F5 不录入且阻止默认刷新；进入录制态按 F5 正常录入并阻止默认刷新
  const shortcutView = mountKeyCaptureInput({
    props: { modelValue: '', mode: 'shortcut' },
    fakeWindow,
    electronApi
  })
  t.after(() => shortcutView.app.unmount())

  const idleF5 = fakeWindow.dispatchKeydown('F5')
  assert.equal(idleF5.defaultPrevented, true)
  assert.deepEqual(shortcutView.emitted.change, [])

  await shortcutView.captureBox.props.onClick({ currentTarget: shortcutView.captureBox })
  await flushMicrotasks()
  assert.equal(beginCalls, 1)

  const capturedF5 = fakeWindow.dispatchKeydown('F5')
  await flushMicrotasks()
  assert.equal(capturedF5.defaultPrevented, true)
  assert.equal(capturedF5.propagationStopped, true)
  assert.deepEqual(shortcutView.emitted.update, ['F5'])
  assert.deepEqual(shortcutView.emitted.change, ['F5'])
  assert.equal(endCalls, 1)

  // 2. shortcut 模式：录制 Ctrl+F5
  await shortcutView.captureBox.props.onClick({ currentTarget: shortcutView.captureBox })
  await flushMicrotasks()
  const capturedCtrlF5 = fakeWindow.dispatchKeydown('F5', { ctrlKey: true })
  await flushMicrotasks()
  assert.equal(capturedCtrlF5.defaultPrevented, true)
  assert.deepEqual(shortcutView.emitted.change, ['F5', 'Ctrl+F5'])

  // 3. action 模式（例如按键序列/动作键录入）：按下 F5 正常录入 'F5'
  const actionView = mountKeyCaptureInput({
    props: { modelValue: '', mode: 'action' },
    fakeWindow,
    electronApi
  })
  t.after(() => actionView.app.unmount())

  await actionView.captureBox.props.onClick({ currentTarget: actionView.captureBox })
  await flushMicrotasks()
  const capturedActionF5 = fakeWindow.dispatchKeydown('F5')
  await flushMicrotasks()
  assert.equal(capturedActionF5.defaultPrevented, true)
  assert.deepEqual(actionView.emitted.change, ['F5'])

  // 4. 录制得到的 F5 与 Ctrl+F5 均可通过应用快捷键校验器保存注册
  assert.equal(validateShortcuts({ portal: 'F5', end: 'Alt+3' }, { requiredKeys: ['end'] }).isValid, true)
  assert.equal(validateShortcuts({ portal: 'Ctrl+F5', end: 'Alt+3' }, { requiredKeys: ['end'] }).isValid, true)
})
