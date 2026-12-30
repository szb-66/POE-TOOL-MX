import _m0_test from 'node:test'
import _m0_assert from 'node:assert/strict'
import { EventEmitter as _m0_EventEmitter } from 'node:events'
import { readFileSync as _m0_readFileSync } from 'node:fs'
import { FaustusManager as _m0_FaustusManager, sanitizeFaustusItemEvent as _m0_sanitizeFaustusItemEvent } from '../electron/modules/faustus/manager.js'
import { InternationalDcRateService as _m0_InternationalDcRateService, extractDivineChaosValue as _m0_extractDivineChaosValue, pickDefaultInternationalLeague as _m0_pickDefaultInternationalLeague } from '../electron/modules/faustus/internationalDcRate.js'
import { normalizeFaustusDcRateRequest as _m0_normalizeFaustusDcRateRequest, normalizeFaustusStartRequest as _m0_normalizeFaustusStartRequest } from '../electron/modules/faustus/schema.js'
import { createFaustusRunSnapshot as _m0_createFaustusRunSnapshot } from '../shared/faustusConfig.js'
import _m1_test from 'node:test'
import _m1_assert from 'node:assert/strict'
import { FAUSTUS_CONFIG_VERSION as _m1_FAUSTUS_CONFIG_VERSION, FAUSTUS_CURRENCY as _m1_FAUSTUS_CURRENCY, FAUSTUS_LOG_FILTER_OPTIONS as _m1_FAUSTUS_LOG_FILTER_OPTIONS, FAUSTUS_WITHDRAW_ITEM_TYPES as _m1_FAUSTUS_WITHDRAW_ITEM_TYPES, classifyFaustusItemCategory as _m1_classifyFaustusItemCategory, classifyFaustusLogResult as _m1_classifyFaustusLogResult, createDefaultFaustusConfig as _m1_createDefaultFaustusConfig, filterFaustusLogs as _m1_filterFaustusLogs, formatFaustusReasonCode as _m1_formatFaustusReasonCode, formatFaustusRetainHint as _m1_formatFaustusRetainHint, formatFaustusValidationError as _m1_formatFaustusValidationError, getFaustusWithdrawOverlapHint as _m1_getFaustusWithdrawOverlapHint, isFaustusPriceLower as _m1_isFaustusPriceLower, matchesFaustusWithdrawItemTypes as _m1_matchesFaustusWithdrawItemTypes, normalizeFaustusConfig as _m1_normalizeFaustusConfig, planFaustusReprice as _m1_planFaustusReprice, sortFaustusBands as _m1_sortFaustusBands, summarizeFaustusLogs as _m1_summarizeFaustusLogs, validateFaustusConfig as _m1_validateFaustusConfig } from '../shared/faustusPricing.js'
import { FAUSTUS_CONFIG_STORAGE_KEY as _m1_FAUSTUS_CONFIG_STORAGE_KEY, createFaustusConfigRepository as _m1_createFaustusConfigRepository, createFaustusRunSnapshot as _m1_createFaustusRunSnapshot } from '../shared/faustusConfig.js'
import _m2_test from 'node:test'
import _m2_assert from 'node:assert/strict'
import { deriveInventoryGridFromRegion as _m2_deriveInventoryGridFromRegion } from '../shared/inventorySettings.js'
import _m3_test from 'node:test'
import _m3_assert from 'node:assert/strict'
import { readFileSync as _m3_readFileSync } from 'node:fs'
import { AutomationLock as _m3_AutomationLock } from '../electron/modules/automation/lock.js'
import _m4_test from 'node:test'
import _m4_assert from 'node:assert/strict'
import { mkdtemp as _m4_mkdtemp, writeFile as _m4_writeFile, rm as _m4_rm } from 'node:fs/promises'
import { tmpdir as _m4_tmpdir } from 'node:os'
import _m4_path from 'node:path'
import { createHash as _m4_createHash } from 'node:crypto'
import _m5_test from 'node:test'
import _m5_assert from 'node:assert/strict'
import { readFileSync as _m5_readFileSync } from 'node:fs'
import { formatJunfengButtonLabel as _m5_formatJunfengButtonLabel, normalizeJunfengProgress as _m5_normalizeJunfengProgress } from '../electron/modules/junfeng/progress.js'
import _m6_test from 'node:test'
import _m6_assert from 'node:assert/strict'
import { readFileSync as _m6_readFileSync } from 'node:fs'
import _m7_test from 'node:test'
import _m7_assert from 'node:assert/strict'
import { VENDOR_GROUPS as _m7_VENDOR_GROUPS } from '../src/domains/regex/vendorData.js'
import { localizeVendorGroups as _m7_localizeVendorGroups } from '../src/domains/regex/vendorLanguage.js'
import { buildVendorTokens as _m7_buildVendorTokens, generateVendorRegex as _m7_generateVendorRegex } from '../src/domains/regex/vendorRegex.js'
import { createDefaultVendorConfig as _m7_createDefaultVendorConfig } from '../src/domains/regex/vendorConfig.js'
import _m8_test from 'node:test'
import _m8_assert from 'node:assert/strict'
import { ChaosRecipeService as _m8_ChaosRecipeService } from '../electron/modules/chaosRecipe/service.js'
import _m9_test from 'node:test'
import _m9_assert from 'node:assert/strict'
import { buildVendorTokens as _m9_buildVendorTokens, generateVendorRegex as _m9_generateVendorRegex, REGEX_LENGTH_LIMIT as _m9_REGEX_LENGTH_LIMIT } from '../src/domains/regex/vendorRegex.js'
import { cleanVendorConfig as _m9_cleanVendorConfig, createDefaultVendorConfig as _m9_createDefaultVendorConfig, migrateLegacyVendorConfig as _m9_migrateLegacyVendorConfig } from '../src/domains/regex/vendorConfig.js'
import { VENDOR_GROUPS as _m9_VENDOR_GROUPS, VENDOR_REGEX_CORPUS as _m9_VENDOR_REGEX_CORPUS } from '../src/domains/regex/vendorData.js'
import { expressionMatches as _m9_expressionMatches, hasMinimumHanFragment as _m9_hasMinimumHanFragment } from '../src/domains/regex/compactExpression.js'

// === Merged from faustusElectron.test.js ===
await (async () => {
  const test = _m0_test
  const assert = _m0_assert
  const EventEmitter = _m0_EventEmitter
  const readFileSync = _m0_readFileSync
  const FaustusManager = _m0_FaustusManager
  const sanitizeFaustusItemEvent = _m0_sanitizeFaustusItemEvent
  const normalizeFaustusStartRequest = _m0_normalizeFaustusStartRequest
  const createFaustusRunSnapshot = _m0_createFaustusRunSnapshot
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const validConfig = () => ({
  version: 1,
  chaosPerDivine: '200',
  bands: [{ id: 'all', start: '1', end: '', rangeCurrency: 'chaos', discountPercent: '10', outputCurrency: 'chaos' }],
  gridCalibration: { left: 10, top: 20, right: 1210, bottom: 1220, displayId: 'display-1', scaleFactor: 1 }
})

function childProcess() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = signal => {
    child.killed = true
    child.signalCode = signal
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0, signal))
    return true
  }
  return child
}

const createActivation = (overrides = {}) => ({
  activateGame: async () => ({ success: true, code: 'game-activated' }),
  activateMain: async () => ({ success: true, code: 'main-activated' }),
  ...overrides
})

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function startupFixture(overrides = {}) {
  const events = [], children = [], locks = [], feedback = []
  const visible = []
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    fileSystem: { existsSync: () => true, mkdirSync() {}, writeFileSync() {}, rmSync() {} },
    scriptPath: () => 'fixed-faustus.py',
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: {
      acquire: () => { locks.push('acquire'); return { success: true } },
      release: () => locks.push('release')
    },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, event) => events.push(event) } }),
    processFactory: runtime => { const child = childProcess(); children.push({ child, runtime }); return child },
    loadingFeedback: {
      begin: () => { const token = `token-${feedback.length}`; feedback.push(['begin', token]); return token },
      finish: token => feedback.push(['finish', token]),
      handoff: token => feedback.push(['handoff', token]),
      update() {}
    },
    resolveDisplayBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    feedbackOverlay: {
      showRunning: (_state, { onVisible }) => { visible.push(onVisible); return `session-${visible.length}` },
      updateProgress: (_id, state) => feedback.push(['progress', state]),
      hide() {}
    },
    ...overrides
  })
  return { manager, events, children, locks, feedback, visible }
}

test('慢依赖检测期间立即反馈、拒绝重入，停止后不启动旧任务', async () => {
  const pending = deferred()
  const f = startupFixture({ python: { resolvePythonRuntimeAsync: () => pending.promise } })
  const start = f.manager.start({ config: validConfig() })
  assert.equal(f.manager.getStatus().status, 'preparing')
  assert.equal(f.events[0].state.stage, 'preparing')
  assert.equal(f.feedback[0][0], 'begin')
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(f.manager.start({ config: validConfig() }), /正在运行/)
  assert.equal(f.children.length, 0)
  f.manager.stop('shortcut')
  pending.resolve({ ready: true, path: 'python.exe' })
  assert.equal((await start).status, 'stopped')
  assert.equal(f.children.length, 0)
  assert.deepEqual(f.locks, ['acquire', 'release'])
})

test('旧准备请求迟到失败不清理新运行，运行时只解析一次', async () => {
  const pending = deferred()
  let calls = 0
  const f = startupFixture({ python: {
    resolvePythonRuntimeAsync: () => ++calls === 1 ? pending.promise : Promise.resolve({ ready: true, path: 'resolved.exe' })
  } })
  const old = f.manager.start({ config: validConfig() })
  f.manager.stop('shortcut')
  await f.manager.start({ config: validConfig() })
  pending.reject(new Error('old runtime failure'))
  await old
  assert.equal(calls, 2)
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].runtime.pythonPath, 'resolved.exe')
  assert.equal(f.manager.getStatus().status, 'running')
  assert.deepEqual(f.locks, ['acquire', 'release', 'acquire'])
  f.manager.stop()
})

test('游戏激活等待中停止后不启动，旧浮窗可见回调不结束新准备', async () => {
  const activation = deferred(), runtime = deferred()
  let calls = 0
  const f = startupFixture({
    python: { resolvePythonRuntimeAsync: () => ++calls === 3 ? runtime.promise : Promise.resolve({ ready: true, path: 'python.exe' }) },
    windowActivation: createActivation({ activateGame: () => calls === 1 ? activation.promise : Promise.resolve({ success: true }) })
  })
  const old = f.manager.start({ config: validConfig() })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.manager.getStatus().stage, 'activating')
  f.manager.stop('shortcut')
  activation.resolve({ success: true })
  await old
  assert.equal(f.children.length, 0)
  await f.manager.start({ config: validConfig() })
  const oldVisible = f.visible[0]
  f.manager.stop()
  const next = f.manager.start({ config: validConfig() })
  oldVisible()
  assert.equal(f.feedback.filter(([kind]) => kind === 'handoff').length, 0)
  f.manager.stop()
  runtime.resolve({ ready: true, path: 'python.exe' })
  await next
})

test('阶段事件同步到页面和浮窗，失败清理准备反馈与锁', async () => {
  const f = startupFixture()
  await f.manager.start({ config: validConfig() })
  const child = f.children[0].child
  child.stdout.emit('data', 'EVENT {"event":"stage","stage":"submitting"}\n')
  assert.equal(f.manager.getStatus().stage, 'submitting')
  assert.equal(f.feedback.at(-1)[1].label, '正在确认提交结果')
  child.stdout.emit('data', 'EVENT {"event":"stage","stage":"untrusted"}\n')
  assert.equal(f.manager.getStatus().stage, 'submitting')
  f.manager.stop()
  assert.equal(f.manager.getStatus().stage, '')
  const failed = startupFixture({ python: { resolvePythonRuntimeAsync: async () => { throw new Error('runtime failed') } } })
  await assert.rejects(failed.manager.start({ config: validConfig() }), /runtime failed/)
  assert.deepEqual(failed.locks, ['acquire', 'release'])
  assert.equal(failed.feedback.at(-1)[0], 'finish')
  assert.equal(failed.events.at(-1).state.reasonCode, 'start_failed')
  assert.equal(failed.children.length, 0)
})

