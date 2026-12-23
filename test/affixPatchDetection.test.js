import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  detectGameClientKind,
  discoverCnGames,
  inspectCnGame,
  inspectGameClient,
  inspectStandaloneGame,
  isTencentCnDirectory
} from '../electron/modules/localization/clientInstallation.js'
import { detectGameDpi } from '../electron/modules/system/gameDpi.js'
import { resolveGameDirectoryForAffixCheck } from '../electron/modules/affixPatch/directoryResolver.js'
import {
  computePatchSignatureHash,
  evaluatePatchInspection,
  isGreenMaskColorTag
} from '../electron/modules/affixPatch/evaluator.js'
import {
  AffixPatchTelemetryReporter,
  buildSanitizedAffixPatchReport,
  containsForbiddenPrivacyText,
  sanitizeRuntimeHeaderShape,
  sanitizeRuntimeModPattern
} from '../electron/modules/affixPatch/telemetryReporter.js'
import { AffixPatchDetectionService } from '../electron/modules/affixPatch/service.js'
import {
  evaluateTextureQualityValue,
  parseDisplayTextureQuality,
  readIniGraphicsConfig
} from '../electron/modules/affixPatch/iniInspector.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { healthActionForItem } from '../src/domains/dashboard/healthActions.js'

async function makeTempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

function createFakeFs(existingPaths = []) {
  const normalized = new Set(existingPaths.map(p => path.resolve(p).toLowerCase()))
  return (target) => normalized.has(path.resolve(target).toLowerCase())
}

test('国服 WeGame 客户端识别纠偏：支持 PathOfExile_x64.exe + WeGame 特征并阻断国际服汉化写入', async () => {
  const cnRoot = path.resolve('E:\\WeGameApps\\流放之路')
  const existsCn = createFakeFs([
    cnRoot,
    path.join(cnRoot, 'PathOfExile_x64.exe'),
    path.join(cnRoot, 'Bundles2', '_.index.bin'),
    path.join(cnRoot, 'wegame.ini'),
    path.join(cnRoot, 'AntiCheatExpert'),
    path.join(cnRoot, 'PathOfExile_x64Base.dll')
  ])

  assert.equal(isTencentCnDirectory(cnRoot, { exists: existsCn }), true)
  assert.equal(detectGameClientKind(cnRoot, { exists: existsCn }), 'wegame_cn')

  const inspected = inspectCnGame(cnRoot, { exists: existsCn })
  assert.equal(inspected.clientKind, 'wegame_cn')
  assert.equal(inspected.executablePath, path.join(cnRoot, 'PathOfExile_x64.exe'))

  // 国际服汉化写入校验必须拒绝 WeGame 国服目录（即使无 Tencent 后缀）
  assert.throws(
    () => inspectGameClient(cnRoot, { exists: existsCn }),
    /国服客户端.*仅支持国际服/
  )
  assert.throws(
    () => inspectStandaloneGame(cnRoot, { exists: existsCn }),
    /国服客户端.*仅支持国际服/
  )

  // discoverCnGames 读取 HKCU\Software\Tencent\流放之路（InstallPath / setup_x64）
  const discovered = await discoverCnGames({
    platform: 'win32',
    exists: existsCn,
    execFileImpl: async () => ({
      stdout: [
        'HKEY_CURRENT_USER\\Software\\Tencent\\流放之路',
        `    InstallPath    REG_SZ    ${cnRoot}`,
        `    setup_x64    REG_SZ    ${path.join(cnRoot, 'PathOfExile_x64.exe')}`
      ].join('\r\n')
    })
  })
  assert.equal(discovered.length, 1)
  assert.equal(discovered[0].gameDirectory, cnRoot)
  assert.equal(discovered[0].clientKind, 'wegame_cn')
})

test('detectGameDpi 透出已读取的 executablePath 与 processName', async () => {
  const res = await detectGameDpi({
    pythonPath: 'python',
    platform: 'win32',
    currentServerId: 'cn',
    execFileImpl: async () => ({
      stdout: JSON.stringify([{
        title: '流放之路',
        processName: 'PathOfExile_x64.exe',
        executablePath: 'E:\\WeGameApps\\流放之路\\PathOfExile_x64.exe',
        foreground: true,
        minimized: false,
        area: 1920 * 1080,
        dpi: 96,
        style: 0x00C00000,
        windowRect: { left: 0, top: 0, right: 1920, bottom: 1080 },
        clientRect: { left: 0, top: 0, right: 1920, bottom: 1080 },
        monitorRect: { left: 0, top: 0, right: 1920, bottom: 1080 },
        notificationState: 5
      }])
    })
  })
  assert.equal(res.found, true)
  assert.equal(res.executablePath, 'E:\\WeGameApps\\流放之路\\PathOfExile_x64.exe')
  assert.equal(res.processName, 'PathOfExile_x64.exe')
})

