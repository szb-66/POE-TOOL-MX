import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildSignedRulesRelease,
  createEmptyServerCatalogPatch
} from '../shared/analysisRulesProtocol.js'
import { ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

let cachedBundleCode = null
async function getBundleCode() {
  if (!cachedBundleCode) {
    const built = await bundleAnalysisEngine()
    cachedBundleCode = built.code
  }
  return cachedBundleCode
}

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'poe-analysis-rules-test-'))
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function createMockFetch(routes) {
  const requests = []
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, headers: options.headers || {} })
    const handler = routes[url]
    if (!handler) {
      return {
        ok: false,
        status: 404,
        headers: new Map(),
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0)
      }
    }
    return handler(options)
  }
  fetchImpl.requests = requests
  return fetchImpl
}

test('AnalysisRulesManager: 拉取更新、ETag 304、本地缓存 init 恢复、后台回退与重置内置', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const code = await getBundleCode()
    const patchesV10 = {
      cn: {
        ...createEmptyServerCatalogPatch(),
        addItems: [{ type: '云端底材V10', name: '', category: 'accessory', unique: false }]
      },
      international: createEmptyServerCatalogPatch()
    }
    const patchesV9 = {
      cn: {
        ...createEmptyServerCatalogPatch(),
        addItems: [{ type: '云端回退底材V9', name: '', category: 'accessory', unique: false }]
      },
      international: createEmptyServerCatalogPatch()
    }

    const rel10 = buildSignedRulesRelease(
      {
        code,
        catalogPatches: patchesV10,
        releaseId: '20261202-10',
        ruleSeq: 2026120210,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: 'v10 更新'
      },
      privateKey
    )
    const rel9 = buildSignedRulesRelease(
      {
        code,
        catalogPatches: patchesV9,
        releaseId: '20261202-09',
        ruleSeq: 2026120209,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '回退到 v9'
      },
      privateKey
    )

    const baseUrl = 'https://rules.test.local'
    let activeChannel = { etag: '"etag-v10"', release: rel10 }
    let objectDownloads = 0

    const fetchImpl = createMockFetch({
      [`${baseUrl}/resources/rules/v1/stable.json`]: (options) => {
        if (options.headers?.['If-None-Match'] === activeChannel.etag) {
          return {
            ok: false,
            status: 304,
            headers: new Map([['etag', activeChannel.etag]])
          }
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['etag', activeChannel.etag]]),
          json: async () => activeChannel.release.envelope
        }
      },
      [`${baseUrl}/resources/rules/objects/${rel10.envelope.manifest.bundle.sha256}`]: () => {
        objectDownloads += 1
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          arrayBuffer: async () => rel10.gzipBytes
        }
      },
      [`${baseUrl}/resources/rules/objects/${rel9.envelope.manifest.bundle.sha256}`]: () => {
        objectDownloads += 1
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          arrayBuffer: async () => rel9.gzipBytes
        }
      }
    })

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
    })

    const updatedEvents = []
    manager.on('updated', (snap) => updatedEvents.push(snap))

    // 初始内置状态
    const initSnap = manager.init()
    assert.equal(initSnap.source, 'builtin')
    assert.equal(initSnap.releaseId, 'builtin-2.2.0')
    assert.deepEqual(manager.getVersionSummary(), {
      source: 'builtin',
      releaseId: 'builtin-2.2.0',
      ruleSeq: 2026120200,
      gameVersion: '3.30.0'
    })

    // 首次拉取云端 v10
    const snap1 = await manager.checkForUpdates({ manual: false })
    assert.equal(snap1.source, 'cloud')
    assert.equal(snap1.releaseId, '20261202-10')
    assert.equal(snap1.status, 'updated')
    assert.equal(objectDownloads, 1)
    assert.equal(updatedEvents.length, 1)
    assert.equal(manager.getCatalogPatch('cn').addItems[0].type, '云端底材V10')

    // 二次检查命中 ETag 304，不下载对象
    const snap304 = await manager.checkForUpdates({ manual: false })
    assert.equal(snap304.status, 'up-to-date')
    assert.equal(snap304.source, 'cloud')
    assert.equal(objectDownloads, 1)

    // 模拟客户端重启：新实例 init() 直接加载本地已缓存云端 v10
    const restarted = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
    })
    const restartedSnap = restarted.init()
    assert.equal(restartedSnap.source, 'cloud')
    assert.equal(restartedSnap.releaseId, '20261202-10')

    // 模拟后台指针回退到 v9（ETag 变更，ruleSeq 仍 > builtinRuleSeq）
    activeChannel = { etag: '"etag-v9"', release: rel9 }
    const rollbackSnap = await restarted.checkForUpdates({ manual: true })
    assert.equal(rollbackSnap.source, 'cloud')
    assert.equal(rollbackSnap.releaseId, '20261202-09')
    assert.equal(rollbackSnap.status, 'updated')
    assert.equal(restarted.getCatalogPatch('cn').addItems[0].type, '云端回退底材V9')

    // 手动切回内置规则，并确认再次手动检查更新可以重新拉回云端 v9（不被旧 ETag 阻塞）
    const resetSnap = restarted.resetToBuiltin()
    assert.equal(resetSnap.source, 'builtin')
    assert.equal(resetSnap.releaseId, 'builtin-2.2.0')
    const reapplied = await restarted.checkForUpdates({ manual: true })
    assert.equal(reapplied.source, 'cloud')
    assert.equal(reapplied.releaseId, '20261202-09')
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 客户端升级后 builtinRuleSeq >= cloud.ruleSeq 自动优先内置引擎', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const code = await getBundleCode()
    const relOld = buildSignedRulesRelease(
      {
        code,
        catalogPatches: { cn: createEmptyServerCatalogPatch(), international: createEmptyServerCatalogPatch() },
        releaseId: '20261202-05',
        ruleSeq: 2026120205,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0'
      },
      privateKey
    )

    const baseUrl = 'https://rules.test.local'
    const fetchImpl = createMockFetch({
      [`${baseUrl}/resources/rules/v1/stable.json`]: () => ({
        ok: true,
        status: 200,
        headers: new Map([['etag', '"v5"']]),
        json: async () => relOld.envelope
      }),
      [`${baseUrl}/resources/rules/objects/${relOld.envelope.manifest.bundle.sha256}`]: () => ({
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => relOld.gzipBytes
      })
    })

    // 旧版客户端加载云端 r5
    const oldClient = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
    })
    oldClient.init()
    const snap = await oldClient.checkForUpdates({ manual: true })
    assert.equal(snap.source, 'cloud')

    // 升级客户端后，安装包内置 ruleSeq 升至 2026120210 >= 2026120205
    const upgradedClient = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.3.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.3.0', ruleSeq: 2026120210, gameVersion: '3.30.0' }
    })
    const upgradedInit = upgradedClient.init()
    assert.equal(upgradedInit.source, 'builtin')
    assert.equal(upgradedInit.releaseId, 'builtin-2.3.0')

    const checkAfterUpgrade = await upgradedClient.checkForUpdates({ manual: true })
    assert.equal(checkAfterUpgrade.source, 'builtin')
    assert.equal(checkAfterUpgrade.status, 'up-to-date')
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 运行期系统异常自动熔断回退并持久化黑名单，业务异常不熔断', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const baseCode = await getBundleCode()
    // 构造一个能通过黄金样本自检，但遇到特定触发文本时抛出 TypeError（系统异常）或 LOCALIZATION_AMBIGUOUS（业务异常）的签名包
    const injectedCode = `${baseCode}
;(function() {
  const baseEngine = globalThis.__ANALYSIS_ENGINE__;
  const origVisible = baseEngine.visibleText;
  const patched = {};
  for (const key of Object.keys(baseEngine)) patched[key] = baseEngine[key];
  patched.visibleText = function(input) {
    if (input === '__TRIGGER_SYSTEM_CRASH__') {
      const broken = null;
      return broken.property.crash;
    }
    if (input === '__TRIGGER_BUSINESS_ERROR__') {
      const err = new Error('翻译存在多个候选');
      err.code = 'LOCALIZATION_AMBIGUOUS';
      throw err;
    }
    return origVisible(input);
  };
  globalThis.__ANALYSIS_ENGINE__ = patched;
})();`

    const badRelease = buildSignedRulesRelease(
      {
        code: injectedCode,
        catalogPatches: { cn: createEmptyServerCatalogPatch(), international: createEmptyServerCatalogPatch() },
        releaseId: '20261202-crash',
        ruleSeq: 2026120299,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '含运行期隐患的测试包'
      },
      privateKey
    )

    const baseUrl = 'https://rules.test.local'
    const fetchImpl = createMockFetch({
      [`${baseUrl}/resources/rules/v1/stable.json`]: () => ({
        ok: true,
        status: 200,
        headers: new Map([['etag', '"crash"']]),
        json: async () => badRelease.envelope
      }),
      [`${baseUrl}/resources/rules/objects/${badRelease.envelope.manifest.bundle.sha256}`]: () => ({
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => badRelease.gzipBytes
      })
    })

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' },
      logger: { warn() {}, error() {} }
    })
    manager.init()
    const loaded = await manager.checkForUpdates({ manual: true })
    assert.equal(loaded.source, 'cloud')

    // 1. 业务错误 LOCALIZATION_AMBIGUOUS 必须原样抛出，且不触发熔断
    assert.throws(
      () => manager.call('visibleText', '__TRIGGER_BUSINESS_ERROR__'),
      (err) => err?.code === 'LOCALIZATION_AMBIGUOUS'
    )
    assert.equal(manager.getStatus().source, 'cloud')

    // 2. 系统异常 TypeError 立即熔断回退，透明用内置引擎重试并返回正确结果
    const recovered = manager.call('visibleText', '__TRIGGER_SYSTEM_CRASH__')
    assert.equal(recovered, '__TRIGGER_SYSTEM_CRASH__')
    const afterTrip = manager.getStatus()
    assert.equal(afterTrip.source, 'builtin')
    assert.equal(afterTrip.status, 'fallback')
    assert.ok(afterTrip.quarantinedReleases.includes('20261202-crash'))

    // 3. 再次检查更新，黑名单版本不会被重新激活
    const recheck = await manager.checkForUpdates({ manual: true })
    assert.equal(recheck.source, 'builtin')
    assert.ok(recheck.quarantinedReleases.includes('20261202-crash'))

    // 4. 重启后黑名单仍然持久化生效
    const restarted = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
    })
    const restartedSnap = restarted.init()
    assert.equal(restartedSnap.source, 'builtin')
    assert.ok(restartedSnap.quarantinedReleases.includes('20261202-crash'))
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: ChaosRecipeError 业务异常不触发熔断', () => {
  const manager = new AnalysisRulesManager({
    userDataDir: null,
    builtinEngine: {
      parseItemInfo: () => ({ ok: true })
    },
    builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 10, gameVersion: '3.30.0' }
  })
  manager.activeSource = 'cloud'
  manager.activeManifest = { releaseId: 'cloud-1', ruleSeq: 11, gameVersion: '3.30.0', minAppVersion: '2.2.0', notes: '', createdAt: '2026-12-02T00:00:00.000Z' }
  manager.activeEngine = {
    parseItemInfo: () => {
      throw new ChaosRecipeError('CHAOS_TEST', '业务异常')
    }
  }

  assert.throws(
    () => manager.call('parseItemInfo', 'text'),
    (err) => err?.code === 'CHAOS_TEST'
  )
  assert.equal(manager.getStatus().source, 'cloud')
})

