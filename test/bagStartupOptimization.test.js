import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { BagRuntimeController } from '../electron/modules/bag/sessionController.js'
import { BagStashWorkerManager } from '../electron/modules/bag/stashWorker.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import * as localizationText from '../electron/modules/localization/text.js'
import { visceraNameTemplates } from '../electron/modules/localization/viscera.js'
import { itemNamePrefixTemplates } from '../electron/modules/localization/itemNamePrefixes.js'
import {
  createEventLineParser,
  describeDetectionExit,
  waitForDetectionStartup
} from '../electron/modules/bag/orchestrator.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import {
  RemoteElevatedChild,
  SmartChildProxy,
  configureElevatedAutomation,
  getElevatedAutomation
} from '../electron/modules/elevatedAutomation/index.js'
import { createDetectionProcessDiagnostics } from '../electron/modules/interfaceDetection/processDiagnostics.js'
import { InterfaceTitleRegistry } from '../electron/modules/interfaceDetection/titleRegistry.js'
import { writeTempJsonSync } from '../electron/modules/watcher/tempJsonFile.js'
import { WINDOW_ACTIVATION_CODES, WindowActivationService } from '../electron/modules/window/activation.js'
import {
  configurePythonRuntime,
  resetPythonRuntimeCache,
  resolvePythonRuntime,
  resolvePythonRuntimeAsync
} from '../electron/modules/python/detector.js'

function createFakeWorkerChild() {
  const child = new EventEmitter()
  child.pid = 42424
  child.killed = false
  child.exitCode = null
  child.stdout = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}
  child.stdin = {
    destroyed: false,
    write: () => true,
    end: () => {}
  }
  child.kill = () => {
    child.killed = true
    child.exitCode = 0
    child.emit('close', 0)
  }
  return child
}

function createTempTemplateFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-bag-opt-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stashPath = path.join(dir, 'stash.png')
  const inventoryPath = path.join(dir, 'inventory.png')
  fs.writeFileSync(stashPath, Buffer.from('fake-png'))
  fs.writeFileSync(inventoryPath, Buffer.from('fake-png'))
  return { dir, stashPath, inventoryPath }
}

function createBagControllerHarness(t, { broker = null, spawnWorker = null } = {}) {
  const { stashPath, inventoryPath } = createTempTemplateFixture(t)
  const prevBroker = getElevatedAutomation()
  configureElevatedAutomation(broker)
  t.after(() => configureElevatedAutomation(prevBroker))

  const prewarmOverlayCalls = []
  const detectionSubscribers = new Set()
  const fakeInterfaceDetection = {
    subscribe: cb => {
      detectionSubscribers.add(cb)
      return () => detectionSubscribers.delete(cb)
    },
    registerConsumer: async () => ({ running: true, ready: false, stashReady: false, foreground: false }),
    updateConfig: async () => ({ running: true, ready: false, stashReady: false, foreground: false }),
    unregisterConsumer: () => {}
  }
  const controller = new BagRuntimeController({
    app: {
      isPackaged: false,
      getPath: () => os.tmpdir(),
      getAppPath: () => process.cwd()
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 100, height: 30 }) })
    },
    screen: {
      getAllDisplays: () => [{
        id: 1,
        scaleFactor: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 }
      }],
      dipToScreenPoint: pt => pt
    }
  })

  controller.bindDependencies({
    window: {
      getMainWindow: () => null,
      createBagStashOverlayWindow: snapshot => prewarmOverlayCalls.push(snapshot),
      updateBagStashOverlay: () => true,
      closeBagStashOverlayWindow: () => {},
      activateGameWindow: async () => ({ success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED }),
      describeGameActivationFailure: code => String(code || '')
    },
    shared: {
      interfaceDetection: fakeInterfaceDetection
    }
  })

  if (spawnWorker) {
    controller.spawnPython = spawnWorker
  }

  const config = {
    moduleEnabled: true,
    allflameReceiverEnabled: false,
    templates: {
      stashTitle: stashPath,
      inventoryTitle: inventoryPath,
      stashRegion: { x: 10, y: 10, width: 200, height: 100 },
      inventoryRegion: { x: 1200, y: 10, width: 200, height: 100 }
    },
    matchThreshold: 0.8,
    inventory: {
      startPos: { x: 1300, y: 600 },
      slotSize: { w: 50, h: 50 }
    }
  }

  return { controller, config, prewarmOverlayCalls, detectionSubscribers }
}

test('BagRuntimeController: 普通权限/未启动游戏时异步静默预热 stashWorker 并预创建隐藏浮窗，零 UAC 弹窗', async (t) => {
  let probeCalls = 0
  let spawnCalls = 0
  let workerChild = null
  const broker = {
    currentElevatedCache: null,
    hasActiveConnection: () => false,
    hasStandardGameElevationCache: () => false,
    shouldUseElevatedHost: async () => {
      probeCalls += 1
      return false
    }
  }
  const { controller, config, prewarmOverlayCalls } = createBagControllerHarness(t, {
    broker,
    spawnWorker: async () => {
      spawnCalls += 1
      workerChild = createFakeWorkerChild()
      setImmediate(() => {
        workerChild.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n')
      })
      return workerChild
    }
  })

  const python = {
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
    detectPythonPath: () => 'fake-python.exe'
  }

  const res = await controller.startDetection(python, config)
  assert.equal(res.success, true)
  assert.equal(prewarmOverlayCalls.length, 1, '开启检测时应并行预创建隐藏入库浮窗')
  assert.equal(prewarmOverlayCalls[0].visible, false, '预创建浮窗在未检测到仓库+背包前应保持隐藏')

  // 等待后台 scheduleStashWorkerWarmup 完成
  const warmed = await controller.stashWarmupPending
  assert.equal(warmed, true)
  assert.equal(probeCalls, 1)
  assert.equal(spawnCalls, 1)
  assert.equal(controller.stashWorker?.isReady(), true)

  await controller.stopDetection()
  assert.equal(controller.stashWorker, null)
})

