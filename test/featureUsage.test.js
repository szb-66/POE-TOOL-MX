import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import {
  ALLOWED_FEATURE_IDS,
  FEATURE_USAGE_BY_ID,
  FEATURE_USAGE_CATALOG,
  isValidFeatureId,
  normalizeFeatureServerMode
} from '../shared/featureUsageCatalog.js'
import {
  FeatureUsageService,
  FeatureUsageStateStore,
  retentionCutoffBeijingDate
} from '../electron/modules/featureUsage/service.js'
import { DailyUsageService } from '../electron/modules/dailyUsage/service.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import {
  recordFeatureUsage,
  resetFeatureUsageThrottleForTesting
} from '../src/utils/featureUsage.js'
import { MapTrackerService } from '../electron/modules/mapTracker/service.js'
import { MapTrackerRepository } from '../electron/modules/mapTracker/repository.js'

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

test('FEATURE_USAGE_CATALOG 完整包含前后端严格对齐的 27 项核心子功能', () => {
  const expectedIds = [
    'bag_auto_stash',
    'stash_pickup',
    'junfeng_pickup',
    'combat_potion',
    'combat_portal',
    'mechanic_roller',
    'map_tracker',
    'price_check',
    'item_craft_general',
    'item_craft_essence',
    'item_craft_harvest',
    'map_roll_atlas',
    'map_roll_heist',
    'craft_planner',
    'regex_generator',
    'chaos_recipe',
    'stash_valuation',
    'valuable_bases',
    'faustus_helper',
    'sanctum_helper',
    'legacy_league',
    'market_localization',
    'story_guide',
    'pob_export',
    'pob_advisor',
    'community_tools',
    'game_localization'
  ]

  assert.equal(FEATURE_USAGE_CATALOG.length, 27)
  assert.equal(ALLOWED_FEATURE_IDS.size, 27)
  assert.deepEqual(
    FEATURE_USAGE_CATALOG.map(item => item.featureId),
    expectedIds
  )
  for (const id of expectedIds) {
    assert.equal(isValidFeatureId(id), true)
    assert.ok(FEATURE_USAGE_BY_ID[id]?.label)
    assert.ok(['farming', 'crafting', 'trade', 'utility'].includes(FEATURE_USAGE_BY_ID[id]?.group))
  }
  assert.equal(isValidFeatureId('unknown_feature'), false)
  assert.equal(isValidFeatureId(''), false)
  assert.equal(normalizeFeatureServerMode('international'), 'international')
  assert.equal(normalizeFeatureServerMode('CN'), 'cn')
  assert.equal(normalizeFeatureServerMode('invalid', 'international'), 'international')
  assert.equal(normalizeFeatureServerMode('', ''), 'cn')
})

test('FeatureUsageStateStore 按 originHash 隔离文件、原子写盘并容错损坏内容', async t => {
  const dir = await makeTempDir(t, 'poe-feature-usage-store-')
  const storeA = new FeatureUsageStateStore({ userDataPath: dir, config: { baseUrl: 'https://a.example.test' } })
  const storeB = new FeatureUsageStateStore({ userDataPath: dir, config: { baseUrl: 'https://b.example.test' } })
  assert.notEqual(storeA.filePath, storeB.filePath)

  const empty = await storeA.read()
  assert.equal(empty.size, 0)

  await storeA.write([
    { usageDate: '2026-12-17', serverMode: 'cn', featureId: 'price_check', totalCount: 8, syncedCount: 3 },
    { usageDate: '2026-12-17', serverMode: 'cn', featureId: 'invalid_id', totalCount: 5, syncedCount: 0 },
    { usageDate: 'bad-date', serverMode: 'cn', featureId: 'price_check', totalCount: 5, syncedCount: 0 }
  ])

  const loadedA = await storeA.read()
  assert.equal(loadedA.size, 1)
  assert.deepEqual(loadedA.get('2026-12-17|cn|price_check'), {
    usageDate: '2026-12-17',
    serverMode: 'cn',
    featureId: 'price_check',
    totalCount: 8,
    syncedCount: 3
  })
  assert.equal((await storeB.read()).size, 0)

  // 损坏 JSON 文件应安全返回空 Map，不抛出异常
  await fsp.writeFile(storeA.filePath, '{corrupted json', 'utf8')
  assert.equal((await storeA.read()).size, 0)
})

