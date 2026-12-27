import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import {
  assertGameClientWritable,
  detectGameClientKind,
  discoverGameClients,
  inspectGameClient,
  inspectStandaloneGame
} from '../electron/modules/localization/clientInstallation.js'
import { discoverEpicGames } from '../electron/modules/localization/epic.js'
import {
  createInstalledLocalizationVerifier,
  localizationInstallationRoot
} from '../electron/modules/localization/installedState.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationVersionMonitor } from '../electron/modules/localization/versionMonitor.js'
import {
  buildSanitizedLocalizationVersionReport
} from '../electron/modules/localization/versionTelemetryReporter.js'
import {
  createGameLogVersionReader,
  resolveFreshDetectedGameVersion
} from '../electron/modules/localization/versionComparison.js'
import { formatMissingLocalizationError } from '../electron/modules/localization/runtime.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import { resolveGameDirectoryForAffixCheck } from '../electron/modules/affixPatch/directoryResolver.js'
import { createStandaloneGameFixture } from './helpers/standaloneGgpkFixture.js'

const sha256 = value => createHash('sha256').update(value).digest('hex')

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-epic-loc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function makeEpicFixture(root, name = 'PathOfExile', {
  x64 = false,
  exeText = 'epic-exe-v1',
  indexText = 'epic-index-v1',
  logText = null
} = {}) {
  const gameDirectory = path.join(root, 'Epic Games', name)
  fs.mkdirSync(path.join(gameDirectory, 'Bundles2'), { recursive: true })
  const exePath = path.join(gameDirectory, x64 ? 'PathOfExile_x64EGS.exe' : 'PathOfExileEGS.exe')
  fs.writeFileSync(exePath, exeText)
  const indexPath = path.join(gameDirectory, 'Bundles2', '_.index.bin')
  fs.writeFileSync(indexPath, indexText)
  if (logText !== null) {
    fs.mkdirSync(path.join(gameDirectory, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(gameDirectory, 'logs', 'LatestClient.txt'), logText)
  }
  return {
    gameDirectory,
    exePath,
    indexPath,
    exeHash: sha256(exeText),
    indexHash: sha256(indexText)
  }
}

function mountSettings(localization, marketLocalization) {
  const { descriptor } = parse(fs.readFileSync(new URL('../src/domains/settings/GameLocalizationSettings.vue', import.meta.url), 'utf8'))
  const compiled = compileScript(descriptor, { id: 'epic-settings-test', inlineTemplate: true, genDefaultAs: 'component' }).content
    .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
    .replace(/^import .*$/gm, '')
  const component = new Function('Vue', 'electronApi', 'window', `${compiled}; return component`)(Vue, { localization, marketLocalization }, { electronAPI: {} })
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: type => node(type),
    createText: text => node('text', text),
    createComment: () => node('comment'),
    setText: (target, text) => { target.text = text },
    setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, _previous, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) { if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1) },
    parentNode: target => target.parent,
    nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })
  const root = node('root')
  const app = renderer.createApp(component)
  for (const name of ['el-card', 'el-form', 'el-form-item', 'el-segmented', 'el-input', 'el-select', 'el-option', 'el-button', 'el-alert', 'el-switch', 'el-dialog']) {
    const tag = name === 'el-button'
      ? 'button'
      : name === 'el-switch'
        ? 'switch'
        : name === 'el-segmented'
          ? 'segmented'
          : name === 'el-input'
            ? 'input'
            : name === 'el-select'
              ? 'select'
              : 'div'
    app.component(name, {
      setup: (_, { attrs, slots }) => () => Vue.h(tag, attrs, name === 'el-alert' ? attrs.title : slots.default?.())
    })
  }
  app.mount(root)
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  return {
    app,
    root,
    text,
    flatten,
    find: predicate => flatten(root).find(predicate),
    findAll: predicate => flatten(root).filter(predicate),
    button: label => flatten(root).find(node => node.type === 'button' && text(node) === label)
  }
}

const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Vue.nextTick() }

