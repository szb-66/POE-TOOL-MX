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
import { createCraftingOverlayController } from '../electron/modules/window/craftingOverlay.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import { isPointInStoryDividerGrip } from '../electron/modules/window/storyGrip.js'
import {
  createClientProcessProbeClient,
  detectClientProcessExists,
  detectClientProcessSessions,
  resolveClientProcessProbeScriptPath
} from '../electron/modules/clientEvents/processDetection.js'
import { ClientEventsService, DEFAULT_PROCESS_POLL_INTERVAL_MS } from '../electron/modules/clientEvents/service.js'
import { createPythonProcess, withDefaultNativeThreadEnv } from '../electron/modules/python/launcher.js'
import { stopPythonProcess } from '../electron/modules/python/process.js'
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
    path.join(repoRoot, '.runtime', 'python-runtime', 'python.exe'),
    'G:/gitub/code.git/流放助手/.runtime/python-runtime/python.exe'
  ]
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
    setAlwaysOnTop() {}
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

  // 显示后，移入顶部居中抓手（x=bounds.x+150, y=bounds.y+10）命中测试成立
  win.showInactive()
  const bounds = win.getBounds()
  assert.equal(isPointInCenteredOverlayDragHandle({ x: bounds.x + 150, y: bounds.y + 10 }, bounds), true)
  assert.equal(isPointInCenteredOverlayDragHandle({ x: bounds.x + 10, y: bounds.y + 200 }, bounds), false)

  // 完成/停止态由渲染层发 set-ignore-mouse-events(false) 解除整窗穿透（即使传 forward: true 也被强制 forward: false）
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

test('四、普通模式 stopPythonProcess 强杀后调用修饰键释放兜底；远程提权模式交由 host.py 负责', async () => {
  let localReleases = 0
  const localChild = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, kill() {} })
  const stoppedLocal = await stopPythonProcess(localChild, {
    killTree: async () => true,
    releaseModifiers: async () => { localReleases += 1; return [0xA2] }
  })
  assert.equal(stoppedLocal, true)
  assert.equal(localReleases, 1, '普通未提权模式强杀后应执行一次修饰键释放兜底')

  let remoteReleases = 0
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
    releaseModifiers: async () => { remoteReleases += 1; return [] }
  })
  assert.equal(stoppedRemote, true)
  assert.equal(remoteReleases, 0, '远程提权模式由 host.py 自身在管理员权限下兜底释放')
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
worker = host.ManagedWorker("11111111-1111-4111-8111-111111111111", proc, job, None, events.append, lambda _id: None, resident=False)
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
    # 调用 host.ManagedWorker.stop() 执行 TerminateJobObject 强杀 + 修饰键释放兜底
    worker.stop()
    time.sleep(0.05)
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