test('FeatureUsageService 在非 packaged 模式下短路且零网络请求', async () => {
  let authCalls = 0
  let fetchCalls = 0
  const scheduler = createFakeScheduler()
  const service = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: {
      async getSession() { authCalls += 1; return { accessToken: 'tok' } },
      invalidate() {}
    },
    runtimeMode: 'development',
    appVersion: '2.0.0',
    scheduler,
    fetchImpl: async () => { fetchCalls += 1; return { ok: true, status: 200 } }
  })

  assert.equal(service.start(), false)
  assert.equal(service.record({ featureId: 'price_check' }), false)
  assert.equal(await service.flush(), false)
  assert.equal(await service.stop(), false)
  assert.equal(authCalls, 0)
  assert.equal(fetchCalls, 0)
  assert.equal(scheduler.tasks.size, 0)
})

test('FeatureUsageService 合并跨天/跨服计数、仅同步脏条目并正确处理飞行期间新增计数', async t => {
  const dir = await makeTempDir(t, 'poe-feature-usage-merge-')
  let currentNow = Date.parse('2026-12-17T02:00:00.000Z') // 北京时间 2026-12-17 10:00
  let activeServer = 'cn'
  const scheduler = createFakeScheduler()
  const sentBatches = []
  let resolveFirstFetchStarted = null
  const firstFetchStarted = new Promise(resolve => { resolveFirstFetchStarted = resolve })
  let releaseFirstFetch = null

  const service = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: {
      getSession: async () => ({ accessToken: 'tok-1' }),
      invalidate() {}
    },
    appVersion: '3.1.0',
    runtimeMode: 'packaged',
    userDataPath: dir,
    getServerMode: () => activeServer,
    now: () => currentNow,
    scheduler,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      sentBatches.push(body)
      if (sentBatches.length === 1) {
        resolveFirstFetchStarted()
        await new Promise(resolve => { releaseFirstFetch = resolve })
      }
      return { ok: true, status: 200 }
    }
  })

  assert.equal(service.start(), true)
  // 同天同服多次累加
  assert.equal(service.record({ featureId: 'price_check' }), true)
  assert.equal(service.record({ featureId: 'price_check', count: 4 }), true)
  // 显式指定国际服
  assert.equal(service.record({ featureId: 'stash_valuation', serverMode: 'international', count: 2 }), true)
  // 跨自然日（北京时间 2026-12-18）
  currentNow = Date.parse('2026-12-17T16:30:00.000Z')
  activeServer = 'international'
  assert.equal(service.record({ featureId: 'price_check', count: 3 }), true)
  // 无效 featureId 与非正数被拒绝
  assert.equal(service.record({ featureId: 'not_a_real_feature' }), false)
  assert.equal(service.record({ featureId: 'price_check', count: 0 }), false)

  // 发起第一轮 flush，并在飞行期间再产生新的 record
  const firstFlush = service.flush({ drainAll: false })
  await firstFetchStarted
  assert.equal(sentBatches.length, 1)
  assert.deepEqual(sentBatches[0], {
    runtime_mode: 'packaged',
    app_version: '3.1.0',
    entries: [
      { usage_date: '2026-12-17', server_mode: 'cn', feature_id: 'price_check', total_count: 5 },
      { usage_date: '2026-12-17', server_mode: 'international', feature_id: 'stash_valuation', total_count: 2 },
      { usage_date: '2026-12-18', server_mode: 'international', feature_id: 'price_check', total_count: 3 }
    ]
  })

  // 飞行期间再次触发 price_check（北京时间 2026-12-18 国际服）
  assert.equal(service.record({ featureId: 'price_check', count: 2 }), true)
  releaseFirstFetch()
  assert.equal(await firstFlush, true)

  // 下一次 flush 只应发送未同步完的 2026-12-18 international price_check（total_count=5）
  assert.equal(await service.flush(), true)
  assert.equal(sentBatches.length, 2)
  assert.deepEqual(sentBatches[1].entries, [
    { usage_date: '2026-12-18', server_mode: 'international', feature_id: 'price_check', total_count: 5 }
  ])

  // 全部同步后再次 flush 不发网络请求
  assert.equal(await service.flush(), false)
  assert.equal(sentBatches.length, 2)

  await service.stop()
})