test('游戏目录自动定位按当前区服分流且遵循优先级（零跨服误认）', async () => {
  const cnDir = path.resolve('E:\\WeGameApps\\流放之路')
  const steamDir = path.resolve('E:\\SteamLibrary\\steamapps\\common\\Path of Exile')
  const exists = createFakeFs([
    cnDir,
    path.join(cnDir, 'Bundles2', '_.index.bin'),
    path.join(cnDir, 'wegame.ini'),
    path.join(cnDir, 'logs', 'Client.txt'),
    steamDir,
    path.join(steamDir, 'Bundles2', '_.index.bin'),
    path.join(steamDir, 'PathOfExileSteam.exe')
  ])

  // 国服：Client.txt 反推
  const fromLog = await resolveGameDirectoryForAffixCheck({
    serverId: 'cn',
    clientEventsService: { snapshot: () => ({ logPath: path.join(cnDir, 'logs', 'Client.txt') }) },
    discoverCn: async () => [],
    exists
  })
  assert.equal(fromLog?.gameDirectory, cnDir)
  assert.equal(fromLog?.source, 'client_log')

  // 国服：注册表发现
  const fromReg = await resolveGameDirectoryForAffixCheck({
    serverId: 'cn',
    discoverCn: async () => [{ gameDirectory: cnDir, clientKind: 'wegame_cn' }],
    exists
  })
  assert.equal(fromReg?.gameDirectory, cnDir)
  assert.equal(fromReg?.source, 'wegame_registry')

  // 国际服：绝不把国服目录当成国际服目录
  const intlFromSaved = await resolveGameDirectoryForAffixCheck({
    serverId: 'international',
    localizationService: { getStatus: () => ({ gameDirectory: cnDir, gameDirectories: { steam: steamDir } }) },
    discoverIntl: async () => [],
    exists
  })
  assert.equal(intlFromSaved?.gameDirectory, steamDir)
  assert.equal(intlFromSaved?.clientKind, 'steam')
  assert.equal(intlFromSaved?.source, 'localization_config')
})

test('evaluator 判定边界：原版/自有汉化/已兼容纯文本补丁为 ready，未支持颜色/字号/词缀头/改写为 attention', async () => {
  const { catalog } = await loadTradeCatalog()

  // 1) 原版国服 -> ready
  const vanilla = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0e',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    colorTags: [],
    headerSamples: [
      { id: 'ModDescriptionLinePrefix', en: 'Prefix Modifier "{0}"', cn: '前缀属性 "{0}"' },
      { id: 'ModDescriptionLineSuffix', en: 'Suffix Modifier "{0}"', cn: '后缀属性 "{0}"' }
    ],
    csdSuspicious: [],
    csdSamples: [
      { file: 'stat_descriptions.csd', statIds: ['base_maximum_life'], en: '+{0} to maximum Life', cn: '最大生命 +{0}' }
    ],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyRerollRare', en: 'Chaos Orb', cn: '混沌石', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog })
  assert.equal(vanilla.status, 'ready')
  assert.equal(vanilla.compatibility, 'vanilla')

  // 2) 国际服助手自有受管汉化 -> ready (official_localization)
  const ownLoc = evaluatePatchInspection({
    clientKind: 'steam',
    gameVersion: '3.30.0f',
    indexHash: 'abc123',
    managed: { hasPoEHelper: true, hasLibGgpk3: false, targetFilesInPoEHelper: 5 },
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: []
  }, {
    serverMode: 'international',
    localizationState: { applied: true, indexHash: 'abc123' }
  })
  assert.equal(ownLoc.status, 'ready')
  assert.equal(ownLoc.compatibility, 'official_localization')

  // 3) 已被现有清洗规则兼容的纯文本补丁 -> ready (compatible_patch)
  const compatible = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0e',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    colorTags: [],
    headerSamples: [
      { id: 'ModDescriptionLinePrefix', en: 'Prefix Modifier "{0}"', cn: '▲ 前缀词缀 "{0}"' }
    ],
    csdSuspicious: [
      { file: 'stat_descriptions.csd', statIds: ['base_maximum_life'], en: '+{0} to maximum Life', cn: '▲ 最大生命 +{0} [T1](★100)', extraNewline: false }
    ],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyRerollRare', en: 'Chaos Orb', cn: '✿ 混沌石 =1C', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog })
  assert.equal(compatible.status, 'ready')
  assert.equal(compatible.compatibility, 'compatible_patch')

  // 4) 绿色改色 + 字号修改 + 未适配词缀头 + 未清洗装饰 + 地图底材改写 -> attention
  assert.equal(isGreenMaskColorTag('<rgb(0,255,0)>'), true)
  assert.equal(isGreenMaskColorTag('<rgb(255,120,0)>'), false)

  const unsupported = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0e',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    colorTags: [
      { file: 'map_stat_descriptions.csd', tag: '<rgb(0,255,0)>', count: 42, sampleCn: '<rgb(0,255,0)>{玩家受到元素要害诅咒}' },
      { file: 'chest_stat_descriptions.csd', tag: '<size:32>', count: 8, sampleCn: '<size:32>{额外掉落}' }
    ],
    headerSamples: [
      { id: 'ModDescriptionLinePrefix', en: 'Prefix Modifier "{0}"', cn: '上级词条 "{0}"' }
    ],
    csdSuspicious: [
      { file: 'map_stat_descriptions.csd', statIds: ['map_monsters_reflect_%_elemental_damage'], en: 'Monsters reflect #% of Elemental Damage', cn: '【危险】元素反伤 {0}%', extraNewline: false }
    ],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Maps/MapWorldsSanctuary', en: 'Sanctuary Map', cn: '【T17】没落圣所', kind: 'map' }
    ]
  }, { serverMode: 'cn', catalog })

  assert.equal(unsupported.status, 'attention')
  assert.ok(unsupported.issueFlags.includes('green_color_mask'))
  assert.ok(unsupported.issueFlags.includes('font_size_tag'))
  assert.ok(unsupported.issueFlags.includes('unsupported_header'))
  assert.ok(unsupported.issueFlags.includes('unstripped_decoration'))
  assert.ok(unsupported.issueFlags.includes('base_name_rewritten'))
  assert.match(unsupported.patchSignatureHash, /^[0-9a-f]{64}$/)
  assert.ok(unsupported.affectedModules.includes('玩法洗词'))
  assert.ok(unsupported.affectedModules.includes('查价'))

  // 签名跨设备/跨顺序稳定性校验
  const hashA = computePatchSignatureHash({
    issueFlags: ['green_color_mask', 'font_size_tag'],
    samples: {
      colorTags: [
        { file: 'map_stat_descriptions.csd', tag: '<rgb(0,255,0)>' },
        { file: 'chest_stat_descriptions.csd', tag: '<size:32>' }
      ]
    }
  })
  const hashB = computePatchSignatureHash({
    issueFlags: ['font_size_tag', 'green_color_mask'],
    samples: {
      colorTags: [
        { file: 'chest_stat_descriptions.csd', tag: '<SIZE:32>' },
        { file: 'map_stat_descriptions.csd', tag: '<RGB(0,255,0)>' }
      ]
    }
  })
  assert.equal(hashA, hashB)
})

