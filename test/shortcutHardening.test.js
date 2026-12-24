import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import { toElectronAccelerator } from '../shared/electronAccelerator.js'
import { isDefaultShortcutAccelerator } from '../electron/modules/onboardingTelemetry/shortcutRegistration.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import { EmergencyStopCoordinator } from '../electron/modules/automation/emergencyStop.js'
import {
  ElevatedAutomationBroker,
  ElevatedRunAsError
} from '../electron/modules/elevatedAutomation/index.js'
import {
  UAC_CANCELLED_GAME_NOTICE,
  createElevatedHotkeyEnsurer,
  isUacCancelledError
} from '../electron/modules/shortcuts/elevatedHotkeyEnsurer.js'
import { MechanicFeedbackOverlayManager } from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import { createMainWindowController } from '../electron/modules/window/mainWindow.js'
import {
  buildPriceCheckConfigMissingDetail,
  formatAutomationLockBusyDetail,
  isAutomationLockBusyResult,
  notifyGameShortcutFeedback
} from '../src/utils/gameShortcutFeedback.js'
import {
  disableFeatureModule,
  enableFeatureModule,
  registerFeatureRuntimeAdapter,
  setFeatureShortcutSynchronizer
} from '../src/features/featureRuntime.js'

const readRepoFile = (relPath) => readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function createGlobalShortcutMock({ failSet = new Set() } = {}) {
  const registered = new Map()
  const calls = []
  return {
    registered,
    calls,
    register(accelerator, callback) {
      calls.push(['register', accelerator])
      if (failSet.has(accelerator)) return false
      registered.set(accelerator, callback)
      return true
    },
    unregister(accelerator) {
      calls.push(['unregister', accelerator])
      registered.delete(accelerator)
    }
  }
}

function loadShortcutManager(globalShortcutMock) {
  const transformed = readRepoFile('electron/modules/shortcuts/manager.js')
    .replace("import { globalShortcut } from 'electron'\n", '')
    .replace("import { toElectronAccelerator } from '../../../shared/electronAccelerator.js'\n", '')
    .replaceAll('export function ', 'function ')
    .replaceAll('export const ', 'const ')
  const sandbox = {
    console,
    globalShortcut: globalShortcutMock,
    toElectronAccelerator,
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, RegExp, Promise
  }
  vm.createContext(sandbox)
  vm.runInContext(
    `${transformed}
globalThis.__mgr = {
  setServerInputPolicy,
  setElevatedHotkeyBridge,
  registerConfiguredShortcut,
  unregisterConfiguredShortcut,
  setConfiguredShortcuts,
  setScopeEnabled,
  setScopeActive,
  setScopeAvailable,
  setCaptureSuspended,
  retryFailedShortcuts,
  reregisterActive,
  getScopeState,
  unregisterAll,
  getRegisteredShortcuts,
  getIntendedShortcuts,
  getConfiguredShortcutForKey,
  probeShortcutAvailability
}`,
    sandbox
  )
  return sandbox.__mgr
}

function loadTriggerEmergencyStopFromShortcut() {
  const source = readRepoFile('electron/modules/ipc/emergencyStop.js')
  const startIdx = source.indexOf('export function triggerEmergencyStopFromShortcut')
  const endIdx = source.indexOf('\nexport function registerEmergencyStopHandlers', startIdx)
  assert.ok(startIdx >= 0 && endIdx > startIdx)
  const fnSource = source.slice(startIdx, endIdx).replace('export function ', 'function ')
  const sandbox = { Array, Boolean, Promise, String }
  vm.createContext(sandbox)
  vm.runInContext(`${fnSource}\nglobalThis.__trigger = triggerEmergencyStopFromShortcut`, sandbox)
  return sandbox.__trigger
}