test('FeatureUsageService 启动自动补报近 7 天未同步残留并自动清理超过 7 天的过期记录', async t => {
  const dir = await makeTempDir(t, 'poe-feature-usage-retention-')
  const config = { baseUrl: 'https://api.poetool.cn' }
  const nowMs = Date.parse('2026-12-17T04:00:00.000Z') // 北京时间 2026-12-17 12:00
  assert.equal(retentionCutoffBeijingDate(nowMs, 7), '2026-12-11')

  const store = new FeatureUsageStateStore({ userDataPath: dir, config })
  await store.write([
    { usageDate: '2026-12-09', serverMode: 'cn', featureId: 'bag_auto_stash', totalCount: 9, syncedCount: 0 }, // 超过 7 天，应清理
    { usageDate: '2026-12-11', serverMode: 'cn', featureId: 'bag_auto_stash', totalCount: 4, syncedCount: 1 }, // 第 7 天边界，保留并补报
    { usageDate: '2026-12-16', serverMode: 'cn', featureId: 'combat_portal', totalCount: 6, syncedCount: 6 }   // 已同步，不重报
  ])

  const scheduler = createFakeScheduler()
  const sent = []
  const service = new FeatureUsageService({
    config,
    auth: { getSession: async () => ({ accessToken: 'tok-resume' }), invalidate() {} },
    appVersion: '3.2.0',
    runtimeMode: 'packaged',
    userDataPath: dir,
    now: () => nowMs,
    scheduler,
    startupFlushDelayMs: 8_000,
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body))
      return { ok: true, status: 200 }
    }
  })

  service.start()
  const startupTask = await scheduler.runByDelay(8_000)
  assert.ok(startupTask)
  if (service.inFlight) await service.inFlight

  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].entries, [
    { usage_date: '2026-12-11', server_mode: 'cn', feature_id: 'bag_auto_stash', total_count: 4 }
  ])

  // 磁盘已清理过期条目并更新 syncedCount
  const reloaded = await store.read()
  assert.equal(reloaded.has('2026-12-09|cn|bag_auto_stash'), false)
  assert.equal(reloaded.get('2026-12-11|cn|bag_auto_stash')?.syncedCount, 4)
  assert.equal(reloaded.get('2026-12-16|cn|combat_portal')?.syncedCount, 6)

  await service.stop()
})

test('FeatureUsageService 遇 401 失效重鉴权重试一次，网络失败时指数退避不抛异常', async () => {
  let invalidated = 0
  let tokenVersion = 1
  const authHeaders = []
  const scheduler = createFakeScheduler()

  const service401 = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: {
      async getSession({ force = false } = {}) {
        if (force) tokenVersion = 2
        return { accessToken: `token-v${tokenVersion}` }
      },
      invalidate() { invalidated += 1 }
    },
    runtimeMode: 'packaged',
    appVersion: '3.2.0',
    scheduler,
    fetchImpl: async (_url, init) => {
      authHeaders.push(init.headers.Authorization)
      if (init.headers.Authorization === 'Bearer token-v1') return { ok: false, status: 401 }
      return { ok: true, status: 200 }
    }
  })

  service401.record({ featureId: 'pob_export' })
  assert.equal(await service401.flush(), true)
  assert.equal(invalidated, 1)
  assert.deepEqual(authHeaders, ['Bearer token-v1', 'Bearer token-v2'])

  // 失败退避测试
  const retryScheduler = createFakeScheduler()
  let attempts = 0
  const flakyService = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'packaged',
    scheduler: retryScheduler,
    retryBaseDelayMs: 60_000,
    retryMaxDelayMs: 240_000,
    fetchImpl: async () => {
      attempts += 1
      return { ok: false, status: 503 }
    }
  })
  flakyService.start()
  flakyService.record({ featureId: 'regex_generator' })
  assert.equal(await flakyService.flush(), false)
  assert.equal(attempts, 1)
  assert.ok([...retryScheduler.tasks.values()].some(task => task.delay === 60_000))

  await retryScheduler.runByDelay(60_000)
  await flushMicrotasks()
  assert.equal(attempts, 2)
  assert.ok([...retryScheduler.tasks.values()].some(task => task.delay === 120_000))
  await flakyService.stop()
})

test('FeatureUsageService 退出 stop() 限时冲刷超时不阻塞且保留本地未同步状态', async t => {
  const dir = await makeTempDir(t, 'poe-feature-usage-stop-')
  let aborted = false
  const service = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'packaged',
    userDataPath: dir,
    shutdownFlushTimeoutMs: 50,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      })
    })
  })

  service.record({ featureId: 'community_tools', count: 2 })
  const startedAt = Date.now()
  const ok = await service.stop()
  assert.equal(ok, false)
  assert.equal(aborted, true)
  assert.ok(Date.now() - startedAt < 500)

  // 确认超时退出前已持久化到本地，下次启动可补报
  const store = new FeatureUsageStateStore({ userDataPath: dir, config: { baseUrl: 'https://api.poetool.cn' } })
  const saved = await store.read()
  assert.equal(saved.size, 1)
  const [entry] = [...saved.values()]
  assert.equal(entry.featureId, 'community_tools')
  assert.equal(entry.totalCount, 2)
  assert.equal(entry.syncedCount, 0)
})

