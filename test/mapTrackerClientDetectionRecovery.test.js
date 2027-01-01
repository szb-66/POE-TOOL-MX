import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { ClientEventSettingsRepository } from '../electron/modules/clientEvents/settingsRepository.js'
import { ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { detectRunningClientLogPath } from '../electron/modules/clientEvents/pathDetection.js'
import { MapTrackerRepository } from '../electron/modules/mapTracker/repository.js'
import { MapTrackerService } from '../electron/modules/mapTracker/service.js'
import { DiagnosticEventStore } from '../electron/modules/system/diagnosticEventStore.js'
import { collectSubsystemStatuses } from '../electron/modules/system/diagnosticCollectors.js'
import { createDiagnosticsSnapshot } from '../electron/modules/system/diagnostics.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

function createTrackingTailer() {
  const stats = { created: 0, active: 0, starts: [], stops: [] }
  class TrackingTailer {
    constructor(options) {
      this.options = options
      this.running = false
      stats.created += 1
    }
    async start() {
      this.running = true
      stats.active += 1
      stats.starts.push(this.options.filePath)
      this.options.onState({ state: 'started' })
    }
    stop() {
      if (this.running) {
        this.running = false
        stats.active -= 1
      }
      stats.stops.push(this.options.filePath)
      this.options.onState({ state: 'stopped' })
    }
  }
  return { TrackingTailer, stats }
}

test('自动检测先校验成功再替换：未命中或非法候选不丢失已有路径且不重复监听', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-protect-'))
  const existingLog = path.join(root, 'game-a', 'logs', 'Client.txt')
  const replacementLog = path.join(root, 'game-b', 'logs', 'Client.txt')
  const missingLog = path.join(root, 'missing', 'logs', 'Client.txt')
  const nonClientLog = path.join(root, 'game-b', 'logs', 'other.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')
  await mkdir(path.dirname(existingLog), { recursive: true })
  await mkdir(path.dirname(replacementLog), { recursive: true })
  await writeFile(existingLog, '', 'utf8')
  await writeFile(replacementLog, '', 'utf8')
  await writeFile(nonClientLog, '', 'utf8')

  let detectedCandidate = ''
  const { TrackingTailer, stats } = createTrackingTailer()
  const repo = new ClientEventSettingsRepository(settingsFile)
  await repo.save({ enabled: true, logPath: existingLog })

  const service = new ClientEventsService({
    settings: repo,
    detectPath: async () => detectedCandidate,
    selectFile: async () => existingLog,
    Tailer: TrackingTailer,
    detectRetryIntervalMs: 25
  })
  t.after(async () => {
    await service.stop(false)
    await rm(root, { recursive: true, force: true })
  })

  const initial = await service.initialize()
  assert.equal(initial.state, 'started')
  assert.equal(initial.logPath, existingLog)
  assert.equal(stats.active, 1)
  assert.equal(stats.starts.length, 1)

  // 1. 游戏未启动（空结果）-> 不丢原路径、不重启 tailer
  detectedCandidate = ''
  const miss = await service.detectLogPath({ enable: true })
  assert.equal(miss.detected, false)
  assert.equal(miss.preservedPrevious, true)
  assert.equal(miss.reason, 'not-found-kept-existing')
  assert.equal(miss.status.logPath, existingLog)
  assert.equal(miss.status.state, 'started')
  assert.equal((await repo.get()).logPath, existingLog)
  assert.equal(stats.active, 1)
  assert.equal(stats.starts.length, 1)

  // 2. 候选路径不存在或文件名非 Client.txt -> 校验拦截，不替换原路径
  for (const invalid of [missingLog, nonClientLog]) {
    detectedCandidate = invalid
    const rejected = await service.detectLogPath({ enable: true })
    assert.equal(rejected.detected, false)
    assert.equal(rejected.preservedPrevious, true)
    assert.equal((await repo.get()).logPath, existingLog)
    assert.equal(stats.active, 1)
    assert.equal(stats.starts.length, 1)
  }

  // 3. 手选当前已在监听的同一文件 -> 不重复创建 tailer
  const sameSelect = await service.selectLogFile()
  assert.equal(sameSelect.logPath, existingLog)
  assert.equal(stats.active, 1)
  assert.equal(stats.starts.length, 1)

  // 4. 探测命中真实存在的新路径 -> 停旧启新、持久化替换且仅 1 个活动 tailer
  detectedCandidate = replacementLog
  const hit = await service.detectLogPath({ enable: true })
  assert.equal(hit.detected, true)
  assert.equal(hit.changed, true)
  assert.equal(hit.preservedPrevious, false)
  assert.equal(hit.status.logPath, replacementLog)
  assert.equal((await repo.get()).logPath, replacementLog)
  assert.equal(stats.active, 1)
  assert.equal(stats.starts.at(-1), replacementLog)

  // 5. 再次自动检测命中同一运行中路径 -> 不重复监听
  const repeatHit = await service.detectLogPath({ enable: true })
  assert.equal(repeatHit.detected, true)
  assert.equal(repeatHit.changed, false)
  assert.equal(repeatHit.reason, 'already-listening')
  assert.equal(stats.active, 1)
  assert.equal(stats.starts.length, 2)
})