test('AffixPatchDetectionService 缓存命中、ruleSeq/文件变更失效、忽略持久化与旧组件静默降级', async () => {
  const tempRoot = await makeTempDir('affix-patch-svc-')
  const gameDir = path.join(tempRoot, 'WeGamePoE')
  const userDataDir = path.join(tempRoot, 'userData')
  const bundlesDir = path.join(gameDir, 'Bundles2')
  await fsp.mkdir(bundlesDir, { recursive: true })
  const indexFile = path.join(bundlesDir, '_.index.bin')
  const bundleFile = path.join(bundlesDir, 'sample.bundle.bin')
  await fsp.writeFile(indexFile, 'index-v1')
  await fsp.writeFile(bundleFile, 'bundle-v1')
  await fsp.writeFile(path.join(gameDir, 'wegame.ini'), 'cn=1')

  const indexStat = await fsp.stat(indexFile)
  const bundleStat = await fsp.stat(bundleFile)

  let helperCalls = 0
  let currentRuleSeq = 2026122301
  let currentTag = '<rgb(0,255,0)>'

  const fakeHelper = {
    available: () => true,
    async run(op) {
      assert.equal(op, 'inspect-patches')
      helperCalls += 1
      const curIdx = await fsp.stat(indexFile)
      const curBun = await fsp.stat(bundleFile)
      return {
        clientKind: 'wegame_cn',
        gameVersion: '3.30.0e',
        indexSource: 'bundles2',
        indexHash: 'hash1',
        indexFingerprint: { size: curIdx.size, mtimeMs: Math.trunc(curIdx.mtimeMs) },
        touchedBundles: [{ relativePath: 'sample.bundle.bin', size: curBun.size, mtimeMs: Math.trunc(curBun.mtimeMs) }],
        managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
        colorTags: [{ file: 'map_stat_descriptions.csd', tag: currentTag, count: 10, sampleCn: `${currentTag}{测试}` }],
        headerSamples: [],
        csdSuspicious: [],
        csdSamples: [],
        baseItemSamples: []
      }
    }
  }

  const service = new AffixPatchDetectionService({
    userDataPath: userDataDir,
    serverId: 'cn',
    helperClient: fakeHelper,
    analysisRules: { getStatus: () => ({ activeRuleSeq: currentRuleSeq }) },
    directoryResolver: async () => ({ gameDirectory: gameDir, clientKind: 'wegame_cn', source: 'wegame_registry' })
  })

  try {
    // 1) 首次冷扫
    const first = await service.checkInBackground({ force: false })
    assert.equal(first.status, 'attention')
    assert.equal(helperCalls, 1)
    assert.equal(first.fromCache, false)

    // 2) 二次检查命中缓存（不调用 helper）
    const second = await service.checkInBackground({ force: false })
    assert.equal(helperCalls, 1)
    assert.equal(second.fromCache, true)
    assert.equal(second.status, 'attention')

    // 3) 用户点击「已知悉，当前补丁不再提醒」后顶部隐藏（ready + dismissed=true）
    const dismissedRes = await service.dismissCurrentPatch()
    assert.equal(dismissedRes.dismissed, true)
    assert.equal(service.getHealthItem().status, 'ready')
    assert.equal(service.getHealthItem().dismissed, true)

    // 4) 重启后同补丁签名仍保持忽略
    const service2 = new AffixPatchDetectionService({
      userDataPath: userDataDir,
      serverId: 'cn',
      helperClient: fakeHelper,
      analysisRules: { getStatus: () => ({ activeRuleSeq: currentRuleSeq }) },
      directoryResolver: async () => ({ gameDirectory: gameDir, clientKind: 'wegame_cn', source: 'wegame_registry' })
    })
    const afterRestart = await service2.checkInBackground({ force: false })
    assert.equal(helperCalls, 1)
    assert.equal(afterRestart.status, 'ready')
    assert.equal(afterRestart.dismissed, true)

    // 5) 手动重检（force=true）解除忽略并重新拉起提醒
    const forced = await service2.checkInBackground({ force: true })
    assert.equal(helperCalls, 2)
    assert.equal(forced.status, 'attention')
    assert.equal(forced.dismissed, false)

    // 6) 再次忽略后，模拟包文件变化且补丁签名变化 -> 自动失效缓存并解除忽略
    await service2.dismissCurrentPatch()
    assert.equal(service2.getHealthItem().status, 'ready')
    await fsp.writeFile(bundleFile, 'bundle-v2-changed-size')
    currentTag = '<rgb(0,220,10)>'
    const afterBundleChange = await service2.checkInBackground({ force: false })
    assert.equal(helperCalls, 3)
    assert.equal(afterBundleChange.status, 'attention')
    assert.equal(afterBundleChange.dismissed, false)

    // 7) analysisRules ruleSeq 变化触发缓存失效
    currentRuleSeq += 1
    await service2.checkInBackground({ force: false })
    assert.equal(helperCalls, 4)

    // 8) 旧版 helper 不支持 inspect-patches 或 WeGame 占锁时静默降级不抛错
    const legacyService = new AffixPatchDetectionService({
      userDataPath: path.join(tempRoot, 'userDataLegacy'),
      serverId: 'cn',
      helperClient: {
        available: () => true,
        async run() {
          throw Object.assign(new Error('Unsupported operation'), { code: 'LOCALIZATION_FAILED', reasonCode: 'data_invalid' })
        }
      },
      directoryResolver: async () => ({ gameDirectory: gameDir, clientKind: 'wegame_cn', source: 'wegame_registry' })
    })
    const legacyItem = await legacyService.checkInBackground({ force: true })
    assert.equal(legacyItem.status, 'ready')
    assert.equal(legacyItem.compatibility, 'skipped_busy_or_legacy')
    assert.ok(indexStat.size > 0 && bundleStat.size > 0)
  } finally {
    service.dispose()
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('脱敏样本自动上报完整闭环：契约校验、四道隐私隔离、去重持久化、503重试与400丢弃', async () => {
  const tempRoot = await makeTempDir('affix-patch-telemetry-')
  const receivedRequests = []
  let nextStatus = 200
  let nextBody = { ok: true, accepted: 1, deduplicated: 0 }

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      receivedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        byteLength: Buffer.byteLength(raw, 'utf8'),
        body: JSON.parse(raw)
      })
      res.writeHead(nextStatus, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(nextBody))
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
    async getSession() {
      return { accessToken: 'anon-device-token-xyz' }
    },
    invalidate() {}
  }

  try {
    // 隐私拦截单测
    assert.equal(containsForbiddenPrivacyText('E:\\WeGameApps\\流放之路'), true)
    assert.equal(containsForbiddenPrivacyText('\\\\fileserver\\share'), true)
    assert.equal(containsForbiddenPrivacyText('/Users/alice/poe'), true)
    assert.equal(containsForbiddenPrivacyText('Note: ~price 10 chaos'), true)
    assert.equal(sanitizeRuntimeHeaderShape('{ 上级前缀 "残忍的" (T1) }'), '{ 上级前缀 "" (T#) }')
    assert.equal(sanitizeRuntimeModPattern('【危险】元素反伤 18(15-20)%'), '【危险】元素反伤 #%')
    assert.equal(sanitizeRuntimeModPattern('Note: ~b/o 5 divine'), '')

    // 含路径的非法字段会被清洗/拦截，绝不出站
    const sanitized = buildSanitizedAffixPatchReport({
      patchSignatureHash: 'a'.repeat(64),
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122301,
      source: 'static_bundle',
      issueFlags: ['green_color_mask'],
      samples: {
        colorTags: [
          { file: 'C:\\Users\\secret\\map_stat_descriptions.csd', tag: '<rgb(0,255,0)>', count: 12, sampleCn: '<rgb(0,255,0)>{元素要害}' },
          { file: 'map_stat_descriptions.csd', tag: '<rgb(0,255,0)>', count: 12, sampleCn: '<rgb(0,255,0)>{元素要害}' }
        ],
        runtimeUnknowns: [
          { category: 'Maps', headerShape: '{ 上级前缀 "暴君的" (T1) }', modPattern: '【危险】元素反伤 18%' },
          { category: 'Maps', headerShape: '', modPattern: 'Note: ~price 5 chaos' }
        ]
      }
    })
    assert.equal(sanitized.samples.colorTags.length, 1)
    assert.equal(sanitized.samples.colorTags[0].file, 'map_stat_descriptions.csd')
    assert.equal(sanitized.samples.runtimeUnknowns.length, 1)
    assert.equal(sanitized.samples.runtimeUnknowns[0].headerShape, '{ 上级前缀 "" (T#) }')
    assert.equal(sanitized.samples.runtimeUnknowns[0].modPattern, '【危险】元素反伤 #%')

    // 1) 非 packaged 模式默认不发送
    const devReporter = new AffixPatchTelemetryReporter({
      userDataPath: tempRoot,
      config,
      auth,
      appVersion: '2.7.0',
      runtimeMode: 'development',
      debounceMs: 10
    })
    const devQueue = await devReporter.enqueue({
      patchSignatureHash: 'b'.repeat(64),
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 100,
      source: 'static_bundle',
      issueFlags: ['green_color_mask'],
      samples: {}
    })
    assert.equal(devQueue.scheduled, false)
    assert.equal(receivedRequests.length, 0)
    devReporter.stop()

    // 2) packaged 模式正常上报 + 契约逐字段校验 + 持久化去重
    const reporter = new AffixPatchTelemetryReporter({
      userDataPath: tempRoot,
      config,
      auth,
      appVersion: '2.7.1',
      runtimeMode: 'packaged',
      debounceMs: 10,
      retryBaseMs: 25
    })
    const hash1 = '1'.repeat(64)
    await reporter.enqueue({
      patchSignatureHash: hash1,
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122301,
      source: 'static_bundle',
      issueFlags: ['green_color_mask', 'csd_text_rewritten'],
      samples: {
        colorTags: [{ file: 'map_stat_descriptions.csd', tag: '<rgb(0,255,0)>', count: 42, sampleCn: '<rgb(0,255,0)>{元素要害}' }]
      }
    })
    const flush1 = await reporter.flush()
    assert.equal(flush1.sent, 1)
    assert.equal(receivedRequests.length, 1)
    const req1 = receivedRequests[0]
    assert.equal(req1.method, 'POST')
    assert.equal(req1.url, '/api/client/v1/affix-patch-reports')
    assert.equal(req1.headers.authorization, 'Bearer anon-device-token-xyz')
    assert.equal(req1.headers.origin, undefined)
    assert.ok(req1.byteLength <= 32768)
    assert.equal(req1.body.schemaVersion, 1)
    assert.equal(req1.body.runtimeMode, 'packaged')
    assert.equal(req1.body.clientVersion, '2.7.1')
    assert.equal(req1.body.reports[0].patchSignatureHash, hash1)
    assert.equal(req1.body.reports[0].ruleSeq, 2026122301)

    // 同键重复入队直接去重
    const dup = await reporter.enqueue({
      patchSignatureHash: hash1,
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122301,
      source: 'static_bundle',
      issueFlags: ['green_color_mask'],
      samples: {}
    })
    assert.equal(dup.queued, false)
    assert.equal(dup.reason, 'deduplicated')

    // 重启新实例后同键依然去重；ruleSeq 递增后重新上报
    const reporter2 = new AffixPatchTelemetryReporter({
      userDataPath: tempRoot,
      config,
      auth,
      appVersion: '2.7.1',
      runtimeMode: 'packaged',
      debounceMs: 10,
      retryBaseMs: 25
    })
    const dupRestart = await reporter2.enqueue({
      patchSignatureHash: hash1,
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122301,
      source: 'static_bundle',
      issueFlags: ['green_color_mask'],
      samples: {}
    })
    assert.equal(dupRestart.reason, 'deduplicated')

    const nextSeqRes = await reporter2.enqueue({
      patchSignatureHash: hash1,
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122302,
      source: 'static_bundle',
      issueFlags: ['green_color_mask'],
      samples: {}
    })
    assert.equal(nextSeqRes.queued, true)

    // 3) 503 保留队列并安排重试，恢复 200 后成功发送
    nextStatus = 503
    nextBody = { error: 'migrating' }
    const flush503 = await reporter2.flush()
    assert.equal(flush503.retryScheduled, true)
    assert.equal(reporter2.pendingByKey.size, 1)

    nextStatus = 200
    nextBody = { ok: true, accepted: 1, deduplicated: 0 }
    const flushRecovered = await reporter2.flush()
    assert.equal(flushRecovered.sent, 1)
    assert.equal(reporter2.pendingByKey.size, 0)

    // 4) 400 参数非法直接丢弃，不死循环重试
    nextStatus = 400
    nextBody = { error: 'INVALID_AFFIX_PATCH_SAMPLE' }
    await reporter2.enqueue({
      patchSignatureHash: '2'.repeat(64),
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 2026122302,
      source: 'static_bundle',
      issueFlags: ['non_blue_color'],
      samples: {}
    })
    const flush400 = await reporter2.flush()
    assert.equal(flush400.dropped, 1)
    assert.equal(reporter2.pendingByKey.size, 0)

    reporter.stop()
    reporter2.stop()
    assert.equal(fs.existsSync(path.join(tempRoot, 'feedback', 'affix-patch-telemetry-state.json')), true)
  } finally {
    await new Promise(resolve => server.close(resolve))
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})

test('查价器运行时补丁归因联动：识别未适配词缀头并联动补丁检测服务', async () => {
  const { catalog, status: catalogStatus } = await loadTradeCatalog()
  const detectedReports = []
  const affixPatchService = new AffixPatchDetectionService({
    serverId: 'cn',
    telemetryReporter: {
      async enqueue(report) {
        detectedReports.push(report)
        return { queued: true }
      }
    }
  })

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'cn', label: '国服' } },
    catalog,
    catalogStatus,
    affixPatchService
  })

  const unsupportedHeaderItem = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '测试之环',
    '锻铁戒指',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 上级词条 "残忍的" (T1) }',
    '最大生命 +78'
  ].join('\n')

  const model = service.parse(unsupportedHeaderItem, {})
  assert.ok(model.affixPatchHint?.message)
  assert.ok(model.affixPatchHint.issueFlags.includes('unsupported_header'))
  assert.equal(affixPatchService.getHealthItem().status, 'attention')
  assert.equal(detectedReports.length, 1)
  assert.equal(detectedReports[0].source, 'runtime_clipboard')
  assert.equal(detectedReports[0].samples.runtimeUnknowns[0].headerShape, '{ 上级词条 "" (T#) }')
  assert.equal(detectedReports[0].samples.runtimeUnknowns[0].category, '戒指')
  assert.doesNotMatch(model.affixPatchHint.message, /建议|还原|检查规则更新/)
})

