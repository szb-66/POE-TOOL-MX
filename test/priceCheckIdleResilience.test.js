import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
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
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import { requestPoeCnJson } from '../electron/modules/chaosRecipe/http.js'
import { WindowsClipboardInputHelper } from '../electron/modules/priceCheck/clipboardCapture.js'
import { CHAOS_ERROR_CODES } from '../electron/modules/chaosRecipe/errors.js'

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
      this.ignoreMouseCalls = []
      this.alwaysOnTopCalls = []
      this.destroyed = false
      this.crashed = false
      this.calls = []
      this.webContents = Object.assign(new EventEmitter(), {
        sent: [],
        send: (...args) => this.webContents.sent.push(args),
        isLoadingMainFrame: () => false,
        isDestroyed: () => this.destroyed,
        isCrashed: () => this.crashed,
        setBackgroundThrottling: (value) => this.calls.push(['throttling', value])
      })
      instances.push(this)
    }
    setTitle() {}
    setAlwaysOnTop(...args) { this.alwaysOnTopCalls.push(args); this.calls.push(['alwaysOnTop', ...args]) }
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]); this.calls.push(['ignoreMouse', ignore, opts]) }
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

  return { manager, instances, timers, flushTimersByDelay }
}

test('查价悬浮窗在 render-process-gone、isCrashed、unresponsive、did-fail-load 后自动销毁并在下次查价重建', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness()

  // 1. render-process-gone 自动回收旧窗并重建
  manager.prepare()
  assert.equal(instances.length, 1)
  const win1 = instances[0]
  win1.emit('ready-to-show')
  flushTimersByDelay(16)
  win1.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
  assert.equal(win1.isDestroyed(), true)
  assert.equal(manager.window, null)

  manager.create({ status: 'loading' }, { reposition: false })
  assert.equal(instances.length, 2)
  const win2 = instances[1]
  win2.emit('ready-to-show')
  flushTimersByDelay(16)
  manager.markRendered(win2.webContents, manager.displayGeneration)
  assert.equal(win2.isVisible(), true)

  // 2. 即使漏掉事件，只要 webContents.isCrashed() 为 true 也在 create 时自动重建
  win2.crashed = true
  manager.create({ status: 'loading' }, { reposition: false })
  assert.equal(win2.isDestroyed(), true)
  assert.equal(instances.length, 3)

  // 3. unresponsive 自动回收
  const win3 = instances[2]
  win3.webContents.emit('unresponsive')
  assert.equal(win3.isDestroyed(), true)
  assert.equal(manager.window, null)

  // 4. did-fail-load: ERR_ABORTED(-3) 和子帧不误杀，主帧失败才回收
  manager.prepare()
  const win4 = instances[3]
  win4.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'file:///', true)
  assert.equal(win4.isDestroyed(), false)
  win4.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///', false)
  assert.equal(win4.isDestroyed(), false)
  win4.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///', true)
  assert.equal(win4.isDestroyed(), true)
  assert.equal(manager.window, null)

  // 5. 严禁传递 forward: true
  for (const win of instances) {
    for (const [, opts] of win.ignoreMouseCalls) {
      assert.notEqual(opts?.forward, true, '查价悬浮窗禁用 setIgnoreMouseEvents(..., { forward: true })')
    }
  }
})

test('查价悬浮窗渲染握手超时后自动重建一次，若重建后仍超时且已就绪则降级直接显示', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness({ renderTimeoutMs: 1500 })

  manager.prepare()
  const win1 = instances[0]
  win1.emit('ready-to-show')
  flushTimersByDelay(16)
  assert.equal(win1.isVisible(), false)

  // 首次查价，故意不回发 markRendered -> 1500ms 后自动销毁重建
  manager.create({ status: 'ready', league: 'Standard' }, { reposition: false })
  assert.equal(instances.length, 1)
  flushTimersByDelay(1500)
  assert.equal(win1.isDestroyed(), true)
  assert.equal(instances.length, 2)

  // 重建窗口就绪但仍不发 markRendered -> 第二次超时降级直接显示，不再卡死隐藏态
  const win2 = instances[1]
  win2.emit('ready-to-show')
  flushTimersByDelay(16)
  assert.equal(win2.isVisible(), false)
  flushTimersByDelay(1500)
  assert.equal(win2.isVisible(), true)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.deepEqual(win2.alwaysOnTopCalls.at(-1), [true, 'screen-saver'])

  manager.destroy()
})