test('Epic 松散 Bundles2 识别、清单发现、PoE2/国服排除与独立可写校验', async t => {
  const root = temporary(t)
  const epic = makeEpicFixture(root)
  const epicX64 = makeEpicFixture(root, 'PathOfExileX64', { x64: true })

  const info = inspectGameClient(epic.gameDirectory)
  assert.equal(info.clientKind, 'epic')
  assert.equal(info.gameDirectory, path.resolve(epic.gameDirectory))
  assert.equal(info.indexPath, epic.indexPath)
  assert.equal(info.ggpkPath, '')
  assert.equal(info.executablePath, epic.exePath)
  assert.equal(info.buildId, null)
  assert.equal(info.manifestPath, undefined)
  assert.equal(inspectGameClient(epicX64.gameDirectory).executablePath, epicX64.exePath)
  assert.equal(detectGameClientKind(epic.gameDirectory), 'epic')
  assert.equal(detectGameClientKind({
    serverId: 'international',
    processName: 'PathOfExileEGS.exe',
    executablePath: epic.exePath
  }), 'epic')
  assert.throws(() => inspectStandaloneGame(epic.gameDirectory), /Epic/)

  // PoE2 目录与 Tencent 目录均不得被识别为 Epic PoE1
  const poe2Dir = path.join(root, 'Epic Games', 'PathOfExile2')
  fs.mkdirSync(poe2Dir, { recursive: true })
  fs.writeFileSync(path.join(poe2Dir, 'PathOfExile2EGS.exe'), 'poe2')
  fs.writeFileSync(path.join(poe2Dir, 'Content.ggpk'), 'x')
  assert.equal(detectGameClientKind(poe2Dir), 'unknown')
  assert.throws(() => inspectGameClient(poe2Dir), /流放之路 2/)

  // Epic manifest 发现：校验 InstallLocation/DisplayName/AppName，排除 PoE2 与非 PoE 清单
  const manifestDir = path.join(root, 'manifests')
  fs.mkdirSync(manifestDir, { recursive: true })
  const manifests = {
    'poe1.item': { DisplayName: 'Path of Exile', AppName: '9a05967bb86f48278f8626be42548985', InstallLocation: epic.gameDirectory },
    'poe1-x64.item': { DisplayName: 'Path of Exile', AppName: 'abcdef0123456789abcdef0123456789', InstallLocation: epicX64.gameDirectory },
    'poe2.item': { DisplayName: 'Path of Exile 2', AppName: 'poe2', InstallLocation: poe2Dir },
    'other.item': { DisplayName: 'Some Game', AppName: 'xyz', InstallLocation: epic.gameDirectory }
  }
  for (const [name, value] of Object.entries(manifests)) {
    fs.writeFileSync(path.join(manifestDir, name), JSON.stringify(value))
  }
  const discoveredEpic = await discoverEpicGames({ platform: 'win32', manifestsDir: manifestDir })
  assert.deepEqual(discoveredEpic.map(item => item.gameDirectory).sort(), [epic.gameDirectory, epicX64.gameDirectory].map(item => path.resolve(item)).sort())
  assert.ok(discoveredEpic.every(item => item.clientKind === 'epic'))

  const discoveredAll = await discoverGameClients({
    platform: 'win32',
    manifestsDir: manifestDir,
    execFileImpl: async () => { throw new Error('not installed') }
  })
  assert.deepEqual(discoveredAll.map(item => item.clientKind), ['epic', 'epic'])

  // Epic 不要求 Steam 清单/StateFlags，仅要求游戏进程退出
  const writable = await assertGameClientWritable(epic.gameDirectory, { platform: 'win32', processProbe: async () => [] })
  assert.equal(writable.clientKind, 'epic')
  await assert.rejects(
    assertGameClientWritable(epic.gameDirectory, { platform: 'win32', processProbe: async () => [1234] }),
    /退出流放之路/
  )
  await assert.rejects(
    assertGameClientWritable(epic.gameDirectory, { platform: 'win32', processProbe: async () => null }),
    /无法确认/
  )

  // 词缀检查目录解析保留 Epic 客户端类型
  const resolvedAffix = await resolveGameDirectoryForAffixCheck({
    serverId: 'international',
    gameDpi: { executablePath: epic.exePath, processName: 'PathOfExileEGS.exe', windowTitle: 'Path of Exile' }
  })
  assert.equal(resolvedAffix.clientKind, 'epic')
  assert.equal(resolvedAffix.gameDirectory, path.resolve(epic.gameDirectory))
})

