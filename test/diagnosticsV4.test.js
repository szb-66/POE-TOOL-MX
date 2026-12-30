import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DIAGNOSTICS_SCHEMA_VERSION,
  DIAGNOSTIC_AREAS,
  DIAGNOSTIC_REASON_CODES,
  MODULE_IDS,
  createDiagnosticsSnapshot,
  extractDiagnosticsSummary,
  redactDiagnosticText,
  sanitizeDiagnosticEvent,
  sanitizeModuleStates
} from '../electron/modules/system/diagnostics.js'
import { classifyDiagnosticError, classifyDiagnosticStage } from '../src/utils/diagnostics.js'
import {
  collectCrashDumpSummary,
  collectElevatedAutomationStatus,
  collectNetworkDiagnostics,
  collectRecentPriceCheckErrors,
  collectRedactedSettingsSnapshot,
  collectStartupLogTail,
  collectSubsystemStatuses,
  collectUpdateStatus,
  createPythonLogBuffer,
  getSharedPythonLogBuffer,
  setSharedPythonLogBuffer
} from '../electron/modules/system/diagnosticCollectors.js'
import {
  clearCurrentScriptProcess,
  setCurrentScriptProcess,
  setPythonLogBuffer
} from '../electron/modules/python/process.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { DiagnosticEventStore } from '../electron/modules/system/diagnosticEventStore.js'

test('Schema v4 常量与扩展模块/事件白名单完整', () => {
  assert.equal(DIAGNOSTICS_SCHEMA_VERSION, 4)
  const expectedNewModules = [
    'localization', 'marketLocalization', 'sanctum', 'mapTracker', 'faustus',
    'pobExport', 'pobAdvisor', 'stashValuation', 'pobLauncher', 'analysisRules',
    'clientEvents', 'update'
  ]
  for (const id of expectedNewModules) {
    assert.ok(DIAGNOSTIC_AREAS.has(id), `DIAGNOSTIC_AREAS 应包含 ${id}`)
    assert.ok(MODULE_IDS.has(id), `MODULE_IDS 应包含 ${id}`)
  }

  const sanitizedModules = sanitizeModuleStates([
    { id: 'sanctum', state: 'running' },
    { id: 'analysisRules', state: 'attention', reasonCode: 'rule_fallback' },
    { id: 'regex', state: 'ready' }
  ])
  assert.deepEqual(sanitizedModules, [
    { id: 'sanctum', state: 'running' },
    { id: 'analysisRules', state: 'attention', reasonCode: 'rule_fallback' }
  ])

  const event = sanitizeDiagnosticEvent({
    timestamp: '2026-09-01T00:00:00.000Z',
    sessionId: '11111111-1111-4111-8111-111111111111',
    appVersion: '2.0.0',
    area: 'shortcuts',
    operation: 'shortcut_scope',
    outcome: 'failed',
    reasonCode: 'shortcut_registration_failed',
    metadata: {
      failed: ['Alt+D', 'F5'],
      errorCode: 'EACCES',
      retryCount: 2,
      secretField: 'should-drop'
    }
  })
  assert.deepEqual(event.metadata, { failed: 2, errorCode: 'EACCES', retryCount: 2 })
})

test('redactDiagnosticText 脱敏 URL 查询凭据、代理凭据与 Windows 用户名且不误伤常见短词', () => {
  const url = 'https://api.example.com/v1?token=tok_123&key=k_456&api_key=ak_789&secret=sec_000&league=Standard'
  const redactedUrl = redactDiagnosticText(url, 'C:\\Users\\AliceSmith')
  assert.equal(
    redactedUrl,
    'https://api.example.com/v1?token=[redacted]&key=[redacted]&api_key=[redacted]&secret=[redacted]&league=Standard'
  )

  const proxy = 'http://alice:mySecretPwd@proxy.corp.local:8080 and socks5://bob:p@ss@127.0.0.1:1080'
  const redactedProxy = redactDiagnosticText(proxy, 'C:\\Users\\AliceSmith')
  assert.doesNotMatch(redactedProxy, /alice|mySecretPwd|bob|127\.0\.0\.1/i)
  assert.match(redactedProxy, /http:\/\/\[redacted\]@proxy\.corp\.local:8080/)
  assert.match(redactedProxy, /socks5:\/\/\[redacted\]@\[ip-address\]:1080/)

  const namedUser = redactDiagnosticText('Owner is AliceSmith at /Users/AliceSmith/log.txt', 'C:\\Users\\AliceSmith')
  assert.doesNotMatch(namedUser, /AliceSmith/i)
  assert.match(namedUser, /\[user\]/)

  const cjkUser = redactDiagnosticText('配置文件属于 张三 账户', 'C:\\Users\\张三')
  assert.doesNotMatch(cjkUser, /张三/)
  assert.match(cjkUser, /\[user\]/)

  const shortUserText = redactDiagnosticText('Application user admin A is ready', 'C:\\Users\\A')
  assert.equal(shortUserText, 'Application user admin A is ready')

  const commonUserText = redactDiagnosticText('Active user and admin account ok', 'C:\\Users\\user')
  assert.equal(commonUserText, 'Active user and admin account ok')

  const shortUserPath = redactDiagnosticText('Relative /Users/A/AppData/config.json', 'C:\\Users\\A')
  assert.equal(shortUserPath, 'Relative /Users/[user]/AppData/config.json')
})