test('本机 HTTP 批量功能统计接口集成测试：严格校验 URL、认证头与载荷格式', async t => {
  const received = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8'))
    })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ accepted: true }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))

  const service = new FeatureUsageService({
    config: { baseUrl: `http://127.0.0.1:${server.address().port}`, allowLoopbackHttp: true },
    auth: {
      getSession: async () => ({ accessToken: 'feature-loopback-token' }),
      invalidate() {}
    },
    appVersion: '4.5.6',
    runtimeMode: 'packaged',
    now: () => Date.parse('2026-12-17T08:00:00.000Z')
  })

  service.record({ featureId: 'price_check', serverMode: 'international', count: 12 })
  assert.equal(await service.flush(), true)
  assert.equal(received.length, 1)
  assert.equal(received[0].method, 'POST')
  assert.equal(received[0].url, '/api/client/v1/feature-usage')
  assert.equal(received[0].authorization, 'Bearer feature-loopback-token')
  assert.deepEqual(received[0].body, {
    runtime_mode: 'packaged',
    app_version: '4.5.6',
    entries: [
      {
        usage_date: '2026-12-17',
        server_mode: 'international',
        feature_id: 'price_check',
        total_count: 12
      }
    ]
  })
})

test('DailyUsageService 注入 getServerMode 时附带 server_mode，未注入时保持原载荷向后兼容', async () => {
  const payloads = []
  const common = {
    config: { baseUrl: 'https://feedback.example.test' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    appVersion: '3.0.0',
    runtimeMode: 'packaged',
    platform: 'win32',
    arch: 'x64',
    dateStore: { async read() { return null }, async write() {} },
    fetchImpl: async (_url, init) => {
      payloads.push(JSON.parse(init.body))
      return { ok: true, status: 201, json: async () => ({}) }
    }
  }

  const legacyService = new DailyUsageService(common)
  await legacyService.report()
  assert.deepEqual(payloads[0], {
    app_version: '3.0.0',
    platform: 'win32',
    arch: 'x64',
    runtime_mode: 'packaged'
  })

  const serverAwareService = new DailyUsageService({
    ...common,
    getServerMode: () => 'international'
  })
  await serverAwareService.report()
  assert.deepEqual(payloads[1], {
    app_version: '3.0.0',
    platform: 'win32',
    arch: 'x64',
    runtime_mode: 'packaged',
    server_mode: 'international'
  })
})

test('serverIpcPolicy 在国服与国际服均放行 system:record-feature-usage 通道', () => {
  assert.equal(serverChannelFailure(serverContext('cn'), 'system:record-feature-usage'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'system:record-feature-usage'), null)
})

test('渲染层 recordFeatureUsage 支持节流、区服透传与无 Electron 环境静默降级', () => {
  resetFeatureUsageThrottleForTesting()

  // 无 Electron bridge 时默认静默返回 false
  assert.equal(recordFeatureUsage('craft_planner'), false)

  const calls = []
  const mockApi = {
    system: {
      recordFeatureUsage: (payload) => {
        calls.push(payload)
        return Promise.resolve({ recorded: true })
      }
    }
  }

  let clock = 100_000
  const now = () => clock
  assert.equal(recordFeatureUsage('craft_planner', { throttleMs: 30_000, now, api: mockApi }), true)
  // 30s 内重复触发被节流
  clock += 10_000
  assert.equal(recordFeatureUsage('craft_planner', { throttleMs: 30_000, now, api: mockApi }), false)
  // 不同功能互不影响
  assert.equal(recordFeatureUsage('regex_generator', { serverMode: 'international', throttleMs: 10_000, now, api: mockApi }), true)
  // 超过 30s 后再次放行
  clock += 25_000
  assert.equal(recordFeatureUsage('craft_planner', { throttleMs: 30_000, now, api: mockApi }), true)
  // 非法功能 ID 拒绝
  assert.equal(recordFeatureUsage('bogus_feature', { now, api: mockApi }), false)

  assert.deepEqual(calls, [
    { featureId: 'craft_planner', serverMode: 'cn', count: 1 },
    { featureId: 'regex_generator', serverMode: 'international', count: 1 },
    { featureId: 'craft_planner', serverMode: 'cn', count: 1 }
  ])
})

test('MapTrackerService 仅在新地图进入时触发一次 map_tracker 埋点，同一张图重进不重复刷', async t => {
  const dir = await makeTempDir(t, 'poe-map-tracker-usage-')
  const recorded = []
  const repository = new MapTrackerRepository(dir)
  const service = new MapTrackerService({
    repository,
    clientEvents: {
      async whenReady() {},
      async ensureStarted() {},
      currentContext() { return null },
      onEvent() { return () => {} }
    },
    onFeatureUsed: () => recorded.push('map_tracker')
  })
  t.after(() => service.shutdown({ normal: true }))

  await service.initialize()
  await service.updateSettings({ enabled: true })

  // 进入一张新地图 -> 计 1 次
  await service.handleEvent({
    type: 'area-entered',
    eventId: 'evt-1',
    areaId: 'MapWorldsStrand',
    seed: '1001',
    loading: false
  })
  assert.equal(recorded.length, 1)

  // 回藏身处再重进同一张地图（相同 seed） -> resumed，不重复计
  await service.handleEvent({
    type: 'area-entered',
    eventId: 'evt-2',
    areaId: 'HideoutCelestialNebula',
    seed: '2001',
    loading: false
  })
  await service.handleEvent({
    type: 'area-entered',
    eventId: 'evt-3',
    areaId: 'MapWorldsStrand',
    seed: '1001',
    loading: false
  })
  assert.equal(recorded.length, 1)

  // 进入另一张新地图（不同 seed） -> 再计 1 次
  await service.handleEvent({
    type: 'area-entered',
    eventId: 'evt-4',
    areaId: 'MapWorldsCemetery',
    seed: '3001',
    loading: false
  })
  assert.equal(recorded.length, 2)
})

test('FeatureUsageService 单批最多发送 50 条并在一轮 flush 内自动分批同步', async () => {
  const batches = []
  let currentNow = Date.parse('2026-12-15T04:00:00.000Z')
  const service = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { getSession: async () => ({ accessToken: 'tok-batch' }), invalidate() {} },
    runtimeMode: 'packaged',
    appVersion: '3.2.0',
    now: () => currentNow,
    fetchImpl: async (_url, init) => {
      batches.push(JSON.parse(init.body).entries)
      return { ok: true, status: 200 }
    }
  })

  // 制造 3 天 × 27 功能 = 81 条脏记录
  for (let day = 0; day < 3; day += 1) {
    currentNow = Date.parse('2026-12-15T04:00:00.000Z') + day * 86_400_000
    for (const item of FEATURE_USAGE_CATALOG) {
      service.record({ featureId: item.featureId, serverMode: 'cn' })
    }
  }
  assert.equal(await service.flush(), true)
  assert.equal(batches.length, 2)
  assert.equal(batches[0].length, 50)
  assert.equal(batches[1].length, 31)
  assert.equal(service.getDirtyEntries().length, 0)
})