test('Epic installedState 核验、外部还原失效与 LocalizationService 路径选择/映射激活', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'localization-store')
  const epic = makeEpicFixture(root, 'PathOfExile', { indexText: 'epic-patcher-applied-index' })
  const officialIndexHash = sha256('epic-official-index')
  const baselineBuildId = `epic-${officialIndexHash.slice(0, 16)}`
  const installationRoot = localizationInstallationRoot(storageRoot, epic.gameDirectory)
  fs.mkdirSync(installationRoot, { recursive: true })
  fs.writeFileSync(path.join(installationRoot, 'baseline.json'), JSON.stringify({
    version: 1,
    clientKind: 'epic',
    buildId: baselineBuildId,
    gameVersion: '3.30.0f',
    indexHash: officialIndexHash,
    indexFile: 'baselines/epic/original.index.bin'
  }))
  fs.writeFileSync(path.join(installationRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'epic',
    buildId: baselineBuildId,
    outputHash: epic.indexHash,
    releaseId: 'shared-rel-1',
    generation: 'g-epic',
    mode: 'simplified'
  }))

  const verify = createInstalledLocalizationVerifier()
  const ready = verify({ storageRoot, gameDirectory: epic.gameDirectory, releaseId: 'shared-rel-1', allowTraditional: true })
  assert.equal(ready.ready, true)
  assert.equal(ready.clientKind, 'epic')
  assert.equal(ready.mode, 'simplified')

  // Epic 验证/修复将资源还原为原版后，旧中文映射立即失效并标记外部还原
  fs.writeFileSync(epic.indexPath, 'epic-official-index')
  const reverted = verify({ storageRoot, gameDirectory: epic.gameDirectory, releaseId: 'shared-rel-1', allowTraditional: true })
  assert.equal(reverted.ready, false)
  assert.equal(reverted.externalRevertDetected, true)
  assert.equal(reverted.externalRevertCode, 'epic_external_restored')
  assert.match(reverted.reason, /Epic 版游戏资源已被修复或还原为原版/)
  fs.writeFileSync(epic.indexPath, 'epic-patcher-applied-index')

  const sharedBundle = {
    manifest: { releaseId: 'shared-rel-1', gameVersion: '3.30.0f' },
    entries: [{
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'Metadata/Items/Armours/BodyArmours/BodyInt16',
      field: 'Name',
      en: 'Vaal Regalia',
      tw: '瓦爾法衣',
      cn: '瓦尔法衣',
      sourceHash: sha256('Vaal Regalia')
    }],
    envelope: {}
  }
  fs.writeFileSync(path.join(storageRoot, 'active.json'), JSON.stringify({ manifest: { releaseId: 'shared-rel-1' } }))
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    clientKind: 'epic',
    gameDirectory: epic.gameDirectory,
    gameDirectories: { standalone: '', steam: '', epic: epic.gameDirectory },
    preferredMode: 'simplified',
    preferredModes: { standalone: null, steam: null, epic: 'simplified' }
  }))
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? sharedBundle : null },
    helper: { available: () => true },
    discover: async () => []
  })
  const status = service.getStatus()
  assert.equal(status.clientKind, 'epic')
  assert.equal(status.gameDirectory, path.resolve(epic.gameDirectory))
  assert.equal(status.mappingState, 'active')
  assert.equal(status.mode, 'simplified')
  assert.equal(status.resourceVersion, 'shared-rel-1')
  assert.equal(service.getActiveEntries().length, 1)
  assert.deepEqual(status.gameDirectories, {
    standalone: '',
    steam: '',
    epic: path.resolve(epic.gameDirectory)
  })

  const standaloneDir = path.join(root, 'POE Guojifu')
  createStandaloneGameFixture(standaloneDir)
  await assert.rejects(service.selectClient({ clientKind: 'steam', gameDirectory: epic.gameDirectory }), /所选目录为 Epic 版/)
  await assert.rejects(service.selectClient({ clientKind: 'standalone', gameDirectory: epic.gameDirectory }), /所选目录为 Epic 版/)
  await assert.rejects(service.selectClient({ clientKind: 'epic', gameDirectory: standaloneDir }), /所选目录为官网独立客户端/)

  // 切到空的 Steam 版本不串用 Epic 路径
  const steamEmpty = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamEmpty.clientKind, 'steam')
  assert.equal(steamEmpty.gameDirectory, '')
  assert.deepEqual(steamEmpty.gameDirectories.epic, path.resolve(epic.gameDirectory))
})