test('浮士德 preload 与 IPC 只暴露固定操作且每个处理器校验主窗口 sender', () => {
  const preload = source('electron/preload.cjs')
  const ipc = source('electron/modules/ipc/faustus.js')
  const api = source('src/api/electron.js')
  const schema = source('electron/modules/faustus/schema.js')
  const manager = source('electron/modules/faustus/manager.js')
  const index = source('electron/modules/ipc/index.js')
  for (const token of [
    'faustus-status', 'faustus-grid-pick', 'faustus-start', 'faustus-stop', 'faustus-dc-rate', 'faustus-event',
    'faustus-batch-list-status', 'faustus-batch-list-scan', 'faustus-batch-list-stop-scan',
    'faustus-batch-list-price-check', 'faustus-batch-list-start', 'faustus-batch-list-stop'
  ]) assert.match(`${preload}\n${ipc}`, new RegExp(token))
  assert.doesNotMatch(`${preload}\n${ipc}\n${api}\n${schema}\n${manager}`, /faustus-price-window-test|testFaustusPriceWindow|testPriceWindow|priceRecognitionCalibrationKey|normalizeFaustusPriceWindowTestRequest/)
  assert.match(ipc, /assertMainWindowSender\(event, getMainWindow\)/)
  assert.equal((ipc.match(/ipcMain\.handle\([^\n]+invoke\(getMainWindow/g) || []).length, 11)
  assert.match(index, /registerFaustusHandlers\(faustus, window, getMainWindow\)/)
  assert.match(index, /registerFaustusOverlayHandlers\(faustus, faustusOverlay,/)
  assert.doesNotMatch(preload, /faustus.*(?:scriptPath|permission|mouse|keyboard)/i)
  const main = `${source('electron/bootstrap/createServices.js')}\n${source('electron/bootstrap/registerAllIpc.js')}\n${source('electron/bootstrap/lifecycle.js')}`
  const emergency = source('electron/modules/ipc/emergencyStop.js')
  assert.match(main, /new FaustusManager\(/)
  assert.match(main, /faustus:\s*services\.faustusManager/)
  assert.match(main, /faustusManager\?\.cleanup\(\)/)
  assert.match(emergency, /id:\s*'faustus'[\s\S]*?isAnyTaskActive/)
})

test('浮士德开始请求拒绝 renderer 注入脚本、权限和通用输入字段', () => {
  assert.deepEqual(normalizeFaustusStartRequest({ config: validConfig() }), { config: createFaustusRunSnapshot(validConfig()) })
  for (const forbidden of [
    { scriptPath: 'other.py' }, { permission: 'user' }, { click: { x: 1, y: 2 } }, { keyboard: ['Enter'] }
  ]) {
    assert.throws(() => normalizeFaustusStartRequest({ config: validConfig(), ...forbidden }), /不支持的浮士德请求字段/)
  }
})

test('manager 取得锁后只启动一个包含预检与输入的固定进程', async () => {
  const modes = []
  const children = []
  const locks = []
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: {
      acquire: owner => { locks.push(['acquire', owner]); return { success: true } },
      release: owner => { locks.push(['release', owner]) }
    },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {} },
    processFactory: ({ mode }) => {
      modes.push(mode)
      const child = childProcess()
      children.push(child)
      return child
    },
    scriptPath: () => 'fixed-faustus.py'
  })

  const state = await manager.start({ config: validConfig() })
  assert.equal(state.status, 'running')
  assert.deepEqual(modes, ['worker'])
  assert.deepEqual(locks, [['acquire', '浮士德市集改价']])
  await assert.rejects(() => manager.start({ config: validConfig() }), /正在运行/)
  assert.equal(children.filter(child => !child.killed).length, 1, '只能保留一个输入进程')
  manager.stop('user')
  manager.stop('user')
  assert.equal(children[0].killed, true)
  assert.deepEqual(locks.at(-1), ['release', '浮士德市集改价'])
})

test('整页改价正常完成后恢复并聚焦助手窗口', async () => {
  const actions = []
  const runChild = childProcess()
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation({
      activateMain: async () => {
        actions.push('restore', 'show', 'focus')
        return { success: true, code: 'main-activated' }
      }
    }),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {}, rmSync: () => {} },
    getMainWindow: () => ({
      isDestroyed: () => false,
      isMinimized: () => true,
      restore: () => actions.push('restore'),
      show: () => actions.push('show'),
      focus: () => actions.push('focus'),
      webContents: { isDestroyed: () => false, send: () => {} }
    }),
    processFactory: () => runChild,
    scriptPath: () => 'fixed-faustus.py'
  })

  await manager.start({ config: validConfig() })
  runChild.stdout.emit('data', 'EVENT {"event":"completed","processed":3,"total":3}\n')
  assert.equal(manager.getStatus().status, 'completed')
  assert.deepEqual(actions, ['restore', 'show', 'focus'])
})

test('manager 在配置、DPI 或 OCR 依赖失败时不创建进程和输入', async () => {
  let spawned = 0
  const make = overrides => new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {} },
    processFactory: () => { spawned += 1; return childProcess() },
    scriptPath: () => 'fixed-faustus.py',
    ...overrides
  })

  await assert.rejects(() => make({ python: { resolvePythonRuntimeAsync: async () => ({ ready: false, path: null }) } }).start({ config: validConfig() }), /OCR/)
  await assert.rejects(() => make().start({ config: { ...validConfig(), gridCalibration: null } }), /校准/)
  await assert.rejects(() => make().start({ config: { ...validConfig(), gridCalibration: { ...validConfig().gridCalibration, scaleFactor: 0 } } }), /DPI/)
  assert.equal(spawned, 0)
})

test('游戏激活失败时释放浮士德锁且不写配置、不创建进程', async () => {
  let spawned = 0
  let written = 0
  let released = 0
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation({ activateGame: async () => ({ success: false, code: 'focus-refused' }) }),
    automationLock: { acquire: () => ({ success: true }), release: () => { released += 1 } },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => { written += 1 } },
    processFactory: () => { spawned += 1; return childProcess() },
    scriptPath: () => 'fixed-faustus.py'
  })
  await assert.rejects(() => manager.start({ config: validConfig() }), /focus-refused/)
  assert.equal(spawned, 0)
  assert.equal(written, 0)
  assert.equal(released, 1)
})

test('浮士德准备反馈持续到专用识别浮层真实显示后再交接', async () => {
  const feedbackEvents = []
  let onVisible = null
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation({
      activateGame: async () => { feedbackEvents.push('activate'); return { success: true, code: 'game-activated' } }
    }),
    loadingFeedback: {
      begin: () => { feedbackEvents.push('begin'); return 'faustus-loading' },
      finish: () => feedbackEvents.push('finish'),
      handoff: () => feedbackEvents.push('handoff')
    },
    feedbackOverlay: {
      showRunning: (_snapshot, options) => { onVisible = options?.onVisible; return 1 },
      hide: () => {}
    },
    resolveDisplayBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {}, rmSync: () => {} },
    processFactory: () => childProcess(),
    scriptPath: () => 'fixed-faustus.py'
  })

  await manager.start({ config: validConfig() })
  assert.deepEqual(feedbackEvents, ['begin', 'activate'])
  assert.equal(typeof onVisible, 'function')
  onVisible()
  assert.deepEqual(feedbackEvents, ['begin', 'activate', 'handoff'])
  manager.stop('user')
})

test('manager 只从固定资源注入通用格子模型和冻结占位且不接受 renderer 路径', async () => {
  let written = null
  const child = childProcess()
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: (_path, value) => { written = JSON.parse(value) }, rmSync: () => {} },
    processFactory: () => child,
    scriptPath: () => 'fixed-faustus.py'
  })
  await manager.start({ config: { ...validConfig(), occupancyModel: { weightsPath: 'renderer-injected.npz' } } })
  assert.match(written.weights_path, /src[\\/]assets[\\/]models[\\/]slot-highlight[\\/]weights\.npz$/)
  assert.equal(written.item_footprints.schemaVersion, 1)
  assert.ok(Object.keys(written.item_footprints.items).length > 0)
  assert.doesNotMatch(JSON.stringify(written), /renderer-injected/)
  assert.equal(Object.hasOwn(written, 'emptyConfidenceThreshold'), false)
  manager.stop('user')
})

test('manager 仅转发字段白名单并在前台丢失、紧急停止和清理时释放输入', async () => {
  const sent = []
  const listeners = []
  const runChild = childProcess()
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    subscribeForeground: listener => { listeners.push(listener); return () => listeners.splice(0) },
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {} },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    processFactory: () => runChild,
    scriptPath: () => 'fixed-faustus.py'
  })
  await manager.start({ config: validConfig() })
  runChild.stdout.emit('data', 'EVENT {"event":"item","itemName":"短名","grid":"2,3","oldPrice":100,"oldCurrency":"chaos","newPrice":90,"newCurrency":"chaos","reasonCode":"repriced","clipboard":"secret","fingerprint":"secret"}\n')
  const item = sent.find(([, payload]) => payload?.type === 'item')?.[1]?.item
  assert.deepEqual(item, { itemName: '短名', grid: '2,3', oldPrice: 100, oldCurrency: 'chaos', newPrice: 90, newCurrency: 'chaos', reasonCode: 'repriced' })
  listeners[0]({ available: true, gameForeground: false })
  assert.equal(manager.getStatus().status, 'stopped')
  assert.equal(runChild.killed, true)
  manager.cleanup()
  assert.equal(listeners.length, 0)
})

test('manager 对脚本成功、跳过与终止事件只转发稳定原因码和脱敏字段', async () => {
  const sanitized = sanitizeFaustusItemEvent({
    itemName: 'Authorization: Bearer-secret C:\\Users\\A\\private',
    grid: '1,1', oldPrice: 100, oldCurrency: 'chaos', newPrice: 90, newCurrency: 'chaos',
    reasonCode: 'repriced', clipboard: '完整物品', fingerprint: 'sha256', cookie: 'secret'
  })
  assert.equal(Object.keys(sanitized).sort().join(','), 'grid,itemName,newCurrency,newPrice,oldCurrency,oldPrice,reasonCode')
  assert.doesNotMatch(JSON.stringify(sanitized), /Bearer-secret|Users|完整物品|sha256|cookie/i)
  assert.equal(sanitizeFaustusItemEvent({ reasonCode: 'Authorization' }).reasonCode, 'unknown')
  assert.equal(sanitizeFaustusItemEvent({ reasonCode: 'withdrawn', oldPrice: 10, oldCurrency: 'chaos' }).reasonCode, 'withdrawn')
  assert.equal(sanitizeFaustusItemEvent({ reasonCode: 'withdraw_inventory_full', oldPrice: 10, oldCurrency: 'chaos' }).reasonCode, 'withdraw_inventory_full')
  assert.equal(sanitizeFaustusItemEvent({ reasonCode: 'withdraw_type_unmatched' }).reasonCode, 'withdraw_type_unmatched')
  const viewSource = source('src/domains/faustus/FaustusView.vue')
  assert.match(viewSource, /低价自动取出物品类型/)
  assert.match(viewSource, /结果日志筛选/)
  assert.match(viewSource, /filterFaustusLogs/)

  const sent = []
  const removed = []
  const runChild = childProcess()
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {}, rmSync: path => removed.push(path) },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    processFactory: () => runChild,
    scriptPath: () => 'fixed-faustus.py'
  })
  await manager.start({ config: validConfig() })
  runChild.stdout.emit('data', 'EVENT {"event":"progress","processed":1,"total":144}\n')
  runChild.stdout.emit('data', 'EVENT {"event":"item","itemName":"测试","grid":"1,1","reasonCode":"no_matching_band"}\n')
  runChild.stdout.emit('data', 'EVENT {"event":"aborted","reasonCode":"game_not_foreground","clipboard":"secret"}\n')
  assert.equal(manager.getStatus().status, 'stopped')
  assert.equal(manager.getStatus().reasonCode, 'game_not_foreground')
  assert.equal(manager.getStatus().processed, 1)
  assert.equal(sent.some(([, payload]) => payload?.item?.reasonCode === 'no_matching_band'), true)
  assert.equal(removed.length >= 1, true, '运行配置应在结束后清理')
})