test('AnalysisRulesManager: 旧版 1500ms 超时误熔断状态在启动时自动迁移自愈，且 resetToBuiltin 支持清除隔离黑名单', () => {
  const userDataDir = createTempDir()
  try {
    const stateDir = path.join(userDataDir, 'analysis-rules')
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        activeReleaseId: null,
        etag: '"old-etag"',
        quarantinedReleases: ['20261202-0955', '20261202-real-crash'],
        lastCheckedAt: '2026-12-02T11:16:24.000Z',
        lastError: 'Script execution timed out after 1500ms',
        fallbackReason: '云端规则 20261202-0955 在执行 createLocalizationDictionary 时异常，已自动回退内置引擎：Script execution timed out after 1500ms'
      }, null, 2)
    )

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' },
      logger: { info() {}, warn() {}, error() {} }
    })
    const initSnap = manager.init()
    assert.equal(initSnap.status, 'idle')
    assert.equal(initSnap.fallbackReason, null)
    assert.equal(initSnap.lastError, null)
    assert.equal(initSnap.quarantinedReleases.includes('20261202-0955'), false)
    assert.equal(initSnap.quarantinedReleases.includes('20261202-real-crash'), true)

    // 显式 resetToBuiltin({ clearQuarantine: true }) 清除所有隔离黑名单
    const cleared = manager.resetToBuiltin({ clearQuarantine: true })
    assert.deepEqual(cleared.quarantinedReleases, [])
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 熔断后不再把相同错误文案重复写入 lastError', () => {
  const manager = new AnalysisRulesManager({
    userDataDir: null,
    builtinEngine: { visibleText: (v) => v },
    builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 10, gameVersion: '3.30.0' },
    logger: { warn() {}, error() {} }
  })
  manager.activeSource = 'cloud'
  manager.activeManifest = { releaseId: '20261202-bad', ruleSeq: 11, gameVersion: '3.30.0', minAppVersion: '2.2.0', notes: '', createdAt: '2026-12-02T00:00:00.000Z' }
  manager.activeEngine = {
    visibleText: () => { throw new TypeError('boom') }
  }

  assert.equal(manager.call('visibleText', 'hello'), 'hello')
  const snap = manager.getStatus()
  assert.equal(snap.status, 'fallback')
  assert.match(snap.fallbackReason || '', /boom/)
  assert.equal(snap.lastError, null)
})

