import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'

import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { buildSignedRulesRelease } from '../shared/analysisRulesProtocol.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { PriceCheckErrorLog } from '../electron/modules/priceCheck/errorLog.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { handlePipeParseRequest, PARSE_REQ_PREFIX, PARSE_RES_PREFIX } from '../electron/modules/python/parsePipe.js'
import { registerAnalysisRulesHandlers } from '../electron/modules/ipc/analysisRules.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

let cachedEngineCodePromise = null
async function buildRealEngineCode() {
  if (!cachedEngineCodePromise) {
    cachedEngineCodePromise = bundleAnalysisEngine().then((res) => res.code)
  }
  return cachedEngineCodePromise
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
}

function createMockFetch({ envelope, gzipBytes, etag = '"etag-v1"' }) {
  return async (url, options = {}) => {
    const target = String(url)
    if (target.endsWith('/resources/rules/v1/stable.json')) {
      if (options?.headers?.['If-None-Match'] === etag) {
        return { ok: false, status: 304, headers: { get: () => etag } }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === 'etag' ? etag : null) },
        json: async () => envelope
      }
    }
    if (target.includes('/resources/rules/objects/')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => gzipBytes.buffer.slice(gzipBytes.byteOffset, gzipBytes.byteOffset + gzipBytes.byteLength)
      }
    }
    return { ok: false, status: 404, headers: { get: () => null } }
  }
}

function createBaseCnCatalog() {
  return {
    schemaVersion: 5,
    game: 'poe1',
    locale: 'zh-CN',
    provider: 'poe-cn',
    gameVersion: '3.30.0',
    generatedAt: '2026-12-02T00:00:00.000Z',
    pseudoRuleVersion: 'test',
    pseudoRuleSource: { commit: 'test', file: 'test' },
    sources: ['test'],
    items: [
      { key: 'cn-amethyst', name: '紫晶戒指', baseType: '紫晶戒指', text: '紫晶戒指', discriminator: '', category: 'accessory', unique: false }
    ],
    stats: [
      { key: 'cn-life', label: '+数值 最大生命', matchers: ['+# 最大生命'], ids: { explicit: 'explicit.stat_3299347043' }, refs: ['+# to maximum Life'] }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: [],
    currencyLabels: { chaos: '混沌石', divine: '神圣石' }
  }
}

function createTestPriceCheckService({ analysisRules, catalog = createBaseCnCatalog(), catalogRefresher = null, serverId = 'cn', search = null } = {}) {
  const overlayEvents = []
  let overlayState = null
  const service = new PriceCheckService({
    appVersion: '2.2.0',
    analysisRules,
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'Tester' }),
      registerCacheClearer: () => {}
    },
    client: {
      server: { id: serverId, label: serverId === 'international' ? '国际服' : '国服' },
      clearCache: () => {},
      search: search || (async () => ({ id: 'q1', total: 0, result: [] })),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: { provider: 'poe-cn', gameVersion: '3.30.0', degraded: false, stale: false },
    catalogRefresher,
    overlay: {
      create: (state) => { overlayState = state; overlayEvents.push(state) },
      update: (state) => { overlayState = { ...(overlayState || {}), ...state }; overlayEvents.push(overlayState) },
      getState: () => overlayState,
      close: () => {}
    }
  })
  service.runtime.enabled = true
  return { service, overlayEvents }
}