test('已有路径暂不可访问时保留路径等待恢复，原文件恢复后自动继续监听且不重复', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-unavailable-'))
  const savedLog = path.join(root, 'WeGameApps', 'logs', 'Client.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')
  await mkdir(path.dirname(savedLog), { recursive: true })

  const { TrackingTailer, stats } = createTrackingTailer()
  const repo = new ClientEventSettingsRepository(settingsFile)
  await repo.save({ enabled: true, logPath: savedLog })

  const service = new ClientEventsService({
    settings: repo,
    detectPath: async () => '',
    Tailer: TrackingTailer,
    detectRetryIntervalMs: 25
  })
  t.after(async () => {
    await service.stop(false)
    await rm(root, { recursive: true, force: true })
  })

  // 启动时 savedLog 暂不存在且游戏未运行 -> 保留持久化路径进入 waiting
  const initial = await service.initialize()
  assert.equal(initial.state, 'waiting')
  assert.equal(initial.logPath, savedLog)
  assert.equal((await repo.get()).logPath, savedLog)
  assert.ok(service.detectTimer, '暂不可访问时应继续后台轮询等待恢复')

  // 手动点击自动检测仍未命中 -> 不清空已保存路径
  const probe = await service.detectLogPath({ enable: true })
  assert.equal(probe.detected, false)
  assert.equal(probe.preservedPrevious, true)
  assert.equal(probe.reason, 'not-found-existing-unavailable')
  assert.equal((await repo.get()).logPath, savedLog)

  // 文件恢复可读后，后台轮询自动挂接监听且仅挂接一次
  const waitStarted = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('等待原路径自动恢复超时')), 2000)
    const dispose = service.onSnapshot((snap) => {
      if (snap.state === 'started' && snap.logPath === savedLog) {
        clearTimeout(deadline)
        dispose()
        resolve()
      }
    })
  })
  await writeFile(savedLog, '', 'utf8')
  await waitStarted

  assert.equal(stats.active, 1)
  assert.equal(stats.starts.length, 1)
  assert.equal(service.detectTimer, null)
})

test('显式清除 logPath 逻辑保留，清空后等待游戏启动可自动继续定位', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-clear-'))
  const firstLog = path.join(root, 'first', 'logs', 'Client.txt')
  const secondLog = path.join(root, 'second', 'logs', 'Client.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')
  await mkdir(path.dirname(firstLog), { recursive: true })
  await mkdir(path.dirname(secondLog), { recursive: true })
  await writeFile(firstLog, '', 'utf8')

  let gameRunningLog = ''
  const { TrackingTailer, stats } = createTrackingTailer()
  const repo = new ClientEventSettingsRepository(settingsFile)
  await repo.save({ enabled: true, logPath: firstLog })

  const service = new ClientEventsService({
    settings: repo,
    detectPath: async () => gameRunningLog,
    Tailer: TrackingTailer,
    detectRetryIntervalMs: 25
  })
  t.after(async () => {
    await service.stop(false)
    await rm(root, { recursive: true, force: true })
  })

  await service.initialize()
  assert.equal(stats.active, 1)

  // 显式传空 logPath 仍可清除持久化路径并进入 waiting
  const cleared = await service.updateSettings({ enabled: true, logPath: '' })
  assert.equal(cleared.logPath, '')
  assert.equal(cleared.state, 'waiting')
  assert.equal((await repo.get()).logPath, '')
  assert.equal(stats.active, 0)

  // 游戏随后启动并写出 Client.txt -> 后台自动定位并继续监听
  await writeFile(secondLog, '', 'utf8')
  gameRunningLog = secondLog
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('等待游戏启动后自动继续定位超时')), 2000)
    const dispose = service.onSnapshot((snap) => {
      if (snap.state === 'started' && snap.logPath === secondLog) {
        clearTimeout(deadline)
        dispose()
        resolve()
      }
    })
  })

  assert.equal((await repo.get()).logPath, secondLog)
  assert.equal(stats.active, 1)
})