test('常驻 worker 正常完成后可复用，空闲超时与紧急停止时立即销毁', async () => {
  const spawned = []
  const makeWorkerChild = () => {
    const child = childProcess()
    child.sentCommands = []
    child.stdin = {
      write: data => { child.sentCommands.push(JSON.parse(String(data).trim())); return true },
      end: () => {}
    }
    return child
  }
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    windowActivation: createActivation(),
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    fileSystem: { existsSync: () => true, mkdirSync: () => {}, writeFileSync: () => {}, rmSync: () => {} },
    processFactory: () => { const child = makeWorkerChild(); spawned.push(child); return child },
    scriptPath: () => 'fixed-faustus.py',
    workerIdleTimeoutMs: 40
  })

  await manager.start({ config: validConfig() })
  assert.equal(spawned.length, 1)
  const firstWorker = spawned[0]
  firstWorker.stdout.emit('data', 'EVENT {"event":"worker-ready"}\n')
  assert.equal(firstWorker.sentCommands.length, 1)
  assert.equal(firstWorker.sentCommands[0].cmd, 'run')
  firstWorker.stdout.emit('data', 'EVENT {"event":"completed","processed":1,"total":1}\n')
  assert.equal(firstWorker.killed, false, '正常完成后空闲期应保留常驻 worker')

  // 空闲期内再次启动应直接复用同一进程。
  await manager.start({ config: validConfig() })
  assert.equal(spawned.length, 1)
  assert.equal(firstWorker.sentCommands.length, 2)
  firstWorker.stdout.emit('data', 'EVENT {"event":"completed","processed":2,"total":2}\n')

  // 超过空闲时间后自动发送 shutdown 并退出。
  await new Promise(resolve => setTimeout(resolve, 70))
  assert.equal(firstWorker.sentCommands.at(-1).cmd, 'shutdown')
  assert.equal(firstWorker.killed, true)

  // 再次启动新建进程，但遇到紧急停止时立即销毁。
  await manager.start({ config: validConfig() })
  assert.equal(spawned.length, 2)
  spawned[1].stdout.emit('data', 'EVENT {"event":"worker-ready"}\n')
  manager.stop('shortcut')
  assert.equal(spawned[1].killed, true)
})

test('国际服 poe.ninja D/C 比例服务支持新旧响应格式、缓存与国服隔离', async () => {
  assert.equal(_m0_pickDefaultInternationalLeague([{ id: 'Mirage' }, { id: 'Standard' }]), 'Mirage')
  assert.equal(_m0_pickDefaultInternationalLeague([{ id: 'Hardcore' }, { id: 'Standard' }]), 'Hardcore')
  assert.equal(_m0_extractDivineChaosValue({ lines: [{ currencyTypeName: 'Divine Orb', chaosEquivalent: 184.6 }] }), 184.6)
  assert.equal(_m0_extractDivineChaosValue({
    core: { primary: 'chaos' },
    items: [{ id: 'divine', name: 'Divine Orb' }],
    lines: [{ id: 'divine', primaryValue: 172.2 }]
  }), 172.2)
  assert.equal(_m0_extractDivineChaosValue({
    core: { primary: 'divine' },
    items: [{ id: 'chaos', name: 'Chaos Orb' }],
    lines: [{ id: 'chaos', primaryValue: 0.005 }]
  }), 200)

  let now = 1_000_000
  const calls = []
  const service = new _m0_InternationalDcRateService({
    now: () => now,
    fetchImpl: async url => {
      calls.push(url)
      if (url.includes('/leagues')) {
        return { ok: true, json: async () => [{ id: 'Mirage', name: 'Mirage' }, { id: 'Standard', name: 'Standard' }] }
      }
      return {
        ok: true,
        json: async () => ({
          core: { primary: 'chaos' },
          items: [{ id: 'divine', name: 'Divine Orb' }],
          lines: [{ id: 'divine', primaryValue: 184.6 }]
        })
      }
    }
  })

  const first = await service.fetchRate()
  assert.equal(first.league, 'Mirage')
  assert.equal(first.chaosPerDivine, 185)
  assert.equal(first.fromCache, false)
  assert.equal(calls.length, 2)

  // 5 分钟内命中缓存不重复请求。
  now += 60_000
  const second = await service.fetchRate({ league: 'Mirage' })
  assert.equal(second.fromCache, true)
  assert.equal(second.chaosPerDivine, 185)
  assert.equal(calls.length, 2)

  // 强制刷新超过 15 秒防抖后重新请求。
  const third = await service.fetchRate({ league: 'Mirage', force: true })
  assert.equal(third.fromCache, false)
  assert.equal(calls.length, 3)

  // 非法赛季名与未知字段被拒绝。
  await assert.rejects(() => service.fetchRate({ league: '../bad' }), /赛季名称格式无效/)
  assert.throws(() => _m0_normalizeFaustusDcRateRequest({ league: 'Mirage', scriptPath: 'x' }), /不支持的浮士德请求字段/)

  // 未注入 dcRateService 的 manager 拒绝自动获取比例。
  const cnManager = new FaustusManager({ server: { id: 'cn' } })
  await assert.rejects(() => cnManager.fetchInternationalDcRate(), /未初始化/)
})
})()