test('BagRuntimeController: 面对管理员权限游戏且未连接提权宿主时静默跳过预热，绝不触发 UAC', async (t) => {
  let probeCalls = 0
  let spawnCalls = 0
  const broker = {
    currentElevatedCache: false,
    hasActiveConnection: () => false,
    hasStandardGameElevationCache: () => false,
    shouldUseElevatedHost: async () => {
      probeCalls += 1
      return true
    }
  }
  const { controller, config } = createBagControllerHarness(t, {
    broker,
    spawnWorker: async () => {
      spawnCalls += 1
      return createFakeWorkerChild()
    }
  })
  const python = {
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
    detectPythonPath: () => 'fake-python.exe'
  }

  const res = await controller.startDetection(python, config)
  assert.equal(res.success, true)
  const warmed = await controller.stashWarmupPending
  assert.equal(warmed, false)
  assert.equal(probeCalls, 1)
  assert.equal(spawnCalls, 0, '需要 UAC 提权时禁止后台静默拉起 worker')

  await controller.stopDetection()
})

test('WindowActivationService: bag-auto-stash 在游戏已确认前台且权限已匹配时走零子进程快路径，否则回退标准激活', async () => {
  let spawnCalls = 0
  let fastContext = {
    foreground: true,
    elevationVerified: true,
    target: { title: '流放之路', processName: 'PathOfExile_x64.exe' }
  }
  const service = new WindowActivationService({
    gameWindowRegistry: { getTitles: () => ['流放之路'], getProcessNames: () => ['PathOfExile_x64.exe'] },
    pythonPathProvider: () => 'fake-python.exe',
    platform: 'win32',
    getFastForegroundContext: () => fastContext,
    activateWindowsGame: async () => {
      spawnCalls += 1
      return {
        success: true,
        code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED,
        target: { title: '流放之路', processName: 'PathOfExile_x64.exe' }
      }
    }
  })

  // 1. 前台 + 权限已验证 + bag-auto-stash -> 零子进程快路径
  const fastResult = await service.activateGame({ source: 'bag-auto-stash' })
  assert.equal(fastResult.success, true)
  assert.equal(fastResult.code, WINDOW_ACTIVATION_CODES.GAME_ACTIVATED)
  assert.equal(fastResult.fastPath, true)
  assert.equal(spawnCalls, 0)

  // 2. 权限未验证（例如游戏以管理员运行）-> 必须回退标准激活校验权限
  fastContext = { foreground: true, elevationVerified: false }
  const fallbackPriv = await service.activateGame({ source: 'bag-auto-stash' })
  assert.equal(fallbackPriv.success, true)
  assert.equal(fallbackPriv.fastPath, undefined)
  assert.equal(spawnCalls, 1)

  // 3. 游戏不在前台 -> 必须回退标准激活
  fastContext = { foreground: false, elevationVerified: true }
  await service.activateGame({ source: 'bag-auto-stash' })
  assert.equal(spawnCalls, 2)

  // 4. 非 bag-auto-stash 来源（如做装/回城）-> 保持标准激活
  fastContext = { foreground: true, elevationVerified: true }
  await service.activateGame({ source: 'combat-portal' })
  assert.equal(spawnCalls, 3)
})

test('Python detector: 模块超集缓存与 runtime-manifest 核验复用同一运行时，且缺模块真实报错不误判', async (t) => {
  t.after(() => {
    configurePythonRuntime({ isPackaged: false, resourcesPath: process.resourcesPath || '', env: process.env })
    resetPythonRuntimeCache()
  })
  configurePythonRuntime({ isPackaged: false, resourcesPath: '', env: {} })

  const rEmpty = await resolvePythonRuntimeAsync([])
  assert.equal(rEmpty.ready, true)
  assert.equal(rEmpty.source, 'prepared')

  const t0 = performance.now()
  const rDetect = await resolvePythonRuntimeAsync(['cv2', 'mss', 'numpy'])
  const rWorker = await resolvePythonRuntimeAsync(['mss', 'numpy', 'pyperclip', 'pynput'])
  const elapsedMs = performance.now() - t0

  assert.equal(rDetect.ready, true)
  assert.equal(rWorker.ready, true)
  assert.equal(rDetect.path, rEmpty.path)
  assert.equal(rWorker.path, rEmpty.path)
  assert.ok(elapsedMs < 50, `不同模块子集命中超集缓存应近乎 0ms，实测 ${elapsedMs.toFixed(2)}ms`)

  // 不存在的模块绝不能被 manifest 快速路径误判为存在
  const missing = resolvePythonRuntime(['__poe_nonexistent_module_9999__'])
  assert.equal(missing.ready, false)
  assert.equal(missing.path, null)
})