test('ClientEventSettingsRepository 遇到瞬时文件锁重试成功且不残留临时文件', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-repo-retry-'))
  const settingsFile = path.join(root, 'client-events-settings.json')
  t.after(() => rm(root, { recursive: true, force: true }))

  let attempts = 0
  const flakyReplace = async (from, to) => {
    attempts += 1
    if (attempts < 3) {
      throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    }
    return rename(from, to)
  }

  const repo = new ClientEventSettingsRepository(settingsFile, {
    replace: flakyReplace,
    sleep: async () => {}
  })
  const saved = await repo.save({ enabled: true, logPath: path.join(root, 'Client.txt') })
  assert.equal(attempts, 3)
  assert.equal(saved.enabled, true)

  const files = await readdir(root)
  assert.deepEqual(files, ['client-events-settings.json'])
})

test('detectRunningClientLogPath 合并安全自定义进程名且过滤非法输入，国服与国际服均放行探测 IPC', async () => {
  let capturedFile = ''
  let capturedArgs = []
  let capturedTimeout = 0
  const execFileImpl = (file, args, options, callback) => {
    capturedFile = String(file)
    capturedArgs = [...args]
    capturedTimeout = options.timeout
    callback(null, JSON.stringify({ executablePath: 'D:\\Games\\POE\\CustomPoeClient.exe' }))
  }
  const detected = await detectRunningClientLogPath({
    platform: 'win32',
    execFileImpl,
    processNames: ['CustomPoeClient.exe', "bad';rm -rf /"]
  })
  assert.equal(detected, 'D:\\Games\\POE\\logs\\Client.txt')
  assert.doesNotMatch(capturedFile, /powershell/i)
  assert.ok(capturedArgs.includes('--mode') && capturedArgs.includes('executable-path'))
  assert.ok(capturedArgs.includes('CustomPoeClient.exe'))
  assert.ok(!capturedArgs.some(arg => /rm -rf/.test(arg)))
  assert.ok(capturedTimeout >= 8000)

  const cn = serverContext('cn')
  const intl = serverContext('international')
  for (const channel of ['client-events-detect-log', 'client-events-select-log', 'client-events-status']) {
    assert.equal(serverChannelFailure(cn, channel, false, []), null, `国服应放行 ${channel}`)
    assert.equal(serverChannelFailure(intl, channel, false, []), null, `国际服应放行 ${channel}`)
  }
})

