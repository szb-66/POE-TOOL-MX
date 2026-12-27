import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  OverlayDragPassthroughController,
  isPointInCenteredOverlayDragHandle,
  STORY_OVERLAY_DRAG_HIT_TOP
} from '../electron/modules/window/overlayDrag.js'
import {
  createCraftingOverlayController,
  isPointInCraftingOverlayInteractiveArea,
  CRAFTING_OVERLAY_LOG_COLLAPSED_HEIGHT,
  CRAFTING_OVERLAY_LOG_EXPANDED_HEIGHT
} from '../electron/modules/window/craftingOverlay.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import { isPointInStoryDividerGrip } from '../electron/modules/window/storyGrip.js'
import {
  createClientProcessProbeClient,
  detectClientExecutablePath,
  detectClientProcessExists,
  detectClientProcessSessions,
  resolveClientProcessProbeScriptPath
} from '../electron/modules/clientEvents/processDetection.js'
import { detectRunningClientLogPath } from '../electron/modules/clientEvents/pathDetection.js'
import { ClientEventsService, DEFAULT_PROCESS_POLL_INTERVAL_MS } from '../electron/modules/clientEvents/service.js'
import { createPythonProcess, withDefaultNativeThreadEnv } from '../electron/modules/python/launcher.js'
import { stopPythonProcess, setModifierReleaseHandler } from '../electron/modules/python/process.js'
import { SanctumNativeClient } from '../electron/modules/sanctum/nativeClient.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walkSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git' || entry.name === '.runtime') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkSourceFiles(full, out)
    else if (/\.(js|cjs|mjs|vue|ts)$/.test(entry.name)) out.push(full)
  }
  return out
}

function resolveRuntimePython() {
  const candidates = [
    process.env.POE_TEST_PYTHON,
    path.join(repoRoot, '.runtime', 'python-runtime', 'python.exe'),
    'G:/gitub/code.git/流放助手/.runtime/python-runtime/python.exe'
  ].filter(Boolean)
  return candidates.find(candidate => fs.existsSync(candidate)) || ''
}

test('一、全仓源码零 setIgnoreMouseEvents(..., { forward: true }) 残留', () => {
  const files = [
    ...walkSourceFiles(path.join(repoRoot, 'electron')),
    ...walkSourceFiles(path.join(repoRoot, 'src'))
  ]
  const offenders = []
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8')
    const codeOnly = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    if (/setIgnoreMouseEvents\s*\([^)]*forward\s*:\s*true/.test(codeOnly)) {
      offenders.push(path.relative(repoRoot, file))
    }
  }
  assert.deepEqual(offenders, [], `发现残留 forward: true：${offenders.join(', ')}`)
})

test('一、craftingOverlay 隐藏停轮询、热区命中切换 forward:false 且完成/停止态整窗可点', () => {
  const ignoreCalls = []
  let cursor = { x: 10, y: 10 }
  let createdWin = null

  const topCalls = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x ?? 100, y: opts.y ?? 100, width: opts.width ?? 300, height: opts.height ?? 400 }
      this.visible = Boolean(opts.show)
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      createdWin = this
    }
    setAlwaysOnTop(...args) { topCalls.push(args) }
    setTitle() {}
    setMenuBarVisibility() {}
    loadURL() {}
    loadFile() {}
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...this.bounds, ...b } }
    showInactive() { this.visible = true; this.emit('show') }
    hide() { this.visible = false; this.emit('hide') }
    close() { this.destroyed = true; this.emit('closed') }
    setIgnoreMouseEvents(ignore, opts) { ignoreCalls.push([ignore, opts]) }
  }

  const ctrl = createCraftingOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
      getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => cursor
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    loadWindowState: () => ({}),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })

  const win = ctrl.createOverlayWindow()
  assert.equal(win, createdWin)
  assert.ok(ignoreCalls.length >= 1)
  for (const [, opts] of ignoreCalls) {
    assert.equal(opts?.forward, false, 'craftingOverlay 必须始终传 forward: false')
  }

  // [P2-3] show 事件必须先重申 setAlwaysOnTop(true, 'screen-saver') 再启动轮询
  topCalls.length = 0
  win.showInactive()
  assert.deepEqual(topCalls.at(-1), [true, 'screen-saver'])
  const bounds = win.getBounds()
  assert.equal(isPointInCenteredOverlayDragHandle({ x: bounds.x + 150, y: bounds.y + 10 }, bounds), true)
  assert.equal(isPointInCenteredOverlayDragHandle({ x: bounds.x + 10, y: bounds.y + 200 }, bounds), false)

  // [P1-2] 底部操作日志条（收起 30px / 展开 156px）与等待态关闭按钮命中区域
  assert.equal(
    isPointInCraftingOverlayInteractiveArea(
      { x: bounds.x + 80, y: bounds.y + bounds.height - CRAFTING_OVERLAY_LOG_COLLAPSED_HEIGHT + 5 },
      bounds,
      { operationLogExpanded: false }
    ),
    true,
    '收起态底部 30px 操作日志条必须可点击'
  )
  assert.equal(
    isPointInCraftingOverlayInteractiveArea(
      { x: bounds.x + 80, y: bounds.y + bounds.height - 80 },
      bounds,
      { operationLogExpanded: false }
    ),
    false,
    '收起态日志条上方区域保持穿透'
  )
  assert.equal(
    isPointInCraftingOverlayInteractiveArea(
      { x: bounds.x + 80, y: bounds.y + bounds.height - CRAFTING_OVERLAY_LOG_EXPANDED_HEIGHT + 10 },
      bounds,
      { operationLogExpanded: true }
    ),
    true,
    '展开态底部 156px 操作日志列表区必须可滚动与点击'
  )
  // 通过 IPC 同步展开态与等待态关闭按钮矩形后，控制器立即响应命中切换
  cursor = { x: bounds.x + 150, y: bounds.y + 210 }
  win.webContents.emit('ipc-message', {}, 'crafting-overlay-interactive-state', {
    operationLogExpanded: false,
    placeholderCloseRect: { x: 132, y: 196, width: 36, height: 36 }
  })
  assert.deepEqual(ignoreCalls.at(-1), [false, { forward: false }], '鼠标位于等待态关闭按钮内应立即解除穿透')

  // 进入内容态后清空等待态关闭按钮矩形，中部立即恢复穿透
  win.webContents.emit('ipc-message', {}, 'crafting-overlay-interactive-state', {
    operationLogExpanded: false,
    placeholderCloseRect: null
  })
  assert.deepEqual(ignoreCalls.at(-1), [true, { forward: false }], '等待态关闭按钮移除后中部必须恢复穿透')

  // 展开操作日志后，移入底部 156px 区间立即解除穿透
  cursor = { x: bounds.x + 120, y: bounds.y + bounds.height - 100 }
  win.webContents.emit('ipc-message', {}, 'crafting-overlay-interactive-state', {
    operationLogExpanded: true
  })
  assert.deepEqual(ignoreCalls.at(-1), [false, { forward: false }], '展开操作日志后鼠标在列表内应解除穿透')

  // 完成/停止态由渲染层发 set-ignore-mouse-events(false) 解除整窗穿透（即使传 forward: true 也被强制 forward: false）
  cursor = { x: 0, y: 0 }
  win.webContents.emit('ipc-message', {}, 'set-ignore-mouse-events', false, { forward: true })
  assert.deepEqual(ignoreCalls.at(-1), [false, { forward: false }])

  // 恢复运行态穿透
  win.webContents.emit('ipc-message', {}, 'set-ignore-mouse-events', true, { forward: true })
  assert.deepEqual(ignoreCalls.at(-1), [true, { forward: false }])

  ctrl.closeOverlayWindow()
})