test('BagRuntimeController: 监听提权宿主 connected 自动补预热、平滑替换普通 Worker、入库中延迟切换且清理无泄漏', async (t) => {
  if (process.platform !== 'win32') return

  // 场景 A：初始管理员游戏未连 Host 跳过预热；随后连上 Host 触发 connected 立即静默预热提权 Worker
  {
    const broker = new EventEmitter()
    let connected = false
    broker.currentElevatedCache = false
    broker.hasActiveConnection = () => connected
    broker.isConnected = () => connected
    broker.hasStandardGameElevationCache = () => false
    broker.shouldUseElevatedHost = async () => true

    let spawnCalls = 0
    const { controller, config } = createBagControllerHarness(t, {
      broker,
      spawnWorker: async () => {
        spawnCalls += 1
        const child = createFakeWorkerChild()
        child.isRemoteElevated = connected
        setImmediate(() => {
          child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n')
        })
        return child
      }
    })
    const python = {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
      detectPythonPath: () => 'fake-python.exe'
    }

    await controller.startDetection(python, config)
    assert.equal(await controller.stashWarmupPending, false)
    assert.equal(spawnCalls, 0)

    connected = true
    broker.emit('connected')
    assert.equal(await controller.stashWarmupPending, true)
    assert.equal(spawnCalls, 1)
    assert.equal(controller.stashWorker?.isReady(), true)
    assert.equal(controller.stashWorker?.isElevated, true)

    assert.equal(broker.listenerCount('connected'), 1)
    await controller.cleanupBagProcesses()
    assert.equal(broker.listenerCount('connected'), 0, 'cleanupBagProcesses 必须清理 connected 监听器防泄漏')
  }

  // 场景 B + C：先预热普通 Worker，若入库进行中收到 connected 不中途打断，入库完成后再自动替换为提权 Worker
  {
    const broker = new EventEmitter()
    let connected = false
    broker.currentElevatedCache = false
    broker.hasActiveConnection = () => connected
    broker.isConnected = () => connected
    broker.hasStandardGameElevationCache = () => false
    broker.shouldUseElevatedHost = async () => connected

    const spawnedChildren = []
    const { controller, config } = createBagControllerHarness(t, {
      broker,
      spawnWorker: async () => {
        const child = createFakeWorkerChild()
        child.pid = 51000 + spawnedChildren.length
        child.isRemoteElevated = connected
        child.written = []
        child.stdin.write = (line, cb) => {
          child.written.push(String(line))
          cb?.(null)
          return true
        }
        spawnedChildren.push(child)
        setImmediate(() => {
          child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n')
        })
        return child
      }
    })
    const python = {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
      detectPythonPath: () => 'fake-python.exe'
    }

    await controller.startDetection(python, config)
    assert.equal(await controller.stashWarmupPending, true)
    assert.equal(spawnedChildren.length, 1)
    assert.equal(controller.stashWorker?.isElevated, false)

    // 模拟正在执行入库时连上提权宿主：绝不能中途打断普通 Worker
    controller.applyDetectionState({ ready: true, stashReady: true, foreground: true })
    const startRes = await controller.startStashProcess(python, null)
    assert.equal(startRes.success, true)
    assert.equal(controller.isStashInProgress(), true)

    connected = true
    broker.emit('connected')
    assert.equal(spawnedChildren[0].killed, false, '入库进行中绝不能中途打断当前 Worker')
    assert.equal(spawnedChildren.length, 1)

    // 入库完成后自动触发平滑替换，销毁普通 Worker 并后台预热提权 Worker
    const runCmd = JSON.parse(spawnedChildren[0].written.find(line => line.includes('run-stash')))
    spawnedChildren[0].stdout.emit('data', `EVENT {"event":"stash-completed","runId":"${runCmd.runId}","stashedSlots":1,"progress":100}\n`)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(spawnedChildren[0].killed, true, '入库结束后应平滑销毁旧普通权限 Worker')
    assert.equal(await controller.stashWarmupPending, true)
    assert.equal(spawnedChildren.length, 2)
    assert.equal(controller.stashWorker?.isElevated, true)

    await controller.cleanupBagProcesses()
  }
})