test('MapTrackerService 记录初始化失败阶段与脱敏诊断，重试/恢复仅清除对应旧错误且不误清其他异常', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-map-tracker-diag-'))
  const nowMs = Date.parse('2026-12-22T08:00:00.000Z')
  const diagnosticStore = new DiagnosticEventStore({
    userDataPath: root,
    appVersion: '2.6.4',
    sessionId: '33333333-3333-4333-8333-333333333333'
  })
  const repo = new MapTrackerRepository(root)
  t.after(() => rm(root, { recursive: true, force: true }))

  // 1. 准备正常设置、1 条正常历史记录与 1 个损坏分片（验证已有正常数据不受损，且分片损坏异常不被误清）
  await repo.saveSettings({ enabled: true, valuation: { league: '永久', defaultMapCostChaos: 12 } })
  await repo.saveRun({
    id: 'good-run-1',
    areaId: 'MapWorldsStrand',
    areaName: '致命岩滩',
    mapTier: 16,
    startedAt: '2026-12-22T06:00:00.000Z',
    endedAt: '2026-12-22T06:05:00.000Z',
    activeDurationMs: 300_000,
    costChaos: 12
  })
  const corruptShardDir = path.join(root, 'map-tracker', 'runs', 'corrupt-league')
  await mkdir(corruptShardDir, { recursive: true })
  await writeFile(path.join(corruptShardDir, '2026-12.json'), '{broken json', 'utf8')

  let failClientReady = true
  let failEnsureStarted = true
  const snapshotListeners = new Set()
  const fakeClientEvents = {
    whenReady: async () => {
      if (failClientReady) {
        throw Object.assign(
          new Error('Failed to read C:\\Users\\AliceSmith\\Client.txt'),
          { code: 'EACCES' }
        )
      }
      return { enabled: true, state: 'waiting', logPath: '' }
    },
    ensureStarted: async () => {
      if (failEnsureStarted) throw new Error('无法自动定位 Client.txt，请选择日志文件')
      return { enabled: true, state: 'started', logPath: 'D:\\POE\\logs\\Client.txt' }
    },
    currentContext: () => null,
    onEvent: () => () => {},
    onSnapshot: (listener) => {
      snapshotListeners.add(listener)
      return () => snapshotListeners.delete(listener)
    }
  }

  const service = new MapTrackerService({
    repository: repo,
    clientEvents: fakeClientEvents,
    diagnosticEvents: diagnosticStore,
    now: () => nowMs
  })
  t.after(() => service.shutdown({ normal: false }))

  // 阶段 1：首次初始化因 clientEvents.whenReady 失败 -> 写入脱敏诊断与 init 错误
  await assert.rejects(service.initialize(), /Failed to read/)
  const failedSnap = service.snapshot()
  assert.equal(failedSnap.initializationState, 'failed')
  assert.deepEqual(failedSnap.errors, ['地图跟踪初始化失败'])
  assert.equal(failedSnap.diagnostics.lastFailureStage, 'client_events_ready')
  assert.equal(failedSnap.diagnostics.lastFailureReasonCode, 'permission_denied')
  assert.equal(failedSnap.diagnostics.lastFailureErrorCode, 'EACCES')
  assert.doesNotMatch(failedSnap.diagnostics.lastFailureMessage || '', /AliceSmith|C:\\Users|Client\.txt/)

  const eventDocAfterFail = await diagnosticStore.read()
  assert.equal(eventDocAfterFail.events.length, 1)
  assert.equal(eventDocAfterFail.events[0].area, 'mapTracker')
  assert.equal(eventDocAfterFail.events[0].operation, 'data_load')
  assert.equal(eventDocAfterFail.events[0].outcome, 'failed')
  assert.equal(eventDocAfterFail.events[0].reasonCode, 'permission_denied')
  assert.deepEqual(eventDocAfterFail.events[0].metadata, { errorCode: 'EACCES' })

  // basic 诊断快照应包含脱敏后的 subsystems.mapTracker 且无路径/用户名泄露
  const collected = await collectSubsystemStatuses({ mapTracker: service })
  const basicDiag = createDiagnosticsSnapshot({
    tier: 'basic',
    subsystems: collected,
    recentEvents: eventDocAfterFail.events,
    modules: [{
      id: 'mapTracker',
      state: 'error',
      reasonCode: failedSnap.diagnostics.lastFailureReasonCode
    }]
  })
  assert.equal(basicDiag.subsystems.mapTracker.initializationState, 'failed')
  assert.equal(basicDiag.subsystems.mapTracker.lastFailureStage, 'client_events_ready')
  assert.equal(basicDiag.subsystems.mapTracker.lastFailureReasonCode, 'permission_denied')
  assert.equal(basicDiag.subsystems.mapTracker.lastFailureErrorCode, 'EACCES')
  assert.doesNotMatch(JSON.stringify(basicDiag), /AliceSmith|C:\\Users|Client\.txt/)
  assert.ok(basicDiag.findings.some(f => f.area === 'mapTracker' && f.reasonCode === 'permission_denied'))

  // 阶段 2：重试 initialize() 成功 -> 仅清除 init 旧错误，保留 summary 分片损坏与 clientLog 异常，且已有设置和记录不受损
  failClientReady = false
  await service.initialize()
  const retriedSnap = service.snapshot()
  assert.equal(retriedSnap.initializationState, 'ready')
  assert.equal(retriedSnap.settings.valuation.league, '永久')
  assert.equal(retriedSnap.settings.valuation.defaultMapCostChaos, 12)
  assert.equal(retriedSnap.summary.todayCount, 1)
  assert.ok(!retriedSnap.errors.includes('地图跟踪初始化失败'), '重试成功后应清除初始化失败旧错误')
  assert.ok(retriedSnap.errors.some(msg => msg.includes('地图记录分片损坏')), '不应误清损坏分片错误')
  assert.ok(retriedSnap.errors.some(msg => msg.includes('无法自动定位 Client.txt')), '不应误清未就绪日志错误')
  assert.ok(retriedSnap.diagnostics.recoveredAt, '重试成功后应标记 recoveredAt')

  const eventDocAfterRecover = await diagnosticStore.read()
  assert.equal(eventDocAfterRecover.events.at(-1).outcome, 'recovered')

  // 阶段 3：clientEvents 稍后自动定位恢复为 started -> 仅清除 clientLog 错误，仍保留 summary 分片损坏错误
  failEnsureStarted = false
  for (const listener of snapshotListeners) {
    listener({ enabled: true, state: 'started', logPath: 'D:\\POE\\logs\\Client.txt' })
  }
  const logRecoveredSnap = service.snapshot()
  assert.ok(!logRecoveredSnap.errors.some(msg => msg.includes('无法自动定位 Client.txt')), '日志恢复后应清除 clientLog 错误')
  assert.ok(logRecoveredSnap.errors.some(msg => msg.includes('地图记录分片损坏')), '日志恢复不应误清 summary 分片损坏错误')

  // 阶段 4：损坏分片移除并刷新汇总后，仅清除 summary 槽位错误，不误清 legacyLoot 槽位旧异常
  await unlink(path.join(corruptShardDir, '2026-12.json'))
  await service.refreshSummary()
  const afterSummaryRefresh = service.snapshot().errors
  assert.ok(!afterSummaryRefresh.some(msg => msg.includes('地图记录分片损坏')), '刷新汇总成功后应清除 summary 分片损坏错误')
  assert.ok(afterSummaryRefresh.some(msg => msg.includes('旧入库数据清理失败')), '刷新汇总不应误清 legacyLoot 槽位异常')
})