test('createDiagnosticsSnapshot 支持 basic/detailed 分层并修复 gameDpi 与子系统脱敏', () => {
  const baseInput = {
    diagnosticId: '11111111-1111-4111-8111-111111111111',
    appVersion: '2.1.0',
    electronVersion: '43.0.0',
    chromiumVersion: '150.0.0',
    nodeVersion: '24.17.0',
    packaged: true,
    uptimeSeconds: 95,
    safeMode: true,
    disableGpu: true,
    updateStatus: { status: 'not-available', mode: 'manual', source: 'cnb', supported: true },
    server: { id: 'international', mode: 'international', label: '国际服' },
    administrator: false,
    elevatedAutomation: { supported: true, connected: true, accepting: true, activeCount: 1 },
    gameDpi: {
      found: true,
      dpi: 120,
      scaleFactor: 1.25,
      primaryScaleFactor: 1.25,
      displayMode: 'borderless',
      displayModeSupported: true,
      windowTitle: '敏感角色标题',
      serverMismatch: {
        mismatch: true,
        currentServerId: 'international',
        detectedServerId: 'cn',
        windowTitle: '流放之路-敏感窗口名',
        processName: 'PathOfExile_x64.exe'
      }
    },
    subsystems: {
      analysisRules: {
        source: 'cloud',
        releaseId: 'rules-2026-09',
        ruleSeq: 128,
        gameVersion: '3.30.0',
        status: 'ready',
        fallbackReason: null
      },
      localization: {
        serverId: 'international',
        mode: 'simplified',
        mappingState: 'ready',
        helperAvailable: true,
        entryCount: 4200
      },
      marketLocalization: { supported: true, enabled: true, helperAvailable: true, status: 'ready' },
      priceCheck: {
        enabled: true,
        league: 'Standard',
        auth: { authenticated: true, accountName: 'SecretPlayer#1234' },
        catalog: { provider: 'official', gameVersion: '3.30.0', degraded: false, stale: false },
        errorCount: 2
      },
      shortcuts: {
        enabled: true,
        available: true,
        gameForeground: true,
        windowTitle: 'PrivateGameTitle',
        registered: ['Alt+D'],
        intended: ['Alt+D'],
        failed: []
      },
      interfaceDetection: {
        running: true,
        ready: true,
        foreground: true,
        consumers: ['bag', 'sanctum-control']
      },
      clientEvents: {
        enabled: true,
        state: 'started',
        gameState: 'in-game',
        logPath: 'D:\\Games\\Path of Exile\\logs\\Client.txt'
      }
    },
    network: { activeInterfaces: 2, proxyMode: 'proxy', proxyScheme: 'http', hasEnvProxy: true },
    recentEvents: [
      {
        timestamp: '2026-09-01T10:00:00.000Z',
        sessionId: '22222222-2222-4222-8222-222222222222',
        appVersion: '2.1.0',
        area: 'priceCheck',
        operation: 'query',
        outcome: 'failed',
        reasonCode: 'network_timeout',
        repeatCount: 3
      }
    ],
    logs: {
      startupLogTail: [
        { timestamp: '2026-09-01T10:00:00.000Z', phase: 'startup', outcome: 'failed', reasonCode: 'init_err', message: 'token=abc123' }
      ],
      pythonStderrTail: [
        { timestamp: '2026-09-01T10:01:00.000Z', source: 'interface-detection', line: 'Traceback at C:\\Users\\Alice\\script.py' }
      ],
      crashDumps: { count: 1, latestAt: '2026-09-01T09:00:00.000Z', files: [{ name: 'crash-1.dmp', size: 1024, mtime: '2026-09-01T09:00:00.000Z' }] }
    },
    priceCheckErrors: [
      { id: 'err-1', timestamp: '2026-09-01T10:02:00.000Z', stage: 'query', code: 'REQUEST_TIMEOUT', message: 'timeout', itemName: '猎首', itemText: 'Rarity: Unique\nHeadhunter', query: { query: { status: { option: 'online' } } } }
    ],
    networkProbes: [
      { target: 'api.poetool.cn', reachable: true, statusCode: 200, durationMs: 42, errorCode: null, proxyMode: 'proxy' }
    ],
    settingsSnapshot: { serverMode: 'international', priceCheck: { enabled: true } }
  }

  const basic = createDiagnosticsSnapshot(baseInput)
  assert.equal(basic.schemaVersion, 4)
  assert.equal(basic.tier, 'basic')
  assert.equal(basic.application.safeMode, true)
  assert.equal(basic.application.disableGpu, true)
  assert.equal(basic.server.mode, 'international')
  assert.equal(basic.game.displayMode, 'borderless')
  assert.equal(basic.game.displayModeSupported, true)
  assert.deepEqual(basic.game.serverMismatch, {
    mismatch: true,
    currentServerId: 'international',
    detectedServerId: 'cn'
  })
  assert.equal(basic.subsystems.priceCheck.authenticated, true)
  assert.equal(basic.subsystems.clientEvents.hasLogPath, true)
  assert.equal(basic.recentEventSummary.totalCount, 1)
  assert.equal(basic.recentEventSummary.failedCount, 3)
  assert.equal(basic.findings.length, 1)
  assert.equal(basic.findings[0].reasonCode, 'network_timeout')
  assert.equal('recentEvents' in basic, false)
  assert.equal('context' in basic, false)
  assert.equal('logs' in basic, false)
  assert.equal('priceCheckErrors' in basic, false)
  assert.equal('networkProbes' in basic, false)
  assert.equal('settingsSnapshot' in basic, false)
  assert.deepEqual(basic.summary, extractDiagnosticsSummary(basic))
  assert.equal(basic.summary.tier, 'basic')
  assert.equal(basic.summary.serverMode, 'international')
  assert.equal(basic.summary.ruleSeq, 128)
  assert.equal(basic.summary.gameDisplayMode, 'borderless')
  assert.equal(basic.summary.serverMismatch, true)
  assert.equal(basic.summary.priceCheckErrorCount, 2)
  assert.equal(basic.summary.hasCrashDumps, false)

  const basicSerialized = JSON.stringify(basic)
  assert.doesNotMatch(basicSerialized, /敏感角色标题|流放之路-敏感窗口名|SecretPlayer|PrivateGameTitle|Client\.txt/)

  const detailed = createDiagnosticsSnapshot({ ...baseInput, tier: 'detailed' })
  assert.equal(detailed.tier, 'detailed')
  assert.equal(detailed.recentEvents.length, 1)
  assert.equal(detailed.context.mode, 'snapshot')
  assert.equal(detailed.logs.startupLogTail.length, 1)
  assert.equal(detailed.logs.pythonStderrTail.length, 1)
  assert.equal(detailed.logs.crashDumps.count, 1)
  assert.equal(detailed.priceCheckErrors.length, 1)
  assert.equal(detailed.networkProbes.length, 1)
  assert.equal(detailed.settingsSnapshot.serverMode, 'international')
  assert.equal(detailed.summary.errorLogCount, 2)
  assert.equal(detailed.summary.priceCheckErrorCount, 1)
  assert.equal(detailed.summary.hasCrashDumps, true)
  assert.doesNotMatch(JSON.stringify(detailed), /abc123|C:\\Users\\Alice/)
})