// === Merged from faustusPricing.test.js ===
await (async () => {
  const test = _m1_test
  const assert = _m1_assert
  const FAUSTUS_CONFIG_VERSION = _m1_FAUSTUS_CONFIG_VERSION
  const FAUSTUS_CURRENCY = _m1_FAUSTUS_CURRENCY
  const FAUSTUS_LOG_FILTER_OPTIONS = _m1_FAUSTUS_LOG_FILTER_OPTIONS
  const FAUSTUS_WITHDRAW_ITEM_TYPES = _m1_FAUSTUS_WITHDRAW_ITEM_TYPES
  const classifyFaustusItemCategory = _m1_classifyFaustusItemCategory
  const classifyFaustusLogResult = _m1_classifyFaustusLogResult
  const createDefaultFaustusConfig = _m1_createDefaultFaustusConfig
  const filterFaustusLogs = _m1_filterFaustusLogs
  const formatFaustusReasonCode = _m1_formatFaustusReasonCode
  const formatFaustusRetainHint = _m1_formatFaustusRetainHint
  const formatFaustusValidationError = _m1_formatFaustusValidationError
  const getFaustusWithdrawOverlapHint = _m1_getFaustusWithdrawOverlapHint
  const isFaustusPriceLower = _m1_isFaustusPriceLower
  const matchesFaustusWithdrawItemTypes = _m1_matchesFaustusWithdrawItemTypes
  const normalizeFaustusConfig = _m1_normalizeFaustusConfig
  const planFaustusReprice = _m1_planFaustusReprice
  const sortFaustusBands = _m1_sortFaustusBands
  const summarizeFaustusLogs = _m1_summarizeFaustusLogs
  const validateFaustusConfig = _m1_validateFaustusConfig
  const FAUSTUS_CONFIG_STORAGE_KEY = _m1_FAUSTUS_CONFIG_STORAGE_KEY
  const createFaustusConfigRepository = _m1_createFaustusConfigRepository
  const createFaustusRunSnapshot = _m1_createFaustusRunSnapshot
const band = (overrides = {}) => ({
  id: 'band-1',
  start: '1',
  rangeCurrency: FAUSTUS_CURRENCY.chaos,
  retainPercent: '90',
  outputCurrency: FAUSTUS_CURRENCY.chaos,
  ...overrides
})

const config = (overrides = {}) => ({
  version: FAUSTUS_CONFIG_VERSION,
  chaosPerDivine: '200',
  autoWithdraw: { enabled: false, threshold: '', currency: FAUSTUS_CURRENCY.chaos },
  maxPrice: { value: '', currency: FAUSTUS_CURRENCY.divine },
  bands: [band()],
  gridCalibration: null,
  ...overrides
})

test('浮士德连续分段跨单位自动无缝衔接、下限包含上限不包含且末段支持封顶', () => {
  const value = config({
    chaosPerDivine: '187',
    bands: [
      band({ id: 'mid', start: '1', rangeCurrency: 'divine', retainPercent: '85', outputCurrency: 'divine' }),
      band({ id: 'low', start: '10', rangeCurrency: 'chaos', retainPercent: '80', outputCurrency: 'chaos' }),
      band({ id: 'high', start: '5', rangeCurrency: 'divine', retainPercent: '90', outputCurrency: 'divine' })
    ],
    maxPrice: { value: '20', currency: 'divine' }
  })
  const checked = validateFaustusConfig(value)
  assert.equal(checked.valid, true)
  assert.deepEqual(checked.config.bands.map(item => item.id), ['low', 'mid', 'high'])
  assert.equal(planFaustusReprice({ oldPrice: 186, oldCurrency: 'chaos', config: value }).bandId, 'low')
  assert.equal(planFaustusReprice({ oldPrice: 187, oldCurrency: 'chaos', config: value }).bandId, 'mid')
  assert.equal(planFaustusReprice({ oldPrice: 1, oldCurrency: 'divine', config: value }).bandId, 'mid')
  assert.equal(planFaustusReprice({ oldPrice: 5, oldCurrency: 'divine', config: value }).bandId, 'high')
  assert.equal(planFaustusReprice({ oldPrice: 20, oldCurrency: 'divine', config: value }).reasonCode, 'no_matching_band')

  // D:C 比例波动到 205 时仍自动无缝衔接，不报错不空洞
  const shifted = { ...value, chaosPerDivine: '205' }
  assert.equal(validateFaustusConfig(shifted).valid, true)
  assert.equal(planFaustusReprice({ oldPrice: 204, oldCurrency: 'chaos', config: shifted }).bandId, 'low')
  assert.equal(planFaustusReprice({ oldPrice: 205, oldCurrency: 'chaos', config: shifted }).bandId, 'mid')
})

test('浮士德低价自动取出采用旧价小于等于阈值、优先于分段并支持纯清仓模式', () => {
  const mixed = config({
    chaosPerDivine: '200',
    autoWithdraw: { enabled: true, threshold: '10', currency: 'chaos' },
    bands: [band({ id: 'low', start: '10', rangeCurrency: 'chaos', retainPercent: '75', outputCurrency: 'chaos' })]
  })
  assert.equal(validateFaustusConfig(mixed).valid, true)
  assert.match(getFaustusWithdrawOverlapHint(mixed), /优先于价格分段/)
  // 旧价 == 10C 优先取出
  const equalPlan = planFaustusReprice({ oldPrice: 10, oldCurrency: 'chaos', config: mixed })
  assert.deepEqual({ action: equalPlan.action, reasonCode: equalPlan.reasonCode }, { action: 'withdraw', reasonCode: 'withdrawn' })
  // 旧价 == 12C > 10C，即便折后 9C < 10C，本轮仍按旧价规则先改价
  const abovePlan = planFaustusReprice({ oldPrice: 12, oldCurrency: 'chaos', config: mixed })
  assert.deepEqual({ action: abovePlan.action, newPrice: abovePlan.newPrice, reasonCode: abovePlan.reasonCode }, { action: 'reprice', newPrice: 9, reasonCode: 'repriced' })

  // 跨单位阈值（0.5 神圣石 = 100 混沌石）且支持空分段纯清仓
  const withdrawOnly = config({
    chaosPerDivine: '200',
    autoWithdraw: { enabled: true, threshold: '0.5', currency: 'divine' },
    bands: []
  })
  assert.equal(validateFaustusConfig(withdrawOnly).valid, true)
  assert.equal(planFaustusReprice({ oldPrice: 100, oldCurrency: 'chaos', config: withdrawOnly }).action, 'withdraw')
  assert.equal(planFaustusReprice({ oldPrice: 101, oldCurrency: 'chaos', config: withdrawOnly }).reasonCode, 'no_matching_band')
})

test('浮士德分段校验拒绝重复起始价、非法封顶、空规则与非法取出阈值', () => {
  const duplicate = config({
    bands: [
      band({ id: 'chaos', start: '200', rangeCurrency: 'chaos' }),
      band({ id: 'divine', start: '1', rangeCurrency: 'divine' })
    ]
  })
  const dupResult = validateFaustusConfig(duplicate)
  assert.equal(dupResult.valid, false)
  const dupErr = dupResult.errors.find(item => item.code === 'duplicate_band_start')
  assert.ok(dupErr)
  assert.equal(formatFaustusValidationError(dupErr, duplicate), '第 1 段与第 2 段换算后的起始价相同，请调整其中一个起始价')

  const badMaxRange = config({
    bands: [band({ id: 'last', start: '5', rangeCurrency: 'divine' })],
    maxPrice: { value: '5', currency: 'divine' }
  })
  assert.ok(validateFaustusConfig(badMaxRange).errors.some(item => item.code === 'invalid_max_price_range'))
  assert.ok(validateFaustusConfig(config({ maxPrice: { value: '0', currency: 'divine' } })).errors.some(item => item.code === 'invalid_max_price'))
  assert.ok(validateFaustusConfig(config({ bands: [] })).errors.some(item => item.code === 'missing_rules'))
  assert.ok(validateFaustusConfig(config({ autoWithdraw: { enabled: true, threshold: '0', currency: 'chaos' } })).errors.some(item => item.code === 'invalid_withdraw_threshold'))
  assert.ok(validateFaustusConfig(config({ autoWithdraw: { enabled: true, threshold: '10', currency: 'exalted' } })).errors.some(item => item.code === 'unsupported_withdraw_currency'))
})

test('浮士德配置校验与运行原因显示明确中文提示', () => {
  assert.equal(formatFaustusReasonCode('withdrawn'), '低价已取出到背包')
  assert.equal(formatFaustusReasonCode('withdraw_inventory_full'), '背包空间不足，未取出')
  assert.equal(formatFaustusReasonCode('no_matching_band'), '当前价格没有匹配的价格分段')
  assert.equal(formatFaustusReasonCode('item_footprint_unknown'), '无法确定物品占位，已安全跳过')
  assert.equal(formatFaustusReasonCode('item_footprint_ambiguous'), '物品占位与视觉格子不一致，已安全跳过')
  assert.equal(formatFaustusReasonCode('price_window_anchor_missing'), '价格窗口未打开，物品可能处于锁定期，已跳过')
  assert.equal(formatFaustusReasonCode('page_anchor_missing'), '未检测到浮士德市集页面，请确认游戏已打开商人商店页并重新校准网格')
  assert.equal(formatFaustusReasonCode('occupancy_model_validation_failed'), '格子识别模型加载失败，请检查应用运行环境')
  assert.equal(formatFaustusReasonCode('input_privilege_mismatch'), '游戏以管理员权限运行，无法发送输入，请批准管理员授权后重试')
  assert.equal(formatFaustusRetainHint('80'), '打 8 折，例：100 → 80')
  assert.equal(formatFaustusRetainHint('85'), '打 8.5 折，例：100 → 85')
  assert.equal(formatFaustusRetainHint('100'), '')
})

test('浮士德配置拒绝非法比例、保留比例、零边界和不支持单位', () => {
  assert.ok(validateFaustusConfig(config({ chaosPerDivine: '0' })).errors.some(item => item.code === 'invalid_ratio'))
  assert.ok(validateFaustusConfig(config({ bands: [band({ retainPercent: '0' })] })).errors.some(item => item.code === 'invalid_retain_percent'))
  assert.ok(validateFaustusConfig(config({ bands: [band({ retainPercent: '100' })] })).errors.some(item => item.code === 'invalid_retain_percent'))
  assert.ok(validateFaustusConfig(config({ bands: [band({ start: '0' })] })).errors.some(item => item.code === 'invalid_band_start'))
  assert.ok(validateFaustusConfig(config({ bands: [band({ outputCurrency: 'exalted' })] })).errors.some(item => item.code === 'unsupported_currency'))
})

test('同单位和跨单位按原价保留比例精确换算并向下取整', () => {
  const same = planFaustusReprice({ oldPrice: 101, oldCurrency: 'chaos', config: config({ bands: [band({ retainPercent: '90' })] }) })
  assert.deepEqual({ price: same.newPrice, currency: same.newCurrency, reason: same.reasonCode }, { price: 90, currency: 'chaos', reason: 'repriced' })

  const cross = planFaustusReprice({
    oldPrice: 2,
    oldCurrency: 'divine',
    config: config({ bands: [band({ start: '1', rangeCurrency: 'divine', retainPercent: '90', outputCurrency: 'chaos' })] })
  })
  assert.deepEqual({ price: cross.newPrice, currency: cross.newCurrency }, { price: 360, currency: 'chaos' })
})

test('无匹配、零价、结果不足 1 和折后未真正降低均跳过', () => {
  const value = config({ bands: [band({ start: '10' })], maxPrice: { value: '20', currency: 'chaos' } })
  assert.equal(planFaustusReprice({ oldPrice: 5, oldCurrency: 'chaos', config: value }).reasonCode, 'no_matching_band')
  assert.equal(planFaustusReprice({ oldPrice: 20, oldCurrency: 'chaos', config: value }).reasonCode, 'no_matching_band')
  assert.equal(planFaustusReprice({ oldPrice: 0, oldCurrency: 'chaos', config: value }).reasonCode, 'invalid_old_price')

  const belowOne = config({ bands: [band({ start: '1', outputCurrency: 'divine', retainPercent: '90' })] })
  assert.equal(planFaustusReprice({ oldPrice: 100, oldCurrency: 'chaos', config: belowOne }).reasonCode, 'result_below_one')

  assert.equal(isFaustusPriceLower({ oldPrice: 1, oldCurrency: 'divine', newPrice: 100, newCurrency: 'chaos', chaosPerDivine: 100 }), false)
  assert.equal(isFaustusPriceLower({ oldPrice: 1, oldCurrency: 'divine', newPrice: 99, newCurrency: 'chaos', chaosPerDivine: 100 }), true)
})

test('旧版 v1 配置无损幂等迁移至 v2 且配置归一化安全清理损坏校准', () => {
  const first = createDefaultFaustusConfig()
  const second = createDefaultFaustusConfig()
  first.bands.push(band())
  assert.equal(second.bands.length, 0)

  const legacyV1 = {
    version: 1,
    chaosPerDivine: 200,
    bands: [
      { id: 'low', start: '10', end: '200', rangeCurrency: 'chaos', discountPercent: '20', outputCurrency: 'chaos' },
      { id: 'high', start: '1', end: '15', rangeCurrency: 'divine', discountPercent: '12.5', outputCurrency: 'divine' }
    ],
    gridCalibration: { left: 10, top: 20, right: 10, bottom: 40 }
  }
  const migratedOnce = normalizeFaustusConfig(legacyV1, { sortBands: true })
  assert.equal(migratedOnce.version, FAUSTUS_CONFIG_VERSION)
  assert.equal(migratedOnce.chaosPerDivine, '200')
  assert.equal(migratedOnce.autoWithdraw.enabled, false)
  assert.equal(migratedOnce.bands[0].retainPercent, '80')
  assert.equal(migratedOnce.bands[1].retainPercent, '87.5')
  assert.deepEqual(migratedOnce.maxPrice, { value: '15', currency: 'divine' })
  assert.equal(migratedOnce.gridCalibration, null)

  // 重复归一化保持幂等，不会再次反向计算 100 - 80
  const migratedTwice = normalizeFaustusConfig(migratedOnce, { sortBands: true })
  assert.deepEqual(migratedTwice, migratedOnce)

  // 未填起始价的新增空白段排在末尾，不干扰已填有效分段升序
  const sorted = sortFaustusBands([
    band({ id: 'b', start: '1', rangeCurrency: 'divine' }),
    band({ id: 'empty', start: '', rangeCurrency: 'chaos' }),
    band({ id: 'a', start: '50', rangeCurrency: 'chaos' })
  ], '200')
  assert.deepEqual(sorted.map(item => item.id), ['a', 'b', 'empty'])
})

test('浮士德配置独立持久化且运行快照不受后续编辑影响', () => {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  }
  const repository = createFaustusConfigRepository(storage)
  const current = config({
    autoWithdraw: {
      enabled: true,
      rules: [{ id: 'w1', threshold: '10', currency: 'chaos', itemTypes: ['armour'] }]
    },
    gridCalibration: { left: 10, top: 20, right: 1210, bottom: 1220, displayId: '1', scaleFactor: 1.5 }
  })
  repository.save(current)
  assert.ok(values.has(FAUSTUS_CONFIG_STORAGE_KEY))
  assert.deepEqual(repository.load(), normalizeFaustusConfig(current, { sortBands: true }))

  const snapshot = createFaustusRunSnapshot(current)
  current.bands[0].retainPercent = '50'
  current.autoWithdraw.rules[0].threshold = '99'
  assert.equal(snapshot.bands[0].retainPercent, '90')
  assert.equal(snapshot.autoWithdraw.rules[0].threshold, '10')
  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(Object.isFrozen(snapshot.bands[0]), true)
  assert.equal(Object.isFrozen(snapshot.autoWithdraw), true)
  assert.equal(Object.isFrozen(snapshot.autoWithdraw.rules), true)
  assert.equal(Object.isFrozen(snapshot.autoWithdraw.rules[0]), true)
  assert.equal(Object.hasOwn(snapshot, 'chaosPerDivineSource'), false)
  assert.equal(Object.hasOwn(snapshot, 'dcRateLeague'), false)

  // 旧配置已有比例时自动迁移为 manual，避免被国际服自动拉取静默覆盖；空值默认为 auto。
  assert.equal(normalizeFaustusConfig({ chaosPerDivine: '180' }).chaosPerDivineSource, 'manual')
  assert.equal(normalizeFaustusConfig({ chaosPerDivine: '' }).chaosPerDivineSource, 'auto')
  assert.equal(normalizeFaustusConfig({ chaosPerDivine: '180', chaosPerDivineSource: 'auto' }).chaosPerDivineSource, 'auto')

  values.set(FAUSTUS_CONFIG_STORAGE_KEY, '{bad json')
  assert.deepEqual(repository.load(), createDefaultFaustusConfig())
})

test('浮士德低价取出支持按物品类型判断并兼容国服国际服类别', () => {
  assert.ok(FAUSTUS_WITHDRAW_ITEM_TYPES.length >= 10)
  assert.equal(classifyFaustusItemCategory('双手剑'), 'weapon')
  assert.equal(classifyFaustusItemCategory('One Hand Swords'), 'weapon')
  assert.equal(classifyFaustusItemCategory('胸甲'), 'armour')
  assert.equal(classifyFaustusItemCategory('身体护甲'), 'armour')
  assert.equal(classifyFaustusItemCategory('靴子'), 'armour')
  assert.equal(classifyFaustusItemCategory('Body Armours'), 'armour')
  assert.equal(classifyFaustusItemCategory('戒指'), 'accessory')
  assert.equal(classifyFaustusItemCategory('Amulets'), 'accessory')
  assert.equal(classifyFaustusItemCategory('星团珠宝'), 'jewel')
  assert.equal(classifyFaustusItemCategory('Abyss Jewels'), 'jewel')
  assert.equal(classifyFaustusItemCategory('功能药剂'), 'flask')
  assert.equal(classifyFaustusItemCategory('Tinctures'), 'flask')
  assert.equal(classifyFaustusItemCategory('技能宝石'), 'gem')
  assert.equal(classifyFaustusItemCategory('Maps (Uber)'), 'map')
  assert.equal(classifyFaustusItemCategory('地图碎片'), 'map_fragment')
  assert.equal(classifyFaustusItemCategory('命运卡'), 'divination_card')
  assert.equal(classifyFaustusItemCategory('可堆叠通货'), 'currency')
  assert.equal(classifyFaustusItemCategory('饰品'), 'heist')
  assert.equal(classifyFaustusItemCategory('Trinkets'), 'heist')
  assert.equal(classifyFaustusItemCategory('先祖秘藏日志'), 'other')
  assert.equal(classifyFaustusItemCategory(''), '')

  assert.equal(matchesFaustusWithdrawItemTypes('戒指', []), true)
  assert.equal(matchesFaustusWithdrawItemTypes('胸甲', ['armour', 'weapon']), true)
  assert.equal(matchesFaustusWithdrawItemTypes('戒指', ['armour', 'weapon']), false)
  assert.equal(matchesFaustusWithdrawItemTypes('', ['armour']), false)

  // 混合模式：旧单条格式自动兼容迁移，命中类型执行取出，未命中类型继续按价格分段改价
  const typedMixed = config({
    chaosPerDivine: '200',
    autoWithdraw: { enabled: true, threshold: '10', currency: 'chaos', itemTypes: ['armour', 'weapon', 'armour'] },
    bands: [band({ id: 'low', start: '5', rangeCurrency: 'chaos', retainPercent: '80', outputCurrency: 'chaos' })]
  })
  const checked = validateFaustusConfig(typedMixed)
  assert.equal(checked.valid, true)
  assert.deepEqual(checked.config.autoWithdraw.rules[0].itemTypes, ['armour', 'weapon'])
  assert.match(getFaustusWithdrawOverlapHint(typedMixed), /仅限：护甲、武器/)
  assert.equal(planFaustusReprice({ oldPrice: 10, oldCurrency: 'chaos', itemCategory: 'Body Armours', config: typedMixed }).action, 'withdraw')
  const ringPlan = planFaustusReprice({ oldPrice: 10, oldCurrency: 'chaos', itemCategory: 'Rings', config: typedMixed })
  assert.deepEqual({ action: ringPlan.action, newPrice: ringPlan.newPrice, reasonCode: ringPlan.reasonCode }, { action: 'reprice', newPrice: 8, reasonCode: 'repriced' })

  // 多策略同时生效：药剂 ≤ 10C 取出、武器/护甲 ≤ 50C 取出，未命中继续走改价分段
  const multiRulesMixed = config({
    chaosPerDivine: '200',
    autoWithdraw: {
      enabled: true,
      rules: [
        { id: 'r-flask', threshold: '10', currency: 'chaos', itemTypes: ['flask'] },
        { id: 'r-gear', threshold: '50', currency: 'chaos', itemTypes: ['weapon', 'armour'] }
      ]
    },
    bands: [band({ id: 'low', start: '5', rangeCurrency: 'chaos', retainPercent: '80', outputCurrency: 'chaos' })]
  })
  assert.equal(validateFaustusConfig(multiRulesMixed).valid, true)
  assert.match(getFaustusWithdrawOverlapHint(multiRulesMixed), /药剂与酊剂 ≤ 10 混沌石；武器、护甲 ≤ 50 混沌石/)
  const flaskWithdraw = planFaustusReprice({ oldPrice: 8, oldCurrency: 'chaos', itemCategory: '功能药剂', config: multiRulesMixed })
  assert.deepEqual({ action: flaskWithdraw.action, ruleId: flaskWithdraw.withdrawRuleId }, { action: 'withdraw', ruleId: 'r-flask' })
  const flaskReprice = planFaustusReprice({ oldPrice: 15, oldCurrency: 'chaos', itemCategory: '功能药剂', config: multiRulesMixed })
  assert.deepEqual({ action: flaskReprice.action, newPrice: flaskReprice.newPrice }, { action: 'reprice', newPrice: 12 })
  const armourWithdraw = planFaustusReprice({ oldPrice: 40, oldCurrency: 'chaos', itemCategory: '胸甲', config: multiRulesMixed })
  assert.deepEqual({ action: armourWithdraw.action, ruleId: armourWithdraw.withdrawRuleId }, { action: 'withdraw', ruleId: 'r-gear' })
  const ringNotWithdrawn = planFaustusReprice({ oldPrice: 40, oldCurrency: 'chaos', itemCategory: '戒指', config: multiRulesMixed })
  assert.deepEqual({ action: ringNotWithdrawn.action, newPrice: ringNotWithdrawn.newPrice }, { action: 'reprice', newPrice: 32 })

  // 纯清仓多策略模式：未覆盖类型返回 withdraw_type_unmatched，覆盖但超阈值返回 no_matching_band
  const typedWithdrawOnly = config({
    chaosPerDivine: '200',
    autoWithdraw: {
      enabled: true,
      rules: [
        { id: 'r-map', threshold: '10', currency: 'chaos', itemTypes: ['map'] },
        { id: 'r-flask', threshold: '5', currency: 'chaos', itemTypes: ['flask'] }
      ]
    },
    bands: []
  })
  assert.equal(planFaustusReprice({ oldPrice: 8, oldCurrency: 'chaos', itemCategory: '异界地图', config: typedWithdrawOnly }).action, 'withdraw')
  assert.equal(planFaustusReprice({ oldPrice: 15, oldCurrency: 'chaos', itemCategory: '异界地图', config: typedWithdrawOnly }).reasonCode, 'no_matching_band')
  assert.equal(planFaustusReprice({ oldPrice: 5, oldCurrency: 'chaos', itemCategory: 'Life Flasks', config: typedWithdrawOnly }).action, 'withdraw')
  assert.equal(planFaustusReprice({ oldPrice: 4, oldCurrency: 'chaos', itemCategory: '戒指', config: typedWithdrawOnly }).reasonCode, 'withdraw_type_unmatched')
  assert.equal(formatFaustusReasonCode('withdraw_type_unmatched'), '物品类型不在低价取出范围内，已跳过')

  // 空策略列表与多策略报错提示
  const emptyRules = config({ autoWithdraw: { enabled: true, rules: [] } })
  const emptyRulesErr = validateFaustusConfig(emptyRules).errors.find(item => item.code === 'missing_withdraw_rules')
  assert.ok(emptyRulesErr)
  assert.match(formatFaustusValidationError(emptyRulesErr, emptyRules), /至少添加一条取出策略/)

  const secondRuleInvalid = config({
    autoWithdraw: {
      enabled: true,
      rules: [
        { id: 'r1', threshold: '10', currency: 'chaos', itemTypes: ['flask'] },
        { id: 'r2', threshold: '0', currency: 'chaos', itemTypes: ['armour'] }
      ]
    }
  })
  const secondErr = validateFaustusConfig(secondRuleInvalid).errors.find(item => item.code === 'invalid_withdraw_threshold')
  assert.ok(secondErr)
  assert.match(formatFaustusValidationError(secondErr, secondRuleInvalid), /低价取出策略 2/)

  // 非法类型校验拒绝
  const invalidType = config({
    autoWithdraw: { enabled: true, threshold: '10', currency: 'chaos', itemTypes: ['unknown_kind'] }
  })
  const invalidResult = validateFaustusConfig(invalidType)
  assert.equal(invalidResult.valid, false)
  const err = invalidResult.errors.find(item => item.code === 'unsupported_withdraw_item_type')
  assert.ok(err)
  assert.match(formatFaustusValidationError(err, invalidType), /不支持的物品类型/)

  // 运行快照冻结 rules 与 itemTypes
  const snapshot = createFaustusRunSnapshot(multiRulesMixed)
  assert.deepEqual(snapshot.autoWithdraw.rules.map(r => r.id), ['r-flask', 'r-gear'])
  assert.deepEqual(snapshot.autoWithdraw.rules[1].itemTypes, ['weapon', 'armour'])
  assert.equal(Object.isFrozen(snapshot.autoWithdraw.rules[1].itemTypes), true)
})

test('浮士德结果日志支持按改价失败、已跳过、已取出与改价成功筛选及统计', () => {
  assert.ok(FAUSTUS_LOG_FILTER_OPTIONS.some(item => item.value === 'failed' && item.label === '改价失败'))
  const logs = [
    { itemName: '甲', grid: '1,1', reasonCode: 'repriced', oldPrice: 100, oldCurrency: 'chaos', newPrice: 90, newCurrency: 'chaos' },
    { itemName: '乙', grid: '2,1', reasonCode: 'withdrawn', oldPrice: 5, oldCurrency: 'chaos' },
    { itemName: '丙', grid: '3,1', reasonCode: 'no_matching_band', oldPrice: 500, oldCurrency: 'chaos' },
    { itemName: '丁', grid: '4,1', reasonCode: 'withdraw_type_unmatched' },
    { itemName: '戊', grid: '5,1', reasonCode: 'submit_warning', oldPrice: 50, oldCurrency: 'chaos', newPrice: 40, newCurrency: 'chaos' },
    { itemName: '己', grid: '6,1', reasonCode: 'price_window_anchor_missing' },
    { itemName: '庚', grid: '7,1', reasonCode: 'withdraw_inventory_full', oldPrice: 3, oldCurrency: 'chaos' },
    { itemName: '辛', grid: '8,1', reasonCode: 'currency_ocr_uncertain', oldPrice: 20, oldCurrency: '' }
  ]
  assert.equal(classifyFaustusLogResult(logs[0]), 'repriced')
  assert.equal(classifyFaustusLogResult(logs[1]), 'withdrawn')
  assert.equal(classifyFaustusLogResult(logs[2]), 'skipped')
  assert.equal(classifyFaustusLogResult(logs[3]), 'skipped')
  assert.equal(classifyFaustusLogResult(logs[4]), 'failed')
  assert.equal(classifyFaustusLogResult(logs[5]), 'failed')
  assert.equal(classifyFaustusLogResult(logs[6]), 'failed')
  assert.equal(classifyFaustusLogResult(logs[7]), 'failed')

  assert.deepEqual(summarizeFaustusLogs(logs), {
    all: 8,
    failed: 4,
    skipped: 2,
    withdrawn: 1,
    repriced: 1
  })
  assert.deepEqual(filterFaustusLogs(logs, 'failed').map(item => item.itemName), ['戊', '己', '庚', '辛'])
  assert.deepEqual(filterFaustusLogs(logs, 'skipped').map(item => item.itemName), ['丙', '丁'])
  assert.deepEqual(filterFaustusLogs(logs, 'withdrawn').map(item => item.itemName), ['乙'])
  assert.deepEqual(filterFaustusLogs(logs, 'repriced').map(item => item.itemName), ['甲'])
  assert.equal(filterFaustusLogs(logs, 'all').length, 8)
})
})()