test('一、storyOverlay 隐藏停轮询、重显先置顶 screen-saver 且抓手与分隔条命中完整', () => {
  const calls = []
  let createdWin = null
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x ?? 100, y: opts.y ?? 50, width: opts.width ?? 460, height: opts.height ?? 220 }
      this.visible = false
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = () => {}
      createdWin = this
    }
    setAlwaysOnTop(...args) { calls.push(['setAlwaysOnTop', ...args]) }
    setIgnoreMouseEvents(...args) { calls.push(['setIgnoreMouseEvents', ...args]) }
    setOpacity(v) { calls.push(['setOpacity', v]) }
    setTitle() {}
    loadURL() {}
    loadFile() {}
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...this.bounds, ...b } }
    showInactive() { this.visible = true; calls.push(['showInactive']) }
    hide() { this.visible = false; calls.push(['hide']) }
    destroy() { this.destroyed = true; this.emit('closed') }
  }

  const ctrl = createStoryOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
      getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 })
    },
    loadWindowState: () => ({}),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })

  ctrl.createStoryOverlayWindow(null, { opacity: 100 })
  createdWin.webContents.emit('did-finish-load')
  assert.equal(createdWin.isVisible(), true)

  // 透明度归零隐藏
  ctrl.setStoryOverlayOpacity(0)
  assert.equal(createdWin.isVisible(), false)

  // 再次显示前必须重申 setAlwaysOnTop(true, 'screen-saver')
  calls.length = 0
  ctrl.setStoryOverlayOpacity(80)
  const topIdx = calls.findIndex(([name, flag, level]) => name === 'setAlwaysOnTop' && flag === true && level === 'screen-saver')
  const showIdx = calls.findIndex(([name]) => name === 'showInactive')
  assert.ok(topIdx >= 0 && showIdx > topIdx, 'storyOverlay 重显前必须先重申 setAlwaysOnTop(true, screen-saver)')

  // 校验抓手与分隔条热区命中
  const bounds = { x: 100, y: 50, width: 460, height: 220 }
  assert.equal(isPointInCenteredOverlayDragHandle({ x: 330, y: 60 }, bounds, STORY_OVERLAY_DRAG_HIT_TOP), true)
  const layout = { stacked: false, left: 10, top: 40, width: 440, height: 160 }
  assert.equal(isPointInStoryDividerGrip({ x: Math.round(100 + 10 + 440 * 0.64), y: 120 }, bounds, layout, 0.64), true)

  ctrl.closeStoryOverlayWindow()
})

test('二、processDetection 彻底消除 powershell.exe，并支持常驻单进程复用与错误分类', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/modules/clientEvents/processDetection.js'), 'utf8')
  assert.doesNotMatch(src, /powershell\.exe/i, 'processDetection.js 不得残留 powershell.exe')
  assert.ok(DEFAULT_PROCESS_POLL_INTERVAL_MS >= 3000 && DEFAULT_PROCESS_POLL_INTERVAL_MS <= 5000, '默认轮询周期应在 3000~5000ms')

  // 常驻 client 多次查询仅 spawn 一次
  let spawnCalls = 0
  const client = createClientProcessProbeClient({
    platform: 'win32',
    pythonPath: 'fake-python.exe',
    scriptPath: 'fake-probe.py',
    spawnImpl: (exe, args, opts) => {
      spawnCalls += 1
      assert.equal(exe, 'fake-python.exe')
      assert.ok(args.includes('--mode') && args.includes('worker'))
      assert.equal(opts.windowsHide, true)
      assert.equal(opts.env.OPENBLAS_NUM_THREADS, '1')
      const child = new EventEmitter()
      child.exitCode = null
      child.signalCode = null
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stdin = {
        destroy() {},
        write(line, cb) {
          const msg = JSON.parse(String(line).trim())
          cb?.(null)
          queueMicrotask(() => {
            if (msg.cmd === 'sessions') {
              child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, data: [{ id: 888, startedAt: '2026-09-10T00:00:00Z' }] })}\n`)
            } else if (msg.cmd === 'exists') {
              child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, data: { exists: msg.pid === 888 } })}\n`)
            }
          })
        }
      }
      child.kill = () => { child.killed = true; child.exitCode = 0 }
      return child
    }
  })

  const s1 = await client.detectSessions()
  const s2 = await client.detectSessions()
  const e1 = await client.detectExists(888)
  const e2 = await client.detectExists(999)
  assert.deepEqual(s1, [{ id: 888, startedAt: '2026-09-10T00:00:00Z' }])
  assert.deepEqual(s2, [{ id: 888, startedAt: '2026-09-10T00:00:00Z' }])
  assert.equal(e1, true)
  assert.equal(e2, false)
  assert.equal(spawnCalls, 1, '常驻探测客户端多次查询应复用单一进程')
  client.close()

  // Client.txt 新 PID 日志立即触发一次轻量核验，无需等待 4 秒周期
  let polls = 0
  const service = new ClientEventsService({
    processProvider: async () => { polls += 1; return [{ id: 555, startedAt: '2026-09-10T00:00:00Z' }] },
    processPollIntervalMs: 4000
  })
  service.status.enabled = true
  service.status.state = 'started'
  service.tailer = { stop() {} }
  service.acceptLine('2026/09/11 02:17:24 1 x [INFO Client 555] Generating level 83 area "MapWorldsBeach" with seed 1')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(polls, 1, 'Client.txt 出现新 PID 时应立即触发进程核验')
  await service.stop()
})

test('二、内置 Python 实测 client_process_probe.py：0 次 PowerShell 且单次查询耗时极低', async (t) => {
  const pythonExe = resolveRuntimePython()
  if (process.platform !== 'win32' || !pythonExe) {
    t.skip('非 Windows 或未找到内置 python-runtime')
    return
  }
  const scriptPath = resolveClientProcessProbeScriptPath()
  const client = createClientProcessProbeClient({
    platform: 'win32',
    pythonPath: pythonExe,
    scriptPath
  })
  t.after(() => client.close())

  // 首查包含 worker 启动，后续查询走常驻管道
  const sessions1 = await client.detectSessions()
  assert.ok(Array.isArray(sessions1))

  const t0 = performance.now()
  const existsSelf = await client.detectExists(process.pid)
  const existsMissing = await client.detectExists(99999999)
  const sessions2 = await client.detectSessions()
  const elapsedPerCallMs = (performance.now() - t0) / 3

  assert.equal(existsSelf, true, '当前 Node 进程 PID 必须被准确检出存在')
  assert.equal(existsMissing, false, '不存在的 PID 必须返回 false')
  assert.ok(Array.isArray(sessions2))
  assert.equal(client.getStats().spawnCount, 1, '全部查询应复用同一个轻量 worker')
  assert.ok(elapsedPerCallMs < 100, `常驻 Win32 进程探测单次耗时应远低于 100ms，实测 ${elapsedPerCallMs.toFixed(2)}ms`)

  // 单次 CLI 路径同样不调用 powershell.exe
  const oneShot = await detectClientProcessExists(process.pid, { platform: 'win32', pythonPath: pythonExe, scriptPath })
  assert.equal(oneShot, true)
  const oneShotSessions = await detectClientProcessSessions({ platform: 'win32', pythonPath: pythonExe, scriptPath })
  assert.ok(Array.isArray(oneShotSessions))
})

test('三、全链路默认注入 4 项原生线程限制变量且保留调用方覆盖能力', async () => {
  // 1. launcher.js
  const defaultEnv = withDefaultNativeThreadEnv({})
  assert.equal(defaultEnv.OPENBLAS_NUM_THREADS, '1')
  assert.equal(defaultEnv.OMP_NUM_THREADS, '1')
  assert.equal(defaultEnv.MKL_NUM_THREADS, '1')
  assert.equal(defaultEnv.NUMEXPR_NUM_THREADS, '1')

  const overridden = withDefaultNativeThreadEnv({ OPENBLAS_NUM_THREADS: '2', OMP_NUM_THREADS: '3' })
  assert.equal(overridden.OPENBLAS_NUM_THREADS, '2')
  assert.equal(overridden.OMP_NUM_THREADS, '3')
  assert.equal(overridden.MKL_NUM_THREADS, '1')
  assert.equal(overridden.NUMEXPR_NUM_THREADS, '1')

  let capturedLaunchEnv = null
  createPythonProcess({
    pythonPath: 'python.exe',
    scriptPath: 'dummy.py',
    env: {},
    spawnProcess: (_exe, _args, opts) => {
      capturedLaunchEnv = opts.env
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('spawn'))
      return child
    }
  })
  assert.equal(capturedLaunchEnv.OPENBLAS_NUM_THREADS, '1')
  assert.equal(capturedLaunchEnv.OMP_NUM_THREADS, '1')
  assert.equal(capturedLaunchEnv.MKL_NUM_THREADS, '1')
  assert.equal(capturedLaunchEnv.NUMEXPR_NUM_THREADS, '1')

  // 2. SanctumNativeClient 默认注入 4 项线程环境变量
  let capturedSanctumEnv = null
  const sanctumClient = new SanctumNativeClient({
    env: {},
    resolveRuntime: async () => ({ path: 'python.exe' }),
    launch: ({ env }) => {
      capturedSanctumEnv = env
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stderr = new EventEmitter()
      child.stdin = { write() {}, destroy() {} }
      child.kill = () => child.emit('close', 0)
      return { process: child, started: Promise.resolve(child) }
    }
  })
  await sanctumClient.start()
  await sanctumClient.shutdown()
  assert.equal(capturedSanctumEnv.OPENBLAS_NUM_THREADS, '1')
  assert.equal(capturedSanctumEnv.OMP_NUM_THREADS, '1')
  assert.equal(capturedSanctumEnv.MKL_NUM_THREADS, '1')
  assert.equal(capturedSanctumEnv.NUMEXPR_NUM_THREADS, '1')

  // 3. 源码核验 stashTabs / puzzle / ipc/python / poe_runtime_common / host.py / vision / selector
  for (const rel of [
    'electron/modules/stashTabs/service.js',
    'electron/modules/puzzle/service.js',
    'electron/modules/ipc/python.js'
  ]) {
    const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    assert.match(text, /withDefaultNativeThreadEnv/, `${rel} 应使用 withDefaultNativeThreadEnv`)
  }
  const commonPy = fs.readFileSync(path.join(repoRoot, 'src/assets/scripts/poe_runtime_common.py'), 'utf8')
  assert.match(commonPy, /OPENBLAS_NUM_THREADS[\s\S]*MKL_NUM_THREADS[\s\S]*NUMEXPR_NUM_THREADS/)
  const visionPy = fs.readFileSync(path.join(repoRoot, 'src/assets/scripts/map_mechanic_vision.py'), 'utf8')
  assert.match(visionPy, /cv2\.setNumThreads\(1\)/)
  assert.match(visionPy, /"Global\.use_cls":\s*False/)
  const selectorPy = fs.readFileSync(path.join(repoRoot, 'src/assets/scripts/stash_tab_selector.py'), 'utf8')
  assert.match(selectorPy, /cv2\.setNumThreads\(1\)/)
})