test('BagRuntimeController: 同权限提权 SmartChildProxy 未 attach 完成前点击入库直接复用在途 warmup，绝不误杀重建', async (t) => {
  if (process.platform !== 'win32') return

  const broker = new EventEmitter()
  broker.currentElevatedCache = false
  broker.hasActiveConnection = () => true
  broker.isConnected = () => true
  broker.hasStandardGameElevationCache = () => false
  broker.shouldUseElevatedHost = async () => true

  let spawnCalls = 0
  let resolveAttach
  let killedBeforeReady = false
  const remoteChild = new RemoteElevatedChild({ requestId: 'req-bag-1', operationId: 'bag.auto-stash' })
  const originalKill = remoteChild.kill.bind(remoteChild)
  remoteChild.kill = (...args) => {
    killedBeforeReady = true
    return originalKill(...args)
  }

  const { controller, config } = createBagControllerHarness(t, {
    broker,
    spawnWorker: async () => {
      spawnCalls += 1
      return new SmartChildProxy(
        new Promise(resolve => { resolveAttach = resolve }),
        { stdinMode: 'pipe', intendedElevated: true }
      )
    }
  })
  const python = {
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
    detectPythonPath: () => 'fake-python.exe'
  }

  await controller.startDetection(python, config)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(spawnCalls, 1)
  assert.equal(controller.stashWorker?.isWarming, true)
  assert.equal(controller.stashWorker?.intendedElevated, true)
  assert.equal(controller.stashWorker?.isElevated, true)

  // SmartChildProxy 尚未 _attach() 完成时用户立刻点击自动入库
  controller.applyDetectionState({ ready: true, stashReady: true, foreground: true })
  const stashPromise = controller.startStashProcess(python, null)
  await new Promise(resolve => setImmediate(resolve))

  assert.equal(spawnCalls, 1, '绝不能误判在途提权 Worker 为普通权限并强杀重拉')
  assert.equal(killedBeforeReady, false)

  // 完成 _attach() 与 worker-ready，在途 startStashProcess 直接复用完成启动
  resolveAttach(remoteChild)
  await new Promise(resolve => setImmediate(resolve))
  remoteChild.accept({ type: 'started', requestId: 'req-bag-1', processId: 88123 })
  remoteChild.accept({
    type: 'stdout',
    requestId: 'req-bag-1',
    data: 'EVENT {"event":"worker-ready","modelPreloaded":true}\n'
  })

  const started = await stashPromise
  assert.equal(started.success, true)
  assert.equal(started.worker, true)
  assert.equal(spawnCalls, 1)
  await controller.cleanupBagProcesses()
})

test('BagStashWorkerManager 拆分 spawn 等待与初始化计时，且提权取消时不静默降级二次冷启', async (t) => {
  // 1. 等待 spawn 与 Worker 初始化分阶段独立计时
  const child = new EventEmitter()
  child.pid = null
  child.killed = false
  child.exitCode = null
  child.isAttachPending = true
  child.intendedElevated = true
  child.stdout = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}
  child.stdin = { destroyed: false, write: (_l, cb) => { cb?.(null); return true }, end: () => {} }
  child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }

  const manager = new BagStashWorkerManager({
    spawnTimeoutMs: 650,
    readyTimeoutMs: 650,
    spawnWorker: () => child
  })
  const warmupPromise = manager.warmup({ intendedElevated: true })
  // 400ms 后完成 spawn（重置进入 ready 阶段 650ms），再 400ms 后就绪（总耗时 800ms > 单阶段 650ms 仍应成功）
  setTimeout(() => {
    child.isAttachPending = false
    child.isRemoteElevated = true
    child.pid = 77701
    child.emit('spawn')
  }, 400)
  setTimeout(() => {
    child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n')
  }, 800)

  const ready = await warmupPromise
  assert.equal(ready.ready, true)
  assert.equal(ready.pid, 77701)
  manager.dispose()

  // 2. 提权取消（ELEVATION_CANCELLED）直接失败返回，绝不静默降级再拉一次一次性 stash 触发二次 UAC
  const modes = []
  const { controller, config } = createBagControllerHarness(t, {
    broker: null,
    spawnWorker: async (_py, mode) => {
      modes.push(mode)
      const err = Object.assign(new Error('用户取消了管理员授权'), { code: 'ELEVATION_CANCELLED' })
      throw err
    }
  })
  const python = {
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
    detectPythonPath: () => 'fake-python.exe'
  }
  await controller.startDetection(python, config)
  await controller.stashWarmupPending
  modes.length = 0

  controller.applyDetectionState({ ready: true, stashReady: true, foreground: true })
  const res = await controller.startStashProcess(python, null)
  assert.equal(res.success, false)
  assert.equal(res.errorCode, 'ELEVATION_CANCELLED')
  assert.deepEqual(modes, ['worker'], 'ELEVATION_CANCELLED 后不得静默降级二次启动 stash')
  await controller.cleanupBagProcesses()
})

test('BagRuntimeController.spawnPython 默认注入 OPENBLAS_NUM_THREADS=1 与 OMP_NUM_THREADS=1', async (t) => {
  const prevOpenBlas = process.env.OPENBLAS_NUM_THREADS
  const prevOmp = process.env.OMP_NUM_THREADS
  delete process.env.OPENBLAS_NUM_THREADS
  delete process.env.OMP_NUM_THREADS
  t.after(() => {
    if (prevOpenBlas === undefined) delete process.env.OPENBLAS_NUM_THREADS
    else process.env.OPENBLAS_NUM_THREADS = prevOpenBlas
    if (prevOmp === undefined) delete process.env.OMP_NUM_THREADS
    else process.env.OMP_NUM_THREADS = prevOmp
  })

  const capturedEnvs = []
  const fakeBroker = {
    platform: 'win32',
    isElevatedOperation: () => true,
    hasActiveConnection: () => false,
    hasStandardGameElevationCache: () => true,
    spawnSmart: async ({ env }) => {
      capturedEnvs.push({ ...env })
      return createFakeWorkerChild()
    }
  }
  const { controller } = createBagControllerHarness(t, { broker: fakeBroker })
  const python = {
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' }),
    detectPythonPath: () => 'fake-python.exe'
  }
  const child = await controller.spawnPython(python, 'worker', '')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(capturedEnvs.length, 1)
  assert.equal(capturedEnvs[0].OPENBLAS_NUM_THREADS, '1')
  assert.equal(capturedEnvs[0].OMP_NUM_THREADS, '1')
  child.kill()
})