test('MapTrackerService 遇到 settings.json 损坏时自动隔离自愈并记录诊断；不可恢复 SyntaxError 仍精确记录 load_settings 与 CORRUPT_JSON', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-map-tracker-corrupt-'))
  const mapTrackerDir = path.join(root, 'map-tracker')
  await mkdir(mapTrackerDir, { recursive: true })
  await writeFile(path.join(mapTrackerDir, 'settings.json'), '{not-valid-json', 'utf8')
  t.after(() => rm(root, { recursive: true, force: true }))

  const diagnosticStore = new DiagnosticEventStore({
    userDataPath: root,
    appVersion: '2.7.0',
    sessionId: '44444444-4444-4444-8444-444444444444'
  })
  const service = new MapTrackerService({
    repository: new MapTrackerRepository(root),
    diagnosticEvents: diagnosticStore,
    clientEvents: { whenReady: async () => ({ enabled: true, state: 'waiting', logPath: '' }) }
  })
  t.after(() => service.shutdown({ normal: false }))

  await service.initialize()
  const snap = service.snapshot()
  assert.equal(snap.initializationState, 'ready')
  assert.equal(snap.errors.includes('地图跟踪初始化失败'), false)
  const files = await readdir(mapTrackerDir)
  assert.equal(files.includes('settings.json'), false)
  assert.equal(files.filter((name) => name.startsWith('settings.json.corrupt-')).length, 1)
  const eventDoc = await diagnosticStore.read()
  assert.ok(
    eventDoc.events.some((entry) => entry.area === 'mapTracker'
      && entry.operation === 'data_load'
      && entry.outcome === 'failed'
      && entry.reasonCode === 'data_invalid'
      && entry.metadata?.errorCode === 'CORRUPT_JSON'),
    '损坏自愈应记录损坏原因诊断事件'
  )
  assert.ok(
    eventDoc.events.some((entry) => entry.area === 'mapTracker'
      && entry.operation === 'data_load'
      && entry.outcome === 'recovered'
      && entry.metadata?.errorCode === 'CORRUPT_JSON'),
    '损坏自愈应记录恢复诊断事件'
  )

  const failingService = new MapTrackerService({
    repository: {
      getSettings: async () => { throw new SyntaxError("Unexpected token '\\u0000'") }
    },
    clientEvents: { whenReady: async () => ({ enabled: true, state: 'waiting', logPath: '' }) }
  })
  t.after(() => failingService.shutdown({ normal: false }))

  await assert.rejects(failingService.initialize(), SyntaxError)
  const diag = failingService.getDiagnostics()
  assert.equal(diag.initializationState, 'failed')
  assert.equal(diag.lastFailureStage, 'load_settings')
  assert.equal(diag.lastFailureReasonCode, 'data_invalid')
  assert.equal(diag.lastFailureErrorCode, 'CORRUPT_JSON')
})