function loadRegisterShortcutHandlers(ipcMainMock) {
  const transformed = readRepoFile('electron/modules/ipc/shortcut.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace('export function registerShortcutHandlers', 'function registerShortcutHandlers')
  const sandbox = {
    ipcMain: ipcMainMock,
    isDefaultShortcutAccelerator,
    Map, Set, Object, Boolean, String, Array, Number, Promise
  }
  vm.createContext(sandbox)
  vm.runInContext(`${transformed}\nglobalThis.__register = registerShortcutHandlers`, sandbox)
  return sandbox.__register
}

class FakeBrokerConnection extends EventEmitter {
  constructor(hostProcessId = 8899) {
    super()
    this.hostProcessId = hostProcessId
    this.closed = false
    this.sent = []
  }

  async send(message) {
    if (this.closed) throw new Error('closed')
    this.sent.push(message)
    if (message?.type === 'hotkey-sync') {
      queueMicrotask(() => {
        if (this.closed) return
        this.emit('message', {
          type: 'hotkey-sync-result',
          requestId: message.requestId,
          registered: (message.shortcuts || []).map(item => item.accelerator),
          failed: [],
          failedDetails: []
        })
      })
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
}

class FakeOverlayBrowserWindow extends EventEmitter {
  constructor(options) {
    super()
    this.options = options
    this.destroyed = false
    this.bounds = { x: 0, y: 0, width: options.width || 540, height: options.height || 82 }
    this.ignoreMouseCalls = []
    this.focusableCalls = []
    this.alwaysOnTopCalls = []
    this.contentProtectionCalls = []
    this.showInactiveCalls = 0
    this.showCalls = 0
    this.focusCalls = 0
    this.hideCalls = 0
    this.sent = []
    this.webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => this.destroyed,
      isLoadingMainFrame: () => false,
      send: (channel, payload) => {
        this.sent.push({ channel, payload })
      }
    })
  }

  isDestroyed() { return this.destroyed }
  setTitle() {}
  setAlwaysOnTop(...args) { this.alwaysOnTopCalls.push(args) }
  setFocusable(val) { this.focusableCalls.push(val) }
  setIgnoreMouseEvents(...args) { this.ignoreMouseCalls.push(args) }
  setContentProtection(flag) { this.contentProtectionCalls.push(Boolean(flag)) }
  setBounds(bounds) { this.bounds = bounds }
  getBounds() { return this.bounds }
  loadURL() { return Promise.resolve() }
  loadFile() { return Promise.resolve() }
  showInactive() { this.showInactiveCalls += 1 }
  show() { this.showCalls += 1 }
  focus() { this.focusCalls += 1 }
  hide() { this.hideCalls += 1 }
  close() {
    this.destroyed = true
    this.emit('closed')
  }
}

test('加固 1：管理员游戏首次切前台自动单飞拉起高权限宿主并无缝接管全局热键，普通权限/已提权/无热键零 UAC', async () => {
  const gs = createGlobalShortcutMock()
  const mgr = loadShortcutManager(gs)
  let launchCalls = 0
  let gameLevel = 'standard'
  let currentElevated = false
  let resolveLaunchGate = null
  const conn = new FakeBrokerConnection(7123)

  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => {
      launchCalls += 1
      if (resolveLaunchGate) await resolveLaunchGate
      return { processId: 7123 }
    },
    connectHost: async () => conn,
    probeCurrentElevated: async () => currentElevated,
    probeGameElevation: async () => gameLevel,
    standardElevationCacheTtlMs: 30000
  })

  mgr.setElevatedHotkeyBridge({
    isAvailable: () => broker.hasActiveConnection(),
    syncHotkeys: entries => broker.syncHotkeys(entries),
    onTriggered: handler => {
      const listener = payload => handler(payload)
      broker.on('hotkey-triggered', listener)
      return () => broker.removeListener('hotkey-triggered', listener)
    },
    onAvailabilityChange: handler => {
      const onConn = () => handler(true)
      const onDisc = () => handler(false)
      broker.on('connected', onConn)
      broker.on('disconnected', onDisc)
      return () => {
        broker.removeListener('connected', onConn)
        broker.removeListener('disconnected', onDisc)
      }
    }
  })

  const toasts = []
  const ensurer = createElevatedHotkeyEnsurer({
    broker,
    shortcuts: mgr,
    showToast: payload => toasts.push(payload)
  })

  // 1. 尚无已配置快捷键 -> 跳过，零 UAC
  mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe', pid: 4100 })
  assert.equal(mgr.getScopeState().processId, 4100)
  const noShortcutRes = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 4100 })
  assert.equal(noShortcutRes.reason, 'no_shortcuts')
  assert.equal(launchCalls, 0)

  // 2. 配置全局快捷键，但游戏为普通权限 -> 零 UAC
  mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'priceCheck', accelerator: 'Ctrl+D', callback: () => {} }
  ])
  const standardRes = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 4100 })
  assert.equal(standardRes.reason, 'standard_game')
  assert.equal(launchCalls, 0)
  assert.equal(mgr.getScopeState().backend, 'electron')

  // 3. 游戏重启换新 PID（4200）且变为管理员权限 -> 并发切窗 + 改键合并为单飞，仅拉起 1 次宿主并自动切入高权限热键桥接
  gameLevel = 'elevated'
  let releaseLaunch
  resolveLaunchGate = new Promise(resolve => { releaseLaunch = resolve })
  mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe', pid: 4200 })

  const p1 = ensurer.ensureForForeground({ gameForeground: true, gamePid: 4200, source: 'foreground' })
  const p2 = ensurer.ensureForForeground({ gameForeground: true, gamePid: 4200, source: 'shortcut-change' })
  assert.equal(p1, p2, '并发保障请求必须复用同一单飞 Promise')
  releaseLaunch()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.action, 'connected')
  assert.equal(r2.action, 'connected')
  assert.equal(launchCalls, 1)
  assert.equal(broker.hasActiveConnection(), true)

  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mgr.getScopeState().backend, 'elevated-host')
  assert.equal(gs.registered.size, 0, '切入高权限托管后本地普通权限热键应已释放')
  assert.ok(conn.sent.some(msg => msg.type === 'hotkey-sync' && msg.shortcuts.length === 2))
  assert.equal(toasts.length, 0)

  // 4. 主进程自身已为管理员时直接跳过，零 UAC
  currentElevated = true
  const adminBroker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { throw new Error('already elevated should never launch') },
    connectHost: async () => conn,
    probeCurrentElevated: async () => true,
    probeGameElevation: async () => 'elevated'
  })
  const adminEnsurer = createElevatedHotkeyEnsurer({ broker: adminBroker, shortcuts: mgr })
  const alreadyElev = await adminEnsurer.ensureForForeground({ gameForeground: true, gamePid: 4200 })
  assert.equal(alreadyElev.reason, 'already_elevated')

  ensurer.dispose()
  adminEnsurer.dispose()
  await broker.shutdown()
})