test('INI 泥人模式只读检测：国服/国际服读取顺序、官方值放行、泥人值命中与无绝对路径泄漏', async () => {
  const tempDocs = await makeTempDir('affix-patch-ini-')
  const poeDocs = path.join(tempDocs, 'My Games', 'Path of Exile')
  await fsp.mkdir(poeDocs, { recursive: true })

  try {
    // 解析与枚举/整数边界测试
    for (const okVal of ['High', 'Medium', 'Low', 'TextureQualityHigh', '0', '1', '2', '']) {
      assert.equal(evaluateTextureQualityValue(okVal, 'poe1_production2_tc_Config.ini'), null)
    }
    for (const clayVal of ['3', '5', '10', '-1']) {
      const hit = evaluateTextureQualityValue(clayVal, 'poe1_production2_tc_Config.ini')
      assert.deepEqual(hit, {
        kind: 'clay_ini',
        target: 'poe1_production2_tc_Config.ini [DISPLAY]',
        detail: `texture_quality=${clayVal}`
      })
    }

    assert.equal(
      parseDisplayTextureQuality('[SOUND]\ntexture_quality=9\n[DISPLAY]\ntexture_quality=5\n'),
      '5'
    )

    // 国服仅存在 tencent_Config.ini 时回退读取
    await fsp.writeFile(path.join(poeDocs, 'tencent_Config.ini'), '[DISPLAY]\ntexture_quality=5\n', 'utf8')
    const cnFallback = await readIniGraphicsConfig({ serverId: 'cn', documentsPath: tempDocs })
    assert.equal(cnFallback.fileName, 'tencent_Config.ini')
    assert.deepEqual(cnFallback.clayModeMod, {
      kind: 'clay_ini',
      target: 'tencent_Config.ini [DISPLAY]',
      detail: 'texture_quality=5'
    })
    assert.equal(containsForbiddenPrivacyText(cnFallback.clayModeMod.target), false)

    // 国服存在 poe1_production2_tc_Config.ini 时优先读取
    await fsp.writeFile(path.join(poeDocs, 'poe1_production2_tc_Config.ini'), '[DISPLAY]\ntexture_quality=High\n', 'utf8')
    const cnPrimary = await readIniGraphicsConfig({ serverId: 'cn', documentsPath: tempDocs })
    assert.equal(cnPrimary.fileName, 'poe1_production2_tc_Config.ini')
    assert.equal(cnPrimary.clayModeMod, null)

    // 国际服读取 production_Config.ini
    await fsp.writeFile(path.join(poeDocs, 'production_Config.ini'), '[DISPLAY]\ntexture_quality=4\n', 'utf8')
    const intlClay = await readIniGraphicsConfig({ serverId: 'international', documentsPath: tempDocs })
    assert.equal(intlClay.fileName, 'production_Config.ini')
    assert.deepEqual(intlClay.clayModeMod, {
      kind: 'clay_ini',
      target: 'production_Config.ini [DISPLAY]',
      detail: 'texture_quality=4'
    })
  } finally {
    await fsp.rm(tempDocs, { recursive: true, force: true })
  }
})