test('前端刷图设置抽屉 SSR 渲染与 moduleDiagnosticReason / 源码契约验证', async (t) => {
  const drawerSource = readFileSync(new URL('../src/domains/mapTracker/MapTrackerSettingsDrawer.vue', import.meta.url), 'utf8')
  const editorSource = readFileSync(new URL('../src/domains/configurationGuide/ConfigurationIssueEditor.vue', import.meta.url), 'utf8')

  assert.doesNotMatch(drawerSource, /updateSettings\(\{\s*enabled:\s*true,\s*logPath:\s*['"]{2}\s*\}\)/, '刷图设置自动检测不得先传 logPath: "" 清空已有路径')
  assert.doesNotMatch(drawerSource, /已完成日志检测/, '未区分结果时不得无条件提示「已完成日志检测」')
  assert.match(drawerSource, /detectLogPath\(\{\s*enable:\s*true\s*\}\)/, '刷图设置自动检测应调用专用 detectLogPath 校验接口')
  assert.match(drawerSource, /preservedPrevious/, '刷图设置应明确区分已保留原路径与未定位提示')
  assert.match(editorSource, /detectLogPath\(\{\s*enable:\s*true\s*\}\)/, '配置向导自动检测也应优先调用 detectLogPath')

  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const [{ moduleDiagnosticReason }, { useMapTrackerStore }, { default: MapTrackerSettingsDrawer }] = await Promise.all([
    vite.ssrLoadModule('/src/domains/dashboard/useDashboard.js'),
    vite.ssrLoadModule('/src/stores/mapTracker.js'),
    vite.ssrLoadModule('/src/domains/mapTracker/MapTrackerSettingsDrawer.vue')
  ])

  assert.equal(
    moduleDiagnosticReason({ id: 'mapTracker', state: 'error' }, { mapTrackerReasonCode: 'permission_denied' }),
    'permission_denied'
  )
  assert.equal(moduleDiagnosticReason({ id: 'mapTracker', state: 'ready' }, { mapTrackerReasonCode: 'permission_denied' }), null)

  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useMapTrackerStore()

  const renderDrawer = () => {
    const app = createSSRApp({
      render: () => h(MapTrackerSettingsDrawer, { modelValue: true })
    })
    app.use(pinia)
    for (const tag of ['el-drawer', 'el-tag', 'el-alert', 'el-button', 'el-switch', 'el-input-number', 'el-select', 'el-option', 'el-radio-group', 'el-radio-button']) {
      app.component(tag, {
        props: ['title'],
        render() {
          return h('div', { 'data-tag': tag }, [
            this.title ? h('span', this.title) : null,
            this.$slots.default?.()
          ])
        }
      })
    }
    return renderToString(app)
  }

  // 1. 无路径 waiting 态：展示「尚未定位 Client.txt」与启动游戏/手动选择引导
  store.clientStatus = { enabled: true, state: 'waiting', logPath: '', error: '' }
  const waitingEmptyHtml = await renderDrawer()
  assert.match(waitingEmptyHtml, /尚未定位 Client\.txt/)
  assert.match(waitingEmptyHtml, /自动检测需先启动游戏/)

  // 2. 已有路径但暂不可访问 waiting 态：展示已保留的原路径与恢复引导
  store.clientStatus = { enabled: true, state: 'waiting', logPath: 'E:\\WeGameApps\\POE\\logs\\Client.txt', error: '' }
  const waitingPreservedHtml = await renderDrawer()
  assert.match(waitingPreservedHtml, /WeGameApps\\POE\\logs\\Client\.txt/)
  assert.match(waitingPreservedHtml, /当前路径暂不可访问，已保留原路径/)

  // 3. 监听中 started 态：展示路径并隐藏引导文案
  store.clientStatus = { enabled: true, state: 'started', logPath: 'E:\\WeGameApps\\POE\\logs\\Client.txt', error: '' }
  const startedHtml = await renderDrawer()
  assert.match(startedHtml, /监听中/)
  assert.doesNotMatch(startedHtml, /当前路径暂不可访问/)
  assert.doesNotMatch(startedHtml, /自动检测需先启动游戏/)
})

test('useMapTrackerStore：rAF 帧级合批连续快照、shallowRef 与 windowsUnchanged 引用复用', async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const [{ useMapTrackerStore }, { electronApi }] = await Promise.all([
    vite.ssrLoadModule('/src/stores/mapTracker.js'),
    vite.ssrLoadModule('/src/api/electron.js')
  ])

  const origOnSnapshot = electronApi.mapTracker.onSnapshot
  const origOnClientSnapshot = electronApi.clientEvents.onSnapshot
  const origGetStatus = electronApi.mapTracker.getStatus
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame

  let pushSnapshot = null
  const rafQueue = new Map()
  let nextRafId = 1
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++
    rafQueue.set(id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id)
  }
  electronApi.mapTracker.onSnapshot = (cb) => {
    pushSnapshot = cb
    return () => { pushSnapshot = null }
  }
  electronApi.clientEvents.onSnapshot = () => () => {}

  t.after(() => {
    electronApi.mapTracker.onSnapshot = origOnSnapshot
    electronApi.clientEvents.onSnapshot = origOnClientSnapshot
    electronApi.mapTracker.getStatus = origGetStatus
    if (origRaf === undefined) delete globalThis.requestAnimationFrame
    else globalThis.requestAnimationFrame = origRaf
    if (origCancelRaf === undefined) delete globalThis.cancelAnimationFrame
    else globalThis.cancelAnimationFrame = origCancelRaf
  })

  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useMapTrackerStore()
  const dispose = store.listen()
  t.after(() => dispose())

  const windowsV1 = { today: { count: 12, runs: [{ id: 'r1' }], items: [{ valuationKey: 'exact:chaos orb' }] } }

  // 1. 同帧连续涌入 58 条快照，应合批为 1 次 rAF 仅应用最后一条
  for (let i = 1; i <= 58; i++) {
    pushSnapshot({
      settings: { enabled: true, valuation: {} },
      activeRun: null,
      priceStatus: { chaosPerDivine: 180 },
      summary: { summaryVersion: i, todayLoot: i * 10, windows: i === 58 ? windowsV1 : { today: { count: i } } },
      errors: []
    })
  }
  assert.equal(rafQueue.size, 1, '58 条同帧快照只应调度 1 个 rAF')
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.equal(store.snapshot.summary.summaryVersion, 58)
  assert.equal(store.snapshot.summary.todayLoot, 580)
  const preservedWindows = store.snapshot.summary.windows
  assert.strictEqual(preservedWindows, windowsV1, 'shallowRef 应直接保留原始 windows 引用，避免深层响应式代理')

  // 2. 收到 windowsUnchanged 轻量计时快照时，保留原 windows 引用且更新 activeRunSummary
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    activeRun: { id: 'r-active', activeDurationMs: 4000 },
    priceStatus: { chaosPerDivine: 180 },
    summary: {
      summaryVersion: 58,
      todayLoot: 580,
      windowsUnchanged: true,
      activeRunSummary: { id: 'r-active', activeDurationMs: 4000 }
    },
    errors: []
  })
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.strictEqual(store.snapshot.summary.windows, preservedWindows, 'windowsUnchanged 必须复用原有 windows 引用')
  assert.equal(store.snapshot.summary.windowsUnchanged, undefined)
  assert.equal(store.snapshot.summary.activeRunSummary.activeDurationMs, 4000)

  // 3. 显式 refresh() 应取消旧的挂起 rAF 快照，防止过期推送覆盖新状态
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    summary: { summaryVersion: 59, todayLoot: 590, windows: { today: { count: 13 } } },
    errors: []
  })
  assert.equal(rafQueue.size, 1)
  electronApi.mapTracker.getStatus = async () => ({
    success: true,
    data: {
      settings: { enabled: true, valuation: {} },
      summary: { summaryVersion: 60, todayLoot: 600, windows: { today: { count: 14 } } },
      errors: []
    }
  })
  await store.refresh()
  assert.equal(rafQueue.size, 0, 'refresh() 应取消尚未执行的旧 rAF 推送')
  assert.equal(store.snapshot.summary.todayLoot, 600)

  // 4. P1-1a: 同帧/挂起 rAF 连续收到 [v61 full W61, v61 windowsUnchanged]，帧刷新后必须完整呈现 W61 而非旧 W60
  let recoveryCalls = 0
  electronApi.mapTracker.getStatus = async () => {
    recoveryCalls += 1
    return {
      success: true,
      data: {
        settings: { enabled: true, valuation: {} },
        summary: { summaryVersion: 99, todayLoot: 990, windows: { today: { count: 99, grossChaos: 999 } } },
        errors: []
      }
    }
  }
  const windowsV61 = { today: { count: 21, grossChaos: 250, runs: [{ id: 'r61' }] } }
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    activeRun: { id: 'r-active', activeDurationMs: 1000 },
    summary: {
      summaryVersion: 61,
      todayLoot: 610,
      windows: windowsV61,
      activeRunSummary: { id: 'r-active', activeDurationMs: 1000 }
    },
    errors: []
  })
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    activeRun: { id: 'r-active', activeDurationMs: 2000 },
    summary: {
      summaryVersion: 61,
      todayLoot: 610,
      windowsUnchanged: true,
      activeRunSummary: { id: 'r-active', activeDurationMs: 2000 }
    },
    errors: []
  })
  assert.equal(rafQueue.size, 1, '同帧 [full, windowsUnchanged] 仍只调度 1 个 rAF')
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.equal(store.snapshot.summary.summaryVersion, 61)
  assert.strictEqual(store.snapshot.summary.windows, windowsV61, '同帧合批必须保留完整 W61 而非退回旧 W60')
  assert.equal(store.snapshot.summary.windowsUnchanged, undefined)
  assert.equal(store.snapshot.summary.activeRunSummary.activeDurationMs, 2000)
  assert.equal(recoveryCalls, 0, '同帧已合并完整 W61 不应误触发全量自愈')

  // 5. P1-1b: 版本失配（本地 v61/W61 直接收到 v62 windowsUnchanged）不得把 W61 贴上 v62，并触发防重入全量自愈
  let resolveHeal = null
  const windowsV62 = { today: { count: 22, grossChaos: 320, runs: [{ id: 'r62' }] } }
  electronApi.mapTracker.getStatus = () => {
    recoveryCalls += 1
    return new Promise((resolve) => {
      resolveHeal = () => resolve({
        success: true,
        data: {
          settings: { enabled: true, valuation: {} },
          summary: { summaryVersion: 62, todayLoot: 620, windows: windowsV62 },
          errors: []
        }
      })
    })
  }
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    summary: { summaryVersion: 62, todayLoot: 620, windowsUnchanged: true },
    errors: []
  })
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.equal(store.snapshot.summary.summaryVersion, 61, '版本失配时不得将旧 W61 误标记为新版 summaryVersion=62')
  assert.strictEqual(store.snapshot.summary.windows, windowsV61)
  assert.equal(recoveryCalls, 1, '版本失配应触发 1 次全量自愈')

  // 自愈进行中再次收到失配 delta 应防重入，不重复触发 getStatus
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    summary: { summaryVersion: 62, todayLoot: 620, windowsUnchanged: true },
    errors: []
  })
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.equal(recoveryCalls, 1, '自愈请求在途时必须防重入')
  resolveHeal()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(store.snapshot.summary.summaryVersion, 62)
  assert.strictEqual(store.snapshot.summary.windows, windowsV62, '自愈完成后必须恢复为完整 W62')

  // 6. P1-1b(空态): 本地无有效 windows（初始空对象 {}）收到 windowsUnchanged 时不得推进版本号并触发自愈
  const freshPinia = createPinia()
  setActivePinia(freshPinia)
  const freshStore = useMapTrackerStore()
  const freshDispose = freshStore.listen()
  t.after(() => freshDispose())
  let emptyHealCalls = 0
  const windowsFresh = { today: { count: 3, grossChaos: 45 } }
  electronApi.mapTracker.getStatus = async () => {
    emptyHealCalls += 1
    return {
      success: true,
      data: {
        settings: { enabled: true, valuation: {} },
        summary: { summaryVersion: 70, todayLoot: 70, windows: windowsFresh },
        errors: []
      }
    }
  }
  pushSnapshot({
    settings: { enabled: true, valuation: {} },
    summary: { summaryVersion: 70, todayLoot: 70, windowsUnchanged: true },
    errors: []
  })
  for (const [id, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(id)
    cb()
  }
  assert.equal(freshStore.snapshot.summary.summaryVersion, 0, '空态收到 windowsUnchanged 不得将空 windows 标记为 v70')
  assert.equal(emptyHealCalls, 1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(freshStore.snapshot.summary.summaryVersion, 70)
  assert.strictEqual(freshStore.snapshot.summary.windows, windowsFresh)
})