test('AnalysisRulesManager: 注入 fetchImpl（含 AbortSignal）且 createServices 接入 electronNetFetch', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const code = await getBundleCode()
    const rel = buildSignedRulesRelease(
      {
        code,
        catalogPatches: { cn: createEmptyServerCatalogPatch(), international: createEmptyServerCatalogPatch() },
        releaseId: '20261229-netfetch',
        ruleSeq: 2026122910,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0'
      },
      privateKey
    )

    const baseUrl = 'https://rules.test.local'
    const calls = []
    const injectedNetFetch = async (url, options = {}) => {
      calls.push({ url, signal: options.signal, method: options.method })
      if (url.endsWith('/stable.json')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['etag', '"nf-1"']]),
          json: async () => rel.envelope
        }
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => rel.gzipBytes
      }
    }

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: injectedNetFetch,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026122900, gameVersion: '3.30.0' }
    })
    manager.init()
    const snap = await manager.checkForUpdates({ manual: true })

    assert.equal(snap.source, 'cloud')
    assert.equal(snap.releaseId, '20261229-netfetch')
    assert.equal(calls.length, 2)
    assert.ok(calls[0].signal instanceof AbortSignal)
    assert.ok(calls[1].signal instanceof AbortSignal)

    const createServicesSrc = fs.readFileSync(
      path.resolve('electron/bootstrap/createServices.js'),
      'utf8'
    )
    assert.match(createServicesSrc, /new AnalysisRulesManager\(\{[\s\S]*?fetchImpl:\s*electronNetFetch/)
    assert.match(createServicesSrc, /new LocalizationService\(\{[\s\S]*?fetchImpl:\s*electronNetFetch/)
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 传输断连（fetch failed + ECONNRESET）与 5xx 自动重试后成功', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const code = await getBundleCode()
    const rel = buildSignedRulesRelease(
      {
        code,
        catalogPatches: { cn: createEmptyServerCatalogPatch(), international: createEmptyServerCatalogPatch() },
        releaseId: '20261229-retry',
        ruleSeq: 2026122911,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0'
      },
      privateKey
    )

    const baseUrl = 'https://rules.test.local'
    let manifestAttempts = 0
    let bundleAttempts = 0
    const fetchImpl = async (url) => {
      if (url.endsWith('/stable.json')) {
        manifestAttempts += 1
        if (manifestAttempts === 1) {
          return { ok: false, status: 502, headers: new Map() }
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['etag', '"retry-1"']]),
          json: async () => rel.envelope
        }
      }
      bundleAttempts += 1
      if (bundleAttempts === 1) {
        const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' })
        throw new TypeError('fetch failed', { cause })
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => rel.gzipBytes
      }
    }

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl,
      maxRetries: 2,
      retryDelayMs: 0,
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026122900, gameVersion: '3.30.0' },
      logger: { info() {}, warn() {}, error() {} }
    })
    manager.init()
    const snap = await manager.checkForUpdates({ manual: true })

    assert.equal(snap.status, 'updated')
    assert.equal(snap.source, 'cloud')
    assert.equal(snap.lastError, null)
    assert.equal(manifestAttempts, 2)
    assert.equal(bundleAttempts, 2)
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 持续断连与超时返回中文提示（不含裸 fetch failed）并在日志保留 cause 诊断信息', async () => {
  const userDataDir = createTempDir()
  try {
    const { publicKey } = createKeyPair()
    const baseUrl = 'https://rules.test.local'

    // 1. 持续断连：undici TypeError("fetch failed", { cause: ECONNRESET })
    const warnLogs = []
    let disconnectAttempts = 0
    const disconnectManager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      maxRetries: 1,
      retryDelayMs: 0,
      fetchImpl: async () => {
        disconnectAttempts += 1
        const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' })
        throw new TypeError('fetch failed', { cause })
      },
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026122900, gameVersion: '3.30.0' },
      logger: {
        info() {},
        warn(msg, meta) { warnLogs.push({ msg, meta }) },
        error() {}
      }
    })
    disconnectManager.init()
    const disconnectSnap = await disconnectManager.checkForUpdates({ manual: true })

    assert.equal(disconnectSnap.status, 'error')
    assert.equal(disconnectAttempts, 2)
    assert.doesNotMatch(disconnectSnap.lastError || '', /fetch failed/i)
    assert.match(disconnectSnap.lastError || '', /网络连接中断.*网络代理 \/ 加速器/)
    assert.match(disconnectSnap.lastError || '', /ECONNRESET/)
    assert.equal(warnLogs.length, 1)
    assert.equal(warnLogs[0].meta.causeCode, 'ECONNRESET')
    assert.equal(warnLogs[0].meta.causeMessage, 'read ECONNRESET')
    assert.equal(warnLogs[0].meta.attempts, 2)
    assert.equal(warnLogs[0].meta.stage, 'manifest')

    // 2. 请求超时：AbortController 触发超时并重试
    const timeoutLogs = []
    let timeoutAttempts = 0
    const timeoutManager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      requestTimeoutMs: 100,
      maxRetries: 1,
      retryDelayMs: 0,
      fetchImpl: async (_url, options = {}) => {
        timeoutAttempts += 1
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => {
            reject(options.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      },
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026122900, gameVersion: '3.30.0' },
      logger: {
        info() {},
        warn(msg, meta) { timeoutLogs.push({ msg, meta }) },
        error() {}
      }
    })
    timeoutManager.init()
    const timeoutSnap = await timeoutManager.checkForUpdates({ manual: true })

    assert.equal(timeoutSnap.status, 'error')
    assert.equal(timeoutAttempts, 2)
    assert.doesNotMatch(timeoutSnap.lastError || '', /fetch failed/i)
    assert.match(timeoutSnap.lastError || '', /请求超时.*网络代理 \/ 加速器/)
    assert.equal(timeoutLogs.length, 1)
    assert.equal(timeoutLogs[0].meta.causeCode, 'ANALYSIS_RULES_REQUEST_TIMEOUT')
    assert.equal(timeoutLogs[0].meta.attempts, 2)
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('AnalysisRulesManager: 4xx 响应（如 403 / 429）绝不重试', async () => {
  const userDataDir = createTempDir()
  try {
    const { publicKey } = createKeyPair()
    const baseUrl = 'https://rules.test.local'
    let attempts = 0

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.2.0',
      baseUrl,
      publicKeyPem: publicKey,
      maxRetries: 2,
      retryDelayMs: 0,
      fetchImpl: async () => {
        attempts += 1
        return { ok: false, status: 403, headers: new Map() }
      },
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.2.0', ruleSeq: 2026122900, gameVersion: '3.30.0' },
      logger: { info() {}, warn() {}, error() {} }
    })
    manager.init()
    const snap = await manager.checkForUpdates({ manual: true })

    assert.equal(snap.status, 'error')
    assert.equal(attempts, 1)
    assert.equal(snap.lastError, '检查规则更新失败：HTTP 403')
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})