test('invalidateParkedWindow 仅销毁停泊态窗口，不打断正在交互的查价浮窗', () => {
  const { manager, instances, flushTimersByDelay } = createOverlayHarness()

  manager.prepare()
  const win1 = instances[0]
  win1.emit('ready-to-show')
  flushTimersByDelay(16)
  // 处于停泊态 -> 应销毁
  assert.equal(manager.invalidateParkedWindow(), true)
  assert.equal(win1.isDestroyed(), true)
  assert.equal(manager.window, null)

  // 重新打开并进入交互态 -> 不得误销毁
  manager.create({ status: 'ready' }, { reposition: false })
  const win2 = instances[1]
  win2.emit('ready-to-show')
  flushTimersByDelay(16)
  manager.markRendered(win2.webContents, manager.displayGeneration)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.equal(manager.invalidateParkedWindow(), false)
  assert.equal(win2.isDestroyed(), false)

  // 关闭回停泊态 -> 允许销毁
  manager.close()
  assert.equal(manager.invalidateParkedWindow(), true)
  assert.equal(win2.isDestroyed(), true)
})

test('PriceCheckOverlayPresentation 校验原生 isVisible 并在原生意外隐藏或重显时补齐置顶', () => {
  const calls = []
  let nativeVisible = false
  const win = {
    isVisible: () => nativeVisible,
    setOpacity: (v) => calls.push(['opacity', v]),
    setIgnoreMouseEvents: (v, opts) => calls.push(['ignoreMouse', v, opts]),
    setFocusable: (v) => calls.push(['focusable', v]),
    setAlwaysOnTop: (...args) => calls.push(['alwaysOnTop', ...args]),
    showInactive: () => { nativeVisible = true; calls.push(['showInactive']) },
    hide: () => { nativeVisible = false; calls.push(['hide']) },
    focus: () => calls.push(['focus']),
    destroy: () => { nativeVisible = false; calls.push(['destroy']) }
  }
  const presentation = new PriceCheckOverlayPresentation(win)
  presentation.prime()
  const first = presentation.beginDisplay()
  assert.equal(presentation.reveal(first.generation), true)
  assert.equal(presentation.isVisible(), true)

  // 模拟系统/游戏切屏将原生窗口隐藏，但未经过 park()
  nativeVisible = false
  assert.equal(presentation.isVisible(), false)
  const afterExternalHide = presentation.beginDisplay()
  assert.equal(afterExternalHide.needsReveal, true)
  assert.equal(presentation.reveal(afterExternalHide.generation), true)
  assert.equal(nativeVisible, true)
  assert.deepEqual(calls.filter(([name]) => name === 'alwaysOnTop').at(-1), ['alwaysOnTop', true, 'screen-saver'])

  // 交互可见态重复 reveal 仍会补齐置顶
  const beforeTopCount = calls.filter(([name]) => name === 'alwaysOnTop').length
  assert.equal(presentation.reveal(afterExternalHide.generation), true)
  assert.equal(calls.filter(([name]) => name === 'alwaysOnTop').length, beforeTopCount + 1)
})

