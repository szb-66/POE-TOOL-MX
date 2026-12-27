import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import {
  ALLOWED_ONBOARDING_DISPLAY_MODES,
  ALLOWED_ONBOARDING_ERROR_CODES,
  ALLOWED_ONBOARDING_MILESTONE_EVENTS,
  ONBOARDING_DISPLAY_MODES,
  ONBOARDING_ERROR_CODES,
  ONBOARDING_MILESTONE_EVENTS,
  formatPrimaryDisplayPhysicalResolution,
  isValidOnboardingErrorCode,
  isValidOnboardingMilestoneEvent,
  mapGameDpiDisplayMode,
  normalizeOnboardingDisplayMode,
  normalizeOnboardingGameLanguage,
  normalizeScreenResolution
} from '../shared/onboardingTelemetryCatalog.js'
import {
  OnboardingTelemetryService,
  OnboardingTelemetryStateStore,
  onboardingRetentionCutoffDate
} from '../electron/modules/onboardingTelemetry/service.js'
import {
  shouldRecordMechanicOcrFailure,
  shouldRecordStashTabOcrFailure
} from '../electron/modules/onboardingTelemetry/ocrFailure.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { createDefaultMechanicRollerConfig } from '../shared/mapMechanicRoller.js'
import { FeatureUsageService } from '../electron/modules/featureUsage/service.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { WINDOW_ACTIVATION_CODES, WindowActivationService } from '../electron/modules/window/activation.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { recordOnboardingCompleted } from '../src/utils/onboardingTelemetry.js'

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve))

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

function createFakeScheduler() {
  let nextId = 1
  const tasks = new Map()
  return {
    tasks,
    setTimeout(callback, delay) {
      const id = nextId++
      const item = { id, callback, delay }
      tasks.set(id, item)
      return { id, unref() {} }
    },
    clearTimeout(handle) {
      if (handle && typeof handle.id === 'number') tasks.delete(handle.id)
    },
    async runByDelay(delay) {
      for (const [id, item] of tasks.entries()) {
        if (item.delay === delay) {
          tasks.delete(id)
          item.callback()
          await flushMicrotasks()
          return item
        }
      }
      return null
    }
  }
}

test('onboardingTelemetryCatalog 严格对齐协议枚举与显示模式/物理分辨率映射', () => {
  assert.deepEqual(ONBOARDING_MILESTONE_EVENTS, [
    'game_detected',
    'onboarding_completed',
    'first_feature_success'
  ])
  assert.equal(ALLOWED_ONBOARDING_MILESTONE_EVENTS.size, 3)

  assert.deepEqual(ONBOARDING_ERROR_CODES, [
    'LOCALIZATION_UNAVAILABLE',
    'LOCALIZATION_UNRESOLVED',
    'SHORTCUT_FAILED',
    'SHORTCUT_TRIGGER_FAILED',
    'RATE_LIMITED',
    'SERVER_MISMATCH',
    'GAME_NOT_DETECTED',
    'PRICE_CHECK_FAILED',
    'OCR_FAILED',
    'ELEVATION_BLOCKED'
  ])
  assert.equal(ALLOWED_ONBOARDING_ERROR_CODES.size, 10)

  assert.deepEqual(ONBOARDING_DISPLAY_MODES, ['windowed', 'borderless', 'fullscreen', 'unknown'])
  assert.equal(ALLOWED_ONBOARDING_DISPLAY_MODES.size, 4)

  assert.equal(isValidOnboardingMilestoneEvent('game_detected'), true)
  assert.equal(isValidOnboardingMilestoneEvent('unknown_event'), false)
  assert.equal(isValidOnboardingErrorCode('OCR_FAILED'), true)
  assert.equal(isValidOnboardingErrorCode('RANDOM_ERROR'), false)

  // gameDpi: fullscreen=无边框全屏 -> borderless，exclusive=独占全屏 -> fullscreen
  assert.equal(mapGameDpiDisplayMode('windowed'), 'windowed')
  assert.equal(mapGameDpiDisplayMode('borderless'), 'borderless')
  assert.equal(mapGameDpiDisplayMode('fullscreen'), 'borderless')
  assert.equal(mapGameDpiDisplayMode('exclusive'), 'fullscreen')
  assert.equal(mapGameDpiDisplayMode('unknown'), 'unknown')
  assert.equal(mapGameDpiDisplayMode(null), 'unknown')

  assert.equal(normalizeOnboardingDisplayMode('fullscreen'), 'fullscreen')
  assert.equal(normalizeOnboardingDisplayMode('exclusive'), 'fullscreen')
  assert.equal(normalizeOnboardingDisplayMode('bad'), 'unknown')

  assert.equal(normalizeScreenResolution('3840x2160'), '3840x2160')
  assert.equal(normalizeScreenResolution('800x600'), '800x600')
  assert.equal(normalizeScreenResolution('99x99'), '')
  assert.equal(normalizeScreenResolution('bad-res'), '')
  assert.equal(normalizeOnboardingGameLanguage('zh-CN'), 'zh-CN')
  assert.equal(normalizeOnboardingGameLanguage('zh-Hans'), 'zh-Hans')
  assert.equal(normalizeOnboardingGameLanguage('en'), 'en')
  assert.equal(normalizeOnboardingGameLanguage('invalid lang!'), '')

  // Windows 下优先使用 dipToScreenRect 精确物理像素（避免 150% 缩放四舍五入误差）
  const exactRes = formatPrimaryDisplayPhysicalResolution({
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1707, height: 960 }, scaleFactor: 1.5 }),
    dipToScreenRect: () => ({ x: 0, y: 0, width: 2560, height: 1440 })
  }, 'win32')
  assert.equal(exactRes, '2560x1440')

  const fallbackRes = formatPrimaryDisplayPhysicalResolution({
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2 })
  }, 'win32')
  assert.equal(fallbackRes, '3840x2160')

  // IPC 门禁在国服与国际服均放行 system:record-onboarding-milestone
  assert.equal(serverChannelFailure(serverContext('cn'), 'system:record-onboarding-milestone'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'system:record-onboarding-milestone'), null)
})