test('画面修改分级评估与纯客观无指导文案铁律：高关注度弹 attention，纯特效精简保持 ready', () => {
  const prescriptiveRe = /还原指引|建议还原|更换兼容补丁|建议关闭|检查规则更新|请还原|建议/

  // 1) 仅无害性能优化（bloom_shader + effect_smoother）-> ready (不弹黄条)
  const smootherOnly = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0e',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [],
    graphicsMods: [
      { kind: 'bloom_shader', target: 'shaders/bloomgather.hlsl', detail: 'missing SAMPLE_TEX2DLOD (size=120B)' },
      { kind: 'effect_smoother', target: 'metadata/monsters/monster.ot', detail: 'client block contains RemoveEffects' }
    ]
  }, { serverMode: 'cn' })
  assert.equal(smootherOnly.status, 'ready')
  assert.equal(smootherOnly.compatibility, 'graphics_smoother_only')
  assert.match(smootherOnly.text, /画面特效精简/)
  assert.doesNotMatch(smootherOnly.text, prescriptiveRe)

  // 2) 去黑暗 + 视距 + 泥人 -> attention + 关联模块 + 纯客观文案
  const heavyGraphics = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0e',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [],
    graphicsMods: [
      { kind: 'camera_zoom', target: 'metadata/characters/character.ot', detail: 'CreateCameraZoomNode detected' },
      { kind: 'env_lighting', target: 'metadata/environmentsettings/*.env', detail: 'shadows_off=5/8, both_fog_off=6/8' }
    ]
  }, {
    serverMode: 'cn',
    iniGraphicsMod: { kind: 'clay_ini', target: 'poe1_production2_tc_Config.ini [DISPLAY]', detail: 'texture_quality=5' }
  })
  assert.equal(heavyGraphics.status, 'attention')
  assert.ok(heavyGraphics.issueFlags.includes('camera_zoom_mod'))
  assert.ok(heavyGraphics.issueFlags.includes('env_light_or_fog_mod'))
  assert.ok(heavyGraphics.issueFlags.includes('clay_texture_mode'))
  assert.ok(heavyGraphics.affectedModules.includes('玩法洗词'))
  assert.ok(heavyGraphics.affectedModules.includes('战斗辅助'))
  assert.ok(heavyGraphics.affectedModules.includes('存取'))
  assert.equal(heavyGraphics.samples.graphicsMods.length, 3)
  assert.doesNotMatch(heavyGraphics.text, prescriptiveRe)

  // 3) minimap_shader -> attention
  const minimapMod = evaluatePatchInspection({
    clientKind: 'steam',
    gameVersion: '3.30.0f',
    managed: { hasPoEHelper: false, hasLibGgpk3: false, targetFilesInPoEHelper: 0 },
    graphicsMods: [
      { kind: 'minimap_shader', target: 'shaders/minimap_visibility_pixel.hlsl', detail: 'visibility_fully_revealed conditional gate removed' }
    ]
  }, { serverMode: 'international' })
  assert.equal(minimapMod.status, 'attention')
  assert.ok(minimapMod.issueFlags.includes('shader_or_effect_mod'))
  assert.doesNotMatch(minimapMod.text, prescriptiveRe)

  // 4) 国际服自有汉化不遮蔽视距/去黑暗修改
  const ownLocWithZoom = evaluatePatchInspection({
    clientKind: 'steam',
    gameVersion: '3.30.0f',
    indexHash: 'abc123',
    managed: { hasPoEHelper: true, hasLibGgpk3: false, targetFilesInPoEHelper: 5 },
    graphicsMods: [
      { kind: 'camera_zoom', target: 'metadata/characters/character.ot', detail: 'CreateCameraZoomNode detected' }
    ]
  }, {
    serverMode: 'international',
    localizationState: { applied: true, indexHash: 'abc123' }
  })
  assert.equal(ownLocWithZoom.status, 'attention')
  assert.ok(ownLocWithZoom.issueFlags.includes('camera_zoom_mod'))

  // 5) 首页健康项彻底移除「还原指引」动作入口
  assert.equal(healthActionForItem({ id: 'affixPatch', status: 'attention' }), null)
})