test('shortcutManager.reregisterActive 强制注销再重注册当前作用域快捷键，并尊重门禁', () => {
  const calls = []
  const registered = new Map()
  const globalShortcutMock = {
    register(acc, cb) {
      calls.push(['register', acc])
      registered.set(acc, cb)
      return true
    },
    unregister(acc) {
      calls.push(['unregister', acc])
      registered.delete(acc)
    }
  }
  const transformed = readRepoFile('electron/modules/shortcuts/manager.js')
    .replace("import { globalShortcut } from 'electron'\n", '')
    .replace("import { toElectronAccelerator } from '../../../shared/electronAccelerator.js'\n", '')
    .replaceAll('export function ', 'function ')
    .replaceAll('export const ', 'const ')
  const sandbox = {
    console,
    globalShortcut: globalShortcutMock,
    toElectronAccelerator: (v) => String(v || '').trim(),
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number
  }
  vm.createContext(sandbox)
  vm.runInContext(
    `${transformed}\nglobalThis.__m = { setConfiguredShortcuts, setScopeActive, setScopeEnabled, reregisterActive, getScopeState }`,
    sandbox
  )
  const mgr = sandbox.__m
  mgr.setConfiguredShortcuts([{ key: 'priceCheck', accelerator: 'CommandOrControl+D', callback: () => {} }])

  // 游戏未前台且门禁开启：reregisterActive 不得注册
  calls.length = 0
  const bgResult = mgr.reregisterActive()
  assert.equal(bgResult.success, true)
  assert.equal(registered.size, 0)

  // 游戏前台：先注册一次，再调用 reregisterActive 应强制 unregister + register
  mgr.setScopeActive(true)
  assert.equal(registered.has('CommandOrControl+D'), true)
  calls.length = 0
  const fgResult = mgr.reregisterActive()
  assert.equal(fgResult.success, true)
  assert.deepEqual(calls, [
    ['unregister', 'CommandOrControl+D'],
    ['register', 'CommandOrControl+D']
  ])
})

test('installSystemRecoveryHooks 响应 powerMonitor resume/unlock-screen 重注册快捷键并清理停泊浮窗，响应 GPU 崩溃清停泊窗', () => {
  const regSource = readRepoFile('electron/bootstrap/registerAllIpc.js')
  const startIdx = regSource.indexOf('export function installSystemRecoveryHooks')
  const endIdx = regSource.indexOf('\nexport function schedulePostWindowServices', startIdx)
  assert.ok(startIdx >= 0 && endIdx > startIdx, '应导出 installSystemRecoveryHooks')
  const fnSource = regSource.slice(startIdx, endIdx).replace('export function ', 'function ')
  const sandbox = { String, setTimeout, clearTimeout, shortcutManager: null, getMainWindow: () => null }
  vm.createContext(sandbox)
  vm.runInContext(`${fnSource}\nglobalThis.__install = installSystemRecoveryHooks`, sandbox)

  const appEmitter = new EventEmitter()
  const powerEmitter = new EventEmitter()
  const sentEvents = []
  let reregisterCount = 0
  let invalidatedCount = 0
  const scheduled = []

  const recovery = sandbox.__install({
    app: appEmitter,
    powerMonitor: powerEmitter,
    shortcuts: {
      reregisterActive: () => {
        reregisterCount += 1
        return { success: true, failed: [] }
      },
      getScopeState: () => ({ enabled: true, available: true, gameForeground: true, registered: ['CommandOrControl+D'] })
    },
    services: {
      priceCheckService: {
        invalidateParkedOverlay: () => { invalidatedCount += 1; return true }
      }
    },
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => sentEvents.push([ch, payload]) }
    }),
    setTimer: (fn, ms) => {
      const token = { fn, ms, cleared: false, unref() {} }
      scheduled.push(token)
      return token
    },
    clearTimer: (token) => { if (token) token.cleared = true },
    reregisterDelayMs: 600
  })

  // 连续触发 resume + unlock-screen 应合并防抖为一次恢复
  powerEmitter.emit('resume')
  powerEmitter.emit('unlock-screen')
  assert.equal(scheduled.length, 2)
  assert.equal(scheduled[0].cleared, true)
  assert.equal(scheduled[1].cleared, false)
  scheduled[1].fn()
  assert.equal(invalidatedCount, 1)
  assert.equal(reregisterCount, 1)
  assert.equal(sentEvents.length, 1)
  assert.equal(sentEvents[0][0], 'shortcut-scope-changed')

  // 非 GPU 子进程崩溃不触发清理；GPU 子进程崩溃清理停泊窗
  appEmitter.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed' })
  assert.equal(invalidatedCount, 1)
  appEmitter.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
  assert.equal(invalidatedCount, 2)

  // dispose 后不再响应任何事件
  recovery.dispose()
  powerEmitter.emit('resume')
  appEmitter.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
  assert.equal(scheduled.length, 2)
  assert.equal(invalidatedCount, 2)
})