// === Merged from inventoryGridDerive.test.js ===
await (async () => {
  const test = _m2_test
  const assert = _m2_assert
  const deriveInventoryGridFromRegion = _m2_deriveInventoryGridFromRegion
test('框选区域换算首格中心、单格宽高并保留归一化原始区域', () => {
  const grid = deriveInventoryGridFromRegion({ left: 2004, top: 1055, right: 3204, bottom: 1555 })
  assert.deepEqual(grid, {
    startPos: { x: 2054, y: 1105 },
    slotSize: { w: 100, h: 100 },
    region: { left: 2004, top: 1055, right: 3204, bottom: 1555 }
  })
})

test('非整除区域按四舍五入取整换算并保留精确原始区域', () => {
  const grid = deriveInventoryGridFromRegion({ left: 2004, top: 1055, right: 3210, bottom: 1561 })
  assert.deepEqual(grid.slotSize, { w: 101, h: 101 })
  assert.deepEqual(grid.startPos, { x: Math.round(2004 + (3210 - 2004) / 24), y: Math.round(1055 + (1561 - 1055) / 10) })
  assert.deepEqual(grid.region, { left: 2004, top: 1055, right: 3210, bottom: 1561 })
})

test('反向拖动矩形被规范化后换算', () => {
  const grid = deriveInventoryGridFromRegion({ left: 3204, top: 1555, right: 2004, bottom: 1055 })
  assert.deepEqual(grid, {
    startPos: { x: 2054, y: 1105 },
    slotSize: { w: 100, h: 100 },
    region: { left: 2004, top: 1055, right: 3204, bottom: 1555 }
  })
})

test('区域无效或过小时返回 null', () => {
  assert.equal(deriveInventoryGridFromRegion(null), null)
  assert.equal(deriveInventoryGridFromRegion({ left: 100, top: 100, right: 100, bottom: 100 }), null)
  assert.equal(deriveInventoryGridFromRegion({ left: 100, top: 100, right: 200, bottom: 100 }), null)
  assert.equal(deriveInventoryGridFromRegion({ left: 100, top: 100, right: 100, bottom: 200 }), null)
})
})()

