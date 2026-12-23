import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'

import { createOpenccService, toSimplifiedChinese } from '../electron/modules/localization/opencc.js'
import {
  CraftingDataRepository,
  DEFAULT_BUILTIN_ROOT,
  DEFAULT_INTERNATIONAL_BUILTIN_ROOT,
  extractItemStatPatterns,
  getSharedInternationalItemStatPatterns,
  loadSharedCraftingDataset,
  registerInternationalItemStatPatterns,
  verifyDatasetFileChecksum
} from '../electron/modules/crafting/dataRepository.js'
import {
  localizedSearchExpression,
  setItemStatPatterns,
  warmItemStatPatterns
} from '../electron/modules/localization/searchExpression.js'
import {
  DEFAULT_TRADE_CATALOG_PATH,
  getCachedTradeCatalog,
  loadSharedTradeCatalog,
  loadTradeCatalog
} from '../electron/modules/priceCheck/catalog.js'
import {
  generateServerTradeCatalog,
  writeServerTradeCatalog
} from '../electron/modules/priceCheck/catalogGenerator.js'
import {
  WindowsClipboardInputHelper,
  priceCopyScriptPath
} from '../electron/modules/priceCheck/clipboardCapture.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import { LocalizationDownloader, decodeObjectAsync } from '../electron/modules/localization/downloader.js'
import { buildRelease } from '../shared/localizationProtocol.js'
import { FeedbackAuthClient } from '../electron/modules/feedback/auth.js'
import { FeedbackCloudClient } from '../electron/modules/feedback/cloudClient.js'
import { FeedbackService } from '../electron/modules/feedback/service.js'
import {
  assertProductionFeedbackConfig,
  feedbackBaseUrl,
  isLoopbackFeedbackUrl,
  resolveFeedbackConfig
} from '../electron/modules/feedback/config.js'
import {
  DailyUsageDateStore,
  DailyUsageError,
  DailyUsageService
} from '../electron/modules/dailyUsage/service.js'

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

test('OpenCC 统一模块支持懒加载、按模式缓存、错误日志与安全降级', () => {
  let loaderCalls = 0
  let converterCalls = 0
  const warnings = []
  const service = createOpenccService({
    loader: () => {
      loaderCalls += 1
      return {
        Converter: ({ from, to }) => {
          converterCalls += 1
          return (text) => `${from}->${to}:${text}`
        }
      }
    },
    logger: { warn: (...args) => warnings.push(args) }
  })

  // 纯英文/空文本不会触发懒加载
  assert.equal(service.toSimplifiedChinese(''), '')
  assert.equal(service.toSimplifiedChinese('Support Gem'), 'Support Gem')
  assert.equal(loaderCalls, 0)

  // 首次中文转换触发懒加载并缓存
  assert.equal(service.toSimplifiedChinese('輔助寶石', { from: 'tw', to: 'cn' }), 'tw->cn:輔助寶石')
  assert.equal(service.toSimplifiedChinese('移動速度', { from: 'tw', to: 'cn' }), 'tw->cn:移動速度')
  assert.equal(loaderCalls, 1)
  assert.equal(converterCalls, 1)
  assert.equal(service.toSimplifiedChinese('傭兵憑證', { from: 't', to: 'cn' }), 't->cn:傭兵憑證')
  assert.equal(loaderCalls, 1)
  assert.equal(converterCalls, 2)
  assert.equal(warnings.length, 0)

  // 依赖缺失时记录一次告警并安全降级返回原文
  const failingWarnings = []
  const broken = createOpenccService({
    loader: () => { throw new Error('MODULE_NOT_FOUND opencc-js') },
    logger: { warn: (...args) => failingWarnings.push(args) }
  })
  assert.equal(broken.toSimplifiedChinese('輔助寶石'), '輔助寶石')
  assert.equal(broken.toSimplifiedChinese('移動速度'), '移動速度')
  assert.equal(failingWarnings.length, 1)

  // 真实 opencc-js 转换验证
  assert.equal(toSimplifiedChinese('輔助寶石', { from: 'tw', to: 'cn' }), '辅助宝石')
  assert.equal(toSimplifiedChinese('傭兵憑證', { from: 't', to: 'cn' }), '佣兵凭证')
})