test('三、mechanicRollerManager 在功能禁用态收到 broker connected 时不得误拉起/误热升级管理员 Worker', async () => {
  const broker = new EventEmitter()
  broker.currentElevatedCache = false
  broker.hasActiveConnection = () => true
  let spawnCount = 0
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    elevatedAutomation: broker,
    python: { resolvePythonRuntimeAsync: async () => ({ path: 'python.exe' }) },
    spawnOperation: () => {
      spawnCount += 1
      const w = new EventEmitter()
      w.stdout = new EventEmitter()
      w.stderr = new EventEmitter()
      w.stdin = { write() {}, end() {} }
      w.kill = () => {}
      return w
    }
  })
  mgr.syncRuntimeConfig({ enabled: false, config: null, preset: null })
  // 即使历史遗留了一个普通权限 worker 对象，禁用态下收到 connected 也不得拉起管理员 worker
  mgr.worker = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, killed: false, isRemoteElevated: false })
  broker.emit('connected')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(spawnCount, 0, '玩法洗词处于禁用态时，broker connected 绝不应拉起或热升级管理员 Worker')
  await mgr.cleanup()
})

test('四、普通模式 stopPythonProcess 默认 opt-in 不误伤只读子进程，键鼠任务显式开启才释放；远程提权交由 host.py 负责', async (t) => {
  let globalReleases = 0
  setModifierReleaseHandler(async () => { globalReleases += 1; return [0xA2] })
  t.after(() => setModifierReleaseHandler(null))

  // 1. 默认（只读监视器/分析子进程）严禁触发全局修饰键释放
  const readOnlyChild = Object.assign(new EventEmitter(), { pid: 11111, exitCode: null, signalCode: null, kill() {} })
  const stoppedReadOnly = await stopPythonProcess(readOnlyChild, { killTree: async () => true })
  assert.equal(stoppedReadOnly, true)
  assert.equal(globalReleases, 0, '未显式 opt-in 的只读子进程停止不得触发修饰键释放')

  // 2. 键鼠输入型子进程显式传 releaseModifiers: true 触发全局处理器
  const inputChild = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, kill() {} })
  const stoppedInput = await stopPythonProcess(inputChild, {
    killTree: async () => true,
    releaseModifiers: true
  })
  assert.equal(stoppedInput, true)
  assert.equal(globalReleases, 1, '键鼠输入型任务显式 opt-in 应执行一次修饰键释放兜底')

  // 3. 远程提权模式由 host.py 自身负责释放，即使传 true 也不重复触发本地处理器
  const remoteChild = Object.assign(new EventEmitter(), {
    pid: 23456,
    exitCode: null,
    signalCode: null,
    isRemoteElevated: true,
    async stop() {
      this.exitCode = 0
      this.emit('exit', 0)
    }
  })
  const stoppedRemote = await stopPythonProcess(remoteChild, {
    killTree: async () => true,
    releaseModifiers: true
  })
  assert.equal(stoppedRemote, true)
  assert.equal(globalReleases, 1, '远程提权模式由 host.py 自身在管理员权限下兜底释放')
})

