import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { BagRuntimeController } from '../electron/modules/bag/sessionController.js'
import { configureElevatedAutomation, getElevatedAutomation } from '../electron/modules/elevatedAutomation/index.js'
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
