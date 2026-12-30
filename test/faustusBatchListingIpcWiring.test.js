/**
 * Purpose: 浮士德批量上架主进程 IPC 统一注册链路、游戏内浮窗「批量上架」端到端触发链路与高权限操作 ID 回归测试。
 * 防止「单测通过但主进程漏挂载 / 浮窗点击静默吞错 / 管理员游戏下静默降权」类回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as Vue from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { parse as parseSfc, compileScript, compileTemplate } from '@vue/compiler-sfc'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOCK_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-faustus-ipc-wiring-'))
const readRepo = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const mockElectronState = {
  isPackaged: false,
  userDataDir: MOCK_USER_DATA_DIR,
  ipcHandlers: new Map(),
  ipcOnListeners: new Map()
}

globalThis.__POE_FAUSTUS_IPC_WIRING_MOCK__ = mockElectronState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: 'mock:electron-faustus-wiring' }
    }
    if (specifier.startsWith('@/')) {
      const target = path.join(ROOT, 'src', specifier.slice(2))
      const resolvedPath = fs.existsSync(target) && fs.statSync(target).isFile() ? target : `${target}.js`
      return { shortCircuit: true, url: `file:///${resolvedPath.replace(/\\/g, '/')}` }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file://') && !path.extname(specifier)) {
      const baseDir = path.dirname(fileURLToPath(context.parentURL))
      const candidate = path.resolve(baseDir, `${specifier}.js`)
      if (fs.existsSync(candidate)) {
        return { shortCircuit: true, url: `file:///${candidate.replace(/\\/g, '/')}` }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json') && url.startsWith('file://')) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export default ${fs.readFileSync(fileURLToPath(url), 'utf8')}`
      }
    }
    if (url === 'mock:electron-faustus-wiring') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis.__POE_FAUSTUS_IPC_WIRING_MOCK__
          export const app = {
            get isPackaged() { return state.isPackaged },
            getPath: () => state.userDataDir,
            getAppPath: () => ${JSON.stringify(ROOT)},
            getVersion: () => '2.11.0',
            on: () => {},
            once: () => {}
          }
          export const ipcMain = {
            handle: (channel, fn) => state.ipcHandlers.set(channel, fn),
            removeHandler: (channel) => state.ipcHandlers.delete(channel),
            on: (channel, fn) => state.ipcOnListeners.set(channel, fn),
            removeListener: (channel) => state.ipcOnListeners.delete(channel)
          }
          export const BrowserWindow = { getAllWindows: () => [] }
          export const screen = {
            getAllDisplays: () => [{ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
            getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
            getDisplayNearestPoint: () => ({ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
            getCursorScreenPoint: () => ({ x: 0, y: 0 }),
            dipToScreenPoint: p => p,
            screenToDipPoint: p => p,
            screenToDipRect: (_w, r) => r
          }
          export const clipboard = { readText: () => '', writeText: () => {} }
          export const dialog = { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) }
          export const shell = { openExternal: async () => {}, openPath: async () => '', showItemInFolder: () => {} }
          export const nativeImage = { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 100, height: 40 }) }) }
          export const globalShortcut = { register: () => true, unregister: () => {}, unregisterAll: () => {}, isRegistered: () => false }
          export const session = { defaultSession: {}, fromPartition: () => ({}) }
          export const net = { fetch: async () => ({ ok: true }), isOnline: () => true }
          export const protocol = { handle: () => {}, registerSchemesAsPrivileged: () => {} }
          export default { app, ipcMain, BrowserWindow, screen, clipboard, dialog, shell, nativeImage, globalShortcut, session, net, protocol }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const { ipcMain } = await import('electron')
const { registerIpcHandlers } = await import('../electron/modules/ipc/index.js')
const { installServerIpcPolicy } = await import('../electron/modules/app/serverIpcPolicy.js')
const { serverContext } = await import('../shared/serverMode.js')
const { FaustusManager } = await import('../electron/modules/faustus/manager.js')
const { ELEVATED_OPERATION_IDS } = await import('../electron/modules/elevatedAutomation/broker.js')
const { formatFaustusBatchReasonCode } = await import('../shared/faustusBatchListing.js')

test.after(() => {
  fs.rmSync(MOCK_USER_DATA_DIR, { recursive: true, force: true })
})

function createMockChild() {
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

function loadPreloadInVm(relPath, ipcRenderer) {
  let exposedApi = null
  const sandbox = {
    require: id => {
      if (id === 'electron') {
        return {
          contextBridge: { exposeInMainWorld: (_name, api) => { exposedApi = api } },
          ipcRenderer,
          webUtils: { getPathForFile: () => '' }
        }
      }
      throw new Error(`unexpected require: ${id}`)
    }
  }
  vm.runInNewContext(readRepo(relPath), sandbox)
  return exposedApi
}

function createFakeWebContents(id, onSend) {
  return Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    send: (channel, payload) => onSend(channel, payload)
  })
}

function createFakeWindow(id, onSend) {
  const webContents = createFakeWebContents(id, onSend)
  return {
    webContents,
    isDestroyed: () => false
  }
}

test('主进程 registerIpcHandlers 统一注册链路实际挂载全部 faustus-batch-list-* 与浮窗通道，且与 preload 严格对称', async () => {
  mockElectronState.ipcHandlers.clear()
  mockElectronState.ipcOnListeners.clear()

  const serverController = { context: serverContext('cn'), switching: false }
  // 模拟 lifecycle.js 在注册业务 IPC 前统一安装跨服门禁
  const origHandle = ipcMain.handle
  const origOn = ipcMain.on
  installServerIpcPolicy(ipcMain, serverController)

  try {
    const mainSent = []
    const mainWindow = createFakeWindow(101, (ch, payload) => mainSent.push({ ch, payload }))
    const overlayWindow = createFakeWindow(202, () => {})

    let scanCalls = 0
    const faustus = new FaustusManager({
      python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
      fileWatcher: { getFilePaths: () => ({ tempDir: MOCK_USER_DATA_DIR }) },
      fileSystem: { existsSync: () => true, mkdirSync() {}, writeFileSync() {}, rmSync() {} },
      scriptPath: () => 'faustus_market_repricing.py',
      bagScriptPath: () => 'bag_auto_stash_template.py',
      priceCheckService: {
        getStatus: () => ({ league: 'S28' }),
        currentDcRate: () => ({ value: 200 }),
        ensureLocalPriceCacheLoaded: async () => null,
        resolveLocalQuoteForText: () => ({ matched: true, unitChaos: 10, source: 'cn-price-db', sourceLabel: '国服价格库' })
      },
      windowActivation: { activateGame: async () => ({ success: true }), activateMain: async () => ({ success: true }) },
      foregroundState: () => ({ available: true, gameForeground: true }),
      automationLock: { acquire: () => ({ success: true }), release: () => {} },
      getMainWindow: () => mainWindow,
      getGameClientBounds: async () => ({
        success: true,
        clientRect: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 },
        scaleFactor: 1
      }),
      batchScanProcessFactory: () => {
        scanCalls += 1
        const child = createMockChild()
        queueMicrotask(() => {
          child.stdout.emit('data', 'EVENT ' + JSON.stringify({
            event: 'inventory-scan-completed',
            snapshot: {
              scanId: `scan-${scanCalls}`,
              scannedAt: '2026-12-30T11:00:00Z',
              items: [
                { id: 'item-1', slot: { column: 0, row: 0, x: 1300, y: 620 }, displayName: '伏击圣甲虫', rarity: '普通', stackSize: 2, rawText: '伏击圣甲虫' }
              ]
            }
          }) + '\n')
          child.emit('close', 0)
        })
        return child
      }
    })

    const faustusOverlay = {
      window: overlayWindow,
      getState: () => ({ visible: true, enabled: true, detected: true, foreground: true, running: false, disabled: false, batchScanning: false, batchListing: false, batchDisabled: false }),
      sync: () => {},
      resetPosition: () => ({ success: true }),
      handleMove: () => true,
      handleResize: () => true,
      handleInteractiveRects: () => true
    }

    registerIpcHandlers({
      server: serverContext('cn'),
      isServerConfirmed: () => true,
      window: {
        getMainWindow: () => mainWindow,
        minimizeWindow: () => {},
        maximizeWindow: () => {},
        closeWindow: () => {},
        setAlwaysOnTop: () => {},
        getAlwaysOnTop: () => false,
        setWindowOpacity: () => {},
        pickScreenCoordinate: async () => ({ canceled: true }),
        pickScreenRegion: async () => ({ canceled: true }),
        cancelCoordinatePicker: () => {},
        closeOverlayWindow: () => {},
        closeStoryOverlayWindow: () => {},
        closeBagStashOverlayWindow: () => {},
        closeDebugWindow: () => {}
      },
      python: { detectPythonPath: () => '', resolvePythonRuntimeAsync: async () => ({ ready: false, path: '' }) },
      fileWatcher: Object.assign(new EventEmitter(), { getFilePaths: () => ({ tempDir: MOCK_USER_DATA_DIR }), startFileWatcher: () => {}, stopFileWatcher: () => {} }),
      itemParser: {},
      itemMatcher: {},
      shortcut: { getScopeState: () => ({}), registerAll: () => {}, unregisterAll: () => {} },
      faustus,
      faustusOverlay,
      interfaceDetection: { getState: () => ({}), subscribe: () => () => {}, registerConsumer: async () => {}, unregisterConsumer: () => {} },
      automationLock: { getState: () => ({ locked: false }), subscribe: () => () => {}, acquire: () => ({ success: true }), release: () => {} },
      gameWindowTitles: { getTitles: () => [], getProcessNames: () => [] },
      diagnostics: { record: async () => {}, list: () => [] },
      startupDiagnostics: { record: () => false },
      exitDiagnostics: { record: () => {} },
      getMainWindow: () => mainWindow
    })

    // 1. 验证主进程实际注册了全部浮士德批上架与浮窗通道
    const expectedMainInvokeChannels = [
      'faustus-status',
      'faustus-grid-pick',
      'faustus-start',
      'faustus-stop',
      'faustus-dc-rate',
      'faustus-runtime-update',
      'faustus-overlay-reset-position',
      'faustus-batch-list-status',
      'faustus-batch-list-scan',
      'faustus-batch-list-stop-scan',
      'faustus-batch-list-price-check',
      'faustus-batch-list-start',
      'faustus-batch-list-stop'
    ]
    const expectedOverlayInvokeChannels = [
      'faustus-overlay-start',
      'faustus-overlay-stop',
      'faustus-overlay-batch-list-scan',
      'faustus-overlay-state'
    ]
    const expectedOverlayOnChannels = [
      'faustus-overlay-move',
      'faustus-overlay-resize',
      'faustus-overlay-interactive-rects'
    ]

    for (const ch of [...expectedMainInvokeChannels, ...expectedOverlayInvokeChannels]) {
      assert.equal(typeof mockElectronState.ipcHandlers.get(ch), 'function', `主进程必须实际注册 IPC handle: ${ch}`)
    }
    for (const ch of expectedOverlayOnChannels) {
      assert.equal(typeof mockElectronState.ipcOnListeners.get(ch), 'function', `主进程必须实际注册 IPC on: ${ch}`)
    }

    // 2. 校验 preload.cjs 与 overlayPreload.cjs 中所有 faustus-* invoke/send 通道均命中真实已注册 handler
    const invokedByMainPreload = []
    const mainPreloadApi = loadPreloadInVm('electron/preload.cjs', {
      invoke: (ch, ...args) => { invokedByMainPreload.push(ch); return Promise.resolve({ ch, args }) },
      send: () => {},
      on: () => {},
      removeListener: () => {},
      sendSync: () => serverContext('cn')
    })
    mainPreloadApi.getFaustusBatchListingStatus()
    mainPreloadApi.scanFaustusBatchListing({})
    mainPreloadApi.stopFaustusBatchListingScan('user')
    mainPreloadApi.priceCheckFaustusBatchItem({})
    mainPreloadApi.startFaustusBatchListing({})
    mainPreloadApi.stopFaustusBatchListing('user')
    for (const ch of invokedByMainPreload) {
      assert.ok(mockElectronState.ipcHandlers.has(ch), `preload.cjs 调用的 ${ch} 未在主进程注册`)
    }

    const invokedByOverlayPreload = []
    const sentByOverlayPreload = []
    const overlayPreloadApi = loadPreloadInVm('electron/overlayPreload.cjs', {
      invoke: (ch) => { invokedByOverlayPreload.push(ch); return Promise.resolve(null) },
      send: (ch) => { sentByOverlayPreload.push(ch) },
      on: () => {},
      removeListener: () => {},
      sendSync: () => serverContext('cn')
    })
    overlayPreloadApi.startFaustusOverlay()
    overlayPreloadApi.stopFaustusOverlay()
    overlayPreloadApi.startFaustusBatchListScanOverlay()
    overlayPreloadApi.getFaustusOverlayState()
    overlayPreloadApi.moveFaustusOverlay({})
    overlayPreloadApi.resizeFaustusOverlay({})
    overlayPreloadApi.syncFaustusOverlayInteractiveRects([])
    for (const ch of invokedByOverlayPreload) {
      assert.ok(mockElectronState.ipcHandlers.has(ch), `overlayPreload.cjs 调用的 ${ch} 未在主进程注册`)
    }
    for (const ch of sentByOverlayPreload) {
      assert.ok(mockElectronState.ipcOnListeners.has(ch), `overlayPreload.cjs 发送的 ${ch} 未在主进程监听`)
    }

    // 3. 实测调用主窗口 faustus-batch-list-scan（含 sender 校验与国际服门禁放行）
    const scanHandler = mockElectronState.ipcHandlers.get('faustus-batch-list-scan')
    const deniedFromOverlay = await scanHandler({ sender: overlayWindow.webContents }, {})
    assert.equal(deniedFromOverlay.success, false)
    assert.equal(deniedFromOverlay.error.code, 'INVALID_IPC_SENDER')

    const scanRes = await scanHandler({ sender: mainWindow.webContents }, {})
    assert.equal(scanRes.success, true)
    assert.equal(scanRes.data.items.length, 1)
    assert.equal(scanRes.data.items[0].itemName, '伏击圣甲虫')

    // 国际服下 faustus-batch-list-scan 与 faustus-overlay-batch-list-scan 同样通过 serverIpcPolicy 放行
    serverController.context = serverContext('international')
    const overlayScanHandler = mockElectronState.ipcHandlers.get('faustus-overlay-batch-list-scan')
    const deniedOverlayFromMain = await overlayScanHandler({ sender: mainWindow.webContents })
    assert.equal(deniedOverlayFromMain.success, false)
    assert.equal(deniedOverlayFromMain.error.code, 'INVALID_IPC_SENDER')

    const overlayScanRes = await overlayScanHandler({ sender: overlayWindow.webContents })
    assert.equal(overlayScanRes.success, true)
    assert.equal(overlayScanRes.data.triggerSource, 'overlay')
    assert.ok(mainSent.some(m => m.ch === 'faustus-event' && m.payload?.type === 'batch-list-preview-ready'))
  } finally {
    ipcMain.handle = origHandle
    ipcMain.on = origOn
  }
})

test('游戏内浮窗 FaustusRepriceOverlayView 点击「批量上架」端到端闭环：成功切页、扫描失败透传、IPC 拒绝不静默崩溃', async (t) => {
  mockElectronState.ipcHandlers.clear()
  mockElectronState.ipcOnListeners.clear()

  const mainListeners = new Map()
  const overlayListeners = new Map()
  const mainActivations = []
  let scanBehavior = 'success'

  const mainWindow = createFakeWindow(301, (ch, payload) => {
    for (const fn of mainListeners.get(ch) || []) fn({}, payload)
  })
  const overlayWindow = createFakeWindow(402, (ch, payload) => {
    for (const fn of overlayListeners.get(ch) || []) fn({}, payload)
  })

  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: MOCK_USER_DATA_DIR }) },
    fileSystem: { existsSync: () => true, mkdirSync() {}, writeFileSync() {}, rmSync() {} },
    scriptPath: () => 'faustus_market_repricing.py',
    bagScriptPath: () => 'bag_auto_stash_template.py',
    priceCheckService: {
      getStatus: () => ({ league: 'S28' }),
      currentDcRate: () => ({ value: 200 }),
      ensureLocalPriceCacheLoaded: async () => null,
      resolveLocalQuoteForText: () => ({ matched: true, unitChaos: 12, source: 'cn-price-db', sourceLabel: '国服价格库' })
    },
    windowActivation: {
      activateGame: async () => ({ success: true }),
      activateMain: async opts => { mainActivations.push(opts); return { success: true } }
    },
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    getMainWindow: () => mainWindow,
    getGameClientBounds: async () => (
      scanBehavior === 'fail-no-grid'
        ? { success: false }
        : { success: true, clientRect: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 }, scaleFactor: 1 }
    ),
    batchScanProcessFactory: () => {
      const child = createMockChild()
      queueMicrotask(() => {
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'inventory-scan-completed',
          snapshot: {
            scanId: 'overlay-scan-1',
            scannedAt: '2026-12-30T11:10:00Z',
            items: [
              { id: 'ov-1', slot: { column: 0, row: 0, x: 1300, y: 620 }, displayName: '伏击圣甲虫', rarity: '普通', stackSize: 3, rawText: '伏击圣甲虫' }
            ]
          }
        }) + '\n')
        child.emit('close', 0)
      })
      return child
    }
  })

  const { registerFaustusOverlayHandlers } = await import('../electron/modules/ipc/faustusOverlay.js')
  const { registerFaustusHandlers } = await import('../electron/modules/ipc/faustus.js')
  const overlayCtrl = {
    window: overlayWindow,
    getState: () => ({
      visible: true,
      enabled: true,
      detected: true,
      foreground: true,
      running: false,
      disabled: false,
      disabledReason: '',
      label: '批量改价',
      batchScanning: false,
      batchListing: false,
      batchDisabled: false,
      batchDisabledReason: ''
    }),
    sync: () => {},
    resetPosition: () => ({ success: true }),
    handleMove: () => true,
    handleResize: () => true,
    handleInteractiveRects: () => true
  }
  registerFaustusHandlers(manager, {}, () => mainWindow)
  registerFaustusOverlayHandlers(manager, overlayCtrl, { getMainWindow: () => mainWindow })

  // 构建真实 overlayPreload.cjs 桥接，直接派发到主进程已注册 handler
  let simulateMissingHandler = false
  const overlayPreloadApi = loadPreloadInVm('electron/overlayPreload.cjs', {
    invoke: async (ch, ...args) => {
      if (simulateMissingHandler && ch === 'faustus-overlay-batch-list-scan') {
        throw new Error(`Error invoking remote method '${ch}': Error: No handler registered for '${ch}'`)
      }
      const handler = mockElectronState.ipcHandlers.get(ch)
      if (!handler) throw new Error(`No handler registered for '${ch}'`)
      return handler({ sender: overlayWindow.webContents }, ...args)
    },
    send: (ch, ...args) => mockElectronState.ipcOnListeners.get(ch)?.({ sender: overlayWindow.webContents }, ...args),
    on: (ch, fn) => {
      if (!overlayListeners.has(ch)) overlayListeners.set(ch, new Set())
      overlayListeners.get(ch).add(fn)
    },
    removeListener: (ch, fn) => overlayListeners.get(ch)?.delete(fn),
    sendSync: () => serverContext('cn')
  })

  // 同时构建主窗口 electronAPI，用于验证 faustusStore 收到 batch-list-preview-ready 与 batch-list-scan-error 后的切页联动
  const mainPreloadApi = loadPreloadInVm('electron/preload.cjs', {
    invoke: async (ch, ...args) => {
      const handler = mockElectronState.ipcHandlers.get(ch)
      if (!handler) throw new Error(`No handler registered for '${ch}'`)
      return handler({ sender: mainWindow.webContents }, ...args)
    },
    send: () => {},
    on: (ch, fn) => {
      if (!mainListeners.has(ch)) mainListeners.set(ch, new Set())
      mainListeners.get(ch).add(fn)
    },
    removeListener: (ch, fn) => mainListeners.get(ch)?.delete(fn),
    sendSync: () => serverContext('cn')
  })

  const prevWindow = globalThis.window
  const prevResizeObserver = globalThis.ResizeObserver
  const prevLocalStorage = globalThis.localStorage
  const unhandledRejections = []
  const onUnhandled = err => unhandledRejections.push(err)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => {
    process.removeListener('unhandledRejection', onUnhandled)
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevResizeObserver === undefined) delete globalThis.ResizeObserver
    else globalThis.ResizeObserver = prevResizeObserver
    if (prevLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevLocalStorage
  })

  const storageMap = new Map()
  globalThis.localStorage = {
    getItem: k => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: k => storageMap.delete(k)
  }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }

  // 1. 接入主窗口 faustusStore.listen 监听浮士德事件
  globalThis.window = { electronAPI: mainPreloadApi }
  const electronApiUrl = `${pathToFileURL(path.join(ROOT, 'src/api/electron.js')).href}?main=${Date.now()}`
  const { electronApi: mainElectronApi } = await import(electronApiUrl)
  // 注入主窗口 electronApi 给 faustusStore
  setActivePinia(createPinia())
  const { useFaustusStore } = await import('../src/domains/faustus/faustusStore.js')
  const store = useFaustusStore()
  const previewNavigations = []
  // 让 faustusStore 通过当前 window.electronAPI（mainPreloadApi）监听
  const disposeStore = store.listen({ onBatchPreviewReady: payload => previewNavigations.push(payload) })
  assert.equal(typeof mainElectronApi.faustus.onEvent, 'function')

  // 2. 编译并挂载真实 FaustusRepriceOverlayView.vue（绑定 overlayPreloadApi）
  globalThis.window = { electronAPI: overlayPreloadApi }
  const overlayElectronApiUrl = `${pathToFileURL(path.join(ROOT, 'src/api/electron.js')).href}?overlay=${Date.now()}`
  const { electronApi: overlayElectronApi } = await import(overlayElectronApiUrl)

  const sfcSource = readRepo('src/domains/faustus/FaustusRepriceOverlayView.vue')
  const { descriptor } = parseSfc(sfcSource, { filename: 'FaustusRepriceOverlayView.vue' })
  const compiledScript = compileScript(descriptor, { id: 'faustus-overlay-e2e', inlineTemplate: false })
  const compiledTemplate = compileTemplate({
    source: descriptor.template.content,
    filename: 'FaustusRepriceOverlayView.vue',
    id: 'faustus-overlay-e2e',
    compilerOptions: { bindingMetadata: compiledScript.bindings }
  })

  const toVueDestructure = specifiers => specifiers.replace(/\s+as\s+/g, ': ')
  const setupCode = compiledScript.content
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, (_m, spec) => `const {${toVueDestructure(spec)}} = Vue`)
    .replace(/import\s*\{\s*electronApi\s*\}\s*from\s*['"][^'"]+['"]/, '')
    .replace(/import\s*\{\s*useOverlayFontScale\s*\}\s*from\s*['"][^'"]+['"]/, '')
    .replace(/import\s*\{[^}]+\}\s*from\s*['"][^'"]+overlayInteractiveRects['"]/, '')
    .replace(/import\s*\{\s*createOverlayDrag\s*\}\s*from\s*['"][^'"]+useOverlayDrag['"]/, '')
    .replace(/export\s+default\s+/, 'return ')
  const renderCode = compiledTemplate.code
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, (_m, spec) => `const {${toVueDestructure(spec)}} = Vue`)
    .replace(/export\s+function\s+render/, 'return function render')

  const compDef = new Function(
    'Vue', 'electronApi', 'useOverlayFontScale', 'collectVisibleInteractiveRects', 'serializeInteractiveRects', 'createOverlayDrag',
    setupCode
  )(
    Vue,
    overlayElectronApi,
    () => ({ ready: Promise.resolve() }),
    () => [{ x: 40, y: 10, width: 136, height: 52 }, { x: 182, y: 10, width: 136, height: 52 }],
    rects => JSON.stringify(rects),
    () => ({ pointerDown() {}, pointerMove() {}, pointerUp() {}, dispose() {} })
  )
  compDef.render = new Function('Vue', renderCode)(Vue)

  const createNode = (type, text = '') => ({
    type,
    text,
    props: {},
    children: [],
    parent: null,
    getBoundingClientRect: () => ({ width: 332, height: 72, left: 0, top: 0, right: 332, bottom: 72 })
  })
  const renderer = Vue.createRenderer({
    createElement: type => createNode(type),
    createText: text => createNode('text', text),
    createComment: () => createNode('comment'),
    setText: (target, text) => { target.text = text },
    setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, _prev, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(idx < 0 ? parent.children.length : idx, 0, target)
    },
    remove(target) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
    },
    parentNode: target => target.parent,
    nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })

  const findNodes = (node, pred, out = []) => {
    if (!node) return out
    if (pred(node)) out.push(node)
    for (const child of node.children || []) findNodes(child, pred, out)
    return out
  }

  const root = createNode('root')
  const app = renderer.createApp(compDef)
  app.mount(root)
  // 等待 onMounted 异步拉取 getOverlayState 完成
  await new Promise(resolve => setTimeout(resolve, 20))
  await Vue.nextTick()

  const buttons = findNodes(root, n => n.type === 'button')
  assert.equal(buttons.length, 2, '浮窗必须渲染「批量改价」与「批量上架」两个按钮')
  const batchBtn = buttons[1]
  assert.equal(batchBtn.props['aria-label'], '批量上架')
  assert.equal(typeof batchBtn.props.onPointerdown, 'function')

  // 场景 A：点击浮窗「批量上架」 -> 触发扫描 -> 推送 batch-list-preview-ready -> 主窗切到 batch-list 标签并导航
  batchBtn.props.onPointerdown({ button: 0, stopPropagation() {}, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 40))
  await Vue.nextTick()

  assert.equal(store.activeTab, 'batch-list', '浮窗点击批量上架扫描完成后必须切换到 batch-list 标签页')
  assert.equal(store.batchListingItems.length, 1)
  assert.equal(store.batchListingItems[0].itemName, '伏击圣甲虫')
  assert.equal(previewNavigations.length, 1)
  assert.ok(mainActivations.some(a => a?.source === 'faustus-batch-scan-finish'))

  // 场景 B：浮窗点击「批量上架」但背包定位失败 -> 推送 batch-list-scan-error + 透传错误文案 + 唤醒主窗并切到 batch-list 标签
  store.setActiveTab('reprice')
  scanBehavior = 'fail-no-grid'
  batchBtn.props.onPointerdown({ button: 0, stopPropagation() {}, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 40))
  await Vue.nextTick()

  assert.equal(store.activeTab, 'batch-list', '浮窗扫描失败时也必须切到 batch-list 标签页展示失败原因')
  assert.equal(store.batchListingState.status, 'failed')
  assert.equal(store.batchListingState.reasonCode, 'scan_failed')
  assert.match(store.batchListingState.errorMessage, /无法定位原生 12×5 背包网格/)
  assert.equal(previewNavigations.length, 2)
  assert.ok(mainActivations.some(a => a?.source === 'faustus-batch-scan-error'))
  assert.match(String(batchBtn.props.title || ''), /无法定位原生 12×5 背包网格/)

  // 场景 C：主进程未注册通道时 IPC reject -> 浮窗捕获异常不产生 unhandledRejection 且写入可读提示
  simulateMissingHandler = true
  batchBtn.props.onPointerdown({ button: 0, stopPropagation() {}, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 40))
  await Vue.nextTick()

  assert.equal(unhandledRejections.length, 0, '浮窗 IPC 异常绝不能产生未捕获 Promise 拒绝')
  assert.match(String(batchBtn.props.title || ''), /No handler registered/)
  assert.equal(batchBtn.props.disabled, false, '失败后按钮必须恢复可点击状态，不能卡在扫描中')

  app.unmount()
  disposeStore()
})

test('批量上架高权限操作 ID 必须与 elevatedAutomation 白名单及 host.py OPERATION_SPECS 完全一致，且原因码有中文标签', () => {
  const serviceSrc = readRepo('electron/modules/faustus/batchListingService.js')
  const hostSrc = readRepo('src/assets/elevated-automation-host/host.py')
  const opIds = [...serviceSrc.matchAll(/operationId:\s*'([^']+)'/g)].map(m => m[1])
  assert.deepEqual(opIds, ['bag.auto-stash', 'faustus.repricing'])
  for (const opId of opIds) {
    assert.equal(ELEVATED_OPERATION_IDS.includes(opId), true, `batchListingService 使用了未注册的高权限操作 ID: ${opId}`)
    assert.match(hostSrc, new RegExp(`"${opId.replace(/\./g, '\\.')}"\\s*:\\s*OperationSpec\\(`), `host.py 缺少高权限操作定义: ${opId}`)
  }
  assert.equal(formatFaustusBatchReasonCode('scan_failed'), '扫描背包失败')
  assert.equal(formatFaustusBatchReasonCode('start_failed'), '启动批量上架失败')
})