test('审查修复项：P1 空 category 兜底 unknown、P2 超时/IO 状态收敛与契约 v1.1 隐私拦截', async () => {
  const tempRoot = await makeTempDir('affix-patch-fixes-')
  const docsDir = path.join(tempRoot, 'Documents')
  const poeDocs = path.join(docsDir, 'My Games', 'Path of Exile')
  await fsp.mkdir(poeDocs, { recursive: true })
  await fsp.writeFile(path.join(poeDocs, 'poe1_production2_tc_Config.ini'), '[DISPLAY]\ntexture_quality=6\n', 'utf8')

  try {
    // P1: model=null / item=null 时从 rawText 提取物品类别，缺失时兜底 unknown，绝不为 ""
    const telemetryQueue = []
    const svc = new AffixPatchDetectionService({
      userDataPath: path.join(tempRoot, 'userData'),
      documentsPath: docsDir,
      serverId: 'cn',
      telemetryReporter: {
        async enqueue(report) {
          telemetryQueue.push(report)
          return { queued: true }
        }
      },
      directoryResolver: async () => null
    })

    const withClassLine = svc.analyzeRuntimeClipboard({
      itemText: '物品类别: 戒指\n稀 有 度: 稀有\n【改名】锻铁戒指\n--------',
      item: null,
      model: null,
      error: { code: 'INVALID_REQUEST', message: 'Unknown item' }
    })
    assert.equal(withClassLine.samples.runtimeUnknowns[0].category, '戒指')
    assert.doesNotMatch(withClassLine.message, /建议|还原/)

    const withoutClassLine = svc.analyzeRuntimeClipboard({
      itemText: '【改名】神秘物体\n--------',
      item: null,
      model: null,
      error: { code: 'INVALID_REQUEST', message: 'Unknown item' }
    })
    assert.equal(withoutClassLine.samples.runtimeUnknowns[0].category, 'unknown')

    const sanitizedEmptyCat = buildSanitizedAffixPatchReport({
      patchSignatureHash: 'c'.repeat(64),
      serverMode: 'cn',
      clientKind: 'wegame_cn',
      gameVersion: '3.30.0',
      ruleSeq: 1,
      source: 'static_config',
      issueFlags: ['clay_texture_mode'],
      samples: {
        runtimeUnknowns: [{ category: '', headerShape: '{ 测试 "" }', modPattern: '' }],
        graphicsMods: [{ kind: 'clay_ini', target: 'poe1_production2_tc_Config.ini [DISPLAY]', detail: 'texture_quality=6' }]
      }
    })
    assert.equal(sanitizedEmptyCat.source, 'static_config')
    assert.equal(sanitizedEmptyCat.samples.runtimeUnknowns[0].category, 'unknown')
    assert.equal(sanitizedEmptyCat.samples.graphicsMods.length, 1)

    // 契约 v1.1 行内 UNC 路径与前导空白 Note: 拦截
    assert.equal(containsForbiddenPrivacyText('prefix \\\\fileserver\\share\\a.txt'), true)
    assert.equal(containsForbiddenPrivacyText('   Note: ~price 10 chaos'), true)

    // 未定位游戏目录但 INI 命中泥人模式 -> static_config + attention
    const iniOnly = await svc.checkInBackground({ force: true })
    assert.equal(iniOnly.status, 'attention')
    assert.equal(iniOnly.source, 'static_config')
    assert.ok(iniOnly.issueFlags.includes('clay_texture_mode'))

    // P2: 超时 / IO 异常 / 未知异常均收敛为 ready（不再滞留 pending 反复触发 30s 扫描）
    const timeoutSvc = new AffixPatchDetectionService({
      userDataPath: path.join(tempRoot, 'userDataTimeout'),
      serverId: 'cn',
      helperClient: {
        available: () => true,
        async run() {
          throw Object.assign(new Error('helper timed out'), { code: 'LOCALIZATION_HELPER_TIMEOUT', reasonCode: 'helper_timeout' })
        }
      },
      directoryResolver: async () => ({ gameDirectory: tempRoot, clientKind: 'wegame_cn', source: 'wegame_registry' })
    })
    const timeoutRes = await timeoutSvc.checkInBackground({ force: true })
    assert.equal(timeoutRes.status, 'ready')
    assert.equal(timeoutRes.compatibility, 'skipped_busy_or_legacy')
    assert.notEqual(timeoutSvc.state.status, 'pending')

    const unexpectedErrSvc = new AffixPatchDetectionService({
      userDataPath: path.join(tempRoot, 'userDataErr'),
      serverId: 'cn',
      helperClient: {
        available: () => true,
        async run() {
          throw Object.assign(new Error('disk read failure'), { code: 'EIO', reasonCode: 'io_error' })
        }
      },
      directoryResolver: async () => ({ gameDirectory: tempRoot, clientKind: 'wegame_cn', source: 'wegame_registry' })
    })
    const ioErrRes = await unexpectedErrSvc.checkInBackground({ force: true })
    assert.equal(ioErrRes.status, 'ready')
    assert.equal(ioErrRes.compatibility, 'skipped_busy_or_legacy')
    assert.notEqual(unexpectedErrSvc.state.status, 'pending')

    // OCR 绿掩膜提示文案客观中性
    const ocrHint = svc.reportRuntimeOcrGreenMask({ consecutiveFrames: 3, greenPixels: 180, effectiveAffixCount: 0 })
    assert.doesNotMatch(ocrHint.message, /建议|还原|关闭/)

    svc.dispose()
    timeoutSvc.dispose()
    unexpectedErrSvc.dispose()
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true })
  }
})