test('加固 1（防骚扰）：UAC 取消（1223/USER_CANCELLED）按游戏 PID 抑制自动重弹并仅提示一次，换新 PID 恢复保障', async () => {
  const gs = createGlobalShortcutMock()
  const mgr = loadShortcutManager(gs)
  mgr.setConfiguredShortcuts([{ key: 'end', accelerator: 'Alt+3', callback: () => {} }])
  mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe', pid: 6001 })

  let launchCalls = 0
  let shouldCancel = true
  const conn = new FakeBrokerConnection(7456)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => {
      launchCalls += 1
      if (shouldCancel) {
        throw new ElevatedRunAsError('ELEVATION_CANCELLED', '用户取消了管理员授权', {
          reason: 'USER_CANCELLED',
          winError: 1223
        })
      }
      return { processId: 7456 }
    },
    connectHost: async () => conn,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  const toasts = []
  const ensurer = createElevatedHotkeyEnsurer({
    broker,
    shortcuts: mgr,
    showToast: payload => toasts.push(payload)
  })

  assert.equal(isUacCancelledError(new ElevatedRunAsError('ELEVATION_CANCELLED', 'x')), true)
  assert.equal(isUacCancelledError({ details: { reason: 'USER_CANCELLED', winError: 1223 } }), true)
  assert.equal(isUacCancelledError({ code: 1223 }), true)
  assert.equal(isUacCancelledError({ code: 'OTHER' }), false)

  // 首次切入 PID 6001：用户取消 UAC -> 记录抑制并弹出 1 次轻提示
  const first = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 6001 })
  assert.equal(first.action, 'cancelled')
  assert.equal(launchCalls, 1)
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].detail, UAC_CANCELLED_GAME_NOTICE)

  // 反复 Alt+Tab 切回同一游戏进程 PID 6001：严禁重弹 UAC，严禁重复提示
  for (let i = 0; i < 5; i += 1) {
    mgr.setScopeActive(false)
    mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe', pid: 6001 })
    const repeat = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 6001 })
    assert.equal(repeat.action, 'suppressed')
    assert.equal(repeat.reason, 'uac_cancelled_for_pid')
  }
  assert.equal(launchCalls, 1, '同一游戏 PID 内绝不可重复拉起 UAC')
  assert.equal(toasts.length, 1, '同一游戏 PID 内绝不可重复弹出提示')

  // 游戏重启换新 PID 7002：解除抑制，重新自动保障并成功连接
  shouldCancel = false
  mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe', pid: 7002 })
  const afterRestart = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 7002 })
  assert.equal(afterRestart.action, 'connected')
  assert.equal(launchCalls, 2)
  assert.equal(broker.hasActiveConnection(), true)

  ensurer.dispose()
  await broker.shutdown()
})

