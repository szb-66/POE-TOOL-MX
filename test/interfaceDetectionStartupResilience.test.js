import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  DETECTION_STARTUP_TIMEOUT_CODE,
  createEventLineParser,
  describeDetectionExit,
  waitForDetectionStartup
} from '../electron/modules/bag/orchestrator.js'
import { createDetectionProcessDiagnostics } from '../electron/modules/interfaceDetection/processDiagnostics.js'
import { InterfaceTitleRegistry } from '../electron/modules/interfaceDetection/titleRegistry.js'
import { writeTempJsonSync } from '../electron/modules/watcher/tempJsonFile.js'
import { resolvePythonRuntime } from '../electron/modules/python/detector.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bagScriptPath = path.join(repoRoot, 'src/assets/scripts/bag_auto_stash_template.py')
const runtimePython = resolvePythonRuntime(['cv2', 'mss', 'numpy']).path

function loadCoordinatorClass(spawnImpl, extraGlobals = {}) {
  const coordSrc = fs.readFileSync(new URL('../electron/modules/interfaceDetection/coordinator.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('const moduleDir = path.dirname(fileURLToPath(import.meta.url))', "const moduleDir = '.'")
    .replace('export class InterfaceDetectionCoordinator', 'class InterfaceDetectionCoordinator')
  return vm.runInNewContext(`${coordSrc}\nInterfaceDetectionCoordinator`, {
    app: { getPath: () => os.tmpdir(), getAppPath: () => repoRoot, isPackaged: false },
    path,
    fs: { ...fs, existsSync: () => true },
    InterfaceTitleRegistry,
    createDetectionProcessDiagnostics,
    createEventLineParser,
    waitForDetectionStartup,
    describeDetectionExit,
    getSharedPythonLogBuffer: () => null,
    writeTempJsonSync,
    structuredClone,
    setTimeout,
    clearTimeout,
    setImmediate,
    clearImmediate,
    process: { env: {} },
    console: { log() {}, error() {} },
    spawn: spawnImpl,
    ...extraGlobals
  })
}

function createMockDetectionChild({ autoReady = false, autoFailMessage = '', stayHung = false } = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: Math.floor(20000 + Math.random() * 20000),
    exitCode: null,
    signalCode: null,
    killed: false
  })
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} })
  child.kill = (signal = 'SIGTERM') => {
    if (child.exitCode !== null || child.signalCode) return true
    child.killed = true
    child.signalCode = signal
    setImmediate(() => {
      child.emit('exit', null, signal)
      child.emit('close', null, signal)
    })
    return true
  }
  setImmediate(() => {
    child.emit('spawn')
    if (autoReady) {
      child.stdout.emit('data', 'EVENT {"event":"detection-state","foreground":true,"ready":false}\n')
    } else if (autoFailMessage) {
      child.stdout.emit('data', `EVENT ${JSON.stringify({ event: 'detection-error', reason: autoFailMessage })}\n`)
    } else if (!stayHung) {
      child.exitCode = 2
      child.emit('exit', 2, null)
      child.emit('close', 2, null)
    }
  })
  return child
}

test('waitForDetectionStartup: 主进程同步卡顿跨过超时点时，不应在 Poll 读出已到达的 detection-state 前误杀子进程', async (t) => {
  // 使用真实 Node 子进程与真实 OS 管道复现 libuv Timers-before-Poll 竞态：
  // 子进程 40ms 后写入 detection-state 到 stdout 管道；主进程在 check 阶段（setImmediate）同步卡死 260ms 跨过 120ms 超时点，
  // 恢复后 libuv 先进入 Timers 阶段再进入 Poll 阶段。
  const child = spawn(
    process.execPath,
    ['-e', 'setTimeout(() => { process.stdout.write(\'EVENT {"event":"detection-state","ready":false}\\n\'); setTimeout(() => {}, 5000); }, 40)'],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  )
  t.after(() => {
    try { child.kill('SIGKILL') } catch {}
  })

  const startup = waitForDetectionStartup(child, { timeoutMs: 120 })
  await new Promise(resolve => setImmediate(() => {
    const blockUntil = Date.now() + 260
    while (Date.now() < blockUntil) { /* 在 check 阶段模拟主进程同步长任务阻塞事件循环 */ }
    resolve()
  }))

  await assert.doesNotReject(startup, '已写入 stdout 管道的 detection-state 应在超时前经 Poll 阶段被读出并判定成功')
})