test('PriceCheckErrorLog 保留并去重更新 rules 版本快照', () => {
  const log = new PriceCheckErrorLog({ now: () => Date.parse('2026-12-02T09:00:00.000Z') })
  log.record({
    stage: 'parse',
    error: new Error('解析失败'),
    itemText: '物品文本',
    rules: { source: 'builtin', releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
  })
  log.record({
    stage: 'parse',
    error: new Error('解析失败'),
    itemText: '物品文本',
    rules: { source: 'cloud', releaseId: '20261202-01', ruleSeq: 2026120201, gameVersion: '3.30.0' }
  })

  const snap = log.snapshot({
    appVersion: '2.2.0',
    server: '国服',
    rules: { source: 'cloud', releaseId: '20261202-01', ruleSeq: 2026120201, gameVersion: '3.30.0' }
  })
  assert.equal(snap.count, 1)
  assert.deepEqual(snap.rules, {
    source: 'cloud',
    releaseId: '20261202-01',
    ruleSeq: 2026120201,
    gameVersion: '3.30.0'
  })
  assert.deepEqual(snap.entries[0].rules, {
    source: 'cloud',
    releaseId: '20261202-01',
    ruleSeq: 2026120201,
    gameVersion: '3.30.0'
  })
})

test('PriceCheckService 接入 AnalysisRulesManager：热更新目录补丁零重启即时生效、刷新目录保留补丁、重置还原且错误日志附带规则版本', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-rules-wiring-'))
  try {
    const { publicKey, privateKey } = createKeyPair()
    const code = await buildRealEngineCode()
    const release = buildSignedRulesRelease({
      code,
      catalogPatches: {
        cn: {
          addItems: [{ type: '异界裂隙指环', name: '', category: '戒指', unique: false }],
          addStats: [
            {
              matchers: ['+# 裂隙护盾'],
              negatedMatchers: [],
              ids: { explicit: ['explicit.stat_9999990001'] }
            }
          ],
          patchStats: [],
          addUnqueryableStats: [],
          addCurrencyLabels: { rift: '裂隙碎片' },
          addChartRegions: {}
        },
        international: {
          addItems: [],
          addStats: [],
          patchStats: [],
          addUnqueryableStats: [],
          addCurrencyLabels: {},
          addChartRegions: {}
        }
      },
      releaseId: '20261202-hotfix-1',
      ruleSeq: 2026120299,
      minAppVersion: '2.2.0',
      gameVersion: '3.30.0',
      notes: '补充新赛季裂隙指环底材与词缀',
      createdAt: '2026-12-02T10:00:00.000Z'
    }, privateKey)

    const manager = new AnalysisRulesManager({
      userDataDir: tempDir,
      appVersion: '2.2.0',
      baseUrl: 'https://rules.test.local',
      publicKeyPem: publicKey,
      fetchImpl: createMockFetch({ envelope: release.envelope, gzipBytes: release.gzipBytes }),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-test', ruleSeq: 2026120200, gameVersion: '3.30.0' },
      logger: { info() {}, warn() {}, error() {} }
    })
    manager.init()

    const refreshedBaseCatalog = createBaseCnCatalog()
    const { service } = createTestPriceCheckService({
      analysisRules: manager,
      catalogRefresher: async () => ({
        catalog: refreshedBaseCatalog,
        status: { provider: 'poe-cn', gameVersion: '3.30.0', degraded: false, stale: false }
      })
    })

    const newSeasonRingText = [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      '裂隙 魔环',
      '异界裂隙指环',
      '--------',
      '物品等级: 85',
      '--------',
      '+72 最大生命',
      '+45 裂隙护盾'
    ].join('\n')

    // 1. 内置规则下，尚未打补丁：无法匹配新词缀 explicit.stat_9999990001
    const beforeModel = service.parse(newSeasonRingText)
    assert.equal(beforeModel.stats.some((s) => s.id === 'explicit.stat_9999990001'), false)
    assert.equal(beforeModel.unknownStats.some((s) => s.text.includes('裂隙护盾')), true)

    // 触发一次解析报错，确认错误日志附带 builtin 规则版本
    await assert.rejects(service.check({ league: '测试赛季', text: '无效文本-builtin' }))
    const logBefore = service.getErrorLog()
    assert.equal(logBefore.entries[0].rules.source, 'builtin')
    assert.equal(logBefore.entries[0].rules.releaseId, manager.getVersionSummary().releaseId)

    // 2. 执行热更新（零重启）：目录补丁应自动应用到 baseCatalog 并即时识别新底材与新词缀
    const updatedStatus = await manager.checkForUpdates({ manual: true })
    assert.equal(updatedStatus.source, 'cloud')
    assert.equal(updatedStatus.releaseId, '20261202-hotfix-1')
    assert.equal(service.catalog.currencyLabels.rift, '裂隙碎片')
    assert.equal(service.baseCatalog.currencyLabels.rift, undefined)

    const afterModel = service.parse(newSeasonRingText)
    assert.equal(afterModel.stats.some((s) => s.id === 'explicit.stat_9999990001'), true)

    // 刷新官方目录后仍会自动重放当前云端补丁
    await service.refreshCatalog()
    assert.equal(service.catalog.currencyLabels.rift, '裂隙碎片')
    const afterRefreshModel = service.parse(newSeasonRingText)
    assert.equal(afterRefreshModel.stats.some((s) => s.id === 'explicit.stat_9999990001'), true)

    // 再次触发错误日志，验证附带 cloud 规则版本
    await assert.rejects(service.check({ league: '测试赛季', text: '无效文本-cloud' }))
    const logAfter = service.getErrorLog()
    const cloudEntry = logAfter.entries.find((e) => e.itemText === '无效文本-cloud')
    assert.deepEqual(cloudEntry.rules, {
      source: 'cloud',
      releaseId: '20261202-hotfix-1',
      ruleSeq: 2026120299,
      gameVersion: '3.30.0'
    })

    // 3. 手动切回内置规则后，目录补丁立即撤除还原 baseCatalog
    manager.resetToBuiltin()
    assert.equal(service.catalog.currencyLabels.rift, undefined)
    const afterResetModel = service.parse(newSeasonRingText)
    assert.equal(afterResetModel.stats.some((s) => s.id === 'explicit.stat_9999990001'), false)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('PriceCheckService 运行期云端引擎抛系统异常时自动熔断回退内置引擎并透明重试成功', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-rules-cb-'))
  try {
    const { publicKey, privateKey } = createKeyPair()
    const baseCode = await buildRealEngineCode()
    const faultyCode = `${baseCode}
;(function () {
  var origParse = __ANALYSIS_ENGINE__.parseItemInfo;
  __ANALYSIS_ENGINE__ = Object.assign({}, __ANALYSIS_ENGINE__, {
    parseItemInfo: function (text) {
      if (String(text || '').includes('TRIGGER_CRASH_ITEM')) {
        throw new TypeError('simulated cloud rule crash');
      }
      return origParse(text);
    }
  });
})();`

    const release = buildSignedRulesRelease({
      code: faultyCode,
      catalogPatches: {
        cn: { addItems: [], addStats: [], patchStats: [], addUnqueryableStats: [], addCurrencyLabels: { bad: '坏补丁' }, addChartRegions: {} },
        international: { addItems: [], addStats: [], patchStats: [], addUnqueryableStats: [], addCurrencyLabels: {}, addChartRegions: {} }
      },
      releaseId: '20261202-bad-1',
      ruleSeq: 2026120300,
      minAppVersion: '2.2.0',
      gameVersion: '3.30.0',
      notes: '运行期异常测试包',
      createdAt: '2026-12-02T10:05:00.000Z'
    }, privateKey)

    const manager = new AnalysisRulesManager({
      userDataDir: tempDir,
      appVersion: '2.2.0',
      baseUrl: 'https://rules.test.local',
      publicKeyPem: publicKey,
      fetchImpl: createMockFetch({ envelope: release.envelope, gzipBytes: release.gzipBytes }),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-test', ruleSeq: 2026120200, gameVersion: '3.30.0' },
      logger: { info() {}, warn() {}, error() {} }
    })
    manager.init()

    const { service } = createTestPriceCheckService({ analysisRules: manager })
    const status = await manager.checkForUpdates({ manual: true })
    assert.equal(status.source, 'cloud')
    assert.equal(service.catalog.currencyLabels.bad, '坏补丁')

    const triggerText = [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      'TRIGGER_CRASH_ITEM',
      '紫晶戒指',
      '--------',
      '物品等级: 84',
      '--------',
      '+78 最大生命'
    ].join('\n')

    // 首次调用云端抛 TypeError -> 熔断回退内置并透明重试返回有效模型
    const model = service.parse(triggerText)
    assert.equal(model.item.baseType, '紫晶戒指')
    assert.equal(manager.getStatus().source, 'builtin')
    assert.equal(manager.getStatus().status, 'fallback')
    assert.equal(manager.getStatus().quarantinedReleases.includes('20261202-bad-1'), true)
    // 熔断发出的 updated 事件也立即把补丁目录回滚为内置 baseCatalog
    assert.equal(service.catalog.currencyLabels.bad, undefined)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('LocalizationRuntime 经 analysisRules.call 调用并在 updated 事件后立即失效重建词典缓存', () => {
  const emitter = new EventEmitter()
  const calls = []
  let dictionaryGeneration = 0

  const fakeRules = {
    on: (...args) => emitter.on(...args),
    off: (...args) => emitter.off(...args),
    call(name, ...args) {
      calls.push(name)
      if (name === 'createLocalizationDictionary') {
        dictionaryGeneration += 1
        const gen = dictionaryGeneration
        return {
          generation: gen,
          resolve: (text) => ({ text, lineMappings: [] }),
          aliasesFor: (text) => [text],
          toEnglish: (text) => text,
          localize: (text) => text,
          resolveMagicBaseName: (base) => base
        }
      }
      if (name === 'localizationStructureAliases') return { gen: args[0].generation }
      if (name === 'visibleText') return String(args[0] || '')
      if (name === 'visceraNameTemplates') return []
      if (name === 'itemNamePrefixTemplates') return []
      if (name === 'stripItemNameBasePrefixes') return args[0]
      if (name === 'resolveCatalogStat') return { candidates: [{ id: 'explicit.stat_1' }] }
      if (name === 'parseItemInfo') {
        return {
          category: '戒指',
          rarity: '稀有',
          name: '测试戒指',
          baseName: '紫晶戒指',
          modifiers: [],
          explicitMods: ['+70 最大生命'],
          implicitMods: [],
          craftedMods: []
        }
      }
      if (name === 'applyCraftingDisplay') return { ...args[0], appliedGen: args[1].dictionary.generation }
      throw new Error(`unexpected rule call: ${name}`)
    }
  }

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [{ kind: 'dat', table: 'BaseItemTypes', field: 'Name', en: 'Amethyst Ring', cn: '紫晶戒指' }],
    revision: () => 'rev-1',
    catalog: () => ({ stats: [] }),
    analysisRules: fakeRules
  })

  const first = runtime.parseItem('Item Class: Rings\nRarity: Rare\nTest\nAmethyst Ring', 'rev-1')
  assert.equal(first.appliedGen, 1)
  assert.equal(dictionaryGeneration, 1)

  // 同 revision 复用缓存，不重建词典
  const cached = runtime.parseItem('Item Class: Rings\nRarity: Rare\nTest\nAmethyst Ring', 'rev-1')
  assert.equal(cached.appliedGen, 1)
  assert.equal(dictionaryGeneration, 1)

  // 规则热更新事件触发：立即清空 cachedRevision，下一次解析无需换 revision 立即重建词典
  emitter.emit('updated', { source: 'cloud', releaseId: 'r2' })
  assert.equal(runtime.cachedRevision, null)
  const rebuilt = runtime.parseItem('Item Class: Rings\nRarity: Rare\nTest\nAmethyst Ring', 'rev-1')
  assert.equal(rebuilt.appliedGen, 2)
  assert.equal(dictionaryGeneration, 2)
  assert.ok(calls.includes('createLocalizationDictionary'))
  assert.ok(calls.includes('localizationStructureAliases'))
  assert.ok(calls.includes('visibleText'))
  assert.ok(calls.includes('visceraNameTemplates'))
  assert.ok(calls.includes('itemNamePrefixTemplates'))
  assert.ok(calls.includes('parseItemInfo'))
  assert.ok(calls.includes('applyCraftingDisplay'))
})

test('evaluateClipboardItem 与 handlePipeParseRequest 经 analysisRules.call 执行全部解析与匹配', () => {
  const called = []
  const fakeRules = {
    call(name, ...args) {
      called.push(name)
      switch (name) {
        case 'parseItemInfo':
          return {
            category: '异界地图',
            rarity: '稀有',
            name: '测试图',
            baseName: '海滨',
            level: 83,
            mapTier: 16,
            isCorrupted: false,
            explicitMods: ['+70 最大生命']
          }
        case 'matchAffixes':
          return {
            isMatch: true,
            requiredAllMatched: true,
            matchedSelectedCount: 1,
            matchedModTexts: ['+70 最大生命'],
            matchedGroupId: 'g1',
            matchedGroupName: '生命组',
            groupResults: []
          }
        case 'evaluateAlterationPlan':
          return { action: 'stop', reason: 'matched' }
        case 'matchSockets':
          return true
        case 'matchMapRequirements':
          return { isMatch: true }
        case 'matchEldritchImplicits':
          return { isMatch: true, matchedTargetName: '灼热', matchedText: '灼热基底' }
        case 'buildCraftingAffixPayload':
          return { craftingAffixes: [{ text: '+70 最大生命' }] }
        default:
          throw new Error(`unexpected call ${name}`)
      }
    }
  }

  const config = {
    moduleTwo: { enabled: true, mode: 'alteration', requiredAffixes: ['最大生命'] },
    moduleThree: { enabled: true, socket: 6, link: 6, color: '' },
    map: { targetKind: 'atlas', minQuantity: 80 },
    moduleEldritch: { enabled: true, targets: [{ name: '灼热' }] }
  }

  const evaluated = evaluateClipboardItem({
    clipboardText: 'mock-clipboard',
    config,
    requestId: 42,
    analysisRules: fakeRules
  })
  assert.equal(evaluated.notifyOverlay, true)
  assert.equal(evaluated.result.requestId, 42)
  assert.equal(evaluated.result.affixMatch, true)
  assert.equal(evaluated.result.socketMatch, true)
  assert.equal(evaluated.result.mapMatch, true)
  assert.equal(evaluated.result.eldritchImplicitMatch, true)
  assert.deepEqual(evaluated.result.alterationPlan, { action: 'stop', reason: 'matched' })
  assert.deepEqual(called, [
    'parseItemInfo',
    'matchAffixes',
    'evaluateAlterationPlan',
    'matchSockets',
    'matchMapRequirements',
    'matchEldritchImplicits',
    'buildCraftingAffixPayload'
  ])

  // 验证 handlePipeParseRequest 透传 analysisRules
  called.length = 0
  let written = ''
  const handled = handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ clipboard: 'mock-clipboard', requestId: 7 })}`,
    config,
    analysisRules: fakeRules,
    writeResponse: (payload) => { written = payload }
  })
  assert.equal(handled, true)
  assert.ok(written.startsWith(PARSE_RES_PREFIX))
  const parsedRes = JSON.parse(written.slice(PARSE_RES_PREFIX.length))
  assert.equal(parsedRes.requestId, 7)
  assert.equal(parsedRes.affixMatch, true)
  assert.ok(called.includes('parseItemInfo'))
})

test('Electron IPC、serverIpcPolicy、Preload、renderer API 与启动一次性静默检查契约完整', async () => {
  // 1. serverIpcPolicy：双服均放行 analysis-rules:*
  for (const serverId of ['cn', 'international']) {
    const ctx = serverContext(serverId)
    for (const channel of ['analysis-rules:get-status', 'analysis-rules:check-update', 'analysis-rules:reset-builtin']) {
      assert.equal(serverChannelFailure(ctx, channel), null, `${serverId} 应放行 ${channel}`)
    }
  }

  // 2. registerAnalysisRulesHandlers IPC 行为与广播验证
  const emitter = new EventEmitter()
  let currentStatus = { source: 'builtin', releaseId: 'builtin-2.2.0', ruleSeq: 1, status: 'idle' }
  const checkCalls = []
  let resetCalls = 0
  const fakeService = {
    on: (...args) => emitter.on(...args),
    getStatus: () => currentStatus,
    checkForUpdates: async (opts) => {
      checkCalls.push(opts)
      currentStatus = { source: 'cloud', releaseId: 'r2', ruleSeq: 2, status: 'updated' }
      emitter.emit('updated', currentStatus)
      return currentStatus
    },
    resetToBuiltin: async () => {
      resetCalls += 1
      currentStatus = { source: 'builtin', releaseId: 'builtin-2.2.0', ruleSeq: 1, status: 'idle' }
      emitter.emit('updated', currentStatus)
      return currentStatus
    }
  }

  const handlers = new Map()
  const ipcMainApi = {
    handle: (channel, fn) => handlers.set(channel, fn)
  }
  const sentEvents = []
  const BrowserWindowClass = {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (channel, payload) => sentEvents.push({ channel, payload })
        }
      },
      {
        isDestroyed: () => true,
        webContents: { send: () => { throw new Error('should not send to destroyed window') } }
      }
    ]
  }

  registerAnalysisRulesHandlers(fakeService, { ipcMain: ipcMainApi, BrowserWindow: BrowserWindowClass })
  assert.deepEqual(await handlers.get('analysis-rules:get-status')(), currentStatus)

  const afterCheck = await handlers.get('analysis-rules:check-update')()
  assert.deepEqual(checkCalls, [{ manual: true }])
  assert.equal(afterCheck.source, 'cloud')
  assert.equal(sentEvents.length, 1)
  assert.equal(sentEvents[0].channel, 'analysis-rules:status-changed')
  assert.equal(sentEvents[0].payload.releaseId, 'r2')

  const afterReset = await handlers.get('analysis-rules:reset-builtin')()
  assert.equal(resetCalls, 1)
  assert.equal(afterReset.source, 'builtin')
  assert.equal(sentEvents.length, 2)
  assert.equal(sentEvents[1].payload.source, 'builtin')

  // 3. Preload、src/api/electron.js、createServices.js、registerAllIpc.js 静态契约守卫
  const preload = fs.readFileSync(path.join(repoRoot, 'electron/preload.cjs'), 'utf8')
  const rendererApi = fs.readFileSync(path.join(repoRoot, 'src/api/electron.js'), 'utf8')
  const createServices = fs.readFileSync(path.join(repoRoot, 'electron/bootstrap/createServices.js'), 'utf8')
  const registerAllIpc = fs.readFileSync(path.join(repoRoot, 'electron/bootstrap/registerAllIpc.js'), 'utf8')

  assert.match(preload, /analysis-rules:get-status/)
  assert.match(preload, /analysis-rules:check-update/)
  assert.match(preload, /analysis-rules:reset-builtin/)
  assert.match(preload, /analysis-rules:status-changed/)
  assert.match(rendererApi, /analysisRules:\s*\{[\s\S]*getStatus:[\s\S]*checkUpdate:[\s\S]*resetBuiltin:[\s\S]*onStatusChanged:/)
  assert.match(createServices, /new AnalysisRulesManager\(/)
  assert.match(createServices, /container\.analysisRules\.init\(\)/)
  assert.match(registerAllIpc, /services\.analysisRules\.checkForUpdates\(\{\s*manual:\s*false\s*\}\)/)
  assert.doesNotMatch(registerAllIpc, /setInterval[\s\S]*checkForUpdates/)
})