test('加固 1（链路契约）：前台监控与快捷键变更均触发高权限保障且不破坏 pipeClient capabilities 协议', () => {
  const regSrc = readRepoFile('electron/bootstrap/registerAllIpc.js')
  const shortcutIpcSrc = readRepoFile('electron/modules/ipc/shortcut.js')
  const pipeSrc = readRepoFile('electron/modules/elevatedAutomation/pipeClient.js')

  assert.match(regSrc, /createElevatedHotkeyEnsurer/)
  assert.match(regSrc, /elevatedHotkeyEnsurer\?\.ensureForForeground\?\.\(\{[\s\S]*gameForeground:\s*true[\s\S]*gamePid:\s*pid/)
  assert.match(shortcutIpcSrc, /maybeEnsureElevatedHotkeys\('register-shortcut'\)/)
  assert.match(shortcutIpcSrc, /maybeEnsureElevatedHotkeys\('init-shortcuts'\)/)
  assert.match(pipeSrc, /capabilities/, '不得破坏 pipeClient.js 的 capabilities 握手校验')
})

test('加固 2：Alt+3（end）主进程直连急停，渲染进程不可用仍可靠急停，存活时广播并按前台态展示轻提示', async () => {
  const triggerEmergencyStopFromShortcut = loadTriggerEmergencyStopFromShortcut()
  const stoppedModules = []
  const coordinator = new EmergencyStopCoordinator([
    { id: 'script', label: '制作/地图', stop: async () => { stoppedModules.push('script'); return { success: true, stopped: true } } },
    { id: 'portal', label: '一键回城', stop: async () => { stoppedModules.push('portal'); return { success: true, stopped: false } } }
  ])

  // 1. 主窗口不可用/已销毁时，主进程直连急停仍必须成功执行
  const notices = []
  const resWhileDestroyed = triggerEmergencyStopFromShortcut({
    emergencyStop: coordinator,
    shortcut: { getScopeState: () => ({ gameForeground: true }) },
    getMainWindow: () => ({ isDestroyed: () => true }),
    mechanicFeedbackOverlay: { showGameNotice: payload => notices.push(payload) }
  })
  assert.equal(resWhileDestroyed.handled, true)
  const settled1 = await resWhileDestroyed.promise
  assert.equal(settled1.success, true)
  assert.deepEqual(settled1.stopped, [{ id: 'script', label: '制作/地图' }])
  assert.deepEqual(stoppedModules, ['script', 'portal'])
  assert.equal(notices.length, 1)
  assert.equal(notices[0].title, '已执行紧急停止')
  assert.match(notices[0].detail, /制作\/地图/)

  // 2. 主窗口存活且游戏不在前台时：广播 emergency-stop-result，不弹游戏内浮窗
  const sent = []
  const mainWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel, payload) => sent.push({ channel, payload })
    }
  }
  const resInApp = triggerEmergencyStopFromShortcut({
    emergencyStop: new EmergencyStopCoordinator([
      { id: 'bag-stash', label: '自动入库', stop: async () => ({ success: false, error: '停止超时' }) }
    ]),
    shortcut: { getScopeState: () => ({ gameForeground: false }) },
    getMainWindow: () => mainWindow,
    mechanicFeedbackOverlay: { showGameNotice: payload => notices.push(payload) }
  })
  const settled2 = await resInApp.promise
  assert.equal(settled2.success, false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].channel, 'emergency-stop-result')
  assert.equal(sent[0].payload.source, 'shortcut')
  assert.equal(sent[0].payload.failed[0].id, 'bag-stash')
  assert.equal(notices.length, 1, '游戏未在前台时不应弹出游戏内急停轻提示')

  // 3. 接线契约检查：ipc/index.js 直连 end、preload 与 scriptService 订阅广播
  const ipcIndexSrc = readRepoFile('electron/modules/ipc/index.js')
  const preloadSrc = readRepoFile('electron/preload.cjs')
  const scriptServiceSrc = readRepoFile('src/utils/scriptService.js')
  assert.match(ipcIndexSrc, /if \(key === 'end'\)[\s\S]*triggerEmergencyStopFromShortcut/)
  assert.match(preloadSrc, /onEmergencyStopResult[\s\S]*emergency-stop-result/)
  assert.match(scriptServiceSrc, /onEmergencyStopResult/)
})