test('OnboardingTelemetryStateStore 按 originHash 隔离文件、原子写盘并容错损坏内容', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-store-')
  const storeA = new OnboardingTelemetryStateStore({ userDataPath: dir, config: { baseUrl: 'https://a.example.test' } })
  const storeB = new OnboardingTelemetryStateStore({ userDataPath: dir, config: { baseUrl: 'https://b.example.test' } })
  assert.notEqual(storeA.filePath, storeB.filePath)

  const initial = await storeA.read()
  assert.equal(initial.milestones.size, 0)
  assert.equal(initial.errors.size, 0)

  await storeA.write({
    milestones: [
      { event: 'game_detected', occurredAt: '2026-12-17T01:00:00.000Z', synced: true },
      { event: 'first_feature_success', occurredAt: '2026-12-17T01:05:00.000Z', featureKey: 'price_check', synced: false },
      { event: 'first_feature_success', occurredAt: '2026-12-17T01:06:00.000Z', featureKey: 'not_in_catalog', synced: false }
    ],
    errors: [
      { date: '2026-12-17', code: 'OCR_FAILED', count: 3, syncedCount: 1 },
      { date: '2026-12-17', code: 'UNKNOWN_CODE', count: 99, syncedCount: 0 }
    ],
    env: {
      current: { screen_resolution: '2560x1440', game_language: 'zh-CN', is_admin: true, display_mode: 'borderless' },
      lastReportedDate: '2026-12-17',
      lastReportedSignature: '2.4.2|2560x1440|zh-CN|true|borderless'
    }
  })

  const loaded = await storeA.read()
  assert.equal(loaded.milestones.size, 2)
  assert.equal(loaded.milestones.get('game_detected')?.synced, true)
  assert.equal(loaded.milestones.get('first_feature_success')?.featureKey, 'price_check')
  assert.equal(loaded.errors.size, 1)
  assert.deepEqual(loaded.errors.get('2026-12-17|OCR_FAILED'), {
    date: '2026-12-17',
    code: 'OCR_FAILED',
    count: 3,
    syncedCount: 1
  })
  assert.equal(loaded.env.lastReportedDate, '2026-12-17')
  assert.equal(loaded.env.current.screen_resolution, '2560x1440')

  await fsp.writeFile(storeA.filePath, '{ broken json', 'utf8')
  const recovered = await storeA.read()
  assert.equal(recovered.milestones.size, 0)
  assert.equal(recovered.errors.size, 0)
})

