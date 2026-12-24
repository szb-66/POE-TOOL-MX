import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { toElectronAccelerator } from '../shared/electronAccelerator.js'
import { isDefaultShortcutAccelerator } from '../electron/modules/onboardingTelemetry/shortcutRegistration.js'
import { OnboardingTelemetryService, OnboardingTelemetryStateStore } from '../electron/modules/onboardingTelemetry/service.js'
import { DEFAULT_GLOBAL_SHORTCUTS, dispatchShortcutAction } from '../src/utils/shortcutConfig.js'

const timestamp = '2026-12-18T04:00:00.000Z'
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const moduleSource = file => source(file).replace(/^import .*$/gm, '').replace(/^export /gm, '')

function harness(options = {}) {
  const requests = []
  const service = new OnboardingTelemetryService({
    runtimeMode: 'packaged', clientVersion: '2.6.1', now: () => Date.parse(timestamp),
    auth: { getSession: async () => ({ accessToken: 'fixture' }) },
    fetchImpl: async (_, { body }) => {
      requests.push(JSON.parse(body))
      const payload = requests.at(-1)
      return { ok: true, json: async () => ({
        acceptedShortcutTriggerEventIds: payload.shortcut_trigger_events?.map(e => e.event_id),
        acceptedGameDetectionEventIds: payload.game_detection_events?.map(e => e.event_id)
      }) }
    },
    ...options
  })
  return { service, requests }
}

// 从实际注册的 Electron 回调走到 preload 和业务监听器，替换系统边界与业务实现。
function wire(service) {
  const handlers = new Map()
  const registered = new Map()
  const ipcRenderer = new EventEmitter()
  const main = { isDestroyed: () => false, webContents: {
    send: (channel, ...args) => { ipcRenderer.emit(channel, {}, ...args) }
  } }
  const state = { allowed: true, enabled: true, main, action: () => true, hook: () => true }
  const invoke = (channel, ...args) => handlers.get(channel)({ sender: main.webContents }, ...args)
  ipcRenderer.invoke = async (...args) => invoke(...args)
  const sandbox = {
    globalShortcut: {
      register: (key, cb) => { registered.set(key, cb); return true },
      unregister: key => registered.delete(key)
    },
    toElectronAccelerator,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    isDefaultShortcutAccelerator,
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (_, api) => { state.api = api } } })
  }
  const manager = vm.runInNewContext(moduleSource('electron/modules/shortcuts/manager.js') +
    '\n;({registerConfiguredShortcut, setConfiguredShortcuts, getScopeState, setScopeEnabled, setServerInputPolicy})', sandbox)
  manager.setServerInputPolicy(() => state.allowed)
  manager.setScopeEnabled(false)
  const register = vm.runInNewContext(moduleSource('electron/modules/ipc/shortcut.js') + '\nregisterShortcutHandlers', sandbox)
  register(manager, { getMainWindow: () => state.main }, { onboardingTelemetry: service, onTriggered: () => state.hook() })
  vm.runInNewContext(source('electron/preload.cjs'), sandbox)
  const script = source('src/utils/scriptService.js')
  const listener = script.slice(script.indexOf('  if (!disposeShortcutListener)'), script.indexOf('  if (!disposeScriptStatusListener)'))
  const action = () => state.action()
  vm.runInNewContext(listener, {
    disposeShortcutListener: null, electronApi: { shortcut: { onTriggered: state.api.onShortcutTriggered } },
    shortcutFeatureId: () => 'items', useFeatureModulesStore: () => ({ isEnabled: () => state.enabled }),
    canUseGameInput: () => true, dispatchShortcutAction, startCrafting: action, startMapRolling: action,
    emergencyStopAll: action, executePortalAssist: action, toggleMapMechanicRoller: action,
    startPriceCheck: action
  })
  return { invoke, state, registered }
}