test('shortcut IPC end-shortcut-capture 按真实 getScopeState 的 enabled/available 字段执行前台门禁', () => {
  const source = readRepoFile('electron/modules/ipc/shortcut.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\n/gm, '')
    .replace(/\bexport\s+(?=function)/g, '')
  const handlers = new Map()
  const registered = new Map([['CommandOrControl+D', () => {}]])
  const reRegistered = []
  let scopeState = { enabled: true, available: true, gameForeground: false }

  const sandbox = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    Map
  }
  vm.runInNewContext(`${source}\nglobalThis.reg = registerShortcutHandlers`, sandbox)
  sandbox.reg({
    registerConfiguredShortcut: () => ({ success: true }),
    unregisterConfiguredShortcut: () => ({ success: true }),
    setConfiguredShortcuts: () => ({ success: true, failed: [], deferred: [], rolledBack: false }),
    setScopeEnabled: () => ({ success: true, failed: [] }),
    getScopeState: () => scopeState,
    getRegisteredShortcuts: () => registered,
    registerGlobalShortcut: (acc) => { reRegistered.push(acc); return true },
    unregisterGlobalShortcut: (acc) => registered.delete(acc)
  }, { getMainWindow: () => null })

  // 门禁开启且游戏未在前台 -> 延迟，不注册
  handlers.get('begin-shortcut-capture')()
  const deferred = handlers.get('end-shortcut-capture')()
  assert.deepEqual(reRegistered, [])
  assert.deepEqual([...deferred.deferred], ['CommandOrControl+D'])

  // 门禁关闭 -> 立即恢复注册
  registered.set('CommandOrControl+D', () => {})
  scopeState = { enabled: false, available: true, gameForeground: false }
  handlers.get('begin-shortcut-capture')()
  const restored = handlers.get('end-shortcut-capture')()
  assert.equal(restored.success, true)
  assert.deepEqual(reRegistered, ['CommandOrControl+D'])
})

test('PoeCnTradeClient 与 requestPoeCnJson 传入外部 AbortSignal 时超时仍生效且外部取消保持 AbortError', async () => {
  const hangingSession = {
    fetch: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => {
        reject(opts.signal.reason || new DOMException('Aborted', 'AbortError'))
      }, { once: true })
    })
  }

  // 1. PoeCnTradeClient: 外部 controller 不触发时，requestTimeoutMs 仍能超时
  const client = new PoeCnTradeClient({ session: hangingSession, requestTimeoutMs: 40 })
  const idleController = new AbortController()
  await assert.rejects(
    client.search('Standard', { query: {} }, { signal: idleController.signal }),
    (err) => err?.code === CHAOS_ERROR_CODES.NETWORK_ERROR && /超时/.test(err.message)
  )

  // 2. PoeCnTradeClient: 外部 controller 主动取消仍抛出 AbortError
  const clientLong = new PoeCnTradeClient({ session: hangingSession, requestTimeoutMs: 5000 })
  const cancelController = new AbortController()
  const pCancel = clientLong.search('Standard', { query: {} }, { signal: cancelController.signal })
  setTimeout(() => cancelController.abort(), 15)
  await assert.rejects(pCancel, (err) => err?.name === 'AbortError')

  // 3. requestPoeCnJson: 外部 controller 不触发时，timeoutMs 仍能超时
  const idleController2 = new AbortController()
  await assert.rejects(
    requestPoeCnJson(hangingSession, 'https://poe.game.qq.com/api/profile', {
      signal: idleController2.signal,
      timeoutMs: 40
    }),
    (err) => err?.code === CHAOS_ERROR_CODES.NETWORK_ERROR && /超时/.test(err.message)
  )

  // 4. requestPoeCnJson: 外部 controller 主动取消透传 AbortError
  const cancelController2 = new AbortController()
  const pCancel2 = requestPoeCnJson(hangingSession, 'https://poe.game.qq.com/api/profile', {
    signal: cancelController2.signal,
    timeoutMs: 5000
  })
  setTimeout(() => cancelController2.abort(), 15)
  await assert.rejects(pCancel2, (err) => err?.name === 'AbortError')
})