test('InterfaceDetectionCoordinator: 启动恢复期多消费者跨 tick 注册微批合并只启动 1 次，且同目标集不重启并注入单线程 OpenBLAS', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-detect-batch-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  // 用源码校验 createServices.js 生产配置开启了首次冷启微批合并窗口
  const servicesSrc = fs.readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(servicesSrc, /new InterfaceDetectionCoordinator\(\{[\s\S]*?initialReconcileDelayMs:\s*40/)

  const coordSrc = fs.readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('const moduleDir = path.dirname(fileURLToPath(import.meta.url))', "const moduleDir = '.'")
    .replace('export class InterfaceDetectionCoordinator', 'class InterfaceDetectionCoordinator')

  const spawned = []
  const writes = []
  const Coordinator = vm.runInNewContext(`${coordSrc}\nInterfaceDetectionCoordinator`, {
    app: { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: false },
    path,
    fs: { ...fs, existsSync: () => true },
    InterfaceTitleRegistry,
    createDetectionProcessDiagnostics,
    createEventLineParser,
    waitForDetectionStartup,
    describeDetectionExit,
    getSharedPythonLogBuffer: () => null,
    writeTempJsonSync: (fw, name, data) => {
      writes.push(structuredClone(data))
      return writeTempJsonSync(fw, name, data)
    },
    structuredClone,
    setTimeout,
    clearTimeout,
    setImmediate,
    process: { env: {} },
    console: { log() {}, error() {} },
    spawn: (_exe, args, options) => {
      const child = Object.assign(new EventEmitter(), {
        pid: 9000 + spawned.length,
        exitCode: null,
        signalCode: null,
        killed: false,
        args,
        options
      })
      child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
      child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} })
      child.kill = () => {
        child.killed = true
        child.exitCode = 0
        setImmediate(() => child.emit('close', 0, 'SIGTERM'))
        return true
      }
      spawned.push(child)
      setImmediate(() => {
        child.emit('spawn')
        child.stdout.emit('data', 'EVENT {"event":"detection-state","foreground":true,"ready":false}\n')
      })
      return child
    }
  })

  // 测试实例放宽微批窗口至 200ms，避免 Windows 15.6ms 定时器粒度与共享 CI 满载导致两次 6ms tick 跨窗抖动
  // （生产配置 initialReconcileDelayMs: 40 已在上方源码断言中严格锁定）
  const coordinator = new Coordinator({
    python: { detectPythonPath: () => 'fake-python.exe' },
    fileWatcher: { getFilePaths: () => ({ tempDir: tmpDir }) },
    logger: { record() {} },
    titleRegistryPath: path.join(tmpDir, 'titles.json'),
    initialReconcileDelayMs: 200
  })

  // 模拟启动恢复期 3 个消费者在不同 tick（间隔 6ms）到达主进程
  const p1 = coordinator.registerConsumer('bag', {
    module_enabled: true,
    templates: { stash_title: 'stash.png', inventory_title: 'inv.png' }
  })
  await new Promise(resolve => setTimeout(resolve, 6))
  const p2 = coordinator.registerConsumer('stash-pickup', {
    templates: { stash_title: 'stash.png', inventory_title: 'inv.png' }
  })
  await new Promise(resolve => setTimeout(resolve, 6))
  const p3 = coordinator.registerConsumer('junfeng-highlight', {
    templates: { inventory_title: 'inv.png', junfeng_reward_title: 'reward.png' }
  })

  await Promise.all([p1, p2, p3])
  assert.equal(spawned.length, 1, '启动恢复期 3 个消费者跨 tick 注册应合并为单次冷启，零 SIGTERM 重启')
  assert.deepEqual(writes[0].active_targets, ['inventory', 'reward', 'stash'])
  assert.equal(spawned[0].options.env.OPENBLAS_NUM_THREADS, '1')
  assert.equal(spawned[0].options.env.OMP_NUM_THREADS, '1')

  // 已经运行后再注册同目标集的消费者且仅带未激活目标模板字段，不应触发重启
  await coordinator.registerConsumer('chaos-recipe', {
    templates: { stash_title: 'stash.png', inventory_title: 'inv.png', allflame_receiver_title: 'unused.png' }
  })
  assert.equal(spawned.length, 1, '同目标集注册或未激活目标模板字段变化不应重启检测进程')
  coordinator.cleanup()
  await coordinator.draining
})