test('waitForDetectionStartup: 收到 detection-starting 后给予有界视觉加载窗口，真实挂死或真实错误仍准确失败', async () => {
  const slowLoader = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    stdout: new EventEmitter()
  })
  const slowPromise = waitForDetectionStartup(slowLoader, { timeoutMs: 80, progressTimeoutMs: 260 })
  setTimeout(() => {
    slowLoader.stdout.emit('data', 'EVENT {"event":"detection-starting","stage":"loading-vision"}\n')
  }, 20)
  setTimeout(() => {
    slowLoader.stdout.emit('data', 'EVENT {"event":"detection-state","ready":false}\n')
  }, 140)
  await assert.doesNotReject(slowPromise, '收到 detection-starting 后在有界窗口内完成加载应成功')

  // 即使收到 detection-starting，如果随后真正挂死仍必须在有界时间内报错超时
  const hungAfterProgress = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    stdout: new EventEmitter()
  })
  const hungPromise = waitForDetectionStartup(hungAfterProgress, { timeoutMs: 60, progressTimeoutMs: 140 })
  hungAfterProgress.stdout.emit('data', 'EVENT {"event":"detection-starting","stage":"loading-vision"}\n')
  await assert.rejects(
    hungPromise,
    (error) => error?.code === DETECTION_STARTUP_TIMEOUT_CODE && /检测进程启动超时，未收到运行状态/.test(error?.message)
  )

  // 收到 detection-starting 后若随后发生真实错误，应立即失败并保留结构化 failureCode / configurationIssueId
  const failedAfterProgress = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    stdout: new EventEmitter()
  })
  const failPromise = waitForDetectionStartup(failedAfterProgress, { timeoutMs: 500, progressTimeoutMs: 2000 })
  const startedAt = Date.now()
  failedAfterProgress.stdout.emit('data', 'EVENT {"event":"detection-starting","stage":"loading-vision"}\n')
  failedAfterProgress.stdout.emit('data', 'EVENT {"event":"detection-error","reason":"界面标题模板无法加载","failureCode":"TEMPLATE_INVALID","configurationIssueId":"template.stash-title"}\n')
  await assert.rejects(
    failPromise,
    (error) => error?.code === 'TEMPLATE_INVALID'
      && error?.failureCode === 'TEMPLATE_INVALID'
      && error?.configurationIssueId === 'template.stash-title'
      && /界面标题模板无法加载/.test(error?.message)
  )
  assert.ok(Date.now() - startedAt < 300, '真实错误应立即拒绝，不得拖延到超时')
})

