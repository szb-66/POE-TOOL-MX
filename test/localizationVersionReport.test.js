import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  compareBuildId,
  comparePoeVersion,
  createGameLogVersionReader,
  normalizeDetectedGameVersion,
  parseVersionFromLogText,
  resolveFreshDetectedGameVersion
} from '../electron/modules/localization/versionComparison.js'
import {
  LocalizationVersionTelemetryReporter,
  buildSanitizedLocalizationVersionReport,
  containsForbiddenPrivacyText,
  deepContainsForbiddenPrivacy
} from '../electron/modules/localization/versionTelemetryReporter.js'
import { LocalizationVersionMonitor } from '../electron/modules/localization/versionMonitor.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import { resolveInstalledLocalizationRoot } from '../electron/modules/localization/installedState.js'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const HASH_C = 'c'.repeat(64)
const HASH_D = 'd'.repeat(64)

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

async function makeTempDir(prefix = 'poe-loc-ver-') {
  return await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

function writeSteamFixture(root, {
  buildId = '27317162',
  stateFlags = '4',
  indexBytes = Buffer.from('steam-index-v1'),
  exeBytes = Buffer.from('MZ-steam-exe-v1'),
  logText = '2026/12/20 12:00:00 [INFO Client 1] [HTTP2] User agent: PoE release/tags/3.30.0f Windows x64\n',
  logMtime = null,
  exeMtime = null,
  indexMtime = null
} = {}) {
  const steamapps = path.join(root, 'steamapps')
  const gameDir = path.join(steamapps, 'common', 'Path of Exile')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(gameDir, 'logs'), { recursive: true })
  const manifestPath = path.join(steamapps, 'appmanifest_238960.acf')
  fs.writeFileSync(manifestPath, `"AppState"\n{\n  "appid" "238960"\n  "installdir" "Path of Exile"\n  "buildid" "${buildId}"\n  "StateFlags" "${stateFlags}"\n}\n`)
  const indexPath = path.join(gameDir, 'Bundles2', '_.index.bin')
  fs.writeFileSync(indexPath, indexBytes)
  const exePath = path.join(gameDir, 'PathOfExileSteam.exe')
  fs.writeFileSync(exePath, exeBytes)
  const logPath = path.join(gameDir, 'logs', 'LatestClient.txt')
  if (logText !== null) fs.writeFileSync(logPath, logText)
  if (logMtime) fs.utimesSync(logPath, logMtime, logMtime)
  if (exeMtime) fs.utimesSync(exePath, exeMtime, exeMtime)
  if (indexMtime) fs.utimesSync(indexPath, indexMtime, indexMtime)
  return { steamapps, gameDir, manifestPath, indexPath, exePath, logPath, indexHash: sha256(indexBytes), exeHash: sha256(exeBytes) }
}

function writeStandaloneFixture(root, {
  exeBytes = Buffer.from('MZ-standalone-x64-v1'),
  legacyExeBytes = Buffer.from('MZ-standalone-legacy-v1'),
  includeX64Exe = true,
  ggpkBytes = Buffer.from('GGPK-placeholder'),
  logText = '2026/12/20 12:00:00 [INFO Client 1] [HTTP2] User agent: PoE release/tags/3.30.0f Windows x64\n',
  logMtime = null,
  exeMtime = null,
  ggpkMtime = null
} = {}) {
  const gameDir = path.join(root, 'Path of Exile Standalone')
  fs.mkdirSync(path.join(gameDir, 'logs'), { recursive: true })
  const ggpkPath = path.join(gameDir, 'Content.ggpk')
  fs.writeFileSync(ggpkPath, ggpkBytes)
  const legacyExePath = path.join(gameDir, 'PathOfExile.exe')
  fs.writeFileSync(legacyExePath, legacyExeBytes)
  const x64ExePath = path.join(gameDir, 'PathOfExile_x64.exe')
  if (includeX64Exe) fs.writeFileSync(x64ExePath, exeBytes)
  const logPath = path.join(gameDir, 'logs', 'LatestClient.txt')
  if (logText !== null) fs.writeFileSync(logPath, logText)
  if (logMtime) fs.utimesSync(logPath, logMtime, logMtime)
  if (exeMtime) {
    if (includeX64Exe) fs.utimesSync(x64ExePath, exeMtime, exeMtime)
    fs.utimesSync(legacyExePath, exeMtime, exeMtime)
  }
  if (ggpkMtime) fs.utimesSync(ggpkPath, ggpkMtime, ggpkMtime)
  return {
    gameDir,
    ggpkPath,
    x64ExePath,
    legacyExePath,
    logPath,
    x64ExeHash: sha256(exeBytes),
    legacyExeHash: sha256(legacyExeBytes)
  }
}

function writeMarketProfile(filePath, { buildId = '27317162', gameVersion = '3.30.0f', exeSha = HASH_A } = {}) {
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    structureVersion: 1,
    game: 'poe1',
    abi: 'poe1-market-json16-msvc-string32-v1',
    validatedInGame: true,
    buildId,
    gameVersion,
    sha256: exeSha
  }))
}