test('只有接收后明确的分发或处理异常才计数，跨进程多处抛错、重放回执只计一次', async () => {
  const { service, requests } = harness()
  const { invoke, state, registered } = wire(service)
  await invoke('init-shortcuts-from-settings', { priceCheck: 'F2' })
  const fire = registered.get('F2')
  assert.equal(service.errors.size, 0)
  state.hook = () => { throw Error('private') }
  state.action = () => { throw Error('private') }
  state.allowed = false
  fire()
  state.allowed = true
  assert.equal(service.errors.size, 0)
  fire()
  invoke('diagnostic-shortcut-trigger', 1, 'handler_exception')
  state.hook = () => false
  fire()
  state.action = async () => { throw Error('private') }
  fire()
  await setImmediate()
  state.hook = async () => { throw Error('private') }
  state.action = async () => false
  fire()
  await setImmediate()
  state.hook = () => false
  state.main = null
  fire()
  state.main = { isDestroyed: () => true, get webContents() { throw Error('Object has been destroyed') } }
  fire()
  state.main = { isDestroyed: () => false, webContents: { send: () => { throw Error('private') } } }
  fire()
  await setImmediate()
  assert.deepEqual([...service.shortcutTriggerEvents.values()].map(e => e.reason), [
    'dispatch_failed', 'handler_exception', 'handler_exception', 'dispatch_failed',
    'target_unavailable', 'target_unavailable', 'dispatch_failed'
  ])
  await service.flush()
  assert.deepEqual(requests[0].errors, [{ date: '2026-12-18', code: 'SHORTCUT_TRIGGER_FAILED', count: 7 }])
  assert.doesNotMatch(JSON.stringify(requests), /private|F2/)
})

test('单项注册与批量使用同一分发逻辑，主动忽略、取消、业务失败、长任务和未收到回调均不计', async () => {
  const { service } = harness()
  const { invoke, state, registered } = wire(service)
  await invoke('register-global-shortcut', 'F3', 'itemStart')
  const fire = registered.get('F3')
  state.enabled = false
  state.action = () => { throw Error() }
  fire()
  state.enabled = true
  for (const action of [
    () => false, () => ({ success: false }), async () => ({ canceled: true }),
    () => Promise.reject('cancel'), () => Promise.reject({ name: 'AbortError' }),
    () => Promise.reject({ error: { code: 'EMERGENCY_STOPPED' } }),
    () => new Promise(() => {})
  ]) {
    state.action = action
    fire()
  }
  await setImmediate()
  assert.equal(service.errors.size, 0)
  await invoke('register-global-shortcut', 'F4')
  registered.get('F4')()
  const [event] = service.shortcutTriggerEvents.values()
  assert.equal(event.reason, 'handler_missing')
  assert.equal(event.feature_key, 'unknown')
})

test('正式版开关、内置功能白名单及严格枚举，历史注册计数与新计数隔离', async () => {
  const disabled = harness({ runtimeMode: 'development' }).service
  assert.equal(disabled.recordShortcutTriggerFailure('end', 'handler_exception'), false)
  assert.equal(disabled.errors.size + disabled.shortcutTriggerEvents.size, 0)
  const invalidVersion = harness({ clientVersion: 'private' }).service
  invalidVersion.recordShortcutTriggerFailure('end', 'handler_exception')
  assert.equal(invalidVersion.shortcutTriggerEvents.size, 0)
  assert.equal(invalidVersion.getDirtyErrors()[0].count, 1)
  const { service, requests } = harness()
  service.recordError('SHORTCUT_FAILED')
  assert.equal(service.recordShortcutTriggerFailure('end', 'private'), false)
  const keys = Object.keys(DEFAULT_GLOBAL_SHORTCUTS)
  for (const key of keys) service.recordShortcutTriggerFailure(key, 'handler_exception')
  await service.flush()
  assert.deepEqual(requests.map(p => p.errors.map(e => [e.code, e.count])), [
    [['SHORTCUT_FAILED', 1]], [['SHORTCUT_TRIGGER_FAILED', keys.length]], []
  ])
  assert.deepEqual(requests[2].shortcut_trigger_events.map(e => e.feature_key), keys)
})