test('MapMechanicRollerManager: 单一普通权限常驻 OCR，未启用不拉起、提权宿主 connected 绝不杀旧换模重建且清理零残留监听', async () => {
  if (process.platform !== 'win32') return
  const broker = new EventEmitter()
  let connected = false
  broker.currentElevatedCache = false
  broker.hasActiveConnection = () => connected
  broker.shouldUseElevatedHost = async () => true

  let elevatedSpawns = 0
  let fallbackSpawns = 0
  let nextPid = 55000
  const makeChild = (elevated) => {
    const c = createFakeWorkerChild()
    c.pid = ++nextPid
    c.isRemoteElevated = elevated
    c.stdin.write = (line) => {
      if (String(line).includes('"shutdown"')) {
        setImmediate(() => c.kill())
      }
      return true
    }
    setImmediate(() => c.stdout.emit('data', `EVENT ${JSON.stringify({ event: 'ready', pid: c.pid, ocrInitCount: 1 })}\n`))
    return c
  }

  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'fake-python.exe' },
    elevatedAutomation: broker,
    platform: 'win32',
    resolveScriptPath: () => 'fake_mechanic.py',
    spawnOperation: () => { elevatedSpawns += 1; return makeChild(true) },
    fallbackSpawn: () => { fallbackSpawns += 1; return makeChild(false) },
    stopProcess: async child => { child.kill(); return true }
  })

  // 未启用、未预热时收到 connected 不应擅自拉起 RapidOCR Worker
  connected = true
  broker.emit('connected')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(elevatedSpawns, 0)
  assert.equal(fallbackSpawns, 0)

  // 启用并预热：仅以单一本地普通权限视觉/OCR Worker 启动（不通过提权 Host 拉起高权限 OCR）
  connected = false
  await mgr.syncRuntimeConfig({ enabled: true, config: { enabled: true } })
  const prewarmRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(prewarmRes.success, true)
  assert.equal(fallbackSpawns, 1)
  assert.equal(elevatedSpawns, 0)
  assert.equal(mgr.worker.isRemoteElevated, false)
  const initialPid = mgr.worker.pid

  // 提权宿主连上后，严禁销毁或重建已常驻的普通权限 OCR Worker
  connected = true
  broker.emit('connected')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(elevatedSpawns, 0, '提权宿主连上后绝不允许通过提权通道重建 OCR Worker')
  assert.equal(fallbackSpawns, 1, '提权宿主连上后绝不允许重启本地 OCR Worker')
  assert.equal(mgr.worker.pid, initialPid, '健康启用周期内 OCR Worker PID 必须保持不变')
  assert.equal(mgr.getStatus().visionInitCount, 1, 'OCR 模型初始化计数必须严格为 1')

  assert.equal(broker.listenerCount('connected'), 0, '不再监听 broker connected 事件触发换模重建')
  assert.equal(broker.listenerCount('disconnected'), 1, '仅监听 broker disconnected 用于断连停机兜底')
  await mgr.cleanup()
  assert.equal(broker.listenerCount('disconnected'), 0, 'cleanup() 必须移除 disconnected 监听器防泄漏')
})

test('LocalizationRuntime: 大词库 snapshot() 与全量 current() 零差异且避免全量词典构建与逐条 visibleText 跨 VM 风暴', () => {
  const emitter = new EventEmitter()
  const callStats = { createDictSizes: [], visibleTextCalls: 0, structureCalls: 0 }
  const fakeRules = {
    on: (...args) => emitter.on(...args),
    off: (...args) => emitter.off(...args),
    call(name, ...args) {
      if (name === 'createLocalizationDictionary') {
        callStats.createDictSizes.push(Array.isArray(args[0]) ? args[0].length : -1)
        return localizationText.createLocalizationDictionary(...args)
      }
      if (name === 'localizationStructureAliases') {
        callStats.structureCalls += 1
        return localizationText.localizationStructureAliases(...args)
      }
      if (name === 'visibleText') {
        callStats.visibleTextCalls += 1
        return localizationText.visibleText(...args)
      }
      if (name === 'visceraNameTemplates') return visceraNameTemplates(...args)
      if (name === 'itemNamePrefixTemplates') return itemNamePrefixTemplates(...args)
      throw new Error(`unexpected rule call: ${name}`)
    }
  }

  // 构造 > 2000 条大词库：含无关 stat 行、纯文本 BaseItemTypes、含标记 BaseItemTypes、唯一结构别名、以及会制造多义冲突的碰撞行
  const entries = [
    { kind: 'dat', table: 'ClientStrings', id: 'UniqueStructureAlias', field: 'Text', en: 'Rings', cn: '指环类', tw: '指環類' },
    { kind: 'dat', table: 'ClientStrings', id: 'AmbiguousStructureA', field: 'Text', en: 'Normal', cn: '一般', tw: '一般' },
    { kind: 'dat', table: 'ClientStrings', id: 'AmbiguousStructureB', field: 'Text', en: 'Some Other Unrelated Label', cn: '一般', tw: '一般' },
    { kind: 'dat', table: 'BaseItemTypes', id: 'Metadata/Items/Currency/Chaos', field: 'Name', en: 'Chaos Orb', cn: '混沌石', tw: '混沌石' },
    { kind: 'dat', table: 'BaseItemTypes', id: 'Metadata/Items/Rings/Marked', field: 'Name', en: '[Ring|Ruby Ring]', cn: '<tag>{红玉戒指}', tw: '紅玉戒指' }
  ]
  for (let i = 0; i < 600; i += 1) {
    entries.push({
      kind: 'dat',
      table: 'BaseItemTypes',
      id: `Metadata/Items/Test/Base${i}`,
      field: 'Name',
      en: `Test Base ${i}`,
      cn: `测试底材 ${i}`,
      tw: `測試底材 ${i}`
    })
  }
  for (let i = 0; i < 2200; i += 1) {
    entries.push({
      kind: 'stat',
      table: 'stat_descriptions',
      id: `stat_${i}`,
      field: 'Text',
      en: `+{0} to Synthetic Stat ${i}`,
      cn: `+{0} 合成属性 ${i}`,
      tw: `+{0} 合成屬性 ${i}`
    })
  }

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => entries,
    revision: () => 'rev-large-1',
    analysisRules: fakeRules
  })

  const snap = runtime.snapshot()
  assert.equal(runtime.dictionary, null, '仅调用 snapshot() 不得触发重量级全量 dictionary 构建')
  assert.equal(callStats.createDictSizes.length, 1)
  assert.ok(callStats.createDictSizes[0] < 50, `snapshot() 仅应向 createLocalizationDictionary 传入结构子集，实际传入 ${callStats.createDictSizes[0]}`)
  assert.ok(callStats.visibleTextCalls < 20, `纯文本 BaseItemTypes 应命中首条恒等探针而非逐条跨 VM，实际调用 ${callStats.visibleTextCalls} 次`)
  assert.equal(snap.structureAliases['指环类'], 'Rings')
  assert.equal(snap.structureAliases['一般'], undefined, '两遍冲突感知子集必须保留多义碰撞，防止误放行歧义结构别名')
  assert.equal(snap.nameAliases['混沌石'], 'Chaos Orb')
  assert.equal(snap.nameAliases['红玉戒指'], 'Ruby Ring')

  // 二次 snapshot() 直接命中缓存，零规则调用
  const beforeSecond = callStats.createDictSizes.length
  const snapCached = runtime.snapshot()
  assert.equal(callStats.createDictSizes.length, beforeSecond)
  assert.deepEqual(snapCached, snap)

  // 随后调用全量 current()（供 parseItem/做装使用）：产出与轻量 snapshot() 100% 深度相等
  const full = runtime.current()
  assert.ok(runtime.dictionary, 'current() 必须填充完整 dictionary')
  assert.equal(callStats.createDictSizes.at(-1), entries.length)
  assert.deepEqual(snap, full)

  // 规则热更事件必须同步失效 snapshot 缓存与全量缓存
  emitter.emit('updated', { source: 'cloud', releaseId: 'r2' })
  assert.equal(runtime.cachedRevision, null)
  assert.equal(runtime.snapshotRevision, null)
  assert.equal(runtime.snapshotValue, null)
  const rebuiltSnap = runtime.snapshot()
  assert.deepEqual(rebuiltSnap, snap)
})