test('comparePoeVersion 覆盖主次版本、字母补丁、4+段数字及跨格式防误报', () => {
  assert.equal(comparePoeVersion('3.30.0', '3.30.0a'), -1)
  assert.equal(comparePoeVersion('3.30.0a', '3.30.0f'), -1)
  assert.equal(comparePoeVersion('3.30.0f', '3.30.0g'), -1)
  assert.equal(comparePoeVersion('3.30.0g', '3.30.0f'), 1)
  assert.equal(comparePoeVersion('3.30.0z', '3.30.0aa'), -1)
  assert.equal(comparePoeVersion('3.30.0g', '3.30.1'), -1)
  assert.equal(comparePoeVersion('3.30.1', '3.30.1b'), -1)
  assert.equal(comparePoeVersion('3.30.1b', '3.31.0'), -1)
  assert.equal(comparePoeVersion('3.30.0.9.2', '3.30.0.10.1'), -1)
  assert.equal(comparePoeVersion('3.30.0.10.1', '3.30.0.9.2'), 1)
  assert.equal(comparePoeVersion('3.30.0f', '3.30.0f'), 0)

  // 关键防误报（P1-2）：同 major.minor.patch 跨格式（字母标签 vs web_root 4+ 段纯数字）或不可解析必须返回 null（绝不返回 0）
  assert.equal(comparePoeVersion('3.30.0f', '3.30.0.9.2'), null)
  assert.equal(comparePoeVersion('3.30.0.9.2', '3.30.0f'), null)
  assert.equal(comparePoeVersion('3.30.0', '3.30.0.9.2'), null)
  assert.equal(comparePoeVersion('3.30.0f', '3.30.0.10.2'), null)
  assert.equal(comparePoeVersion('unknown', '3.30.0f'), null)
  assert.equal(comparePoeVersion('3.30.0f', 'bad-version'), null)
  // 不同 major.minor.patch 仍可正确比较
  assert.equal(comparePoeVersion('3.30.1.0.1', '3.30.0f'), 1)
  assert.equal(comparePoeVersion('3.31.0', '3.30.0.9.2'), 1)

  assert.equal(normalizeDetectedGameVersion('unknown'), null)
  assert.equal(normalizeDetectedGameVersion('unverified'), null)
  assert.equal(normalizeDetectedGameVersion('3.30.0g'), '3.30.0g')
  assert.equal(compareBuildId('27400000', '27317162'), 1)
  assert.equal(compareBuildId('27317162', '27400000'), -1)
  assert.equal(compareBuildId('bad', '27317162'), null)
})

test('日志解析与陈旧日志新鲜度防污染：Steam 更新未开游戏置 null，开游戏后恢复真实版本', async () => {
  const parsedTag = parseVersionFromLogText('User agent: PoE release/tags/3.30.0f Windows x64\nWeb root: https://patch.poecdn.com/3.30.0.9.2/\n')
  assert.deepEqual(parsedTag, { version: '3.30.0f', source: 'tag' })
  const parsedWebRoot = parseVersionFromLogText('Web root: https://patch.poecdn.com/3.30.0.9.2/\n')
  assert.deepEqual(parsedWebRoot, { version: '3.30.0.9.2', source: 'web_root' })

  const t0 = 1_700_000_000_000
  // Steam 更新后 exe/index 比日志新 > 60s -> 置 null
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'steam',
    logVersion: '3.30.0f',
    logMtimeMs: t0,
    executableMtimeMs: t0 + 120_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: false
  }), null)

  // PoEHelper 自己打完汉化导致 _.index.bin 比日志新，但 exe 未变且 isActiveManagedIndex=true -> 不误判为陈旧
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'steam',
    logVersion: '3.30.0f',
    logMtimeMs: t0,
    executableMtimeMs: t0 - 10_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: true
  }), '3.30.0f')

  // 玩家启动新游戏更新日志后，logMtimeMs 追上 exe -> 恢复真实新版本
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'steam',
    logVersion: '3.30.0g',
    logMtimeMs: t0 + 180_000,
    executableMtimeMs: t0 + 120_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: false
  }), '3.30.0g')

  // P1-3: 缺少 logMtimeMs 但存在二进制/非受管归档时间戳时，不得跳过新鲜度校验
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'steam',
    logVersion: '3.30.0f',
    logMtimeMs: null,
    executableMtimeMs: t0 + 120_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: false
  }), null)

  // P1-3: Standalone 跨版本陈旧日志（如 baseline 3.30.0e，日志 3.30.0f，ggpk 已热修 3.30.0g 未开游戏）必须置 null
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'standalone',
    logVersion: '3.30.0f',
    logMtimeMs: t0,
    executableMtimeMs: t0 - 10_000,
    ggpkMtimeMs: t0 + 120_000,
    isActiveManagedIndex: false
  }), null)

  // 纯 JS reader 缓存与文件读取验证
  const tempDir = await makeTempDir('poe-log-reader-')
  try {
    const fixture = writeSteamFixture(tempDir, {
      logText: '2026/12/20 12:00:00 [INFO Client 1] User agent: PoE release/tags/3.30.0g Windows x64\n'
    })
    const reader = createGameLogVersionReader()
    const first = await reader(fixture.gameDir)
    assert.equal(first.version, '3.30.0g')
    assert.equal(first.source, 'tag')
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true })
  }
})

