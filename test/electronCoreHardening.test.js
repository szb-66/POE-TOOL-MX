import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'

import {
  buildCraftingRuntimeConfig,
  buildMapRollingRuntimeConfig
} from '../shared/craftingRuntimeConfig.js'
import { ElevatedAutomationBroker } from '../electron/modules/elevatedAutomation/broker.js'
import {
  LOCAL_MEDIA_SCHEME,
  buildLocalMediaUrl,
  resolveLocalMediaFile
} from '../electron/modules/window/localMediaProtocol.js'
import { importOverlayBackgroundAsync } from '../electron/modules/window/backgroundImport.js'
import { FileWatcher } from '../electron/modules/watcher/fileWatcher.js'
import {
  createEventLineParser,
  createTailBuffer
} from '../electron/modules/python/pythonEventProcess.js'
import { SanctumControlOverlay } from '../electron/modules/sanctum/controlOverlay.js'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const readRepoFile = (relPath) => fs.readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

test('craftingRuntimeConfig 构建 items/map 结构化配置并拒绝非法注入输入', () => {
  const base = {
    serverId: 'international',
    language: 'en',
    globalShortcuts: { end: 'F12' },
    currencyPositions: { alteration: { x: 10.9, y: 20.4 } },
    itemPosition: { x: 300.2, y: 400.8 },
    actionPosition: { x: 12, y: 34 },
    filePaths: { itemInfoFile: 'C:\\tmp\\item_info.txt', itemInfoResultFile: 'C:\\tmp\\item_info_result.json' },
    dpiScale: 4.5,
    preset: {
      checkInitialItem: false,
      moduleTwo: { enabled: true, mode: 'alteration', enableAugmentation: true, enableRegal: true, affixGroups: [] },
      moduleThree: { enabled: true, socket: { enabled: true, count: 6 }, link: { enabled: true, count: 6 }, color: { enabled: true, red: 2, green: 2, blue: 2 } },
      moduleEldritch: { enabled: true, source: 'eater', tier: 2, targets: [] }
    }
  }
  const itemCfg = buildCraftingRuntimeConfig(base)
  assert.equal(itemCfg.schemaVersion, 1)
  assert.equal(itemCfg.mode, 'items')
  assert.equal(itemCfg.dpiScaleFactor, 3)
  assert.equal(itemCfg.shortcuts.pynputStop, '<f12>')
  assert.deepEqual(itemCfg.positions.currencies.alteration, { x: 10, y: 20 })
  assert.equal(itemCfg.crafting.checkInitialItem, false)
  assert.equal(itemCfg.crafting.affix.enableAugmentation, true)
  assert.equal(itemCfg.crafting.socket.color.blue, 2)
  assert.equal(itemCfg.crafting.eldritch.currency, 'greater-eldritch-ichor')
  assert.ok(itemCfg.currencyExpectedNames.alteration.includes('Orb of Alteration'))

  const mapCfg = buildMapRollingRuntimeConfig({
    ...base,
    inventory: { startPos: { x: 100, y: 200 }, slotSize: { w: 50, h: 50 } },
    mapConfig: { targetKind: 'atlas', method: 'alchemy', match: { blacklist: ['反射'] } },
    recovery: { resumeIndex: 2 }
  })
  assert.equal(mapCfg.schemaVersion, 1)
  assert.equal(mapCfg.mode, 'map')
  assert.equal(mapCfg.gridConfig.startX, 100)
  assert.deepEqual(mapCfg.recoveryConfig, { resumeIndex: 2 })
  assert.ok(mapCfg.mapConfig.match.termExpansions['反射'])

  assert.throws(() => buildCraftingRuntimeConfig({ ...base, language: 'fr' }), /语言/)
  assert.throws(() => buildCraftingRuntimeConfig({ ...base, craftingKind: '";import os#' }), /制作类型/)
  assert.throws(() => buildCraftingRuntimeConfig({ ...base, globalShortcuts: { end: 'F12";bad' } }), /快捷键/)
  assert.throws(() => buildCraftingRuntimeConfig({
    ...base,
    preset: { ...base.preset, moduleThree: { enabled: true, socket: { enabled: true, count: 7 } } }
  }), /插槽数量/)
  assert.throws(() => buildCraftingRuntimeConfig({
    ...base,
    filePaths: { itemInfoFile: 'bad\npath.txt', itemInfoResultFile: 'ok.json' }
  }), /路径无效/)
})