test('Epic 版本监控指纹、遥测白名单、外部还原抑制与市集明确拒绝', async t => {
  const HASH_A = 'a'.repeat(64)
  const HASH_B = 'b'.repeat(64)
  const t0 = 1_700_000_000_000
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'epic',
    logVersion: '3.30.0f',
    logMtimeMs: t0,
    executableMtimeMs: t0 - 10_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: false
  }), null)
  assert.equal(resolveFreshDetectedGameVersion({
    clientKind: 'epic',
    logVersion: '3.30.0f',
    logMtimeMs: t0,
    executableMtimeMs: t0 - 10_000,
    indexMtimeMs: t0 + 120_000,
    isActiveManagedIndex: true
  }), '3.30.0f')

  const input = {
    clientKind: 'epic',
    versionFingerprint: `epic:${HASH_A.slice(0, 12)}:${HASH_B.slice(0, 12)}`,
    detectedGameVersion: '3.30.0f',
    buildId: '27400000',
    executableSha256: HASH_A,
    officialIndexHash: HASH_B,
    dictionaryReleaseId: 'rel-1',
    dictionaryGameVersion: '3.30.0e',
    marketBaselineBuildId: '27317162',
    triggerReasons: ['version_newer_than_dictionary'],
    localizationSchemaStatus: 'compatible',
    mismatchedTables: [],
    marketCompatibilityStatus: 'compatible',
    marketFailureCode: 'ignored',
    detectionSource: 'startup_check'
  }
  const sanitized = buildSanitizedLocalizationVersionReport(input)
  assert.ok(sanitized)
  assert.equal(sanitized.clientKind, 'epic')
  assert.equal(sanitized.buildId, null)
  assert.equal(sanitized.marketBaselineBuildId, null)
  assert.equal(sanitized.marketCompatibilityStatus, 'not_applicable')
  assert.equal(sanitized.marketFailureCode, null)
  assert.equal(buildSanitizedLocalizationVersionReport({ ...input, versionFingerprint: `standalone:${HASH_A.slice(0, 12)}:${HASH_B.slice(0, 12)}` }), null)

  const root = temporary(t)
  const storageRoot = path.join(root, 'store')
  fs.mkdirSync(storageRoot, { recursive: true })
  fs.writeFileSync(path.join(storageRoot, 'ready.json'), JSON.stringify({
    manifest: { releaseId: 'rel-1', gameVersion: '3.30.0e' }
  }))
  const epic = makeEpicFixture(root, 'PathOfExile', {
    x64: true,
    exeText: 'MZ-epic-x64-exe',
    indexText: 'epic-monitor-index',
    logText: '2026/12/20 12:00:00 [INFO Client 1] [HTTP2] User agent: PoE release/tags/3.30.0f Windows x64\n'
  })
  const capturedReports = []
  const monitor = new LocalizationVersionMonitor({
    serverId: 'international',
    storageRoot,
    helper: { available: () => false },
    telemetryReporter: { enqueue: async report => { capturedReports.push(report); return { queued: true } } },
    readLogVersion: createGameLogVersionReader()
  })
  const result = await monitor.checkGameDirectory({ gameDirectory: epic.gameDirectory })
  assert.equal(result.reported, true)
  assert.equal(capturedReports.length, 1)
  assert.equal(capturedReports[0].clientKind, 'epic')
  assert.equal(capturedReports[0].versionFingerprint, `epic:${epic.exeHash.slice(0, 12)}:${epic.indexHash.slice(0, 12)}`)
  assert.equal(capturedReports[0].buildId, null)
  assert.equal(capturedReports[0].marketCompatibilityStatus, 'not_applicable')
  assert.ok(capturedReports[0].triggerReasons.includes('version_newer_than_dictionary'))

  const market = new MarketLocalizationService({
    serverId: 'international',
    platform: 'win32',
    storageRoot: root,
    executable: path.join(root, 'helper.exe'),
    catalogPath: path.join(root, 'catalog.json'),
    localization: {
      getStatus: () => ({ busy: false, closing: false, mode: 'simplified', mappingState: 'active', clientKind: 'epic', gameDirectory: epic.gameDirectory, resourceVersion: 'rel-1' })
    },
    processProbe: async () => []
  })
  assert.throws(() => market.managedState(), /Epic 客户端暂不支持市集翻译（仅支持 Steam 版）/)

  const marketFromDirectory = new MarketLocalizationService({
    serverId: 'international',
    platform: 'win32',
    storageRoot: root,
    executable: path.join(root, 'helper.exe'),
    catalogPath: path.join(root, 'catalog.json'),
    localization: {
      getStatus: () => ({ busy: false, closing: false, mode: 'simplified', mappingState: 'active', clientKind: null, gameDirectory: epic.gameDirectory, resourceVersion: 'rel-1' })
    },
    processProbe: async () => []
  })
  assert.throws(() => marketFromDirectory.managedState(), /Epic 客户端暂不支持市集翻译（仅支持 Steam 版）/)

  const runtimeError = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    clientKind: 'epic',
    configLanguage: 'en',
    thirdPartyPatchSignals: ['languages_dat_modified']
  })
  assert.match(runtimeError.message, /Epic Games Launcher/)
})

