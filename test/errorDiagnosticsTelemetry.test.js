import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import {
  ErrorDiagnosticsReporter,
  MAX_BODY_BYTES,
  MAX_TEXT_LENGTH,
  containsStrictPrivacyOrSecret,
  installIpcErrorDiagnostics,
  normalizeErrorCode,
  resolveModuleKeyForIpcChannel,
  sanitizeRuntimeErrorMessage,
  sanitizeUnmatchedCnLine,
  shouldIgnoreRuntimeError
} from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import {
  TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL,
  registerTelemetryHandlers
} from '../electron/modules/ipc/telemetry.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { handlePipeParseRequest, PARSE_REQ_PREFIX, PARSE_RES_PREFIX } from '../electron/modules/python/parsePipe.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import { registerCraftingHandlers } from '../electron/modules/ipc/crafting.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError, serializeChaosError } from '../electron/modules/chaosRecipe/errors.js'
import { InternationalPoeNinjaPriceAdapter } from '../electron/modules/mapTracker/priceAdapter.js'
import { ValuableBasesService } from '../electron/modules/valuableBases/service.js'
import { BossProfitService } from '../electron/modules/bossProfit/service.js'
import { BeastMarketService } from '../electron/modules/beastMarket/service.js'
import { StashValuationService } from '../electron/modules/stashValuation/service.js'
import { StashValuationClient } from '../electron/modules/stashValuation/stashClient.js'
import { PoeNinjaPriceProvider } from '../electron/modules/stashValuation/priceProvider.js'
import { PoeCnStashClient } from '../electron/modules/chaosRecipe/stashClient.js'
import { getServer } from '../shared/serverMode.js'
import { classifyPriceCheckFailure } from '../shared/priceCheckFailure.js'
import { configurationIssuesFromFailure } from '../src/domains/configurationGuide/configurationFailures.js'
import { createCrashGuard } from '../electron/modules/system/crashGuard.js'
import { runQuickSessionStart, runQuickSessionStop } from '../src/stores/quickSession.js'
import { extractRuntimeErrorPayload, reportRuntimeError } from '../src/utils/runtimeErrorReporter.js'
import { isBenignResizeObserverError, isLocalOfflineNetworkError } from '../shared/runtimeErrorNoise.js'
import { EventEmitter } from 'node:events'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { createDefaultMechanicRollerConfig } from '../shared/mapMechanicRoller.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { assertGameClientWritable, inspectGameClient } from '../electron/modules/localization/clientInstallation.js'
import { assertSteamWritable } from '../electron/modules/localization/steam.js'
import { classifyHelperPreconditionError } from '../electron/modules/localization/helperClient.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import { registerMarketLocalizationHandlers } from '../electron/modules/marketLocalization/ipc.js'