test('加固 2：主窗口显式禁用 Chromium backgroundThrottling', () => {
  let capturedOptions = null
  class FakeMainWindow extends EventEmitter {
    constructor(options) {
      super()
      capturedOptions = options
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        send: () => {},
        isDevToolsOpened: () => false,
        reload: () => {}
      })
    }
    isDestroyed() { return false }
    isMaximized() { return false }
    isFullScreen() { return false }
    isAlwaysOnTop() { return false }
    setAlwaysOnTop() {}
    setBackgroundColor() {}
    loadFile() {}
    loadURL() {}
  }

  const controller = createMainWindowController({
    BrowserWindow: FakeMainWindow,
    screen: { getAllDisplays: () => [] },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    loadWindowState: () => ({}),
    saveWindowState: () => {}
  })
  controller.createMainWindow()
  assert.ok(capturedOptions?.webPreferences)
  assert.equal(capturedOptions.webPreferences.backgroundThrottling, false)
  assert.equal(capturedOptions.webPreferences.contextIsolation, true)
  assert.equal(capturedOptions.webPreferences.nodeIntegration, false)
})

test('加固 3：非抢焦游戏内轻提示严格遵守 setIgnoreMouseEvents(true, { forward: false }) 与前台门禁', async () => {
  const createdWindows = []
  class TrackedWindow extends FakeOverlayBrowserWindow {
    constructor(options) {
      super(options)
      createdWindows.push(this)
    }
  }
  const screenApi = {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    screenToDipRect: (_win, rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
  }

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: TrackedWindow,
    screenApi,
    resolveGameBounds: () => ({ left: 0, top: 0, right: 1920, bottom: 1080 })
  })

  const sessionId = overlay.showGameNotice({
    tone: 'warning',
    badge: '任务繁忙',
    title: '无法执行一键回城',
    detail: '当前正在执行自动入库，请稍候或按 Alt+3 急停',
    durationMs: 2800
  })
  assert.ok(sessionId > 0)
  assert.equal(createdWindows.length, 1)
  const win = createdWindows[0]
  assert.equal(win.options.focusable, false)
  assert.deepEqual(win.focusableCalls, [false])
  assert.deepEqual(win.ignoreMouseCalls, [[true, { forward: false }]], '严禁传 { forward: true }')
  assert.equal(win.showCalls, 0, '严禁调用会抢焦的 show()')
  assert.equal(win.focusCalls, 0, '严禁调用 focus()')

  overlay.markRendererReady(win.webContents)
  assert.equal(win.showInactiveCalls, 1)
  assert.deepEqual(win.contentProtectionCalls, [true], '游戏内轻提示浮窗应保持创建时一次性常驻 setContentProtection(true)，运行期绝不动态翻转')
  assert.equal(win.sent.at(-1)?.payload?.title, '无法执行一键回城')
  assert.equal(win.sent.at(-1)?.payload?.detail, '当前正在执行自动入库，请稍候或按 Alt+3 急停')

  // 验证 shortcut-show-game-feedback IPC 的前台门禁
  const ipcHandlers = new Map()
  const registerShortcutHandlers = loadRegisterShortcutHandlers({
    handle: (channel, fn) => ipcHandlers.set(channel, fn)
  })
  let gameForeground = false
  let mainFocused = true
  registerShortcutHandlers(
    {
      registerConfiguredShortcut: () => ({ success: true }),
      unregisterConfiguredShortcut: () => ({ success: true }),
      setConfiguredShortcuts: () => ({ success: true, failed: [], failedDetails: [], rolledBack: false, deferred: [] }),
      setScopeEnabled: () => ({ success: true, failed: [] }),
      setCaptureSuspended: () => ({ success: true, failed: [] }),
      getScopeState: () => ({ gameForeground, available: true, intended: ['Alt+3'] })
    },
    { getMainWindow: () => ({ isDestroyed: () => false, isFocused: () => mainFocused, webContents: { send: () => {} } }) },
    { mechanicFeedbackOverlay: overlay }
  )

  const feedbackHandler = ipcHandlers.get('shortcut-show-game-feedback')
  assert.equal(typeof feedbackHandler, 'function')

  const notForeground = await feedbackHandler({}, { title: '测试', detail: '内容' })
  assert.equal(notForeground.shown, false)
  assert.equal(notForeground.reason, 'not_foreground')

  gameForeground = true
  mainFocused = false
  const shownInGame = await feedbackHandler({}, { title: '查价未配置', detail: '查价尚未完成登录或赛季配置，请切回流放助手查看' })
  assert.equal(shownInGame.shown, true)
  assert.ok(shownInGame.sessionId > sessionId)

  overlay.close()
})