test('27 项核心子功能在 electron/ 与 src/ 中全部具备真实埋点接线', () => {
  const walk = (dir, acc = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, acc)
      else if (/\.(js|vue|cjs)$/.test(entry.name)) acc.push(full)
    }
    return acc
  }
  const files = [...walk('electron'), ...walk('src')]
  const corpus = files.map(file => fs.readFileSync(file, 'utf8')).join('\n')
  const missing = FEATURE_USAGE_CATALOG
    .map(item => item.featureId)
    .filter(id => !corpus.includes(`'${id}'`))
  assert.deepEqual(missing, [])
})

test('FeatureUsageService persistNow 先等待 ensureLoaded，避免启动写盘覆写历史计数', async () => {
  let releaseRead
  const readDeferred = new Promise(resolve => { releaseRead = resolve })
  const writes = []
  const fakeStore = {
    read: async () => {
      await readDeferred
      return new Map([
        ['2026-12-17|cn|price_check', {
          usageDate: '2026-12-17',
          serverMode: 'cn',
          featureId: 'price_check',
          totalCount: 4,
          syncedCount: 2
        }]
      ])
    },
    write: async (entries) => {
      writes.push(new Map([...entries.entries()].map(([k, v]) => [k, { ...v }])))
    }
  }

  const service = new FeatureUsageService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'packaged',
    stateStore: fakeStore,
    getServerMode: () => 'cn',
    now: () => Date.parse('2026-12-17T08:00:00.000Z'),
    scheduler: createFakeScheduler(),
    timers: createFakeScheduler()
  })

  service.start()
  service.record({ featureId: 'price_check', count: 1 })
  const persistTask = service.persistNow()
  await flushMicrotasks()
  assert.equal(writes.length, 0)

  releaseRead()
  assert.equal(await persistTask, true)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].get('2026-12-17|cn|price_check'), {
    usageDate: '2026-12-17',
    serverMode: 'cn',
    featureId: 'price_check',
    totalCount: 5,
    syncedCount: 2
  })
  await service.stop()
})