test('InterfaceDetectionCoordinator: 并发注册启动失败后原子回滚全部新消费者，不泄露 stash-pickup 也不偷启孤立进程，且支持后续正常恢复', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-coord-rollback-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  let mode = 'fail'
  const spawnedConsumers = []
  const Coordinator = loadCoordinatorClass((_exe, args) => {
    const cfgIdx = args.indexOf('--config')
    const cfg = cfgIdx >= 0 ? JSON.parse(fs.readFileSync(args[cfgIdx + 1], 'utf8')) : {}
    spawnedConsumers.push(cfg.active_targets || [])
    return mode === 'fail'
      ? createMockDetectionChild({ autoFailMessage: '模拟启动失败' })
      : createMockDetectionChild({ autoReady: true })
  })

  const coordinator = new Coordinator({
    python: { detectPythonPath: () => 'fake-python.exe' },
    fileWatcher: { getFilePaths: () => ({ tempDir: tmpDir }) },
    logger: { record() {} },
    titleRegistryPath: path.join(tmpDir, 'titles.json'),
    initialReconcileDelayMs: 20
  })
  t.after(async () => {
    coordinator.cleanup()
    await coordinator.draining
  })

  const bagConfig = { module_enabled: true, templates: { stash_title: 's.png', inventory_title: 'i.png' } }
  const stashConfig = { active_targets: ['inventory', 'stash'], templates: { stash_title: 's.png', inventory_title: 'i.png' } }

  const [r1, r2] = await Promise.allSettled([
    coordinator.registerConsumer('bag', bagConfig),
    coordinator.registerConsumer('stash-pickup', stashConfig)
  ])
  assert.equal(r1.status, 'rejected')
  assert.equal(r2.status, 'rejected')

  // 模拟 BagRuntimeController.startDetection catch 块显式注销 bag（而 stashPickup 未显式注销）
  coordinator.unregisterConsumer('bag')
  await new Promise(resolve => setTimeout(resolve, 60))

  assert.deepEqual([...coordinator.consumers], [], '启动失败后所有新消费者均应原子回滚，不得残留 stash-pickup')
  assert.equal(spawnedConsumers.length, 1, '失败回滚后不得偷启第二个孤立检测进程')
  assert.equal(coordinator.child, null)
  assert.equal(coordinator.isStarting(), false)

  // 故障解除后，重新并发注册应能完全恢复正常启动
  mode = 'ok'
  const [ok1, ok2] = await Promise.all([
    coordinator.registerConsumer('bag', bagConfig),
    coordinator.registerConsumer('stash-pickup', stashConfig)
  ])
  assert.equal(ok1.running, true)
  assert.equal(ok2.running, true)
  assert.deepEqual([...coordinator.consumers].sort(), ['bag', 'stash-pickup'])
  assert.equal(spawnedConsumers.length, 2)
})

test('InterfaceDetectionCoordinator: 已有健康消费者运行时，新消费者注册引发重启失败应回滚新消费者并自动恢复原消费者', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-coord-existing-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  let spawnCount = 0
  const Coordinator = loadCoordinatorClass((_exe, args) => {
    spawnCount += 1
    const cfgIdx = args.indexOf('--config')
    const cfg = cfgIdx >= 0 ? JSON.parse(fs.readFileSync(args[cfgIdx + 1], 'utf8')) : {}
    if ((cfg.active_targets || []).includes('reward')) {
      return createMockDetectionChild({ autoFailMessage: '君锋镇模板损坏' })
    }
    return createMockDetectionChild({ autoReady: true })
  })

  const coordinator = new Coordinator({
    python: { detectPythonPath: () => 'fake-python.exe' },
    fileWatcher: { getFilePaths: () => ({ tempDir: tmpDir }) },
    logger: { record() {} },
    titleRegistryPath: path.join(tmpDir, 'titles.json'),
    initialReconcileDelayMs: 0
  })
  t.after(async () => {
    coordinator.cleanup()
    await coordinator.draining
  })

  await coordinator.registerConsumer('bag', {
    module_enabled: true,
    templates: { stash_title: 's.png', inventory_title: 'i.png' }
  })
  assert.equal(coordinator.getState().running, true)

  await assert.rejects(
    coordinator.registerConsumer('junfeng-highlight', {
      active_targets: ['inventory', 'reward'],
      templates: { inventory_title: 'i.png', junfeng_reward_title: 'bad.png' }
    }),
    /君锋镇模板损坏/
  )

  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual([...coordinator.consumers], ['bag'], '新消费者应回滚，原健康消费者应保留')
  assert.equal(coordinator.getState().running, true, '原健康消费者应自动恢复运行')
  assert.ok(spawnCount >= 3)
})