test('LocalizationRuntime: 自定义 visibleText 改写纯文本时探针自动关闭快路径', () => {
  let calls = 0
  const customRules = {
    call(name, ...args) {
      if (name === 'createLocalizationDictionary') return localizationText.createLocalizationDictionary(...args)
      if (name === 'localizationStructureAliases') return localizationText.localizationStructureAliases(...args)
      if (name === 'visibleText') {
        calls += 1
        return `CUSTOM:${String(args[0] || '')}`
      }
      if (name === 'visceraNameTemplates') return []
      if (name === 'itemNamePrefixTemplates') return []
      throw new Error(`unexpected: ${name}`)
    }
  }
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [
      { kind: 'dat', table: 'BaseItemTypes', id: 'b1', field: 'Name', en: 'Chaos Orb', cn: '混沌石' },
      { kind: 'dat', table: 'BaseItemTypes', id: 'b2', field: 'Name', en: 'Divine Orb', cn: '神圣石' }
    ],
    revision: () => 'rev-custom',
    analysisRules: customRules
  })
  const snap = runtime.snapshot()
  assert.equal(calls, 4, '自定义 visibleText 改写纯文本时应对全部非空文本逐条透传')
  assert.equal(snap.nameAliases['CUSTOM:混沌石'], 'CUSTOM:Chaos Orb')
  assert.equal(snap.nameAliases['CUSTOM:神圣石'], 'CUSTOM:Divine Orb')
})