test('LocalizationVersionTelemetryReporter：载荷白名单、隐私拦截、持久化去重、401 刷新与正式版门控', async () => {
  assert.equal(containsForbiddenPrivacyText('C:\\Games\\PoE'), true)
  assert.equal(containsForbiddenPrivacyText('\\\\server\\share\\file'), true)
  assert.equal(containsForbiddenPrivacyText('/Users/alice/poe'), true)
  assert.equal(containsForbiddenPrivacyText('/home/bob/poe'), true)
  assert.equal(containsForbiddenPrivacyText('~price 10 chaos'), true)
  assert.equal(containsForbiddenPrivacyText('Note: ~b/o 1 divine'), true)
  assert.equal(containsForbiddenPrivacyText('a..b'), true)
  assert.equal(deepContainsForbiddenPrivacy({ nested: ['ok', 'D:/secret'] }), true)

  // 严格白名单与字段校验
  const sanitized = buildSanitizedLocalizationVersionReport({
    clientKind: 'steam',
    versionFingerprint: 'steam:build:27400000',
    detectedGameVersion: '3.30.0g',
    buildId: '27400000',
    executableSha256: HASH_A,
    officialIndexHash: HASH_B,
    dictionaryReleaseId: 'rel-2026-12-20',
    dictionaryGameVersion: '3.30.0f',
    marketBaselineBuildId: '27317162',
    triggerReasons: ['version_newer_than_dictionary', 'market_binary_updated', 'invalid_reason'],
    localizationSchemaStatus: 'compatible',
    mismatchedTables: [],
    marketCompatibilityStatus: 'incompatible',
    marketFailureCode: 'function_mismatch:searchBuilder',
    detectionSource: 'startup_check',
    extraLeakedField: 'C:\\should-not-exist'
  })
  assert.ok(sanitized)
  assert.equal('extraLeakedField' in sanitized, false)
  assert.deepEqual(sanitized.triggerReasons, ['version_newer_than_dictionary', 'market_binary_updated'])
  assert.equal(sanitized.marketFailureCode, 'function_mismatch:searchBuilder')

  // 含隐私路径被拦截
  assert.equal(buildSanitizedLocalizationVersionReport({
    ...sanitized,
    marketFailureCode: 'C:\\Windows\\bad'
  })?.marketFailureCode, 'pe_layout_invalid')

  // Standalone 强制 buildId=null, marketBaselineBuildId=null, marketCompatibilityStatus='not_applicable', marketFailureCode=null
  const standaloneReport = buildSanitizedLocalizationVersionReport({
    clientKind: 'standalone',
    versionFingerprint: `standalone:${HASH_A.slice(0, 12)}:${HASH_B.slice(0, 12)}`,
    detectedGameVersion: '3.30.0g',
    buildId: '99999',
    executableSha256: HASH_A,
    officialIndexHash: HASH_B,
    dictionaryReleaseId: 'rel-1',
    dictionaryGameVersion: '3.30.0f',
    marketBaselineBuildId: '27317162',
    triggerReasons: ['dat_schema_mismatch'],
    localizationSchemaStatus: 'schema_mismatch',
    mismatchedTables: ['ClientStrings', 'BaseItemTypes'],
    marketCompatibilityStatus: 'compatible',
    marketFailureCode: 'ignored',
    detectionSource: 'apply_scan'
  })
  assert.ok(standaloneReport)
  assert.equal(standaloneReport.buildId, null)
  assert.equal(standaloneReport.marketBaselineBuildId, null)
  assert.equal(standaloneReport.marketCompatibilityStatus, 'not_applicable')
  assert.equal(standaloneReport.marketFailureCode, null)

  const tempUserData = await makeTempDir('poe-ver-reporter-')
  try {
    // 1. 开发态门控：runtimeMode='development' 不发送网络请求
    let devFetchCalls = 0
    const devReporter = new LocalizationVersionTelemetryReporter({
      userDataPath: tempUserData,
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      auth: { getSession: async () => ({ uid: 'u1', accessToken: 'tok-1' }) },
      fetchImpl: async () => { devFetchCalls += 1; return { status: 200, ok: true, json: async () => ({}) } },
      appVersion: '2.7.0',
      runtimeMode: 'development',
      debounceMs: 5
    })
    const devEnq = await devReporter.enqueue(sanitized)
    assert.equal(devEnq.queued, true)
    assert.equal(devEnq.scheduled, false)
    assert.equal(devEnq.reason, 'disabled')
    await devReporter.flush()
    assert.equal(devFetchCalls, 0)
    devReporter.stop()

    // 2. 正式版：401 刷新 token 重试一次 + 持久化去重（重启后相同 key 跳过，版本变化 key 自动放行）
    const requests = []
    let tokenVersion = 1
    let invalidateCount = 0
    const auth = {
      invalidate: () => { invalidateCount += 1; tokenVersion += 1 },
      getSession: async ({ force = false } = {}) => ({
        uid: 'u-test',
        accessToken: force ? `token-v${tokenVersion}` : `token-v${tokenVersion}`
      })
    }
    const fetchImpl = async (url, opts) => {
      requests.push({ url, opts, body: JSON.parse(opts.body) })
      if (requests.length === 1) {
        return { status: 401, ok: false, json: async () => ({ code: 'UNAUTHORIZED' }) }
      }
      return { status: 200, ok: true, json: async () => ({ accepted: 1 }) }
    }

    const reporter1 = new LocalizationVersionTelemetryReporter({
      userDataPath: tempUserData,
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      auth,
      fetchImpl,
      appVersion: '2.7.0',
      runtimeMode: 'packaged',
      debounceMs: 10
    })
    await reporter1.enqueue(sanitized)
    const flush1 = await reporter1.flush()
    assert.equal(flush1.sent, 1)
    assert.equal(invalidateCount, 1)
    assert.equal(requests.length, 2)
    assert.equal(requests[1].url, 'https://api.poetool.cn/api/client/v1/localization-version-reports')
    assert.equal(requests[1].opts.headers.Authorization, 'Bearer token-v2')
    assert.equal(requests[1].opts.headers.Origin, undefined)
    assert.equal(requests[1].body.schemaVersion, 1)
    assert.equal(requests[1].body.runtimeMode, 'packaged')
    assert.equal(requests[1].body.clientVersion, '2.7.0')
    assert.equal(requests[1].body.reports.length, 1)
    reporter1.stop()

    // 持久化状态文件应已落地，新实例重启后对同一去重键去重
    const stateFile = path.join(tempUserData, 'feedback', 'localization-version-telemetry-state.json')
    assert.equal(fs.existsSync(stateFile), true)
    const reporter2 = new LocalizationVersionTelemetryReporter({
      userDataPath: tempUserData,
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      auth,
      fetchImpl,
      appVersion: '2.7.0',
      runtimeMode: 'packaged',
      debounceMs: 10
    })
    const dupRes = await reporter2.enqueue(sanitized)
    assert.equal(dupRes.queued, false)
    assert.equal(dupRes.reason, 'deduplicated')

    // 若 detectedGameVersion 从 null 升级为真实版本（或状态变更），去重键变化应放行补报
    const upgradedRes = await reporter2.enqueue({ ...sanitized, detectedGameVersion: '3.30.0h' })
    assert.equal(upgradedRes.queued, true)
    reporter2.stop()
  } finally {
    await fsp.rm(tempUserData, { recursive: true, force: true })
  }
})