test('Epic 官方残留指引访问 Epic Games Launcher，市集开关禁用且不显示 Steam/PackCheck 引导', async t => {
  const calls = []
  const baseState = {
    helperAvailable: true,
    busy: false,
    clientKind: 'epic',
    gameDirectory: 'D:\\Epic Games\\PathOfExile',
    gameDirectories: { standalone: 'E:\\POE Guojifu', steam: '', epic: 'D:\\Epic Games\\PathOfExile' },
    mode: 'simplified',
    mappingState: 'active',
    games: [{ clientKind: 'epic', gameDirectory: 'D:\\Epic Games\\PathOfExile' }],
    scan: { clientKind: 'epic', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
  }
  let currentState = baseState
  let emitState
  const view = mountSettings(
    {
      status: async () => ({ success: true, data: currentState }),
      onState: cb => { emitState = cb; return () => {} },
      selectClient: async payload => {
        calls.push(['selectClient', payload])
        currentState = {
          ...currentState,
          clientKind: payload.clientKind,
          gameDirectory: currentState.gameDirectories[payload.clientKind] || '',
          scan: payload.clientKind === 'epic' ? baseState.scan : null,
          mode: payload.clientKind === 'epic' ? 'simplified' : null,
          mappingState: payload.clientKind === 'epic' ? 'active' : 'none'
        }
        return { success: true, data: currentState }
      },
      openGameDirectory: async input => {
        calls.push(['openGameDirectory', input])
        return { success: true, data: { opened: true, highlightedPackCheck: false } }
      },
      openSteamValidate: async () => { calls.push(['openSteamValidate']); return { success: true, data: { opened: true } } },
      onState: cb => { emitState = cb; return () => {} }
    },
    { status: async () => ({ success: true, data: { state: 'disabled', autoEnabled: false, enabled: false, busy: false } }), onState: () => () => {} }
  )
  t.after(() => view.app.unmount())
  await flush()

  const segmented = view.find(node => node.type === 'segmented')
  assert.deepEqual(segmented.props.options, [
    { label: '官网版', value: 'standalone' },
    { label: 'Steam 版', value: 'steam' },
    { label: 'Epic 版', value: 'epic' }
  ])
  assert.equal(segmented.props.modelValue, 'epic')
  const text = view.text(view.root)
  assert.match(text, /Epic 国际服（Bundles2）/)
  assert.match(text, /Epic 客户端暂不支持市集翻译（仅支持 Steam 版）/)
  assert.equal(view.find(node => node.type === 'switch').props.disabled, true)
  assert.equal(view.button('Steam 验证游戏完整性'), undefined)
  assert.equal(view.button('打开游戏目录（运行 PackCheck.exe）'), undefined)

  emitState({
    ...baseState,
    mappingState: 'none',
    mode: null,
    scan: null,
    thirdPartyPatchSignals: ['languages_dat_modified'],
    lastResetResult: { reset: true, clientKind: 'epic', configLanguage: 'en', remainingThirdPartySignals: ['languages_dat_modified'] }
  })
  await Vue.nextTick()
  assert.equal(view.button('Steam 验证游戏完整性'), undefined)
  assert.equal(view.button('打开游戏目录（运行 PackCheck.exe）'), undefined)
  const epicGuide = view.button('打开游戏目录（通过 Epic Games Launcher 验证）')
  assert.ok(epicGuide)
  await epicGuide.props.onClick()
  await flush()
  assert.deepEqual(calls[0], ['openGameDirectory', { clientKind: 'epic', gameDirectory: 'D:\\Epic Games\\PathOfExile' }])
  assert.match(view.text(view.root), /Epic Games Launcher/)
  assert.match(view.text(view.root), /验证文件完整性/)

  // 切换到未配置的 Steam 版不串用 Epic 路径，也不自动触发汉化
  segmented.props['onUpdate:modelValue']('steam')
  await segmented.props.onChange('steam')
  await flush()
  assert.equal(view.find(node => node.type === 'input').props['model-value'], '')
  assert.equal(calls.some(([op]) => op === 'apply'), false)
})