test('BagRuntimeController: 启动检测与开仓就绪自动非阻塞预热 localizationRuntime.warmSnapshot，停用取消待执行定时器', async (t) => {
  let warmCount = 0
  const broker = new EventEmitter()
  broker.currentElevatedCache = true
  broker.hasActiveConnection = () => false
  broker.hasStandardGameElevationCache = () => false
  broker.shouldUseElevatedHost = async () => false

  const { controller, config, detectionSubscribers } = createBagControllerHarness(t, {
    broker,
    spawnWorker: async () => {
      const child = createFakeWorkerChild()
      setImmediate(() => child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n'))
      return child
    }
  })
  const emitDetection = (state) => {
    for (const listener of detectionSubscribers) listener(state)
  }
  controller.localizationRuntime = {
    warmSnapshot: () => { warmCount += 1; return true },
    snapshot: () => ({ serverId: 'international' })
  }

  const fakePython = {
    detectPythonPath: () => 'fake-python.exe',
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' })
  }

  // 启动检测时异步预约预热，不阻塞 startDetection 返回
  const startRes = await controller.startDetection(fakePython, config)
  assert.equal(startRes.success, true)
  assert.equal(warmCount, 0, 'startDetection 返回前不应同步阻塞执行汉化快照预热')

  // 立即停用应取消挂起的预热定时器
  await controller.stopDetection()
  await new Promise(resolve => setTimeout(resolve, 160))
  assert.equal(warmCount, 0, 'stopDetection 必须取消挂起的汉化快照预热定时器')

  // 重新启动后等待后台预热触发
  await controller.startDetection(fakePython, config)
  await new Promise(resolve => setTimeout(resolve, 180))
  assert.equal(warmCount, 1, 'startDetection 完成后应在后台自动执行一次 warmSnapshot()')

  // 首次检测到仓库+背包打开时补一次非阻塞预热（应对期间云端规则刚热更）
  emitDetection({ running: true, ready: true, stashReady: true, foreground: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(warmCount, 2, '首次进入 ready+foreground 时应顺手触发后台 warmSnapshot()')

  await controller.cleanupBagProcesses()
})

test('BagRuntimeController & WindowActivationService: UAC 点否后给出游戏内恢复指引且不锁死重试', async (t) => {
  // 1. WindowActivationService.activateGame 透传 uacCancelled 与清晰指引，且不误报杀软/UIPI 遥测
  const blockedEvents = []
  const service = new WindowActivationService({
    platform: 'win32',
    pythonPathProvider: () => 'fake-python.exe',
    gameWindowRegistry: {
      getTitles: () => ['流放之路'],
      getProcessNames: () => ['PathOfExile_x64.exe']
    },
    onElevationBlocked: reason => blockedEvents.push(reason),
    activateWindowsGame: async () => ({
      success: false,
      code: WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH,
      uacCancelled: true,
      message: '您取消了管理员授权，无法向管理员权限游戏发送点击；请重新触发并在系统弹窗中点“是”，或右键以管理员身份运行流放助手'
    })
  })
  const actRes = await service.activateGame({ source: 'bag-auto-stash' })
  assert.equal(actRes.success, false)
  assert.equal(actRes.code, WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH)
  assert.equal(actRes.uacCancelled, true)
  assert.match(actRes.message, /以管理员身份运行流放助手/)
  assert.deepEqual(blockedEvents, [], 'UAC 用户取消不得误记入 elevationBlocked 遥测')

  // 2. BagRuntimeController 在窗口激活或 Worker 阶段因 UAC 点否失败时，向游戏内浮层发出清晰恢复提示且再次触发可直接恢复
  const notices = []
  let activateAttempt = 0
  let workerAttempt = 0
  const { controller, config } = createBagControllerHarness(t, {
    broker: null,
    spawnWorker: async () => {
      workerAttempt += 1
      if (workerAttempt === 1) {
        throw Object.assign(new Error('用户取消了管理员授权'), { code: 'ELEVATION_CANCELLED' })
      }
      const child = createFakeWorkerChild()
      setImmediate(() => child.stdout.emit('data', 'EVENT {"event":"worker-ready","modelPreloaded":true}\n'))
      return child
    }
  })
  controller.mechanicFeedbackOverlay = {
    showGameNotice: payload => notices.push(payload)
  }
  controller.bagWindowApi = {
    ...controller.bagWindowApi,
    activateGameWindow: async () => {
      activateAttempt += 1
      if (activateAttempt === 1) {
        return {
          success: false,
          code: WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH,
          uacCancelled: true,
          message: '您取消了管理员授权，请重新触发并在弹窗中点“是”'
        }
      }
      return { success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED }
    }
  }

  const fakePython = {
    detectPythonPath: () => 'fake-python.exe',
    resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'fake-python.exe' })
  }
  await controller.startDetection(fakePython, config)
  await controller.stashWarmupPending
  workerAttempt = 0
  controller.applyDetectionState({
    ready: true,
    stashReady: true,
    foreground: true,
    gameBounds: { x: 0, y: 0, width: 1920, height: 1080 }
  })

  // 第一次点击：激活阶段 UAC 点否
  const first = await controller.startStashProcess(fakePython, null)
  assert.equal(first.success, false)
  assert.equal(first.errorCode, WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH)
  assert.equal(first.uacCancelled, true)
  assert.equal(controller.session.stashing, false, '激活阶段 UAC 点否后必须释放 stashing 状态')
  assert.equal(notices.length, 1)
  assert.equal(notices[0].badge, '需要授权')
  assert.match(notices[0].detail, /点“是”.*管理员身份运行流放助手/)

  // 第二次点击：激活通过，但 Worker 启动阶段 UAC 点否
  const second = await controller.startStashProcess(fakePython, null)
  assert.equal(second.success, false)
  assert.equal(second.errorCode, 'ELEVATION_CANCELLED')
  assert.equal(second.uacCancelled, true)
  assert.equal(controller.session.stashing, false, 'Worker 阶段 UAC 点否后必须释放 stashing 状态')
  assert.equal(notices.length, 2)
  assert.equal(notices[1].badge, '需要授权')

  // 第三次点击：用户点“是”批准授权 -> 立即正常启动自动入库
  const third = await controller.startStashProcess(fakePython, null)
  assert.equal(third.success, true)
  assert.equal(third.worker, true)

  // 3. IPC 装配契约：registerBagHandlers 必须透传 mechanicFeedbackOverlay
  const ipcIndexSource = fs.readFileSync(path.join(process.cwd(), 'electron/modules/ipc/index.js'), 'utf8')
  assert.match(ipcIndexSource, /registerBagHandlers\([\s\S]*?mechanicFeedbackOverlay,/)

  await controller.cleanupBagProcesses()
})
