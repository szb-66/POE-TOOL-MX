import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import {
  BAG_OVERLAY_SIZE,
  createBagOverlayController
} from '../electron/modules/window/bagOverlay.js'
import { CHAOS_CONTROL_DIP_SIZE } from '../electron/modules/chaosRecipe/controlOverlayPosition.js'

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

function createMockCommandLine() {
  const switches = new Set()
  const history = []
  return {
    switches,
    history,
    hasSwitch: (key) => switches.has(key),
    appendSwitch: (key) => {
      switches.add(key)
      history.push(['append', key])
    },
    removeSwitch: (key) => {
      switches.delete(key)
      history.push(['remove', key])
    }
  }
}

test('背包入库浮窗防闪烁：无动画显隐、隐藏态预同步穿透、常驻防截屏、高分屏不重复 setBounds 且去重 IPC', (t) => {
  let cursor = { x: 100, y: 100 }
  let simulateHighDpiBias = false
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
  const display = { id: 1, workArea }
  const commandLine = createMockCommandLine()
  const windows = []

  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.events = []
      this.setBoundsCalls = []
      this.contentProtectionCalls = []
      this.ignoreCalls = []
      this.alwaysOnTopCalls = []
      this.sentPayloads = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 31,
        isLoadingMainFrame: () => false,
        send: (channel, payload) => {
          this.sentPayloads.push({ channel, payload: structuredClone(payload) })
        }
      })
      windows.push(this)
    }
    getBounds() {
      if (simulateHighDpiBias) {
        return {
          x: this.bounds.x,
          y: this.bounds.y,
          width: this.bounds.width + 1,
          height: this.bounds.height + 1
        }
      }
      return { ...this.bounds }
    }
    setBounds(next) {
      this.bounds = { ...next }
      this.setBoundsCalls.push({ ...next })
      this.events.push(['setBounds', { ...next }])
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop(...args) {
      this.alwaysOnTopCalls.push(args)
      this.events.push(['alwaysOnTop', ...args, commandLine.hasSwitch('wm-window-animations-disabled')])
    }
    setContentProtection(value) {
      this.contentProtectionCalls.push(Boolean(value))
      this.events.push(['contentProtection', Boolean(value)])
    }
    setIgnoreMouseEvents(ignore, options) {
      this.ignoreCalls.push({ ignore, options, visible: this.visible })
      this.events.push(['ignoreMouse', ignore, options, this.visible])
    }
    showInactive() {
      this.events.push(['showInactive', commandLine.hasSwitch('wm-window-animations-disabled')])
      this.visible = true
    }
    hide() {
      this.events.push(['hide', commandLine.hasSwitch('wm-window-animations-disabled')])
      this.visible = false
    }
    loadFile() {}
    loadURL() {}
    close() {
      this.destroyed = true
      this.visible = false
      this.emit('closed')
    }
  }

  const ctrl = createBagOverlayController({
    BrowserWindow: MockWindow,
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor
    },
    loadWindowState: () => ({ bagStashOverlayBounds: { x: 1700, y: 500 } }),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {},
    commandLine
  })
  t.after(() => ctrl.closeBagStashOverlayWindow())

  // 1. 预热隐藏窗口 + 首次显示：应带 thickFrame:false 与一次性常驻 setContentProtection(true)
  ctrl.createBagStashOverlayWindow({ visible: false, disabled: true, stashing: false, label: '自动入库' })
  const win = windows[0]
  assert.equal(win.options.thickFrame, false)
  assert.deepEqual(win.contentProtectionCalls, [true])
  assert.equal(win.isVisible(), false)

  // 2. 首次显示：状态 IPC 只发 1 次（抓手悬停通道同步初始 false 也仅 1 次）；在隐藏态先预写 WS_EX_TRANSPARENT，再禁动画置顶显示，可见后不再重复改写穿透
  win.sentPayloads.length = 0
  win.events.length = 0
  ctrl.updateBagStashOverlay({ visible: true, disabled: false, stashing: false, label: '自动入库' })
  const statePayloads = () => win.sentPayloads.filter((item) => item.channel === 'bag-stash-overlay-state')
  const hoverPayloads = () => win.sentPayloads.filter((item) => item.channel === 'bag-stash-overlay-hover')
  assert.equal(statePayloads().length, 1, '同一次 updateBagStashOverlay 不得重复推送两次状态 IPC')
  assert.deepEqual(hoverPayloads().map((item) => item.payload), [false], '隐藏态预同步穿透时仅同步一次初始非悬停态')
  assert.equal(win.isVisible(), true)

  const ignoreIdx = win.events.findIndex((e) => e[0] === 'ignoreMouse')
  const showIdx = win.events.findIndex((e) => e[0] === 'showInactive')
  assert.ok(ignoreIdx >= 0 && showIdx > ignoreIdx, '应在 showInactive 之前先完成隐藏态穿透同步')
  assert.equal(win.events[ignoreIdx][3], false, '首次 setIgnoreMouseEvents 应在窗口仍隐藏时执行')
  assert.equal(win.events[showIdx][1], true, 'showInactive 期间应临时启用 wm-window-animations-disabled')
  assert.equal(commandLine.hasSwitch('wm-window-animations-disabled'), false, 'showInactive 结束后应立即撤除临时开关')
  assert.equal(win.ignoreCalls.length, 1, 'showInactive 后 passthrough.start 不应对可见窗口重复调用 setIgnoreMouseEvents')
  assert.equal(win.ignoreCalls.some((c) => c.options?.forward === true), false)

  // 3. 连续相同快照推送不发冗余 IPC、不重复显隐
  for (let i = 0; i < 5; i++) {
    ctrl.updateBagStashOverlay({ visible: true, disabled: false, stashing: false, label: '自动入库' })
  }
  assert.equal(statePayloads().length, 1)
  assert.equal(hoverPayloads().length, 1)

  // 4. 隐藏再重显：每次重显都先隐藏态预写穿透 + 重申 screen-saver 置顶 + 禁动画显示，且绝不动态翻转 setContentProtection
  win.events.length = 0
  ctrl.updateBagStashOverlay({ visible: false, disabled: true, stashing: false, label: '自动入库' })
  assert.equal(win.isVisible(), false)
  assert.equal(win.events.find((e) => e[0] === 'hide')?.[1], true)

  win.events.length = 0
  ctrl.updateBagStashOverlay({ visible: true, disabled: false, stashing: false, label: '自动入库' })
  const reIgnoreIdx = win.events.findIndex((e) => e[0] === 'ignoreMouse')
  const reTopIdx = win.events.findIndex((e) => e[0] === 'alwaysOnTop')
  const reShowIdx = win.events.findIndex((e) => e[0] === 'showInactive')
  assert.ok(reIgnoreIdx >= 0 && reTopIdx > reIgnoreIdx && reShowIdx > reTopIdx)
  assert.equal(win.events[reIgnoreIdx][3], false, '重显前应在隐藏态同步穿透，避免可见后改写 WS_EX_TRANSPARENT 闪烁')
  assert.deepEqual(win.alwaysOnTopCalls.at(-1), [true, 'screen-saver'])
  assert.deepEqual(win.contentProtectionCalls, [true], '严禁动态切换 setContentProtection')

  // 5. 高分屏下 getBounds() 返回 +1 DIP 舍入偏差时，相同尺寸 resize 不得重复触发 setBounds
  ctrl.resizeBagStashOverlay({ width: 220, height: 68 })
  assert.equal(win.setBoundsCalls.length, 1)
  simulateHighDpiBias = true
  ctrl.resizeBagStashOverlay({ width: 220, height: 68 })
  ctrl.resizeBagStashOverlay({ width: 220, height: 68 })
  assert.equal(win.setBoundsCalls.length, 1, '高分屏 getBounds 1 DIP 偏差不应导致重复 setBounds')

  ctrl.closeBagStashOverlayWindow()
  assert.deepEqual(ctrl.getBagStashOverlaySize(), BAG_OVERLAY_SIZE)
})