test('里程碑每台安装只报一次：失败不标记、2xx 后标记且重启不重报、保留最早时间', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-milestones-')
  const config = { baseUrl: 'https://telemetry.example.test' }
  const sentBodies = []
  let shouldSucceed = false

  const auth = {
    getSession: async () => ({ uid: 'install-1', accessToken: 'token-1' }),
    invalidate() {}
  }
  const fetchImpl = async (_url, options) => {
    sentBodies.push(JSON.parse(options.body))
    if (!shouldSucceed) {
      return { ok: false, status: 503 }
    }
    return { ok: true, status: 200 }
  }

  let currentMs = Date.parse('2026-12-17T02:00:00.000Z')
  const service = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    fetchImpl,
    now: () => currentMs,
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  // 无效 feature_key 被拒绝
  assert.equal(service.recordMilestone('first_feature_success', { featureKey: 'bad_key' }), false)
  assert.equal(service.recordMilestone('unknown_milestone'), false)

  assert.equal(service.recordMilestone('game_detected'), true)
  currentMs += 10_000
  // 同里程碑二次触发直接返回 false，不覆盖最早时间
  assert.equal(service.recordMilestone('game_detected'), false)
  assert.equal(service.recordMilestone('onboarding_completed'), true)
  currentMs += 10_000
  assert.equal(service.recordMilestone('first_feature_success', { featureKey: 'price_check' }), true)
  assert.equal(service.recordMilestone('first_feature_success', { featureKey: 'bag_auto_stash' }), false)

  // 第一次上报失败：不标记 synced，仍保留在脏队列中
  const firstAttempt = await service.flush()
  assert.equal(firstAttempt, false)
  assert.equal(sentBodies.length, 1)
  assert.equal(sentBodies[0].milestones.length, 3)
  assert.equal(service.getDirtyMilestones().length, 3)

  // 第二次上报 200 成功：标记 synced 并落盘
  shouldSucceed = true
  const secondAttempt = await service.flush()
  assert.equal(secondAttempt, true)
  assert.equal(sentBodies.length, 2)
  assert.deepEqual(sentBodies[1], {
    runtime_mode: 'packaged',
    client_version: '2.4.3',
    milestones: [
      { event: 'game_detected', occurred_at: '2026-12-17T02:00:00.000Z' },
      { event: 'onboarding_completed', occurred_at: '2026-12-17T02:00:10.000Z' },
      { event: 'first_feature_success', occurred_at: '2026-12-17T02:00:20.000Z', feature_key: 'price_check' }
    ],
    errors: []
  })
  assert.equal(service.getDirtyMilestones().length, 0)

  // 模拟进程重启：即使新实例在 ensureLoaded 完成前又调用 recordMilestone，加载磁盘后也不重报
  const restarted = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    fetchImpl,
    now: () => currentMs + 60_000,
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })
  restarted.recordMilestone('game_detected')
  restarted.recordMilestone('onboarding_completed')
  restarted.recordMilestone('first_feature_success', { featureKey: 'combat_potion' })

  const thirdAttempt = await restarted.flush()
  assert.equal(thirdAttempt, false)
  assert.equal(sentBodies.length, 2)
})

test('FeatureUsageService 成功触发功能后自动联动 first_feature_success（仅首次）', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-feature-link-')
  const config = { baseUrl: 'https://telemetry.example.test' }
  const sent = []
  const auth = {
    getSession: async () => ({ uid: 'install-2', accessToken: 'token-2' }),
    invalidate() {}
  }

  const onboarding = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    fetchImpl: async (_url, options) => {
      sent.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => Date.parse('2026-12-17T03:00:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  const featureUsage = new FeatureUsageService({
    config,
    auth,
    appVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    getServerMode: () => 'cn',
    onRecorded: ({ featureId }) => onboarding.recordMilestone('first_feature_success', { featureKey: featureId }),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  assert.equal(featureUsage.record({ featureId: 'invalid_feature' }), false)
  assert.equal(featureUsage.record({ featureId: 'map_tracker' }), true)
  assert.equal(featureUsage.record({ featureId: 'price_check' }), true)

  await onboarding.flush()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].milestones, [
    { event: 'first_feature_success', occurred_at: '2026-12-17T03:00:00.000Z', feature_key: 'map_tracker' }
  ])
})

test('错误码同日累加合并、未知码忽略、幂等补报及跨日/过期清理', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-errors-')
  const config = { baseUrl: 'https://telemetry.example.test' }
  const sentBodies = []
  const auth = {
    getSession: async () => ({ uid: 'install-3', accessToken: 'token-3' }),
    invalidate() {}
  }

  let currentMs = Date.parse('2026-12-17T04:00:00.000Z') // 北京时间 2026-12-17 12:00
  const service = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    fetchImpl: async (_url, options) => {
      sentBodies.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => currentMs,
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  assert.equal(service.recordError('NOT_ALLOWED_CODE'), false)
  assert.equal(service.recordError('OCR_FAILED', { count: 0 }), false)
  assert.equal(service.recordError('LOCALIZATION_UNAVAILABLE'), true)
  assert.equal(service.recordError('LOCALIZATION_UNAVAILABLE'), true)
  assert.equal(service.recordError('RATE_LIMITED', { count: 3 }), true)

  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 1)
  assert.deepEqual(sentBodies[0].errors, [
    { date: '2026-12-17', code: 'LOCALIZATION_UNAVAILABLE', count: 2 },
    { date: '2026-12-17', code: 'RATE_LIMITED', count: 3 }
  ])

  // 无新增计数不重复上报
  assert.equal(await service.flush(), false)
  assert.equal(sentBodies.length, 1)

  // 同日再次发生错误，携带合并后的当日累计总数（GREATEST 幂等）
  assert.equal(service.recordError('LOCALIZATION_UNAVAILABLE'), true)
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 2)
  assert.deepEqual(sentBodies[1].errors, [
    { date: '2026-12-17', code: 'LOCALIZATION_UNAVAILABLE', count: 3 }
  ])

  // 跨北京日分别独立计数
  currentMs = Date.parse('2026-12-18T04:00:00.000Z')
  assert.equal(service.recordError('SHORTCUT_FAILED'), true)
  assert.equal(await service.flush(), true)
  assert.deepEqual(sentBodies[2].errors, [
    { date: '2026-12-18', code: 'SHORTCUT_FAILED', count: 1 }
  ])

  // 超过保留窗口的旧错误条目自动清理
  assert.equal(onboardingRetentionCutoffDate(Date.parse('2026-12-20T04:00:00.000Z'), 14), '2026-12-07')
  currentMs = Date.parse('2027-01-10T04:00:00.000Z')
  service.pruneExpiredErrors()
  assert.equal(service.errors.size, 0)
})