test('PriceCheckService: 界面检测启动窗口期内推迟国际服 177k 词库重型预热，避免阻塞主进程事件循环', async () => {
  const { catalog, status } = await loadTradeCatalog()
  let detectionStarting = true
  let dictBuilds = 0

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { server: { id: 'international' }, clearCache: () => {} },
    catalog,
    catalogStatus: status,
    localizationProvider: () => [{ kind: 'dat', table: 'words', id: '1', field: 'Text2', en: 'Chaos Orb', cn: '混沌石' }],
    localizationRevisionProvider: () => 'rev-test',
    analysisRules: {
      call: (name, ...args) => {
        if (name === 'createLocalizationDictionary') {
          dictBuilds += 1
          return { localize: v => v, resolve: () => ({}) }
        }
        if (name === 'warmTradeCatalogIndexes') return undefined
        if (name === 'sanitizePriceCheckOptions') return args[0] || {}
        return undefined
      }
    },
    isHeavyWarmUpDeferred: () => detectionStarting,
    localizationWarmUpDelayMs: 40,
    localizationWarmUpRetryMs: 40
  })

  service.updateRuntime({ enabled: true, league: 'Standard', shortcut: 'Alt+D' })
  await new Promise(resolve => setTimeout(resolve, 160))
  assert.equal(dictBuilds, 0, '界面检测启动期间不得同步构建大型汉化词典')

  detectionStarting = false
  await new Promise(resolve => setTimeout(resolve, 180))
  assert.equal(dictBuilds, 1, '界面检测启动完成后应自动恢复后台预热')
  service.clear()
})

test('bag_auto_stash_template.py --mode detect 真实进程启动：先回传 detection-starting 再回传 detection-state，模板缺失时立即回传 detection-error', { skip: !runtimePython }, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-real-detect-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  // 生成两张最小有效灰度 PNG 作为标题模板
  const tplScript = `
import cv2, numpy as np, sys
img = np.full((24, 64), 128, dtype=np.uint8)
cv2.imwrite(sys.argv[1], img)
cv2.imwrite(sys.argv[2], img)
`
  const stashPng = path.join(tmpDir, 'stash.png')
  const invPng = path.join(tmpDir, 'inv.png')
  await new Promise((resolve, reject) => {
    const gen = spawn(runtimePython, ['-c', tplScript, stashPng, invPng], { windowsHide: true })
    gen.once('close', code => code === 0 ? resolve() : reject(new Error(`png gen exit ${code}`)))
  })

  // 1) 正常启动链路：验证 detection-starting -> detection-state
  const validConfigPath = path.join(tmpDir, 'valid.json')
  fs.writeFileSync(validConfigPath, JSON.stringify({
    active_targets: ['inventory', 'stash'],
    templates: {
      stash_title: stashPng,
      inventory_title: invPng,
      stash_region: { left: 0, top: 0, right: 120, bottom: 80 },
      inventory_region: { left: 120, top: 0, right: 240, bottom: 80 }
    },
    match_threshold: 0.8
  }))
  const child = spawn(runtimePython, [bagScriptPath, '--mode', 'detect', '--config', validConfigPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' }
  })
  t.after(() => { try { child.kill('SIGTERM') } catch {} })

  const events = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', createEventLineParser(ev => events.push(ev)))
  await waitForDetectionStartup(child, { timeoutMs: 5000 })
  assert.ok(events.some(e => e.event === 'detection-starting'), '应先发出 detection-starting 启动阶段事件')
  assert.ok(events.some(e => e.event === 'detection-state'), '应发出 detection-state 运行状态事件')
  assert.ok(
    events.findIndex(e => e.event === 'detection-starting') < events.findIndex(e => e.event === 'detection-state'),
    'detection-starting 必须早于 detection-state'
  )
  child.kill('SIGTERM')

  // 2) 真实失败链路：缺失模板文件时必须立即回传结构化 detection-error 并退出
  const invalidConfigPath = path.join(tmpDir, 'invalid.json')
  fs.writeFileSync(invalidConfigPath, JSON.stringify({
    active_targets: ['inventory', 'stash'],
    templates: {
      stash_title: path.join(tmpDir, 'missing_stash.png'),
      inventory_title: path.join(tmpDir, 'missing_inv.png')
    },
    match_threshold: 0.8
  }))
  const badChild = spawn(runtimePython, [bagScriptPath, '--mode', 'detect', '--config', invalidConfigPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }
  })
  t.after(() => { try { badChild.kill('SIGTERM') } catch {} })
  await assert.rejects(waitForDetectionStartup(badChild, { timeoutMs: 5000 }), /界面标题模板无法加载/)
})

