import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import {
  canonicalAcceleratorSignature,
  isValidElectronAccelerator,
  toElectronAccelerator,
  validateElectronAccelerator
} from '../shared/electronAccelerator.js'
import { validateShortcuts, isShortcutConflict } from '../src/utils/shortcutValidator.js'
import {
  createShortcutConflictNotifier,
  formatShortcutFailureSummary,
  resolveShortcutConflicts
} from '../src/utils/shortcutConfig.js'
import {
  createShortcutFailureTracker,
  createShortcutRetryController,
  shortcutFailureSignature
} from '../electron/modules/shortcuts/recoveryCoordinator.js'

const readRepoFile = (relPath) => readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function createGlobalShortcutMock({ failSet = new Set(), unregisterThrowSet = new Set() } = {}) {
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
      if (unregisterThrowSet.has(accelerator)) {
        throw new Error(`mock unregister error for ${accelerator}`)
      }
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
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, RegExp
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
  registerGlobalShortcut,
  unregisterGlobalShortcut,
  unregisterAll,
  getRegisteredShortcuts,
  getIntendedShortcuts,
  getConfiguredShortcutForKey
}`,
    sandbox
  )
  return sandbox.__mgr
}

function loadInstallSystemRecoveryHooks() {
  const regSource = readRepoFile('electron/bootstrap/registerAllIpc.js')
  const startIdx = regSource.indexOf('export function installSystemRecoveryHooks')
  const endIdx = regSource.indexOf('\nexport function schedulePostWindowServices', startIdx)
  assert.ok(startIdx >= 0 && endIdx > startIdx)
  const fnSource = regSource.slice(startIdx, endIdx).replace('export function ', 'function ')
  const sandbox = { String, Boolean, setTimeout, clearTimeout, shortcutManager: null, getMainWindow: () => null }
  vm.createContext(sandbox)
  vm.runInContext(`${fnSource}\nglobalThis.__install = installSystemRecoveryHooks`, sandbox)
  return sandbox.__install
}

test('Accelerator 规范化与校验：规范大小写/空格/小键盘并拦截纯修饰键、重复修饰键与鼠标键', () => {
  assert.equal(toElectronAccelerator(' ctrl + alt + d '), 'Ctrl+Alt+D')
  assert.equal(toElectronAccelerator('shift + numpad4'), 'Shift+num4')
  assert.equal(toElectronAccelerator('alt + f10'), 'Alt+F10')
  assert.equal(toElectronAccelerator('Numpad7'), 'num7')

  assert.equal(isValidElectronAccelerator('Alt+3'), true)
  assert.equal(isValidElectronAccelerator('Ctrl+Shift+PageUp'), true)
  assert.equal(isValidElectronAccelerator('Ctrl+Numpad2'), true)

  assert.deepEqual(validateElectronAccelerator('Ctrl'), { valid: false, normalized: '', reason: 'modifier_only' })
  assert.deepEqual(validateElectronAccelerator('Alt+Shift'), { valid: false, normalized: '', reason: 'modifier_only' })
  assert.deepEqual(validateElectronAccelerator('Ctrl+Ctrl+A'), { valid: false, normalized: '', reason: 'duplicate_modifier' })
  assert.deepEqual(validateElectronAccelerator('Control+Ctrl+D'), { valid: false, normalized: '', reason: 'duplicate_modifier' })
  assert.deepEqual(validateElectronAccelerator('Mouse4'), { valid: false, normalized: '', reason: 'mouse_key' })
  assert.deepEqual(validateElectronAccelerator('Alt+XButton1'), { valid: false, normalized: '', reason: 'mouse_key' })
  assert.deepEqual(validateElectronAccelerator('Ctrl++A'), { valid: false, normalized: '', reason: 'empty_segment' })
  assert.deepEqual(validateElectronAccelerator('A+Ctrl'), { valid: false, normalized: '', reason: 'invalid_modifier' })

  assert.equal(canonicalAcceleratorSignature('Alt+Ctrl+d'), canonicalAcceleratorSignature('Control+Alt+D'))
  assert.equal(canonicalAcceleratorSignature('Numpad3'), canonicalAcceleratorSignature('num3'))

  assert.equal(validateShortcuts({ end: 'Alt+3', priceCheck: 'Ctrl+Ctrl+D' }, { requiredKeys: ['end'] }).isValid, false)
  assert.match(validateShortcuts({ end: 'Alt+3', priceCheck: 'Mouse4' }, { requiredKeys: ['end'] }).error, /鼠标按键/)
  assert.match(validateShortcuts({ end: 'Alt+3', priceCheck: 'Ctrl' }, { requiredKeys: ['end'] }).error, /修饰键/)
  assert.equal(validateShortcuts({ end: 'Alt+Ctrl+D', priceCheck: 'Control+Alt+d' }).isValid, false)
  assert.equal(isShortcutConflict('Alt+Ctrl+D', { itemStart: 'Control+Alt+d' }, 'priceCheck'), true)
})

test('shortcutManager 单键注销异常完全隔离，返回结构化 failedDetails 并支持定向重试恢复', () => {
  const failSet = new Set(['Ctrl+D'])
  const unregisterThrowSet = new Set(['Alt+2'])
  const mock = createGlobalShortcutMock({ failSet, unregisterThrowSet })
  const mgr = loadShortcutManager(mock)

  mgr.setConfiguredShortcuts([
    { key: 'mapStart', accelerator: 'Alt+2', callback: () => {} },
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'priceCheck', accelerator: 'Ctrl+D', callback: () => {} }
  ])

  const fg = mgr.setScopeActive(true)
  assert.equal(fg.success, false)
  assert.deepEqual([...fg.failed], ['Ctrl+D'])
  assert.deepEqual(JSON.parse(JSON.stringify(fg.failedDetails)), [
    { key: 'priceCheck', accelerator: 'Ctrl+D', reason: 'occupied' }
  ])
  assert.deepEqual([...mock.registered.keys()].sort(), ['Alt+2', 'Alt+3'])

  // 失焦时 Alt+2 注销抛异常，不得阻断 Alt+3 注销，且 manager 内部状态应已清空
  mgr.setScopeActive(false)
  assert.equal(mock.registered.has('Alt+3'), false)
  assert.equal(mgr.getRegisteredShortcuts().size, 0)
  // 清理 mock 中因抛错未自删的模拟句柄
  mock.registered.clear()

  // 再次切前台，Ctrl+D 依然失败；随后外部程序释放 Ctrl+D，调用 retryFailedShortcuts 仅重试失败项不打扰其余已注册键
  mgr.setScopeActive(true)
  const callsBeforeRetry = mock.calls.length
  failSet.clear()
  const retry = mgr.retryFailedShortcuts()
  assert.equal(retry.success, true)
  assert.deepEqual([...retry.retried], ['Ctrl+D'])
  assert.deepEqual([...retry.recovered], ['Ctrl+D'])
  assert.deepEqual([...retry.failed], [])
  assert.deepEqual(JSON.parse(JSON.stringify(mgr.getScopeState().failedDetails)), [])

  const callsDuringRetry = mock.calls.slice(callsBeforeRetry)
  assert.deepEqual(callsDuringRetry, [['register', 'Ctrl+D']])
})

test('shortcutManager 拦截非法 accelerator，单键注销同步清理残留失败记录', () => {
  const failSet = new Set(['Ctrl+D'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)

  mgr.setScopeActive(true)
  const initRes = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'priceCheck', accelerator: 'Ctrl+D', callback: () => {} },
    { key: 'portal', accelerator: 'Ctrl+Ctrl+A', callback: () => {} }
  ], { rollbackOnFailure: false })

  assert.equal(initRes.success, false)
  assert.deepEqual(JSON.parse(JSON.stringify(initRes.failedDetails)), [
    { key: 'portal', accelerator: 'Ctrl+Ctrl+A', reason: 'invalid' },
    { key: 'priceCheck', accelerator: 'Ctrl+D', reason: 'occupied' }
  ])
  // 非法快捷键绝不传入 globalShortcut.register
  assert.equal(mock.calls.some(([, acc]) => acc === 'Ctrl+Ctrl+A'), false)

  // 关闭查价功能注销 Ctrl+D 后，残留冲突应立即清除
  mgr.unregisterConfiguredShortcut('Ctrl+D')
  assert.deepEqual(JSON.parse(JSON.stringify(mgr.getScopeState().failedDetails)), [
    { key: 'portal', accelerator: 'Ctrl+Ctrl+A', reason: 'invalid' }
  ])
})

test('多键同时冲突时，指定 targetKey 清空或改键成功不被其他残留冲突键死锁回滚，但目标键自身失败仍回滚', () => {
  const failSet = new Set(['Alt+3', 'Ctrl+D'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)

  mgr.setScopeActive(true)
  mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'priceCheck', accelerator: 'Ctrl+D', callback: () => {} },
    { key: 'portal', accelerator: 'B', callback: () => {} }
  ], { rollbackOnFailure: false })
  assert.deepEqual([...mgr.getScopeState().failed].sort(), ['Alt+3', 'Ctrl+D'])

  // 清空 priceCheck：虽然 end=Alt+3 依然冲突，但不应回滚 priceCheck 的清空操作
  const clearPriceCheck = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'portal', accelerator: 'B', callback: () => {} }
  ], { rollbackOnFailure: true, targetKey: 'priceCheck' })
  assert.equal(clearPriceCheck.rolledBack, false)
  assert.deepEqual([...clearPriceCheck.failed], ['Alt+3'])
  assert.equal(mgr.getConfiguredShortcutForKey('priceCheck'), '')

  // 试图把 portal 改成也被占用的 Ctrl+D：targetKey=portal 本身失败，必须事务回滚保留原 B
  const badPortal = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'portal', accelerator: 'Ctrl+D', callback: () => {} }
  ], { rollbackOnFailure: true, targetKey: 'portal' })
  assert.equal(badPortal.rolledBack, true)
  assert.equal(mgr.getConfiguredShortcutForKey('portal'), 'B')
  assert.equal(mock.registered.has('B'), true)

  // 最后把 end 改为未占用的 Alt+9：全部冲突消除
  const fixEnd = mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+9', callback: () => {} },
    { key: 'portal', accelerator: 'B', callback: () => {} }
  ], { rollbackOnFailure: true, targetKey: 'end' })
  assert.equal(fixEnd.success, true)
  assert.equal(fixEnd.rolledBack, false)
  assert.deepEqual([...mgr.getScopeState().failed], [])
})

test('瞬时失败延迟重试自愈：前台切换瞬时失败在重试恢复后零报错且不计入 SHORTCUT_FAILED', () => {
  const failSet = new Set(['Alt+3'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)
  mgr.setConfiguredShortcuts([{ key: 'end', accelerator: 'Alt+3', callback: () => {} }])

  const telemetryErrors = []
  const diagEvents = []
  const sentEvents = []
  const timers = []

  const failureTracker = createShortcutFailureTracker({
    onboardingTelemetry: { recordError: (code) => telemetryErrors.push(code) },
    diagnosticEvents: { record: (evt) => diagEvents.push(evt) }
  })
  const controller = createShortcutRetryController({
    shortcuts: mgr,
    failureTracker,
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => sentEvents.push([ch, payload]) }
    }),
    setTimer: (fn, ms) => {
      const token = { fn, ms, cleared: false, unref() {} }
      timers.push(token)
      return token
    },
    clearTimer: (token) => { if (token) token.cleared = true },
    defaultRetryDelayMs: 800
  })

  // 首次切前台遇到瞬时占用：进入 retrying 状态，不记 SHORTCUT_FAILED
  const firstResult = mgr.setScopeActive(true)
  const outcome = controller.handleScopeAttemptResult(firstResult, { allowRetry: true })
  assert.equal(outcome.status, 'retrying')
  assert.equal(timers.length, 1)
  assert.equal(telemetryErrors.length, 0)
  assert.equal(diagEvents.length, 0)
  assert.equal(sentEvents.at(-1)[1].retrying, true)

  // 800ms 后外部软件已释放，自动重试自愈成功
  failSet.clear()
  timers[0].fn()
  assert.equal(telemetryErrors.length, 0)
  assert.equal(diagEvents.length, 0)
  assert.equal(sentEvents.at(-1)[1].retrying, false)
  assert.deepEqual([...sentEvents.at(-1)[1].failed], [])
  assert.equal(mock.registered.has('Alt+3'), true)
})

test('会话级 SHORTCUT_FAILED 遥测去重：反复 Alt+Tab 切屏 40 次仅记 1 次，换新冲突键再记 1 次', () => {
  const failSet = new Set(['Alt+3'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)
  mgr.setConfiguredShortcuts([{ key: 'end', accelerator: 'Alt+3', callback: () => {} }])

  const telemetryErrors = []
  const diagEvents = []
  const timers = []

  const failureTracker = createShortcutFailureTracker({
    onboardingTelemetry: { recordError: (code) => telemetryErrors.push(code) },
    diagnosticEvents: { record: (evt) => diagEvents.push(evt) }
  })
  const controller = createShortcutRetryController({
    shortcuts: mgr,
    failureTracker,
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: () => {} }
    }),
    setTimer: (fn, ms) => {
      const token = { fn, ms, cleared: false, unref() {} }
      timers.push(token)
      return token
    },
    clearTimer: (token) => { if (token) token.cleared = true },
    defaultRetryDelayMs: 800
  })

  // 第 1 次切进游戏失败 -> 安排重试 -> 重试仍失败 -> 确认记 1 次 SHORTCUT_FAILED
  controller.handleScopeAttemptResult(mgr.setScopeActive(true), { allowRetry: true })
  assert.equal(telemetryErrors.length, 0)
  timers[0].fn()
  assert.deepEqual(telemetryErrors, ['SHORTCUT_FAILED'])
  assert.equal(diagEvents.length, 1)

  // 模拟玩家连续 Alt+Tab 切屏 40 次，Alt+3 始终被占用 -> 不再累加 SHORTCUT_FAILED
  for (let i = 0; i < 40; i += 1) {
    controller.handleScopeAttemptResult(mgr.setScopeActive(false), { allowRetry: false })
    controller.handleScopeAttemptResult(mgr.setScopeActive(true), { allowRetry: true })
  }
  assert.equal(telemetryErrors.length, 1)
  assert.equal(diagEvents.length, 1)
  assert.deepEqual(failureTracker.getReportedSignatures(), [shortcutFailureSignature({ key: 'end', accelerator: 'Alt+3' })])

  // 若用户新增一个也被占用的查价键 Ctrl+D -> 属于新的 (priceCheck, Ctrl+D)，确认后记录 1 次
  failSet.add('Ctrl+D')
  mgr.setConfiguredShortcuts([
    { key: 'end', accelerator: 'Alt+3', callback: () => {} },
    { key: 'priceCheck', accelerator: 'Ctrl+D', callback: () => {} }
  ], { rollbackOnFailure: false })
  controller.handleScopeAttemptResult(mgr.setScopeActive(true), { allowRetry: true })
  timers.at(-1).fn()
  assert.equal(telemetryErrors.length, 2)
})

test('前台切换后在重试定时器触发前游戏失焦，应取消待执行重试且不误报 SHORTCUT_FAILED', () => {
  const failSet = new Set(['Alt+3'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)
  mgr.setConfiguredShortcuts([{ key: 'end', accelerator: 'Alt+3', callback: () => {} }])

  const telemetryErrors = []
  const timers = []
  const failureTracker = createShortcutFailureTracker({
    onboardingTelemetry: { recordError: (code) => telemetryErrors.push(code) }
  })
  const controller = createShortcutRetryController({
    shortcuts: mgr,
    failureTracker,
    setTimer: (fn, ms) => {
      const token = { fn, ms, cleared: false, unref() {} }
      timers.push(token)
      return token
    },
    clearTimer: (token) => { if (token) token.cleared = true },
    defaultRetryDelayMs: 800
  })

  controller.handleScopeAttemptResult(mgr.setScopeActive(true), { allowRetry: true })
  assert.equal(timers.length, 1)
  assert.equal(timers[0].cleared, false)

  // 游戏失焦
  controller.handleScopeAttemptResult(mgr.setScopeActive(false), { allowRetry: false })
  assert.equal(timers[0].cleared, true)
  // 即便定时器意外回调，也因 generation/scope 检查直接退出
  timers[0].fn()
  assert.equal(telemetryErrors.length, 0)
})

test('休眠唤醒/锁屏解锁遭遇瞬时失败时延迟重试自愈：成功不报 SHORTCUT_FAILED，持续失败仅报 1 次', () => {
  const install = loadInstallSystemRecoveryHooks()
  const appEmitter = new EventEmitter()
  const powerEmitter = new EventEmitter()
  const telemetryErrors = []
  const diagEvents = []
  const timers = []

  const failSet = new Set(['Alt+3'])
  const mock = createGlobalShortcutMock({ failSet })
  const mgr = loadShortcutManager(mock)
  mgr.setConfiguredShortcuts([{ key: 'end', accelerator: 'Alt+3', callback: () => {} }])
  mgr.setScopeActive(true)

  const tracker = createShortcutFailureTracker({
    onboardingTelemetry: { recordError: (code) => telemetryErrors.push(code) },
    diagnosticEvents: { record: (evt) => diagEvents.push(evt) }
  })

  const recovery = install({
    app: appEmitter,
    powerMonitor: powerEmitter,
    shortcuts: mgr,
    services: {
      shortcutFailureTracker: tracker,
      onboardingTelemetryService: { recordError: (code) => telemetryErrors.push(code) },
      diagnosticEvents: { record: (evt) => diagEvents.push(evt) }
    },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: () => {} } }),
    setTimer: (fn, ms) => {
      const token = { fn, ms, cleared: false, unref() {} }
      timers.push(token)
      return token
    },
    clearTimer: (token) => { if (token) token.cleared = true },
    reregisterDelayMs: 600,
    retryDelayMs: 1000
  })

  // 场景 1：休眠唤醒后首次重注遭遇 Winlogon 瞬时失败，延迟重试自愈成功 -> 0 错误
  powerEmitter.emit('resume')
  assert.equal(timers.length, 1)
  timers[0].fn()
  assert.equal(timers.length, 2, '应调度一次延迟重试')
  assert.equal(telemetryErrors.length, 0)
  failSet.clear()
  timers[1].fn()
  assert.equal(telemetryErrors.length, 0)
  assert.equal(diagEvents.length, 0)
  assert.equal(mock.registered.has('Alt+3'), true)

  // 场景 2：再次解锁时持续占用 -> 重试仍失败 -> 记 1 次 SHORTCUT_FAILED，再解锁不重复累加
  failSet.add('Alt+3')
  powerEmitter.emit('unlock-screen')
  timers.at(-1).fn()
  timers.at(-1).fn()
  assert.equal(telemetryErrors.length, 1)
  assert.equal(diagEvents.length, 1)

  powerEmitter.emit('unlock-screen')
  timers.at(-1).fn()
  timers.at(-1).fn()
  assert.equal(telemetryErrors.length, 1)
  assert.equal(diagEvents.length, 1)

  recovery.dispose()
})

test('前端冲突详情解析、格式化修复与会话级提示去重及设置页冲突 UI 契约', () => {
  const globalShortcuts = { end: 'Alt+3', priceCheck: 'Ctrl+D', portal: 'B' }

  // 兼容纯字符串数组 failed，彻底修复此前“未知快捷键”显示缺陷
  assert.equal(
    formatShortcutFailureSummary({ failed: ['Alt+3', 'Ctrl+D'] }, globalShortcuts, { serverLabel: '国服' }),
    '全局紧急停止 (Alt+3)、国服查价 (Ctrl+D)'
  )

  const conflicts = resolveShortcutConflicts(
    {
      failedDetails: [
        { key: 'end', accelerator: 'Alt+3', reason: 'occupied' },
        { key: 'priceCheck', accelerator: 'Ctrl+D', reason: 'occupied' }
      ]
    },
    globalShortcuts,
    { serverLabel: '国服' }
  )
  assert.equal(conflicts.length, 2)
  assert.equal(conflicts[0].allowClear, false)
  assert.match(conflicts[0].message, /热键被占用/)
  assert.equal(conflicts[1].allowClear, true)
  assert.match(conflicts[1].message, /改键或清空/)

  // 同一 (key, accelerator) 在本会话仅提示一次，不因反复 Alt+Tab 弹窗打扰
  const notifier = createShortcutConflictNotifier()
  assert.equal(notifier.consumeNewConflicts(conflicts).length, 2)
  assert.equal(notifier.consumeNewConflicts(conflicts).length, 0)
  assert.equal(
    notifier.consumeNewConflicts([{ key: 'portal', accelerator: 'B', reason: 'occupied' }]).length,
    1
  )

  // 设置页与 KeyCaptureInput 暴露冲突高亮、冲突横幅与一键清空入口
  const generalPanel = readRepoFile('src/domains/settings/panels/GeneralSettingsPanel.vue')
  const keyCapture = readRepoFile('src/components/common/KeyCaptureInput.vue')
  const scriptService = readRepoFile('src/utils/scriptService.js')
  assert.match(generalPanel, /data-testid="shortcut-conflict-banner"/)
  assert.match(generalPanel, /:invalid="Boolean\(conflictFor\(field\.key\)\)"/)
  assert.match(generalPanel, /一键清空/)
  assert.match(generalPanel, /storyTimerToggle/)
  assert.match(keyCapture, /invalid:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
  assert.match(keyCapture, /\.key-capture\.invalid:not\(\.capturing\)/)
  assert.match(keyCapture, /window\.addEventListener\('blur',\s*handleWindowBlur,\s*true\)/)
  assert.match(keyCapture, /document\.addEventListener\('visibilitychange',\s*handleVisibilityChange,\s*true\)/)
  assert.match(keyCapture, /await stopCapture\(\{\s*blur:\s*true\s*\}\)/)
  assert.match(scriptService, /formatShortcutFailureSummary/)
  assert.match(scriptService, /notifyConfirmedShortcutConflicts/)
})

test('快捷键录制防死锁：页面重载/HMR/崩溃与重新初始化均自动释放 captureSuspended，避免 F1 等全局热键永久失灵', async () => {
  const mock = createGlobalShortcutMock()
  const mgr = loadShortcutManager(mock)

  const ipcSource = readRepoFile('electron/modules/ipc/shortcut.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\n/gm, '')
    .replace(/\bexport\s+(?=function)/g, '')
  const handlers = new Map()
  const broadcasts = []
  const fakeMainWindow = {
    isDestroyed: () => false,
    webContents: {
      send: (channel, payload) => broadcasts.push({ channel, payload })
    }
  }
  const ipcSandbox = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    Map, Array, Object, Boolean, String, Promise
  }
  vm.runInNewContext(`${ipcSource}\nglobalThis.reg = registerShortcutHandlers`, ipcSandbox)
  ipcSandbox.reg(mgr, { getMainWindow: () => fakeMainWindow })

  // 先注册单功能键 F1 与急停 Alt+3，游戏窗口前台生效
  await handlers.get('init-shortcuts-from-settings')({}, { end: 'Alt+3', mechanicRollStart: 'F1' })
  mgr.setScopeActive(true)
  assert.equal(mock.registered.has('F1'), true)
  assert.equal(mock.registered.has('Alt+3'), true)

  // 场景 1：进入录制态后模拟渲染进程重载 / Vite HMR（did-start-loading）-> 自动释放 captureSuspended 并恢复 F1
  const sender1 = new EventEmitter()
  handlers.get('begin-shortcut-capture')({ sender: sender1 })
  assert.equal(mgr.getScopeState().captureSuspended, true)
  assert.equal(mock.registered.size, 0)

  sender1.emit('did-start-loading')
  assert.equal(mgr.getScopeState().captureSuspended, false)
  assert.equal(mock.registered.has('F1'), true)
  assert.equal(mock.registered.has('Alt+3'), true)
  assert.ok(broadcasts.some(item => item.channel === 'shortcut-scope-changed' && item.payload.captureSuspended === false))

  // 场景 2：进入录制态后渲染进程崩溃（render-process-gone）-> 自动释放
  const sender2 = new EventEmitter()
  handlers.get('begin-shortcut-capture')({ sender: sender2 })
  assert.equal(mgr.getScopeState().captureSuspended, true)
  sender2.emit('render-process-gone')
  assert.equal(mgr.getScopeState().captureSuspended, false)
  assert.equal(mock.registered.has('F1'), true)

  // 场景 3：即使残留 captureSuspended=true，重新调用 init-shortcuts-from-settings 也会自动清除并成功注册 F1
  handlers.get('begin-shortcut-capture')({})
  assert.equal(mgr.getScopeState().captureSuspended, true)
  const reinitRes = await handlers.get('init-shortcuts-from-settings')(
    {},
    { end: 'Alt+3', mechanicRollStart: 'F1' },
    { targetKey: 'mechanicRollStart' }
  )
  assert.equal(reinitRes.success, true)
  assert.equal(reinitRes.captureSuspended, false)
  assert.equal(mgr.getScopeState().captureSuspended, false)
  assert.equal(mock.registered.has('F1'), true)
})

test('高权限热键桥接无缝接管与降级：Host 连接前先释放本地 Electron 热键避免冲突，UIPI 下由高权限 Host 触发并随失焦/录制/断连自愈', async () => {
  const mock = createGlobalShortcutMock()
  const mgr = loadShortcutManager(mock)

  let hostAvailable = false
  let triggerListener = null
  let availabilityListener = null
  const hostSyncCalls = []
  const asyncUpdates = []
  let f1Triggered = 0
  let alt3Triggered = 0

  mgr.setConfiguredShortcuts([
    { key: 'mechanicRollStart', accelerator: 'F1', callback: () => { f1Triggered += 1 } },
    { key: 'end', accelerator: 'Alt+3', callback: () => { alt3Triggered += 1 } }
  ])
  mgr.setScopeActive(true)
  assert.equal(mock.registered.has('F1'), true)
  assert.equal(mgr.getScopeState().backend, 'electron')

  mgr.setElevatedHotkeyBridge({
    isAvailable: () => hostAvailable,
    syncHotkeys: async entries => {
      hostSyncCalls.push(entries.map(item => `${item.key}:${item.accelerator}`))
      return {
        supported: true,
        connected: true,
        registered: entries.map(item => item.accelerator),
        failed: [],
        failedDetails: []
      }
    },
    onTriggered: handler => {
      triggerListener = handler
      return () => { triggerListener = null }
    },
    onAvailabilityChange: handler => {
      availabilityListener = handler
      return () => { availabilityListener = null }
    },
    onAsyncStateChange: (scopeState, result) => {
      asyncUpdates.push({ scopeState, result })
    }
  })

  // 1. 喝药等高权限任务拉起 Host 连接成功 -> 立即同步注销 Medium-IL Electron 注册并迁移至高权限 Host
  hostAvailable = true
  availabilityListener(true)
  assert.equal(mock.registered.size, 0, '切入高权限 Host 前必须先释放本地 Electron 注册，避免 ERROR_HOTKEY_ALREADY_REGISTERED')
  assert.equal(mgr.getScopeState().backend, 'elevated-host')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual([...hostSyncCalls.at(-1)], ['mechanicRollStart:F1', 'end:Alt+3'])

  // 2. 高权限 Host 收到管理员游戏窗口前台的 WM_HOTKEY(F1) -> 正常触发玩法洗词回调
  triggerListener({ key: 'mechanicRollStart', accelerator: 'F1' })
  assert.equal(f1Triggered, 1)

  // 3. 切出游戏窗口（失焦）-> 高权限 Host 清空注册，且滞后触发事件被门禁拦截
  mgr.setScopeActive(false)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual([...hostSyncCalls.at(-1)], [])
  triggerListener({ key: 'mechanicRollStart', accelerator: 'F1' })
  assert.equal(f1Triggered, 1)

  // 4. 切回游戏后进入录制态 -> 高权限 Host 清空注册且拦截触发；退出录制态自动恢复
  mgr.setScopeActive(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  mgr.setCaptureSuspended(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual([...hostSyncCalls.at(-1)], [])
  triggerListener({ key: 'mechanicRollStart', accelerator: 'F1' })
  assert.equal(f1Triggered, 1)

  mgr.setCaptureSuspended(false)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual([...hostSyncCalls.at(-1)], ['mechanicRollStart:F1', 'end:Alt+3'])
  triggerListener({ key: 'end', accelerator: 'Alt+3' })
  assert.equal(alt3Triggered, 1)

  // 5. 高权限 Host 意外断开 -> 自动无感回落至本地 Electron globalShortcut
  hostAvailable = false
  availabilityListener(false)
  assert.equal(mgr.getScopeState().backend, 'electron')
  assert.equal(mock.registered.has('F1'), true)
  assert.equal(mock.registered.has('Alt+3'), true)

  // 6. 主进程入口接线契约：registerAllIpc.js 绑定桥接器，lifecycle.js 退出时清理
  const regSrc = readRepoFile('electron/bootstrap/registerAllIpc.js')
  const lifecycleSrc = readRepoFile('electron/bootstrap/lifecycle.js')
  assert.match(regSrc, /shortcutManager\.setElevatedHotkeyBridge/)
  assert.match(lifecycleSrc, /shortcutManager\.setElevatedHotkeyBridge\?\.\(null\)/)
})