test('collectStartupLogTail 读取主日志与 prev 日志尾部并脱敏', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-diag-startup-'))
  try {
    const logsDir = path.join(root, 'logs')
    await fs.mkdir(logsDir, { recursive: true })
    await fs.writeFile(path.join(logsDir, 'startup.prev.log'), [
      JSON.stringify({ timestamp: '2026-09-01T00:00:01Z', phase: 'boot', outcome: 'info', reasonCode: 'none', message: 'prev-1' }),
      'not-valid-json-line',
      JSON.stringify({ timestamp: '2026-09-01T00:00:02Z', phase: 'boot', outcome: 'warning', reasonCode: 'warn', message: 'prev-2 token=secret999' })
    ].join('\n') + '\n', 'utf8')
    await fs.writeFile(path.join(logsDir, 'startup.log'), [
      JSON.stringify({ timestamp: '2026-09-01T00:00:03Z', phase: 'ready', outcome: 'failed', reasonCode: 'err', message: 'C:\\Users\\BobUser\\secret.txt' })
    ].join('\n') + '\n', 'utf8')

    const entries = await collectStartupLogTail(root, { maxEntries: 3, homeDirectory: 'C:\\Users\\BobUser' })
    assert.equal(entries.length, 3)
    assert.equal(entries[0].message, 'prev-1')
    assert.doesNotMatch(entries[1].message, /secret999/)
    assert.doesNotMatch(entries[2].message, /BobUser/)

    const capped = await collectStartupLogTail(root, { maxEntries: 2, homeDirectory: 'C:\\Users\\BobUser' })
    assert.equal(capped.length, 2)
    assert.equal(capped[1].phase, 'ready')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('collectCrashDumpSummary 仅扫描 dmp 元数据并按修改时间倒序截断', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-diag-crashes-'))
  try {
    const crashDir = path.join(root, 'crashes')
    await fs.mkdir(crashDir, { recursive: true })
    await fs.writeFile(path.join(crashDir, 'notes.txt'), 'ignore me', 'utf8')
    await fs.writeFile(path.join(crashDir, 'old.dmp'), Buffer.from([1, 2, 3]))
    await fs.writeFile(path.join(crashDir, 'new.dmp'), Buffer.from([1, 2, 3, 4, 5]))
    await fs.utimes(path.join(crashDir, 'old.dmp'), new Date('2026-08-01T00:00:00Z'), new Date('2026-08-01T00:00:00Z'))
    await fs.utimes(path.join(crashDir, 'new.dmp'), new Date('2026-09-01T00:00:00Z'), new Date('2026-09-01T00:00:00Z'))

    const summary = await collectCrashDumpSummary(root, { maxFiles: 1 })
    assert.equal(summary.count, 2)
    assert.equal(summary.latestAt, '2026-09-01T00:00:00.000Z')
    assert.equal(summary.files.length, 1)
    assert.equal(summary.files[0].name, 'new.dmp')
    assert.equal(summary.files[0].size, 5)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('createPythonLogBuffer 环形截断并自动脱敏，python/process 钩子无侵入采集 stderr', () => {
  const buffer = createPythonLogBuffer({ maxLines: 2, homeDirectory: 'C:\\Users\\AliceSmith' })
  const previousShared = getSharedPythonLogBuffer()
  setPythonLogBuffer(buffer)
  try {
    const fakeChild = new EventEmitter()
    fakeChild.stderr = new EventEmitter()
    setCurrentScriptProcess(fakeChild, 'items')
    // 再次绑定同一进程不会重复监听
    setCurrentScriptProcess(fakeChild, 'items')

    fakeChild.stderr.emit('data', 'line 1 POESESSID=abc\nline 2 C:\\Users\\AliceSmith\\a.py\nline 3 10.0.0.8\n')
    const lines = buffer.snapshot()
    assert.equal(lines.length, 2)
    assert.equal(lines[0].source, 'python-script:items')
    assert.doesNotMatch(JSON.stringify(lines), /AliceSmith|10\.0\.0\.8|POESESSID=abc/)
    assert.match(lines[1].line, /\[ip-address\]/)
  } finally {
    clearCurrentScriptProcess()
    setPythonLogBuffer(null)
    setSharedPythonLogBuffer(previousShared)
  }
})

test('collectNetworkDiagnostics 支持基础代理摘要与详细并行连通性探测', async () => {
  const mockInterfaces = {
    eth0: [{ internal: false, family: 'IPv4', address: '192.168.1.10' }],
    lo: [{ internal: true, family: 'IPv4', address: '127.0.0.1' }]
  }
  const mockSession = {
    resolveProxy: async (url) => url.includes('pathofexile.com') ? 'SOCKS5 127.0.0.1:1080' : 'DIRECT'
  }
  const basic = await collectNetworkDiagnostics({
    session: mockSession,
    serverMode: 'international',
    includeProbes: false,
    networkInterfaces: mockInterfaces,
    env: { HTTPS_PROXY: 'http://user:pass@127.0.0.1:7890' }
  })
  assert.deepEqual(basic.summary, {
    activeInterfaces: 1,
    proxyMode: 'proxy',
    proxyScheme: 'socks5',
    hasEnvProxy: true
  })
  assert.deepEqual(basic.probes, [])
  assert.doesNotMatch(JSON.stringify(basic), /user|pass|7890|127\.0\.0\.1/)

  const detailed = await collectNetworkDiagnostics({
    session: mockSession,
    serverMode: 'cn',
    includeProbes: true,
    networkInterfaces: mockInterfaces,
    env: {},
    probeTimeoutMs: 500,
    fetchImpl: async (url, init) => {
      assert.equal(init.credentials, 'omit')
      assert.equal(init.method, 'HEAD')
      if (url.includes('poe.game.qq.com')) return { status: 200 }
      if (url.includes('pathofexile.com')) throw Object.assign(new Error('timeout'), { name: 'AbortError' })
      throw Object.assign(new Error('reset'), { cause: { code: 'ECONNRESET' } })
    }
  })
  assert.equal(detailed.probes.length, 3)
  assert.equal(detailed.probes[0].target, 'poe.game.qq.com')
  assert.equal(detailed.probes[0].reachable, true)
  assert.equal(detailed.probes[0].statusCode, 200)
  assert.equal(detailed.probes[1].reachable, false)
  assert.equal(detailed.probes[1].errorCode, 'ETIMEDOUT')
  assert.equal(detailed.probes[2].reachable, false)
  assert.equal(detailed.probes[2].errorCode, 'ECONNRESET')
})

test('collectSubsystemStatuses / PriceCheckErrors / SettingsSnapshot 容错单点失败并强脱敏', async () => {
  const subsystems = await collectSubsystemStatuses({
    analysisRules: { getStatus: () => ({ source: 'builtin', releaseId: 'b-1', ruleSeq: 5, gameVersion: '3.30.0', status: 'fallback', fallbackReason: 'signature_invalid' }) },
    localization: { getStatus: () => { throw new Error('boom') } },
    priceCheck: { getStatus: () => ({ enabled: true, league: 'Standard', auth: { authenticated: true, accountName: 'HiddenAccount' }, catalog: { provider: 'official', degraded: false }, errorCount: 1 }) },
    shortcuts: { getScopeState: () => ({ enabled: true, available: true, gameForeground: false, windowTitle: 'SecretTitle', registered: ['Alt+D'], intended: ['Alt+D'], failed: [] }) },
    clientEvents: { snapshot: () => ({ enabled: true, state: 'started', logPath: 'C:\\Users\\AliceSmith\\Client.txt' }) }
  }, { homeDirectory: 'C:\\Users\\AliceSmith' })

  assert.equal(subsystems.analysisRules.ruleSeq, 5)
  assert.equal(subsystems.localization, null)
  assert.equal(subsystems.priceCheck.authenticated, true)
  assert.equal(subsystems.clientEvents.hasLogPath, true)
  assert.doesNotMatch(JSON.stringify(subsystems), /HiddenAccount|SecretTitle|Client\.txt|AliceSmith/)

  const elevated = await collectElevatedAutomationStatus({ platform: 'win32', connection: { closed: false }, accepting: true, active: new Map([['1', {}]]) })
  assert.deepEqual(elevated, { supported: true, connected: true, accepting: true, activeCount: 1 })

  const update = await collectUpdateStatus({
    state: {
      status: 'available',
      mode: 'manual',
      source: 'cnb',
      channel: 'beta',
      supported: true,
      availableVersion: '2.12.0-beta.1',
      availableChannel: 'beta',
      availableIsPrerelease: true
    }
  })
  assert.equal(update.status, 'available')
  assert.equal(update.channel, 'beta')
  assert.equal(update.availableChannel, 'beta')
  assert.equal(update.availableIsPrerelease, true)

  const pcErrors = await collectRecentPriceCheckErrors({
    getErrorLog: () => ({
      entries: Array.from({ length: 7 }, (_, i) => ({
        id: `e-${i + 1}`,
        timestamp: '2026-09-01T00:00:00Z',
        stage: 'query',
        code: 'ERR',
        message: `fail token=secret_${i}`,
        itemText: `C:\\Users\\AliceSmith\\item_${i}`
      }))
    })
  }, { limit: 5, homeDirectory: 'C:\\Users\\AliceSmith' })
  assert.equal(pcErrors.length, 5)
  assert.equal(pcErrors[0].id, 'e-3')
  assert.doesNotMatch(JSON.stringify(pcErrors), /secret_|AliceSmith/)

  const settings = await collectRedactedSettingsSnapshot({
    priceCheck: { getStatus: () => ({ enabled: true, league: 'Standard', shortcut: 'Alt+D', options: { autoOpen: true } }) },
    shortcuts: { getScopeState: () => ({ enabled: true }) }
  }, {
    server: { id: 'cn', label: '国服' },
    gameWindowTitles: { getTitles: () => ['流放之路', 'CustomPrivateTitle'], getProcessNames: () => ['PathOfExile.exe'] }
  })
  assert.equal(settings.serverMode, 'cn')
  assert.deepEqual(settings.gameWindow, { titleCount: 2, processNameCount: 1 })
  assert.doesNotMatch(JSON.stringify(settings), /CustomPrivateTitle/)
})

test('electron/modules/ipc/system.js 使用异步设备采集并暴露 system-preview-diagnostics', async () => {
  const source = await fs.readFile(new URL('../electron/modules/ipc/system.js', import.meta.url), 'utf8')
  assert.match(source, /collectDeviceInfoAsync/)
  assert.doesNotMatch(source, /\bcollectDeviceInfo\(/)
  assert.match(source, /system-preview-diagnostics/)
  assert.match(source, /diagnosticProviders/)
  assert.match(source, /pythonLogBuffer/)
})

test('LocalizationService.getStatus 返回 serverId 且 collectSubsystemStatuses 兼容采集 marketLocalization.reason', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-diag-loc-'))
  try {
    const fakeDownloader = { load: () => null }
    const fakeHelper = { available: () => true }
    const verifyInstalled = () => ({ ready: false, mode: null, reason: '' })
    const intlService = new LocalizationService({
      storageRoot: root,
      serverId: 'international',
      downloader: fakeDownloader,
      helper: fakeHelper,
      verifyInstalled
    })
    const cnService = new LocalizationService({
      storageRoot: root,
      serverId: 'cn',
      downloader: fakeDownloader,
      helper: fakeHelper,
      verifyInstalled
    })

    assert.equal(intlService.getStatus().serverId, 'international')
    assert.equal(cnService.getStatus().serverId, 'cn')

    const subsystems = await collectSubsystemStatuses({
      localization: intlService,
      marketLocalization: {
        getStatus: () => ({
          supported: true,
          enabled: false,
          helperAvailable: true,
          state: 'error',
          reason: '请先完成简体或繁体游戏汉化，再启用市集翻译（C:\\Users\\AliceSmith\\PoE）'
        })
      }
    }, { homeDirectory: 'C:\\Users\\AliceSmith' })

    assert.equal(subsystems.localization.serverId, 'international')
    assert.equal(subsystems.marketLocalization.status, 'error')
    assert.match(subsystems.marketLocalization.error, /请先完成简体或繁体游戏汉化/)
    assert.doesNotMatch(subsystems.marketLocalization.error, /AliceSmith/)

    // 显式 error 优先于 reason，直接传入 snapshot 同样兼容 reason 字段
    const preferError = await collectSubsystemStatuses({
      marketLocalization: {
        getStatus: () => ({
          supported: true,
          enabled: false,
          helperAvailable: true,
          state: 'error',
          error: 'explicit_market_error',
          reason: 'fallback_reason'
        })
      }
    })
    assert.equal(preferError.marketLocalization.error, 'explicit_market_error')

    const snapshot = createDiagnosticsSnapshot({
      tier: 'basic',
      subsystems: {
        localization: intlService.getStatus(),
        marketLocalization: {
          supported: true,
          enabled: false,
          helperAvailable: true,
          state: 'error',
          reason: '市集翻译初始化失败'
        }
      }
    })
    assert.equal(snapshot.subsystems.localization.serverId, 'international')
    assert.equal(snapshot.subsystems.marketLocalization.status, 'error')
    assert.equal(snapshot.subsystems.marketLocalization.error, '市集翻译初始化失败')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('collectSubsystemStatuses 与 createDiagnosticsSnapshot 导出汉化脱敏失败字段并接入 DiagnosticEventStore', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-diag-loc-failure-'))
  try {
    const store = new DiagnosticEventStore({
      userDataPath: root,
      appVersion: '2.6.2',
      sessionId: '22222222-2222-4222-8222-222222222222'
    })
    const service = new LocalizationService({
      serverId: 'international',
      storageRoot: path.join(root, 'loc'),
      discover: async () => [],
      inspect: dir => ({ gameDirectory: dir, indexPath: path.join(dir, 'Bundles2', '_.index.bin'), manifestPath: path.join(dir, '..', '..', 'appmanifest_238960.acf'), buildId: '1', stateFlags: 4, appId: '238960' }),
      assertWritable: async dir => ({ gameDirectory: dir, indexPath: path.join(dir, 'Bundles2', '_.index.bin'), manifestPath: path.join(dir, '..', '..', 'appmanifest_238960.acf'), buildId: '1', stateFlags: 4, appId: '238960' }),
      helper: {
        available: () => true,
        async run() {
          throw Object.assign(new Error('游戏或缓存路径包含符号链接或目录联接，为防止误改原盘文件已阻止操作；请将游戏安装到普通本地磁盘目录'), {
            code: 'LOCALIZATION_FAILED',
            reasonCode: 'reparse_link_unsupported',
            phase: 'scan',
            errorType: 'UserError',
            exitCode: 1
          })
        }
      },
      diagnosticEvents: store,
      now: () => new Date('2026-12-19T08:45:00.000Z')
    })

    await assert.rejects(service.scan({ gameDirectory: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile' }), /符号链接或目录联接/)
    const eventDoc = await store.read()
    assert.equal(eventDoc.events.length, 1)
    assert.equal(eventDoc.events[0].area, 'localization')
    assert.equal(eventDoc.events[0].operation, 'localization_sync')
    assert.equal(eventDoc.events[0].reasonCode, 'invalid_configuration')
    assert.deepEqual(eventDoc.events[0].metadata, { errorCode: 'reparse_link_unsupported', exitCode: 1 })

    const collected = await collectSubsystemStatuses({ localization: service })
    assert.equal(collected.localization.lastPhase, 'scan')
    assert.equal(collected.localization.lastErrorCode, 'LOCALIZATION_FAILED')
    assert.equal(collected.localization.lastErrorReasonCode, 'reparse_link_unsupported')
    assert.equal(collected.localization.lastErrorType, 'UserError')
    assert.equal(collected.localization.lastErrorAt, '2026-12-19T08:45:00.000Z')

    const snapshot = createDiagnosticsSnapshot({
      tier: 'basic',
      subsystems: collected,
      recentEvents: eventDoc.events
    })
    assert.equal(snapshot.subsystems.localization.lastPhase, 'scan')
    assert.equal(snapshot.subsystems.localization.lastErrorCode, 'LOCALIZATION_FAILED')
    assert.equal(snapshot.subsystems.localization.lastErrorReasonCode, 'reparse_link_unsupported')
    assert.equal(snapshot.subsystems.localization.lastErrorType, 'UserError')
    assert.equal(snapshot.subsystems.localization.lastErrorAt, '2026-12-19T08:45:00.000Z')
    assert.ok(snapshot.findings.some(f => f.area === 'localization' && f.operation === 'localization_sync' && f.reasonCode === 'invalid_configuration'))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('createDiagnosticsSnapshot findings 正确处理失败恢复、恢复后复发及乱序事件时间线', () => {
  const base = {
    sessionId: '33333333-3333-4333-8333-333333333333',
    appVersion: '2.7.0',
    area: 'priceCheck',
    operation: 'query'
  }
  const failAt = (timestamp, repeatCount = 1) => ({
    ...base,
    timestamp,
    outcome: 'failed',
    reasonCode: 'clipboard_capture_empty',
    stageCode: 'capture',
    repeatCount
  })
  const recoverAt = (timestamp) => ({
    ...base,
    timestamp,
    outcome: 'recovered',
    reasonCode: 'recovered',
    stageCode: 'capture'
  })

  // 1. 失败 -> 恢复：应为 recovered
  const recoveredSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    recentEvents: [
      failAt('2026-12-24T04:42:57.000Z', 2),
      recoverAt('2026-12-24T04:43:13.000Z')
    ]
  })
  assert.equal(recoveredSnap.findings.length, 1)
  assert.equal(recoveredSnap.findings[0].status, 'recovered')
  assert.equal(recoveredSnap.findings[0].occurrenceCount, 2)

  // 2. 失败 -> 恢复 -> 复发失败：应重置回 active，并正确保留首尾时间与累计次数
  const relapsedSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    recentEvents: [
      failAt('2026-12-24T04:42:57.000Z', 2),
      recoverAt('2026-12-24T04:43:13.000Z'),
      failAt('2026-12-24T11:02:04.000Z', 4)
    ]
  })
  assert.equal(relapsedSnap.findings.length, 1)
  assert.equal(relapsedSnap.findings[0].status, 'active')
  assert.equal(relapsedSnap.findings[0].occurrenceCount, 6)
  assert.equal(relapsedSnap.findings[0].firstSeen, '2026-12-24T04:42:57.000Z')
  assert.equal(relapsedSnap.findings[0].lastSeen, '2026-12-24T11:02:04.000Z')
  assert.deepEqual(relapsedSnap.findings[0].evidence, ['recentEvents[0]', 'recentEvents[2]'])

  // 3. 复发后再恢复：应再次转为 recovered
  const reRecoveredSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    recentEvents: [
      failAt('2026-12-24T04:42:57.000Z', 2),
      recoverAt('2026-12-24T04:43:13.000Z'),
      failAt('2026-12-24T11:02:04.000Z', 4),
      recoverAt('2026-12-24T11:05:00.000Z')
    ]
  })
  assert.equal(reRecoveredSnap.findings[0].status, 'recovered')
  assert.equal(reRecoveredSnap.findings[0].occurrenceCount, 6)

  // 4. 乱序/最新优先输入：不得让更早的旧失败覆盖更新的恢复事件
  const reversedRecoveredSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    recentEvents: [
      recoverAt('2026-12-24T04:43:13.000Z'),
      failAt('2026-12-24T04:42:57.000Z', 2)
    ]
  })
  assert.equal(reversedRecoveredSnap.findings.length, 1)
  assert.equal(reversedRecoveredSnap.findings[0].status, 'recovered')
  assert.deepEqual(reversedRecoveredSnap.findings[0].evidence, ['recentEvents[1]'])

  const reversedRelapsedSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    recentEvents: [
      failAt('2026-12-24T11:02:04.000Z', 4),
      recoverAt('2026-12-24T04:43:13.000Z'),
      failAt('2026-12-24T04:42:57.000Z', 2)
    ]
  })
  assert.equal(reversedRelapsedSnap.findings.length, 1)
  assert.equal(reversedRelapsedSnap.findings[0].status, 'active')
  assert.equal(reversedRelapsedSnap.findings[0].firstSeen, '2026-12-24T04:42:57.000Z')
  assert.equal(reversedRelapsedSnap.findings[0].lastSeen, '2026-12-24T11:02:04.000Z')
  assert.deepEqual(reversedRelapsedSnap.findings[0].evidence, ['recentEvents[2]', 'recentEvents[0]'])
})

test('Item 621 诊断可观测性：洗图/做装运行错误码精准归因且 ipc/python 透传 errorCode', async () => {
  assert.ok(DIAGNOSTIC_REASON_CODES.has('target_read_failed'))
  assert.ok(DIAGNOSTIC_REASON_CODES.has('currency_depleted'))
  assert.ok(DIAGNOSTIC_REASON_CODES.has('foreground_lost'))

  assert.equal(classifyDiagnosticError({ errorCode: 'MAP_REREAD_FAILED' }, 'process_exit'), 'target_read_failed')
  assert.equal(classifyDiagnosticError({ errorCode: 'ROLLING_TARGET_READ_FAILED' }, 'process_exit'), 'target_read_failed')
  assert.equal(classifyDiagnosticError({ errorCode: 'CURRENCY_DEPLETED' }, 'process_exit'), 'currency_depleted')
  assert.equal(classifyDiagnosticError({ errorCode: 'GAME_NOT_FOREGROUND' }, 'process_exit'), 'foreground_lost')
  assert.equal(classifyDiagnosticStage({ errorCode: 'MAP_REREAD_FAILED' }, 'script_runtime'), 'capture')

  const sanitized = sanitizeDiagnosticEvent({
    timestamp: '2026-12-28T17:14:57.857Z',
    sessionId: '6483e36f-2728-4092-b876-489813be0a11',
    appVersion: '2.10.0',
    area: 'map',
    operation: 'script_runtime',
    outcome: 'failed',
    reasonCode: 'target_read_failed',
    stageCode: 'capture',
    metadata: { errorCode: 'MAP_REREAD_FAILED' }
  })
  assert.equal(sanitized.reasonCode, 'target_read_failed')
  assert.deepEqual(sanitized.metadata, { errorCode: 'MAP_REREAD_FAILED' })

  const pythonIpcSource = await fs.readFile(new URL('../electron/modules/ipc/python.js', import.meta.url), 'utf8')
  assert.match(pythonIpcSource, /sendErrorStatusOnce\(\{[\s\S]*?errorCode:\s*runtimeErrorCode \|\| runtimeFailureCode \|\| null/)
})