test('InterfaceDetectionCoordinator: 健康进程在重复注册、等价配置同步（含不同键序与无关字段）时跳过重启，配置变化/不健康态/显式 restart 正常重启', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-coord-noop-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const children = []
  const logs = []
  const Coordinator = loadCoordinatorClass(() => {
    const child = createMockDetectionChild({ autoReady: true })
    children.push(child)
    return child
  })

  const coordinator = new Coordinator({
    python: { detectPythonPath: () => 'fake-python.exe' },
    fileWatcher: { getFilePaths: () => ({ tempDir: tmpDir }) },
    logger: { record: (entry) => logs.push(entry) },
    titleRegistryPath: path.join(tmpDir, 'titles.json'),
    initialReconcileDelayMs: 0
  })
  t.after(async () => {
    coordinator.cleanup()
    await coordinator.draining
  })

  const baseBagConfig = {
    module_enabled: true,
    match_threshold: 0.7,
    speed_mode: 'adaptive',
    blacklist: [{ keyword: '地图' }],
    templates: {
      stash_title: 'stash.png',
      inventory_title: 'inv.png',
      stash_region: { left: 10, top: 20, right: 200, bottom: 80 },
      inventory_region: { left: 1000, top: 20, right: 1200, bottom: 80 },
      stash_capture_game_bounds: { left: 0, top: 40, right: 3840, bottom: 2076 }
    }
  }

  await coordinator.registerConsumer('bag', baseBagConfig)
  assert.equal(children.length, 1, '首次注册应启动 1 个检测进程')
  assert.equal(coordinator.getState().running, true)

  // 1) 重复 registerConsumer（完全等价配置，仅嵌套键顺序、bounds 表示形式与无关字段不同）-> 不重启
  await coordinator.registerConsumer('bag', {
    module_enabled: true,
    match_threshold: 0.7,
    speed_mode: 'fixed',
    blacklist: [{ keyword: '通货' }],
    templates: {
      inventory_title: 'inv.png',
      stash_title: 'stash.png',
      inventory_region: { bottom: 80, right: 1200, top: 20, left: 1000 },
      stash_region: { right: 200, bottom: 80, left: 10, top: 20 },
      stash_capture_game_bounds: { left: 0, top: 40, width: 3840, height: 2036 }
    }
  })
  assert.equal(children.length, 1, '重复注册等价配置不应重启进程')

  // 2) updateConfig(sameConfig, 'bag') -> 不重启
  await coordinator.updateConfig({
    ...baseBagConfig,
    operation_delay_ms: 60
  }, 'bag')
  assert.equal(children.length, 1, '消费者等价 updateConfig 不应重启进程')

  // 3) 全局 updateConfig 仅传入相同 match_threshold 且未显式传 templates -> 不应清空已有模板导致误重启
  await coordinator.updateConfig({ match_threshold: 0.7 })
  assert.equal(children.length, 1, '全局 updateConfig 传入相同阈值且未改模板时不应重启')
  assert.equal(logs.some(e => e.reasonCode === 'config_restart'), false, '以上等价同步不应记录任何 config_restart')

  // 4) 有效配置真正变化（阈值变化）-> 必须重启
  await coordinator.updateConfig({ match_threshold: 0.85 })
  assert.equal(children.length, 2, '阈值真正变化时应重启检测进程')
  assert.equal(logs.some(e => e.reasonCode === 'config_restart'), true)

  // 5) 进程虽存活但已进入不健康态（上报 detection-error 导致 state.reason 非空）-> 即使等价配置同步也应重启恢复
  children[1].stdout.emit('data', 'EVENT {"event":"detection-error","reason":"模板读取异常","failureCode":"TEMPLATE_READ_ERROR"}\n')
  assert.equal(coordinator.getState().reason, '模板读取异常')
  assert.equal(coordinator.isChildHealthy(), false)
  await coordinator.registerConsumer('bag', { ...baseBagConfig, match_threshold: 0.85 })
  assert.equal(children.length, 3, '不健康态下等价配置同步应重启恢复进程')
  assert.equal(coordinator.getState().reason, '')
  assert.equal(coordinator.isChildHealthy(), true)

  // 6) 显式调用 restart() 必须始终执行强制重启（不受配置未变短路影响）
  await coordinator.restart()
  assert.equal(children.length, 4, '显式 restart() 应始终强制重启检测进程')
})