test('ElevatedAutomationBroker 仅透传结构化 config，彻底移除 scriptContent/copyStashTabSelector', async () => {
  const sent = []
  const fakeConnection = Object.assign(new EventEmitter(), {
    closed: false,
    async send(msg) { sent.push(msg) },
    close() { this.closed = true }
  })
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 1234 }),
    connectHost: async () => fakeConnection,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  const runtimeConfig = { schemaVersion: 1, mode: 'items' }
  const child = broker.spawnElevated({
    operationId: 'crafting.items',
    stdin: 'pipe',
    config: runtimeConfig
  })
  await new Promise(resolve => setImmediate(resolve))
  const spawnMsg = sent.find(m => m.type === 'spawn')
  assert.ok(spawnMsg)
  assert.deepEqual(spawnMsg.config, runtimeConfig)
  assert.equal('scriptContent' in spawnMsg, false)
  assert.equal('copyStashTabSelector' in spawnMsg, false)
  assert.throws(() => broker.spawnElevated({ operationId: 'crafting.items', config: 'raw-code' }), /对象/)
  await broker.shutdown()
  assert.equal(child.terminated, true)
})

test('localMediaProtocol 仅允许 userData 内白名单媒体文件，拒绝路径穿越与非法后缀', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-media-proto-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const bgDir = path.join(root, 'backgrounds')
  const tplDir = path.join(root, 'templates')
  const intlTplDir = path.join(root, 'servers', 'international', 'templates')
  fs.mkdirSync(bgDir, { recursive: true })
  fs.mkdirSync(tplDir, { recursive: true })
  fs.mkdirSync(intlTplDir, { recursive: true })

  const bgFile = path.join(bgDir, '背景 图.webp')
  const tplFile = path.join(tplDir, 'stashTitle.png')
  const intlTplFile = path.join(intlTplDir, 'inventoryTitle.png')
  const secretFile = path.join(root, 'secret.png')
  const badExt = path.join(bgDir, 'evil.html')
  fs.writeFileSync(bgFile, Buffer.from('webp'))
  fs.writeFileSync(tplFile, Buffer.from('png'))
  fs.writeFileSync(intlTplFile, Buffer.from('png'))
  fs.writeFileSync(secretFile, Buffer.from('secret'))
  fs.writeFileSync(badExt, '<html></html>')

  const bgUrl = buildLocalMediaUrl('backgrounds', '背景 图.webp')
  assert.ok(bgUrl.startsWith(`${LOCAL_MEDIA_SCHEME}://backgrounds/`))
  assert.equal(resolveLocalMediaFile(bgUrl, { userDataPath: root }).ok, true)
  assert.equal(resolveLocalMediaFile(buildLocalMediaUrl('templates', 'stashTitle.png'), { userDataPath: root }).ok, true)
  assert.equal(resolveLocalMediaFile(buildLocalMediaUrl('templates', 'international/inventoryTitle.png'), { userDataPath: root }).ok, true)

  for (const blocked of [
    `${LOCAL_MEDIA_SCHEME}://backgrounds/..%2Fsecret.png`,
    `${LOCAL_MEDIA_SCHEME}://backgrounds/../secret.png`,
    `${LOCAL_MEDIA_SCHEME}://backgrounds/evil.html`,
    `${LOCAL_MEDIA_SCHEME}://templates/a/b/c.png`,
    `${LOCAL_MEDIA_SCHEME}://unknown/stashTitle.png`,
    'file:///C:/Windows/win.ini'
  ]) {
    assert.equal(resolveLocalMediaFile(blocked, { userDataPath: root }).ok, false, blocked)
  }

  const imported = await importOverlayBackgroundAsync(bgFile, { userDataPath: root, now: () => 999 })
  assert.equal(imported.success, true)
  assert.ok(imported.mediaUrl.startsWith(`${LOCAL_MEDIA_SCHEME}://backgrounds/`))
  assert.equal(resolveLocalMediaFile(imported.mediaUrl, { userDataPath: root }).ok, true)
})