test('断网跨版本补传，磁盘重新脱敏，拒绝伪造、跨类型或跨批回执，部分确认后保持原 ID', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shortcut-events-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateStore = new OnboardingTelemetryStateStore({ userDataPath: dir })
  const { service } = harness({ stateStore, fetchImpl: async () => { throw Error('offline') } })
  for (let i = 0; i < 51; i++) service.recordShortcutTriggerFailure('Ctrl+private', 'target_unavailable')
  await service.flush()
  const disk = JSON.parse(await readFile(stateStore.filePath, 'utf8'))
  assert.doesNotMatch(JSON.stringify(disk), /private/)
  const events = disk.shortcutTriggerEvents
  const ids = events.map(e => e.event_id)
  assert.equal(new Set(ids).size, 51)
  assert.match(ids[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  Object.assign(events[0], { message: 'private', feature_key: 'private' })
  events.push({ ...events[0], reason: 'private' }, { ...events[0], event_id: 'private' })
  await writeFile(stateStore.filePath, JSON.stringify(disk))
  const sanitized = await stateStore.read()
  assert.doesNotMatch(JSON.stringify([...sanitized.shortcutTriggerEvents.values()]), /private/)
  const partial = harness({ stateStore, fetchImpl: async () => ({ ok: true, json: async () => ({
    acceptedGameDetectionEventIds: ids, acceptedShortcutTriggerEventIds: [ids[0], ids[0], ids[50]]
  }) }) }).service
  await partial.flush()
  assert.equal(partial.shortcutTriggerEvents.size, 50)
  assert.equal(partial.shortcutTriggerEvents.has(ids[0]), false)
  const restart = harness({ stateStore, clientVersion: '2.7.0' })
  await restart.service.flush()
  assert.equal(restart.requests.length, 1)
  assert.deepEqual(new Set(restart.requests[0].shortcut_trigger_events.map(e => e.event_id)), new Set(ids.slice(1)))
  assert.ok(restart.requests[0].shortcut_trigger_events.every(e => e.client_version === '2.6.1' && e.occurred_at === timestamp))
  assert.equal((await stateStore.read()).shortcutTriggerEvents.size, 0)
})

test('旧服务端拒绝新增错误或未逐条确认时独立退避，游戏检测和其他错误仍可上传', async () => {
  let now = Date.parse(timestamp)
  const { service, requests } = harness({ now: () => now, detectionProbe: async () => null })
  const send = service.fetch
  service.fetch = async (...args) => {
    const response = await send(...args)
    const payload = requests.at(-1)
    if (payload.shortcut_trigger_events) return { ok: true, json: async () => ({}) }
    return payload.errors.some(e => e.code === 'SHORTCUT_TRIGGER_FAILED') ? { ok: false } : response
  }
  for (let i = 0; i < 101; i++) service.recordShortcutTriggerFailure('end', 'dispatch_failed')
  await service.flush()
  await service.flush()
  assert.equal(requests.length, 2)
  service.recordGameNotDetected()
  service.recordError('SHORTCUT_FAILED')
  await setImmediate()
  await service.flush()
  assert.equal(service.gameDetectionEvents.size, 0)
  assert.equal(service.shortcutTriggerEvents.size, 101)
  assert.deepEqual(service.getDirtyErrors().map(e => e.code), ['SHORTCUT_TRIGGER_FAILED'])
  now += 1800000
  service.fetch = send
  await service.flush()
  assert.deepEqual(requests.slice(-3).map(p => p.shortcut_trigger_events.length), [50, 50, 1])
  assert.ok(requests.every(p => Buffer.byteLength(JSON.stringify(p)) < 32768))
  assert.equal(service.hasPendingData(), false)
})