test('环境信息每日最多报一次或任意字段变化时补报', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-env-')
  const config = { baseUrl: 'https://telemetry.example.test' }
  const sentBodies = []
  const auth = {
    getSession: async () => ({ uid: 'install-4', accessToken: 'token-4' }),
    invalidate() {}
  }

  let currentMs = Date.parse('2026-12-17T05:00:00.000Z')
  const service = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    envProvider: async () => ({
      screen_resolution: '3840x2160',
      game_language: 'zh-CN',
      is_admin: false,
      display_mode: 'unknown'
    }),
    fetchImpl: async (_url, options) => {
      sentBodies.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => currentMs,
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  // 首次上报 env
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 1)
  assert.deepEqual(sentBodies[0].env, {
    screen_resolution: '3840x2160',
    game_language: 'zh-CN',
    is_admin: false,
    display_mode: 'unknown'
  })

  // 同日未变化不再上报
  assert.equal(await service.flush(), false)
  assert.equal(sentBodies.length, 1)

  // 游戏启动后检测到无边框显示模式：变化即补报（且 envProvider 返回 unknown 不会覆盖已知显示模式）
  service.updateEnv({ display_mode: 'borderless' })
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 2)
  assert.deepEqual(sentBodies[1].env, {
    screen_resolution: '3840x2160',
    game_language: 'zh-CN',
    is_admin: false,
    display_mode: 'borderless'
  })

  // 同日再次 flush 无变化不重报
  assert.equal(await service.flush(), false)
  assert.equal(sentBodies.length, 2)

  // 跨北京日后再次上报当日一次
  currentMs = Date.parse('2026-12-18T05:00:00.000Z')
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 3)
  assert.equal(sentBodies[2].env.display_mode, 'borderless')
})

test('离线缓存重启补报 + 401 刷新令牌重试 + 本地 HTTP 端点端到端验证', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-offline-')
  const requests = []
  let rejectFirstWith401 = true

  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      body: JSON.parse(raw)
    })
    if (rejectFirstWith401) {
      rejectFirstWith401 = false
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 'UNAUTHORIZED' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ accepted: true }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => {
    server.closeAllConnections?.()
    server.close(resolve)
  }))
  const { port } = server.address()
  const config = { baseUrl: `http://127.0.0.1:${port}`, allowLoopbackHttp: true }

  // 阶段 1：完全离线，记录里程碑/错误/环境并在退出时持久化缓存
  let tokenVersion = 1
  let invalidated = 0
  const auth = {
    async getSession({ force = false } = {}) {
      if (force) tokenVersion += 1
      return { uid: 'install-e2e', accessToken: `tok-${tokenVersion}` }
    },
    invalidate() { invalidated += 1 }
  }

  const offlineService = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    fetchImpl: async () => { throw new Error('offline network error') },
    now: () => Date.parse('2026-12-17T06:00:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })
  offlineService.recordMilestone('game_detected')
  offlineService.recordError('ELEVATION_BLOCKED')
  offlineService.recordError('ELEVATION_BLOCKED')
  offlineService.updateEnv({
    screen_resolution: '1920x1080',
    game_language: 'en',
    is_admin: true,
    display_mode: 'windowed'
  })
  assert.equal(await offlineService.stop(), false)

  // 阶段 2：恢复在线并模拟重启，新实例启动定时器自动补报，遇到 401 自动刷新令牌重试
  const scheduler = createFakeScheduler()
  const onlineService = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    now: () => Date.parse('2026-12-17T06:05:00.000Z'),
    scheduler,
    timers: createFakeScheduler(),
    startupFlushDelayMs: 500
  })

  assert.equal(onlineService.start(), true)
  // 额外在重启后又发生 1 次同类错误，应与磁盘离线缓存合并为 3
  onlineService.recordError('ELEVATION_BLOCKED')
  await scheduler.runByDelay(500)
  await onlineService.inFlight
  await flushMicrotasks()

  assert.equal(invalidated, 1)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, '/api/client/v1/onboarding')
  assert.equal(requests[0].authorization, 'Bearer tok-1')
  assert.equal(requests[1].authorization, 'Bearer tok-2')
  assert.deepEqual(requests[1].body, {
    runtime_mode: 'packaged',
    client_version: '2.4.3',
    milestones: [
      { event: 'game_detected', occurred_at: '2026-12-17T06:00:00.000Z' }
    ],
    errors: [
      { date: '2026-12-17', code: 'ELEVATION_BLOCKED', count: 3 }
    ],
    env: {
      screen_resolution: '1920x1080',
      game_language: 'en',
      is_admin: true,
      display_mode: 'windowed'
    }
  })

  // 已清空缓存，再次 flush 不再请求
  assert.equal(await onlineService.flush(), false)
  assert.equal(requests.length, 2)
  await onlineService.stop()
})