async function makeTempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('脱敏与隐私硬拦截：路径/UNC/Users/Cookie/Token/~price/Note:/U+FFFD 拦截与动态内容归一化', () => {
  // 1) 未匹配中文词缀行硬拦截
  const blockedAffixLines = [
    'C:\\Users\\alice\\AppData\\Local\\poe\\mod.txt',
    'E:/WeGameApps/流放之路/stat.csd',
    '\\\\fileserver\\share\\items.txt',
    '/Users/bob/Library/poe.cfg',
    '最大生命 +80 POESESSID=abcdef1234567890',
    'Cookie: session=xyz123456',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'access_token=supersecret999',
    '联系 player.name@example.com',
    '~price 10 chaos',
    '~b/o 5 divine',
    'Note: 固定 20c 出售',
    '附加 15 至 30 点\uFFFD火焰伤害'
  ]
  for (const sample of blockedAffixLines) {
    assert.equal(sanitizeUnmatchedCnLine(sample), null, `应硬拦截词缀行: ${sample}`)
  }

  // 正常中文词缀行：数值与区间归一化 + 限长 240
  const okAffix = sanitizeUnmatchedCnLine('新赛季未知词缀：击中造成 18(15-20)% 额外混沌伤害，持续 4.5 秒')
  assert.ok(okAffix)
  assert.equal(okAffix.sampleRawLine, '新赛季未知词缀：击中造成 18(15-20)% 额外混沌伤害，持续 4.5 秒')
  assert.equal(okAffix.normalizedLine, '新赛季未知词缀：击中造成 #% 额外混沌伤害，持续 # 秒')

  const veryLongAffix = sanitizeUnmatchedCnLine(`词缀前缀_${'中文'.repeat(200)}`)
  assert.ok(veryLongAffix)
  assert.ok(veryLongAffix.sampleRawLine.length <= MAX_TEXT_LENGTH)
  assert.ok(veryLongAffix.normalizedLine.length <= MAX_TEXT_LENGTH)

  // 2) 运行期报错硬拦截（敏感凭证/交易备注/乱码）
  const blockedErrors = [
    'Request failed with Cookie: POESESSID=deadbeef1234',
    'Auth header Authorization: Bearer mySecretToken123456',
    'Failed for user test@domain.com',
    'Item Note: ~price 5 divine',
    'Clipboard corrupted \uFFFD sequence'
  ]
  for (const sample of blockedErrors) {
    assert.equal(sanitizeRuntimeErrorMessage(sample), null, `应硬拦截错误文本: ${sample}`)
  }

  // 3) 运行期报错动态脱敏归一化（路径/URL/UUID/长十六进制/数字 -> 占位符，且不泄漏原始路径）
  const errA = sanitizeRuntimeErrorMessage(
    'ENOENT: open "C:\\Users\\alice\\AppData\\Local\\poe\\cache.json" from https://api.poetool.cn/v1/items?id=42 req=550e8400-e29b-41d4-a716-446655440000 hash=0123456789abcdef0123456789abcdef code 503'
  )
  const errB = sanitizeRuntimeErrorMessage(
    'ENOENT: open "/Users/bob/app/other.json" from https://example.org/foo/bar req=123e4567-e89b-12d3-a456-426614174000 hash=fedcba9876543210fedcba9876543210 code 502'
  )
  assert.ok(errA && errB)
  assert.equal(containsStrictPrivacyOrSecret(errA.sampleMessage), false)
  assert.equal(containsStrictPrivacyOrSecret(errA.normalizedMessage), false)
  assert.doesNotMatch(errA.sampleMessage, /C:\\Users|alice|https:\/\//i)
  assert.match(errA.sampleMessage, /<path>/)
  assert.match(errA.sampleMessage, /<url>/)
  assert.equal(errA.normalizedMessage, errB.normalizedMessage)
  assert.match(errA.normalizedMessage, /<uuid>/)
  assert.match(errA.normalizedMessage, /<hex>/)
  assert.match(errA.normalizedMessage, /#/)
  assert.ok(errA.sampleMessage.length <= MAX_TEXT_LENGTH)
  assert.ok(errA.normalizedMessage.length <= MAX_TEXT_LENGTH)

  // UNC 路径同样被脱敏
  const uncErr = sanitizeRuntimeErrorMessage('读取失败 \\\\fileserver\\poe\\cfg.json 退出码 2')
  assert.ok(uncErr)
  assert.equal(containsStrictPrivacyOrSecret(uncErr.sampleMessage), false)
  assert.match(uncErr.sampleMessage, /<path>/)
})

test('ErrorDiagnosticsReporter：packaged 门控、归一化去重合并、持久化、401 重试、400 丢弃、503 退避与 32 KiB 分包', async () => {
  const tempRoot = await makeTempDir('err-diag-telemetry-')
  const requests = []
  const statusQueue = []
  let tokenVersion = 1
  let invalidateCount = 0
  let currentNow = Date.parse('2026-12-30T10:00:00.000Z')

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const status = statusQueue.length ? statusQueue.shift() : 200
      requests.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        byteLength: Buffer.byteLength(raw, 'utf8'),
        status,
        body: JSON.parse(raw)
      })
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: status >= 200 && status < 300 }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const config = {
    baseUrl: `http://127.0.0.1:${port}`,
    allowLoopbackHttp: true,
    serviceId: 'test'
  }
  const auth = {
    async getSession({ force = false } = {}) {
      if (force) tokenVersion += 1
      return { accessToken: `token-v${tokenVersion}` }
    },
    invalidate() {
      invalidateCount += 1
    }
  }

  let currentRuleSeq = 2026123001
  const createReporter = (runtimeMode = 'packaged') => new ErrorDiagnosticsReporter({
    userDataPath: tempRoot,
    config,
    auth,
    appVersion: '2.9.0',
    runtimeMode,
    getServerMode: () => 'international',
    getRuleSeq: () => currentRuleSeq,
    getGameVersion: () => '3.30.0',
    debounceMs: 10000,
    retryBaseMs: 25,
    dedupRetentionMs: 24 * 60 * 60 * 1000,
    now: () => currentNow
  })

  try {
    // 1) 开发态默认不外发
    const devReporter = createReporter('development')
    const devRes = await devReporter.recordUnmatchedCnLines({
      lines: ['新词缀最大生命 +88'],
      featureKey: 'item_craft',
      itemCategory: '戒指',
      errorCode: 'LOCALIZATION_UNRESOLVED'
    })
    assert.equal(devRes.scheduled, false)
    const devFlush = await devReporter.flush()
    assert.equal(devFlush.skipped, true)
    assert.equal(requests.length, 0)
    devReporter.stop()

    // 2) packaged 模式：同签名多次命中自动聚合 hitCount，并检验 API 契约 + 401 自动刷新重试
    const reporter = createReporter('packaged')
    await reporter.recordUnmatchedCnLines({
      lines: [
        '新词缀造成 18(15-20)% 混沌伤害',
        'C:\\Users\\secret\\bad.txt', // 应硬拦截
        'Note: ~price 2 divine' // 应硬拦截
      ],
      featureKey: 'item_craft',
      itemCategory: '戒指',
      errorCode: 'LOCALIZATION_UNRESOLVED'
    })
    currentNow += 5000
    await reporter.recordUnmatchedCnLines({
      lines: ['新词缀造成 25(20-30)% 混沌伤害'],
      featureKey: 'item_craft',
      itemCategory: '戒指',
      errorCode: 'LOCALIZATION_UNRESOLVED'
    })

    await reporter.recordRuntimeError({
      moduleKey: 'map_roll',
      errorCode: 'map_reread_failed',
      message: '读取地图失败 C:\\Users\\alice\\item.txt 耗时 120ms',
      stage: 'python_script'
    })
    currentNow += 3000
    await reporter.recordRuntimeError({
      moduleKey: 'map_roll',
      errorCode: 'MAP_REREAD_FAILED',
      message: '读取地图失败 D:\\poe\\item2.txt 耗时 340ms',
      stage: 'python_script'
    })

    // 预期取消错误直接忽略
    const ignored = await reporter.recordRuntimeError({
      moduleKey: 'challenges',
      errorCode: 'CANCELLED',
      message: '用户取消同步'
    })
    assert.equal(ignored.queued, false)
    assert.equal(ignored.reason, 'ignored')

    // 第一次 unmatched 返回 401 -> 刷新 token 重试返回 200；紧接着 runtime-error 返回 200
    statusQueue.push(401, 200, 200)
    const flush1 = await reporter.flush()
    assert.equal(flush1.unmatchedSent, 1)
    assert.equal(flush1.runtimeErrorSent, 1)
    assert.equal(invalidateCount, 1)
    assert.equal(requests.length, 3)

    // 检查 401 重试确实换了新 token
    assert.equal(requests[0].url, '/api/client/v1/unmatched-cn-lines')
    assert.equal(requests[0].status, 401)
    assert.equal(requests[0].auth, 'Bearer token-v1')
    assert.equal(requests[1].url, '/api/client/v1/unmatched-cn-lines')
    assert.equal(requests[1].status, 200)
    assert.equal(requests[1].auth, 'Bearer token-v2')

    // 校验 unmatched-cn-lines 契约
    const unmatchedBody = requests[1].body
    assert.equal(unmatchedBody.runtimeMode, 'packaged')
    assert.equal(unmatchedBody.clientVersion, '2.9.0')
    assert.equal(unmatchedBody.gameVersion, '3.30.0')
    assert.equal(unmatchedBody.serverMode, 'international')
    assert.equal(unmatchedBody.ruleSeq, 2026123001)
    assert.equal(unmatchedBody.items.length, 1)
    assert.equal(unmatchedBody.items[0].normalizedLine, '新词缀造成 #% 混沌伤害')
    assert.equal(unmatchedBody.items[0].featureKey, 'item_craft')
    assert.equal(unmatchedBody.items[0].itemCategory, '戒指')
    assert.equal(unmatchedBody.items[0].errorCode, 'LOCALIZATION_UNRESOLVED')
    assert.equal(unmatchedBody.items[0].hitCount, 2)
    assert.ok(unmatchedBody.items[0].firstSeenAt < unmatchedBody.items[0].lastSeenAt)

    // 校验 runtime-error-reports 契约
    const errReq = requests[2]
    assert.equal(errReq.url, '/api/client/v1/runtime-error-reports')
    assert.equal(errReq.body.runtimeMode, 'packaged')
    assert.equal(errReq.body.clientVersion, '2.9.0')
    assert.equal(errReq.body.items.length, 1)
    assert.equal(errReq.body.items[0].moduleKey, 'map_roll')
    assert.equal(errReq.body.items[0].errorCode, 'MAP_REREAD_FAILED')
    assert.equal(errReq.body.items[0].normalizedMessage, '读取地图失败 <path> 耗时 #ms')
    assert.equal(errReq.body.items[0].hitCount, 2)
    assert.doesNotMatch(errReq.body.items[0].sampleMessage, /C:\\Users|alice/i)

    // 3) 持久化去重：重启新实例后同签名被去重；ruleSeq 递增后重新上报
    assert.equal(fs.existsSync(path.join(tempRoot, 'feedback', 'error-diagnostics-state.json')), true)
    const reporter2 = createReporter('packaged')
    const dupRes = await reporter2.recordUnmatchedCnLines({
      lines: ['新词缀造成 99(80-100)% 混沌伤害'],
      featureKey: 'item_craft',
      errorCode: 'LOCALIZATION_UNRESOLVED'
    })
    assert.equal(dupRes.queuedCount, 0)
    assert.equal(dupRes.deduplicatedCount, 1)

    currentRuleSeq = 2026123002
    const nextSeqRes = await reporter2.recordUnmatchedCnLines({
      lines: ['新词缀造成 99(80-100)% 混沌伤害'],
      featureKey: 'item_craft',
      errorCode: 'LOCALIZATION_UNRESOLVED'
    })
    assert.equal(nextSeqRes.queuedCount, 1)

    // 4) 503 保留队列并安排重试，恢复 200 后成功；400 直接丢弃
    statusQueue.push(503)
    const flush503 = await reporter2.flush()
    assert.equal(flush503.retryScheduled, true)
    assert.equal(reporter2.unmatchedPending.size, 1)

    statusQueue.push(200)
    const flushOk = await reporter2.flush()
    assert.equal(flushOk.unmatchedSent, 1)
    assert.equal(reporter2.unmatchedPending.size, 0)

    await reporter2.recordRuntimeError({
      moduleKey: 'faustus',
      errorCode: 'BAD_PAYLOAD_TEST',
      message: '测试 400 丢弃逻辑'
    })
    statusQueue.push(400)
    const flush400 = await reporter2.flush()
    assert.equal(flush400.runtimeErrorDropped, 1)
    assert.equal(reporter2.runtimeErrorPending.size, 0)

    // 5) 超过 32 KiB 时自动拆分为多个 <= 32768 字节请求
    const requestsBeforeSplit = requests.length
    for (let i = 0; i < 65; i += 1) {
      const tag = String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
      await reporter2.recordUnmatchedCnLines({
        lines: [`大包分片测试词缀_${tag}_${'甲乙丙丁戊己庚辛'.repeat(18)}`],
        featureKey: 'price_check',
        itemCategory: '珠宝',
        errorCode: 'LOCALIZATION_STATS_PARTIAL'
      })
    }
    const splitFlush = await reporter2.flush()
    assert.equal(splitFlush.unmatchedSent, 65)
    const splitReqs = requests.slice(requestsBeforeSplit)
    assert.ok(splitReqs.length >= 2, `期望拆分为多包，实际仅 ${splitReqs.length} 包`)
    for (const req of splitReqs) {
      assert.ok(req.byteLength <= MAX_BODY_BYTES, `单包字节超限: ${req.byteLength}`)
    }

    reporter.stop()
    reporter2.stop()
  } finally {
    await new Promise(resolve => server.close(resolve))
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('pipe 通道制作/洗图 LOCALIZATION_UNRESOLVED 透传 lines、上报未匹配行并补齐 onboardingTelemetry', async () => {
  const unresolvedErr = Object.assign(
    new Error('有 1 行中文未匹配当前汉化资源，已阻止省略条件查询：测试未知地图词缀 +25%'),
    {
      code: 'LOCALIZATION_UNRESOLVED',
      details: { lines: ['测试未知地图词缀 +25%', '另一条未知词缀 +10%'] }
    }
  )
  const fakeLocalizationRuntime = {
    parseItem() {
      throw unresolvedErr
    }
  }
  const mapClipboard = '物品类别: 异界地图\n稀 有 度: 稀有\n测试地图\n--------\n测试未知地图词缀 +25%'

  // 1) evaluateClipboardItem 保留并透传 error.details.lines
  const evaluated = evaluateClipboardItem({
    clipboardText: mapClipboard,
    config: { map: { targetKind: 'atlas' } },
    requestId: 7,
    localizationRuntime: fakeLocalizationRuntime
  })
  assert.equal(evaluated.errorCode, 'LOCALIZATION_UNRESOLVED')
  assert.deepEqual(evaluated.unresolvedLines, ['测试未知地图词缀 +25%', '另一条未知词缀 +10%'])
  assert.deepEqual(evaluated.result.errorDetails?.lines, ['测试未知地图词缀 +25%', '另一条未知词缀 +10%'])
  assert.equal(evaluated.itemCategory, '异界地图')

  // 2) handlePipeParseRequest 在洗图与制作场景下上报对应 featureKey 并记录 onboardingTelemetry
  const recordedUnmatched = []
  const recordedOnboardingErrors = []
  const responses = []

  const reqLine = `${PARSE_REQ_PREFIX}${JSON.stringify({ kind: 'item', clipboard: mapClipboard, requestId: 8 })}`
  const handledMap = handlePipeParseRequest({
    line: reqLine,
    mode: 'map',
    config: { map: { targetKind: 'atlas' } },
    localizationRuntime: fakeLocalizationRuntime,
    onboardingTelemetry: { recordError: code => recordedOnboardingErrors.push(code) },
    errorDiagnostics: { recordUnmatchedCnLines: payload => recordedUnmatched.push(payload) },
    writeResponse: payload => responses.push(payload)
  })
  assert.equal(handledMap, true)
  assert.equal(responses.length, 1)
  assert.ok(responses[0].startsWith(PARSE_RES_PREFIX))
  assert.deepEqual(recordedOnboardingErrors, ['LOCALIZATION_UNRESOLVED'])
  assert.equal(recordedUnmatched.length, 1)
  assert.equal(recordedUnmatched[0].featureKey, 'map_roll')
  assert.equal(recordedUnmatched[0].errorCode, 'LOCALIZATION_UNRESOLVED')
  assert.equal(recordedUnmatched[0].itemCategory, '异界地图')
  assert.deepEqual(recordedUnmatched[0].lines, ['测试未知地图词缀 +25%', '另一条未知词缀 +10%'])

  // 制作场景（mode: 'items'）+ LOCALIZATION_HEADER_UNRESOLVED
  const headerErr = Object.assign(new Error('详细词缀头无法识别'), {
    code: 'LOCALIZATION_HEADER_UNRESOLVED',
    details: { lines: ['{ 未知词缀头 "测试" }'] }
  })
  handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ kind: 'item', clipboard: '物品类别: 戒指\n稀 有 度: 稀有\n测试环', requestId: 9 })}`,
    mode: 'items',
    config: { moduleTwo: { enabled: true } },
    localizationRuntime: { parseItem() { throw headerErr } },
    onboardingTelemetry: { recordError: code => recordedOnboardingErrors.push(code) },
    errorDiagnostics: { recordUnmatchedCnLines: payload => recordedUnmatched.push(payload) },
    writeResponse: () => {}
  })
  assert.deepEqual(recordedOnboardingErrors, ['LOCALIZATION_UNRESOLVED', 'LOCALIZATION_UNRESOLVED'])
  assert.equal(recordedUnmatched.length, 2)
  assert.equal(recordedUnmatched[1].featureKey, 'item_craft')
  assert.equal(recordedUnmatched[1].errorCode, 'LOCALIZATION_HEADER_UNRESOLVED')
  assert.equal(recordedUnmatched[1].itemCategory, '戒指')
})

test('查价器采集：身份区 LOCALIZATION_UNRESOLVED 与词缀区降级 unresolvedModifierLines 上报', async () => {
  const catalog = JSON.parse(fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
  const catalogStatus = { loaded: true, stale: false }
  const recordedUnmatched = []
  const errorDiagnostics = {
    recordUnmatchedCnLines: payload => recordedUnmatched.push(payload),
    recordRuntimeError: () => {}
  }

  // 1) 身份区抛出 LOCALIZATION_UNRESOLVED -> 上报 error.details.lines
  const svcUnresolved = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus,
    localizationProvider: () => [{ id: 'dummy', en: 'Ring', cn: '戒指' }],
    localizationRevisionProvider: () => 'rev-1',
    errorDiagnostics
  })
  svcUnresolved.localizationResolver = {
    resolve() {
      throw Object.assign(new Error('身份区未匹配'), {
        code: 'LOCALIZATION_UNRESOLVED',
        details: { lines: ['未知传奇戒指底材'] }
      })
    }
  }
  assert.throws(() => {
    svcUnresolved.parse('物品类别: 戒指\n稀 有 度: 传奇\n未知传奇戒指底材', {})
  }, /身份区未匹配/)
  assert.equal(recordedUnmatched.length, 1)
  assert.equal(recordedUnmatched[0].featureKey, 'price_check')
  assert.equal(recordedUnmatched[0].errorCode, 'LOCALIZATION_UNRESOLVED')
  assert.equal(recordedUnmatched[0].itemCategory, '戒指')
  assert.deepEqual(recordedUnmatched[0].lines, ['未知传奇戒指底材'])

  // 2) 词缀区降级出现 unresolvedModifierLines -> 上报 LOCALIZATION_STATS_PARTIAL
  const svcPartial = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus,
    localizationProvider: () => [{ id: 'dummy', en: 'Ring', cn: '戒指' }],
    localizationRevisionProvider: () => 'rev-1',
    errorDiagnostics
  })
  const englishRing = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Test Band',
    'Iron Ring',
    '--------',
    'Item Level: 84',
    '--------',
    '+75 to maximum Life'
  ].join('\n')
  svcPartial.localizationResolver = {
    resolve() {
      return {
        text: englishRing,
        localized: true,
        lineMappings: [],
        unresolvedModifierLines: ['击中时附加 12 至 24 点未知新伤害'],
        ambiguousLines: []
      }
    },
    localize: text => text
  }
  const model = svcPartial.parse('物品类别: 戒指\n稀 有 度: 稀有\n测试环\n锻铁戒指\n--------\n击中时附加 12 至 24 点未知新伤害', {})
  assert.ok(model)
  assert.equal(recordedUnmatched.length, 2)
  assert.equal(recordedUnmatched[1].featureKey, 'price_check')
  assert.equal(recordedUnmatched[1].errorCode, 'LOCALIZATION_STATS_PARTIAL')
  assert.deepEqual(recordedUnmatched[1].lines, ['击中时附加 12 至 24 点未知新伤害'])

  // 3) 缺少本地汉化词库时转成 LOCALIZATION_UNAVAILABLE，不误报未匹配词缀行
  const svcNoDict = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus,
    localizationProvider: () => [],
    localizationRevisionProvider: () => '',
    localizationStatusProvider: () => ({ applied: false, installed: false, source: 'none' }),
    errorDiagnostics
  })
  svcNoDict.localizationResolver = {
    resolve() {
      throw Object.assign(new Error('未匹配'), {
        code: 'LOCALIZATION_UNRESOLVED',
        details: { lines: ['缺失词库不应上报'] }
      })
    }
  }
  assert.throws(() => {
    svcNoDict.parse('物品类别: 戒指\n稀 有 度: 稀有\n测试环', {})
  })
  assert.equal(recordedUnmatched.length, 2)
})

test('渲染进程 IPC 上报、serverIpcPolicy 双服放行、统一 IPC 异常包装器、crashGuard 与 quickSession', async () => {
  // 1) serverIpcPolicy 双服及切换期均放行 telemetry:report-runtime-error
  assert.equal(serverChannelFailure({ id: 'cn', capabilities: {} }, TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL, false), null)
  assert.equal(serverChannelFailure({ id: 'international', capabilities: {} }, TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL, false), null)
  assert.equal(serverChannelFailure({ id: 'international', capabilities: {} }, TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL, true), null)

  // 2) registerTelemetryHandlers + installIpcErrorDiagnostics
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }

  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)
  registerTelemetryHandlers(fakeReporter, { ipcMain: fakeIpcMain })

  // 渲染进程通过 telemetry:report-runtime-error 上报不会递归触发包装器
  const telRes = await handlers.get(TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL)({}, {
    moduleKey: 'boss_profit',
    errorCode: 'SNAPSHOT_FAILED',
    message: '获取行情失败',
    stage: 'load_snapshot'
  })
  assert.equal(telRes.success, true)
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'boss_profit')

  // 业务 IPC 抛错自动上报并继续向调用方抛出
  fakeIpcMain.handle('faustus-start', async () => {
    throw Object.assign(new Error('脚本启动失败'), { code: 'START_FAILED' })
  })
  await assert.rejects(() => handlers.get('faustus-start')({}), /脚本启动失败/)
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'faustus')
  assert.equal(captured[1].errorCode, 'START_FAILED')

  // 业务 IPC 返回 { success: false } 真实失败自动上报，取消类自动忽略
  fakeIpcMain.handle('challenges:sync', async () => ({
    ok: false,
    code: 'SYNC_PARSE_ERROR',
    message: '挑战 HTML 解析失败'
  }))
  fakeIpcMain.handle('challenges:sync-cancel', async () => ({
    ok: false,
    code: 'CANCELLED',
    message: '用户取消'
  }))
  const failRes = await handlers.get('challenges:sync')({})
  assert.equal(failRes.ok, false)
  assert.equal(captured.length, 3)
  assert.equal(captured[2].moduleKey, 'challenges')

  await handlers.get('challenges:sync-cancel')({})
  assert.equal(captured.length, 3)

  assert.equal(resolveModuleKeyForIpcChannel('boss-profit:get-snapshot'), 'boss_profit')
  assert.equal(resolveModuleKeyForIpcChannel('pob-advisor:analyze'), 'pob')
  assert.equal(resolveModuleKeyForIpcChannel('combat-mechanic-roll-start'), 'mechanics_roll')
  assert.equal(resolveModuleKeyForIpcChannel('combat-start-potion'), 'flask')
  assert.equal(resolveModuleKeyForIpcChannel('generate-and-execute-script', [{ mode: 'map' }]), 'map_roll')
  assert.equal(shouldIgnoreRuntimeError({ error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }), true)

  // 3) crashGuard 触发 uncaughtException 时回调 onFatalError
  const fatalEvents = []
  const listeners = new Map()
  const fakeProcess = {
    on(event, fn) { listeners.set(event, fn) },
    removeListener(event) { listeners.delete(event) },
    argv: []
  }
  const guard = createCrashGuard({
    app: { on() {}, removeListener() {}, exit() {} },
    processObject: fakeProcess,
    onFatalError: (code, error) => fatalEvents.push({ code, message: error?.message })
  })
  guard.install()
  listeners.get('uncaughtException')(new Error('boom fatal'))
  guard.dispose()
  assert.equal(fatalEvents.length, 1)
  assert.equal(fatalEvents[0].code, 'uncaught_exception')
  assert.equal(fatalEvents[0].message, 'boom fatal')

  // 4) quickSession 启动/收工失败时上报 dashboard_quick_session
  const rendererReported = []
  const prevWindow = globalThis.window
  globalThis.window = {
    electronAPI: {
      reportRuntimeError: payload => {
        rendererReported.push(payload)
        return Promise.resolve({ success: true })
      }
    }
  }
  try {
    const startReport = await runQuickSessionStart({
      selectedIds: ['combat'],
      adapters: {
        combat: {
          label: '战斗喝药',
          isRunning: () => false,
          start: async () => ({ success: false, error: { code: 'COMBAT_BOOT_ERR', message: '无法启动战斗进程' } })
        }
      }
    })
    assert.equal(startReport.failed.length, 1)
    const stopReport = await runQuickSessionStop({
      selectedIds: ['bag'],
      adapters: {
        bag: {
          label: '背包入库',
          isRunning: () => true,
          stop: async () => { throw new Error('停止背包超时') }
        }
      }
    })
    assert.equal(stopReport.failed.length, 1)
    assert.equal(rendererReported.length, 2)
    assert.equal(rendererReported[0].moduleKey, 'dashboard_quick_session')
    assert.equal(rendererReported[0].errorCode, 'COMBAT_BOOT_ERR')
    assert.equal(rendererReported[1].moduleKey, 'dashboard_quick_session')
    assert.equal(rendererReported[1].errorCode, 'QUICK_SESSION_STOP_FAILED')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

test('去噪过滤：良性 ResizeObserver 通知在渲染端与主进程均被忽略，但真实渲染异常正常上报', async () => {
  const benignMessages = [
    'ResizeObserver loop completed with undelivered notifications.',
    'ResizeObserver loop completed with undelivered notifications',
    'ResizeObserver loop limit exceeded',
    'ResizeObserver loop limit exceeded.'
  ]

  for (const msg of benignMessages) {
    assert.equal(isBenignResizeObserverError(msg), true, `应判定为良性 ResizeObserver 通知: ${msg}`)
    assert.equal(extractRuntimeErrorPayload({
      moduleKey: 'renderer_runtime',
      errorCode: 'WINDOW_ERROR',
      error: null,
      message: msg,
      stage: 'window.error'
    }), null)
    assert.equal(shouldIgnoreRuntimeError({
      errorCode: 'WINDOW_ERROR',
      message: msg
    }), true)
  }

  // 主进程入口直接收到良性 ResizeObserver 通知同样忽略（纵深防御）
  const reporter = new ErrorDiagnosticsReporter({ runtimeMode: 'development' })
  const ignoredRes = await reporter.recordRuntimeError({
    moduleKey: 'renderer_runtime',
    errorCode: 'WINDOW_ERROR',
    message: 'ResizeObserver loop completed with undelivered notifications.',
    stage: 'window.error'
  })
  assert.equal(ignoredRes.queued, false)
  assert.equal(ignoredRes.reason, 'ignored')
  reporter.stop()

  // 真实渲染进程错误（包括含 ResizeObserver 字样的真实 JS 异常）绝不能被误吞
  const realRendererErrors = [
    {
      errorCode: 'WINDOW_ERROR',
      error: new ReferenceError('ResizeObserver is not defined'),
      message: 'ResizeObserver is not defined',
      stage: 'window.error'
    },
    {
      errorCode: 'WINDOW_ERROR',
      error: new TypeError("Cannot read properties of undefined (reading 'width')"),
      message: "Cannot read properties of undefined (reading 'width')",
      stage: 'window.error'
    },
    {
      errorCode: 'VUE_ERROR',
      error: new Error('ResizeObserver callback failed: unexpected NaN'),
      message: 'ResizeObserver callback failed: unexpected NaN',
      stage: 'mounted hook'
    }
  ]

  const prevWindow = globalThis.window
  const sent = []
  globalThis.window = {
    electronAPI: {
      reportRuntimeError: payload => {
        sent.push(payload)
        return Promise.resolve({ success: true })
      }
    }
  }
  try {
    // 良性通知不触发 IPC
    assert.equal(reportRuntimeError({
      moduleKey: 'renderer_runtime',
      errorCode: 'WINDOW_ERROR',
      error: null,
      message: 'ResizeObserver loop completed with undelivered notifications.',
      stage: 'window.error'
    }), false)
    assert.equal(sent.length, 0)

    for (const sample of realRendererErrors) {
      assert.equal(isBenignResizeObserverError(sample), false)
      assert.equal(shouldIgnoreRuntimeError(sample), false)
      assert.equal(reportRuntimeError({ moduleKey: 'renderer_runtime', ...sample }), true)
    }
    assert.equal(sent.length, realRendererErrors.length)
    assert.equal(sent[0].message, 'ResizeObserver is not defined')
    assert.equal(sent[1].errorCode, 'WINDOW_ERROR')
    assert.equal(sent[2].errorCode, 'VUE_ERROR')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }

  // 入口 src/main.js 在 window.error 顶部即拦截良性 ResizeObserver 通知，避免误报启动失败事件
  const mainSource = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
  assert.match(mainSource, /window\.addEventListener\('error'[\s\S]*?isBenignResizeObserverError[\s\S]*?reportStartupEvent\('renderer-error'/)
})

test('去噪过滤：纯本机离线/切网错误在 update-check 与主进程 IPC 上报中被过滤，但真实 IPC 与 HTTP 异常正常上报', async () => {
  const offlineSamples = [
    { errorCode: 'IPC_FAILED', message: 'net::ERR_INTERNET_DISCONNECTED' },
    { errorCode: 'IPC_FAILED', message: '检查更新失败: net::ERR_INTERNET_DISCONNECTED' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_NETWORK_CHANGED' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_NETWORK_IO_SUSPENDED' },
    { errorCode: 'ERR_INTERNET_DISCONNECTED', message: 'network offline' },
    { error: Object.assign(new Error('fetch failed'), { cause: new Error('net::ERR_INTERNET_DISCONNECTED') }), errorCode: 'IPC_EXCEPTION' }
  ]

  for (const sample of offlineSamples) {
    assert.equal(isLocalOfflineNetworkError(sample), true)
    assert.equal(shouldIgnoreRuntimeError(sample), true)
  }

  // 非纯本机离线错误（HTTP 5xx/4xx、连接拒绝、DNS、超时、证书、解析/逻辑异常）必须继续保留上报
  const mustReportSamples = [
    { errorCode: 'IPC_FAILED', message: 'HttpError: 500 Internal Server Error' },
    { errorCode: 'API_INCOMPATIBLE', message: '国际服接口返回 HTTP 502' },
    { errorCode: 'IPC_FAILED', message: 'HttpError: 404 Not Found' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_CONNECTION_REFUSED' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_NAME_NOT_RESOLVED' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_TIMED_OUT' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_CERT_DATE_INVALID' },
    { errorCode: 'IPC_FAILED', message: 'net::ERR_CONNECTION_RESET' },
    { errorCode: 'IPC_EXCEPTION', message: 'Cannot parse latest.yml: unexpected token' }
  ]
  for (const sample of mustReportSamples) {
    assert.equal(isLocalOfflineNetworkError(sample), false, `不应误过滤真实异常: ${sample.message}`)
    assert.equal(shouldIgnoreRuntimeError(sample), false, `shouldIgnoreRuntimeError 不应吞掉: ${sample.message}`)
  }

  // 端到端验证 installIpcErrorDiagnostics 对 update-check 的真实过滤与放行边界
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  let nextOutcome = null
  fakeIpcMain.handle('update-check', async () => {
    if (nextOutcome instanceof Error) throw nextOutcome
    return nextOutcome
  })

  // 1) 启动后台检查因本机断网返回 { success: false, silent: true, error: 'net::ERR_INTERNET_DISCONNECTED' } -> 过滤不上报
  nextOutcome = { success: false, silent: true, error: 'net::ERR_INTERNET_DISCONNECTED', state: { status: 'idle' } }
  const offlineRes = await handlers.get('update-check')({}, { trigger: 'startup' })
  assert.equal(offlineRes.success, false)
  assert.equal(captured.length, 0)

  // 2) 切换网络瞬断 net::ERR_NETWORK_CHANGED 抛出异常 -> 过滤不上报，但原异常语义照常向调用方抛出
  nextOutcome = new Error('net::ERR_NETWORK_CHANGED')
  await assert.rejects(() => handlers.get('update-check')({}), /ERR_NETWORK_CHANGED/)
  assert.equal(captured.length, 0)

  // 3) 真实服务端 HTTP 500 故障 -> 照常上报
  nextOutcome = { success: false, silent: true, error: 'HttpError: 500 Internal Server Error', state: { status: 'idle' } }
  await handlers.get('update-check')({}, { trigger: 'startup' })
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'ipc_main')
  assert.equal(captured[0].errorCode, 'IPC_FAILED')
  assert.equal(captured[0].stage, 'ipc:update-check')
  assert.equal(captured[0].message, 'HttpError: 500 Internal Server Error')

  // 4) 真实代码/解析异常抛出 -> 照常上报
  nextOutcome = new Error('Cannot parse latest.yml')
  await assert.rejects(() => handlers.get('update-check')({}), /Cannot parse latest\.yml/)
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'ipc_main')
  assert.equal(captured[1].errorCode, 'IPC_EXCEPTION')
  assert.equal(captured[1].stage, 'ipc:update-check')
  assert.equal(captured[1].message, 'Cannot parse latest.yml')
})

test('Item 726：做装市集询价未登录/未选赛季/限流/取消与同源认证配置提示透传标准错误码且不被误报为 IPC_FAILED，真实故障仍正常上报', async () => {
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }

  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  let authenticated = false
  let activeLeague = 'S31赛季'
  let searchImpl = async () => ({ id: 'q1', total: 0, result: [] })

  const priceCheckService = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated, accountName: authenticated ? 'Tester' : '', league: activeLeague }),
      expire: async () => {},
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: (...args) => searchImpl(...args),
      fetch: async () => ({ result: [] })
    },
    catalog: {
      itemTypes: [{ name: '暮光法衣', type: '暮光法衣', category: 'armour.chest' }],
      stats: [{ id: 'explicit.stat_3299347043', text: '+# 最大生命', type: 'explicit' }],
      currencyLabels: { chaos: '混沌石', divine: '神圣石' }
    },
    catalogStatus: { provider: 'bundled', loading: false },
    dcRateProvider: async () => ({ valid: true, chaosValue: 200, source: 'test' })
  })

  const sampleItemText = [
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '测试护甲',
    '暮光法衣',
    '--------',
    '物品等级: 86',
    '--------',
    '+100 最大生命'
  ].join('\n')

  const fakeCraftingService = {
    async initialize() {},
    async quoteOptimizerMarket(req) {
      return priceCheckService.quoteInstantMarket({
        itemText: req.itemText || sampleItemText,
        league: req.league ?? activeLeague,
        exactBase: true
      })
    }
  }
  registerCraftingHandlers(fakeCraftingService, { ipcMain: fakeIpcMain })
  const quoteHandler = handlers.get('crafting-quote-optimizer-market')

  // 1) 国服未登录 -> 返回 code: UNAUTHENTICATED，不触发任何自动报错上报
  const unauthRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(unauthRes.ok, false)
  assert.equal(unauthRes.quoteStatus, 'auth_required')
  assert.equal(unauthRes.code, 'UNAUTHENTICATED')
  assert.match(unauthRes.message, /请先在「设置 → 账号与赛季」中登录国服市集账号/)
  assert.equal(captured.length, 0)

  // 2) 已登录但未选赛季 -> 返回 code: CONFIGURATION_REQUIRED，不触发上报
  authenticated = true
  activeLeague = ''
  const noLeagueRes = await quoteHandler({}, { itemText: sampleItemText, league: '' })
  assert.equal(noLeagueRes.ok, false)
  assert.equal(noLeagueRes.quoteStatus, 'auth_required')
  assert.equal(noLeagueRes.code, 'CONFIGURATION_REQUIRED')
  assert.equal(captured.length, 0)

  // 3) 上游会话过期（401 / SESSION_EXPIRED）-> 返回 code: SESSION_EXPIRED，不触发上报
  activeLeague = 'S31赛季'
  searchImpl = async () => {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.SESSION_EXPIRED, '国服登录会话已失效')
  }
  const expiredRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(expiredRes.ok, false)
  assert.equal(expiredRes.quoteStatus, 'auth_required')
  assert.equal(expiredRes.code, 'SESSION_EXPIRED')
  assert.equal(captured.length, 0)

  // 4) 官方限流（429 / RATE_LIMITED）-> 返回 code: RATE_LIMITED，不触发上报
  searchImpl = async () => {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '官方市集请求触发限流', { status: 429, retryAfter: 10 })
  }
  const rateLimitRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(rateLimitRes.ok, false)
  assert.equal(rateLimitRes.quoteStatus, 'rate_limited')
  assert.equal(rateLimitRes.code, 'RATE_LIMITED')
  assert.equal(captured.length, 0)

  // 5) 用户取消（AbortError）-> 返回 code: ABORTED + cancelled: true，不触发上报
  searchImpl = async () => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  }
  const abortRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(abortRes.ok, false)
  assert.equal(abortRes.code, 'ABORTED')
  assert.equal(abortRes.cancelled, true)
  assert.equal(captured.length, 0)

  // 6) 真实服务端故障（非豁免错误）-> 仍以 IPC_FAILED 正常上报至 item_craft
  searchImpl = async () => {
    throw new Error('官方市集接口返回 HTTP 502 Bad Gateway')
  }
  const realFailRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(realFailRes.ok, false)
  assert.equal(realFailRes.quoteStatus, 'error')
  assert.equal(realFailRes.code, undefined)
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'item_craft')
  assert.equal(captured[0].errorCode, 'IPC_FAILED')
  assert.equal(captured[0].stage, 'ipc:crafting-quote-optimizer-market')
  assert.match(captured[0].message, /HTTP 502/)

  // 7) 403 ACCESS_DENIED（潜在风控/代理阻断）不被吞掉 -> 以 ACCESS_DENIED 正常上报
  searchImpl = async () => {
    throw new ChaosRecipeError('ACCESS_DENIED', '官方市集拒绝访问（403）', { status: 403 })
  }
  const deniedRes = await quoteHandler({}, { itemText: sampleItemText, league: activeLeague })
  assert.equal(deniedRes.ok, false)
  assert.equal(deniedRes.quoteStatus, 'auth_required')
  assert.equal(deniedRes.code, 'ACCESS_DENIED')
  assert.equal(captured.length, 2)
  assert.equal(captured[1].errorCode, 'ACCESS_DENIED')

  // 8) 同源认证/未选赛季错误码（挑战 NOT_LOGGED_IN / NO_LEAGUE、PoB 顾问 TRADE_UNAUTHENTICATED）在主进程与渲染端均豁免
  for (const code of ['NOT_LOGGED_IN', 'NO_LEAGUE', 'TRADE_UNAUTHENTICATED']) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: '预期提示' }), true)
    assert.equal(extractRuntimeErrorPayload({ moduleKey: 'challenges', errorCode: code, message: '预期提示' }), null)
  }

  fakeIpcMain.handle('challenges:market-query', async () => ({
    ok: false,
    code: 'NOT_LOGGED_IN',
    message: '国服官方市集查询需先登录国服账号'
  }))
  fakeIpcMain.handle('pob-advisor:scan-trade-slot', async () => ({
    success: false,
    error: { code: 'TRADE_UNAUTHENTICATED', message: '请先在设置中登录国服账号并选择当前赛季' }
  }))
  await handlers.get('challenges:market-query')({})
  await handlers.get('pob-advisor:scan-trade-slot')({})
  assert.equal(captured.length, 2, '同源未登录提示不应触发运行期报错上报')

  // 9) 同源 map-tracker 未选国际服赛季抛出 CONFIGURATION_REQUIRED
  const priceAdapter = new InternationalPoeNinjaPriceAdapter({ priceProvider: { fetchLeaguePrices: async () => ({}) } })
  await assert.rejects(
    () => priceAdapter.refreshPrices({ league: '' }),
    (err) => err?.code === 'CONFIGURATION_REQUIRED' && /选择国际服赛季/.test(err?.message || '')
  )
})

test('未选赛季前置缺失统一返回 NO_LEAGUE 且遥测豁免，真正参数非法仍保持 INVALID_REQUEST 正常上报（Item 727）', async () => {
  const captured = []
  const fakeReporter = {
    recordRuntimeError(entry) {
      captured.push(entry)
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, fakeReporter)

  const wrapChaosIpc = (handler) => async (_event, ...args) => {
    try {
      return { success: true, data: await handler(...args) }
    } catch (error) {
      return { success: false, error: serializeChaosError(error) }
    }
  }

  const dummyTradeClient = {
    server: getServer('international'),
    search: async () => ({ id: 'q1', result: [] }),
    fetch: async () => ({ result: [] })
  }
  const intlServer = getServer('international')

  // 1) valuableBases: 未选赛季 openBaseTrade / checkBaseMarketPrice / batchCheckAltCombos 均返回 NO_LEAGUE 且不触发上报
  const vbService = new ValuableBasesService({
    server: intlServer,
    tradeClient: dummyTradeClient,
    auth: { server: intlServer, getStatus: () => ({ authenticated: true, accountName: 'IntlExile', league: '' }) },
    getLeague: () => ''
  })
  vbService.pricer.waitImpl = async () => {}

  fakeIpcMain.handle('valuable-bases:open-base-trade', wrapChaosIpc((payload) => vbService.openBaseTrade(payload)))
  fakeIpcMain.handle('valuable-bases:check-base-price', wrapChaosIpc((payload) => vbService.checkBaseMarketPrice(payload)))
  fakeIpcMain.handle('valuable-bases:batch-check-alt-combos', wrapChaosIpc((payload) => vbService.pricer.runBatchAltChecks(payload)))

  const validBaseEntry = { kind: 'baseType', baseTypeEn: 'Twilight Regalia', baseTypeCn: '暮光法衣', itemLevel: 86, influences: [] }
  const openBaseNoLeague = await handlers.get('valuable-bases:open-base-trade')({}, { entry: validBaseEntry, league: '' })
  assert.equal(openBaseNoLeague.success, false)
  assert.equal(openBaseNoLeague.error.code, CHAOS_ERROR_CODES.NO_LEAGUE)
  assert.equal(openBaseNoLeague.error.message, '请先在「设置 → 账号与赛季」中选择国际服赛季后再进行本服核价')
  assert.equal(captured.length, 0, 'valuable-bases:open-base-trade 未选赛季不应触发自动上报')

  const checkBaseNoLeague = await handlers.get('valuable-bases:check-base-price')({}, { entry: validBaseEntry, league: '' })
  assert.equal(checkBaseNoLeague.success, false)
  assert.equal(checkBaseNoLeague.error.code, CHAOS_ERROR_CODES.NO_LEAGUE)
  assert.equal(captured.length, 0)

  // 批量核价遇 NO_LEAGUE 应立即短路中止队列（不继续循环后续项）
  vbService.pricer.getCatalog = () => ({
    stats: [{
      ids: { explicit: 'explicit.stat_3299347043' },
      label: '+# to maximum Life',
      matchers: ['+# to maximum Life']
    }]
  })
  const batchItems = [
    {
      combo: { id: 'combo-1', title: 'Combo 1', baseNameEn: 'Twilight Regalia', minItemLevel: 86 },
      resolvedTargets: [{ effectKey: '+# to maximum Life', enEffectKey: '+# to maximum Life', minValue: 80 }],
      itemClass: 'Body Armours'
    },
    {
      combo: { id: 'combo-2', title: 'Combo 2', baseNameEn: 'Twilight Regalia', minItemLevel: 86 },
      resolvedTargets: [{ effectKey: '+# to maximum Life', enEffectKey: '+# to maximum Life', minValue: 80 }],
      itemClass: 'Body Armours'
    }
  ]
  const batchRes = await handlers.get('valuable-bases:batch-check-alt-combos')({}, { items: batchItems, league: '' })
  assert.equal(batchRes.success, true)
  assert.equal(batchRes.data.completed, 1, '批量核价遇 NO_LEAGUE 应在首项即中止')
  assert.equal(batchRes.data.errors['combo-1']?.code, CHAOS_ERROR_CODES.NO_LEAGUE)
  assert.equal(batchRes.data.errors['combo-2'], undefined)

  // 真正非法参数（缺少底材查询对象 / 跨服 realm）仍返回 INVALID_REQUEST 并正常触发上报
  const invalidBaseRes = await handlers.get('valuable-bases:open-base-trade')({}, { entry: null, league: 'Standard' })
  assert.equal(invalidBaseRes.success, false)
  assert.equal(invalidBaseRes.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'stash_trade')
  assert.equal(captured[0].errorCode, 'INVALID_REQUEST')
  assert.equal(captured[0].stage, 'ipc:valuable-bases:open-base-trade')
  assert.throws(
    () => vbService.pricer.resolveLeagueAndAccount({ realm: 'cn' }),
    (err) => err?.code === CHAOS_ERROR_CODES.INVALID_REQUEST
  )

  // 2) bossProfit: 国服未选赛季返回 NO_LEAGUE 且豁免；真正非法/不支持场景保持 INVALID_REQUEST
  const cnServer = getServer('cn')
  const bossService = new BossProfitService({
    server: cnServer,
    tradeClient: dummyTradeClient,
    auth: { server: cnServer, getStatus: () => ({ authenticated: true, accountName: 'CnExile', league: '' }) },
    getLeague: () => ''
  })
  fakeIpcMain.handle('boss-profit:check-market-prices', wrapChaosIpc((payload) => bossService.checkMarketPrices(payload)))
  const bossNoLeague = await handlers.get('boss-profit:check-market-prices')({}, { itemKeys: ['exact:divine-orb'], league: '' })
  assert.equal(bossNoLeague.success, false)
  assert.equal(bossNoLeague.error.code, CHAOS_ERROR_CODES.NO_LEAGUE)
  assert.match(bossNoLeague.error.message, /选择国服赛季/)
  assert.equal(captured.length, 1)

  const bossNoClient = new BossProfitService({
    server: cnServer,
    tradeClient: null,
    auth: { server: cnServer, getStatus: () => ({ authenticated: true, accountName: 'CnExile', league: 'S31赛季' }) },
    getLeague: () => 'S31赛季'
  })
  fakeIpcMain.handle('boss-profit:check-market-prices-invalid', wrapChaosIpc((payload) => bossNoClient.checkMarketPrices(payload)))
  const bossInvalid = await handlers.get('boss-profit:check-market-prices-invalid')({}, { itemKeys: ['exact:divine-orb'], league: 'S31赛季' })
  assert.equal(bossInvalid.success, false)
  assert.equal(bossInvalid.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'boss_profit')
  assert.equal(captured[1].errorCode, 'INVALID_REQUEST')

  // 3) beastMarket: checkBeastPrice / batchCheckBeasts / openBeastTrade 未选赛季返回 NO_LEAGUE 且豁免；未知野兽保持 INVALID_REQUEST
  const beastService = new BeastMarketService({
    server: cnServer,
    tradeClient: dummyTradeClient,
    auth: { server: cnServer, getStatus: () => ({ authenticated: true, accountName: 'CnExile', league: '' }) },
    getLeague: () => ''
  })
  fakeIpcMain.handle('beast-market:check-price', wrapChaosIpc((payload) => beastService.checkBeastPrice(payload)))
  fakeIpcMain.handle('beast-market:batch-check', wrapChaosIpc((payload) => beastService.batchCheckBeasts(payload)))
  fakeIpcMain.handle('beast-market:open-trade', wrapChaosIpc((payload) => beastService.openBeastTrade(payload)))

  for (const [channel, payload] of [
    ['beast-market:check-price', { beastId: 'Black_Mórrigan', league: '' }],
    ['beast-market:batch-check', { beastIds: ['Black_Mórrigan'], league: '' }],
    ['beast-market:open-trade', { beastId: 'Black_Mórrigan', league: '' }]
  ]) {
    const res = await handlers.get(channel)({}, payload)
    assert.equal(res.success, false)
    assert.equal(res.error.code, CHAOS_ERROR_CODES.NO_LEAGUE, `${channel} 未选赛季应返回 NO_LEAGUE`)
    assert.match(res.error.message, /选择国服赛季/)
  }
  assert.equal(captured.length, 2)

  const beastInvalid = await handlers.get('beast-market:check-price')({}, { beastId: 'no-such-beast', league: 'Standard' })
  assert.equal(beastInvalid.success, false)
  assert.equal(beastInvalid.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(captured.length, 3)
  assert.equal(captured[2].moduleKey, 'bestiary')
  assert.equal(captured[2].errorCode, 'INVALID_REQUEST')

  // 4) stashValuation: scan / fetchSellComparison / queryItemMarketPrice / listTabs / priceProvider 经 serializeChaosError 后均保留 NO_LEAGUE 且豁免
  const valClient = new StashValuationClient({
    server: intlServer,
    session: {},
    getAuthStatus: () => ({ authenticated: true, accountName: 'IntlExile' })
  })
  const ninjaProvider = new PoeNinjaPriceProvider({ cacheDir: '', fetchImpl: async () => { throw new Error('unexpected') } })
  const svService = new StashValuationService({
    server: intlServer,
    stashClient: valClient,
    priceProvider: ninjaProvider,
    tradeClient: dummyTradeClient,
    auth: { server: intlServer, getStatus: () => ({ authenticated: true, accountName: 'IntlExile', league: '' }) }
  })
  fakeIpcMain.handle('stash-valuation:scan', wrapChaosIpc((payload) => svService.scan(payload)))
  fakeIpcMain.handle('stash-valuation:fetch-sell-comparison', wrapChaosIpc((payload) => svService.fetchSellComparison(payload)))
  fakeIpcMain.handle('stash-valuation:query-item-market-price', wrapChaosIpc((payload) => svService.queryItemMarketPrice(payload)))
  fakeIpcMain.handle('stash-valuation:list-tabs', wrapChaosIpc((payload) => svService.listTabs(payload)))
  fakeIpcMain.handle('stash-valuation:refresh-prices', wrapChaosIpc((payload) => svService.refreshPrices(payload)))

  for (const [channel, payload] of [
    ['stash-valuation:scan', { league: '' }],
    ['stash-valuation:fetch-sell-comparison', { league: '' }],
    ['stash-valuation:query-item-market-price', { league: '', valuationKey: 'unique:headhunter' }],
    ['stash-valuation:list-tabs', { league: '' }],
    ['stash-valuation:refresh-prices', { league: '' }]
  ]) {
    const res = await handlers.get(channel)({}, payload)
    assert.equal(res.success, false)
    assert.equal(res.error.code, CHAOS_ERROR_CODES.NO_LEAGUE, `${channel} 未选赛季经 IPC 序列化后必须保持 NO_LEAGUE`)
  }
  await assert.rejects(
    () => ninjaProvider.fetchExchangePairQuotes({ league: '' }),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  await assert.rejects(
    () => valClient.fetchTabs('', ['t1']),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  assert.equal(captured.length, 3, 'stashValuation 各接口未选赛季不应触发上报')

  const svInvalid = await handlers.get('stash-valuation:query-item-market-price')({}, null)
  assert.equal(svInvalid.success, false)
  assert.equal(svInvalid.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(captured.length, 4)
  assert.equal(captured[3].errorCode, 'INVALID_REQUEST')

  // 5) chaosRecipe & priceCheck: 未选赛季返回 NO_LEAGUE；超长赛季名等真正非法参数仍返回 INVALID_REQUEST
  const chaosStash = new PoeCnStashClient({
    server: intlServer,
    session: {},
    getAuthStatus: () => ({ authenticated: true, accountName: 'IntlExile' })
  })
  await assert.rejects(
    () => chaosStash.listTabs(''),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE && err.message === '请选择国际服赛季'
  )

  const tradeClient = new PoeCnTradeClient({ session: {}, server: intlServer })
  await assert.rejects(
    () => tradeClient.search('', {}),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  await assert.rejects(
    () => tradeClient.exchange('', {}),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  await assert.rejects(
    () => tradeClient.search('x'.repeat(81), {}),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.INVALID_REQUEST
  )
  await assert.rejects(
    () => tradeClient.exchange('x'.repeat(81), {}),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.INVALID_REQUEST
  )

  const pcService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'IntlExile', league: '' }), expire: async () => {}, registerCacheClearer() {} },
    client: dummyTradeClient
  })
  pcService.updateRuntime({ enabled: true, league: '' })
  await assert.rejects(
    () => pcService.quoteSingleItemHeadless({ text: 'Item Class: Rings\nRarity: Rare\nTest\nIron Ring', league: '' }),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  await assert.rejects(
    () => pcService.sampleLeagueDcRate({ league: '' }),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )
  await assert.rejects(
    () => pcService.check({ text: 'Item Class: Rings\nRarity: Rare\nTest\nIron Ring', league: '' }),
    (err) => err instanceof ChaosRecipeError && err.code === CHAOS_ERROR_CODES.NO_LEAGUE
  )

  // 6) 前端配置引导与查价失败分类契约：NO_LEAGUE 精准映射至 account.league 与 league_missing，且渲染端豁免上报
  const priceCheckIssues = configurationIssuesFromFailure({
    moduleId: 'price-check',
    actionId: 'capture',
    failureCode: 'NO_LEAGUE',
    message: '请选择国际服赛季'
  })
  assert.equal(priceCheckIssues.length, 1)
  assert.equal(priceCheckIssues[0].id, 'account.league')

  const shopIssues = configurationIssuesFromFailure({
    moduleId: 'shop',
    actionId: 'start',
    failureCode: 'NO_LEAGUE',
    message: '请选择国服赛季'
  })
  assert.equal(shopIssues.length, 1)
  assert.equal(shopIssues[0].id, 'account.league')

  assert.deepEqual(
    classifyPriceCheckFailure({ code: 'NO_LEAGUE', message: '任意未选赛季提示' }),
    { stage: 'precondition', reason: 'league_missing' }
  )
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'stash_trade', errorCode: 'NO_LEAGUE', message: '请先选择国际服赛季' }), null)
})

test('Item 728：combat-*mechanic* 通道准确归类 mechanics_roll，RapidOCR 预热/启动超时透传 OCR_INIT_TIMEOUT 且绝不双重上报', async () => {
  // 1) IPC 通道模块归类核查：玩法洗词相关通道归 mechanics_roll，喝药/循环/回城仍归 flask
  for (const ch of [
    'combat-prewarm-mechanic-roller',
    'combat-mechanic-roll-start',
    'combat-mechanic-roll-stop',
    'combat-mechanic-roll-status',
    'combat-mechanic-roll-shutdown',
    'combat-mechanic-roll-sync-runtime',
    'combat-mechanic-feedback-ready',
    'combat-mechanic-feedback-frame'
  ]) {
    assert.equal(resolveModuleKeyForIpcChannel(ch), 'mechanics_roll', `${ch} 应归类为 mechanics_roll`)
  }
  for (const ch of [
    'combat-start-potion',
    'combat-stop-potion',
    'combat-start-loop',
    'combat-execute-portal',
    'combat-sample-pixel'
  ]) {
    assert.equal(resolveModuleKeyForIpcChannel(ch), 'flask', `${ch} 仍应归类为 flask`)
  }

  // 2) 端到端验证：后台 prewarm 超时仅上报 1 次 mechanics_roll / OCR_INIT_TIMEOUT，不重复上报 IPC_FAILED
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const makeHangingChild = (pid) => {
    const child = new EventEmitter()
    child.pid = pid
    child.killed = false
    child.exitCode = null
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = { destroyed: false, write() {} }
    child.kill = () => {
      if (child.killed) return
      child.killed = true
      child.exitCode = 1
      queueMicrotask(() => child.emit('close', 1))
    }
    return child
  }

  let pidSeed = 91000
  let scriptAvailable = true
  const cfg = createDefaultMechanicRollerConfig('zh')
  cfg.enabled = true
  const mgr = new MapMechanicRollerManager({
    platform: 'win32',
    elevatedAutomation: () => null,
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:/fake/python.exe' }) },
    resolveScriptPath: () => {
      if (!scriptAvailable) throw new Error('玩法洗词脚本不存在')
      return 'fake_mechanic.py'
    },
    spawnWorker: () => makeHangingChild(++pidSeed),
    stopProcess: async child => { child.kill(); return true },
    workerReadyTimeoutMs: 25,
    prewarmReadyTimeoutMs: 35,
    onStatus: payload => {
      if (payload?.event === 'error') {
        void fakeReporter.recordRuntimeError({
          moduleKey: 'mechanics_roll',
          errorCode: payload?.errorCode || payload?.stopCode || 'SCRIPT_ERROR',
          message: payload?.error || payload?.reason || payload?.stopReason || '玩法洗词脚本异常停机',
          stage: 'mechanic_roller_script'
        })
      }
    }
  })

  fakeIpcMain.handle('combat-prewarm-mechanic-roller', async (_event, options = {}) => mgr.prewarm(options))
  fakeIpcMain.handle('combat-mechanic-roll-start', async (_event, payload = {}) => mgr.start(payload))

  try {
    mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

    // 2a) 后台预热超时 -> 仅上报 1 次 mechanics_roll / OCR_INIT_TIMEOUT（stage: mechanic_roller_script）
    const prewarmRes = await handlers.get('combat-prewarm-mechanic-roller')({}, { primeOverlay: false, prewarmWorker: true })
    assert.equal(prewarmRes.success, false)
    assert.equal(prewarmRes.prewarmed, false)
    assert.equal(prewarmRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(prewarmRes.errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(prewarmRes.telemetryReported, true)
    assert.equal(captured.length, 1, '同一次后台预热超时绝不能双重上报')
    assert.equal(captured[0].moduleKey, 'mechanics_roll')
    assert.equal(captured[0].errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(captured[0].stage, 'mechanic_roller_script')

    // 2b) 用户主动按热键冷启动超时 -> 同样仅上报 1 次 mechanics_roll / OCR_INIT_TIMEOUT，不双重上报
    const startRes = await handlers.get('combat-mechanic-roll-start')({}, { config: cfg, preset: cfg.presets[0], triggerSource: 'hotkey' })
    assert.equal(startRes.success, false)
    assert.equal(startRes.code, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(startRes.telemetryReported, true)
    assert.equal(captured.length, 2, '同一次 start() 冷启动超时绝不能双重上报')
    assert.equal(captured[1].moduleKey, 'mechanics_roll')
    assert.equal(captured[1].errorCode, 'OCR_INIT_TIMEOUT')
    assert.equal(captured[1].stage, 'mechanic_roller_script')

    // 2c) 早期未经过 onStatus 的真实故障（脚本不存在）-> 经 ipc:combat-prewarm-mechanic-roller 兜底上报 1 次且正确归类 mechanics_roll
    scriptAvailable = false
    const missingScriptRes = await handlers.get('combat-prewarm-mechanic-roller')({}, { primeOverlay: false, prewarmWorker: true })
    assert.equal(missingScriptRes.success, false)
    assert.equal(missingScriptRes.telemetryReported, undefined)
    assert.equal(captured.length, 3, '未走 onStatus 的真实异常不应漏报')
    assert.equal(captured[2].moduleKey, 'mechanics_roll')
    assert.equal(captured[2].stage, 'ipc:combat-prewarm-mechanic-roller')
    assert.match(captured[2].message, /玩法洗词脚本不存在/)
  } finally {
    await mgr.cleanup()
  }
})

test('Item 731：国际服汉化 appmanifest ENOENT 修复与 6 类预期前置状态遥测去噪（真实 LOCALIZATION_FAILED / MARKET_UNAVAILABLE / ENOENT 仍正常上报）', async (t) => {
  const root = await makeTempDir('poe-item731-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  // 1) 模拟 ipc:localization:apply（复刻 registerLocalizationHandlers 的错误包装逻辑）
  const storageRoot = path.join(root, 'loc-storage')
  fs.mkdirSync(storageRoot, { recursive: true })
  let helperFailure = null
  const locService = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: () => null, activate: () => {} },
    helper: {
      available: () => true,
      run: async () => {
        if (helperFailure) throw helperFailure
        return { applied: false }
      }
    },
    discover: async () => [],
    verifyInstalled: () => ({ ready: false, reason: 'none' })
  })

  fakeIpcMain.handle('localization:apply', async (_event, input) => {
    try {
      locService.requireInternational()
      const data = await locService.apply(input)
      return { success: true, data }
    } catch (error) {
      return {
        success: false,
        error: {
          code: error.code || 'LOCALIZATION_FAILED',
          message: error.message,
          ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {})
        }
      }
    }
  })

  // 1a) 无 appmanifest_238960.acf 的 Steam 目录 -> 返回 CONFIGURATION_REQUIRED，不抛裸 ENOENT，不触发上报
  const missingManifestDir = path.join(root, 'Steam', 'steamapps', 'common', 'Path of Exile')
  fs.mkdirSync(path.join(missingManifestDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(missingManifestDir, 'Bundles2', '_.index.bin'), 'index')
  fs.writeFileSync(path.join(missingManifestDir, 'PathOfExileSteam.exe'), 'exe')
  const missingManifestRes = await handlers.get('localization:apply')({}, { clientKind: 'steam', gameDirectory: missingManifestDir, mode: 'traditional' })
  assert.equal(missingManifestRes.success, false)
  assert.equal(missingManifestRes.error.code, 'CONFIGURATION_REQUIRED')
  assert.equal(missingManifestRes.error.reasonCode, 'steam_manifest_missing')
  assert.doesNotMatch(missingManifestRes.error.message, /ENOENT/)
  assert.equal(captured.length, 0)

  // 1b) 所选空目录 -> 未找到有效国际服目录 -> CONFIGURATION_REQUIRED，不触发上报
  const emptyDir = path.join(root, 'empty-dir')
  fs.mkdirSync(emptyDir, { recursive: true })
  const emptyDirRes = await handlers.get('localization:apply')({}, { clientKind: 'steam', gameDirectory: emptyDir, mode: 'traditional' })
  assert.equal(emptyDirRes.success, false)
  assert.equal(emptyDirRes.error.code, 'CONFIGURATION_REQUIRED')
  assert.match(emptyDirRes.error.message, /未在所选目录找到有效的/)
  assert.equal(captured.length, 0)

  // 1c) 自动探测未检测到 Steam 游戏目录 -> CONFIGURATION_REQUIRED，不触发上报
  const notFoundRes = await handlers.get('localization:apply')({}, { clientKind: 'steam', gameDirectory: '', mode: 'traditional' })
  assert.equal(notFoundRes.success, false)
  assert.equal(notFoundRes.error.code, 'CONFIGURATION_REQUIRED')
  assert.match(notFoundRes.error.message, /未检测到 Steam 版国际服游戏/)
  assert.equal(captured.length, 0)

  // 2) 市集翻译：未先完成汉化 -> 拆分为 CONFIGURATION_REQUIRED 且豁免；真实市集组件故障保持 MARKET_UNAVAILABLE 正常上报
  const mainFrame = {}
  const owner = { webContents: { mainFrame, isDestroyed: () => false, send() {} }, isDestroyed: () => false }
  const marketStorage = path.join(root, 'market-storage')
  fs.mkdirSync(marketStorage, { recursive: true })
  const marketService = new MarketLocalizationService({
    executable: path.join(root, 'missing-helper.exe'),
    catalogPath: path.join(root, 'missing-catalog.json'),
    storageRoot: marketStorage,
    localization: { getStatus: () => ({ busy: false, closing: false, clientKind: 'steam', mode: null, mappingState: 'none', gameDirectory: '' }) },
    serverId: 'international',
    platform: 'win32',
    processProbe: async () => []
  })
  t.after(() => marketService.shutdown())
  registerMarketLocalizationHandlers(marketService, () => owner, fakeIpcMain)

  const marketPreconditionRes = await handlers.get('localization:market-enable')({ sender: owner.webContents, senderFrame: mainFrame })
  assert.equal(marketPreconditionRes.success, false)
  assert.equal(marketPreconditionRes.error.code, 'CONFIGURATION_REQUIRED')
  assert.match(marketPreconditionRes.error.message, /请先完成简体或繁体游戏汉化/)
  assert.equal(captured.length, 0)

  // 已完成汉化但市集运行组件缺失（真实故障）-> 仍为 MARKET_UNAVAILABLE 且正常上报
  const validSteamDir = path.join(root, 'ValidSteam', 'steamapps', 'common', 'Path of Exile')
  fs.mkdirSync(path.join(validSteamDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(validSteamDir, 'Bundles2', '_.index.bin'), 'index')
  fs.writeFileSync(path.join(validSteamDir, 'PathOfExileSteam.exe'), 'exe')
  fs.writeFileSync(
    path.join(root, 'ValidSteam', 'steamapps', 'appmanifest_238960.acf'),
    '"AppState" { "appid" "238960" "installdir" "Path of Exile" "buildid" "12345" "StateFlags" "4" }'
  )
  marketService.localization = {
    getStatus: () => ({ busy: false, closing: false, clientKind: 'steam', mode: 'simplified', mappingState: 'active', gameDirectory: validSteamDir })
  }
  const marketRealFailRes = await handlers.get('localization:market-enable')({ sender: owner.webContents, senderFrame: mainFrame })
  assert.equal(marketRealFailRes.success, false)
  assert.equal(marketRealFailRes.error.code, 'MARKET_UNAVAILABLE')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'localization')
  assert.equal(captured[0].errorCode, 'MARKET_UNAVAILABLE')
  assert.equal(captured[0].stage, 'ipc:localization:market-enable')

  // 3) 4 类预期用户状态/前置码（GUIDE_OVERLAY_UNAVAILABLE / POE2_UNSUPPORTED / AI_NOT_CONFIGURED / BUILD_NOT_LOADED）在主进程与渲染端均豁免
  for (const code of [
    'GUIDE_OVERLAY_UNAVAILABLE',
    'POE2_UNSUPPORTED',
    'AI_NOT_CONFIGURED',
    'BUILD_NOT_LOADED'
  ]) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: '预期前置拦截' }), true, `主进程应豁免 ${code}`)
    assert.equal(extractRuntimeErrorPayload({ moduleKey: 'other', errorCode: code, message: '预期前置拦截' }), null, `渲染端应豁免 ${code}`)
  }

  fakeIpcMain.handle('configuration-guide:return-to-overlay', async () => ({
    success: false,
    error: { code: 'GUIDE_OVERLAY_UNAVAILABLE', message: '制作浮窗已关闭' }
  }))
  fakeIpcMain.handle('capture-bag-templates-auto', async () => ({
    success: false,
    code: 'POE2_UNSUPPORTED',
    error: '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》'
  }))
  fakeIpcMain.handle('pob-advisor:ai-ask', async (_e, mode) => (
    mode === 'no-key'
      ? { success: false, error: { code: 'AI_NOT_CONFIGURED', message: '请先在 AI 解读设置中启用并填入你的 API Key' } }
      : { success: false, error: { code: 'BUILD_NOT_LOADED', message: '请先分析角色构筑后再使用 AI 解读' } }
  ))
  await handlers.get('configuration-guide:return-to-overlay')({})
  await handlers.get('capture-bag-templates-auto')({})
  await handlers.get('pob-advisor:ai-ask')({}, 'no-key')
  await handlers.get('pob-advisor:ai-ask')({}, 'no-build')
  assert.equal(captured.length, 1, '4 类预期用户状态/前置拦截绝不应触发运行期报错上报')

  // 4) 反向守卫：真实 LOCALIZATION_FAILED 与普通 ENOENT 绝不能被豁免，必须照常上报
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'LOCALIZATION_FAILED', message: '写包失败' }), false)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'MARKET_UNAVAILABLE', message: '市集组件崩溃' }), false)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'ENOENT', message: 'ENOENT: no such file or directory, open data.bin' }), false)
  assert.ok(extractRuntimeErrorPayload({ moduleKey: 'localization', errorCode: 'LOCALIZATION_FAILED', message: '写包失败' }))
  assert.ok(extractRuntimeErrorPayload({ moduleKey: 'localization', errorCode: 'MARKET_UNAVAILABLE', message: '市集组件崩溃' }))
  assert.ok(extractRuntimeErrorPayload({ moduleKey: 'other', errorCode: 'ENOENT', message: 'ENOENT: missing asset' }))

  // 4a) 真实 LOCALIZATION_FAILED（helper 写包/执行失败）通过 localization:apply 正常上报
  locService.assertWritable = async (dir) => inspectGameClient(dir)
  helperFailure = Object.assign(new Error('写入 Bundles2 索引失败：权限被拒绝'), { code: 'LOCALIZATION_FAILED', reasonCode: 'access_denied' })
  const realLocFail = await handlers.get('localization:apply')({}, { clientKind: 'steam', gameDirectory: validSteamDir, mode: 'traditional' })
  assert.equal(realLocFail.success, false)
  assert.equal(realLocFail.error.code, 'LOCALIZATION_FAILED')
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'localization')
  assert.equal(captured[1].errorCode, 'LOCALIZATION_FAILED')
  assert.equal(captured[1].stage, 'ipc:localization:apply')

  // 4b) 普通 ENOENT 文件损坏/缺失异常通过 IPC 仍照常上报
  fakeIpcMain.handle('pob-advisor:load-corrupt-asset', async () => {
    throw Object.assign(new Error('ENOENT: no such file or directory, open C:\\game\\corrupt.dat'), { code: 'ENOENT' })
  })
  await assert.rejects(() => handlers.get('pob-advisor:load-corrupt-asset')({}), /ENOENT/)
  assert.equal(captured.length, 3)
  assert.equal(captured[2].moduleKey, 'pob')
  assert.equal(captured[2].errorCode, 'ENOENT')
  assert.equal(captured[2].stage, 'ipc:pob-advisor:load-corrupt-asset')
})

test('Item 733：连字符错误码统一归一化、可纠偏启动配置豁免遥测、IPC failureCode 透传且杜绝 stash-tab 双重上报', async () => {
  // 1) 连字符 kebab-case 码统一转为 UPPER_SNAKE_CASE，不再绕过 IGNORED_RUNTIME_ERROR_CODES
  assert.equal(normalizeErrorCode('target-not-found'), 'TARGET_NOT_FOUND')
  assert.equal(normalizeErrorCode('game-not-foreground'), 'GAME_NOT_FOREGROUND')
  assert.equal(normalizeErrorCode('ocr-failed'), 'OCR_FAILED')
  assert.equal(
    shouldIgnoreRuntimeError({ errorCode: 'game-not-foreground', message: '游戏不在前台，已停止仓库页选择' }),
    true,
    '带连字符的 game-not-foreground 必须命中 GAME_NOT_FOREGROUND 豁免'
  )

  // 2) 携带 configurationIssueId 的 IPC 失败返回值属于可纠偏配置引导，绝不以 IPC_FAILED 误报遥测
  assert.equal(
    shouldIgnoreRuntimeError({
      errorCode: 'CURRENCY_NOT_FOUND',
      message: '无法复制知识卷轴位置的物品信息',
      result: {
        success: false,
        error: '无法复制知识卷轴位置的物品信息',
        failureCode: 'CURRENCY_NOT_FOUND',
        configurationIssueId: 'currency.wisdom'
      }
    }),
    true
  )

  // 3) stash-tab.currency 配置引导映射可正确生成可纠偏 issue
  const stashIssues = configurationIssuesFromFailure({
    moduleId: 'map',
    actionId: 'start',
    failureCode: 'target-not-found',
    configurationIssueId: 'stash-tab.currency',
    message: '未找到通货仓库页；请确认已返回根目录且名称映射正确'
  })
  assert.equal(stashIssues.length, 1)
  assert.equal(stashIssues[0].id, 'stash-tab.currency')
  assert.equal(stashIssues[0].editorId, 'stash-tab.currency')

  // 4) installIpcErrorDiagnostics 对 generate-and-execute-script 启动失败的过滤、failureCode 透传与去重验证
  const handlers = new Map()
  const fakeIpcMain = { handle(channel, fn) { handlers.set(channel, fn) } }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  fakeIpcMain.handle('generate-and-execute-script', async (_event, config) => {
    if (config.case === 'wisdom-preflight') {
      return {
        success: false,
        error: '无法复制知识卷轴位置的物品信息',
        errorCode: 'CURRENCY_NOT_FOUND',
        failureCode: 'CURRENCY_NOT_FOUND',
        configurationIssueId: 'currency.wisdom'
      }
    }
    if (config.case === 'stash-not-found') {
      return {
        success: false,
        error: '未找到通货仓库页；请确认已返回根目录且名称映射正确',
        errorCode: 'target-not-found',
        failureCode: 'target-not-found',
        configurationIssueId: 'stash-tab.currency'
      }
    }
    if (config.case === 'stash-ocr-failed-reported') {
      await fakeReporter.recordRuntimeError({
        moduleKey: 'map_roll',
        errorCode: 'ocr-failed',
        message: '仓库页文字识别失败',
        stage: 'stash-tab-selection-failed'
      })
      return {
        success: false,
        error: '仓库页文字识别失败',
        errorCode: 'ocr-failed',
        failureCode: 'ocr-failed',
        telemetryReported: true
      }
    }
    return {
      success: false,
      error: '未知启动异常',
      failureCode: 'CUSTOM_LAUNCH_ERROR'
    }
  })

  const invoke = handlers.get('generate-and-execute-script')
  await invoke({}, { mode: 'map', case: 'wisdom-preflight' })
  await invoke({}, { mode: 'map', case: 'stash-not-found' })
  assert.equal(captured.length, 0, '可纠偏的通货预检与仓库页未找到失败不得作为 IPC_FAILED 误报')

  await invoke({}, { mode: 'map', case: 'stash-ocr-failed-reported' })
  assert.equal(captured.length, 1, '已通过事件路径上报的真实 OCR 失败，IPC 返回带 telemetryReported=true 时绝不二次重复上报')
  assert.equal(captured[0].stage, 'stash-tab-selection-failed')

  await invoke({}, { mode: 'map', case: 'unknown-failure-code-only' })
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'map_roll')
  assert.equal(captured[1].errorCode, 'CUSTOM_LAUNCH_ERROR', 'observeResult 应读取 failureCode 而非退化为泛化 IPC_FAILED')

  // 5) 源码守卫：确认 electron/modules/ipc/python.js 启动失败返回体透传 failureCode 至 errorCode 并附带 telemetryReported
  const pythonIpcSource = fs.readFileSync(
    new URL('../electron/modules/ipc/python.js', import.meta.url),
    'utf8'
  )
  assert.match(pythonIpcSource, /const resolvedStartupErrorCode = runtimeErrorCode \|\| abnormalFailureFields\.failureCode \|\| ''/)
  assert.match(pythonIpcSource, /\.\.\.\(runtimeErrorReported \? \{ telemetryReported: true \} : \{\}\)/)
})

test('price-check-catalog-retry 网络超时仅上报 1 次，绝不在 catalog 与 ipc:price-check-catalog-retry 重复双报', async () => {
  const ipcSource = fs.readFileSync(
    new URL('../electron/modules/ipc/priceCheck.js', import.meta.url),
    'utf8'
  )

  const mountPriceCheckIpc = (service, reporter) => {
    const handlers = new Map()
    const fakeIpcMain = {
      on() {},
      handle(channel, fn) {
        handlers.set(channel, fn)
      }
    }
    installIpcErrorDiagnostics(fakeIpcMain, () => reporter)
    const context = vm.createContext({
      BrowserWindow: { getAllWindows: () => [] },
      ipcMain: fakeIpcMain,
      CHAOS_ERROR_CODES,
      isExpectedHideoutTravelError: () => false,
      serializeChaosError,
      PRICE_CHECK_OVERLAY_CLOSE_REASONS: { USER_DISMISS: 'user-dismiss' },
      reportPriceCheckError: async () => ({ success: false })
    })
    vm.runInContext(
      ipcSource.replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '').replace('export function', 'function'),
      context
    )
    context.registerPriceCheckHandlers(service)
    return handlers
  }

  // 场景 1：真实 PriceCheckService + ErrorDiagnosticsReporter + installIpcErrorDiagnostics
  const reporter1 = new ErrorDiagnosticsReporter({
    appVersion: '2.13.0',
    runtimeMode: 'packaged',
    getServerMode: () => 'international',
    debounceMs: 60_000
  })
  const serviceWithDiag = new PriceCheckService({
    catalog: { items: [{ type: 'Divine Orb' }], stats: [], currencyLabels: {} },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalogRefresher: async () => { throw new Error('net::ERR_CONNECTION_TIMED_OUT') },
    errorDiagnostics: reporter1
  })
  const handlers1 = mountPriceCheckIpc(serviceWithDiag, reporter1)
  const retryResult1 = await handlers1.get('price-check-catalog-retry')({})
  // 等待异步 recordRuntimeError 完成入队
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(retryResult1.success, false)
  assert.equal(retryResult1.error.code, CHAOS_ERROR_CODES.NETWORK_ERROR)
  assert.equal(retryResult1.error.message, 'net::ERR_CONNECTION_TIMED_OUT')
  assert.equal(retryResult1.telemetryReported, true, 'service.recordFailure 已通过 errorDiagnostics 上报时，IPC 返回必须带 telemetryReported=true')
  assert.equal(reporter1.runtimeErrorPending.size, 1, '同一次 net::ERR_CONNECTION_TIMED_OUT 必须且只能上报 1 次')
  const [entry1] = [...reporter1.runtimeErrorPending.values()]
  assert.equal(entry1.item.moduleKey, 'price_check')
  assert.equal(entry1.item.stage, 'catalog')
  assert.equal(entry1.item.hitCount, 1)
  assert.equal(entry1.item.sampleMessage, 'net::ERR_CONNECTION_TIMED_OUT')
  reporter1.stop()

  // 场景 2：当 service 未注入 errorDiagnostics 时，外层 installIpcErrorDiagnostics 仍兜底准确上报 1 次（绝不漏报）
  const reporter2 = new ErrorDiagnosticsReporter({
    appVersion: '2.13.0',
    runtimeMode: 'packaged',
    getServerMode: () => 'international',
    debounceMs: 60_000
  })
  const serviceWithoutDiag = new PriceCheckService({
    catalog: { items: [{ type: 'Divine Orb' }], stats: [], currencyLabels: {} },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalogRefresher: async () => { throw new Error('net::ERR_CONNECTION_TIMED_OUT') }
  })
  const handlers2 = mountPriceCheckIpc(serviceWithoutDiag, reporter2)
  const retryResult2 = await handlers2.get('price-check-catalog-retry')({})
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(retryResult2.success, false)
  assert.equal(retryResult2.telemetryReported, undefined)
  assert.equal(reporter2.runtimeErrorPending.size, 1, 'service 未上报时外层 IPC 包装器必须兜底准确上报 1 次')
  const [entry2] = [...reporter2.runtimeErrorPending.values()]
  assert.equal(entry2.item.moduleKey, 'price_check')
  assert.equal(entry2.item.errorCode, 'NETWORK_ERROR')
  assert.equal(entry2.item.stage, 'ipc:price-check-catalog-retry')
  assert.equal(entry2.item.hitCount, 1)
  reporter2.stop()
})

test('PoB 导入遥测边界：用户输入校验与 PoE2 构筑豁免上报，真实服务端/HTML/解析器 XML_INVALID 保持上报', async () => {
  const { resolveBuildCodeOrLink } = await import('../electron/modules/pobAdvisor/buildLinkImport.js')
  const { serializeAdvisorError } = await import('../electron/modules/pobAdvisor/runtime.js')
  const { deflateSync } = await import('node:zlib')

  // 1) INVALID_BUILD_INPUT 与 POE2_UNSUPPORTED 在主进程与渲染端均豁免；XML_INVALID 绝不豁免
  for (const code of ['INVALID_BUILD_INPUT', 'POE2_UNSUPPORTED', 'RATE_LIMITED']) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: '预期用户输入校验' }), true, `主进程应豁免 ${code}`)
    assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: code, message: '预期用户输入校验' }), null, `渲染端应豁免 ${code}`)
  }
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'XML_INVALID', message: 'pobb.in 未返回有效的 PoB 构筑码' }), false)
  assert.ok(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: 'XML_INVALID', message: 'pobb.in 未返回有效的 PoB 构筑码' }))

  // 2) 通过 installIpcErrorDiagnostics 模拟真实 pob-advisor:analyze IPC 调用
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener)
    }
  }
  const captured = []
  const fakeReporter = {
    recordRuntimeError(payload) {
      captured.push(payload)
      return Promise.resolve({ queued: true })
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  fakeIpcMain.handle('pob-advisor:analyze', async (_event, { code, fetchImpl }) => {
    try {
      const data = await resolveBuildCodeOrLink(code, { fetchImpl })
      return { success: true, data }
    } catch (error) {
      return { success: false, error: serializeAdvisorError(error) }
    }
  })

  const analyze = handlers.get('pob-advisor:analyze')
  const poe2Code = deflateSync(Buffer.from('<PathOfBuilding2><Build/></PathOfBuilding2>', 'utf8')).toString('base64')
  const nonPobCode = deflateSync(Buffer.from('<Unexpected/>', 'utf8')).toString('base64')

  // 用户粘贴无效构筑码 / 非角色 poe.ninja 页 / PoE2 构筑码与链接 -> 返回对应清晰错误但 0 上报
  const r1 = await analyze({}, { code: nonPobCode })
  const r2 = await analyze({}, { code: 'https://poe.ninja/poe1/builds/covens' })
  const r3 = await analyze({}, { code: poe2Code })
  const r4 = await analyze({}, { code: 'https://poe.ninja/poe2/builds/dawn/character/Acc-0001/Hero' })
  assert.equal(r1.error.code, 'INVALID_BUILD_INPUT')
  assert.equal(r2.error.code, 'INVALID_BUILD_INPUT')
  assert.equal(r3.error.code, 'POE2_UNSUPPORTED')
  assert.equal(r4.error.code, 'POE2_UNSUPPORTED')
  assert.equal(captured.length, 0, '用户输入校验错误与 PoE2 构筑不得上报运行期故障')

  // 合法 pobb.in 链接返回 HTML（站点改版/解析失败）-> XML_INVALID 照常上报
  const r5 = await analyze({}, {
    code: 'https://pobb.in/ValidId999',
    fetchImpl: async (url) => ({ ok: true, status: 200, url, text: async () => '<html><body>Unexpected</body></html>' })
  })
  assert.equal(r5.error.code, 'XML_INVALID')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'pob')
  assert.equal(captured[0].errorCode, 'XML_INVALID')
  assert.equal(captured[0].stage, 'ipc:pob-advisor:analyze')

  // 合法 pobb.in 链接返回 200 但无法解码为 PoB1（非 PoE2）-> XML_INVALID 照常上报
  const r6 = await analyze({}, {
    code: 'https://pobb.in/ValidId888',
    fetchImpl: async (url) => ({ ok: true, status: 200, url, text: async () => nonPobCode })
  })
  assert.equal(r6.error.code, 'XML_INVALID')
  assert.equal(captured.length, 2)
  assert.equal(captured[1].errorCode, 'XML_INVALID')

  // P1-2 遥测边界：pathofexile.com 返回真实 JSON forbidden（私密资料）-> INVALID_BUILD_INPUT 豁免；
  // 返回 Cloudflare HTML 403 或网关 HTML 404 -> XML_INVALID 照常上报，绝不吞掉
  const r7 = await analyze({}, {
    code: 'https://poe.ninja/poe1/builds/covens/character/PrivateGuy-1111/HiddenChar',
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ error: { code: 6, message: 'Forbidden' } })
    })
  })
  assert.equal(r7.error.code, 'INVALID_BUILD_INPUT')
  assert.equal(captured.length, 2, '真实 JSON 官网私密资料不得触发运行期报错上报')

  const r8 = await analyze({}, {
    code: 'https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove',
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      text: async () => '<!DOCTYPE html><html><title>Just a moment...</title></html>'
    })
  })
  assert.equal(r8.error.code, 'XML_INVALID')
  assert.equal(captured.length, 3, 'pathofexile.com Cloudflare HTML 403 必须保持 XML_INVALID 上报')
  assert.equal(captured[2].errorCode, 'XML_INVALID')

  const r9 = await analyze({}, {
    code: 'https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove',
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      text: async () => '<html><body>404 Not Found</body></html>'
    })
  })
  assert.equal(r9.error.code, 'XML_INVALID')
  assert.equal(captured.length, 4, 'pathofexile.com 网关 HTML 404 必须保持 XML_INVALID 上报')
  assert.equal(captured[3].errorCode, 'XML_INVALID')
})

test('Item 742：做装/洗图正常业务停机码与通货空槽前置码主进程/渲染端均豁免，真实剪贴板锁死与运行期故障保留上报', async () => {
  const expectedBusinessStopCodes = [
    'CURRENCY_DEPLETED',
    'CURRENCY_NOT_FOUND',
    'CURRENCY_TYPE_MISMATCH',
    'ESSENCE_NOT_FOUND',
    'ESSENCE_TYPE_MISMATCH',
    'CONFIGURATION_MISSING',
    'AFFIX_ITEM_LEVEL_INSUFFICIENT',
    'ITEM_LEGENDARY',
    'ITEM_CORRUPTED',
    'ITEM_UNMODIFIABLE',
    'ITEM_UNIDENTIFIED',
    'FRACTURED_ITEM_PREPARATION_UNSUPPORTED',
    'ELDRITCH_UNSUPPORTED_RARITY',
    'ELDRITCH_CORRUPTED',
    'ELDRITCH_UNMODIFIABLE',
    'ELDRITCH_UNSUPPORTED_BASE',
    'ELDRITCH_INFLUENCED',
    'BATCH_EMPTY',
    'BATCH_CONFIG_INVALID',
    'MAP_SELECTION_COUNT_INVALID',
    'MAP_NOT_FOUND_IN_INVENTORY'
  ]

  for (const code of expectedBusinessStopCodes) {
    assert.equal(
      shouldIgnoreRuntimeError({ errorCode: code, message: '正常业务停机或前置拦截' }),
      true,
      `主进程应豁免正常业务停机/前置码: ${code}`
    )
    assert.equal(
      extractRuntimeErrorPayload({ moduleKey: 'item_craft', errorCode: code, message: '正常业务停机或前置拦截' }),
      null,
      `渲染进程应豁免正常业务停机/前置码: ${code}`
    )
  }

  // 反向守卫：真实剪贴板锁死/写入为空/不可用、读取失败、OCR 失败、进程启动失败等绝不能被误吞
  const realFaultCodes = [
    'CLIPBOARD_LOCKED',
    'CLIPBOARD_COPY_FAILED',
    'CLIPBOARD_UNAVAILABLE',
    'ITEM_READ_FAILED',
    'MAP_REREAD_FAILED',
    'ACTION_RETRY_LIMIT_EXCEEDED',
    'CRAFT_ITEM_UNCHANGED',
    'OCR_FAILED',
    'PROCESS_START_FAILED',
    'SCRIPT_ERROR',
    'PYTHON_RUNTIME_MISSING'
  ]

  for (const code of realFaultCodes) {
    assert.equal(
      shouldIgnoreRuntimeError({ errorCode: code, message: '真实运行期故障' }),
      false,
      `主进程绝不得误吞真实故障码: ${code}`
    )
    assert.ok(
      extractRuntimeErrorPayload({ moduleKey: 'item_craft', errorCode: code, message: '真实运行期故障' }),
      `渲染进程绝不得误吞真实故障码: ${code}`
    )
  }

  const reporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.1',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })

  try {
    const depletedRes = await reporter.recordRuntimeError({
      moduleKey: 'item_craft',
      errorCode: 'CURRENCY_DEPLETED',
      message: '改造石已用完，已自动停止制作',
      stage: 'crafting-runtime-stopped'
    })
    assert.equal(depletedRes.queued, false)
    assert.equal(depletedRes.reason, 'ignored')

    const emptySlotRes = await reporter.recordRuntimeError({
      moduleKey: 'item_craft',
      errorCode: 'CURRENCY_NOT_FOUND',
      message: '改造石位置未检测到物品（可能已用完或未切到通货仓库页）',
      stage: 'ipc:generate-and-execute-script'
    })
    assert.equal(emptySlotRes.queued, false)
    assert.equal(emptySlotRes.reason, 'ignored')

    const lockedRes = await reporter.recordRuntimeError({
      moduleKey: 'item_craft',
      errorCode: 'CLIPBOARD_LOCKED',
      message: '系统剪贴板持续被其他软件占用，无法验证改造石位置，请暂时关闭剪贴板同步/历史工具后重试',
      stage: 'currency-preflight-failed'
    })
    assert.equal(lockedRes.queued, true)
    assert.equal(reporter.runtimeErrorPending.size, 1)
    const [entry] = [...reporter.runtimeErrorPending.values()]
    assert.equal(entry.item.errorCode, 'CLIPBOARD_LOCKED')
    assert.equal(entry.item.stage, 'currency-preflight-failed')
  } finally {
    reporter.stop()
  }
})

test('POB_NOT_INSTALLED 预期前置态主进程/渲染端均豁免，pob-launcher 网络失败归类为 NETWORK_ERROR 且真实 PoB 故障保留上报', async (t) => {
  const { PobLauncherService } = await import('../electron/modules/pobLauncher/service.js')
  const { createElectronNetFetch } = await import('../electron/modules/pobLauncher/download.js')
  const { errorMessage, resolvePobLauncherErrorCode } = await import('../electron/modules/pobLauncher/errors.js')
  const { PobAdvisorService } = await import('../electron/modules/pobAdvisor/service.js')
  const { serializeAdvisorError } = await import('../electron/modules/pobAdvisor/runtime.js')

  const tempRoot = await makeTempDir('poe-pob-telemetry-')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  // 1) POB_NOT_INSTALLED 在主进程与渲染端均豁免
  const notInstalledMsg = '尚未检测到可用的本地 Path of Building，请先在「角色导出与启动」中安装或关联目录，或手动切换至在线 PoB 模式'
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'POB_NOT_INSTALLED', message: notInstalledMsg }), true)
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: 'POB_NOT_INSTALLED', message: notInstalledMsg }), null)

  // 反向守卫：真实 PoB 崩溃/超时/解析失败/网络故障绝不得被豁免
  for (const code of ['ENGINE_UNAVAILABLE', 'ENGINE_TIMEOUT', 'XML_INVALID', 'NETWORK_ERROR', 'POB_SERVICE_UNAVAILABLE']) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: '真实 PoB 故障' }), false, `主进程不得豁免 ${code}`)
    assert.ok(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: code, message: '真实 PoB 故障' }), `渲染端不得豁免 ${code}`)
  }

  // 2) 挂载真实 pob-launcher IPC 与 pob-advisor:analyze，经由 installIpcErrorDiagnostics 验证上报分类
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  // 2a) pob-advisor:analyze 在未安装本地 PoB 时抛出 POB_NOT_INSTALLED -> 返回清晰错误且 0 上报
  const advisorService = new PobAdvisorService({
    userData: path.join(tempRoot, 'advisor-ud'),
    runtime: {
      async inspectEnvironment() {
        return { pobInstalled: false, pobDir: '', pobVersion: '', pythonReady: true, ready: false, directory: '' }
      }
    }
  })
  fakeIpcMain.handle('pob-advisor:analyze', async (_event, input) => {
    try {
      const data = await advisorService.analyze(input)
      return { success: true, data }
    } catch (error) {
      return { success: false, error: serializeAdvisorError(error) }
    }
  })
  const analyzeRes = await handlers.get('pob-advisor:analyze')({}, { source: 'code', code: 'dummy' })
  assert.equal(analyzeRes.success, false)
  assert.equal(analyzeRes.error.code, 'POB_NOT_INSTALLED')
  assert.equal(analyzeRes.error.message, notInstalledMsg)
  assert.equal(captured.length, 0, 'POB_NOT_INSTALLED 预期前置态不得触发运行期报错上报')

  // 2b) 真实挂载 registerPobLauncherHandlers + PobLauncherService
  const launcherIpcSource = fs.readFileSync(
    new URL('../electron/modules/ipc/pobLauncher.js', import.meta.url),
    'utf8'
  ).replace(/^import .*$/gm, '').replace('export function', 'function')
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {}, isDestroyed: () => false, send() {} } }
  const trustedEvent = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame }

  let nextNetError = new Error('net::ERR_CONNECTION_RESET')
  const fakeNet = {
    request() {
      const req = new EventEmitter()
      req.setHeader = () => {}
      req.abort = () => {}
      req.end = () => {
        queueMicrotask(() => {
          if (nextNetError === 'aborted-closed') {
            const res = new EventEmitter()
            res.statusCode = 200
            req.emit('response', res)
            res.emit('aborted')
            return
          }
          req.emit('error', nextNetError)
        })
      }
      return req
    },
    async fetch() {
      throw nextNetError
    }
  }

  const installDir = path.join(tempRoot, 'pob-install-dir')
  await fsp.mkdir(installDir, { recursive: true })
  const launcherService = new PobLauncherService({
    userData: path.join(tempRoot, 'launcher-ud'),
    fetchImpl: createElectronNetFetch(fakeNet),
    running: async () => false,
    detectDefaultInstall: () => null
  })
  await launcherService.setDirectory(installDir)

  const vmContext = {
    errorMessage,
    resolvePobLauncherErrorCode,
    ipcMain: fakeIpcMain,
    dialog: { showOpenDialog: async () => ({ canceled: true }) }
  }
  vm.runInNewContext(`${launcherIpcSource}\nregisterPobLauncherHandlers`, vmContext)(launcherService, () => owner)

  // 未安装 PoB 时调用 pob-launcher:start / pob-launcher:update -> POB_NOT_INSTALLED 且 0 上报
  const startNoPob = await handlers.get('pob-launcher:start')(trustedEvent)
  assert.equal(startNoPob.success, false)
  assert.equal(startNoPob.code, 'POB_NOT_INSTALLED')
  assert.equal(startNoPob.errorCode, 'POB_NOT_INSTALLED')
  const updateNoPob = await handlers.get('pob-launcher:update')(trustedEvent)
  assert.equal(updateNoPob.success, false)
  assert.equal(updateNoPob.code, 'POB_NOT_INSTALLED')
  assert.equal(updateNoPob.errorCode, 'POB_NOT_INSTALLED')
  assert.equal(captured.length, 0, 'pobLauncher 未安装本地 PoB 前置拦截不得上报')

  // GitHub 版本查询遇 net::ERR_CONNECTION_RESET / net::ERR_CONNECTION_CLOSED / TimeoutError -> 归类为 NETWORK_ERROR（不再退化为 IPC_FAILED）
  const networkFailureCases = [
    ['net::ERR_CONNECTION_RESET', new Error('net::ERR_CONNECTION_RESET'), /连接被中断，net::ERR_CONNECTION_RESET/],
    ['net::ERR_CONNECTION_CLOSED', 'aborted-closed', /连接被中断，net::ERR_CONNECTION_CLOSED/],
    ['TimeoutError', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), /连接超时，TimeoutError/]
  ]
  for (const [label, errSpec, pattern] of networkFailureCases) {
    const beforeCount = captured.length
    nextNetError = errSpec
    const res = await handlers.get('pob-launcher:install')(trustedEvent)
    assert.equal(res.success, false, label)
    assert.equal(res.code, 'NETWORK_ERROR', `${label} 应返回结构化 NETWORK_ERROR`)
    assert.equal(res.errorCode, 'NETWORK_ERROR', `${label} 应返回 errorCode=NETWORK_ERROR`)
    assert.equal(typeof res.error, 'string', '必须保持 error 为可读字符串以兼容前端展示')
    assert.match(res.error, /^查询版本失败：无法连接海外下载源（GitHub）/, label)
    assert.match(res.error, pattern, label)
    assert.equal(captured.length, beforeCount + 1, `${label} 真实网络故障仍须正常上报`)
    assert.equal(captured.at(-1).moduleKey, 'pob')
    assert.equal(captured.at(-1).errorCode, 'NETWORK_ERROR')
    assert.equal(captured.at(-1).stage, 'ipc:pob-launcher:install')
    assert.match(captured.at(-1).message, pattern)
  }

  // 失败后调用 pob-launcher:state（preserveOutcome=true）同样保持 NETWORK_ERROR，不退化为 IPC_FAILED
  const stateAfterNetFail = await handlers.get('pob-launcher:state')(trustedEvent)
  assert.equal(stateAfterNetFail.success, false)
  assert.equal(stateAfterNetFail.code, 'NETWORK_ERROR')
  assert.equal(stateAfterNetFail.errorCode, 'NETWORK_ERROR')
  assert.equal(captured.at(-1).errorCode, 'NETWORK_ERROR')
  assert.equal(captured.at(-1).stage, 'ipc:pob-launcher:state')

  // 本机断网 net::ERR_INTERNET_DISCONNECTED -> 返回 NETWORK_ERROR 但仍由本机离线去噪过滤，不新增上报
  const countBeforeOffline = captured.length
  nextNetError = new Error('net::ERR_INTERNET_DISCONNECTED')
  const offlineInstall = await handlers.get('pob-launcher:install')(trustedEvent)
  assert.equal(offlineInstall.success, false)
  assert.equal(offlineInstall.code, 'NETWORK_ERROR')
  assert.match(offlineInstall.error, /net::ERR_INTERNET_DISCONNECTED/)
  assert.equal(captured.length, countBeforeOffline, '本机断网仍应被 isLocalOfflineNetworkError 过滤')

  // POB_ALREADY_RUNNING 属于用户未关闭 PoB 的预期前置拦截，主进程与渲染端均豁免上报
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'POB_ALREADY_RUNNING', message: '操作失败：请先关闭此目录中的 PoeCharm、PoB 和更新程序，再重试' }), true)
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: 'POB_ALREADY_RUNNING', message: '操作失败：请先关闭此目录中的 PoeCharm、PoB 和更新程序，再重试' }), null)
  const countBeforeRunning = captured.length
  launcherService.running = async () => true
  const runningInstall = await handlers.get('pob-launcher:install')(trustedEvent)
  assert.equal(runningInstall.success, false)
  assert.equal(runningInstall.code, 'POB_ALREADY_RUNNING')
  assert.equal(runningInstall.errorCode, 'POB_ALREADY_RUNNING')
  assert.equal(captured.length, countBeforeRunning, 'POB_ALREADY_RUNNING 预期前置态不得触发运行期报错上报')

  // POB_PROCESS_CHECK_FAILED 属于真实进程探测环境故障：须保留上报且携带结构化错误码，不再退化为 IPC_FAILED
  const countBeforeProbeFail = captured.length
  launcherService.running = async () => {
    throw Object.assign(new Error('无法检查 PoB 运行状态，请稍后重试', {
      cause: Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' })
    }), { code: 'POB_PROCESS_CHECK_FAILED' })
  }
  const probeFailInstall = await handlers.get('pob-launcher:install')(trustedEvent)
  assert.equal(probeFailInstall.success, false)
  assert.equal(probeFailInstall.code, 'POB_PROCESS_CHECK_FAILED')
  assert.equal(probeFailInstall.errorCode, 'POB_PROCESS_CHECK_FAILED')
  assert.equal(probeFailInstall.error, '操作失败：无法检查 PoB 运行状态，请稍后重试')
  assert.equal(captured.length, countBeforeProbeFail + 1, 'POB_PROCESS_CHECK_FAILED 真实故障仍须上报')
  assert.equal(captured.at(-1).moduleKey, 'pob')
  assert.equal(captured.at(-1).errorCode, 'POB_PROCESS_CHECK_FAILED')
  assert.equal(captured.at(-1).stage, 'ipc:pob-launcher:install')
})

test('poe-account-open-web 吞并 ERR_ABORTED (-3) 不报 NETWORK_ERROR，且 PRIVATE_PROFILE 双端遥测豁免（Item 756）', async () => {
  const { PoeCnAuthService } = await import('../electron/modules/chaosRecipe/auth.js')
  const { PobExportService } = await import('../electron/modules/pobExport/service.js')
  const { serializePobError } = await import('../electron/modules/pobExport/errors.js')

  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  // 1) 真实挂载 registerPoeCnAccountHandlers + PoeCnAuthService
  const accountIpcSource = fs.readFileSync(
    new URL('../electron/modules/ipc/poeCnAccount.js', import.meta.url),
    'utf8'
  ).replace(/^import .*$/gm, '').replace('export function', 'function')

  let loadBehavior = 'redirect-abort'
  class MockWebLoginWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.closeCalls = 0
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.getURL = () => ''
    }
    removeMenu() {}
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed }
    close() {
      if (this.destroyed) return
      this.closeCalls += 1
      this.destroyed = true
      this.emit('closed')
    }
    async loadURL(url) {
      if (loadBehavior === 'redirect-abort') {
        throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { code: 'ERR_ABORTED', errno: -3 })
      }
      if (loadBehavior === 'early-close-abort') {
        this.close()
        throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { code: 'ERR_ABORTED', errno: -3 })
      }
      if (loadBehavior === 'dns-fail') {
        throw Object.assign(new Error(`ERR_NAME_NOT_RESOLVED (-105) loading '${url}'`), { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 })
      }
    }
  }

  const fakeSession = {
    cookies: Object.assign(new EventEmitter(), {
      get: async () => [],
      set: async () => {},
      remove: async () => {}
    }),
    fetch: async () => new Response('{}', { status: 200 }),
    clearStorageData: async () => {},
    clearCache: async () => {}
  }
  const auth = new PoeCnAuthService({
    session: fakeSession,
    server: getServer('cn'),
    BrowserWindow: MockWebLoginWindow,
    webLoginDebounceMs: 0
  })
  const accountVmContext = {
    ipcMain: fakeIpcMain,
    CHAOS_ERROR_CODES,
    serializeChaosError
  }
  vm.runInNewContext(`${accountIpcSource}\nregisterPoeCnAccountHandlers`, accountVmContext)(
    { auth, listLeagues: async () => [], setLeague: () => {} },
    { getMainWindow: () => null }
  )

  // 1a) 302/SSO 重定向触发 ERR_ABORTED (-3)：IPC 返回 success: true，不关闭窗口，0 上报
  loadBehavior = 'redirect-abort'
  const redirectRes = await handlers.get('poe-account-open-web')({})
  assert.equal(redirectRes.success, true)
  assert.deepEqual(redirectRes.data, { opened: true, existing: false, aborted: true })
  assert.equal(auth.loginWindow.isDestroyed(), false)
  assert.equal(captured.length, 0, 'ERR_ABORTED (-3) 预期重定向不得上报 NETWORK_ERROR')
  auth.loginWindow.close()

  // 1b) 用户提前关窗触发 ERR_ABORTED (-3)：IPC 返回 success: true, opened=false，0 上报
  loadBehavior = 'early-close-abort'
  const earlyCloseRes = await handlers.get('poe-account-open-web')({})
  assert.equal(earlyCloseRes.success, true)
  assert.deepEqual(earlyCloseRes.data, { opened: false, existing: false, aborted: true })
  assert.equal(captured.length, 0, '早关窗引发的 ERR_ABORTED (-3) 不得上报 NETWORK_ERROR')

  // 1c) 真实 DNS 失败（ERR_NAME_NOT_RESOLVED）：必须返回失败并保留 NETWORK_ERROR 上报
  loadBehavior = 'dns-fail'
  const dnsFailRes = await handlers.get('poe-account-open-web')({})
  assert.equal(dnsFailRes.success, false)
  assert.equal(dnsFailRes.error.code, 'NETWORK_ERROR')
  assert.match(dnsFailRes.error.message, /ERR_NAME_NOT_RESOLVED/)
  assert.equal(captured.length, 1, '真实 DNS/连接失败仍须正常上报')
  assert.equal(captured[0].moduleKey, 'ipc_main')
  assert.equal(captured[0].errorCode, 'NETWORK_ERROR')
  assert.equal(captured[0].stage, 'ipc:poe-account-open-web')

  // 2) PRIVATE_PROFILE 主进程与渲染端双端豁免，真实 PoB 导出故障仍保留上报
  const privateMsg = '该账号不存在或角色资料未公开，请检查论坛 ID 和官网隐私设置'
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'PRIVATE_PROFILE', message: privateMsg }), true)
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: 'PRIVATE_PROFILE', message: privateMsg }), null)

  const pobExportIpcSource = fs.readFileSync(
    new URL('../electron/modules/ipc/pobExport.js', import.meta.url),
    'utf8'
  ).replace(/^import .*$/gm, '').replace('export function', 'function')

  let nextExportResponse = { error: { code: 6, message: 'Forbidden' } }
  const pobExportService = new PobExportService({
    session: fakeSession,
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'TestExile' }),
      subscribe: () => () => {},
      expire: async () => {}
    },
    request: async () => {
      if (nextExportResponse instanceof Error) throw nextExportResponse
      return nextExportResponse
    },
    server: getServer('cn')
  })
  const pobExportVmContext = {
    ipcMain: fakeIpcMain,
    serializePobError
  }
  vm.runInNewContext(`${pobExportIpcSource}\nregisterPobExportHandlers`, pobExportVmContext)(pobExportService)

  const countBeforePrivate = captured.length
  const privateRes = await handlers.get('pob-export-list-characters')({}, { source: 'other', forumId: 'HiddenExile' })
  assert.equal(privateRes.success, false)
  assert.equal(privateRes.error.code, 'PRIVATE_PROFILE')
  assert.equal(privateRes.error.message, privateMsg)
  assert.equal(captured.length, countBeforePrivate, 'PRIVATE_PROFILE 预期隐私拦截不得触发运行期报错上报')

  // 反向守卫：官网 403 -> PRIVATE_PROFILE 同样 0 上报
  nextExportResponse = Object.assign(new Error('HTTP 403'), { details: { status: 403 } })
  const private403Res = await handlers.get('pob-export-list-characters')({}, { source: 'other', forumId: 'HiddenExile403' })
  assert.equal(private403Res.success, false)
  assert.equal(private403Res.error.code, 'PRIVATE_PROFILE')
  assert.equal(captured.length, countBeforePrivate, 'HTTP 403 转换的 PRIVATE_PROFILE 不得触发上报')

  // 反向守卫：官网返回非法结构 API_INCOMPATIBLE 仍须保留上报
  nextExportResponse = { unexpected: true }
  const incompatibleRes = await handlers.get('pob-export-list-characters')({}, { source: 'other', forumId: 'BrokenPayload' })
  assert.equal(incompatibleRes.success, false)
  assert.equal(incompatibleRes.error.code, 'API_INCOMPATIBLE')
  assert.equal(captured.length, countBeforePrivate + 1, '真实 API_INCOMPATIBLE 故障仍须上报')
  assert.equal(captured.at(-1).moduleKey, 'pob')
  assert.equal(captured.at(-1).errorCode, 'API_INCOMPATIBLE')
  assert.equal(captured.at(-1).stage, 'ipc:pob-export-list-characters')
})

test('crafting-apply-manual-edit 预期业务校验（前缀已达上限 3 条等）保持原提示且 0 遥测上报，真实内部异常仍报 IPC_EXCEPTION', async () => {
  const { registerCraftingHandlers } = await import('../electron/modules/ipc/crafting.js')
  const { ManualSessionManager } = await import('../electron/modules/crafting/manualSessionManager.js')
  const { normalizeCraftingDataset } = await import('../electron/modules/crafting/model.js')
  const { CRAFTING_VALIDATION_ERROR_CODE } = await import('../electron/modules/crafting/manual/itemEditor.js')

  const dataset = normalizeCraftingDataset(
    JSON.parse(fs.readFileSync(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8'))
  )
  const body = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.socketLimit === 6)
  assert.ok(body)

  const pickDistinctByGroup = (affixType, count) => {
    const seen = new Set()
    const picked = []
    for (const mod of dataset.modifiers) {
      if (mod.modifierProfileId !== body.modifierProfileId || mod.source !== 'natural' || mod.affixType !== affixType) continue
      if (!mod.tiers?.length || seen.has(mod.groupId)) continue
      seen.add(mod.groupId)
      picked.push(mod)
      if (picked.length >= count) break
    }
    return picked
  }
  const prefixes = pickDistinctByGroup('prefix', 4)
  assert.equal(prefixes.length, 4)

  // 1) 主进程与渲染端均豁免 CRAFTING_VALIDATION_ERROR
  assert.equal(
    shouldIgnoreRuntimeError({ errorCode: CRAFTING_VALIDATION_ERROR_CODE, message: '前缀已达上限 3 条' }),
    true
  )
  assert.equal(
    extractRuntimeErrorPayload({ moduleKey: 'item_craft', errorCode: CRAFTING_VALIDATION_ERROR_CODE, message: '前缀已达上限 3 条' }),
    null
  )

  // 2) 真实挂载 registerCraftingHandlers + installIpcErrorDiagnostics
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const manager = new ManualSessionManager({ dataset })
  let injectInternalCrash = null
  const fakeService = {
    async initialize() {},
    createManualSessionV2: (input) => manager.createSession(input),
    applyManualEdit: (sessionId, editOp, options) => {
      if (injectInternalCrash) {
        const err = injectInternalCrash
        injectInternalCrash = null
        throw err
      }
      return manager.applyEdit(sessionId, editOp, options)
    }
  }
  registerCraftingHandlers(fakeService, { ipcMain: fakeIpcMain })

  const createHandler = handlers.get('crafting-create-manual-session-v2')
  const editHandler = handlers.get('crafting-apply-manual-edit')
  const created = await createHandler({}, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 707 })
  const sessionId = created.sessionId

  // 填满 3 条前缀
  for (let i = 0; i < 3; i += 1) {
    await editHandler({}, sessionId, {
      type: 'addAffix',
      modifierId: prefixes[i].id,
      tierId: prefixes[i].tiers[0].id
    })
  }
  assert.equal(captured.length, 0)

  // 3) 添加第 4 条前缀：抛出「前缀已达上限 3 条」，前端提示不变，且 0 遥测上报
  await assert.rejects(
    () => editHandler({}, sessionId, {
      type: 'addAffix',
      modifierId: prefixes[3].id,
      tierId: prefixes[3].tiers[0].id
    }),
    (err) => err?.message === '前缀已达上限 3 条' && err?.code === CRAFTING_VALIDATION_ERROR_CODE
  )
  assert.equal(captured.length, 0, '预期业务校验「前缀已达上限 3 条」绝不得上报为 IPC_EXCEPTION')

  // 4) 其他手动编辑预期校验（如低于底材需求等级）同样 0 上报
  if (body.requiredLevel > 1) {
    await assert.rejects(
      () => editHandler({}, sessionId, {
        type: 'setItemLevel',
        itemLevel: body.requiredLevel - 1
      }),
      (err) => /物品等级不能低于底材需求等级/.test(err?.message) && err?.code === CRAFTING_VALIDATION_ERROR_CODE
    )
    assert.equal(captured.length, 0, '低于底材需求等级预期校验绝不得上报')
  }

  // 5) 反向守卫：真实内部异常（TypeError 与未知运行期异常）必须继续作为 IPC_EXCEPTION 上报
  injectInternalCrash = new TypeError("Cannot read properties of undefined (reading 'prefixes')")
  await assert.rejects(
    () => editHandler({}, sessionId, { type: 'setQuality', quality: 20 }),
    /Cannot read properties of undefined/
  )
  assert.equal(captured.length, 1, '真实 TypeError 必须继续上报')
  assert.equal(captured[0].moduleKey, 'item_craft')
  assert.equal(captured[0].errorCode, 'IPC_EXCEPTION')
  assert.equal(captured[0].stage, 'ipc:crafting-apply-manual-edit')

  // 反向守卫：非法 editOp 契约错误（不带 CRAFTING_VALIDATION_ERROR）同样保留 IPC_EXCEPTION 上报
  await assert.rejects(
    () => editHandler({}, sessionId, { type: 'notARealEditOp' }),
    /不支持的自由编辑操作类型/
  )
  assert.equal(captured.length, 2, '非法编辑操作契约异常应继续上报 IPC_EXCEPTION')
  assert.equal(captured[1].moduleKey, 'item_craft')
  assert.equal(captured[1].errorCode, 'IPC_EXCEPTION')
  assert.equal(captured[1].stage, 'ipc:crafting-apply-manual-edit')
})

test('GAME_WINDOW_MINIMIZED 与 BYOK AI_REQUEST_FAILED 双端遥测豁免，真实异常继续上报', async (t) => {
  const { AiExplainerService } = await import('../electron/modules/pobAdvisor/aiExplainer.js')
  const { serializeAdvisorError } = await import('../electron/modules/pobAdvisor/runtime.js')

  const tempRoot = await makeTempDir('poe-minimized-ai-telemetry-')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  // 1) GAME_WINDOW_MINIMIZED 双端豁免
  const minimizedMsg = '检测到游戏窗口已最小化或尺寸异常，请先还原《流放之路 1》并置于桌面可见状态'
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'GAME_WINDOW_MINIMIZED', message: minimizedMsg }), true)
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'ipc_main', errorCode: 'GAME_WINDOW_MINIMIZED', message: minimizedMsg }), null)

  // 2) AI_REQUEST_FAILED（404 模型名错 / 403 地区限制 / fetch failed）双端豁免
  for (const sampleMsg of [
    '未找到模型「ollama」（HTTP 404），请填写服务商实际支持的模型名或本地 Ollama 已拉取的具体模型名（如 qwen2.5:7b，而非 ollama）',
    '当前网络地区不受该 AI 服务商支持（HTTP 403），请切换支持当前地区的服务商（如 DeepSeek、本地 Ollama）或在设置中填写可用的中转 API Base URL',
    '无法连接 AI 接口（fetch failed），请检查 API Base URL、网络或代理设置'
  ]) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: 'AI_REQUEST_FAILED', message: sampleMsg }), true)
    assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', errorCode: 'AI_REQUEST_FAILED', message: sampleMsg }), null)
  }

  // 3) 经由 installIpcErrorDiagnostics 验证 window-get-game-client-bounds 与 pob-advisor:ai-ask 链路
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  let boundsBehavior = 'minimized'
  fakeIpcMain.handle('window-get-game-client-bounds', async () => {
    if (boundsBehavior === 'minimized') {
      return { success: false, code: 'GAME_WINDOW_MINIMIZED', error: minimizedMsg }
    }
    return { success: false, code: 'DPI_PROBE_ERROR', error: '探测游戏窗口发生内部异常' }
  })

  const minRes = await handlers.get('window-get-game-client-bounds')({})
  assert.equal(minRes.success, false)
  assert.equal(minRes.code, 'GAME_WINDOW_MINIMIZED')
  assert.equal(captured.length, 0, 'GAME_WINDOW_MINIMIZED 预期前置态不得触发运行期报错上报')

  boundsBehavior = 'unexpected'
  const failBoundsRes = await handlers.get('window-get-game-client-bounds')({})
  assert.equal(failBoundsRes.success, false)
  assert.equal(captured.length, 1, '非预期窗口探测失败仍须保留上报')
  assert.equal(captured[0].errorCode, 'DPI_PROBE_ERROR')
  assert.equal(captured[0].stage, 'ipc:window-get-game-client-bounds')

  let nextFetchImpl = async () => ({
    ok: false,
    status: 404,
    async text() {
      return JSON.stringify({ error: { message: "model 'ollama' not found", type: 'not_found_error' } })
    }
  })
  const explainer = new AiExplainerService({
    userData: path.join(tempRoot, 'ai-ud'),
    fetchImpl: (...args) => nextFetchImpl(...args)
  })
  await explainer.saveConfig({ enabled: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'ollama', apiKey: 'sk-local' })

  let crashInternal = false
  fakeIpcMain.handle('pob-advisor:ai-ask', async () => {
    if (crashInternal) {
      throw new TypeError("Cannot read properties of undefined (reading 'metrics')")
    }
    try {
      const data = await explainer.ask({
        session: { snapshot: { summary: { level: 90 }, metrics: {} }, diagnostics: { findings: [] } },
        mode: 'summary'
      })
      return { success: true, data }
    } catch (error) {
      return { success: false, error: serializeAdvisorError(error) }
    }
  })

  const aiScenarios = [
    async () => ({
      ok: false,
      status: 404,
      async text() {
        return JSON.stringify({ error: { message: "model 'ollama' not found", type: 'not_found_error' } })
      }
    }),
    async () => ({
      ok: false,
      status: 403,
      async text() {
        return JSON.stringify({ error: { code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported' } })
      }
    }),
    async () => {
      throw new TypeError('fetch failed')
    }
  ]

  for (const impl of aiScenarios) {
    nextFetchImpl = impl
    const res = await handlers.get('pob-advisor:ai-ask')({})
    assert.equal(res.success, false)
    assert.equal(res.error.code, 'AI_REQUEST_FAILED')
  }
  assert.equal(captured.length, 1, 'BYOK AI_REQUEST_FAILED（404/403/fetch failed）不得触发运行期报错上报')

  // 反向守卫：客户端自身未捕获 TypeError 仍须作为 IPC_EXCEPTION 上报
  crashInternal = true
  await assert.rejects(() => handlers.get('pob-advisor:ai-ask')({}), /Cannot read properties of undefined/)
  assert.equal(captured.length, 2, '真实内部 TypeError 必须继续上报')
  assert.equal(captured[1].moduleKey, 'pob')
  assert.equal(captured[1].errorCode, 'IPC_EXCEPTION')
  assert.equal(captured[1].stage, 'ipc:pob-advisor:ai-ask')
})

test('并发自动化锁与汉化预期前置条件（游戏运行中 / 旧补丁需 PackCheck）双端去噪，真实 LOCALIZATION_FAILED 仍保留上报', async (t) => {
  const tempRoot = await makeTempDir('poe-lock-loc-precond-')
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

  // 1) AutomationLock 并发锁返回结构化 busy + AUTOMATION_LOCK_BUSY + lockOwner（兼容 owner）
  const lock = new AutomationLock()
  assert.equal(lock.acquire('地图制作').success, true)
  const denied = lock.acquire('自动入库')
  assert.equal(denied.success, false)
  assert.equal(denied.busy, true)
  assert.equal(denied.code, 'AUTOMATION_LOCK_BUSY')
  assert.equal(denied.owner, '地图制作')
  assert.equal(denied.lockOwner, '地图制作')
  assert.equal(denied.error, '另一项自动化正在运行：地图制作')

  // 2) LOCK_BUSY / AUTOMATION_LOCK_BUSY / AUTOMATION_RUNNING / LOCALIZATION_PRECONDITION 双端遥测豁免
  for (const code of ['LOCK_BUSY', 'AUTOMATION_LOCK_BUSY', 'AUTOMATION_RUNNING', 'LOCALIZATION_PRECONDITION']) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: '预期前置提示' }), true, `主进程应豁免 ${code}`)
    assert.equal(extractRuntimeErrorPayload({ moduleKey: 'other', errorCode: code, message: '预期前置提示' }), null, `渲染端应豁免 ${code}`)
  }

  const reporter = new ErrorDiagnosticsReporter({
    userDataPath: path.join(tempRoot, 'ud'),
    runtimeMode: 'packaged',
    appVersion: '2.13.4',
    getServerMode: () => 'cn'
  })
  t.after(() => reporter.stop())

  const lockBusyRecord = await reporter.recordRuntimeError({
    moduleKey: 'mechanics_roll',
    errorCode: 'lock_busy',
    message: '另一项自动化正在运行：一键回城',
    stage: 'mechanic_roller_script'
  })
  assert.equal(lockBusyRecord.queued, false)
  assert.equal(lockBusyRecord.reason, 'ignored')

  // 3) ipc:start-bag-stash 返回 AutomationLock 失败结果不再退化为 IPC_FAILED，且 0 上报
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  fakeIpcMain.handle('start-bag-stash', async () => lock.acquire('自动入库'))
  const bagLockRes = await handlers.get('start-bag-stash')({})
  assert.equal(bagLockRes.success, false)
  assert.equal(bagLockRes.busy, true)
  assert.equal(bagLockRes.code, 'AUTOMATION_LOCK_BUSY')
  assert.equal(captured.length, 0, 'start-bag-stash 并发锁冲突不得上报为 IPC_FAILED')

  // 4) 汉化前置校验：游戏/PackCheck 运行中、Steam 更新中 -> LOCALIZATION_PRECONDITION
  const standaloneDir = path.join(tempRoot, 'StandalonePoE')
  fs.mkdirSync(standaloneDir, { recursive: true })
  fs.writeFileSync(path.join(standaloneDir, 'Content.ggpk'), 'ggpk')
  fs.writeFileSync(path.join(standaloneDir, 'PathOfExile_x64.exe'), 'exe')
  await assert.rejects(
    () => assertGameClientWritable(standaloneDir, { platform: 'win32', standaloneProcessProbe: async () => [4242] }),
    (err) => err?.code === 'LOCALIZATION_PRECONDITION' && err?.reasonCode === 'game_running' && /退出流放之路（及 PackCheck）/.test(err.message)
  )

  const steamDir = path.join(tempRoot, 'Steam', 'steamapps', 'common', 'Path of Exile')
  fs.mkdirSync(path.join(steamDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(steamDir, 'Bundles2', '_.index.bin'), 'index')
  fs.writeFileSync(path.join(steamDir, 'PathOfExileSteam.exe'), 'exe')
  fs.writeFileSync(
    path.join(tempRoot, 'Steam', 'steamapps', 'appmanifest_238960.acf'),
    '"AppState" { "appid" "238960" "installdir" "Path of Exile" "buildid" "12345" "StateFlags" "4" }'
  )
  await assert.rejects(
    () => assertSteamWritable(steamDir, { platform: 'win32', processProbe: async () => [999] }),
    (err) => err?.code === 'LOCALIZATION_PRECONDITION' && err?.reasonCode === 'game_running' && /退出流放之路/.test(err.message)
  )

  // 5) 原生 helper 返回的两类明确 UserError 前置条件归类为 LOCALIZATION_PRECONDITION，真实故障保持 LOCALIZATION_FAILED
  const legacyRepairErr = classifyHelperPreconditionError({
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'localization_user_error',
    errorType: 'UserError',
    message: '旧汉化补丁缺少可靠恢复依据，请先运行游戏目录内的 PackCheck.exe 修复后重试'
  })
  assert.deepEqual(legacyRepairErr, { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'legacy_patch_repair_required' })

  const helperGameRunningErr = classifyHelperPreconditionError({
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'localization_user_error',
    errorType: 'UserError',
    message: '请先退出流放之路（及官网更新器/PackCheck），再应用或恢复汉化'
  })
  assert.deepEqual(helperGameRunningErr, { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'game_running' })

  // 反向守卫：真实写包/权限/索引损坏/非前置 UserError 绝不得误归为 LOCALIZATION_PRECONDITION
  assert.equal(classifyHelperPreconditionError({
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'access_denied',
    errorType: 'UnauthorizedAccessException',
    message: '访问游戏目录或汉化缓存权限不足'
  }), null)
  assert.equal(classifyHelperPreconditionError({
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'localization_user_error',
    errorType: 'UserError',
    message: '本机汉化事务记录损坏，请保留诊断并修复'
  }), null)

  // 6) 端到端 ipc:localization:apply：两类前置条件 0 上报，真实 LOCALIZATION_FAILED 正常上报
  let locMode = 'game_running'
  fakeIpcMain.handle('localization:apply', async () => {
    try {
      if (locMode === 'game_running') {
        await assertGameClientWritable(standaloneDir, { platform: 'win32', standaloneProcessProbe: async () => [4242] })
      } else if (locMode === 'legacy_repair') {
        throw Object.assign(
          new Error('旧汉化补丁缺少可靠恢复依据，请先运行游戏目录内的 PackCheck.exe 修复后重试'),
          { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'legacy_patch_repair_required' }
        )
      } else {
        throw Object.assign(new Error('写入 Content.ggpk 索引失败：权限被拒绝'), { code: 'LOCALIZATION_FAILED', reasonCode: 'access_denied' })
      }
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: {
          code: error.code || 'LOCALIZATION_FAILED',
          message: error.message,
          ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {})
        }
      }
    }
  })

  const gameRunningRes = await handlers.get('localization:apply')({})
  assert.equal(gameRunningRes.error.code, 'LOCALIZATION_PRECONDITION')
  locMode = 'legacy_repair'
  const legacyRepairRes = await handlers.get('localization:apply')({})
  assert.equal(legacyRepairRes.error.code, 'LOCALIZATION_PRECONDITION')
  assert.equal(captured.length, 0, '汉化前置校验（游戏未退出 / 旧补丁缺恢复依据）不得触发运行期报错上报')

  locMode = 'real_failure'
  const realLocRes = await handlers.get('localization:apply')({})
  assert.equal(realLocRes.error.code, 'LOCALIZATION_FAILED')
  assert.equal(captured.length, 1, '真实 LOCALIZATION_FAILED 仍须保留上报')
  assert.equal(captured[0].moduleKey, 'localization')
  assert.equal(captured[0].errorCode, 'LOCALIZATION_FAILED')
  assert.equal(captured[0].stage, 'ipc:localization:apply')
})

test('INVENTORY_GRID_INVALID 预期配置前置态双端遥测豁免，真实背包扫描故障保留上报', async (t) => {
  const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')

  const tempRoot = await makeTempDir('poe-inv-grid-invalid-')
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

  // 1) 主进程与渲染端均豁免 INVENTORY_GRID_INVALID
  for (const msg of [
    '请先配置背包网格',
    '无法定位原生 12×5 背包网格，请先打开游戏或在设置中自动定位背包网格'
  ]) {
    assert.equal(
      shouldIgnoreRuntimeError({ errorCode: 'INVENTORY_GRID_INVALID', message: msg }),
      true,
      `主进程应豁免 INVENTORY_GRID_INVALID: ${msg}`
    )
    assert.equal(
      extractRuntimeErrorPayload({ moduleKey: 'item_craft', errorCode: 'INVENTORY_GRID_INVALID', message: msg }),
      null,
      `渲染端应豁免 INVENTORY_GRID_INVALID: ${msg}`
    )
  }

  // 2) ErrorDiagnosticsReporter.recordRuntimeError 静默忽略
  const reporter = new ErrorDiagnosticsReporter({
    userDataPath: path.join(tempRoot, 'ud'),
    runtimeMode: 'packaged',
    appVersion: '2.13.4',
    getServerMode: () => 'cn'
  })
  t.after(() => reporter.stop())

  const ignoredRes = await reporter.recordRuntimeError({
    moduleKey: 'item_craft',
    errorCode: 'INVENTORY_GRID_INVALID',
    message: '请先配置背包网格',
    stage: 'ipc:batch-crafting-scan-inventory'
  })
  assert.equal(ignoredRes.queued, false)
  assert.equal(ignoredRes.reason, 'ignored')

  // 3) 端到端 ipc:batch-crafting-scan-inventory（BagRuntimeController.startBatchInventoryScan）与浮士德前置拦截均 0 上报
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const bagController = new BagRuntimeController({
    app: { isPackaged: false, getAppPath: () => tempRoot, getPath: () => tempRoot },
    nativeImage: {},
    screen: {}
  })
  bagController.bindDependencies({
    window: {},
    shared: { automationLock: new AutomationLock() }
  })

  fakeIpcMain.handle('batch-crafting-scan-inventory', async (_event, config = {}) => (
    bagController.startBatchInventoryScan({}, {}, config)
  ))
  const scanRes = await handlers.get('batch-crafting-scan-inventory')({}, { inventory: {} })
  assert.equal(scanRes.success, false)
  assert.equal(scanRes.errorCode, 'INVENTORY_GRID_INVALID')
  assert.equal(scanRes.error, '请先配置背包网格')
  assert.equal(captured.length, 0, '未配置背包网格触发 batch-crafting-scan-inventory 不得上报遥测')

  fakeIpcMain.handle('faustus:batch-listing:scan-inventory', async () => ({
    success: false,
    error: {
      code: 'INVENTORY_GRID_INVALID',
      message: '无法定位原生 12×5 背包网格，请先打开游戏或在设置中自动定位背包网格'
    }
  }))
  const faustusRes = await handlers.get('faustus:batch-listing:scan-inventory')({})
  assert.equal(faustusRes.success, false)
  assert.equal(faustusRes.error.code, 'INVENTORY_GRID_INVALID')
  assert.equal(captured.length, 0, '浮士德未定位背包网格前置提示不得上报遥测')

  // 4) 反向守卫：真实背包扫描进程/输入故障绝不得被误吞
  for (const code of ['SCAN_FAILED', 'SCAN_PROCESS_EXITED', 'SCAN_PROCESS_ERROR', 'POINTER_MOVE_FAILED']) {
    assert.equal(
      shouldIgnoreRuntimeError({ errorCode: code, message: '真实背包扫描故障' }),
      false,
      `主进程不得误吞真实故障码: ${code}`
    )
    assert.ok(
      extractRuntimeErrorPayload({ moduleKey: 'item_craft', errorCode: code, message: '真实背包扫描故障' }),
      `渲染端不得误吞真实故障码: ${code}`
    )
  }

  fakeIpcMain.handle('batch-crafting-scan-inventory-real-fault', async () => ({
    success: false,
    error: '无法定位第 1 列第 1 行',
    errorCode: 'POINTER_MOVE_FAILED'
  }))
  const faultRes = await handlers.get('batch-crafting-scan-inventory-real-fault')({})
  assert.equal(faultRes.success, false)
  assert.equal(captured.length, 1, '真实背包扫描故障仍须保留上报')
  assert.equal(captured[0].errorCode, 'POINTER_MOVE_FAILED')
})

test('未设置 Windows 默认浏览器 (0x800401F5) 归类为 DEFAULT_BROWSER_NOT_FOUND 清晰提示且双端遥测豁免，真实网络/参数错误保留上报', async (t) => {
  const {
    DEFAULT_BROWSER_NOT_FOUND_CODE,
    DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
    createDefaultBrowserNotFoundError,
    isDefaultBrowserNotFoundError,
    openExternalUrl
  } = await import('../electron/modules/window/externalLinks.js')
  const { CHAOS_ERROR_CODES, serializeChaosError } = await import('../electron/modules/chaosRecipe/errors.js')
  const { ValuableBasesService } = await import('../electron/modules/valuableBases/service.js')
  const { BeastMarketService } = await import('../electron/modules/beastMarket/service.js')
  const { ChallengeMarketQueryService } = await import('../electron/modules/challenges/marketQueryService.js')
  const { PriceCheckService } = await import('../electron/modules/priceCheck/service.js')

  const tempRoot = await makeTempDir('poe-default-browser-missing-')
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

  // 1) 精准识别 0x800401F5 / 未关联默认浏览器信号，拒绝误判真实网络/参数/通用故障
  for (const err of [
    new Error('Failed to open: 找不到应用程序 (0x800401F5)'),
    new Error('Failed to open: 找不到應用程式 (0x800401f5)'),
    new Error('Failed to open: No application is associated with the specified file for this operation.'),
    new Error('Failed to open: Application not found'),
    new Error('CO_E_APPNOTFOUND')
  ]) {
    assert.equal(isDefaultBrowserNotFoundError(err), true, `应识别未设置默认浏览器错误: ${err.message}`)
    const serialized = serializeChaosError(err)
    assert.equal(serialized.code, CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND)
    assert.equal(serialized.message, DEFAULT_BROWSER_NOT_FOUND_MESSAGE)
  }
  for (const realErr of [
    new Error('fetch failed: ECONNREFUSED'),
    new Error('net::ERR_CONNECTION_TIMED_OUT'),
    new Error('仅允许打开官方市集链接'),
    new Error('browser unavailable'),
    new Error('EACCES: permission denied')
  ]) {
    assert.equal(isDefaultBrowserNotFoundError(realErr), false, `不得误判普通错误为未设置默认浏览器: ${realErr.message}`)
    const serialized = serializeChaosError(realErr)
    assert.equal(serialized.code, CHAOS_ERROR_CODES.NETWORK_ERROR)
  }

  // 2) 主进程与渲染端双端遥测豁免 DEFAULT_BROWSER_NOT_FOUND
  assert.equal(
    shouldIgnoreRuntimeError({ errorCode: DEFAULT_BROWSER_NOT_FOUND_CODE, message: DEFAULT_BROWSER_NOT_FOUND_MESSAGE }),
    true
  )
  assert.equal(
    extractRuntimeErrorPayload({
      moduleKey: 'stash_trade',
      errorCode: DEFAULT_BROWSER_NOT_FOUND_CODE,
      message: DEFAULT_BROWSER_NOT_FOUND_MESSAGE
    }),
    null
  )

  const reporter = new ErrorDiagnosticsReporter({
    userDataPath: path.join(tempRoot, 'ud'),
    runtimeMode: 'packaged',
    appVersion: '2.13.4',
    getServerMode: () => 'cn'
  })
  t.after(() => reporter.stop())
  const ignoredRes = await reporter.recordRuntimeError({
    moduleKey: 'stash_trade',
    errorCode: DEFAULT_BROWSER_NOT_FOUND_CODE,
    message: DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
    stage: 'ipc:valuable-bases:open-base-trade'
  })
  assert.equal(ignoredRes.queued, false)
  assert.equal(ignoredRes.reason, 'ignored')

  // 3) 端到端 IPC 链路验证：valuable-bases / beast-market / challenges / price-check / system-open-external 全部 0 上报
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const missingBrowserShell = {
    openExternal: async () => {
      throw new Error('Failed to open: 找不到应用程序 (0x800401F5)')
    }
  }
  const wrapChaosIpc = (fn) => async (_event, ...args) => {
    try {
      return { success: true, data: await fn(...args) }
    } catch (error) {
      return { success: false, error: serializeChaosError(error) }
    }
  }

  // 3a) valuable-bases:open-base-trade
  const vbService = new ValuableBasesService({
    dataRoot: path.join(tempRoot, 'vb'),
    shell: missingBrowserShell
  })
  fakeIpcMain.handle('valuable-bases:open-base-trade', wrapChaosIpc((payload) => vbService.openBaseTrade(payload)))
  const vbRes = await handlers.get('valuable-bases:open-base-trade')({}, {
    tradeUrl: 'https://poe.game.qq.com/trade/search/S30/abc123'
  })
  assert.equal(vbRes.success, false)
  assert.equal(vbRes.error.code, 'DEFAULT_BROWSER_NOT_FOUND')
  assert.equal(vbRes.error.message, DEFAULT_BROWSER_NOT_FOUND_MESSAGE)
  assert.equal(captured.length, 0, 'valuable-bases:open-base-trade 缺少默认浏览器不得上报 runtime_error')

  // 3b) beast-market:open-trade
  const beastService = new BeastMarketService({
    dataRoot: path.join(tempRoot, 'beast'),
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    shell: missingBrowserShell
  })
  fakeIpcMain.handle('beast-market:open-trade', wrapChaosIpc((payload) => beastService.openBeastTrade(payload)))
  const beastRes = await handlers.get('beast-market:open-trade')({}, {
    tradeUrl: 'https://poe.game.qq.com/trade/search/S30/beast01'
  })
  assert.equal(beastRes.success, false)
  assert.equal(beastRes.error.code, 'DEFAULT_BROWSER_NOT_FOUND')
  assert.equal(beastRes.error.message, DEFAULT_BROWSER_NOT_FOUND_MESSAGE)
  assert.equal(captured.length, 0, 'beast-market:open-trade 缺少默认浏览器不得上报 runtime_error')

  // 3c) challenges:open-trade-url
  const challengeService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    shell: missingBrowserShell
  })
  fakeIpcMain.handle('challenges:open-trade-url', async (_event, url) => challengeService.openTradeUrl(url))
  const chRes = await handlers.get('challenges:open-trade-url')({}, 'https://poe.game.qq.com/trade/search/S30/ch01')
  assert.equal(chRes.ok, false)
  assert.equal(chRes.code, 'DEFAULT_BROWSER_NOT_FOUND')
  assert.equal(chRes.message, DEFAULT_BROWSER_NOT_FOUND_MESSAGE)
  assert.equal(captured.length, 0, 'challenges:open-trade-url 缺少默认浏览器不得误报 INVALID_URL 或上报 runtime_error')

  // 3d) price-check-open-official（不关闭浮窗、返回清晰中文提示、不触发上报）
  let overlayClosed = false
  fakeIpcMain.handle('price-check-open-official', wrapChaosIpc(() => PriceCheckService.prototype.openOfficial.call({
    assertEnabled() {},
    syncLocalizationRevision() {},
    latest: { league: 'S30', result: { queryId: 'a1b2c3d4e5' } },
    client: { origin: 'https://poe.game.qq.com' },
    overlay: { preserveForExternalAction() {} },
    shell: missingBrowserShell,
    closeOverlay() { overlayClosed = true }
  })))
  const pcRes = await handlers.get('price-check-open-official')({})
  assert.equal(pcRes.success, false)
  assert.equal(pcRes.error.code, 'DEFAULT_BROWSER_NOT_FOUND')
  assert.equal(pcRes.error.message, DEFAULT_BROWSER_NOT_FOUND_MESSAGE)
  assert.equal(overlayClosed, false)
  assert.equal(captured.length, 0, 'price-check-open-official 缺少默认浏览器不得上报 runtime_error')

  // 3e) system-open-external（直接抛出带 code 的环境前置错误，IPC 诊断自动豁免）
  fakeIpcMain.handle('system-open-external', async (_event, url) => {
    await openExternalUrl((u) => missingBrowserShell.openExternal(u), url)
    return { opened: true, url, mode: 'external' }
  })
  await assert.rejects(
    () => handlers.get('system-open-external')({}, 'https://poe.game.qq.com/trade/search/S30/sys01'),
    (err) => err?.code === 'DEFAULT_BROWSER_NOT_FOUND' && err?.message === DEFAULT_BROWSER_NOT_FOUND_MESSAGE
  )
  assert.equal(captured.length, 0, 'system-open-external 缺少默认浏览器不得上报 runtime_error')

  // 4) 反向守卫：真实网络错误与参数校验错误绝不被误吞
  const realNetworkVb = new ValuableBasesService({
    dataRoot: path.join(tempRoot, 'vb-net'),
    pricer: {
      createBaseTradeUrl: async () => {
        throw new Error('fetch failed: ECONNREFUSED')
      }
    },
    shell: { openExternal: async () => {} }
  })
  fakeIpcMain.handle('valuable-bases:open-base-trade-net', wrapChaosIpc((payload) => realNetworkVb.openBaseTrade(payload)))
  const netRes = await handlers.get('valuable-bases:open-base-trade-net')({}, { entry: { name: 'Test' }, league: 'S30' })
  assert.equal(netRes.success, false)
  assert.equal(netRes.error.code, 'NETWORK_ERROR')
  assert.equal(captured.length, 1, '真实网络错误仍须保留上报')
  assert.equal(captured[0].errorCode, 'NETWORK_ERROR')

  const badUrlRes = await handlers.get('valuable-bases:open-base-trade')({}, {
    tradeUrl: 'https://evil.example.com/trade/search/S30/bad'
  })
  assert.equal(badUrlRes.success, false)
  assert.equal(captured.length, 2, '非官方链接/未知参数异常不得被误吞')

  const unknownShellErr = createDefaultBrowserNotFoundError(new Error('0x800401F5'))
  assert.equal(unknownShellErr.code, 'DEFAULT_BROWSER_NOT_FOUND')
})

test('GGPK 容器校验细化子因在 runtime_error 脱敏与去重中无隐私误拦且各自独立聚合', () => {
  const subReasons = [
    'truncated',
    'bad_header',
    'unsupported_version',
    'missing_bundles_dir',
    'bad_bundles_dir',
    'missing_index',
    'bad_index',
    'index_too_large',
    'file_truncated',
    'hash_mismatch',
    'missing_bundle',
    'bad_bundle_node',
    'unknown_format'
  ]
  const normalizedSet = new Set()
  for (const sub of subReasons) {
    const msg = `官网版 Content.ggpk 资源容器校验失败 [${sub}]（文件可能损坏、版本变更或被第三方修改），请先运行游戏目录内的 PackCheck.exe 修复后重试`
    const sanitized = sanitizeRuntimeErrorMessage(msg)
    assert.ok(sanitized, `sub-reason ${sub} should pass sanitization`)
    assert.equal(sanitized.normalizedMessage, msg, `sub-reason ${sub} should not be altered by digit normalization`)
    assert.equal(sanitized.sampleMessage, msg)
    assert.equal(shouldIgnoreRuntimeError({ errorCode: 'LOCALIZATION_FAILED', message: msg }), false)
    normalizedSet.add(sanitized.normalizedMessage)
  }
  assert.equal(normalizedSet.size, subReasons.length, '每个 GGPK 校验细化子因都应聚合为独立 runtime_error 键')
})

test('Item 812：update-check 接入真实 ApplicationUpdateService 与 installIpcErrorDiagnostics 后精确归类 NETWORK_ERROR / UPSTREAM_UNAVAILABLE 且离线仍静默去噪', async () => {
  const { EventEmitter } = await import('node:events')
  const { ApplicationUpdateService } = await import('../electron/modules/update/service.js')

  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  class FakeUpdater extends EventEmitter {
    constructor() {
      super()
      this.currentUrl = ''
      this.checkImpl = async () => {}
    }
    setFeedURL(options) { this.currentUrl = options.url }
    checkForUpdates() { return this.checkImpl(this.currentUrl) }
    downloadUpdate() { return Promise.resolve() }
    quitAndInstall() {}
  }

  const updater = new FakeUpdater()
  const noopScheduler = {
    setTimeout: () => ({ unref() {} }),
    clearTimeout() {},
    setInterval() {},
    clearInterval() {}
  }
  const service = new ApplicationUpdateService({
    updater,
    scheduler: noopScheduler,
    currentVersion: '2.13.3',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })

  fakeIpcMain.handle('update-check', (_event, input = {}) => {
    const trigger = input?.trigger === 'startup' ? 'startup' : 'manual'
    return service.check({ automatic: trigger === 'startup', trigger })
  })

  // 1) 主源 ERR_CONNECTION_CLOSED 但备用源成功 -> 0 上报
  updater.checkImpl = async (url) => {
    if (url.includes('cnb.cool')) {
      const err = new Error('net::ERR_CONNECTION_CLOSED')
      updater.emit('error', err)
      throw err
    }
    updater.emit('update-not-available', { version: '2.13.3' })
  }
  const recovered = await handlers.get('update-check')({}, { trigger: 'startup' })
  assert.equal(recovered.success, true)
  assert.equal(captured.length, 0)

  // 2) 双源均 ERR_CONNECTION_CLOSED -> 上报 NETWORK_ERROR（绝不再归为 IPC_FAILED）
  updater.checkImpl = async () => {
    const err = new Error('net::ERR_CONNECTION_CLOSED')
    updater.emit('error', err)
    throw err
  }
  const failedNet = await handlers.get('update-check')({}, { trigger: 'startup' })
  assert.equal(failedNet.success, false)
  assert.equal(failedNet.errorCode, 'NETWORK_ERROR')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'ipc_main')
  assert.equal(captured[0].stage, 'ipc:update-check')
  assert.equal(captured[0].errorCode, 'NETWORK_ERROR')
  assert.match(captured[0].message, /net::ERR_CONNECTION_CLOSED/)

  // 3) 双源均 HTTP 502 -> 上报 UPSTREAM_UNAVAILABLE（非 IPC_FAILED）
  updater.checkImpl = async () => {
    const err = Object.assign(new Error('HttpError: 502 Bad Gateway'), { statusCode: 502 })
    updater.emit('error', err)
    throw err
  }
  const failed502 = await handlers.get('update-check')({}, { trigger: 'manual' })
  assert.equal(failed502.success, false)
  assert.equal(failed502.errorCode, 'UPSTREAM_UNAVAILABLE')
  assert.equal(captured.length, 2)
  assert.equal(captured[1].errorCode, 'UPSTREAM_UNAVAILABLE')
  assert.match(captured[1].message, /HTTP 502/)

  // 4) 本机断网 ERR_INTERNET_DISCONNECTED -> 仍被离线去噪过滤（0 新增上报）
  updater.checkImpl = async () => {
    const err = new Error('net::ERR_INTERNET_DISCONNECTED')
    updater.emit('error', err)
    throw err
  }
  const offline = await handlers.get('update-check')({}, { trigger: 'startup' })
  assert.equal(offline.success, false)
  assert.equal(offline.errorCode, 'NETWORK_ERROR')
  assert.equal(captured.length, 2)

  service.dispose()
})

test('Item 814：国际服 crafting-import-clipboard-session 与 crafting-parse-optimizer-target 主链路对 PoE 2 头盔/非装备/未知底材返回结构化错误码且 0 遥测上报，PoE 1 魔法装与台服底材成功导入，真实内部异常仍报 IPC_EXCEPTION', async (t) => {
  const { registerCraftingHandlers } = await import('../electron/modules/ipc/crafting.js')
  const { CraftingService } = await import('../electron/modules/crafting/service.js')
  const { getServer } = await import('../shared/serverMode.js')
  const { UNSUPPORTED_POE2_ITEM_CODE } = await import('../shared/poe2ItemDetection.js')
  const { CRAFTING_VALIDATION_ERROR_CODE } = await import('../electron/modules/crafting/manual/itemEditor.js')

  const tempRoot = await makeTempDir('poe-item814-craft-ipc-')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const service = new CraftingService({
    storageRoot: tempRoot,
    server: getServer('international'),
    protocol: { handle() {} },
    net: {}
  })
  t.after(() => service.cleanup?.())
  await service.initialize()

  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  let injectInternalCrash = null
  const wrappedService = new Proxy(service, {
    get(target, prop, receiver) {
      if ((prop === 'importClipboardSession' || prop === 'parseOptimizerTarget') && injectInternalCrash) {
        return (..._args) => {
          const err = injectInternalCrash
          injectInternalCrash = null
          throw err
        }
      }
      const val = Reflect.get(target, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    }
  })
  registerCraftingHandlers(wrappedService, { ipcMain: fakeIpcMain })

  const importHandler = handlers.get('crafting-import-clipboard-session')
  const parseTargetHandler = handlers.get('crafting-parse-optimizer-target')

  // 1) 3 条真实线上同类 PoE 2 样本：先祖冠冕 / 冠冕 / 劫掠者之帽 北极熊之 -> 精准识别 UNSUPPORTED_POE2_ITEM 或业务校验码，0 遥测上报
  const poe2AncestralTiara = [
    '物品类别: 头盔',
    '稀有度: 稀有',
    '风暴之冠',
    '先祖冠冕',
    '--------',
    '能量护盾: 109',
    '--------',
    '需求: 等级 80, 115 智慧',
    '--------',
    '物品等级: 82'
  ].join('\n')
  await assert.rejects(
    () => importHandler({}, poe2AncestralTiara),
    (err) => err?.code === UNSUPPORTED_POE2_ITEM_CODE
  )

  const poe2FreebooterMagic = [
    '物品类别: 头盔',
    '稀有度: 魔法',
    '劫掠者之帽 北极熊之',
    '--------',
    '闪避值: 340',
    '--------',
    '需求: 等级 80, 115 敏捷',
    '--------',
    '插槽: S',
    '--------',
    '物品等级: 82',
    '--------',
    '+38% 冰霜抗性'
  ].join('\n')
  await assert.rejects(
    () => importHandler({}, poe2FreebooterMagic),
    (err) => err?.code === UNSUPPORTED_POE2_ITEM_CODE
  )

  const poe2TiaraBare = [
    '物品类别: 头盔',
    '稀有度: 普通',
    '冠冕',
    '--------',
    '物品等级: 45'
  ].join('\n')
  await assert.rejects(
    () => parseTargetHandler({}, poe2TiaraBare),
    (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /未在当前数据集中找到底材「冠冕」/.test(err?.message)
  )

  // 非装备（传奇/地图）同样归类 CRAFTING_VALIDATION_ERROR，0 遥测上报
  await assert.rejects(
    () => importHandler({}, ['物品类别: 异界地图', '稀有度: 稀有', '污染之地', '海滩地图', '--------', '物品等级: 83'].join('\n')),
    (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE
  )
  assert.equal(captured.length, 0, 'PoE 2 头盔与业务输入校验绝不得上报 IPC_EXCEPTION')

  // 2) 真实 PoE 1 国际服中文魔法头盔「巫妖之冠 北极熊之」与台服异名底材「簡純護身符」主链路均 100% 导入成功
  const poe1MagicLich = [
    '物品类别: 头部',
    '稀 有 度: 魔法',
    '巫妖之冠 北极熊之',
    '--------',
    '能量护盾: 158',
    '--------',
    '需求:',
    '等级: 84',
    '智慧: 224',
    '--------',
    '物品等级: 86',
    '--------',
    '+41% 冰霜抗性'
  ].join('\n')
  const importedMagic = await importHandler({}, poe1MagicLich, { seed: 8149 })
  assert.equal(importedMagic.base.name, "Lich's Circlet")
  assert.equal(importedMagic.state.rarity, 'magic')
  assert.equal(importedMagic.state.suffixes.length, 1)

  const parsedTarget = await parseTargetHandler({}, [
    '物品種類: 護身符',
    '稀有度: 稀有',
    '星辰墜飾',
    '簡純護身符',
    '--------',
    '物品等級: 85',
    '--------',
    '+75 最大生命'
  ].join('\n'))
  assert.equal(parsedTarget.baseName, 'Simplex Amulet')
  assert.equal(captured.length, 0)

  // 3) 反向守卫：真实内部异常仍须上报 IPC_EXCEPTION
  injectInternalCrash = new TypeError("Cannot read properties of null (reading 'bases')")
  await assert.rejects(
    () => importHandler({}, poe1MagicLich),
    /Cannot read properties of null/
  )
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'item_craft')
  assert.equal(captured[0].errorCode, 'IPC_EXCEPTION')
  assert.equal(captured[0].stage, 'ipc:crafting-import-clipboard-session')
})

test('Item 818：stash-valuation:query-item-market-price 无在线挂单与无有效标价均 0 遥测上报，真正非法参数仍报 INVALID_REQUEST；复核 crafting-parse-optimizer-target 传奇物品 0 遥测', async (t) => {
  const { StashValuationRepository } = await import('../electron/modules/stashValuation/repository.js')
  const { registerCraftingHandlers } = await import('../electron/modules/ipc/crafting.js')
  const { CraftingService } = await import('../electron/modules/crafting/service.js')
  const { CRAFTING_VALIDATION_ERROR_CODE } = await import('../electron/modules/crafting/manual/itemEditor.js')

  const tempRoot = await makeTempDir('poe-item818-stash-telemetry-')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const captured = []
  const fakeReporter = {
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => fakeReporter)

  const repo = new StashValuationRepository(path.join(tempRoot, 'stash'))
  const valuationKey = 'unpriced:unique:猎首:0l:c0'
  await repo.saveSnapshot('永久', {
    id: 'snap-perm-telemetry',
    league: '永久',
    chaosPerDivine: 0,
    items: [
      {
        valuationKey,
        name: '猎首',
        category: 'unique',
        confidence: 'unpriced',
        marketQuery: { kind: 'unique', category: 'unique', name: '猎首', baseType: '皮革腰带', links: 0, corrupted: false }
      }
    ]
  })

  let mode = 'empty'
  const svService = new StashValuationService({
    server: getServer('cn'),
    auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }), registerCacheClearer() {} },
    stashClient: { getCachedTabs: () => [] },
    priceProvider: { loadCachedCatalog: async () => null },
    priceCheckService: { currentDcRate: () => null },
    repository: repo,
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      search: async () => (mode === 'empty'
        ? { id: 'q-empty', total: 0, result: [] }
        : { id: 'q-div', total: 2, result: ['d1', 'd2'] }),
      fetch: async () => ({
        result: [
          { id: 'd1', listing: { account: { name: 'S1' }, price: { amount: 5, currency: 'divine' } } },
          { id: 'd2', listing: { account: { name: 'S2' }, price: { amount: 6, currency: 'divine' } } }
        ]
      })
    },
    waitImpl: async () => {}
  })

  fakeIpcMain.handle('stash-valuation:query-item-market-price', async (_event, payload) => {
    try {
      return { success: true, data: await svService.queryItemMarketPrice(payload) }
    } catch (error) {
      return { success: false, error: serializeChaosError(error) }
    }
  })

  const queryHandler = handlers.get('stash-valuation:query-item-market-price')

  // 1) 无在线挂单（a94846d5 线上原场景）：返回正常业务态，0 遥测上报
  mode = 'empty'
  const emptyRes = await queryHandler({}, { league: '永久', valuationKey })
  assert.equal(emptyRes.success, true)
  assert.equal(emptyRes.data.status, 'no_listings')
  assert.equal(emptyRes.data.noListings, true)
  assert.equal(emptyRes.data.message, '当前「永久」市集暂未查到该物品在线挂单')
  assert.equal(captured.length, 0, '市集无在线挂单属于正常业务结果，绝不得上报运行报错')

  // 2) 挂单均为神圣石但缺少 D:C 汇率：返回 MARKET_PRICE_UNAVAILABLE，主/渲染双端均豁免遥测
  mode = 'divine'
  const unavailableRes = await queryHandler({}, { league: '永久', valuationKey })
  assert.equal(unavailableRes.success, false)
  assert.equal(unavailableRes.error.code, CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE)
  assert.equal(captured.length, 0, 'MARKET_PRICE_UNAVAILABLE 不得触发运行期报错上报')
  assert.equal(
    extractRuntimeErrorPayload({
      moduleKey: 'stash_trade',
      errorCode: CHAOS_ERROR_CODES.MARKET_PRICE_UNAVAILABLE,
      message: unavailableRes.error.message
    }),
    null,
    '渲染进程上报助手同样豁免 MARKET_PRICE_UNAVAILABLE'
  )

  // 3) 复核 0dbb49ba：国服 crafting-parse-optimizer-target 粘贴传奇稀有度物品归类 CRAFTING_VALIDATION_ERROR 且 0 遥测
  const craftService = new CraftingService({
    storageRoot: path.join(tempRoot, 'craft'),
    server: getServer('cn'),
    protocol: { handle() {} },
    net: {}
  })
  t.after(() => craftService.cleanup?.())
  await craftService.initialize()
  registerCraftingHandlers(craftService, { ipcMain: fakeIpcMain })
  const parseTargetHandler = handlers.get('crafting-parse-optimizer-target')
  const cnUniqueClipboard = [
    '物品类别: 腰带',
    '稀 有 度: 传奇',
    '猎首',
    '皮革腰带',
    '--------',
    '物品等级: 84'
  ].join('\n')
  await assert.rejects(
    () => parseTargetHandler({}, cnUniqueClipboard),
    (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /暂不支持导入「传奇」稀有度物品/.test(err?.message)
  )
  assert.equal(captured.length, 0, '传奇稀有度物品导入目标校验必须 0 遥测上报')

  // 4) 反向守卫：真正非法参数调用仍保持 INVALID_REQUEST 并正常上报遥测
  const invalidPayloadRes = await queryHandler({}, null)
  assert.equal(invalidPayloadRes.success, false)
  assert.equal(invalidPayloadRes.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  const unknownKeyRes = await queryHandler({}, { league: '永久', valuationKey: 'unknown:item' })
  assert.equal(unknownKeyRes.success, false)
  assert.equal(unknownKeyRes.error.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(captured.length, 2)
  assert.equal(captured[0].moduleKey, 'stash_trade')
  assert.equal(captured[0].errorCode, 'INVALID_REQUEST')
  assert.equal(captured[0].stage, 'ipc:stash-valuation:query-item-market-price')
  assert.equal(captured[1].errorCode, 'INVALID_REQUEST')
})

test('PROCESS_NOT_WHITELISTED 主/渲染双端遥测去噪与默认白名单安全边界，以及 start-bag-detection 超时结构化错误码分类', async () => {
  const { DEFAULT_GAME_WINDOW_PROCESS_NAMES } = await import('../shared/gameWindowTitles.js')
  const {
    WINDOW_ACTIVATION_CODES,
    gameActivationFailureMessage
  } = await import('../electron/modules/window/activation.js')
  const {
    DETECTION_STARTUP_TIMEOUT_CODE,
    waitForDetectionStartup
  } = await import('../electron/modules/bag/orchestrator.js')
  const { formatProcessNotWhitelistedMessage } = await import('../shared/gameWindowDiagnostics.js')

  // 1) 安全边界：绝不将未知第三方进程加入默认游戏进程白名单
  assert.equal(
    DEFAULT_GAME_WINDOW_PROCESS_NAMES.some(name => String(name).toLowerCase() === 'game.yozi.exe'),
    false,
    '默认白名单不得包含来历不明的第三方进程名 Game.yozi.exe'
  )

  // 2) 主进程与渲染进程双端均豁免 PROCESS_NOT_WHITELISTED
  const guideMessage = formatProcessNotWhitelistedMessage('Game.yozi.exe')
  assert.match(guideMessage, /Game\.yozi\.exe/)
  assert.equal(shouldIgnoreRuntimeError({
    errorCode: WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED,
    message: guideMessage
  }), true)
  assert.equal(shouldIgnoreRuntimeError({
    errorCode: 'PROCESS_NOT_WHITELISTED',
    message: guideMessage
  }), true)

  const reporter = new ErrorDiagnosticsReporter({ runtimeMode: 'development' })
  const rec = await reporter.recordRuntimeError({
    moduleKey: 'ipc_main',
    errorCode: WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED,
    message: guideMessage,
    stage: 'ipc:pick-screen-coordinate'
  })
  assert.equal(rec.queued, false)
  assert.equal(rec.reason, 'ignored')
  reporter.stop()

  assert.equal(
    extractRuntimeErrorPayload({
      moduleKey: 'ipc_main',
      errorCode: 'process-not-whitelisted',
      message: guideMessage,
      stage: 'ipc:screen-picker-region'
    }),
    null,
    '渲染进程同样应豁免 PROCESS_NOT_WHITELISTED'
  )

  // 3) 端到端 IPC 包装器：pick-screen-coordinate / screen-picker-region 返回 process-not-whitelisted 0 上报，真实失败仍上报
  const captured = []
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => ({
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }))

  let pickerMode = 'not-whitelisted'
  fakeIpcMain.handle('pick-screen-coordinate', async () => (
    pickerMode === 'not-whitelisted'
      ? {
          success: false,
          canceled: false,
          error: { code: WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED, message: guideMessage }
        }
      : {
          success: false,
          canceled: false,
          error: { code: 'SCREEN_CAPTURE_FAILED', message: '截屏句柄初始化失败' }
        }
  ))
  fakeIpcMain.handle('screen-picker-region', async () => ({
    success: false,
    canceled: false,
    error: {
      code: WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED,
      message: gameActivationFailureMessage({
        code: WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED,
        message: guideMessage
      })
    }
  }))

  const coordRes = await handlers.get('pick-screen-coordinate')({})
  const regionRes = await handlers.get('screen-picker-region')({})
  assert.equal(coordRes.success, false)
  assert.equal(regionRes.success, false)
  assert.equal(captured.length, 0, 'pick-screen-coordinate 与 screen-picker-region 的 PROCESS_NOT_WHITELISTED 不得上报遥测')

  // 反向守卫：真实截屏故障仍正常上报
  pickerMode = 'capture-failed'
  await handlers.get('pick-screen-coordinate')({})
  assert.equal(captured.length, 1)
  assert.equal(captured[0].errorCode, 'SCREEN_CAPTURE_FAILED')
  assert.equal(captured[0].stage, 'ipc:pick-screen-coordinate')

  // 4) start-bag-detection 启动超时走结构化 DETECTION_STARTUP_TIMEOUT 而非裸 IPC_FAILED
  fakeIpcMain.handle('start-bag-detection', async () => {
    const hung = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      stdout: new EventEmitter()
    })
    try {
      await waitForDetectionStartup(hung, { timeoutMs: 25 })
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error.message,
        ...(error?.code ? { code: String(error.code) } : {})
      }
    }
  })

  const bagTimeoutRes = await handlers.get('start-bag-detection')({})
  assert.equal(bagTimeoutRes.success, false)
  assert.equal(bagTimeoutRes.code, DETECTION_STARTUP_TIMEOUT_CODE)
  assert.equal(captured.length, 2)
  assert.equal(captured[1].moduleKey, 'stash_trade')
  assert.equal(captured[1].errorCode, DETECTION_STARTUP_TIMEOUT_CODE)
  assert.equal(captured[1].stage, 'ipc:start-bag-detection')
})

test('繁体官方多义撞车词缀（如 增加 24(20-29)% 魔力恢復率）挂载官方候选后不再误报 unmatched_cn_line，真正未知行仍保留上报', async () => {
  const { createLocalizationDictionary } = await import('../electron/modules/localization/text.js')
  const catalog = JSON.parse(fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
  const entries = [
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Amulets/Amulet1', field: 'Name', en: 'Paua Amulet', cn: '海灵护身符', tw: '海靈護身符' },
    {
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'mana_regeneration_rate_+%',
      field: 'variant:0',
      en: '{0}% increased Mana Regeneration Rate',
      cn: '魔力再生速度提高 {0}%',
      tw: '增加 {0}% 魔力恢復率',
      meta: { ids: ['mana_regeneration_rate_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }] }
    },
    {
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'mana_recovery_rate_+%',
      field: 'variant:0',
      en: '{0}% increased Mana Recovery rate',
      cn: '魔力回复率提高 {0}%',
      tw: '增加 {0}% 魔力恢復率',
      meta: { ids: ['mana_recovery_rate_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }] }
    },
    {
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'base_fire_damage_resistance_%',
      field: 'variant:0',
      en: '{0:+d}% to Fire Resistance',
      cn: '{0:+d}% 火焰抗性',
      tw: '{0:+d}% 火焰抗性',
      meta: { ids: ['base_fire_damage_resistance_%'], variants: [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }] }
    }
  ]

  const recordedUnmatched = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus: { loaded: true, stale: false },
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'rev-tw-collision',
    errorDiagnostics: {
      recordUnmatchedCnLines: payload => recordedUnmatched.push(payload),
      recordRuntimeError: () => {}
    }
  })
  service.localizationResolver = createLocalizationDictionary(entries)

  const twAmbiguousOnly = [
    '物品種類: 護身符',
    '稀有度: 稀有',
    '測試護符',
    '海靈護身符',
    '--------',
    '物品等級: 85',
    '--------',
    '{ 後綴屬性 "測試" (階級: 5) }',
    '增加 24(20-29)% 魔力恢復率',
    '{ 後綴屬性 "測試" (階級: 2) }',
    '+36% 火焰抗性'
  ].join('\n')

  // 1) parse() 仍把两条官方候选挂到 unknownStats 供用户点击，但不误报 unmatched_cn_line
  const parsedModel = service.parse(twAmbiguousOnly, {})
  assert.equal(parsedModel.unknownStats.length, 1)
  assert.deepEqual(
    parsedModel.unknownStats[0].candidates.map(item => item.id).sort(),
    ['explicit.stat_3513180117', 'explicit.stat_789117908']
  )
  assert.equal(recordedUnmatched.length, 0, '已挂载官方候选的繁中撞车词缀不得误报 unmatched_cn_line')

  // 2) _parseHeadless() 同样不误报
  const headlessModel = service._parseHeadless(twAmbiguousOnly, {})
  assert.equal(headlessModel.unknownStats.length, 1)
  assert.deepEqual(
    headlessModel.unknownStats[0].candidates.map(item => item.id).sort(),
    ['explicit.stat_3513180117', 'explicit.stat_789117908']
  )
  assert.equal(recordedUnmatched.length, 0, '_parseHeadless 对已挂载官方候选的撞车词缀亦不得误报')

  // 3) 反向守卫：同一件装备上混有真正未匹配词缀行时，仍只上报真正未匹配行
  const twMixed = `${twAmbiguousOnly}\n{ 前綴屬性 "測試" (階級: 1) }\n增加 15% 未知測試詞綴`
  service.parse(twMixed, {})
  assert.equal(recordedUnmatched.length, 1)
  assert.deepEqual(recordedUnmatched[0].lines, ['增加 15% 未知測試詞綴'])
  assert.equal(recordedUnmatched[0].errorCode, 'LOCALIZATION_STATS_PARTIAL')

  // 4) 反向守卫：若歧义候选全部无法命中官方目录（candidates 为空），仍正常上报
  service.localizationResolver = {
    resolve() {
      return {
        text: 'Item Class: Amulets\nRarity: Rare\nTest\nPaua Amulet\n--------\nItem Level: 85\n--------\n增加 10% 無目錄候選詞綴',
        localized: true,
        lineMappings: [],
        unresolvedModifierLines: ['增加 10% 無目錄候選詞綴'],
        ambiguousLines: [{ text: '增加 10% 無目錄候選詞綴', candidates: ['10% nonexistent stat A', '10% nonexistent stat B'] }]
      }
    },
    localize: text => text
  }
  service.parse('物品種類: 護身符\n稀有度: 稀有\n測試\n海靈護身符\n--------\n物品等級: 85\n--------\n增加 10% 無目錄候選詞綴', {})
  assert.equal(recordedUnmatched.length, 2)
  assert.deepEqual(recordedUnmatched[1].lines, ['增加 10% 無目錄候選詞綴'])
})

test('ipc:localization 兜底 data_invalid / unexpected_error 透传 errorType 并在遥测中附加无路径诊断标签，且 status 走 getStatusAsync', async () => {
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) { handlers.set(channel, fn) }
  }
  const captured = []
  installIpcErrorDiagnostics(fakeIpcMain, () => ({
    async recordRuntimeError(payload) {
      captured.push(payload)
      return { queued: true }
    }
  }))

  const locIpcSource = fs.readFileSync(new URL('../electron/modules/ipc/localization.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace('export function registerLocalizationHandlers', 'function registerLocalizationHandlers')
  const register = vm.runInNewContext(`${locIpcSource}\nregisterLocalizationHandlers`, {
    fs,
    path,
    ipcMain: fakeIpcMain,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    shell: {},
    withStallMonitorPaused: async (_reason, fn) => fn(),
    localizedSearchExpression: () => '',
    resolveEffectiveGameLanguage: () => 'en'
  })

  let nextError = null
  let statusAsyncCalls = 0
  let statusSyncCalls = 0
  const fakeService = Object.assign(new EventEmitter(), {
    requireInternational() {},
    getStatus: () => { statusSyncCalls += 1; return { supported: true, via: 'sync' } },
    getStatusAsync: async () => { statusAsyncCalls += 1; return { supported: true, via: 'async' } },
    async apply() { throw nextError }
  })
  const fakeWebContents = { mainFrame: { id: 1 }, isDestroyed: () => false, send() {} }
  const fakeWindow = { isDestroyed: () => false, webContents: fakeWebContents }
  register(fakeService, () => fakeWindow)

  // 0) localization:status 优先调用异步 getStatusAsync
  const statusRes = await handlers.get('localization:status')({ sender: fakeWebContents, senderFrame: fakeWebContents.mainFrame })
  assert.equal(statusRes.success, true)
  assert.equal(statusRes.data.via, 'async')
  assert.equal(statusAsyncCalls, 1)
  assert.equal(statusSyncCalls, 0)

  // 1) unexpected_error：前端保留原友好文案，遥测附加无路径 [unexpected_error:GGPKBrokenException@apply]
  nextError = Object.assign(new Error('游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件'), {
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'unexpected_error',
    phase: 'apply',
    errorType: 'GGPKBrokenException'
  })
  const res1 = await handlers.get('localization:apply')({ sender: fakeWebContents, senderFrame: fakeWebContents.mainFrame })
  assert.equal(res1.success, false)
  assert.equal(res1.error.message, '游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件')
  assert.equal(res1.error.errorType, 'GGPKBrokenException')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].moduleKey, 'localization')
  assert.equal(captured[0].stage, 'ipc:localization:apply')
  assert.equal(
    captured[0].message,
    '游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件 [unexpected_error:GGPKBrokenException@apply]'
  )
  const sanitized1 = sanitizeRuntimeErrorMessage(captured[0].message)
  assert.ok(sanitized1, '附加无路径标签后的消息必须通过脱敏校验')
  assert.equal(sanitized1.normalizedMessage, captured[0].message)

  // 2) data_invalid 与 unexpected_error 独立聚合
  nextError = Object.assign(new Error('游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件'), {
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'data_invalid',
    phase: 'apply',
    errorType: 'InvalidDataException'
  })
  await handlers.get('localization:apply')({ sender: fakeWebContents, senderFrame: fakeWebContents.mainFrame })
  assert.equal(captured.length, 2)
  assert.equal(
    captured[1].message,
    '游戏资源读取或格式校验失败，请查看本机诊断并验证游戏文件 [data_invalid:InvalidDataException@apply]'
  )
  assert.notEqual(captured[1].message, captured[0].message)

  // 3) 已有 [hash_mismatch] 子因标签时不重复附加，非法路径 errorType 被过滤
  nextError = Object.assign(new Error('官网版 Content.ggpk 资源容器校验失败 [hash_mismatch]（文件可能损坏、版本变更或被第三方修改），请先运行游戏目录内的 PackCheck.exe 修复后重试'), {
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'ggpk_format_invalid:hash_mismatch',
    phase: 'apply',
    errorType: 'C:\\Users\\secret\\bad'
  })
  const res3 = await handlers.get('localization:apply')({ sender: fakeWebContents, senderFrame: fakeWebContents.mainFrame })
  assert.equal(res3.error.errorType, undefined)
  assert.equal(captured.length, 3)
  assert.equal(captured[2].message, nextError.message)
})