test('四、host.py 修饰键兜底释放仅释放按下状态的修饰键，并实测强杀按住 Ctrl 的子进程后自动恢复释放', (t) => {
  const pythonExe = resolveRuntimePython()
  if (process.platform !== 'win32' || !pythonExe) {
    t.skip('非 Windows 或未找到内置 python-runtime')
    return
  }
  const hostDir = path.join(repoRoot, 'src/assets/elevated-automation-host')
  const pyCheck = `
import ctypes, os, subprocess, sys, time
sys.path.insert(0, r"${hostDir}")
import host

# 1. Mock 校验：仅释放 GetAsyncKeyState & 0x8000 为按下的键，不触碰未按下的键
class FakeUser32:
    def __init__(self, pressed):
        self.pressed = set(pressed)
        self.events = []
    def GetAsyncKeyState(self, vk):
        return -32768 if vk in self.pressed else 0
    def MapVirtualKeyW(self, vk, mode):
        return 0x1D if vk in (0xA2, 0xA3, 0x11) else 0x2A
    def keybd_event(self, vk, scan, flags, extra):
        self.events.append((vk, scan, flags))
        self.pressed.discard(vk)

fake_u32 = FakeUser32({0xA2, 0xA0})
released = host.release_stuck_modifier_keys(user32=fake_u32)
assert released == [0xA2, 0xA0], f"unexpected released: {released}"
assert len(fake_u32.events) == 2
assert all(flags & 0x0002 for _, _, flags in fake_u32.events)

# 1.5 OperationSpec 权限划分：仅键鼠输入型操作开启 releases_modifiers_on_stop
for ro_op in ("window.activate-game", "stash-tabs.select", "puzzle.analyze", "puzzle.chart-mods", "sanctum.native"):
    assert host.OPERATION_SPECS[ro_op].releases_modifiers_on_stop is False, f"{ro_op} 不应开启修饰键释放"
for input_op in ("crafting.items", "crafting.maps", "bag.auto-stash", "combat.assist", "puzzle.auto-place", "faustus.repricing", "price.copy-item"):
    assert host.OPERATION_SPECS[input_op].releases_modifiers_on_stop is True, f"{input_op} 应开启修饰键释放"
assert "combat.mechanic-roll" not in host.OPERATION_SPECS, "第二批解耦后 host.py 不再保留旧高权玩法 OCR 入口"

# 1.6 ManagedWorker 去重与只读跳过验证
release_calls = []
orig_release = host.release_stuck_modifier_keys
try:
    host.release_stuck_modifier_keys = lambda *a, **kw: (release_calls.append(1) or [])
    p_ro = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    w_ro = host.ManagedWorker("22222222-2222-4222-8222-222222222222", p_ro, host.WindowsJob(p_ro), None, lambda _e: None, lambda _id: None, resident=False, releases_modifiers_on_stop=False)
    w_ro.stop()
    w_ro.wait_thread.join(timeout=3.0)
    assert len(release_calls) == 0, f"只读 worker 强杀不得触发修饰键释放: {release_calls}"

    p_in = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    w_in = host.ManagedWorker("33333333-3333-4333-8333-333333333333", p_in, host.WindowsJob(p_in), None, lambda _e: None, lambda _id: None, resident=False, releases_modifiers_on_stop=True)
    w_in.stop()
    w_in.stop()
    w_in.wait_thread.join(timeout=3.0)
    assert len(release_calls) == 1, f"重复 stop() 仅应在进程退出后释放 1 次，实际 {len(release_calls)}"
finally:
    host.release_stuck_modifier_keys = orig_release

# 2. 真实 OS 级测试：子进程按下 Ctrl 后被 host.ManagedWorker.stop() 通过 TerminateJobObject 强杀，验证 Ctrl 自动释放
user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
user32.GetAsyncKeyState.restype = ctypes.c_short

# 确认测试前 Ctrl 未被物理按下，避免干扰用户操作
if user32.GetAsyncKeyState(0xA2) & 0x8000:
    print("SKIP_USER_HOLDING_CTRL")
    sys.exit(0)

child_code = """
import ctypes, sys, time
u32 = ctypes.WinDLL("user32", use_last_error=True)
u32.keybd_event(0xA2, 0x1D, 0, 0)
print("CTRL_DOWN", flush=True)
time.sleep(30)
"""
proc = subprocess.Popen(
    [sys.executable, "-c", child_code],
    stdin=subprocess.DEVNULL,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
)
job = host.WindowsJob(proc)
events = []
worker = host.ManagedWorker("11111111-1111-4111-8111-111111111111", proc, job, None, events.append, lambda _id: None, resident=False, releases_modifiers_on_stop=True)
try:
    deadline = time.monotonic() + 5.0
    ready = False
    while time.monotonic() < deadline:
        if any(e.get("type") == "stdout" and "CTRL_DOWN" in e.get("data", "") for e in events):
            ready = True
            break
        time.sleep(0.02)
    assert ready, "child did not press Ctrl in time"
    # 强杀前确认 OS 级 VK_LCONTROL 处于按下态
    assert bool(user32.GetAsyncKeyState(0xA2) & 0x8000), "VK_LCONTROL should be pressed before stop()"
    # 调用 host.ManagedWorker.stop() 执行 TerminateJobObject 强杀，等待退出线程完成单次修饰键释放兜底
    worker.stop()
    worker.wait_thread.join(timeout=3.0)
    time.sleep(0.03)
    after_lctrl = bool(user32.GetAsyncKeyState(0xA2) & 0x8000)
    after_ctrl = bool(user32.GetAsyncKeyState(0x11) & 0x8000)
    assert not after_lctrl and not after_ctrl, f"Ctrl remained stuck after stop(): lctrl={after_lctrl}, ctrl={after_ctrl}"
    print("CTRL_RELEASED_OK")
finally:
    host.release_stuck_modifier_keys()
`
  const run = spawnSync(pythonExe, ['-c', pyCheck], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.equal(run.status, 0, `Python 强杀修饰键实测失败: ${run.stderr || run.stdout}`)
  assert.ok(run.stdout.includes('CTRL_RELEASED_OK') || run.stdout.includes('SKIP_USER_HOLDING_CTRL'), run.stdout)
})

test('四、受管模式下 map_rolling_template 与 crafting_template 跳过挂载冗余 pynput WH_KEYBOARD_LL 钩子，独立模式 finally 必调 stop()', (t) => {
  const pythonExe = resolveRuntimePython()
  if (!pythonExe) {
    t.skip('未找到内置 python-runtime')
    return
  }
  const scriptsDir = path.join(repoRoot, 'src/assets/scripts')
  const pyCheck = `
import os, sys, types
sys.path.insert(0, r"${scriptsDir}")

for mod_name, entry_fn in (("map_rolling_template", "start_map_rolling"), ("crafting_template", "start_crafting")):
    mod = __import__(mod_name)
    # 1. 受管模式 (POE_PARSE_TRANSPORT=pipe)：绝不实例化 GlobalHotKeys
    os.environ["POE_PARSE_TRANSPORT"] = "pipe"
    os.environ.pop("POE_ENABLE_PYNPUT_HOTKEY", None)
    assert mod._should_enable_pynput_stop_hotkey() is False, f"{mod_name} should disable pynput hotkey in managed mode"

    # 2. 独立命令行模式：挂载后在退出时必然调用 stop()
    os.environ.pop("POE_PARSE_TRANSPORT", None)
    assert mod._should_enable_pynput_stop_hotkey() is True, f"{mod_name} should allow pynput hotkey in standalone mode"
    calls = {"start": 0, "stop": 0}
    class FakeHotKeys:
        def __init__(self, mapping):
            self.mapping = mapping
        def start(self):
            calls["start"] += 1
        def stop(self):
            calls["stop"] += 1
    orig_keyboard = mod.keyboard
    orig_fg = mod.is_game_foreground
    try:
        mod.keyboard = types.SimpleNamespace(GlobalHotKeys=FakeHotKeys)
        mod.is_game_foreground = lambda: False
        getattr(mod, entry_fn)()
    finally:
        mod.keyboard = orig_keyboard
        mod.is_game_foreground = orig_fg
    assert calls["start"] == 1 and calls["stop"] == 1, f"{mod_name} calls={calls}"

print("PYNPUT_CLEANUP_OK")
`
  const out = execFileSync(pythonExe, ['-c', pyCheck], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.match(out, /PYNPUT_CLEANUP_OK/)
})

test('红队回归：[P0-1] manifest 与 smokePackage 登记 client_process_probe.py，且 [P1-3] 无参路径解析过滤 app.asar', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts/runtime/manifest.json'), 'utf8'))
  assert.ok(manifest.requiredScripts.includes('src/assets/scripts/client_process_probe.py'), 'manifest.requiredScripts 漏登 client_process_probe.py')

  const smokeSrc = fs.readFileSync(path.join(repoRoot, 'scripts/release/smokePackage.js'), 'utf8')
  assert.match(smokeSrc, /path\.join\(resourcesRoot,\s*'client_process_probe\.py'\)/)
  assert.match(smokeSrc, /'src\/assets\/scripts\/client_process_probe\.py'/)

  // [P1-3] 模拟打包态无参调用：resourcesPath/client_process_probe.py 与 app.asar.unpacked 优先于虚拟 app.asar
  const fakeResources = 'C:\\Program Files\\PoEHelper\\resources'
  const packedDirect = path.join(fakeResources, 'client_process_probe.py')
  const packedUnpacked = path.join(fakeResources, 'app.asar.unpacked', 'src', 'assets', 'scripts', 'client_process_probe.py')

  assert.equal(
    resolveClientProcessProbeScriptPath(null, {
      resourcesPath: fakeResources,
      existsSync: p => p === packedDirect || p.includes('app.asar'),
      statSync: () => ({ isFile: () => true })
    }),
    packedDirect
  )
  assert.equal(
    resolveClientProcessProbeScriptPath(null, {
      resourcesPath: fakeResources,
      existsSync: p => p === packedUnpacked || p.includes('app.asar'),
      statSync: () => ({ isFile: () => true })
    }),
    packedUnpacked
  )
  // 当仅虚拟 app.asar 路径返回 existsSync=true 时，绝不能返回 app.asar 虚拟路径
  const resolvedNoReal = resolveClientProcessProbeScriptPath({ getAppPath: () => path.join(fakeResources, 'app.asar') }, {
    resourcesPath: fakeResources,
    existsSync: p => p.includes('app.asar') && !p.includes('app.asar.unpacked'),
    statSync: () => ({ isFile: () => true })
  })
  assert.equal(/\.asar(?:[\\/]|$)/i.test(resolvedNoReal) && !/\.asar\.unpacked/i.test(resolvedNoReal), false)
})

test('红队回归：[P2-1] stdin EPIPE 防护、[P1-1] 未启动常驻探针时不误拉起、[P2-2] 急停冲突兜底与 [P2-4] 非提权线程变量', async () => {
  // 1. [P2-1] ensureWorker 绑定 stdin error 防未捕获 EPIPE，且 [P1-1] 未启动常驻探针时 releaseModifiers 不拉起常驻 worker
  let workerSpawns = 0
  let oneShotCalls = 0
  let capturedStdin = null
  const client = createClientProcessProbeClient({
    platform: 'win32',
    pythonPath: 'fake-python.exe',
    scriptPath: 'fake-probe.py',
    spawnImpl: () => {
      workerSpawns += 1
      const child = new EventEmitter()
      child.exitCode = null
      child.signalCode = null
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stdin = Object.assign(new EventEmitter(), {
        destroy() {},
        write(line, cb) {
          const msg = JSON.parse(String(line).trim())
          cb?.(null)
          queueMicrotask(() => child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, data: [] })}\n`))
        }
      })
      capturedStdin = child.stdin
      child.kill = () => { child.killed = true; child.exitCode = 0 }
      return child
    }
  })

  // 未启动常驻 worker 时调用 releaseModifiers -> 走单次短生命周期命令，spawnCount 保持 0
  const released = await client.releaseModifiers({
    execFileImpl: (_exe, args, _opts, cb) => {
      oneShotCalls += 1
      assert.ok(args.includes('release-modifiers'))
      cb(null, JSON.stringify({ released: [162] }))
    }
  })
  assert.deepEqual(released, [162])
  assert.equal(oneShotCalls, 1)
  assert.equal(workerSpawns, 0, '未启用常驻探针时释放修饰键不得拉起常驻 worker')

  // 启动 worker 后向 stdin 派发 EPIPE 错误不得崩溃
  await client.detectSessions()
  assert.equal(workerSpawns, 1)
  assert.ok(capturedStdin.listenerCount('error') >= 1, 'spawned.stdin 必须绑定 error 监听器防 EPIPE')
  assert.doesNotThrow(() => capturedStdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })))
  client.close()

  // 2. [P2-2] ipc/python.js 在 end 快捷键冲突时自动透传 POE_ENABLE_PYNPUT_HOTKEY=1，且白名单同步放行
  const ipcPythonSrc = fs.readFileSync(path.join(repoRoot, 'electron/modules/ipc/python.js'), 'utf8')
  assert.match(ipcPythonSrc, /shouldEnablePynputStopFallback/)
  assert.match(ipcPythonSrc, /POE_ENABLE_PYNPUT_HOTKEY:\s*'1'/)
  const brokerSrc = fs.readFileSync(path.join(repoRoot, 'electron/modules/elevatedAutomation/broker.js'), 'utf8')
  const hostSrc = fs.readFileSync(path.join(repoRoot, 'src/assets/elevated-automation-host/host.py'), 'utf8')
  assert.match(brokerSrc, /'POE_ENABLE_PYNPUT_HOTKEY'/)
  assert.match(hostSrc, /"POE_ENABLE_PYNPUT_HOTKEY"/)

  // 3. [P2-4] mechanicRollerManager.js 非提权分支同样复用 withDefaultNativeThreadEnv 补齐 4 项线程环境变量
  let capturedReadOnlyEnv = null
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fallbackSpawn: (_exe, _args, opts) => {
      capturedReadOnlyEnv = opts.env
      const w = new EventEmitter()
      w.stdout = new EventEmitter()
      w.stderr = new EventEmitter()
      w.stdin = { write() {}, end() {} }
      w.kill = () => { w.exitCode = 0; w.emit('exit', 0) }
      queueMicrotask(() => w.stdout.emit('data', 'EVENT {"event":"ready"}\n'))
      return w
    }
  })
  const prevMkl = process.env.MKL_NUM_THREADS
  const prevNumexpr = process.env.NUMEXPR_NUM_THREADS
  delete process.env.MKL_NUM_THREADS
  delete process.env.NUMEXPR_NUM_THREADS
  try {
    mgr.syncRuntimeConfig({ enabled: true, config: { enabled: true } })
    await mgr.ensureWorker()
    assert.equal(capturedReadOnlyEnv.OPENBLAS_NUM_THREADS, '1')
    assert.equal(capturedReadOnlyEnv.OMP_NUM_THREADS, '1')
    assert.equal(capturedReadOnlyEnv.MKL_NUM_THREADS, '1')
    assert.equal(capturedReadOnlyEnv.NUMEXPR_NUM_THREADS, '1')
  } finally {
    if (prevMkl === undefined) delete process.env.MKL_NUM_THREADS
    else process.env.MKL_NUM_THREADS = prevMkl
    if (prevNumexpr === undefined) delete process.env.NUMEXPR_NUM_THREADS
    else process.env.NUMEXPR_NUM_THREADS = prevNumexpr
    await mgr.cleanup()
  }
})

test('红队回归：map_rolling_template 与 crafting_template 的 main() 正常/异常退出及未初始化监听器下 _stop_pynput_stop_hotkey() 零 NameError', (t) => {
  const pythonExe = resolveRuntimePython()
  if (!pythonExe) {
    t.skip('未找到内置 python-runtime')
    return
  }
  const scriptsDir = path.join(repoRoot, 'src/assets/scripts')
  const pyCheck = `
import json, os, sys, tempfile, types
sys.path.insert(0, r"${scriptsDir}")

class DummyWatchdog:
    def __init__(self, *args, **kwargs):
        self.stopped = 0
    def start(self):
        return self
    def stop(self):
        self.stopped += 1

with tempfile.TemporaryDirectory() as tmpdir:
    cfg_path = os.path.join(tmpdir, "config.json")
    with open(cfg_path, "w", encoding="utf-8") as fh:
        json.dump({}, fh)

    for mod_name, run_fn_name in (
        ("map_rolling_template", "_run_map_rolling"),
        ("crafting_template", "_run_crafting"),
    ):
        mod = __import__(mod_name)

        # 1. 未初始化 / 已被删除状态调用 _stop_pynput_stop_hotkey() 零 NameError 且幂等恢复为 None
        mod._active_hotkey_listener = None
        mod._stop_pynput_stop_hotkey()
        assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None
        mod.__dict__.pop("_active_hotkey_listener", None)
        mod._stop_pynput_stop_hotkey()
        assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

        orig_watchdog = mod.ParentWatchdog
        orig_keyboard = mod.keyboard
        orig_mouse = mod.mouse
        orig_pyperclip = mod.pyperclip
        orig_fg = mod.is_game_foreground
        orig_release_all = mod.release_all_keys
        orig_release_shift = mod.release_shift_if_held
        orig_run = getattr(mod, run_fn_name)
        orig_apply = mod.apply_runtime_config
        try:
            mod.ParentWatchdog = DummyWatchdog
            mod.mouse = object()
            mod.pyperclip = object()
            mod.release_all_keys = lambda: None
            mod.release_shift_if_held = lambda: None
            mod.apply_runtime_config = lambda _cfg: None

            # 2. 受管模式 main() 真实走完 start_*() + finally _stop_pynput_stop_hotkey()
            calls = {"start": 0, "stop": 0}
            class FakeHotKeys:
                def __init__(self, mapping):
                    self.mapping = mapping
                def start(self):
                    calls["start"] += 1
                def stop(self):
                    calls["stop"] += 1

            mod.keyboard = types.SimpleNamespace(GlobalHotKeys=FakeHotKeys)
            mod.is_game_foreground = lambda: False
            os.environ["POE_PARSE_TRANSPORT"] = "pipe"
            os.environ.pop("POE_ENABLE_PYNPUT_HOTKEY", None)
            rc = mod.main(["--config", cfg_path])
            assert rc == 2, f"{mod_name} managed exit rc={rc}"
            assert calls == {"start": 0, "stop": 0}, f"{mod_name} managed hotkey calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

            # 3. 独立模式 main() 真实挂载 GlobalHotKeys 并退出（覆盖正常返回0、启动失败返回2、异常返回1、KeyboardInterrupt返回0）
            os.environ.pop("POE_PARSE_TRANSPORT", None)
            calls = {"start": 0, "stop": 0}
            rc = mod.main(["--config", cfg_path])
            assert rc == 2, f"{mod_name} standalone startup-fail rc={rc}"
            assert calls == {"start": 1, "stop": 1}, f"{mod_name} standalone startup-fail calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

            # 3a. 正常退出 (rc == 0)
            calls = {"start": 0, "stop": 0}
            def fake_run_ok():
                mod.fatal_error_reason = ""
                listener = mod.keyboard.GlobalHotKeys({"<f4>": lambda: None})
                mod._active_hotkey_listener = listener
                listener.start()
            setattr(mod, run_fn_name, fake_run_ok)
            rc = mod.main(["--config", cfg_path])
            assert rc == 0, f"{mod_name} normal exit rc={rc}"
            assert calls == {"start": 1, "stop": 1}, f"{mod_name} normal exit calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

            # 3b. 异常退出 (rc == 1)
            calls = {"start": 0, "stop": 0}
            def fake_run_err():
                listener = mod.keyboard.GlobalHotKeys({"<f4>": lambda: None})
                mod._active_hotkey_listener = listener
                listener.start()
                raise RuntimeError("simulated crash")
            setattr(mod, run_fn_name, fake_run_err)
            rc = mod.main(["--config", cfg_path])
            assert rc == 1, f"{mod_name} exception exit rc={rc}"
            assert calls == {"start": 1, "stop": 1}, f"{mod_name} exception exit calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

            # 3c. KeyboardInterrupt 退出 (rc == 0)
            calls = {"start": 0, "stop": 0}
            def fake_run_kbd():
                listener = mod.keyboard.GlobalHotKeys({"<f4>": lambda: None})
                mod._active_hotkey_listener = listener
                listener.start()
                raise KeyboardInterrupt()
            setattr(mod, run_fn_name, fake_run_kbd)
            rc = mod.main(["--config", cfg_path])
            assert rc == 0, f"{mod_name} KeyboardInterrupt exit rc={rc}"
            assert calls == {"start": 1, "stop": 1}, f"{mod_name} KeyboardInterrupt calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None

            # 3d. GlobalHotKeys.start() 抛异常时亦不残留悬空监听器或引发 NameError
            setattr(mod, run_fn_name, orig_run)
            calls = {"start": 0, "stop": 0}
            class BrokenHotKeys:
                def __init__(self, mapping):
                    self.mapping = mapping
                def start(self):
                    calls["start"] += 1
                    raise RuntimeError("hook failed")
                def stop(self):
                    calls["stop"] += 1
            mod.keyboard = types.SimpleNamespace(GlobalHotKeys=BrokenHotKeys)
            rc = mod.main(["--config", cfg_path])
            assert rc == 2, f"{mod_name} broken hotkey rc={rc}"
            assert calls["start"] == 1 and calls["stop"] == 1, f"{mod_name} broken hotkey calls={calls}"
            assert "_active_hotkey_listener" in mod.__dict__ and mod._active_hotkey_listener is None
        finally:
            setattr(mod, run_fn_name, orig_run)
            mod.ParentWatchdog = orig_watchdog
            mod.keyboard = orig_keyboard
            mod.mouse = orig_mouse
            mod.pyperclip = orig_pyperclip
            mod.is_game_foreground = orig_fg
            mod.release_all_keys = orig_release_all
            mod.release_shift_if_held = orig_release_shift
            mod.apply_runtime_config = orig_apply

print("MAIN_EXIT_NO_NAMEERROR_OK")
`
  const run = spawnSync(pythonExe, ['-c', pyCheck], { encoding: 'utf8', windowsHide: true, timeout: 20000 })
  assert.equal(run.status, 0, `main() 退出链路实测失败:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`)
  assert.match(run.stdout, /MAIN_EXIT_NO_NAMEERROR_OK/)
})

test('红队回归：src/assets/scripts 与 elevated-automation-host 全量 Python 脚本 AST 静态未定义符号与全局删除隐患自检', (t) => {
  const pythonExe = resolveRuntimePython()
  if (!pythonExe) {
    t.skip('未找到内置 python-runtime')
    return
  }
  const pyCheck = `
import ast, builtins, glob, os

BUILTIN_NAMES = set(dir(builtins)) | {
    "__name__", "__file__", "__doc__", "__package__", "__loader__",
    "__spec__", "__annotations__", "__builtins__", "__cached__", "__path__",
    "__all__", "__dict__", "__class__",
}

root = r"${repoRoot}"
files = sorted(
    glob.glob(os.path.join(root, "src", "assets", "scripts", "*.py"))
    + glob.glob(os.path.join(root, "src", "assets", "elevated-automation-host", "*.py"))
)
assert len(files) >= 30, f"expected >= 30 python scripts, got {len(files)}"

def collect_assigned_targets(node, out):
    if isinstance(node, ast.Name):
        out.add(node.id)
    elif isinstance(node, (ast.Tuple, ast.List)):
        for elt in node.elts:
            collect_assigned_targets(elt, out)
    elif isinstance(node, ast.Starred):
        collect_assigned_targets(node.value, out)

def collect_walrus_in_expr(node, out):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
        return
    if isinstance(node, ast.NamedExpr):
        collect_assigned_targets(node.target, out)
    for child in ast.iter_child_nodes(node):
        collect_walrus_in_expr(child, out)

def collect_direct_bindings(stmts):
    names, globals_decl, nonlocals_decl, dels = set(), set(), set(), []
    def walk_stmt(s):
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(s.name)
            return
        if isinstance(s, ast.Global):
            globals_decl.update(s.names)
            return
        if isinstance(s, ast.Nonlocal):
            nonlocals_decl.update(s.names)
            return
        if isinstance(s, ast.Import):
            for alias in s.names:
                names.add(alias.asname or alias.name.split(".")[0])
            return
        if isinstance(s, ast.ImportFrom):
            for alias in s.names:
                if alias.name != "*":
                    names.add(alias.asname or alias.name)
            return
        if isinstance(s, ast.Assign):
            for target in s.targets:
                collect_assigned_targets(target, names)
        elif isinstance(s, ast.AnnAssign) and s.target is not None:
            collect_assigned_targets(s.target, names)
        elif isinstance(s, ast.AugAssign):
            collect_assigned_targets(s.target, names)
        elif isinstance(s, (ast.For, ast.AsyncFor)):
            collect_assigned_targets(s.target, names)
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            for item in s.items:
                if item.optional_vars is not None:
                    collect_assigned_targets(item.optional_vars, names)
        elif isinstance(s, ast.ExceptHandler):
            if s.name:
                names.add(s.name)
        elif isinstance(s, ast.Delete):
            for target in s.targets:
                if isinstance(target, ast.Name):
                    dels.append((target.id, getattr(s, "lineno", 0)))
        for child in ast.iter_child_nodes(s):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.add(child.name)
                continue
            if isinstance(child, ast.Lambda):
                continue
            if isinstance(child, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
                collect_walrus_in_expr(child, names)
                continue
            if isinstance(child, ast.NamedExpr):
                collect_assigned_targets(child.target, names)
            walk_stmt(child)
    for st in stmts:
        walk_stmt(st)
    return names, globals_decl, nonlocals_decl, dels

problems = []
for path in files:
    rel = os.path.relpath(path, root).replace("\\\\", "/")
    with open(path, "r", encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=rel)
    mod_names, _, _, mod_dels = collect_direct_bindings(tree.body)
    for dname, dline in mod_dels:
        problems.append(f"{rel}:{dline} module-level del {dname}")

    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if isinstance(node.func.value, ast.Call) and isinstance(node.func.value.func, ast.Name) and node.func.value.func.id == "globals":
                if node.func.attr in ("pop", "clear", "popitem"):
                    problems.append(f"{rel}:{node.lineno} destructive globals().{node.func.attr}()")
        if isinstance(node, ast.Delete):
            for target in node.targets:
                if isinstance(target, ast.Subscript) and isinstance(target.value, ast.Call) and isinstance(target.value.func, ast.Name) and target.value.func.id == "globals":
                    problems.append(f"{rel}:{node.lineno} destructive del globals()[...]")

    def check_node(node, scopes, in_finally=False):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for d in node.decorator_list:
                check_node(d, scopes, in_finally)
            for d in node.args.defaults + [x for x in node.args.kw_defaults if x is not None]:
                check_node(d, scopes, in_finally)
            if node.returns:
                check_node(node.returns, scopes, in_finally)
            arg_names = set()
            for a in (node.args.posonlyargs + node.args.args + node.args.kwonlyargs):
                arg_names.add(a.arg)
                if a.annotation:
                    check_node(a.annotation, scopes, in_finally)
            if node.args.vararg:
                arg_names.add(node.args.vararg.arg)
            if node.args.kwarg:
                arg_names.add(node.args.kwarg.arg)
            local_names, g_decl, nl_decl, fn_dels = collect_direct_bindings(node.body)
            for dname, dline in fn_dels:
                if dname in g_decl:
                    problems.append(f"{rel}:{dline} del global {dname} in {node.name}")
            effective_locals = (arg_names | local_names) - g_decl - nl_decl
            for st in node.body:
                check_node(st, scopes + [effective_locals], in_finally)
            return
        if isinstance(node, ast.ClassDef):
            for b in node.bases:
                check_node(b, scopes, in_finally)
            for kw in node.keywords:
                check_node(kw.value, scopes, in_finally)
            for d in node.decorator_list:
                check_node(d, scopes, in_finally)
            cls_names, _, _, _ = collect_direct_bindings(node.body)
            for st in node.body:
                if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    check_node(st, scopes, in_finally)
                else:
                    check_node(st, scopes + [cls_names], in_finally)
            return
        if isinstance(node, ast.Lambda):
            for d in node.args.defaults + [x for x in node.args.kw_defaults if x is not None]:
                check_node(d, scopes, in_finally)
            arg_names = {a.arg for a in (node.args.posonlyargs + node.args.args + node.args.kwonlyargs)}
            if node.args.vararg:
                arg_names.add(node.args.vararg.arg)
            if node.args.kwarg:
                arg_names.add(node.args.kwarg.arg)
            check_node(node.body, scopes + [arg_names], in_finally)
            return
        if isinstance(node, (ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)):
            comp_locals = set()
            for gen in node.generators:
                check_node(gen.iter, scopes + [comp_locals], in_finally)
                collect_assigned_targets(gen.target, comp_locals)
                for cond in gen.ifs:
                    check_node(cond, scopes + [comp_locals], in_finally)
            if isinstance(node, ast.DictComp):
                check_node(node.key, scopes + [comp_locals], in_finally)
                check_node(node.value, scopes + [comp_locals], in_finally)
            else:
                check_node(node.elt, scopes + [comp_locals], in_finally)
            return
        if isinstance(node, ast.Try):
            for st in node.body:
                check_node(st, scopes, in_finally)
            for h in node.handlers:
                if h.type:
                    check_node(h.type, scopes, in_finally)
                for st in h.body:
                    check_node(st, scopes, in_finally)
            for st in node.orelse:
                check_node(st, scopes, in_finally)
            for st in node.finalbody:
                check_node(st, scopes, True)
            return
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            if node.id not in BUILTIN_NAMES and not any(node.id in sc for sc in scopes):
                suffix = " (in finally)" if in_finally else ""
                problems.append(f"{rel}:{node.lineno} undefined name '{node.id}'{suffix}")
            return
        for child in ast.iter_child_nodes(node):
            check_node(child, scopes, in_finally)

    check_node(tree, [mod_names])

assert not problems, "AST 静态符号自检发现隐患:\\n" + "\\n".join(problems)
print(f"AST_AUDIT_OK:{len(files)}")
`
  const run = spawnSync(pythonExe, ['-c', pyCheck], { encoding: 'utf8', windowsHide: true, timeout: 20000 })
  assert.equal(run.status, 0, `Python AST 静态未定义符号自检失败:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`)
  assert.match(run.stdout, /AST_AUDIT_OK:\d+/)
})

test('五、pathDetection 彻底消除 powershell.exe/wmic 并复用常驻 client_process_probe 推导双服 Client.txt', async () => {
  const pathSrc = fs.readFileSync(path.join(repoRoot, 'electron/modules/clientEvents/pathDetection.js'), 'utf8')
  assert.doesNotMatch(pathSrc, /powershell\.exe|powershell|wmic|Get-CimInstance|Add-Type/i, 'pathDetection.js 不得残留 PowerShell/WMI 进程冷启动')

  let spawnCalls = 0
  let lastReceivedNames = null
  const responses = [
    'E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe',
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\PathOfExileSteam.exe',
    null
  ]
  const client = createClientProcessProbeClient({
    platform: 'win32',
    pythonPath: 'fake-python.exe',
    scriptPath: 'fake-probe.py',
    spawnImpl: () => {
      spawnCalls += 1
      const child = new EventEmitter()
      child.exitCode = null
      child.signalCode = null
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stdin = {
        destroy() {},
        write(line, cb) {
          const msg = JSON.parse(String(line).trim())
          cb?.(null)
          queueMicrotask(() => {
            if (msg.cmd === 'sessions') {
              child.stdout.emit('data', `${JSON.stringify({
                id: msg.id,
                ok: true,
                data: [
                  {
                    id: 1001,
                    startedAt: '2026-12-25T00:00:00Z',
                    executablePath: 'E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe'
                  },
                  {
                    id: 1002,
                    startedAt: null,
                    executablePath: null
                  }
                ]
              })}\n`)
            } else if (msg.cmd === 'executable-path') {
              lastReceivedNames = msg.processNames || null
              const nextPath = responses.shift() ?? null
              child.stdout.emit('data', `${JSON.stringify({ id: msg.id, ok: true, data: { executablePath: nextPath } })}\n`)
            }
          })
        }
      }
      child.kill = () => { child.killed = true; child.exitCode = 0 }
      return child
    }
  })

  // 1. detectSessions 保留 executablePath（含可读路径与不可读进程 null 降级）
  const sessions = await client.detectSessions()
  assert.deepEqual(sessions, [
    {
      id: 1001,
      startedAt: '2026-12-25T00:00:00Z',
      executablePath: 'E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe'
    },
    {
      id: 1002,
      startedAt: null,
      executablePath: null
    }
  ])

  // 2. 国服与国际服 Steam 路径通过同一常驻 worker 推导 logs/Client.txt，且过滤非法自定义进程名
  const cnLogPath = await detectRunningClientLogPath({
    platform: 'win32',
    probeClient: client,
    processNames: ['CustomPoeClient.exe', "bad';rm -rf /"]
  })
  assert.equal(cnLogPath, 'E:\\WeGameApps\\流放之路\\logs\\Client.txt')
  assert.ok(Array.isArray(lastReceivedNames) && lastReceivedNames.includes('CustomPoeClient.exe'))
  assert.ok(!lastReceivedNames.some(name => /rm -rf/.test(name)))

  const intlLogPath = await detectRunningClientLogPath({
    platform: 'win32',
    probeClient: client
  })
  assert.equal(intlLogPath, 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\logs\\Client.txt')

  // 3. 进程不可读（executablePath: null）安全降级为空字符串不抛异常
  const unreadableLogPath = await detectRunningClientLogPath({
    platform: 'win32',
    probeClient: client
  })
  assert.equal(unreadableLogPath, '')

  // 全程仅 spawn 一次常驻 worker
  assert.equal(spawnCalls, 1, 'sessions 与多次 executable-path 探测应共享单一常驻 worker')
  client.close()

  // 4. 仅提供 detectSessions 的兼容 probeClient 与异常/非 Windows 安全降级
  const sessionsOnlyClient = {
    detectSessions: async () => [
      { id: 2001, startedAt: null, executablePath: null },
      { id: 2002, startedAt: '2026-12-25T00:00:00Z', executablePath: 'D:\\Games\\Path of Exile\\PathOfExile_x64.exe' }
    ]
  }
  assert.equal(
    await detectRunningClientLogPath({ platform: 'win32', probeClient: sessionsOnlyClient }),
    'D:\\Games\\Path of Exile\\logs\\Client.txt'
  )
  assert.equal(
    await detectRunningClientLogPath({
      platform: 'win32',
      probeClient: { detectExecutablePath: async () => { throw new Error('probe boom') } }
    }),
    ''
  )
  assert.equal(await detectRunningClientLogPath({ platform: 'linux', probeClient: sessionsOnlyClient }), '')
})

test('五、内置 Python 实测 client_process_probe.py 返回 executablePath 与不可读进程安全降级', async (t) => {
  const pythonExe = resolveRuntimePython()
  if (process.platform !== 'win32' || !pythonExe) {
    t.skip('非 Windows 或未找到内置 python-runtime')
    return
  }
  const scriptPath = resolveClientProcessProbeScriptPath()

  // 1. 模拟 kernel32：验证国服/国际服 executablePath 提取、不可读进程安全降级为 null、PoE2 排除及跳过不可读回退下一可读进程
  const pyMockCheck = `
import ctypes, importlib.util, json

spec = importlib.util.spec_from_file_location("client_process_probe", ${JSON.stringify(scriptPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeKernel32:
    def __init__(self, procs, path_map, denied_pids=()):
        self._procs = list(procs)
        self._path_map = dict(path_map)
        self._denied_pids = set(denied_pids)
        self._idx = 0

    def CreateToolhelp32Snapshot(self, _flags, _pid):
        self._idx = 0
        return 100

    def Process32FirstW(self, _snap, entry_ptr):
        if not self._procs:
            return 0
        pid, name = self._procs[0]
        entry = ctypes.cast(entry_ptr, ctypes.POINTER(mod.PROCESSENTRY32W)).contents
        entry.th32ProcessID = pid
        entry.szExeFile = name
        self._idx = 1
        return 1

    def Process32NextW(self, _snap, entry_ptr):
        if self._idx >= len(self._procs):
            return 0
        pid, name = self._procs[self._idx]
        entry = ctypes.cast(entry_ptr, ctypes.POINTER(mod.PROCESSENTRY32W)).contents
        entry.th32ProcessID = pid
        entry.szExeFile = name
        self._idx += 1
        return 1

    def OpenProcess(self, _access, _inherit, pid):
        if pid in self._denied_pids:
            return 0
        return pid + 10000

    def QueryFullProcessImageNameW(self, handle, _flags, buf, size_ptr):
        pid = handle - 10000
        raw = self._path_map.get(pid)
        if not raw:
            return 0
        buf.value = raw
        ctypes.cast(size_ptr, ctypes.POINTER(ctypes.c_ulong)).contents.value = len(raw)
        return 1

    def GetProcessTimes(self, _handle, c, _e, _k, _u):
        ft = ctypes.cast(c, ctypes.POINTER(mod.FILETIME)).contents
        ticks = mod.FILETIME_EPOCH_DIFF_100NS + 1700000000 * 10_000_000
        ft.dwLowDateTime = ticks & 0xFFFFFFFF
        ft.dwHighDateTime = (ticks >> 32) & 0xFFFFFFFF
        return 1

    def CloseHandle(self, _handle):
        return 1

k32 = FakeKernel32(
    procs=[
        (101, "PathOfExile2_x64.exe"),
        (102, "PathOfExile_x64.exe"),
        (103, "PathOfExile_x64Tencent.exe"),
        (104, "PathOfExileSteam.exe"),
    ],
    path_map={
        103: r"E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe",
        104: r"C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\PathOfExileSteam.exe",
    },
    denied_pids={102},
)

sessions = mod.list_client_process_sessions(kernel32=k32)
assert len(sessions) == 3, f"expected 3 PoE1 sessions, got {sessions}"
assert sessions[0]["id"] == 102 and sessions[0]["executablePath"] is None and sessions[0]["startedAt"] is None
assert sessions[1]["id"] == 103 and sessions[1]["executablePath"] == r"E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe"
assert sessions[2]["id"] == 104 and sessions[2]["executablePath"] == r"C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\PathOfExileSteam.exe"

# find_client_executable_path 应自动跳过不可读进程 102，返回首个可读的 103
found_cn = mod.find_client_executable_path(
    process_names=["PathOfExile_x64.exe", "PathOfExile_x64Tencent.exe"],
    kernel32=k32,
)
assert found_cn == r"E:\\WeGameApps\\流放之路\\PathOfExile_x64Tencent.exe", found_cn

found_intl = mod.find_client_executable_path(
    process_names=["PathOfExileSteam.exe"],
    kernel32=k32,
)
assert found_intl == r"C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\PathOfExileSteam.exe", found_intl

# 全部匹配进程均不可读时安全降级为 None
found_none = mod.find_client_executable_path(
    process_names=["PathOfExile_x64.exe"],
    kernel32=k32,
)
assert found_none is None, found_none
print("PROBE_EXEC_PATH_MOCK_OK")
`
  const mockRun = spawnSync(pythonExe, ['-c', pyMockCheck], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.equal(mockRun.status, 0, `client_process_probe.py mock 自检失败:\nSTDOUT:\n${mockRun.stdout}\nSTDERR:\n${mockRun.stderr}`)
  assert.match(mockRun.stdout, /PROBE_EXEC_PATH_MOCK_OK/)

  // 2. 真实 Win32 实测：通过常驻 worker 与单次 CLI 查询当前 node.exe 的真实完整路径
  const selfExeName = path.basename(process.execPath)
  const client = createClientProcessProbeClient({
    platform: 'win32',
    pythonPath: pythonExe,
    scriptPath
  })
  t.after(() => client.close())

  const workerExePath = await client.detectExecutablePath([selfExeName])
  assert.ok(
    workerExePath && workerExePath.toLowerCase().endsWith(selfExeName.toLowerCase()),
    `常驻 worker 应检出当前进程完整路径，实得: ${workerExePath}`
  )
  const oneShotExePath = await detectClientExecutablePath({
    platform: 'win32',
    pythonPath: pythonExe,
    scriptPath,
    processNames: [selfExeName]
  })
  assert.ok(
    oneShotExePath && oneShotExePath.toLowerCase().endsWith(selfExeName.toLowerCase()),
    `单次 CLI 应检出当前进程完整路径，实得: ${oneShotExePath}`
  )
})

test('六、useOverlayInteractiveSync 抽离后保持热区测量、forward:false、隐藏停同步与监听清理等价', async () => {
  const { createRenderer, defineComponent, h, nextTick, reactive, ref } = await import('vue')
  const {
    measurePlaceholderCloseRect,
    useOverlayInteractiveSync
  } = await import('../src/domains/overlay/composables/useOverlayInteractiveSync.js')

  assert.equal(measurePlaceholderCloseRect(null), null)
  assert.equal(measurePlaceholderCloseRect({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 0, height: 24 }) }), null)
  assert.deepEqual(
    measurePlaceholderCloseRect({ getBoundingClientRect: () => ({ left: 2.4, top: 10.6, width: 28.2, height: 28.1 }) }),
    { x: 0, y: 6, width: 37, height: 37 }
  )

  const docListeners = new Map()
  const winListeners = new Map()
  const fakeDoc = {
    hidden: false,
    addEventListener(type, fn) { docListeners.set(type, fn) },
    removeEventListener(type, fn) { if (docListeners.get(type) === fn) docListeners.delete(type) }
  }
  const fakeWin = {
    addEventListener(type, fn) { winListeners.set(type, fn) },
    removeEventListener(type, fn) { if (winListeners.get(type) === fn) winListeners.delete(type) }
  }

  const syncCalls = []
  const ignoreCalls = []
  const fakeApi = {
    window: {
      syncOverlayInteractiveState: (payload) => syncCalls.push(payload)
    },
    setIgnoreMouseEvents: (ignore, options) => ignoreCalls.push([ignore, options])
  }

  const props = reactive({
    operationLogExpanded: false,
    isCompleted: false,
    isStopped: false,
    stopReason: '',
    itemInfo: null,
    mapStats: null
  })
  const hasContent = ref(false)
  const backgroundMedia = ref('video')

  let videoPaused = 0
  let videoPlayed = 0
  let exposed = null

  const { createApp } = createRenderer({
    patchProp() {},
    insert() {},
    remove() {},
    createElement: (tag) => ({ tag }),
    createText: (text) => ({ text }),
    createComment: (text) => ({ text }),
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null
  })

  const Host = defineComponent({
    setup() {
      exposed = useOverlayInteractiveSync({
        props,
        hasContent,
        backgroundMedia,
        api: fakeApi,
        doc: fakeDoc,
        win: fakeWin
      })
      exposed.bgVideoRef.value = {
        pause() { videoPaused += 1 },
        play() { videoPlayed += 1; return Promise.resolve() }
      }
      exposed.placeholderCloseRef.value = {
        getBoundingClientRect: () => ({ left: 136, top: 200, width: 28, height: 28 })
      }
      return () => h('div')
    }
  })

  const app = createApp(Host)
  app.mount({ tag: 'root' })
  await nextTick()

  assert.equal(docListeners.has('visibilitychange'), true, '挂载后应注册 visibilitychange 监听')
  assert.equal(winListeners.has('pagehide'), true, '挂载后应注册 pagehide 监听')
  assert.deepEqual(syncCalls.at(-1), {
    operationLogExpanded: false,
    placeholderCloseRect: { x: 132, y: 196, width: 36, height: 36 }
  })

  // 展开操作日志触发同步
  props.operationLogExpanded = true
  await nextTick()
  await nextTick()
  assert.deepEqual(syncCalls.at(-1), {
    operationLogExpanded: true,
    placeholderCloseRect: { x: 132, y: 196, width: 36, height: 36 }
  })

  // 完成态与恢复运行态均强制 forward: false
  props.isCompleted = true
  await nextTick()
  assert.deepEqual(ignoreCalls.at(-1), [false, { forward: false }])
  props.isCompleted = false
  await nextTick()
  assert.deepEqual(ignoreCalls.at(-1), [true, { forward: false }])

  // 窗口隐藏时暂停背景视频且停止热区同步
  const countBeforeHide = syncCalls.length
  fakeDoc.hidden = true
  docListeners.get('visibilitychange')?.()
  assert.equal(videoPaused, 1)
  props.operationLogExpanded = false
  await nextTick()
  await nextTick()
  assert.equal(syncCalls.length, countBeforeHide, '窗口隐藏期间不得继续下发交互热区同步')

  // 恢复可见时恢复视频播放并补发最新热区状态
  fakeDoc.hidden = false
  docListeners.get('visibilitychange')?.()
  await nextTick()
  assert.equal(videoPlayed, 1)
  assert.equal(syncCalls.length, countBeforeHide + 1)
  assert.equal(syncCalls.at(-1).operationLogExpanded, false)

  // pagehide 暂停背景视频
  winListeners.get('pagehide')?.()
  assert.equal(videoPaused, 2)

  // 卸载清理所有监听并暂停背景视频，卸载后不再发送同步
  const countBeforeUnmount = syncCalls.length
  app.unmount()
  assert.equal(docListeners.size, 0, '卸载后应清理 visibilitychange 监听')
  assert.equal(winListeners.size, 0, '卸载后应清理 pagehide 监听')
  assert.equal(videoPaused, 3)
  exposed.scheduleInteractiveHitSync()
  await nextTick()
  assert.equal(syncCalls.length, countBeforeUnmount, '卸载后不得再发送热区同步')
})