test('加固 3：共享 automationLock 接入 ipc/python.js 与 ipc/combat.js 并在异常/退出时 100% 释放，前端文案准确覆盖 5 大热键', async () => {
  // 1. 纯工具函数文案校验
  assert.equal(isAutomationLockBusyResult({ busy: true, code: 'AUTOMATION_LOCK_BUSY', lockOwner: '自动入库' }), true)
  assert.equal(isAutomationLockBusyResult({ error: '另一项自动化正在运行：玩法洗词' }), true)
  assert.equal(isAutomationLockBusyResult({ error: '普通错误' }), false)

  assert.equal(
    formatAutomationLockBusyDetail({ lockOwner: '自动入库' }, 'Alt+3'),
    '当前正在执行自动入库，请稍候或按 Alt+3 急停'
  )
  assert.equal(
    formatAutomationLockBusyDetail({ error: '另一项自动化正在运行：玩法洗词' }, 'Alt+9'),
    '当前正在执行玩法洗词，请稍候或按 Alt+9 急停'
  )
  assert.equal(
    buildPriceCheckConfigMissingDetail([{ id: 'price-check-auth', title: '登录官方账号' }]),
    '查价尚未完成登录或赛季配置，请切回流放助手查看'
  )
  assert.equal(
    buildPriceCheckConfigMissingDetail([{ id: 'price-check-league', title: '选择目标赛季' }]),
    '查价尚未完成登录或赛季配置，请切回流放助手查看'
  )

  const feedbackCalls = []
  await notifyGameShortcutFeedback(
    { tone: 'warning', badge: '缺少配置', title: '查价未就绪', detail: '查价尚未完成登录或赛季配置，请切回流放助手查看' },
    { showGameFeedback: payload => { feedbackCalls.push(payload); return { shown: true } } }
  )
  assert.equal(feedbackCalls.length, 1)
  assert.equal(feedbackCalls[0].detail, '查价尚未完成登录或赛季配置，请切回流放助手查看')

  // 2. AutomationLock 行为验证 + ipc/python.js / ipc/combat.js / ipc/index.js 互斥锁接入与 100% 释放契约
  const lock = new AutomationLock()
  assert.equal(lock.acquire('自动入库').success, true)
  const blocked = lock.acquire('一键回城')
  assert.equal(blocked.success, false)
  assert.equal(blocked.owner, '自动入库')
  // 非持有者不得释放他人锁
  lock.release('一键回城')
  assert.equal(lock.getState().owner, '自动入库')
  lock.release('自动入库')
  assert.equal(lock.getState().locked, false)

  const ipcIndexSrc = readRepoFile('electron/modules/ipc/index.js')
  const pythonIpcSrc = readRepoFile('electron/modules/ipc/python.js')
  const combatIpcSrc = readRepoFile('electron/modules/ipc/combat.js')
  assert.match(ipcIndexSrc, /registerPythonHandlers\(python, window, fileWatcher, \{[\s\S]*automationLock[\s\S]*\}\)/)
  assert.match(pythonIpcSrc, /const lockOwner = mode === 'map' \? '地图制作' : '物品制作'/)
  assert.match(pythonIpcSrc, /automationLock\?\.acquire\?\.\(lockOwner\)/)
  assert.match(pythonIpcSrc, /code:\s*'AUTOMATION_LOCK_BUSY'/)
  assert.match(pythonIpcSrc, /pythonProcess\.on\('error',[\s\S]*releaseScriptLock\(myLockToken\)/)
  assert.match(pythonIpcSrc, /pythonProcess\.on\('close',[\s\S]*releaseScriptLock\(myLockToken\)/)
  assert.match(pythonIpcSrc, /finally \{[\s\S]*if \(myLockToken !== null && !lockHandedOffToProcess\)[\s\S]*releaseScriptLock\(myLockToken\)/)
  assert.match(combatIpcSrc, /const PORTAL_LOCK_OWNER = '一键回城'/)
  assert.match(combatIpcSrc, /automationLock\?\.acquire\?\.\(PORTAL_LOCK_OWNER\)/)
  assert.match(combatIpcSrc, /finally \{[\s\S]*startingPortal = null[\s\S]*automationLock\?\.release\?\.\(PORTAL_LOCK_OWNER\)/)

  // 3. 5 大热键前置失败/锁繁忙游戏内轻提示接线校验
  const scriptServiceSrc = readRepoFile('src/utils/scriptService.js')
  const combatServiceSrc = readRepoFile('src/utils/combatService.js')
  const priceCheckStoreSrc = readRepoFile('src/stores/priceCheck.js')
  assert.match(scriptServiceSrc, /itemStart:\s*\(\) => startCrafting\(\{\s*triggeredByHotkey:\s*true\s*\}\)/)
  assert.match(scriptServiceSrc, /mapStart:\s*\(\) => startMapRolling\(\{\s*triggeredByHotkey:\s*true\s*\}\)/)
  assert.match(scriptServiceSrc, /portal:\s*\(\) => executePortalAssist\(\{\s*triggeredByHotkey:\s*true\s*\}\)/)
  assert.match(scriptServiceSrc, /priceCheck:\s*\(\) => startPriceCheck\(\{\s*triggeredByHotkey:\s*true\s*\}\)/)
  assert.match(scriptServiceSrc, /feature-disabled[\s\S]*notifyGameShortcutFeedback/)
  assert.match(combatServiceSrc, /triggeredByHotkey[\s\S]*notifyGameShortcutFeedback[\s\S]*formatAutomationLockBusyDetail/)
  assert.match(priceCheckStoreSrc, /triggeredByHotkey[\s\S]*buildPriceCheckConfigMissingDetail/)
})

test('加固 4：批量同步与异常恢复透传 rollbackOnFailure: false，仅跳过冲突键且绝不连坐回滚或阻断停用模块', async (t) => {
  // 1. shortcutManager 行为验证：F1 被占用时，rollbackOnFailure: false 保留 Alt+3 与 F2
  const gs = createGlobalShortcutMock({ failSet: new Set(['F1']) })
  const mgr = loadShortcutManager(gs)
  mgr.setScopeActive(true, { title: '流放之路', reason: 'game-foreground', processName: 'PathOfExile_x64.exe' })

  const initial = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} }
  ])
  assert.equal(initial.success, true)

  const partial = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'itemStart', accelerator: 'F2', callback: () => {} },
    { key: 'portal', accelerator: 'F1', callback: () => {} }
  ], { rollbackOnFailure: false })

  assert.equal(partial.success, false)
  assert.equal(partial.rolledBack, false)
  assert.deepEqual([...partial.failed], ['F1'])
  assert.equal(gs.registered.has('Alt+3'), true)
  assert.equal(gs.registered.has('F2'), true)
  assert.equal(gs.registered.has('F1'), false)

  // 2. featureRuntime 停用/启用模块：无关冲突键存在时（rollbackOnFailure: false 返回部分失败而不抛错），停用模块必须成功且不被回滚重开
  const enabledSet = new Set(['items', 'combat'])
  const store = {
    isEnabled: id => enabledSet.has(id),
    enable: id => enabledSet.add(id),
    disable: id => enabledSet.delete(id),
    moduleForRoute: () => null
  }
  const removeAdapter = registerFeatureRuntimeAdapter('items', {
    suspend: async () => ({ success: true }),
    resume: async () => ({ success: true })
  })
  t.after(() => {
    removeAdapter()
    setFeatureShortcutSynchronizer(null)
  })
  let syncCalls = 0
  setFeatureShortcutSynchronizer(async () => {
    syncCalls += 1
    return { success: false, rolledBack: false, failed: ['F1'] }
  })

  const disableRes = await disableFeatureModule('items', { store })
  assert.equal(disableRes.success, true)
  assert.equal(store.isEnabled('items'), false, '无关快捷键冲突绝不可把已停用模块回滚重新启用')
  assert.equal(syncCalls, 1)

  const enableRes = await enableFeatureModule('items', { store })
  assert.equal(enableRes.success, true)
  assert.deepEqual(enableRes.warnings, [])
  assert.equal(store.isEnabled('items'), true)

  // 3. 接线契约校验：installFeatureRuntime.js 与 scriptService.js 显式传入 rollbackOnFailure: false
  const installRuntimeSrc = readRepoFile('src/features/installFeatureRuntime.js')
  const scriptServiceSrc = readRepoFile('src/utils/scriptService.js')
  assert.match(installRuntimeSrc, /setFeatureShortcutSynchronizer\(\(\) => updateShortcuts\(null,\s*\{\s*rollbackOnFailure:\s*false\s*\}\)\)/)
  assert.match(scriptServiceSrc, /export async function updateShortcuts\(candidateShortcuts = null,\s*\{\s*targetKey = '',\s*rollbackOnFailure = true(?:,\s*silentOnFailure = false)?\s*\} = \{\}\)/)
  assert.match(scriptServiceSrc, /if \(rollbackOnFailure === false\) initOptions\.rollbackOnFailure = false/)
  assert.match(scriptServiceSrc, /await updateShortcuts\(previous,\s*\{\s*rollbackOnFailure:\s*false\s*\}\)/)
})