test('crafting dataset 流式字节 SHA-256 校验正确识别合法与篡改文件，且支持内存共享', async t => {
  const dir = await makeTempDir(t, 'poe-dataset-checksum-')
  const payload = {
    manifest: { schemaVersion: 8, checksum: '' },
    bases: [{ id: 'b1', name: 'Iron Ring' }]
  }
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  payload.manifest.checksum = digest

  const prettyFile = path.join(dir, 'pretty.json')
  await fsp.writeFile(prettyFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  assert.equal(await verifyDatasetFileChecksum(prettyFile, digest), true)

  const compactFile = path.join(dir, 'compact.json')
  await fsp.writeFile(compactFile, JSON.stringify(payload), 'utf8')
  assert.equal(await verifyDatasetFileChecksum(compactFile, digest), true)

  // 篡改单字节必须校验失败
  const tamperedFile = path.join(dir, 'tampered.json')
  await fsp.writeFile(tamperedFile, `${JSON.stringify({ ...payload, bases: [{ id: 'b1', name: 'Gold Ring' }] }, null, 2)}\n`, 'utf8')
  assert.equal(await verifyDatasetFileChecksum(tamperedFile, digest), false)

  // 真实内置数据集共享加载与引用复用
  const [first, second] = await Promise.all([
    loadSharedCraftingDataset(DEFAULT_BUILTIN_ROOT),
    loadSharedCraftingDataset(DEFAULT_BUILTIN_ROOT)
  ])
  assert.equal(first.dataset, second.dataset)
  assert.equal((await loadSharedCraftingDataset(DEFAULT_BUILTIN_ROOT)).dataset, first.dataset)
})

test('trade catalog 单次异步加载内存共享且不污染缓存，dataRepository 无 readFileSync', async () => {
  const repoSource = await fsp.readFile(path.resolve('electron/modules/crafting/dataRepository.js'), 'utf8')
  assert.doesNotMatch(repoSource, /\breadFileSync\b/)

  const [sharedA, sharedB] = await Promise.all([
    loadSharedTradeCatalog(DEFAULT_TRADE_CATALOG_PATH),
    loadSharedTradeCatalog(DEFAULT_TRADE_CATALOG_PATH)
  ])
  assert.equal(sharedA, sharedB)
  assert.equal(getCachedTradeCatalog(DEFAULT_TRADE_CATALOG_PATH), sharedA)

  const bundle = await loadTradeCatalog(DEFAULT_TRADE_CATALOG_PATH)
  assert.equal(bundle.catalog.stats, sharedA.stats)
  const originalItems = sharedA.items
  bundle.catalog.items = []
  assert.equal(sharedA.items, originalItems, '修改返回副本的 items 不得污染共享缓存')
})

test('searchExpression 复用内存轻量模式索引而无需重复解析 73MB JSON', async t => {
  t.after(() => setItemStatPatterns(null))
  const mockDataset = {
    modifierFamilies: [{
      entries: [
        { effectKey: '+#% to Fire Resistance', tiers: [{ text: '+10% to Fire Resistance' }] },
        { effectKey: '+#% to Cold Resistance', tiers: [{ text: '+10% to Cold Resistance' }] }
      ]
    }],
    eldritchImplicitFamilies: [],
    corruptedImplicitFamilies: []
  }
  const patterns = extractItemStatPatterns(mockDataset)
  assert.ok(patterns.has('#% to fire resistance'))
  setItemStatPatterns(patterns)
  const dictionary = {
    searchTemplates: () => [
      { en: '+{0}% to Fire Resistance', aliases: ['火焰抗性 +{0}%'] },
      { en: '+{0}% to Cold Resistance', aliases: ['冰霜抗性 +{0}%'] },
      { en: 'Unrelated Monster Description', aliases: ['无关怪物描述'] }
    ],
    searchEquipmentNotes: () => [],
    aliasesFor: () => []
  }
  const compiled = localizedSearchExpression(dictionary, 'Fire Resistance')
  assert.equal(compiled.mapped, true)
  assert.equal(compiled.complete, true)
  assert.match(compiled.expression, /火焰|焰抗/)

  // 真实国际服数据预热后直接填充共享轻量索引
  setItemStatPatterns(null)
  const warmed = await warmItemStatPatterns(DEFAULT_INTERNATIONAL_BUILTIN_ROOT)
  assert.ok(warmed.size > 100)
  assert.equal(getSharedInternationalItemStatPatterns(), warmed)
  registerInternationalItemStatPatterns(mockDataset)
  assert.equal(getSharedInternationalItemStatPatterns().size, 2)
  // 恢复真实共享索引以免影响同进程后续测试
  await loadSharedCraftingDataset(DEFAULT_INTERNATIONAL_BUILTIN_ROOT)
  const repo = new CraftingDataRepository({ builtinRoot: DEFAULT_INTERNATIONAL_BUILTIN_ROOT, server: { id: 'international', language: 'en' } })
  await repo.initialize()
  registerInternationalItemStatPatterns(repo.getDataset())
})

test('catalogGenerator 零 scripts 依赖且支持国际服生成与安全原子落盘', async t => {
  const generatorSource = await fsp.readFile(path.resolve('electron/modules/priceCheck/catalogGenerator.js'), 'utf8')
  assert.doesNotMatch(generatorSource, /\.\.\/.*scripts\//)

  const { catalog: baseCatalog } = await loadTradeCatalog()
  const items = Array.from({ length: 120 }, (_, i) => ({ name: `Item ${i}`, type: `Base ${i}` }))
  const stats = Array.from({ length: 120 }, (_, i) => ({ id: `explicit.stat_${i + 1}`, text: `+# to Stat ${i}`, type: 'explicit' }))
  const fetchImpl = async (url) => {
    if (url.endsWith('/stats')) return new Response(JSON.stringify({ result: [{ id: 'explicit', entries: stats }] }))
    if (url.endsWith('/items')) return new Response(JSON.stringify({ result: [{ id: 'weapon', entries: items }] }))
    if (url.endsWith('/static')) return new Response(JSON.stringify({ result: [{ id: 'Currency', entries: [{ id: 'chaos', text: 'Chaos Orb' }] }] }))
    return new Response('{}', { status: 404 })
  }
  const generated = await generateServerTradeCatalog({
    server: 'international',
    gameVersion: 'live',
    baseCatalog,
    fetchImpl,
    now: Date.parse('2026-11-30T00:00:00Z')
  })
  assert.equal(generated.catalog.provider, 'poe-international')
  assert.equal(generated.catalog.manifest.sources.length, 3)

  await assert.rejects(
    generateServerTradeCatalog({ server: 'cn', gameVersion: '3.30.0', baseCatalog }),
    /refreshCnCatalog/
  )

  const dir = await makeTempDir(t, 'poe-catalog-gen-')
  await assert.rejects(writeServerTradeCatalog(path.join(dir, 'catalog.json'), generated.catalog), /international/)
  const outputPath = path.join(dir, 'catalog.international.json')
  await writeServerTradeCatalog(outputPath, generated.catalog)
  const saved = JSON.parse(await fsp.readFile(outputPath, 'utf8'))
  assert.equal(saved.provider, 'poe-international')
})

test('clipboardCapture 直接调用打包的 price_copy_helper.py 而不再内联 Python 字符串', async () => {
  const captureSource = await fsp.readFile(path.resolve('electron/modules/priceCheck/clipboardCapture.js'), 'utf8')
  assert.doesNotMatch(captureSource, /residentWindowsInputScript|gameForegroundGuardLines|buildOneShotWindowsCopyScript/)
  assert.match(captureSource, /price_copy_helper\.py/)

  const spawned = []
  const helper = new WindowsClipboardInputHelper({
    platform: 'win32',
    scriptPath: () => 'C:\\mock\\price_copy_helper.py',
    spawnImpl: (exe, args, opts) => {
      spawned.push({ exe, args, opts })
      const child = new EventEmitter()
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdin = { destroyed: false, write() {}, end() { this.destroyed = true } }
      child.kill = () => { child.killed = true }
      return child
    }
  })
  assert.equal(helper.warm('python.exe'), true)
  assert.deepEqual(spawned[0].args, ['-u', 'C:\\mock\\price_copy_helper.py', 'resident'])
  assert.ok(priceCopyScriptPath().endsWith('price_copy_helper.py'))
  helper.dispose()
})

test('MarketLocalizationService 构造与初始化全面异步化且保持校验语义', async t => {
  const serviceSource = await fsp.readFile(path.resolve('electron/modules/marketLocalization/service.js'), 'utf8')
  assert.doesNotMatch(serviceSource, /\b(readFileSync|writeFileSync|statSync|existsSync)\b/)

  const dir = await makeTempDir(t, 'poe-market-async-')
  const settingsPath = path.join(dir, 'market-settings.json')
  await fsp.writeFile(settingsPath, JSON.stringify({ autoEnabled: true }), 'utf8')
  const service = new MarketLocalizationService({
    executable: path.join(dir, 'LocalizationHelper.exe'),
    catalogPath: path.join(dir, 'catalog.json'),
    storageRoot: dir,
    localization: { getStatus: () => ({ mode: null }) },
    serverId: 'international',
    platform: 'win32',
    processProbe: async () => []
  })
  // 构造函数不再同步读盘，初始化前 autoEnabled 为 false
  assert.equal(service.getStatus().autoEnabled, false)
  await service.initialize()
  // initialize 异步读盘后恢复 autoEnabled（因未完成汉化进入 error 状态并继续保持 autoEnabled）
  assert.equal(service.getStatus().autoEnabled, true)
  await service.shutdown()
})

test('FeedbackAuthClient 与 FeedbackCloudClient 为所有 fetch 注入超时信号，DailyUsage 透传 signal 消除 auth.pending 死锁', async t => {
  const dir = await makeTempDir(t, 'poe-auth-timeout-')
  const config = { baseUrl: 'https://feedback.example.test' }
  const identity = { uid: randomUUID(), accessToken: 'a'.repeat(43) }

  let authCalls = 0
  let abortedSignals = 0
  const auth = new FeedbackAuthClient({
    config,
    userDataPath: dir,
    requestTimeoutMs: 5000,
    fetchImpl: async (_url, options) => {
      authCalls += 1
      assert.ok(options.signal instanceof AbortSignal, 'auth fetch 必须携带 AbortSignal')
      if (authCalls === 1) {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            abortedSignals += 1
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      return new Response(JSON.stringify(identity), { status: 200 })
    }
  })

  const usage = new DailyUsageService({
    config,
    auth,
    runtimeMode: 'packaged',
    appVersion: '2.1.0',
    userDataPath: dir,
    requestTimeoutMs: 25,
    fetchImpl: async () => new Response(JSON.stringify({ serverDate: '2026-11-30' }), { status: 201 })
  })

  await assert.rejects(usage.report(), error => error instanceof DailyUsageError && error.code === 'DAILY_USAGE_TIMEOUT')
  assert.equal(abortedSignals, 1, 'DailyUsage 超时应通过 signal 取消挂起的 auth fetch')
  assert.equal(auth.pending, null, '超时后 auth.pending 必须释放，避免永久死锁')

  // 后续 auth.getSession() 立即恢复成功
  const session = await auth.getSession()
  assert.deepEqual(session, identity)

  // 验证 FeedbackCloudClient 所有 fetch 均带 AbortSignal
  const signals = []
  const cloud = new FeedbackCloudClient({
    config,
    auth: { getSession: async () => identity, invalidate() {} },
    fetchImpl: async (_url, options) => {
      signals.push(options.signal)
      if (options.method === 'POST') return new Response(JSON.stringify({ uploadUrl: '/upload?k=1' }), { status: 200 })
      return new Response('{}', { status: 200 })
    }
  })
  await cloud.uploadObject({ objectKey: 'u/f/a.txt', body: Buffer.from('ok'), mimeType: 'text/plain' })
  assert.equal(signals.length, 2)
  assert.ok(signals.every(signal => signal instanceof AbortSignal))
})

test('FeedbackService.submit 对不确定网络错误执行对账（已保存保留附件、未保存回滚、离线延迟对账）', async t => {
  const dir = await makeTempDir(t, 'poe-feedback-submit-reconcile-')
  const file = path.join(dir, 'shot.txt')
  await fsp.writeFile(file, 'evidence-data')
  const config = { baseUrl: 'https://feedback.example.test' }
  const validInput = { category: 'bug', title: '对账测试', description: '模拟响应丢失场景' }

  // 1. 响应超时但服务端实际已保存 -> 保留引用附件并返回成功
  const uploadedSaved = []
  const deletedSaved = []
  let createdRecord = null
  const savedService = new FeedbackService({
    config,
    auth: { getSession: async () => ({ uid: 'uid-1', accessToken: 'tok' }) },
    cloud: {
      uploadObject: async ({ objectKey }) => { uploadedSaved.push(objectKey) },
      deleteObject: async (key) => { deletedSaved.push(key) },
      createFeedback: async (doc) => {
        createdRecord = doc
        throw Object.assign(new Error('timeout'), { name: 'TimeoutError' })
      },
      getFeedback: async (id) => (id === createdRecord?.id ? createdRecord : null)
    },
    appVersion: '2.1.0',
    logger: { warn() {} }
  })
  const [tok1] = await savedService.registerAttachments([file])
  const res1 = await savedService.submit({ ...validInput, attachmentTokens: [tok1.token] })
  assert.equal(res1.success, true)
  assert.equal(res1.reconciled, true)
  assert.deepEqual(deletedSaved, [], '已保存的反馈附件不得被误删')
  assert.equal(savedService.selections.has(tok1.token), false)

  // 2. 网络错误且服务端确认未保存 -> 回滚全部附件
  const deletedNotSaved = []
  const notSavedService = new FeedbackService({
    config,
    auth: { getSession: async () => ({ uid: 'uid-1', accessToken: 'tok' }) },
    cloud: {
      uploadObject: async () => {},
      deleteObject: async (key) => { deletedNotSaved.push(key) },
      createFeedback: async () => { throw new TypeError('network down') },
      getFeedback: async () => null
    },
    appVersion: '2.1.0',
    logger: { warn() {} }
  })
  const [tok2] = await notSavedService.registerAttachments([file])
  const res2 = await notSavedService.submit({ ...validInput, attachmentTokens: [tok2.token] })
  assert.equal(res2.success, false)
  assert.equal(res2.errorCode, 'FEEDBACK_NETWORK_ERROR')
  assert.equal(deletedNotSaved.length, 1)

  // 3. 对账也离线（unknown）-> 暂不删除附件；后续重新提交时对账发现未保存并清理旧孤儿对象
  const uploadedUnknown = []
  const deletedUnknown = []
  let getCalls = 0
  let createCalls = 0
  const unknownService = new FeedbackService({
    config,
    auth: { getSession: async () => ({ uid: 'uid-1', accessToken: 'tok' }) },
    cloud: {
      uploadObject: async ({ objectKey }) => { uploadedUnknown.push(objectKey) },
      deleteObject: async (key) => { deletedUnknown.push(key) },
      createFeedback: async (doc) => {
        createCalls += 1
        if (createCalls === 1) throw new TypeError('response lost')
        return doc
      },
      getFeedback: async () => {
        getCalls += 1
        if (getCalls === 1) throw new TypeError('still offline')
        return null
      }
    },
    appVersion: '2.1.0',
    logger: { warn() {} }
  })
  const [tok3] = await unknownService.registerAttachments([file])
  const firstAttempt = await unknownService.submit({ ...validInput, attachmentTokens: [tok3.token] })
  assert.equal(firstAttempt.success, false)
  assert.deepEqual(deletedUnknown, [], '无法确认落库状态时不得提前删除附件')
  const secondAttempt = await unknownService.submit({ ...validInput, attachmentTokens: [tok3.token] })
  assert.equal(secondAttempt.success, true)
  assert.deepEqual(deletedUnknown, [uploadedUnknown[0]], '重试前对账确认旧记录未落库，清理旧孤儿附件')
})

test('DailyUsageDateStore 按 originHash 隔离本地文件，DailyUsageService 以服务端权威 serverDate 落盘防止午夜漏报', async t => {
  const dir = await makeTempDir(t, 'poe-daily-usage-origin-')
  const storeA = new DailyUsageDateStore({ userDataPath: dir, config: { baseUrl: 'https://a.example.test' } })
  const storeB = new DailyUsageDateStore({ userDataPath: dir, config: { baseUrl: 'https://b.example.test' } })
  assert.notEqual(storeA.filePath, storeB.filePath)
  await storeA.write('2026-08-22')
  assert.equal(await storeA.read(), '2026-08-22')
  assert.equal(await storeB.read(), null)

  // 午夜时钟偏差：客户端认为已是 2026-08-23 00:00:30，但服务端仍在 2026-08-22 23:59:30 并返回 serverDate: '2026-08-22'
  const clientFastNow = Date.parse('2026-08-22T16:00:30.000Z') // 北京时间 2026-08-23 00:00:30
  const timers = []
  const scheduler = {
    setTimeout(callback, delay) { const item = { callback, delay, unref() {} }; timers.push(item); return item },
    clearTimeout() {}
  }
  const writes = []
  const store = {
    value: null,
    async read() { return this.value },
    async write(v) { this.value = v; writes.push(v) }
  }
  let requestCount = 0
  const service = new DailyUsageService({
    config: { baseUrl: 'https://a.example.test' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    appVersion: '2.1.0',
    runtimeMode: 'packaged',
    userDataPath: dir,
    dateStore: store,
    now: () => clientFastNow,
    scheduler,
    fetchImpl: async () => {
      requestCount += 1
      const serverDate = requestCount === 1 ? '2026-08-22' : '2026-08-23'
      return { ok: true, status: 201, json: async () => ({ serverDate }) }
    }
  })

  service.start()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requestCount, 1)
  assert.equal(store.value, '2026-08-22', '应以服务端权威 serverDate 落盘而非客户端偏快日期')
  assert.equal(service.successfulDate, '2026-08-22')

  // 客户端未把 2026-08-23 标为已完成，因此调度了重试；重试触发时服务端已进入 2026-08-23 并补报成功
  const retryTimer = timers.find(item => item.delay === 15 * 60_000)
  assert.ok(retryTimer, '服务端日期早于客户端当天时应自动安排补报重试')
  retryTimer.callback()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requestCount, 2)
  assert.equal(store.value, '2026-08-23')
  assert.deepEqual(writes, ['2026-08-22', '2026-08-23'])
  service.stop()
})

test('LocalizationDownloader 异步校验/解压并支持分片有限次重试与损坏检测', async t => {
  const dir = await makeTempDir(t, 'poe-loc-downloader-')
  const keys = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  const release = buildRelease({
    protocolVersion: 1,
    engineVersion: 1,
    gameVersion: '3.30.0b',
    entries: [
      { table: 'data/clientstrings.datc64', id: 'k1', field: 'Text', en: 'Hello', tw: '你好', cn: '你好' },
      { table: 'data/clientstrings.datc64', id: 'k2', field: 'Text', en: 'World', tw: '世界', cn: '世界' }
    ]
  }, keys.privateKey, { releaseId: 'r-retry' })

  const descriptor = release.envelope.manifest.objects[0]
  const validBytes = release.blobs.get(descriptor.sha256)
  // 验证异步解压函数
  const decoded = await decodeObjectAsync(validBytes, descriptor)
  assert.equal(decoded.length, descriptor.entries)

  // 分片首次 503、二次返回损坏字节、三次成功 -> 在 objectRetries=2 内自动重试成功
  let objectAttempts = 0
  const downloader = new LocalizationDownloader({
    storageRoot: dir,
    publicKey: keys.publicKey,
    objectRetries: 2,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        return new Response(JSON.stringify(release.envelope), { headers: { etag: 'e1' } })
      }
      objectAttempts += 1
      if (objectAttempts === 1) return new Response('busy', { status: 503 })
      if (objectAttempts === 2) return new Response(Buffer.from('corrupted-payload'))
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })

  await downloader.check()
  const dl = await downloader.download()
  assert.equal(dl.releaseId, 'r-retry')
  assert.equal(objectAttempts, release.blobs.size + 2)

  // 二次 check + download 零网络下载且命中已校验记录
  const before = objectAttempts
  const recheck = await downloader.check()
  assert.equal(recheck.missingObjects, 0)
  const redownload = await downloader.download()
  assert.equal(redownload.downloadedObjects, 0)
  assert.equal(objectAttempts, before)

  // 磁盘单比特篡改仍会被异步 SHA-256 校验立即发现
  const objectFile = downloader.objectPath(descriptor.sha256)
  const raw = Buffer.from(fs.readFileSync(objectFile))
  raw[0] ^= 0xff
  fs.writeFileSync(objectFile, raw)
  const afterCorrupt = await downloader.check()
  assert.equal(afterCorrupt.missingObjects, 1)

  // 4xx 错误不盲目重试
  let fourOhFourCalls = 0
  const noRetryDownloader = new LocalizationDownloader({
    storageRoot: await makeTempDir(t, 'poe-loc-404-'),
    publicKey: keys.publicKey,
    objectRetries: 3,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) return new Response(JSON.stringify(release.envelope))
      fourOhFourCalls += 1
      return new Response('missing', { status: 404 })
    }
  })
  await noRetryDownloader.check()
  await assert.rejects(noRetryDownloader.download(), /HTTP 404/)
  assert.equal(fourOhFourCalls, 1)
})