test('FileWatcher 构造无顶层 mkdirSync 副作用，异步读取并清理防抖定时器', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-hardening-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const targetDir = path.join(base, 'lazy-subdir')

  const watcher = new FileWatcher(targetDir)
  assert.equal(fs.existsSync(targetDir), false, '构造 FileWatcher 不应提前创建目录')

  const received = []
  watcher.on('resultFileChanged', (result) => received.push(result))
  watcher.on('fileError', () => {})
  watcher.startFileWatcher({ test: true })
  assert.equal(fs.existsSync(targetDir), true, 'startFileWatcher 应按需创建目录')

  const { itemInfoResultFile } = watcher.getFilePaths()
  // 写入不完整 JSON 不应抛出未捕获异常
  await fs.promises.writeFile(itemInfoResultFile, '{"broken":', 'utf8')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(received.length, 0)

  // 写入有效 JSON 应异步触发 resultFileChanged
  await fs.promises.writeFile(itemInfoResultFile, JSON.stringify({ processed_count: 3 }), 'utf8')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(received.length, 1)
  assert.equal(received[0].processed_count, 3)

  // 停止监听后不再触发事件
  watcher.stopFileWatcher()
  assert.equal(watcher.resultDebounceTimer, null)
  assert.equal(watcher.itemDebounceTimer, null)
  await fs.promises.writeFile(itemInfoResultFile, JSON.stringify({ processed_count: 9 }), 'utf8')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(received.length, 1)
})

test('pythonEventProcess 行流解析防单行超限且尾部环形缓存严格受 64KB 限制', () => {
  const events = []
  const logs = []
  let capturedResult = ''
  const parse = createEventLineParser(
    event => events.push(event),
    line => logs.push(line),
    {
      maxLineBytes: 2048,
      onLine: line => {
        if (line.startsWith('RESULT ')) {
          capturedResult = line
          return true
        }
        return false
      }
    }
  )

  parse('EVENT {"event":"hel')
  parse('lo","n":1}\nRESULT {"ok":true}\n')
  parse('x'.repeat(3000) + '\n')
  parse('EVENT {"event":"after-oversize"}\n')
  parse('plain-log-line')
  parse.flush()

  assert.deepEqual(events, [{ event: 'hello', n: 1 }, { event: 'after-oversize' }])
  assert.equal(capturedResult, 'RESULT {"ok":true}')
  assert.ok(logs.some(line => line.includes('上限')))
  assert.ok(logs.includes('plain-log-line'))

  const tail = createTailBuffer(1024)
  tail.append('A'.repeat(2000))
  tail.append('END')
  assert.ok(Buffer.byteLength(tail.toString(), 'utf8') <= 1024)
  assert.ok(tail.toString().endsWith('END'))
})

test('shortcut IPC 结束捕获时尊重前台门禁且已删除死通道转发', () => {
  const source = readRepoFile('electron/modules/ipc/shortcut.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=function)/g, '')
  const handlers = new Map()
  const onChannels = []
  const registered = new Map([['F2', () => {}]])
  const reRegistered = []
  const scopeState = { scopeEnabled: true, scopeAvailable: true, gameForeground: false }

  const sandbox = {
    ipcMain: {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch) => onChannels.push(ch)
    }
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

  assert.equal(onChannels.includes('shortcut-triggered'), false, '历史死通道 shortcut-triggered 应已移除')
  handlers.get('begin-shortcut-capture')()
  const deferred = handlers.get('end-shortcut-capture')()
  assert.deepEqual(reRegistered, [], '游戏不在前台且门禁开启时不得强行恢复全局快捷键')
  assert.deepEqual([...deferred.deferred], ['F2'])
})

test('FaustusManager stop() 不会对常驻 worker 执行两次终止', async () => {
  const { FaustusManager } = await import('../electron/modules/faustus/manager.js')
  let killCount = 0
  const workerChild = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: { write() {}, end() {} },
    exitCode: null,
    signalCode: null,
    killed: false,
    kill() {
      killCount += 1
      this.killed = true
      this.exitCode = 0
      this.emit('exit', 0, null)
    }
  })
  const manager = new FaustusManager({
    python: {},
    fileWatcher: {},
    getMainWindow: () => null,
    automationLock: { acquire: () => ({ success: true }), release: () => {} }
  })
  manager.worker = workerChild
  manager.child = workerChild
  manager.activeRun = true
  manager.status = { status: 'running', stage: 'scanning', reasonCode: '', processed: 0, total: 1 }

  manager.stop('user')
  assert.equal(killCount, 1, '当 child === worker 时只应终止一次')
  await manager.cleanup()
})