test('加固 1（Python 实测）：poe_runtime_common 保持 5 元组兼容并提供 6 元组 PID 探测，foreground_watcher 正确透传 pid', async () => {
  if (process.platform !== 'win32') return
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const path = await import('node:path')
  const { detectPythonPath } = await import('../electron/modules/python/detector.js')
  const pythonPath = detectPythonPath()
  if (!pythonPath) return

  const scriptDir = path.dirname(fileURLToPath(new URL('../src/assets/scripts/foreground_watcher.py', import.meta.url)))
  const probe = `
import json, sys
sys.path.insert(0, ${JSON.stringify(scriptDir)})
import poe_runtime_common as common
import foreground_watcher as fw

five = common.foreground_game_state()
six = common.foreground_game_state_with_pid()
assert isinstance(five, tuple) and len(five) == 5, five
assert isinstance(six, tuple) and len(six) == 6, six

emitted = []
def fake_state_with_pid():
    fw.is_running = False
    return (True, "流放之路", "game-foreground", "PathOfExile_x64.exe", {"left": 0, "top": 0, "right": 1920, "bottom": 1080}, 24680)

class DummyWatchdog:
    def __init__(self, *a, **kw): pass
    def start(self): return self
    def stop(self): pass

fw.POLL_INTERVAL_SECONDS = 0.001
fw.foreground_game_state = fake_state_with_pid
fw.ParentWatchdog = DummyWatchdog
fw.emit = lambda event, **payload: emitted.append({"event": event, **payload})
fw.is_running = True
fw._last_foreground_state = None
rc = fw.main()
assert rc == 0
assert len(emitted) == 1
assert emitted[0]["pid"] == 24680
print(json.dumps({"ok": True, "pid": emitted[0]["pid"]}))
`
  const stdout = execFileSync(pythonPath, ['-c', probe], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
  })
  const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(result.ok, true)
  assert.equal(result.pid, 24680)
})