test('feedback/config.js 默认指向正式 HTTPS 域名，并支持显式回环测试与门禁校验', () => {
  const defaultConfig = resolveFeedbackConfig({})
  assert.equal(feedbackBaseUrl(defaultConfig), 'https://api.poetool.cn')
  assert.equal(defaultConfig.allowLoopbackHttp, false)
  assert.equal(isLoopbackFeedbackUrl(defaultConfig.baseUrl), false)
  assert.equal(assertProductionFeedbackConfig(defaultConfig), 'https://api.poetool.cn')

  const devConfig = resolveFeedbackConfig({ FEEDBACK_API_BASE_URL: 'http://127.0.0.1:44317', FEEDBACK_ALLOW_LOOPBACK_HTTP: '1' })
  assert.equal(feedbackBaseUrl(devConfig), 'http://127.0.0.1:44317')
  assert.equal(devConfig.allowLoopbackHttp, true)
  assert.equal(isLoopbackFeedbackUrl(devConfig.baseUrl), true)
  assert.throws(() => assertProductionFeedbackConfig(devConfig), /HTTPS|回环/)

  const prodConfig = resolveFeedbackConfig({ FEEDBACK_API_BASE_URL: 'https://feedback.exilehelper.example/' })
  assert.equal(prodConfig.allowLoopbackHttp, false)
  assert.equal(feedbackBaseUrl(prodConfig), 'https://feedback.exilehelper.example')
  assert.equal(assertProductionFeedbackConfig(prodConfig), 'https://feedback.exilehelper.example')

  assert.throws(() => assertProductionFeedbackConfig({ baseUrl: 'https://127.0.0.1:44317', allowLoopbackHttp: false }), /回环/)
})