test('WindowsClipboardInputHelper 捕获 child.stdin error(EPIPE) 不崩溃且下次请求可自愈重启', async () => {
  const children = []
  const spawnImpl = () => {
    const stdin = Object.assign(new EventEmitter(), {
      destroyed: false,
      write(chunk) {
        const msg = JSON.parse(String(chunk).trim())
        if (children.length === 1) {
          // 首次子进程写入后触发异步 EPIPE
          queueMicrotask(() => stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })))
        } else {
          queueMicrotask(() => child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, code: 0 })}\n`))
        }
      },
      end() { this.destroyed = true }
    })
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout: new EventEmitter(),
      killed: false,
      kill() { this.killed = true },
      unref() {}
    })
    children.push(child)
    return child
  }

  const helper = new WindowsClipboardInputHelper({
    spawnImpl,
    platform: 'win32',
    scriptPath: () => 'price_copy_helper.py'
  })

  await assert.rejects(helper.request('python.exe', 'copy', { timeoutMs: 500 }), /EPIPE/)
  assert.equal(helper.child, null)

  // 第二次请求自动重新 spawn 并成功
  await helper.request('python.exe', 'copy', { timeoutMs: 500 })
  assert.equal(children.length, 2)
  helper.dispose()
})

test('foreground_watcher.py 单次轮询抛异常后不退出，下一轮继续正常上报前台状态', () => {
  const pythonExe = process.env.POE_TEST_PYTHON || 'python'
  const scriptDir = path.resolve('src/assets/scripts')
  const probe = `
import json, sys, types
sys.path.insert(0, ${JSON.stringify(scriptDir)})
import foreground_watcher as fw

calls = 0
emitted = []
def fake_state():
    global calls
    calls += 1
    if calls == 1:
        return (False, "Desktop", "window-title-mismatch", "explorer.exe", None)
    if calls == 2:
        raise RuntimeError("transient win32 error")
    fw.is_running = False
    return (True, "流放之路", "game-foreground", "PathOfExile_x64.exe", {"left": 0, "top": 0, "right": 1920, "bottom": 1080})

class DummyWatchdog:
    def __init__(self, *a, **kw): pass
    def start(self): return self
    def stop(self): pass

fw.POLL_INTERVAL_SECONDS = 0.001
fw.foreground_game_state = fake_state
fw.ParentWatchdog = DummyWatchdog
fw.emit = lambda event, **payload: emitted.append({"event": event, **payload})
fw.is_running = True
fw._last_foreground_state = None
rc = fw.main()
print(json.dumps({"rc": rc, "calls": calls, "emitted": emitted}, ensure_ascii=False))
`
  const stdout = execFileSync(pythonExe, ['-c', probe], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
  })
  const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(result.rc, 0)
  assert.equal(result.calls, 3)
  assert.equal(result.emitted.length, 2)
  assert.equal(result.emitted[0].game, false)
  assert.equal(result.emitted[1].game, true)
})