test('开发版（runtimeMode !== packaged）完全不采集、不落盘、不上报', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-dev-')
  let authCalled = 0
  let fetchCalled = 0

  const devService = new OnboardingTelemetryService({
    config: { baseUrl: 'https://telemetry.example.test' },
    auth: {
      getSession: async () => { authCalled += 1; return { uid: 'u', accessToken: 't' } },
      invalidate() {}
    },
    clientVersion: '2.4.3',
    runtimeMode: 'development',
    userDataPath: dir,
    fetchImpl: async () => { fetchCalled += 1; return { ok: true, status: 200 } },
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  assert.equal(devService.isEnabled(), false)
  assert.equal(devService.start(), false)
  assert.equal(devService.recordMilestone('game_detected'), false)
  assert.equal(devService.recordMilestone('onboarding_completed'), false)
  assert.equal(devService.recordMilestone('first_feature_success', { featureKey: 'price_check' }), false)
  assert.equal(devService.recordError('PRICE_CHECK_FAILED'), false)
  assert.equal(devService.updateEnv({
    screen_resolution: '2560x1440',
    game_language: 'zh-CN',
    is_admin: false,
    display_mode: 'borderless'
  }), false)
  assert.equal(await devService.flush(), false)
  assert.equal(await devService.stop(), false)
  assert.equal(authCalled, 0)
  assert.equal(fetchCalled, 0)

  const files = await fsp.readdir(dir)
  assert.equal(files.length, 0)
})

test('关键埋点集成：PriceCheckService 错误分类、WindowActivationService 未检测到游戏与渲染层里程碑封装', async () => {
  // 1. PriceCheckService.recordFailure 分类
  const recorded = []
  const priceCheck = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' } },
    catalog: { stats: [], items: [], staticItems: [] },
    catalogStatus: { ready: true },
    onTelemetryError: (code) => recorded.push(code)
  })

  priceCheck.recordFailure('parse', Object.assign(new Error('no dict'), { code: 'LOCALIZATION_UNAVAILABLE' }))
  priceCheck.recordFailure('parse', Object.assign(new Error('unresolved'), { code: 'LOCALIZATION_UNRESOLVED' }))
  priceCheck.recordFailure('parse', Object.assign(new Error('header unresolved'), { code: 'LOCALIZATION_HEADER_UNRESOLVED' }))
  priceCheck.recordFailure('query', new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '429'))
  priceCheck.recordFailure('query', new ChaosRecipeError('NETWORK_ERROR', 'timeout'))
  // 非致命告警、取消、禁用、以及已由窗口激活/提权记录的错误不计入 PRICE_CHECK_FAILED
  priceCheck.recordFailure('stat-match', new ChaosRecipeError('LOCALIZATION_STATS_PARTIAL', 'partial'))
  priceCheck.recordFailure('localization-partial', new ChaosRecipeError('LOCALIZATION_LINES_IGNORED', 'ignored'))
  priceCheck.recordFailure('precondition', new ChaosRecipeError('PRICE_CHECK_DISABLED', 'disabled'))
  priceCheck.recordFailure('capture', Object.assign(new Error('not found'), { code: WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND }))
  priceCheck.recordFailure('capture', Object.assign(new Error('blocked'), { code: WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED }))

  assert.deepEqual(recorded, [
    'LOCALIZATION_UNAVAILABLE',
    'LOCALIZATION_UNRESOLVED',
    'LOCALIZATION_UNRESOLVED',
    'RATE_LIMITED',
    'PRICE_CHECK_FAILED'
  ])

  // 2. WindowActivationService.activateGame 未找到游戏窗口时触发回调
  let notFoundCalls = 0
  const activation = new WindowActivationService({
    gameWindowRegistry: { getTitles: () => ['Path of Exile'], getProcessNames: () => ['PathOfExile.exe'] },
    pythonPathProvider: () => 'python',
    platform: 'win32',
    activateWindowsGame: async () => ({ success: false, code: WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND }),
    onGameNotFound: () => { notFoundCalls += 1 }
  })
  const result = await activation.activateGame({ source: 'price-check-capture' })
  assert.equal(result.success, false)
  assert.equal(result.code, WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND)
  assert.equal(notFoundCalls, 1)

  // 3. 渲染层 recordOnboardingCompleted 封装
  assert.equal(recordOnboardingCompleted(), false)
  const calls = []
  assert.equal(recordOnboardingCompleted({
    api: {
      system: {
        recordOnboardingMilestone: (payload) => {
          calls.push(payload)
          return Promise.reject(new Error('ipc failed silently'))
        }
      }
    }
  }), true)
  assert.deepEqual(calls, [{ event: 'onboarding_completed' }])
})