test('Wave 2A 拆分后 manualCrafting 与 priceCheck/query 门面导出完整兼容', async () => {
  const manual = await import('../electron/modules/crafting/manualCrafting.js')
  const query = await import('../electron/modules/priceCheck/query.js')

  const expectedManualExports = [
    'MANUAL_SOURCE_GROUPS',
    'MANUAL_TAB_NAMES',
    'applyManualBeastcraft',
    'applyManualBenchCraft',
    'applyManualCurrency',
    'applyManualEdit',
    'applyManualEldritchCraft',
    'applyManualEssence',
    'applyManualFossils',
    'applyManualHarvestCraft',
    'applyManualInfluenceCraft',
    'applyManualRecombinatorAction',
    'applyManualVeiledCraft',
    'clearManualAwakenerDonor',
    'configureManualAwakenerDonor',
    'createManualSession',
    'createSeededRng',
    'executeManualDomainAction',
    'executeRedoManualAction',
    'executeResetManualSession',
    'executeUndoManualAction',
    'getManualSingleTabCatalog',
    'inspectManualCurrencies',
    'listManualAwakenerDonorCandidates',
    'listManualBeastcrafts',
    'listManualBenchCrafts',
    'listManualEldritchCrafts',
    'listManualEssences',
    'listManualFossils',
    'listManualHarvestCrafts',
    'listManualInfluenceCrafts',
    'listManualRecombinatorState',
    'listManualVeiledCrafts',
    'normalizeManualDomain',
    'normalizeManualTab',
    'openManualVeiledUnveil',
    'previewManualAction',
    'previewManualCurrency',
    'redoManualAction',
    'resetManualSession',
    'selectManualSplitResult',
    'selectManualVeiledOption',
    'switchManualMirrorSource',
    'undoManualAction'
  ]
  assert.deepEqual(Object.keys(manual).sort(), expectedManualExports)

  const expectedQueryExports = [
    'buildOfficialTradeQuery',
    'createPriceCheckModel',
    'mergeStatIntoList',
    'refreshPseudoStats',
    'resolveUnidentifiedUnique',
    'sanitizePriceCheckModel',
    'sanitizePriceCheckOptions'
  ]
  assert.deepEqual(Object.keys(query).sort(), expectedQueryExports)
})