test('仓库控制浮窗防闪烁：无动画显隐、隐藏态预同步穿透、常驻防截屏、高分屏不重复 setBounds 且去重 IPC', async (t) => {
  const commandLine = createMockCommandLine()
  let cursor = { x: 50, y: 50 }
  let simulateHighDpiBias = false
  const windows = []

  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.bounds = { x: 0, y: 0, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.events = []
      this.setBoundsCalls = []
      this.contentProtectionCalls = []
      this.ignoreCalls = []
      this.alwaysOnTopCalls = []
      this.sentPayloads = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 42,
        isLoadingMainFrame: () => false,
        setWindowOpenHandler: () => {},
        send: (channel, payload) => {
          this.sentPayloads.push({ channel, payload: structuredClone(payload) })
        }
      })
      windows.push(this)
    }
    getBounds() {
      if (simulateHighDpiBias) {
        return {
          x: this.bounds.x,
          y: this.bounds.y,
          width: this.bounds.width + 1,
          height: this.bounds.height + 1
        }
      }
      return { ...this.bounds }
    }
    setBounds(next) {
      this.bounds = { ...next }
      this.setBoundsCalls.push({ ...next })
      this.events.push(['setBounds', { ...next }])
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop(...args) {
      this.alwaysOnTopCalls.push(args)
      this.events.push(['alwaysOnTop', ...args, commandLine.hasSwitch('wm-window-animations-disabled')])
    }
    setContentProtection(value) {
      this.contentProtectionCalls.push(Boolean(value))
      this.events.push(['contentProtection', Boolean(value)])
    }
    setIgnoreMouseEvents(ignore, options) {
      this.ignoreCalls.push({ ignore, options, visible: this.visible })
      this.events.push(['ignoreMouse', ignore, options, this.visible])
    }
    showInactive() {
      this.events.push(['showInactive', commandLine.hasSwitch('wm-window-animations-disabled')])
      this.visible = true
    }
    hide() {
      this.events.push(['hide', commandLine.hasSwitch('wm-window-animations-disabled')])
      this.visible = false
    }
    loadFile() { return Promise.resolve() }
    loadURL() { return Promise.resolve() }
    close() {
      this.destroyed = true
      this.visible = false
      this.emit('closed')
    }
    destroy() {
      this.destroyed = true
      this.visible = false
    }
  }

  globalThis.__mockFlickerElectron = {
    app: { isPackaged: false, commandLine },
    BrowserWindow: MockWindow,
    screen: {
      getCursorScreenPoint: () => cursor,
      screenToDipPoint: (p) => p,
      dipToScreenPoint: (p) => p,
      screenToDipRect: (_win, r) => r
    }
  }
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') {
        return { url: 'data:text/javascript,export const { app, BrowserWindow, screen } = globalThis.__mockFlickerElectron;', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    }
  })
  t.after(() => {
    hook.deregister()
    delete globalThis.__mockFlickerElectron
  })

  const { ChaosRecipeControlOverlay } = await import(`../electron/modules/chaosRecipe/controlOverlay.js?flicker=${Date.now()}`)
  const control = new ChaosRecipeControlOverlay({ getMainWindow: () => null })
  t.after(() => control.cleanup())

  control.stashPickup = { runtime: { enabled: true }, getStatus: () => ({ status: 'idle' }) }
  control.detection = {
    foreground: true,
    ready: true,
    gameBounds: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 }
  }

  control.sync()
  const win = windows[0]
  assert.ok(win)
  assert.equal(win.options.thickFrame, false)
  assert.deepEqual(win.contentProtectionCalls, [true])
  assert.equal(win.isVisible(), true)
  const statePayloads = () => win.sentPayloads.filter((item) => item.channel === 'chaos-recipe-control-state')
  const hoverPayloads = () => win.sentPayloads.filter((item) => item.channel === 'chaos-recipe-control-hover')
  assert.equal(statePayloads().length, 1)
  assert.deepEqual(hoverPayloads().map((item) => item.payload), [false])

  const ignoreIdx = win.events.findIndex((e) => e[0] === 'ignoreMouse')
  const showIdx = win.events.findIndex((e) => e[0] === 'showInactive')
  assert.ok(ignoreIdx >= 0 && showIdx > ignoreIdx, '应在 showInactive 之前先完成隐藏态穿透同步')
  assert.equal(win.events[ignoreIdx][3], false)
  assert.equal(win.events[showIdx][1], true, 'showInactive 期间应启用 wm-window-animations-disabled')
  assert.equal(commandLine.hasSwitch('wm-window-animations-disabled'), false)
  assert.equal(win.ignoreCalls.length, 1, '可见后 passthrough.start 不应重复调用 setIgnoreMouseEvents')
  assert.equal(win.ignoreCalls.some((c) => c.options?.forward === true), false)

  // 高分屏 getBounds() +1 DIP 偏差 + 连续重复 sync（模拟检测心跳）不得重复 setBounds 或广播重复 IPC
  assert.equal(win.setBoundsCalls.length, 1)
  simulateHighDpiBias = true
  for (let i = 0; i < 6; i++) control.sync()
  assert.equal(win.setBoundsCalls.length, 1, '高分屏下连续 sync 不得重复调用 setBounds')
  assert.equal(statePayloads().length, 1, '状态未变时不得重复向渲染层推送状态 IPC')
  assert.equal(hoverPayloads().length, 1, '悬停未变时不得重复向渲染层推送悬停 IPC')

  // 隐藏再重显：保留 screen-saver 置顶、隐藏态预同步穿透且不翻转 setContentProtection
  control.detection = { ...control.detection, ready: false }
  control.sync()
  assert.equal(win.isVisible(), false)
  assert.equal(control.passthrough.timer, null, '隐藏时应立即停止 32ms 穿透轮询')

  win.events.length = 0
  control.detection = { ...control.detection, ready: true }
  control.sync()
  assert.equal(win.isVisible(), true)
  const reIgnoreIdx = win.events.findIndex((e) => e[0] === 'ignoreMouse')
  const reTopIdx = win.events.findIndex((e) => e[0] === 'alwaysOnTop')
  const reShowIdx = win.events.findIndex((e) => e[0] === 'showInactive')
  assert.ok(reIgnoreIdx >= 0 && reTopIdx > reIgnoreIdx && reShowIdx > reTopIdx)
  assert.equal(win.events[reIgnoreIdx][3], false)
  assert.deepEqual(win.alwaysOnTopCalls.at(-1), [true, 'screen-saver'])
  assert.deepEqual(win.contentProtectionCalls, [true])
  assert.equal(win.setBoundsCalls.length, 1, '尺寸与位置未变时重显不应重复 setBounds')

  control.close()
  assert.deepEqual(control.contentSize, CHAOS_CONTROL_DIP_SIZE)
})