test('P1-1：detectAdministrator 返回 null 或部分字段缺失时不阻断 env 上报，后续补齐自动补报', async t => {
  const dir = await makeTempDir(t, 'poe-onboarding-env-partial-')
  const config = { baseUrl: 'https://telemetry.example.test' }
  const sentBodies = []
  let adminValue = null
  const auth = {
    getSession: async () => ({ uid: 'install-env-partial', accessToken: 'token-env' }),
    invalidate() {}
  }

  const service = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    userDataPath: dir,
    envProvider: async () => ({
      screen_resolution: '2560x1440',
      game_language: 'zh-CN',
      is_admin: adminValue,
      display_mode: 'unknown'
    }),
    fetchImpl: async (_url, options) => {
      sentBodies.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => Date.parse('2026-12-17T08:00:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  // is_admin 为 null 时仍正常上报 screen_resolution、game_language 与 is_admin: null
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 1)
  assert.deepEqual(sentBodies[0].env, {
    screen_resolution: '2560x1440',
    game_language: 'zh-CN',
    is_admin: null,
    display_mode: 'unknown'
  })

  // 同日未变化不重报
  assert.equal(await service.flush(), false)
  assert.equal(sentBodies.length, 1)

  // 后续获得真实 is_admin 布尔值时签名变化自动补报
  adminValue = true
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 2)
  assert.deepEqual(sentBodies[1].env, {
    screen_resolution: '2560x1440',
    game_language: 'zh-CN',
    is_admin: true,
    display_mode: 'unknown'
  })

  // 仅有单一有效字段（如仅 game_language）时也允许上报并省略空字段
  const partialBodies = []
  const singleFieldService = new OnboardingTelemetryService({
    config,
    auth,
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    envProvider: async () => ({
      screen_resolution: '',
      game_language: 'en',
      is_admin: null,
      display_mode: 'unknown'
    }),
    fetchImpl: async (_url, options) => {
      partialBodies.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => Date.parse('2026-12-17T08:10:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })
  assert.equal(await singleFieldService.flush(), true)
  assert.equal(partialBodies.length, 1)
  assert.deepEqual(partialBodies[0].env, {
    game_language: 'en',
    is_admin: null,
    display_mode: 'unknown'
  })
  assert.equal('screen_resolution' in partialBodies[0].env, false)
})

test('P1-7：persistNow 必须先等待 ensureLoaded，消除启动初期写盘覆写磁盘历史状态的竞态', async () => {
  let releaseRead
  const readDeferred = new Promise(resolve => { releaseRead = resolve })
  const writes = []
  const fakeStore = {
    read: async () => {
      await readDeferred
      return {
        milestones: new Map([
          ['game_detected', { event: 'game_detected', occurredAt: '2026-12-16T01:00:00.000Z', synced: true }]
        ]),
        errors: new Map([
          ['2026-12-17|RATE_LIMITED', { date: '2026-12-17', code: 'RATE_LIMITED', count: 2, syncedCount: 1 }]
        ]),
        env: {
          current: {
            screen_resolution: '2560x1440',
            game_language: 'zh-CN',
            is_admin: true,
            display_mode: 'borderless'
          },
          lastReportedDate: '2026-12-17',
          lastReportedSignature: '2.4.3|2560x1440|zh-CN|true|borderless'
        }
      }
    },
    write: async (snapshot) => {
      writes.push({
        milestones: new Map([...snapshot.milestones.entries()].map(([k, v]) => [k, { ...v }])),
        errors: new Map([...snapshot.errors.entries()].map(([k, v]) => [k, { ...v }])),
        env: structuredClone(snapshot.env)
      })
    }
  }

  const sentBodies = []
  const service = new OnboardingTelemetryService({
    config: { baseUrl: 'https://telemetry.example.test' },
    auth: { getSession: async () => ({ uid: 'install-race', accessToken: 'tok-race' }), invalidate() {} },
    clientVersion: '2.4.3',
    runtimeMode: 'packaged',
    stateStore: fakeStore,
    fetchImpl: async (_url, options) => {
      sentBodies.push(JSON.parse(options.body))
      return { ok: true, status: 200 }
    },
    now: () => Date.parse('2026-12-17T08:00:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  service.start()
  // 磁盘尚未读完前触发里程碑与错误，并提前触发 persistNow（模拟定时写盘先于慢盘读完成）
  service.recordMilestone('game_detected')
  service.recordError('RATE_LIMITED')
  service.recordError('SHORTCUT_FAILED')
  const persistTask = service.persistNow()
  await flushMicrotasks()

  // 读盘完成前绝不能写入覆盖磁盘
  assert.equal(writes.length, 0)

  releaseRead()
  assert.equal(await persistTask, true)
  assert.equal(writes.length, 1)

  // 磁盘历史 synced: true 完整保留，旧错误与新错误正确累加，历史 env 签名未丢失
  assert.equal(writes[0].milestones.get('game_detected')?.synced, true)
  assert.equal(writes[0].milestones.get('game_detected')?.occurredAt, '2026-12-16T01:00:00.000Z')
  assert.deepEqual(writes[0].errors.get('2026-12-17|RATE_LIMITED'), {
    date: '2026-12-17',
    code: 'RATE_LIMITED',
    count: 3,
    syncedCount: 1
  })
  assert.deepEqual(writes[0].errors.get('2026-12-17|SHORTCUT_FAILED'), {
    date: '2026-12-17',
    code: 'SHORTCUT_FAILED',
    count: 1,
    syncedCount: 0
  })
  assert.equal(writes[0].env.lastReportedDate, '2026-12-17')
  assert.equal(writes[0].env.lastReportedSignature, '2.4.3|2560x1440|zh-CN|true|borderless')

  // 后续 flush 不会重复上报已同步的 game_detected 里程碑，也不会重报未变化的 env
  assert.equal(await service.flush(), true)
  assert.equal(sentBodies.length, 1)
  assert.deepEqual(sentBodies[0].milestones, [])
  assert.equal('env' in sentBodies[0], false)
  assert.deepEqual(sentBodies[0].errors, [
    { date: '2026-12-17', code: 'RATE_LIMITED', count: 3 },
    { date: '2026-12-17', code: 'SHORTCUT_FAILED', count: 1 }
  ])
  await service.stop()
})

test('P1-6：combat 与 stashTabs 的 OCR_FAILED 埋点收窄，排除启动/环境/取消/杀软提权拦截', async () => {
  // 1. 玩法洗词判定规则
  assert.equal(shouldRecordMechanicOcrFailure({ event: 'error', errorCode: 'OCR_FAILED', stopCode: 'ocr_failed' }), true)
  assert.equal(shouldRecordMechanicOcrFailure({ success: false, errorCode: 'OCR_TIMEOUT' }), true)
  assert.equal(shouldRecordMechanicOcrFailure({ event: 'error', errorCode: 'ELEVATION_BLOCKED_BY_AV', stopCode: 'start_failed' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ event: 'error', errorCode: 'START_FAILED', stopCode: 'start_failed' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ event: 'error', errorCode: 'RUNTIME_ERROR', stopCode: 'runtime_error' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ event: 'error', error: '自动洗词已在运行中' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ success: false, stopCode: 'focus_lost', error: '游戏不在前台' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ success: false, stopCode: 'poe2_blocked', error: 'PoE2' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ success: false, busy: true, errorCode: 'OCR_FAILED' }), false)
  assert.equal(shouldRecordMechanicOcrFailure({ success: false, cancelled: true, errorCode: 'CANCELLED' }), false)

  // 2. 仓库页预览判定规则
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'ocr-failed', reason: 'OCR 异常' }), true)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'OCR_FAILED' }), true)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'game-not-foreground' }), false)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'display-environment-changed' }), false)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'dpi-environment-changed' }), false)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'selector-startup-failed' }), false)
  assert.equal(shouldRecordStashTabOcrFailure({ success: false, code: 'ELEVATION_BLOCKED_BY_AV' }), false)
  assert.equal(shouldRecordStashTabOcrFailure(Object.assign(new Error('av blocked'), { code: 'ELEVATION_BLOCKED_BY_AV' })), false)
  assert.equal(shouldRecordStashTabOcrFailure(new Error('未找到具备 rapidocr 的 Python 3')), false)

  // 3. MapMechanicRollerManager 透传 ELEVATION_BLOCKED_BY_AV（Batch 2 新架构：普通权限常驻 OCR + 提权宿主建连/探测同步或异步被杀软拦截，以及本地 OCR 子进程异步启动被杀软拦截，均不得误记为 OCR_FAILED）
  const enabledConfig = {
    ...createDefaultMechanicRollerConfig('cn'),
    enabled: true
  }
  const createReadyWorkerSpawn = () => () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new PassThrough()
    child.killed = false
    child.exitCode = null
    child.kill = () => { child.killed = true; child.exitCode = 0; return true }
    setImmediate(() => {
      child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
    })
    return child
  }

  // 3a. 提权宿主 ensureConnected 同步抛出 ELEVATION_BLOCKED_BY_AV
  const syncEmittedStatuses = []
  const syncBlockedManager = new MapMechanicRollerManager({
    platform: 'win32',
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'map_mechanic_roller.py',
    onStatus: payload => syncEmittedStatuses.push(payload),
    spawnWorker: createReadyWorkerSpawn(),
    elevatedAutomation: {
      isCurrentProcessElevated: async () => false,
      hasActiveConnection: () => false,
      shouldUseElevatedHost: async () => true,
      ensureConnected: () => {
        throw Object.assign(new Error('被杀软拦截'), { code: 'ELEVATION_BLOCKED_BY_AV' })
      }
    }
  })
  syncBlockedManager.syncRuntimeConfig({ enabled: true, config: enabledConfig })

  const startRes = await syncBlockedManager.start({ config: enabledConfig })
  assert.equal(startRes.success, false)
  assert.equal(startRes.errorCode, 'ELEVATION_BLOCKED_BY_AV')
  const startErrStatus = syncEmittedStatuses.find(item => item.event === 'error')
  assert.equal(startErrStatus?.errorCode, 'ELEVATION_BLOCKED_BY_AV')
  assert.equal(startErrStatus?.stopCode, 'start_failed')
  assert.equal(shouldRecordMechanicOcrFailure(startErrStatus), false)
  await syncBlockedManager.cleanup()

  // 3b. 提权宿主 ensureConnected 与 shouldUseElevatedHost 异步拒绝 ELEVATION_BLOCKED_BY_AV
  for (const brokerMode of ['ensureConnected', 'shouldUseElevatedHost']) {
    const asyncElevationStatuses = []
    const asyncElevationManager = new MapMechanicRollerManager({
      platform: 'win32',
      python: { detectPythonPath: () => 'python' },
      resolveScriptPath: () => 'map_mechanic_roller.py',
      onStatus: payload => asyncElevationStatuses.push(payload),
      spawnWorker: createReadyWorkerSpawn(),
      elevatedAutomation: {
        isCurrentProcessElevated: async () => false,
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => {
          if (brokerMode === 'shouldUseElevatedHost') {
            throw Object.assign(new Error('权限探测被杀软拦截'), { code: 'ELEVATION_BLOCKED_BY_AV' })
          }
          return true
        },
        ensureConnected: async () => {
          throw Object.assign(new Error('提权建连被杀软拦截'), { code: 'ELEVATION_BLOCKED_BY_AV' })
        }
      }
    })
    asyncElevationManager.syncRuntimeConfig({ enabled: true, config: enabledConfig })

    const res = await asyncElevationManager.start({ config: enabledConfig })
    assert.equal(res.success, false)
    assert.equal(res.errorCode, 'ELEVATION_BLOCKED_BY_AV')
    const errStatus = asyncElevationStatuses.find(item => item.event === 'error')
    assert.equal(errStatus?.errorCode, 'ELEVATION_BLOCKED_BY_AV')
    assert.equal(errStatus?.stopCode, 'start_failed')
    assert.equal(shouldRecordMechanicOcrFailure(errStatus), false)
    await asyncElevationManager.cleanup()
  }

  // 3c. 本地 OCR Worker 异步启动失败且错误码为 ELEVATION_BLOCKED_BY_AV
  const asyncBlockedManager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'map_mechanic_roller.py',
    spawnWorker: () => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.killed = false
      child.exitCode = null
      child.kill = () => { child.killed = true; return true }
      setImmediate(() => {
        child.exitCode = 1
        child.emit('error', Object.assign(new Error('被杀软拦截'), { code: 'ELEVATION_BLOCKED_BY_AV' }))
      })
      return child
    }
  })
  asyncBlockedManager.syncRuntimeConfig({ enabled: true, config: enabledConfig })

  await assert.rejects(
    asyncBlockedManager.ensureWorker(),
    error => {
      assert.equal(error?.code, 'ELEVATION_BLOCKED_BY_AV')
      assert.equal(shouldRecordMechanicOcrFailure(error), false)
      return true
    }
  )
  await asyncBlockedManager.cleanup()

  // 4. MapMechanicRollerManager 透传 worker 发出的真实 OCR_FAILED（应记录 OCR_FAILED）
  const ocrStatuses = []
  let activeChild = null
  const ocrManager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'map_mechanic_roller.py',
    onStatus: payload => ocrStatuses.push(payload),
    spawnWorker: () => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.killed = false
      child.exitCode = null
      child.kill = () => { child.killed = true; child.exitCode = 0; return true }
      activeChild = child
      setImmediate(() => {
        child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
      })
      return child
    }
  })
  ocrManager.syncRuntimeConfig({ enabled: true, config: enabledConfig })

  await ocrManager.ensureWorker()
  activeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'error', stopCode: 'ocr_failed', errorCode: 'OCR_FAILED', error: 'RapidOCR 推理失败' })}\n`)
  await flushMicrotasks()
  const ocrErrStatus = ocrStatuses.find(item => item.event === 'error')
  assert.equal(ocrErrStatus?.errorCode, 'OCR_FAILED')
  assert.equal(shouldRecordMechanicOcrFailure(ocrErrStatus), true)
  await ocrManager.cleanup()
})