test('空 catch 治理：CraftingPriceService 与 PriceCheckOverlaySizeController 在异常时记录告警并保持安全降级', async t => {
  const { CraftingPriceService } = await import('../electron/modules/crafting/priceService.js')
  const { PriceCheckOverlaySizeController } = await import('../electron/modules/priceCheck/overlaySize.js')

  const warnings = []
  const logger = { warn: (...args) => warnings.push(args.join(' ')) }

  // 首次初始化（ENOENT）不产生误报告警
  const freshDir = await makeTempDir(t, 'poe-price-fresh-')
  const freshService = new CraftingPriceService({ storageRoot: freshDir, logger })
  await freshService.initialize()
  assert.equal(warnings.length, 0)

  // 缓存与覆盖文件损坏时记录诊断告警并安全回退
  const corruptDir = await makeTempDir(t, 'poe-price-corrupt-')
  await fsp.writeFile(path.join(corruptDir, 'prices.json'), '{broken', 'utf8')
  await fsp.writeFile(path.join(corruptDir, 'price-overrides.json'), '{broken', 'utf8')
  const corruptService = new CraftingPriceService({ storageRoot: corruptDir, logger })
  const snapshot = await corruptService.initialize()
  assert.deepEqual(snapshot.records, [])
  assert.deepEqual(snapshot.overrides, {})
  assert.equal(warnings.length, 2)
  assert.ok(warnings[0].includes('读取本地价格缓存失败'))
  assert.ok(warnings[1].includes('读取本地价格覆盖配置失败'))

  // 浮窗尺寸读取与保存异常均记录告警且不抛出
  const overlayWarnings = []
  const controller = new PriceCheckOverlaySizeController({
    load: () => { throw new Error('disk read fail') },
    save: () => { throw new Error('disk write fail') },
    schedule: (cb) => { cb(); return 1 },
    cancel: () => {},
    logger: { warn: (...args) => overlayWarnings.push(args.join(' ')) }
  })
  const size = controller.resolve({ width: 1920, height: 1080 })
  assert.equal(size.width, 614)
  assert.equal(controller.queueUserResize({ width: 580 }), true)
  assert.equal(overlayWarnings.length, 2)
  assert.ok(overlayWarnings[0].includes('读取浮窗尺寸配置失败'))
  assert.ok(overlayWarnings[1].includes('保存浮窗尺寸配置失败'))
})