test('渲染层防闪烁契约：水合门控不依赖 rAF、隐藏态不把按钮刷成灰暗禁用态且尺寸上报去重', () => {
  const bagView = readSource('../src/domains/bag/BagStashOverlayView.vue')
  const chaosView = readSource('../src/domains/shop/ChaosRecipeControlOverlayView.vue')
  const fontScale = readSource('../src/composables/useOverlayFontScale.js')

  for (const [name, src] of [['BagStashOverlayView', bagView], ['ChaosRecipeControlOverlayView', chaosView]]) {
    assert.match(src, /data-hydrated/, `${name} 应具备首帧水合显隐属性，避免冷启动空态闪帧`)
    assert.match(src, /fontScale\.ready/, `${name} 应并行等待字号倍率就绪后再完成首帧尺寸上报`)
    assert.match(src, /lastReportedWidth/, `${name} 应对尺寸回传做去重，避免冗余 resize IPC`)
    // 仅豁免不等待、不写状态的双帧绘制通知。水合、显隐、点击和几何同步仍禁止依赖帧回调。
    const paintOnly = [
      'void nextTick(() => requestAnimationFrame(() => requestAnimationFrame(() => {',
      'if (!unmounted && state.value.visible) window.electronAPI?.bagPainted?.()',
      '})))'
    ].join(' ')
    const behavior = name === 'BagStashOverlayView' ? src.replace(/\s+/g, ' ').replace(paintOnly, '') : src
    assert.doesNotMatch(behavior, /requestAnimationFrame/, `${name} 严禁使用 rAF 门控显隐`)
  }

  // 隐藏态保活：visible === false 时不将按钮刷成灰暗禁用态
  assert.match(bagView, /snapshot\.visible === false && !snapshot\.stashing/)
  assert.match(chaosView, /snapshot\.visible === false && hydrated\.value/)

  // 字号组合式暴露 ready 且相同倍率不重复触发 onChange
  assert.match(fontScale, /lastNotifiedFactor/)
  assert.match(fontScale, /\bready\b/)
})