test('LocalizationVersionMonitor：Steam 更新拦截、陈旧日志补报、云端覆盖抑制与市集兼容/不兼容双状态上报', async () => {
  const tempRoot = await makeTempDir('poe-ver-monitor-steam-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    const userDataPath = path.join(tempRoot, 'userdata')
    fs.mkdirSync(storageRoot, { recursive: true })
    const marketProfilePath = path.join(tempRoot, 'market-compatibility.json')
    writeMarketProfile(marketProfilePath, { buildId: '27317162', gameVersion: '3.30.0f', exeSha: HASH_A })

    const baseTime = new Date('2026-12-20T12:00:00Z')
    const newerTime = new Date('2026-12-20T12:05:00Z')
    const newestLogTime = new Date('2026-12-20T12:10:00Z')

    // 1. Steam StateFlags !== '4' 更新中途绝不上报
    const updatingFixture = writeSteamFixture(path.join(tempRoot, 'updating'), {
      buildId: '27400000',
      stateFlags: '1026'
    })
    const sentReports = []
    const mockReporter = {
      enqueue: async (report) => {
        const sanitized = buildSanitizedLocalizationVersionReport(report)
        if (!sanitized) return { queued: false, reason: 'invalid' }
        sentReports.push(sanitized)
        return { queued: true }
      },
      stop: () => {}
    }
    const monitor = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      telemetryReporter: mockReporter,
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'steam',
          executableSha256: HASH_C,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'compatible',
          marketFailureCode: null,
          marketBaselineBuildId: '27317162'
        })
      }
    })
    const updatingRes = await monitor.checkGameDirectory({ gameDirectory: updatingFixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(updatingRes.reported, false)
    assert.equal(updatingRes.reason, 'steam_updating')
    assert.equal(sentReports.length, 0)

    // 2. Steam 更新完成（27400000 > 27317162）但玩家未启动游戏 -> 旧日志 3.30.0f 被识别为陈旧置 null，先上报一次
    const liveFixture = writeSteamFixture(path.join(tempRoot, 'live'), {
      buildId: '27400000',
      stateFlags: '4',
      indexBytes: Buffer.from('steam-new-official-index'),
      exeBytes: Buffer.from('MZ-steam-new-exe'),
      logText: '2026/12/20 12:00:00 [INFO Client 1] User agent: PoE release/tags/3.30.0f Windows x64\n',
      logMtime: baseTime,
      exeMtime: newerTime,
      indexMtime: newerTime
    })
    // 写入旧版已应用记录（active.buildId = 27317162）
    const installRoot = resolveInstalledLocalizationRoot(storageRoot, liveFixture.gameDir)
    fs.mkdirSync(installRoot, { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'transaction-active.json'), JSON.stringify({
      version: 1,
      clientKind: 'steam',
      buildId: '27317162',
      outputHash: HASH_D,
      releaseId: 'rel-330f',
      generation: 'g-1',
      mode: 'simplified'
    }))

    const reporter = new LocalizationVersionTelemetryReporter({
      userDataPath,
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      auth: { getSession: async () => ({ uid: 'u1', accessToken: 'tok-1' }) },
      fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({}) }),
      appVersion: '2.7.0',
      runtimeMode: 'packaged',
      debounceMs: 5
    })
    const monitorLive = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      telemetryReporter: reporter,
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'steam',
          executableSha256: liveFixture.exeHash,
          currentIndexHash: liveFixture.indexHash,
          officialIndexHash: liveFixture.indexHash,
          hasManagedPatch: false,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'compatible',
          marketFailureCode: null,
          marketBaselineBuildId: '27317162'
        })
      }
    })

    const staleRes = await monitorLive.checkGameDirectory({ gameDirectory: liveFixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(staleRes.reported, true)
    assert.equal(staleRes.report.detectedGameVersion, null)
    assert.equal(staleRes.report.versionFingerprint, 'steam:build:27400000')
    assert.equal(staleRes.report.marketCompatibilityStatus, 'compatible')
    assert.equal(staleRes.report.marketFailureCode, null)
    assert.ok(staleRes.report.triggerReasons.includes('active_localization_overwritten'))
    assert.ok(staleRes.report.triggerReasons.includes('market_binary_updated'))
    await reporter.flush()

    // 3. 玩家启动游戏写入新日志 3.30.0g -> 去重键变更，自动补报带真实版本号的新报告
    fs.writeFileSync(liveFixture.logPath, '2026/12/20 12:10:00 [INFO Client 2] User agent: PoE release/tags/3.30.0g Windows x64\n')
    fs.utimesSync(liveFixture.logPath, newestLogTime, newestLogTime)
    const freshRes = await monitorLive.checkGameDirectory({ gameDirectory: liveFixture.gameDir, detectionSource: 'page_inspect' })
    assert.equal(freshRes.reported, true)
    assert.equal(freshRes.report.detectedGameVersion, '3.30.0g')
    assert.ok(freshRes.report.triggerReasons.includes('version_newer_than_dictionary'))
    await reporter.flush()

    // 4. 云端已发布 >= 3.30.0g 词库且 schema/market 均兼容 -> 直接跳过不上报
    const monitorCovered = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      telemetryReporter: mockReporter,
      downloader: { check: async () => ({ releaseId: 'rel-330g', gameVersion: '3.30.0g' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'steam',
          executableSha256: liveFixture.exeHash,
          currentIndexHash: liveFixture.indexHash,
          officialIndexHash: liveFixture.indexHash,
          hasManagedPatch: false,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'compatible',
          marketFailureCode: null,
          marketBaselineBuildId: '27317162'
        })
      }
    })
    const coveredRes = await monitorCovered.checkGameDirectory({ gameDirectory: liveFixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(coveredRes.reported, false)
    assert.equal(coveredRes.reason, 'covered_by_cloud_dictionary')

    // 5. 云端已发布 >= 3.30.0g 词库，但市集翻译 PE 不兼容 -> 仍必须上报（提示需发版适配市集）
    const monitorMarketBroken = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      telemetryReporter: mockReporter,
      downloader: { check: async () => ({ releaseId: 'rel-330g', gameVersion: '3.30.0g' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'steam',
          executableSha256: liveFixture.exeHash,
          currentIndexHash: liveFixture.indexHash,
          officialIndexHash: liveFixture.indexHash,
          hasManagedPatch: false,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'incompatible',
          marketFailureCode: 'function_mismatch:searchBuilder',
          marketBaselineBuildId: '27317162'
        })
      }
    })
    const marketBrokenRes = await monitorMarketBroken.checkGameDirectory({ gameDirectory: liveFixture.gameDir, detectionSource: 'market_poll' })
    assert.equal(marketBrokenRes.reported, true)
    assert.equal(marketBrokenRes.report.marketCompatibilityStatus, 'incompatible')
    assert.equal(marketBrokenRes.report.marketFailureCode, 'function_mismatch:searchBuilder')
    assert.ok(marketBrokenRes.report.triggerReasons.includes('market_binary_updated'))

    reporter.stop()
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('LocalizationVersionMonitor：Standalone 同版外部还原拦截、恒定指纹与 dat_schema_mismatch 上报', async () => {
  const tempRoot = await makeTempDir('poe-ver-monitor-standalone-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    fs.mkdirSync(storageRoot, { recursive: true })
    const fixture = writeStandaloneFixture(tempRoot, {
      logText: '2026/12/20 12:00:00 [INFO Client 1] User agent: PoE release/tags/3.30.0f Windows x64\n'
    })
    const installRoot = resolveInstalledLocalizationRoot(storageRoot, fixture.gameDir)
    fs.mkdirSync(installRoot, { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'baseline.json'), JSON.stringify({
      version: 1,
      clientKind: 'standalone',
      buildId: `ggpk-${HASH_A.slice(0, 16)}`,
      gameVersion: '3.30.0f',
      indexHash: HASH_A,
      indexFile: 'baselines/old.index.bin'
    }))
    fs.writeFileSync(path.join(installRoot, 'transaction-active.json'), JSON.stringify({
      version: 1,
      clientKind: 'standalone',
      buildId: `ggpk-${HASH_A.slice(0, 16)}`,
      outputHash: HASH_B,
      releaseId: 'rel-330f',
      generation: 'g-1',
      mode: 'simplified'
    }))

    const reported = []
    const mockReporter = {
      enqueue: async (report) => {
        const sanitized = buildSanitizedLocalizationVersionReport(report)
        assert.ok(sanitized)
        reported.push(sanitized)
        return { queued: true }
      },
      stop: () => {}
    }

    // 1. 同版本外部还原（currentIndexHash === baseline.indexHash）：绝不上报！
    const monitorRevert = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      telemetryReporter: mockReporter,
      hashGgpkIndexImpl: () => ({ indexHash: HASH_A, location: { hasPoeHelperDir: false } }),
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) }
    })
    const revertRes = await monitorRevert.checkGameDirectory({ gameDirectory: fixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(revertRes.reported, false)
    assert.equal(revertRes.reason, 'standalone_external_revert')
    assert.equal(reported.length, 0)

    // 2. 官网版升级到新版本（未打补丁 HASH_C + dat_schema_mismatch），指纹优先取 PathOfExile_x64.exe
    fs.writeFileSync(fixture.logPath, '2026/12/21 12:00:00 [INFO Client 2] User agent: PoE release/tags/3.30.0g Windows x64\n')
    const monitorUpgraded = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      telemetryReporter: mockReporter,
      hashGgpkIndexImpl: () => ({ indexHash: HASH_C, location: { hasPoeHelperDir: false } }),
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'standalone',
          executableSha256: fixture.x64ExeHash,
          currentIndexHash: HASH_C,
          officialIndexHash: HASH_C,
          hasManagedPatch: false,
          localizationSchemaStatus: 'schema_mismatch',
          mismatchedTables: ['ClientStrings', 'Mods'],
          marketCompatibilityStatus: 'not_applicable',
          marketFailureCode: null
        })
      }
    })
    const upRes = await monitorUpgraded.checkGameDirectory({ gameDirectory: fixture.gameDir, detectionSource: 'apply_scan' })
    assert.equal(upRes.reported, true)
    assert.equal(upRes.report.clientKind, 'standalone')
    assert.equal(upRes.report.buildId, null)
    assert.equal(upRes.report.marketBaselineBuildId, null)
    assert.equal(upRes.report.marketCompatibilityStatus, 'not_applicable')
    assert.equal(upRes.report.marketFailureCode, null)
    assert.equal(upRes.report.localizationSchemaStatus, 'schema_mismatch')
    assert.deepEqual(upRes.report.mismatchedTables, ['ClientStrings', 'Mods'])
    assert.equal(upRes.report.versionFingerprint, `standalone:${fixture.x64ExeHash.slice(0, 12)}:${HASH_C.slice(0, 12)}`)

    // 3. 用旧词库重打汉化后（currentIndexHash === active.outputHash = HASH_D, baseline.indexHash = HASH_C），官方指纹保持完全一致！
    fs.writeFileSync(path.join(storageRoot, 'channel.json'), JSON.stringify({
      envelope: { manifest: { releaseId: 'rel-330f', gameVersion: '3.30.0f' } }
    }))
    fs.writeFileSync(path.join(installRoot, 'baseline.json'), JSON.stringify({
      version: 1,
      clientKind: 'standalone',
      buildId: `ggpk-${HASH_C.slice(0, 16)}`,
      gameVersion: '3.30.0g',
      indexHash: HASH_C,
      indexFile: 'baselines/new.index.bin'
    }))
    fs.writeFileSync(path.join(installRoot, 'transaction-active.json'), JSON.stringify({
      version: 1,
      clientKind: 'standalone',
      buildId: `ggpk-${HASH_C.slice(0, 16)}`,
      outputHash: HASH_D,
      releaseId: 'rel-330f',
      generation: 'g-2',
      mode: 'simplified'
    }))
    const monitorPatched = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      telemetryReporter: mockReporter,
      hashGgpkIndexImpl: () => ({ indexHash: HASH_D, location: { hasPoeHelperDir: true } }),
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'standalone',
          executableSha256: fixture.x64ExeHash,
          currentIndexHash: HASH_D,
          officialIndexHash: HASH_C,
          hasManagedPatch: true,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'not_applicable',
          marketFailureCode: null
        })
      }
    })
    const patchedRes = await monitorPatched.checkGameDirectory({ gameDirectory: fixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(patchedRes.reported, true)
    assert.equal(patchedRes.report.versionFingerprint, upRes.report.versionFingerprint)
    assert.equal(patchedRes.report.officialIndexHash, HASH_C)
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('LocalizationVersionMonitor：startup_check 严格限定已启用/已配置多语言客户端，不扫无关目录与国服', async () => {
  const tempRoot = await makeTempDir('poe-ver-monitor-scope-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    fs.mkdirSync(storageRoot, { recursive: true })
    const untouchedSteam = writeSteamFixture(path.join(tempRoot, 'untouched'), {
      buildId: '27400000',
      stateFlags: '4'
    })
    // 配置了目录但 preferredMode=null 且无 active/baseline 且 market autoEnabled=false -> 不应扫描
    fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
      clientKind: 'steam',
      gameDirectory: untouchedSteam.gameDir,
      gameDirectories: { steam: untouchedSteam.gameDir, standalone: '' },
      preferredMode: null,
      preferredModes: { steam: null, standalone: null }
    }))
    const reported = []
    const monitor = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      telemetryReporter: { enqueue: async (r) => { reported.push(r); return { queued: true } }, stop: () => {} },
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) }
    })
    const res1 = await monitor.checkConfiguredInstallations({ detectionSource: 'startup_check' })
    assert.equal(res1.length, 0)
    assert.equal(reported.length, 0)

    // 开启 market-settings.json autoEnabled=true -> 立即纳入 startup_check
    fs.writeFileSync(path.join(storageRoot, 'market-settings.json'), JSON.stringify({ autoEnabled: true }))
    const marketProfilePath = path.join(tempRoot, 'market-compatibility.json')
    writeMarketProfile(marketProfilePath, { buildId: '27317162', gameVersion: '3.30.0f', exeSha: HASH_A })
    const monitor2 = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      telemetryReporter: { enqueue: async (r) => { reported.push(r); return { queued: true } }, stop: () => {} },
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: { available: () => false }
    })
    const res2 = await monitor2.checkConfiguredInstallations({ detectionSource: 'startup_check' })
    assert.equal(res2.length, 1)
    assert.equal(res2[0].reported, true)
    assert.equal(reported[0].localizationSchemaStatus, 'check_deferred')
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('LocalizationService onVersionEvent 联动：scan 完成与 dat_schema_mismatch 失败均触发 apply_scan 回调', async () => {
  const tempRoot = await makeTempDir('poe-loc-svc-hook-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    const fixture = writeSteamFixture(tempRoot, { buildId: '27400000', stateFlags: '4' })
    const events = []

    const svc = new LocalizationService({
      storageRoot,
      serverId: 'international',
      executable: '',
      discover: async () => [{
        clientKind: 'steam',
        gameDirectory: fixture.gameDir,
        indexPath: fixture.indexPath,
        manifestPath: fixture.manifestPath,
        buildId: '27400000',
        stateFlags: 4
      }],
      helper: {
        available: () => true,
        run: async () => {
          throw Object.assign(new Error('DAT schema row size does not match file'), {
            code: 'LOCALIZATION_FAILED',
            reasonCode: 'dat_schema_mismatch',
            phase: 'scan'
          })
        }
      },
      onVersionEvent: (payload) => { events.push(payload) }
    })

    await assert.rejects(() => svc.scan({ clientKind: 'steam', gameDirectory: fixture.gameDir }), /DAT schema/)
    assert.equal(events.length, 1)
    assert.equal(events[0].errorReasonCode, 'dat_schema_mismatch')
    assert.equal(events[0].detectionSource, 'apply_scan')
    assert.equal(events[0].clientKind, 'steam')
    // 3. P2-1: dat_probe_mismatch（第三方汉化改写英文表）不得误标为 explicitSchemaError / schema_mismatch
    await assert.rejects(() => new LocalizationService({
      storageRoot,
      serverId: 'international',
      executable: '',
      discover: async () => [{
        clientKind: 'steam',
        gameDirectory: fixture.gameDir,
        indexPath: fixture.indexPath,
        manifestPath: fixture.manifestPath,
        buildId: '27400000',
        stateFlags: 4
      }],
      helper: {
        available: () => true,
        run: async () => {
          throw Object.assign(new Error('DAT full-string probe mismatch'), {
            code: 'LOCALIZATION_FAILED',
            reasonCode: 'dat_probe_mismatch',
            phase: 'scan'
          })
        }
      },
      onVersionEvent: (payload) => { events.push(payload) }
    }).scan({ clientKind: 'steam', gameDirectory: fixture.gameDir }), /DAT full-string/)
    assert.equal(events.length, 1)
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('P0-1 回归：游戏每秒写日志 + MarketLocalizationService 连续 3 次 tick() 仅拉起 LocalizationHelper 1 次', async () => {
  const tempRoot = await makeTempDir('poe-p0-poll-throttle-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    fs.mkdirSync(storageRoot, { recursive: true })
    const marketProfilePath = path.join(tempRoot, 'market-compatibility.json')
    writeMarketProfile(marketProfilePath, { buildId: '27317162', gameVersion: '3.30.0f', exeSha: HASH_A })

    const t0 = new Date('2026-12-20T12:00:00Z')
    const fixture = writeSteamFixture(tempRoot, {
      buildId: '27400999',
      stateFlags: '4',
      logText: '2026/12/20 12:00:00 [INFO Client 1] User agent: PoE release/tags/3.30.0g Windows x64\n',
      logMtime: t0,
      exeMtime: t0,
      indexMtime: t0
    })

    let nowMs = 1_700_000_000_000
    let helperSpawnCount = 0
    let notifyCount = 0
    const monitor = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      now: () => nowMs,
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => {
          helperSpawnCount += 1
          return {
            clientKind: 'steam',
            executableSha256: fixture.exeHash,
            currentIndexHash: fixture.indexHash,
            officialIndexHash: fixture.indexHash,
            hasManagedPatch: false,
            localizationSchemaStatus: 'compatible',
            mismatchedTables: [],
            marketCompatibilityStatus: 'incompatible',
            marketFailureCode: 'function_mismatch:searchBuilder',
            marketBaselineBuildId: '27317162'
          }
        }
      },
      telemetryReporter: { enqueue: async () => ({ queued: true }), stop: () => {} }
    })

    const pendingChecks = []
    const marketService = new MarketLocalizationService({
      executable: path.join(tempRoot, 'LocalizationHelper.exe'),
      catalogPath: path.join(tempRoot, 'catalog.json'),
      storageRoot,
      serverId: 'international',
      platform: 'win32',
      now: () => nowMs,
      versionCheckCooldownMs: 60_000,
      processProbe: async () => [4321],
      localization: {
        getStatus: () => ({
          busy: false,
          closing: false,
          clientKind: 'steam',
          mode: null,
          mappingState: 'unavailable',
          gameDirectory: fixture.gameDir
        })
      },
      onVersionCheck: (payload) => {
        notifyCount += 1
        const p = monitor.checkGameDirectory(payload)
        pendingChecks.push(p)
        return p
      },
      setTimeoutFn: () => 0,
      clearTimeoutFn: () => {}
    })
    marketService.state.autoEnabled = true
    marketService.generation = 1

    // 连续 3 次 1s tick，且每次游戏都向 LatestClient.txt 追加进图日志并推进 mtime
    for (let i = 1; i <= 3; i += 1) {
      nowMs += 1000
      const logTime = new Date(t0.getTime() + i * 1000)
      fs.appendFileSync(fixture.logPath, `2026/12/20 12:00:0${i} [INFO Client 1] You have entered Lioneye's Watch.\n`)
      fs.utimesSync(fixture.logPath, logTime, logTime)
      await marketService.tick(1)
    }
    await Promise.all(pendingChecks)
    assert.equal(notifyCount, 1)
    assert.equal(helperSpawnCount, 1)

    // 即使跳过 MarketLocalizationService 冷却，直接再调 monitor（含重复 explicitMarketError + 持续追加日志），依然命中缓存，helper 仅 1 次！
    nowMs += 65_000
    const logTime4 = new Date(t0.getTime() + 65_000)
    fs.appendFileSync(fixture.logPath, '2026/12/20 12:01:05 [INFO Client 1] You have entered Oriath.\n')
    fs.utimesSync(fixture.logPath, logTime4, logTime4)
    await monitor.checkGameDirectory({
      gameDirectory: fixture.gameDir,
      clientKind: 'steam',
      detectionSource: 'market_poll',
      marketError: Object.assign(new Error('市集结构无法确认兼容'), { reasonCode: 'function_mismatch:searchBuilder' })
    })
    assert.equal(helperSpawnCount, 1)
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('P1-2 回归：跨格式 web_root 3.30.0.10.2 对比云端 3.30.0f 不被误判为 covered_by_cloud_dictionary', async () => {
  const tempRoot = await makeTempDir('poe-p1-cross-format-')
  try {
    const storageRoot = path.join(tempRoot, 'localization')
    fs.mkdirSync(storageRoot, { recursive: true })
    const marketProfilePath = path.join(tempRoot, 'market-compatibility.json')
    writeMarketProfile(marketProfilePath, { buildId: '27317162', gameVersion: '3.30.0f', exeSha: HASH_A })

    const t0 = new Date('2026-12-20T12:00:00Z')
    const fixture = writeSteamFixture(tempRoot, {
      buildId: '27400999',
      stateFlags: '4',
      logText: '2026/12/20 12:00:00 [INFO Client 1] Web root: https://patch.poecdn.com/3.30.0.10.2/\n',
      logMtime: t0,
      exeMtime: t0,
      indexMtime: t0
    })

    const reported = []
    const monitor = new LocalizationVersionMonitor({
      serverId: 'international',
      storageRoot,
      marketProfilePath,
      downloader: { check: async () => ({ releaseId: 'rel-330f', gameVersion: '3.30.0f' }) },
      helper: {
        available: () => true,
        run: async () => ({
          clientKind: 'steam',
          executableSha256: fixture.exeHash,
          currentIndexHash: fixture.indexHash,
          officialIndexHash: fixture.indexHash,
          hasManagedPatch: false,
          localizationSchemaStatus: 'compatible',
          mismatchedTables: [],
          marketCompatibilityStatus: 'compatible',
          marketFailureCode: null,
          marketBaselineBuildId: '27317162'
        })
      },
      telemetryReporter: { enqueue: async (r) => { reported.push(r); return { queued: true } }, stop: () => {} }
    })

    const res = await monitor.checkGameDirectory({ gameDirectory: fixture.gameDir, detectionSource: 'startup_check' })
    assert.equal(res.reported, true)
    assert.equal(reported.length, 1)
    assert.equal(reported[0].detectedGameVersion, '3.30.0.10.2')
    assert.equal(reported[0].versionFingerprint, 'steam:build:27400999')
    assert.ok(reported[0].triggerReasons.includes('market_binary_updated'))
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('P2-4 回归：TelemetryReporter 在途期间同 dedupKey 合并增量不被成功回调删除', async () => {
  const tempUserData = await makeTempDir('poe-p2-inflight-merge-')
  try {
    let releaseFirstSend
    const firstSendBlocked = new Promise((resolve) => { releaseFirstSend = resolve })
    const sentBodies = []
    const reporter = new LocalizationVersionTelemetryReporter({
      userDataPath: tempUserData,
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      auth: { getSession: async () => ({ uid: 'u1', accessToken: 'tok-1' }) },
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body)
        sentBodies.push(body)
        if (sentBodies.length === 1) await firstSendBlocked
        return { status: 200, ok: true, json: async () => ({ ok: true }) }
      },
      appVersion: '2.7.0',
      runtimeMode: 'packaged',
      debounceMs: 5
    })

    const baseReport = {
      clientKind: 'steam',
      versionFingerprint: 'steam:build:27400000',
      detectedGameVersion: '3.30.0g',
      buildId: '27400000',
      executableSha256: HASH_A,
      officialIndexHash: HASH_B,
      dictionaryReleaseId: 'rel-330f',
      dictionaryGameVersion: '3.30.0f',
      marketBaselineBuildId: '27317162',
      triggerReasons: ['version_newer_than_dictionary'],
      localizationSchemaStatus: 'compatible',
      mismatchedTables: [],
      marketCompatibilityStatus: 'compatible',
      marketFailureCode: null,
      detectionSource: 'startup_check'
    }

    await reporter.enqueue(baseReport)
    const flushPromise = reporter.flush()
    // 等待第一次请求真正发出进入 in-flight
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(sentBodies.length, 1)

    // 在途期间同 key 合并新增 triggerReason
    await reporter.enqueue({
      ...baseReport,
      triggerReasons: ['active_localization_overwritten', 'market_binary_updated']
    })
    releaseFirstSend()
    await flushPromise

    // 增量对象必须保留在 pendingByKey 中，后续 flush 能补发出去
    assert.equal(reporter.pendingByKey.size, 1)
    const flush2 = await reporter.flush()
    assert.equal(flush2.sent, 1)
    assert.equal(sentBodies.length, 2)
    assert.deepEqual(sentBodies[1].reports[0].triggerReasons, [
      'version_newer_than_dictionary',
      'active_localization_overwritten',
      'market_binary_updated'
    ])
    reporter.stop()
  } finally {
    await fsp.rm(tempUserData, { recursive: true, force: true })
  }
})

test('LocalizationHelper.exe 原生 self-test 与 probe-compatibility 子命令只读实测（含损坏索引降级 check_deferred）', async () => {
  const helperExe = path.resolve('.runtime/localization-helper/LocalizationHelper.exe')
  if (!fs.existsSync(helperExe)) {
    return
  }
  const selfTest = spawnSync(helperExe, [], {
    input: `${JSON.stringify({ protocolVersion: 1, operation: 'self-test' })}\n`,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000
  })
  assert.equal(selfTest.status, 0, selfTest.stderr || selfTest.stdout)
  const resultLine = String(selfTest.stdout || '').trim().split(/\r?\n/).at(-1)
  const payload = JSON.parse(resultLine)
  assert.equal(payload.success, true)
  assert.equal(payload.data.passed, true)
  assert.ok(Number(payload.data.compatibilityProbeCases) >= 10, `expected compatibilityProbeCases >= 10, got ${payload.data.compatibilityProbeCases}`)

  // P1-1: 损坏的 Bundles2/_.index.bin 必须返回 check_deferred + 空 mismatchedTables，且退出码 0
  const tempRoot = await makeTempDir('poe-corrupt-index-cli-')
  try {
    const fixture = writeSteamFixture(tempRoot, {
      buildId: '27400000',
      stateFlags: '4',
      indexBytes: Buffer.from([1, 2, 3, 4, 5, 6, 7])
    })
    const cli = spawnSync(helperExe, ['probe-compatibility', '--game', fixture.gameDir, '--client-kind', 'steam'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000
    })
    assert.equal(cli.status, 0, cli.stderr || cli.stdout)
    const cliResult = JSON.parse(String(cli.stdout || '').trim().split(/\r?\n/).at(-1))
    assert.equal(cliResult.success, true)
    assert.equal(cliResult.data.localizationSchemaStatus, 'check_deferred')
    assert.deepEqual(cliResult.data.mismatchedTables, [])
    assert.equal(typeof cliResult.data.detectedGameVersionLogMtimeMs, 'number')
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})