test('SanctumControlOverlay 禁用时不启动 250ms 轮询，启用后启动、禁用后立即清除', () => {
  const listeners = []
  const service = {
    enabled: false,
    running: false,
    state: {},
    getState: () => service,
    subscribe: fn => { listeners.push(fn); return () => {} },
    publish: () => {}
  }
  const detection = {
    getState: () => ({ running: false, foreground: false }),
    subscribe: () => () => {},
    registerConsumer: () => Promise.resolve(),
    unregisterConsumer: () => {}
  }
  const automationLock = {
    getState: () => ({ locked: false }),
    subscribe: () => () => {}
  }

  const overlay = new SanctumControlOverlay({
    service,
    detection,
    automationLock,
    BrowserWindowClass: class {},
    screenApi: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1 }) }
  })
  assert.equal(overlay.timer, null, '模块禁用时不应启动 250ms 常驻定时器')

  service.enabled = true
  overlay.sync()
  assert.notEqual(overlay.timer, null, '模块启用时应启动定时器')

  service.enabled = false
  overlay.sync()
  assert.equal(overlay.timer, null, '模块再次禁用时应清除定时器')

  overlay.destroy()
  assert.equal(overlay.timer, null)
})

test('全仓库 Electron 安全基线：零 webSecurity:false、零高危死 IPC、preload 清理函数与生产不劫持 F12', () => {
  const checkedWindows = [
    'electron/modules/window/manager.js',
    'electron/modules/window/createAppWindow.js',
    'electron/modules/window/mainWindow.js',
    'electron/modules/window/craftingOverlay.js',
    'electron/modules/window/bagOverlay.js',
    'electron/modules/window/storyOverlay.js',
    'electron/modules/window/screenPicker.js',
    'electron/modules/window/debugOverlay.js',
    'electron/modules/chaosRecipe/overlay.js',
    'electron/modules/chaosRecipe/controlOverlay.js',
    'electron/modules/sanctum/controlOverlay.js'
  ]
  for (const file of checkedWindows) {
    assert.doesNotMatch(readRepoFile(file), /webSecurity\s*:\s*false/, `${file} 不应保留 webSecurity: false`)
  }

  const preload = readRepoFile('electron/preload.cjs')
  const overlayPreload = readRepoFile('electron/overlayPreload.cjs')
  const pyIpc = readRepoFile('electron/modules/ipc/python.js')
  const fileIpc = readRepoFile('electron/modules/ipc/file.js')
  const mainJs = readRepoFile('electron/main.js')
  const lifecycleJs = readRepoFile('electron/bootstrap/lifecycle.js')
  const servicesJs = readRepoFile('electron/bootstrap/createServices.js')
  const registerAllIpcJs = readRepoFile('electron/bootstrap/registerAllIpc.js')
  const mainWindowJs = readRepoFile('electron/modules/window/mainWindow.js')
  const bagIpcJs = readRepoFile('electron/modules/ipc/bag.js')

  // Wave 2A 架构守卫：入口精简化、移除 DevTools 私有 API 注入、薄 IPC 绑定层
  assert.ok(mainJs.split(/\r?\n/).length < 200, 'electron/main.js 应保持精简入口 (< 200 行)')
  assert.doesNotMatch(mainWindowJs, /InspectorView|devToolsWebContents/, '不应注入 Chromium DevTools 私有 API')
  assert.doesNotMatch(readRepoFile('electron/modules/window/manager.js'), /InspectorView|devToolsWebContents/)
  assert.ok(bagIpcJs.split(/\r?\n/).length < 100, 'electron/modules/ipc/bag.js 应保持薄 IPC 绑定层')

  for (const deadChannel of ['execute-python', 'save-file', 'read-file']) {
    assert.doesNotMatch(preload, new RegExp(deadChannel))
    assert.doesNotMatch(pyIpc, new RegExp(deadChannel))
    assert.doesNotMatch(fileIpc, new RegExp(deadChannel))
  }
  for (const deadPicker of ['getScreenPickerContext', 'submitScreenCoordinate', 'submitScreenRegion', 'cancelScreenCoordinatePicker']) {
    assert.doesNotMatch(preload, new RegExp(`\\b${deadPicker}\\b`))
  }
  for (const listener of [
    'onShortcutTriggered', 'onInitShortcuts', 'onPythonScriptOutput', 'onUpdateOverlay',
    'onUpdateOverlaySettings', 'onScriptStopped', 'onWindowMaximized', 'onUpdateDebugOverlay'
  ]) {
    const idx = preload.indexOf(`${listener}:`)
    assert.ok(idx >= 0, listener)
    const snippet = preload.slice(idx, idx + 260)
    assert.match(snippet, /return \(\) => ipcRenderer\.removeListener/, `${listener} 应返回 removeListener 清理函数`)
  }

  assert.doesNotMatch(overlayPreload, /'poe-account-|'pob-export-|'config-transfer:|'select-overlay-background|'feedback:/)
  assert.match(lifecycleJs, /if\s*\(\s*!app\.isPackaged\s*\)\s*\{[\s\S]*globalShortcut\.register\('F12'/)
  assert.doesNotMatch(registerAllIpcJs, /setInterval\(synchronizeLocalization,\s*500\)/)
  assert.doesNotMatch(servicesJs, /scripts\/generateServerTradeCatalog\.js/)
  assert.match(servicesJs, /\.\.\/modules\/priceCheck\/catalogGenerator\.js/)
  assert.match(readRepoFile('electron/modules/python/process.js'), /execFileAsync\('taskkill',\s*\['\/F',\s*'\/T',\s*'\/PID'/)
  assert.doesNotMatch(readRepoFile('electron/modules/python/process.js'), /\bspawn\b/)
  const resultBlock = fileIpc.slice(fileIpc.indexOf('const result = {'), fileIpc.indexOf('const currentResult ='))
  assert.equal((resultBlock.match(/\bisLegendary\b/g) || []).length, 1, 'file.js result 对象不应存在重复键 isLegendary')
})

test('Wave 2A：window/manager.js 门面导出完整、DevTools 无私有 API 注入且辖区零裸空 catch', async () => {
  const managerSrc = readRepoFile('electron/modules/window/manager.js')
  const expectedExports = [
    'configureWindowActivation', 'restoreMainWindowToForeground', 'activateGameWindow', 'describeGameActivationFailure',
    'createMainWindow', 'getMainWindow', 'setDevToolsVisible', 'getDevToolsVisible', 'toggleDevTools', 'minimizeMainWindowForAutomation',
    'configureOverlayOutsideClickCloser', 'createOverlayWindow', 'closeOverlayWindow', 'armOverlayOutsideClickClose',
    'disarmOverlayOutsideClickClose', 'getOverlayWindow', 'setCraftingOverlayDragging', 'moveCraftingOverlayTo',
    'createBagStashOverlayWindow', 'updateBagStashOverlay', 'getBagStashOverlayWindow', 'closeBagStashOverlayWindow',
    'createStoryOverlayWindow', 'resizeStoryOverlay', 'setStoryOverlayDragging', 'getStoryOverlayDividerBounds',
    'setStoryOverlayDividerDragging', 'moveStoryOverlayDividerTo', 'moveStoryOverlayTo', 'setStoryOverlayOpacity',
    'updateStoryOverlayLayout', 'updateStoryOverlay', 'getStoryOverlaySnapshot', 'getStoryOverlayDividerRatio',
    'closeStoryOverlayWindow', 'getStoryOverlayWindow',
    'pickScreenCoordinate', 'pickScreenRegion', 'getScreenPickerContext', 'submitCoordinatePickerPoint',
    'submitScreenPickerRegion', 'cancelCoordinatePicker',
    'createDebugWindow', 'closeDebugWindow', 'getDebugWindow'
  ]
  for (const name of expectedExports) {
    assert.ok(managerSrc.includes(name), `window/manager.js 缺少导出 ${name}`)
  }

  const dirs = [
    'electron/bootstrap',
    'electron/modules/ipc',
    'electron/modules/window',
    'electron/modules/system',
    'electron/modules/python',
    'electron/modules/watcher',
    'electron/modules/bag'
  ]
  const files = ['electron/main.js']
  for (const d of dirs) {
    for (const f of fs.readdirSync(path.join(repoRoot, d))) {
      if (f.endsWith('.js')) files.push(`${d}/${f}`)
    }
  }
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g
  for (const file of files) {
    assert.doesNotMatch(readRepoFile(file), emptyCatchRe, `${file} 不应保留未说明的裸空 catch`)
  }
})

test('Wave 2A：createMainWindowController 支持 DevTools 切换与 did-fail-load 结构化告警', async () => {
  const { createMainWindowController } = await import('../electron/modules/window/mainWindow.js')
  let devToolsOpened = false
  let closedCallbackCount = 0
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    class FakeWindow extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = new EventEmitter()
        this.webContents.send = () => {}
        this.webContents.reload = () => {}
        this.webContents.isDevToolsOpened = () => devToolsOpened
        this.webContents.openDevTools = () => { devToolsOpened = true }
        this.webContents.closeDevTools = () => { devToolsOpened = false }
      }
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      isMaximized() { return false }
      isFullScreen() { return false }
      isAlwaysOnTop() { return false }
      getBounds() { return { x: 0, y: 0, width: 1200, height: 800 } }
      setAlwaysOnTop() {}
      loadFile() {}
      loadURL() {}
    }

    const ctrl = createMainWindowController({
      BrowserWindow: FakeWindow,
      screen: { getAllDisplays: () => [] },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
      loadWindowState: () => ({}),
      saveWindowState: () => {},
      onMainWindowClosed: () => { closedCallbackCount += 1 }
    })
    const win = ctrl.createMainWindow()
    assert.equal(ctrl.getMainWindow(), win)
    assert.equal(ctrl.toggleDevTools(), true)
    assert.equal(ctrl.getDevToolsVisible(), true)
    assert.equal(ctrl.toggleDevTools(), false)

    win.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'file:///index.html', true)
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0][1].errorCode, -105)

    win.emit('closed')
    assert.equal(ctrl.getMainWindow(), null)
    assert.equal(closedCallbackCount, 1)
  } finally {
    console.warn = origWarn
  }
})