// === Merged from junfengIntegration.test.js ===
await (async () => {
  const test = _m3_test
  const assert = _m3_assert
  const readFileSync = _m3_readFileSync
  const AutomationLock = _m3_AutomationLock
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('君锋镇接入独立 manager、IPC、preload、store 和自动化互斥锁', () => {
  const main = source('electron/bootstrap/createServices.js')
  const ipc = source('electron/modules/ipc/junfeng.js')
  const preload = source('electron/preload.cjs')
  const manager = source('electron/modules/junfeng/manager.js')
  const store = source('src/stores/junfeng.js')
  assert.match(main, /new JunfengHighlightManager/)
  assert.match(ipc, /junfeng-runtime-update/)
  assert.match(ipc, /registerConsumer\('junfeng-highlight'/)
  assert.match(preload, /onJunfengEvent/)
  assert.doesNotMatch(preload, /onJunfengTrainingEvent/)
  assert.match(store, /candidateItems/)
  assert.match(manager, /acquire\(OWNER\)/)
  assert.match(manager, /release\(OWNER\)/)
  assert.match(manager, /resolveSlotHighlightWeightsPath/)
  assert.doesNotMatch(ipc, /junfeng-training-start/)
  assert.doesNotMatch(store, /saveTrainingSession/)
  const lock = new AutomationLock()
  assert.equal(lock.acquire('自动入库').success, true)
  assert.equal(lock.acquire('君锋镇取出高亮').success, false)
})

test('奖励界面优先显示取出高亮并隐藏普通仓库按钮', () => {
  const manager = source('electron/modules/chaosRecipe/controlOverlay.js')
  const view = source('src/domains/shop/ChaosRecipeControlOverlayView.vue')
  assert.match(manager, /rewardDetected \? junfengVisible : normalVisible/)
  assert.match(manager, /junfengButtonLabel/)
  assert.match(manager, /getAvailability/)
  assert.match(view, /取出高亮/)
  assert.match(view, /v-if="state\.junfengEnabled && state\.rewardDetected"/)
  assert.match(view, /v-if="state\.stashPickupEnabled"[\s\S]*v-show="!state\.rewardDetected"/)
  assert.match(view, /electronApi\.junfeng\.start/)
})

test('正式取件只有一次全网格分类并使用三轮复制确认保护', () => {
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')
  const shared = source('src/assets/scripts/bag_auto_stash_template.py')
  const classifyStart = script.indexOf('cells, groups, uncertain = classify(image, config, classifier)')
  const loopStart = script.indexOf('for index, candidate in enumerate(candidates):')
  assert.ok(classifyStart > 0 && loopStart > classifyStart)
  assert.equal((script.slice(classifyStart, loopStart).match(/classify\(/g) || []).length, 1)
  assert.match(script, /if uncertain and bool\(config\.get\("abort_on_uncertain", True\)\):[\s\S]*reason="uncertain-cells"/)
  assert.match(script, /require_game_foreground\(\)[\s\S]*transfer_pickup_item/)
  assert.match(shared, /def transfer_pickup_item\(controller\):[\s\S]*for _attempt in range\(3\):/)
  assert.match(script, /reason="transfer-unconfirmed"/)
  assert.match(shared, /return False, "inventory-full"/)
})

test('普通仓库和君锋镇共享候选复制判空路径，已知占位可提前跳过', () => {
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')
  assert.match(script, /candidates = ordered_candidates\(groups\)/)
  assert.match(script, /key=lambda candidate: \(candidate\["row"\], candidate\["column"\]\)/)
  assert.match(script, /copy_item_text\(\)[\s\S]*before_status == "empty"[\s\S]*transfer_pickup_item/)
  assert.match(script, /resolved_footprint_slots\([\s\S]*resolved_slots\.update/)
  assert.doesNotMatch(script, /transfer_confirmation|wait_for_candidate_change/)
  assert.equal((script.match(/mouse\.position = park_position/g) || []).length, 1)
  assert.doesNotMatch(script, /changed_candidate_cells|cleared_cells/)
  assert.doesNotMatch(script, /next_position|source_patch/)
  assert.doesNotMatch(script, /InterfaceMatcher|require_action_ready|check_interface/)
})

test('主界面触发检测预览允许暂时失焦，正式取件仍要求奖励标题处于检测状态', () => {
  const manager = source('electron/modules/junfeng/manager.js')
  assert.match(manager, /preview\(\)\s*{\s*this\.ensureReady\(\{ modelRequired: false, requireReward: false \}\)/)
  assert.match(manager, /start\(\)\s*{[\s\S]*?this\.ensureReady\(\)/)
  assert.match(manager, /if \(requireReward && !detection\.rewardDetected\)/)
})

test('君锋镇按钮依赖公共标题检测，执行阶段只因失去前台停止', () => {
  const manager = source('electron/modules/junfeng/manager.js')
  const overlay = source('electron/modules/chaosRecipe/controlOverlay.js')
  const subscription = manager.slice(
    manager.indexOf('this.disposeDetection = interfaceDetection?.subscribe'),
    manager.indexOf('  initialStatus()')
  )

  assert.match(subscription, /!state\.foreground/)
  assert.doesNotMatch(subscription, /junfengReady|reward-interface-lost/)
  assert.match(overlay, /const rewardDetected = junfengRunning \|\|/)
  assert.match(overlay, /junfengRunning \|\| \(junfengReady && junfengAvailability\.ready && !junfengOccupied\)/)
})

test('普通仓库和君锋镇均跳过模糊格继续取件', () => {
  const stashManager = source('electron/modules/stashPickup/manager.js')
  const junfengManager = source('electron/modules/junfeng/manager.js')
  assert.match(stashManager, /abort_on_uncertain: false/)
  assert.match(junfengManager, /abort_on_uncertain: false/)
})

test('君锋镇网格区域在写入 Python 配置前归一化为扁平物理坐标', () => {
  const manager = source('electron/modules/junfeng/manager.js')
  assert.match(manager, /grid_region: normalizeJunfengRegion\(overrides\.gridRegion \|\| this\.runtime\.gridRegion\)/)
})

test('君锋镇和仓库只在启动前校验标题，正式取件配置不再携带标题门禁', () => {
  const junfengManager = source('electron/modules/junfeng/manager.js')
  const stashManager = source('electron/modules/stashPickup/manager.js')
  for (const manager of [junfengManager, stashManager]) {
    const writeConfig = manager.slice(manager.indexOf('  writeConfig('), manager.indexOf('  spawn', manager.indexOf('  writeConfig(')))
    assert.doesNotMatch(writeConfig, /templates|match_threshold|interface_mode/)
  }
  assert.match(junfengManager, /if \(requireReward && !detection\.rewardDetected\)/)
  assert.match(stashManager, /if \(detection\.foreground && !detection\.ready\)/)
  assert.doesNotMatch(junfengManager, /transfer_confirmation/)
  assert.doesNotMatch(stashManager, /transfer_confirmation/)
  assert.match(junfengManager, /'pynput', 'pyperclip'/)
  assert.match(stashManager, /'pynput', 'pyperclip'/)
  assert.match(source('src/domains/bag/BagView.vue'), /'transfer-unconfirmed': '无法确认物品已转移，已安全停止'/)
})

test('君锋镇可用性校验模板采集环境和网格物理边界', () => {
  const manager = source('electron/modules/junfeng/manager.js')
  const config = source('shared/junfengConfig.js')
  assert.match(manager, /validateTemplateCaptureEnvironment/)
  assert.match(manager, /junfengRewardCapture/)
  assert.match(manager, /inventoryCapture/)
  assert.match(manager, /validateJunfengGridEnvironment\(runtime\.gridRegion, this\.currentDisplays\(\)\)/)
  assert.match(config, /region\.displayPhysicalBounds/)
  assert.match(config, /分辨率或位置已变化/)
})

test('轻量权重可直接用于正式取件且不校验离线基准报告', () => {
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')
  const manager = source('electron/modules/junfeng/manager.js')
  assert.match(script, /validate_classifier\(config\)/)
  assert.doesNotMatch(script, /model-not-approved|require_approved/)
  assert.doesNotMatch(manager, /!manifest\.automationEnabled|!manifest\.benchmark\?\.passed|ModelAvailability/)
  assert.match(manager, /fs\.existsSync\(weights\)/)
})

test('检测预览在截图前把鼠标停到当前显示器且位于网格之外', () => {
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')
  assert.match(script, /park_position = park_cursor_position\(config\.get\("grid_region", \{\}\), rect\)/)
  assert.match(script, /mouse\.position = park_position[\s\S]*time\.sleep\(normalize_operation_delay\(config\.get\("operation_delay_ms"\)\) \/ 1000\.0\)[\s\S]*image = capture\(rect, grabber\)/)
})

test('只读预览网格支持切换颜色和中心圆点并展示外缘金边提示', () => {
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')
  const pickupView = source('src/domains/bag/BagView.vue')
  const gridPreview = source('src/components/highlight/HighlightGridPreview.vue')
  assert.match(script, /rawImageDataUrl=raw_url/)
  assert.match(pickupView, /<HighlightGridPreview[\s\S]*decision-mode/)
  assert.doesNotMatch(pickupView, /保存修改的校准素材|共享本机校准素材/)
  assert.match(gridPreview, /const showGridColors = ref\(true\)/)
  assert.match(gridPreview, /const showCenterDots = ref\(true\)/)
  assert.match(gridPreview, /v-model="showGridColors" active-text="显示网格颜色"/)
  assert.match(gridPreview, /v-model="showCenterDots" active-text="显示中心圆点"/)
  assert.match(gridPreview, /'is-grid-color-hidden': !showGridColors/)
  assert.match(gridPreview, /'is-center-dot-hidden': !showCenterDots/)
  assert.match(gridPreview, /\.highlight-grid-preview__cell::after[^{]*\{[^}]*background: var\(--highlight-label-color\)/)
  assert.match(gridPreview, /\.is-highlighted \{ --highlight-label-color: rgba\(65, 220, 92, 0\.95\)/)
  assert.match(gridPreview, /\.is-dimmed \{ --highlight-label-color: rgba\(205, 210, 218, 0\.88\)/)
  assert.match(gridPreview, /\.is-empty \{ --highlight-label-color: rgba\(255, 255, 255, 0\.28\)/)
  assert.match(gridPreview, /高亮 \{\{ counts\.highlighted \}\}/)
  assert.match(gridPreview, /灰暗 \{\{ counts\.dimmed \}\}/)
  assert.match(gridPreview, /空格 \{\{ counts\.empty \}\}/)
  assert.match(gridPreview, /外缘金边增强/)
})

test('开发与正式版均已移除训练页面路由与训练 IPC', () => {
  const router = source('src/router/index.js')
  const pageLoaders = source('src/router/pageLoaders.js')
  const catalog = source('src/features/featureCatalog.js')
  const ipc = source('electron/modules/ipc/junfeng.js')
  const fit = source('scripts/slot_highlight/fit_classifier.py')
  assert.doesNotMatch(router, /highlight-model-training/)
  assert.doesNotMatch(pageLoaders, /highlight-model-training/)
  assert.doesNotMatch(catalog, /highlight-model-training/)
  assert.match(ipc, /ipcMain\.handle\('junfeng-status'/)
  assert.doesNotMatch(ipc, /junfeng-training-/)
  assert.match(fit, /falsePositives/)
})

test('公共检测独立上报普通仓库与奖励状态并在背包变化时刷新君锋镇就绪状态', () => {
  const python = source('src/assets/scripts/bag_auto_stash_template.py')
  const coordinator = source('electron/modules/interfaceDetection/coordinator.js')
  assert.match(python, /rewardDetected=reward_detected/)
  assert.match(python, /junfeng_ready = reward_detected and matches\["inventoryMatched"\]/)
  assert.match(python, /inventory_changed = matches\["inventoryMatched"\] != last_inventory_matched/)
  assert.match(coordinator, /stashReady: Boolean\(event\.stashReady \?\? event\.ready\)/)
  assert.match(coordinator, /rewardDetected: Boolean\(event\.rewardDetected\)/)
  assert.match(coordinator, /rewardScore: event\.rewardScore/)
})
})()



// === Merged from junfengOverlayProgress.test.js ===
await (async () => {
  const test = _m5_test
  const assert = _m5_assert
  const readFileSync = _m5_readFileSync
  const formatJunfengButtonLabel = _m5_formatJunfengButtonLabel
  const normalizeJunfengProgress = _m5_normalizeJunfengProgress
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('君锋镇按钮只有空闲和运行进度两类文案', () => {
  assert.equal(formatJunfengButtonLabel(), '取出高亮')
  assert.equal(formatJunfengButtonLabel({ status: 'completed', processedItems: 2, candidateItems: 2 }), '取出高亮')
  assert.equal(formatJunfengButtonLabel({ status: 'stopped', processedItems: 1, candidateItems: 2 }), '取出高亮')
  assert.equal(formatJunfengButtonLabel({ status: 'running' }), '进行中（0/0）')
  assert.equal(formatJunfengButtonLabel({ status: 'running', processedItems: 1, candidateItems: 2 }), '进行中（1/2）')
})

test('候选进度使用已处理序号并钳制到归并后的候选总数', () => {
  assert.deepEqual(normalizeJunfengProgress(1, 2), { processedItems: 1, candidateItems: 2 })
  assert.deepEqual(normalizeJunfengProgress(5, 2), { processedItems: 2, candidateItems: 2 })
  assert.deepEqual(normalizeJunfengProgress(-1, 2), { processedItems: 0, candidateItems: 2 })
  assert.deepEqual(normalizeJunfengProgress('invalid', 'invalid'), { processedItems: 0, candidateItems: 0 })

  const manager = source('electron/modules/junfeng/manager.js')
  assert.match(manager, /event\.currentIndex \?\? this\.status\.processedItems/)
  assert.match(manager, /processedItems: progress\.processedItems/)

  const pickup = source('src/assets/scripts/junfeng_highlight_pickup.py')
  assert.match(pickup, /skipped=True/)
  assert.match(pickup, /emit\([\s\S]*?"progress",[\s\S]*?currentIndex=index \+ 1/)
})

test('君锋镇浮窗运行中禁用单向启动按钮并保留全局 End 停止', () => {
  const view = source('src/domains/shop/ChaosRecipeControlOverlayView.vue')
  assert.match(view, /:disabled="state\.junfengRunning \|\| !state\.canJunfeng \|\| Boolean\(busy\)"/)
  assert.match(view, /\? await electronApi\.junfeng\.start\(\)/)
  assert.doesNotMatch(view, /electronApi\.junfeng\.stop\(\)/)
  assert.match(view, /busy\.value === 'junfeng'[\s\S]*'进行中（0\/0）'/)
  assert.doesNotMatch(view, /busy === 'junfeng' \? '处理中/)

  const emergencyIpc = source('electron/modules/ipc/emergencyStop.js')
  assert.match(emergencyIpc, /managerAction\('junfeng', '君锋镇取件', junfeng\)/)
})

test('君锋镇与仅仓库取件模式仅保留拖动柄和按钮，商店配方模式继续显示工具行与状态行', () => {
  const view = source('src/domains/shop/ChaosRecipeControlOverlayView.vue')
  assert.match(view, /:class="\{ 'junfeng-only': state\.rewardDetected \}"/)
  assert.match(view, /<div v-if="!state\.rewardDetected && state\.recipeEnabled" class="utility-row"/)
  assert.match(view, /<div class="status-message" :class="\{ ready: state\.canRun \}">/)
  assert.doesNotMatch(view, /is-stash-only/)
  assert.match(view, /\.control-shell\.junfeng-only\s*\{[^}]*grid-template-rows:[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s)
  assert.match(view, /\.control-shell\.junfeng-only \.drag-handle \{ grid-row: 1; \}/)
  assert.match(view, /ResizeObserver\(reportContentSize\)/)
  assert.match(view, /electronApi\.chaosRecipe\.resizeControl/)
})
})()

// === Merged from stashPickupIntegration.test.js ===
await (async () => {
  const test = _m6_test
  const assert = _m6_assert
  const readFileSync = _m6_readFileSync
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('仓库取件接入独立 IPC、preload、运行管理和自动化锁', () => {
  const main = source('electron/bootstrap/createServices.js')
  const ipc = source('electron/modules/ipc/stashPickup.js')
  const preload = source('electron/preload.cjs')
  const manager = source('electron/modules/stashPickup/manager.js')
  assert.match(main, /new StashPickupManager/)
  assert.match(ipc, /stash-pickup-runtime-update/)
  assert.match(ipc, /registerConsumer\('stash-pickup'/)
  assert.match(preload, /onStashPickupEvent/)
  assert.match(manager, /acquire\(OWNER\)/)
  assert.match(manager, /release\(OWNER\)/)
  assert.match(manager, /junfeng_highlight_pickup\.py/)
  assert.match(manager, /item_footprints:\s*itemFootprintRegistry\.snapshot\(\)/)
  assert.match(manager, /candidateItems/)
  assert.match(manager, /remainingItems/)
})

test('游戏控制按钮按商城配方与仓库取件独立启用状态显示', () => {
  const manager = source('electron/modules/chaosRecipe/controlOverlay.js')
  const view = source('src/domains/shop/ChaosRecipeControlOverlayView.vue')
  assert.match(manager, /recipeEnabled: this\.enabled/)
  assert.match(manager, /stashPickupEnabled/)
  assert.match(view, /v-if="state\.recipeEnabled"/)
  assert.match(view, /v-if="state\.stashPickupEnabled"/)
  assert.match(view, /electronApi\.stashPickup\.start/)
})

test('背包页说明仓库默认按搜索高亮取件且不再展示统计阈值控件', () => {
  const view = source('src/domains/bag/BagView.vue')
  assert.match(view, /普通仓库 12×12/)
  assert.match(view, /大型仓库 24×24/)
  assert.match(view, /搜索框为空时全部物品都会高亮并取出/)
  assert.doesNotMatch(view, /方差 variance/)
  assert.doesNotMatch(view, /亮度 brightness/)
  assert.doesNotMatch(view, /饱和度 saturation/)
  assert.match(view, /检测预览/)
  assert.match(view, /转移未确认/)
})

test('检测预览由主进程激活游戏，脚本只保留前台校验', () => {
  const manager = source('electron/modules/stashPickup/manager.js')
  const script = source('src/assets/scripts/stash_pickup_template.py')
  const common = source('src/assets/scripts/poe_runtime_common.py')
  assert.match(manager, /async preview\(\)[\s\S]*windowActivation\?\.activateGame/)
  assert.doesNotMatch(script, /def focus_game_window\(/)
  assert.match(script, /from poe_runtime_common import[\s\S]*require_game_foreground/)
  assert.match(common, /def require_game_foreground\(\):[\s\S]*raise RuntimeError\("game-not-foreground"\)/)
})

test('仓库与君锋镇共享轻量分类权重和只读网格预览交互', () => {
  const main = source('electron/main.js')
  const manager = source('electron/modules/stashPickup/manager.js')
  const ipc = source('electron/modules/ipc/junfeng.js')
  const preload = source('electron/preload.cjs')
  const api = source('src/api/electron.js')
  const view = source('src/domains/bag/BagView.vue')
  assert.doesNotMatch(main, /JunfengCalibrationRepository|HighlightPickupWorker/)
  assert.match(manager, /resolveSlotHighlightWeightsPath/)
  assert.doesNotMatch(ipc, /highlight-calibration-save/)
  assert.doesNotMatch(preload, /saveHighlightCalibration/)
  assert.doesNotMatch(api, /highlightCalibration:/)
  assert.equal((view.match(/<HighlightGridPreview/g) || []).length, 2)
  assert.doesNotMatch(view, /saveStashPreviewCorrections|保存修改的校准素材/)
})

test('仓库按钮依赖公共标题检测，执行阶段不再匹配标题且失去前台仍立即停止', () => {
  const manager = source('electron/modules/stashPickup/manager.js')
  const overlay = source('electron/modules/chaosRecipe/controlOverlay.js')
  const subscription = manager.slice(
    manager.indexOf('this.disposeDetection = interfaceDetection?.subscribe'),
    manager.indexOf('  scriptPath()')
  )
  const script = source('src/assets/scripts/junfeng_highlight_pickup.py')

  assert.match(subscription, /!state\.foreground/)
  assert.doesNotMatch(subscription, /!state\.ready/)
  assert.doesNotMatch(manager, /transfer_confirmation/)
  assert.match(overlay, /canStashPickup[\s\S]*this\.detection\.ready/)
  const action = script.slice(script.indexOf('def run(config, preview=False):'))
  assert.doesNotMatch(action, /InterfaceMatcher|require_action_ready|check_interface/)
  assert.match(overlay, /stashPickupRunning \|\| \(this\.detection\.ready && !stashPickupOccupied\)/)
  assert.match(overlay, /this\.detection\.ready \|\| stashPickupRunning \|\| running \|\| paused/)
})

test('仓库取件悬浮按钮不显示下方状态信息条，执行中简洁显示“取出中”并由主界面展示停止原因', () => {
  const manager = source('electron/modules/chaosRecipe/controlOverlay.js')
  const view = source('src/domains/shop/ChaosRecipeControlOverlayView.vue')
  const bagView = source('src/domains/bag/BagView.vue')

  assert.match(manager, /stashPickupLabel:\s*stashPickupRunning \? '取出中' : '取出物品'/)
  assert.match(manager, /statusMessage:\s*this\.enabled \? statusMessage : ''/)
  assert.doesNotMatch(manager, /stashPickupStopMessage|STASH_PICKUP_STOP_MESSAGES|仓库取件已完成|停止仓库取件/)
  assert.match(view, /isStashPickupRunning[\s\S]*'取出中'/)
  assert.match(view, /:disabled="isStashPickupRunning \|\| !state\.canStashPickup \|\| busy !== ''"/)
  assert.doesNotMatch(view, /electronApi\.stashPickup\.stop\(\)/)

  // 客户端主界面仍保留仓库取件的真实停止原因提示
  assert.match(bagView, /'game-not-foreground':\s*'游戏不在前台，取件已停止'/)
  assert.match(bagView, /'interface-lost':\s*'仓库或背包界面丢失，取件已停止'/)
  assert.match(bagView, /'transfer-unconfirmed':\s*'无法确认物品已转移，已安全停止'/)
})

test('普通仓库与君锋镇共用三轮点击后复制确认且入库使用受控转移', () => {
  const pickup = source('src/assets/scripts/junfeng_highlight_pickup.py')
  const bag = source('src/assets/scripts/bag_auto_stash_template.py')
  const action = pickup.slice(pickup.indexOf('def run(config, preview=False):'))

  assert.match(pickup, /transfer_pickup_item/)
  assert.match(action, /transferred, reason = transfer_pickup_item\(clipboard_controller\)/)
  assert.doesNotMatch(action, /transfer_item_once/)
  assert.match(bag, /def transfer_pickup_item\(controller\):[\s\S]*begin_ctrl\(\)[\s\S]*for _attempt in range\(3\):[\s\S]*copy_item_text\(ctrl_held=True,\s*clear_first=True\)[\s\S]*inventory-full/)
  assert.match(bag, /def run_stash\(config\):[\s\S]*transfer_stash_item\([\s\S]*controller, item, force_unique_stash\)/)
})

test('取件运行态 IPC 在检测消费者注册成功后再提交 setRuntime，且仓库取件合并既有模板配置', async () => {
  const { default: vm } = await import('node:vm')
  const loadIpc = (relPath, fnName) => {
    const handlers = new Map()
    const code = source(relPath)
      .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
      .replace(`export function ${fnName}`, `function ${fnName}`)
    const fn = vm.runInNewContext(`${code}\n${fnName}`, {
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }
    })
    return { register: fn, handlers }
  }

  const stash = loadIpc('electron/modules/ipc/stashPickup.js', 'registerStashPickupHandlers')
  const stashEvents = []
  const stashManager = {
    runtime: { enabled: false, templates: { stashTitle: 's.png', inventoryTitle: 'i.png' }, matchThreshold: 0.85 },
    setRuntime(next) { stashEvents.push('setRuntime'); this.runtime = { ...this.runtime, ...next } },
    getStatus() { return { status: 'idle', enabled: this.runtime.enabled } },
    stop() {}
  }
  let failRegister = true
  stash.register(stashManager, {}, {
    interfaceDetection: {
      async registerConsumer(id, config) {
        stashEvents.push(`register:${id}`)
        if (failRegister) throw new Error('detection-failed')
        return config
      },
      unregisterConsumer() {}
    }
  })
  const updateStash = stash.handlers.get('stash-pickup-runtime-update')
  const failedStash = await updateStash({}, { enabled: true })
  assert.equal(failedStash.success, false)
  assert.equal(stashManager.runtime.enabled, false)
  assert.deepEqual(stashEvents, ['register:stash-pickup'])

  failRegister = false
  stashEvents.length = 0
  const succeededStash = await updateStash({}, { enabled: true })
  assert.equal(succeededStash.success, true)
  assert.equal(stashManager.runtime.enabled, true)
  assert.deepEqual(stashEvents, ['register:stash-pickup', 'setRuntime'])

  const junfeng = loadIpc('electron/modules/ipc/junfeng.js', 'registerJunfengHandlers')
  const junfengEvents = []
  const junfengManager = {
    runtime: { enabled: false, templates: { junfengRewardTitle: 'r.png', inventoryTitle: 'i.png' }, matchThreshold: 0.8 },
    setRuntime(next) { junfengEvents.push('setRuntime'); this.runtime = { ...this.runtime, ...next } },
    getStatus() { return { status: 'idle', enabled: this.runtime.enabled } },
    stop() {}
  }
  failRegister = true
  junfeng.register(junfengManager, {}, {
    interfaceDetection: {
      async registerConsumer(id) {
        junfengEvents.push(`register:${id}`)
        if (failRegister) throw new Error('detection-failed')
      },
      unregisterConsumer() {}
    }
  })
  const updateJunfeng = junfeng.handlers.get('junfeng-runtime-update')
  const failedJunfeng = await updateJunfeng({}, { enabled: true })
  assert.equal(failedJunfeng.success, false)
  assert.equal(junfengManager.runtime.enabled, false)
  assert.deepEqual(junfengEvents, ['register:junfeng-highlight'])

  failRegister = false
  junfengEvents.length = 0
  const succeededJunfeng = await updateJunfeng({}, { enabled: true })
  assert.equal(succeededJunfeng.success, true)
  assert.equal(junfengManager.runtime.enabled, true)
  assert.deepEqual(junfengEvents, ['register:junfeng-highlight', 'setRuntime'])
})
})()

// === Merged from vendorEnglishRegex.test.js ===
await (async () => {
  const test = _m7_test
  const assert = _m7_assert
  const VENDOR_GROUPS = _m7_VENDOR_GROUPS
  const localizeVendorGroups = _m7_localizeVendorGroups
  const buildVendorTokens = _m7_buildVendorTokens
  const generateVendorRegex = _m7_generateVendorRegex
  const createDefaultVendorConfig = _m7_createDefaultVendorConfig
test('英文商店条件完整覆盖现有 ID，保留中文界面标签且不改变原始国服目录', () => {
  const groups = localizeVendorGroups(VENDOR_GROUPS, 'en')
  assert.deepEqual(groups.flatMap(group => group.options.map(item => item.id)), VENDOR_GROUPS.flatMap(group => group.options.map(item => item.id)))
  assert.equal(groups[0].options[0].label, '稀有')
  assert.equal(groups[0].options[0].expression, 'Rarity: Rare')
  assert.equal(VENDOR_GROUPS[0].options[0].expression, '稀有度: 稀有')
  for (const option of groups.flatMap(group => group.options)) {
    assert.doesNotThrow(() => new RegExp(option.compactExpression, 'im'))
    assert.equal(/\p{Script=Han}/u.test(option.compactExpression), false)
  }
  assert.throws(() => localizeVendorGroups([{ options: [{ id: 'missing' }] }], 'en'), /缺少英文/)
})

test('英文 +1 与移动速度不会误匹配 +11 或 130%，组合条件保留包括排除语义', () => {
  const options = new Map(localizeVendorGroups(VENDOR_GROUPS, 'en').flatMap(group => group.options).map(item => [item.id, item]))
  const plus = new RegExp(options.get('plus_fire').expression, 'im')
  assert.equal(plus.test('+1 to Level of all Fire Spell Skill Gems'), true)
  assert.equal(plus.test('+11 to Level of all Fire Spell Skill Gems'), false)
  const movement = new RegExp(options.get('movement_30').expression, 'im')
  assert.equal(movement.test('30% increased Movement Speed'), true)
  assert.equal(movement.test('130% increased Movement Speed'), false)
  const config = createDefaultVendorConfig()
  config.rarity.selectedIds = ['rare']
  config.movement.selectedIds = ['movement_30']
  config.movement.mode = 'exclude'
  const result = buildVendorTokens(config, 'en')
  assert.equal(result.includeCount, 1)
  assert.equal(result.excludeCount, 1)
  assert.ok(result.tokens.some(token => token.startsWith('"!')))
  assert.equal(/\p{Script=Han}/u.test(generateVendorRegex(config, 'en').regex), false)
})
})()

// === Merged from vendorRecipeService.test.js ===
await (async () => {
  const test = _m8_test
  const assert = _m8_assert
  const ChaosRecipeService = _m8_ChaosRecipeService
const tab = {
  id: 'tab-1',
  index: 0,
  name: '商店配方',
  type: 'normal',
  columns: 12,
  supported: true,
  inFolder: false
}

const socketItem = {
  id: 'rgb-item',
  tabId: tab.id,
  tabIndex: 0,
  tabName: tab.name,
  tabType: 'normal',
  inFolder: false,
  x: 1,
  y: 2,
  width: 1,
  height: 1,
  itemLevel: 10,
  frameType: 0,
  rarity: 'normal',
  identified: true,
  itemClass: 'helmet',
  name: '',
  baseType: '测试头盔',
  typeLine: '测试头盔',
  sockets: ['R', 'G', 'B'].map((sColour) => ({ group: 0, attr: '', sColour })),
  influences: []
}

function service() {
  return new ChaosRecipeService({
    auth: { getStatus: () => ({ authenticated: true }) },
    stashClient: { clearCache() {} },
    overlay: { close() {} }
  })
}

test('统一服务创建预览计划不改变计数，实际消费物品后才重算结果', () => {
  const instance = service()
  const snapshot = instance.setSnapshot({
    league: '测试赛季',
    results: [{ tab, items: [socketItem], diagnostics: { sourceArrayLength: 1 } }],
    availableTabs: [tab],
    includeIdentified: false
  })
  assert.equal(snapshot.recipes.chromatic.candidateCount, 1)
  assert.equal(snapshot.items.length, 1)
  assert.equal(snapshot.fullSetCount, snapshot.recipes.chaos.fullSetCount)
  const snapshotBeforePreview = structuredClone(instance.snapshot)

  const plan = instance.createPlan({
    recipeId: 'chromatic',
    itemIds: ['rgb-item'],
    calibration: { root: { left: 0, top: 0, right: 1200, bottom: 1200 } }
  })
  assert.equal(plan.recipeId, 'chromatic')
  assert.equal(plan.itemCount, 1)
  assert.equal(plan.tabs[0].items[0].screen.clickX, 150)
  assert.deepEqual(instance.snapshot, snapshotBeforePreview)

  instance.consumeItem('rgb-item')
  assert.equal(instance.snapshot.items.length, 0)
  assert.equal(instance.snapshot.recipes.chromatic.candidateCount, 0)
})

test('刷新仓库先清除旧自动化断点，再请求接口并生成新快照', async () => {
  const order = []
  const instance = new ChaosRecipeService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
    automation: { reset: reason => order.push(`reset:${reason}`) },
    stashClient: {
      clearCache() {},
      async fetchTabs() {
        order.push('fetch')
        return [{ tab, items: [socketItem], diagnostics: { sourceArrayLength: 1 } }]
      },
      getTabsSnapshot: () => [tab]
    },
    overlay: { close() {} }
  })

  const snapshot = await instance.refresh({
    league: '测试赛季',
    selectedTabIds: [tab.id],
    includeIdentified: false
  })
  assert.deepEqual(order, ['reset:refresh', 'fetch'])
  assert.equal(snapshot.recipes.chromatic.candidateCount, 1)
})
})()

// === Merged from vendorRegex.test.js ===
await (async () => {
  const test = _m9_test
  const assert = _m9_assert
  const buildVendorTokens = _m9_buildVendorTokens
  const generateVendorRegex = _m9_generateVendorRegex
  const REGEX_LENGTH_LIMIT = _m9_REGEX_LENGTH_LIMIT
  const cleanVendorConfig = _m9_cleanVendorConfig
  const createDefaultVendorConfig = _m9_createDefaultVendorConfig
  const migrateLegacyVendorConfig = _m9_migrateLegacyVendorConfig
  const VENDOR_GROUPS = _m9_VENDOR_GROUPS
  const VENDOR_REGEX_CORPUS = _m9_VENDOR_REGEX_CORPUS
  const expressionMatches = _m9_expressionMatches
  const hasMinimumHanFragment = _m9_hasMinimumHanFragment
test('商城正则空配置返回统一结果结构', () => {
  assert.deepEqual(generateVendorRegex(createDefaultVendorConfig()), {
    regex: '', length: 0, overLimit: false, warnings: [], includeCount: 0, excludeCount: 0
  })
})

test('商城分类分别生成包括与排除片段并去除未知项', () => {
  const config = cleanVendorConfig({
    rarity: { mode: 'include', selectedIds: ['rare', 'unknown'] },
    resistance: { mode: 'exclude', selectedIds: ['res_fire'] },
    movement: { mode: 'include', selectedIds: ['movement_15'] }
  })
  const built = buildVendorTokens(config)
  assert.equal(built.includeCount, 2)
  assert.equal(built.excludeCount, 1)
  assert.ok(built.tokens.some(token => token.includes('稀有$')))
  assert.ok(built.tokens.some(token => token.includes('!焰抗')))
  assert.ok(built.tokens.some(token => token.includes('移动.*15%')))
})

test('全部商城紧凑表达式命中目标语料且不误命中其他选项', () => {
  for (const option of VENDOR_GROUPS.flatMap(group => group.options)) {
    const positiveIds = new Set([option.id, ...option.matchIds])
    assert.equal(hasMinimumHanFragment(option.compactExpression), true, `${option.id} 不得使用单字表达式`)
    for (const candidate of VENDOR_REGEX_CORPUS) {
      for (const variant of candidate.variants) {
        assert.equal(
          expressionMatches(option.compactExpression, variant),
          positiveIds.has(candidate.id),
          `${option.id} 对 ${candidate.id} 的匹配结果错误：${option.compactExpression}`
        )
      }
    }
  }
})

test('商城正则统一使用 250 字符阈值且超长不截断', () => {
  const config = createDefaultVendorConfig()
  config.damage.selectedIds = ['physical_damage', 'spell_damage', 'elemental_damage', 'cold_damage', 'fire_damage', 'lightning_damage', 'chaos_damage', 'fire_dot', 'cold_dot', 'chaos_dot']
  const result = generateVendorRegex(config)
  assert.equal(REGEX_LENGTH_LIMIT, 250)
  assert.equal(result.length, result.regex.length)
  assert.equal(result.overLimit, result.length > 250)
})

test('旧商城配置只迁移非孔色字段', () => {
  const migrated = migrateLegacyVendorConfig({
    threeLinks: ['rgb'], anyLinks: ['any_six'], exactColors: { enabled: true, red: 1 },
    movement: ['movement_15'], plusGems: ['plus_fire'], damage: ['physical_damage'], weaponTypes: ['wand']
  })
  assert.deepEqual(migrated.movement.selectedIds, ['movement_15'])
  assert.deepEqual(migrated.common.selectedIds, ['plus_fire'])
  assert.deepEqual(migrated.damage.selectedIds, ['physical_damage'])
  assert.deepEqual(migrated.oneHanded.selectedIds, ['wand'])
  assert.equal('threeLinks' in migrated, false)
  assert.equal('exactColors' in migrated, false)
})
})()