test('Wave 2A：BagRuntimeController 实例隔离状态并在配置回滚失败时记录诊断告警', async () => {
  const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')
  const makeCtrl = () => new BagRuntimeController({
    app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => repoRoot },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    screen: { getAllDisplays: () => [] }
  })

  const a = makeCtrl()
  const b = makeCtrl()
  a.latestConfig = { inventory: { emptySlotThreshold: 3 }, fixed_timing: {} }
  b.latestConfig = { inventory: { emptySlotThreshold: 3 }, fixed_timing: {} }
  a.updateEmptySlotThreshold(6)
  assert.equal(a.latestConfig.inventory.emptySlotThreshold, 6)
  assert.equal(b.latestConfig.inventory.emptySlotThreshold, 3, '不同控制器实例不应共享模块级状态')

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    a.moduleRunning = true
    a.latestConfig = {
      module_enabled: true,
      allflame_receiver_enabled: false,
      templates: { stash_title: 'a.png', inventory_title: 'b.png' },
      inventory: { startPos: { x: 1, y: 1 }, slotSize: { w: 10, h: 10 }, emptySlotThreshold: 3 }
    }
    a.interfaceDetection = {
      updateConfig: async () => { throw new Error('ipc-broken') }
    }
    const res = await a.updateInterfaceConfig({
      templates: { stashTitle: 'a.png', inventoryTitle: 'b.png' },
      matchThreshold: 0.85
    })
    assert.equal(res.success, false)
    assert.ok(warnings.some(args => String(args[0]).includes('[bag]')), '回滚失败应输出诊断告警')
  } finally {
    console.warn = origWarn
  }
})
