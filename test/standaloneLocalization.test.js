import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { hashGgpkIndex, murmurHash2Utf16Lower } from '../electron/modules/localization/ggpkReader.js'
import {
  assertGameClientWritable,
  discoverGameClients,
  discoverStandaloneGames,
  inspectGameClient,
  inspectStandaloneGame,
  probeStandaloneBlockingProcesses
} from '../electron/modules/localization/clientInstallation.js'
import {
  createInstalledLocalizationVerifier,
  localizationInstallationRoot,
  resolveInstalledLocalizationRoot
} from '../electron/modules/localization/installedState.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { buildSyntheticGgpk, createStandaloneGameFixture } from './helpers/standaloneGgpkFixture.js'

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-standalone-loc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function makeSteamFixture(root, name = 'steam-lib', buildId = '27317162', indexText = 'steam-index') {
  const steamapps = path.join(root, name, 'steamapps')
  const gameDirectory = path.join(steamapps, 'common', 'Path of Exile')
  fs.mkdirSync(path.join(gameDirectory, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(gameDirectory, 'PathOfExileSteam.exe'), 'steam-exe')
  fs.writeFileSync(path.join(gameDirectory, 'Bundles2', '_.index.bin'), indexText)
  fs.writeFileSync(
    path.join(steamapps, 'appmanifest_238960.acf'),
    `"AppState" { "appid" "238960" "installdir" "Path of Exile" "buildid" "${buildId}" "StateFlags" "4" }`
  )
  return gameDirectory
}

function mountSettings(localization, marketLocalization) {
  const { descriptor } = parse(fs.readFileSync(new URL('../src/domains/settings/GameLocalizationSettings.vue', import.meta.url), 'utf8'))
  const compiled = compileScript(descriptor, { id: 'standalone-settings-test', inlineTemplate: true, genDefaultAs: 'component' }).content
    .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
    .replace(/^import .*$/gm, '')
  const component = new Function('Vue', 'electronApi', 'window', `${compiled}; return component`)(Vue, { localization, marketLocalization }, { electronAPI: {} })
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: type => node(type), createText: text => node('text', text), createComment: () => node('comment'),
    setText: (target, text) => { target.text = text }, setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, _previous, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) { if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1) },
    parentNode: target => target.parent, nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1]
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

test('GGPK v3 只读解析器与真实元数据快照 NameHash 一致，且能拦截版本变更与载荷篡改', t => {
  const snapshot = JSON.parse(fs.readFileSync(new URL('./fixtures/standalone-localization/standalone-metadata-snapshot.json', import.meta.url), 'utf8'))
  for (const [name, expectedHex] of Object.entries({ ...snapshot.ggpk.rootEntryNameHashes, ...snapshot.ggpk.bundles2KeyNameHashes })) {
    assert.equal(`0x${murmurHash2Utf16Lower(name).toString(16).padStart(8, '0')}`, expectedHex, `NameHash mismatch for ${name}`)
  }

  const root = temporary(t)
  const payload = Buffer.from('standalone-index-v3-content')
  const fixture = createStandaloneGameFixture(path.join(root, 'POE Guojifu'), { indexBytes: payload })
  const read = hashGgpkIndex(fixture.ggpkPath)
  assert.equal(read.indexHash, createHash('sha256').update(payload).digest('hex'))
  assert.equal(read.location.version, 3)
  assert.equal(read.location.indexDataLength, payload.length)

  const v4 = buildSyntheticGgpk({ indexBytes: payload, version: 4 })
  const v4Path = path.join(root, 'v4.ggpk')
  fs.writeFileSync(v4Path, v4.buffer)
  assert.throws(() => hashGgpkIndex(v4Path), /不支持的 GGPK 版本/)

  const tamperedPath = path.join(root, 'tampered.ggpk')
  const tamperedBuf = Buffer.from(fixture.buffer)
  tamperedBuf[read.location.indexDataOffset] ^= 0xff
  fs.writeFileSync(tamperedPath, tamperedBuf)
  assert.throws(() => hashGgpkIndex(tamperedPath), /哈希校验失败/)
})

test('客户端探测统一支持 Steam 与官网独立客户端，拒绝国服目录并合并双装结果', async t => {
  const root = temporary(t)
  const steamDir = makeSteamFixture(root)
  const standaloneDir = path.join(root, 'POE Guojifu')
  createStandaloneGameFixture(standaloneDir)
  const tencentDir = path.join(root, 'WeGamePoE')
  fs.mkdirSync(tencentDir, { recursive: true })
  fs.writeFileSync(path.join(tencentDir, 'Content.ggpk'), 'x')
  fs.writeFileSync(path.join(tencentDir, 'PathOfExile.exe'), 'x')
  fs.writeFileSync(path.join(tencentDir, 'PathOfExileTencent.exe'), 'x')

  assert.equal(inspectGameClient(steamDir).clientKind, 'steam')
  const standaloneInfo = inspectGameClient(standaloneDir)
  assert.equal(standaloneInfo.clientKind, 'standalone')
  assert.equal(standaloneInfo.ggpkPath, path.join(standaloneDir, 'Content.ggpk'))
  assert.throws(() => inspectStandaloneGame(tencentDir), /国服客户端/)
  assert.throws(() => inspectStandaloneGame(steamDir), /Steam/)

  const discoveredStandalone = await discoverStandaloneGames({
    platform: 'win32',
    execFileImpl: async (_exe, args) => {
      if (args[1] === 'HKCU\\Software\\GrindingGearGames\\Path of Exile') {
        return { stdout: `\r\nHKEY_CURRENT_USER\\Software\\GrindingGearGames\\Path of Exile\r\n    InstallLocation    REG_SZ    ${standaloneDir}\\\r\n` }
      }
      throw new Error('not found')
    }
  })
  assert.equal(discoveredStandalone.length, 1)
  assert.equal(discoveredStandalone[0].clientKind, 'standalone')
  assert.equal(discoveredStandalone[0].gameDirectory, path.resolve(standaloneDir))

  const steamRoot = path.join(root, 'steam-lib')
  const discoveredAll = await discoverGameClients({
    platform: 'win32',
    execFileImpl: async (_exe, args) => {
      if (args[1] === 'HKCU\\Software\\Valve\\Steam') {
        return { stdout: `    SteamPath    REG_SZ    ${steamRoot}\r\n` }
      }
      if (args[1] === 'HKCU\\Software\\GrindingGearGames\\Path of Exile') {
        return { stdout: `    InstallLocation    REG_SZ    ${standaloneDir}\r\n` }
      }
      throw new Error('not found')
    }
  })
  assert.deepEqual(discoveredAll.map(item => item.clientKind).sort(), ['standalone', 'steam'])

  await assert.rejects(
    assertGameClientWritable(standaloneDir, { platform: 'win32', standaloneProcessProbe: async () => [888] }),
    /PackCheck/
  )
  await assert.rejects(
    assertGameClientWritable(standaloneDir, { platform: 'win32', standaloneProcessProbe: async () => null }),
    /无法确认/
  )
  assert.equal((await assertGameClientWritable(standaloneDir, { platform: 'win32', standaloneProcessProbe: async () => [] })).clientKind, 'standalone')

  const probed = await probeStandaloneBlockingProcesses({
    execFileImpl: async () => ({ stdout: JSON.stringify([{ Name: 'PackCheck.exe', ProcessId: 777 }]) })
  })
  assert.deepEqual(probed, [777])
})

test('官网版 installedState 快速只读核验、外部更新失效停用、双装隔离与运行时查价映射打通', t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'localization-store')
  const standaloneDir = path.join(root, 'POE Guojifu')
  const steamDir = makeSteamFixture(root, 'steam-lib', '27317162', 'steam-applied-index')
  const standaloneFixture = createStandaloneGameFixture(standaloneDir, { indexBytes: Buffer.from('standalone-applied-index') })

  const standaloneRoot = localizationInstallationRoot(storageRoot, standaloneDir)
  const steamRoot = localizationInstallationRoot(storageRoot, steamDir)
  fs.mkdirSync(standaloneRoot, { recursive: true })
  fs.mkdirSync(steamRoot, { recursive: true })
  fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'standalone',
    buildId: `ggpk-${standaloneFixture.indexHash.slice(0, 16)}`,
    outputHash: standaloneFixture.indexHash,
    releaseId: 'shared-rel-1',
    generation: 'g-standalone',
    mode: 'simplified'
  }))
  fs.writeFileSync(path.join(steamRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'steam',
    buildId: '27317162',
    outputHash: createHash('sha256').update('steam-applied-index').digest('hex'),
    releaseId: 'shared-rel-1',
    generation: 'g-steam',
    mode: 'simplified'
  }))

  const verify = createInstalledLocalizationVerifier()
  const standaloneVerified = verify({ storageRoot, gameDirectory: standaloneDir, releaseId: 'shared-rel-1', allowTraditional: true })
  assert.equal(standaloneVerified.ready, true)
  assert.equal(standaloneVerified.clientKind, 'standalone')
  assert.equal(standaloneVerified.mode, 'simplified')
  assert.equal(verify({ storageRoot, gameDirectory: steamDir, releaseId: 'shared-rel-1', allowTraditional: true }).ready, true)

  // Standalone active state activates LocalizationRuntime with the shared signed dictionary.
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({ gameDirectory: standaloneDir, preferredMode: 'simplified' }))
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
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: {}
  }
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? sharedBundle : null },
    helper: { available: () => true }
  })
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => service.getActiveEntries(),
    revision: () => service.getActiveRevision(),
    status: () => service.getStatus()
  })
  assert.equal(service.getStatus().clientKind, 'standalone')
  assert.equal(service.getStatus().mappingState, 'active')
  assert.equal(runtime.current().revision, 'shared-rel-1')
  assert.equal(runtime.dictionary.localize('Vaal Regalia'), '瓦尔法衣')
  assert.ok(runtime.dictionary.aliasesFor('Vaal Regalia').includes('瓦尔法衣'))

  // Pending journal on standalone blocks standalone without affecting Steam.
  fs.writeFileSync(path.join(standaloneRoot, 'transaction.json'), '{}')
  assert.equal(verify({ storageRoot, gameDirectory: standaloneDir, releaseId: 'shared-rel-1' }).ready, false)
  assert.equal(verify({ storageRoot, gameDirectory: steamDir, releaseId: 'shared-rel-1' }).ready, true)
  fs.unlinkSync(path.join(standaloneRoot, 'transaction.json'))

  // Official update replaces _.index.bin inside Content.ggpk -> mapping immediately becomes unavailable.
  const updated = buildSyntheticGgpk({ indexBytes: Buffer.from('official-updated-index-3-30-1') })
  fs.writeFileSync(standaloneFixture.ggpkPath, updated.buffer)
  assert.equal(service.getStatus().mappingState, 'unavailable')
  assert.match(service.getStatus().mappingWarning, /索引已改变/)
  assert.equal(service.getActiveEntries().length, 0)
})

test('市集翻译在官网独立客户端下被明确拦截，Steam 端保持可用', async t => {
  const root = temporary(t)
  const standaloneDir = path.join(root, 'POE Guojifu')
  createStandaloneGameFixture(standaloneDir)
  const market = new MarketLocalizationService({
    serverId: 'international',
    platform: 'win32',
    storageRoot: root,
    executable: path.join(root, 'helper.exe'),
    catalogPath: path.join(root, 'catalog.json'),
    localization: {
      getStatus: () => ({ busy: false, closing: false, mode: 'simplified', mappingState: 'active', clientKind: 'standalone', gameDirectory: standaloneDir, resourceVersion: 'rel-1' })
    },
    processProbe: async () => []
  })
  assert.throws(() => market.managedState(), /官网独立客户端暂不支持市集翻译/)

  const steamDir = makeSteamFixture(root)
  const steamMarket = new MarketLocalizationService({
    serverId: 'international',
    platform: 'win32',
    storageRoot: root,
    executable: path.join(root, 'helper.exe'),
    catalogPath: path.join(root, 'catalog.json'),
    localization: {
      getStatus: () => ({ busy: false, closing: false, mode: 'simplified', mappingState: 'active', clientKind: 'steam', gameDirectory: steamDir, resourceVersion: 'rel-1' })
    },
    processProbe: async () => []
  })
  assert.equal(steamMarket.managedState().gameDirectory, steamDir)
})

test('GameLocalizationSettings 使用官网版/Steam版分段切换，无重复下拉框，隔离状态且切换不自动打补丁', async t => {
  const calls = []
  let currentState = {
    helperAvailable: true,
    busy: false,
    clientKind: 'standalone',
    gameDirectory: 'E:\\POE Guojifu',
    gameDirectories: { standalone: 'E:\\POE Guojifu', steam: '' },
    mode: 'simplified',
    mappingState: 'active',
    games: [
      { clientKind: 'standalone', gameDirectory: 'E:\\POE Guojifu' }
    ],
    scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
  }
  const view = mountSettings(
    {
      status: async () => ({ success: true, data: currentState }),
      selectClient: async payload => {
        calls.push(['selectClient', payload])
        if (payload.clientKind === 'steam' && payload.gameDirectory === undefined) {
          currentState = {
            ...currentState,
            clientKind: 'steam',
            gameDirectory: currentState.gameDirectories.steam,
            mode: null,
            mappingState: 'none',
            scan: null
          }
        } else if (payload.clientKind === 'steam' && typeof payload.gameDirectory === 'string') {
          currentState = {
            ...currentState,
            clientKind: 'steam',
            gameDirectory: payload.gameDirectory,
            gameDirectories: { ...currentState.gameDirectories, steam: payload.gameDirectory },
            mode: null,
            mappingState: 'none',
            scan: null
          }
        } else if (payload.clientKind === 'standalone' && payload.gameDirectory === undefined) {
          currentState = {
            ...currentState,
            clientKind: 'standalone',
            gameDirectory: currentState.gameDirectories.standalone,
            mode: 'simplified',
            mappingState: 'active',
            scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
          }
        }
        return { success: true, data: currentState }
      },
      pickDirectory: async payload => {
        calls.push(['pickDirectory', payload])
        return { success: true, canceled: false, gameDirectory: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile' }
      },
      apply: async payload => {
        calls.push(['apply', payload])
        return { success: true, data: currentState }
      },
      restore: async payload => {
        calls.push(['restore', payload])
        return { success: true, data: currentState }
      },
      onState: () => () => {}
    },
    { status: async () => ({ success: true, data: { state: 'disabled', autoEnabled: false, enabled: false, busy: false } }), onState: () => () => {} }
  )
  t.after(() => view.app.unmount())
  await flush()

  // 仅有一个路径输入框、无下方重复下拉框、分段切换包含官网版与 Steam 版
  assert.equal(view.findAll(node => node.type === 'select').length, 0)
  assert.equal(view.findAll(node => node.type === 'input').length, 1)
  const segmented = view.find(node => node.type === 'segmented')
  assert.ok(segmented)
  assert.deepEqual(segmented.props.options, [
    { label: '官网版', value: 'standalone' },
    { label: 'Steam 版', value: 'steam' }
  ])
  assert.equal(segmented.props.modelValue, 'standalone')
  assert.equal(view.find(node => node.type === 'input').props['model-value'], 'E:\\POE Guojifu')

  const fullText = view.text(view.root)
  assert.match(fullText, /支持 Steam 与官网独立客户端本体简繁汉化/)
  assert.match(fullText, /官网独立客户端（Content\.ggpk）/)
  assert.match(fullText, /官网独立客户端暂不支持市集翻译/)
  assert.match(fullText, /PackCheck\.exe/)
  assert.equal(view.find(node => node.type === 'switch').props.disabled, true)

  // 切换到未配置的 Steam 版：输入框必须为空（不串用官网版目录），恢复按钮禁用，状态清零，且不触发 apply
  segmented.props['onUpdate:modelValue']('steam')
  await segmented.props.onChange('steam')
  await Vue.nextTick()
  assert.equal(view.find(node => node.type === 'input').props['model-value'], '')
  assert.equal(view.button('恢复原版').props.disabled, true)
  assert.equal(view.find(node => node.type === 'switch').props.disabled, false)
  assert.match(view.text(view.root), /Steam 国际服/)
  assert.match(view.text(view.root), /等待检测/)
  assert.doesNotMatch(view.text(view.root), /3\.30\.0f|已切换简体/)
  assert.equal(calls.some(([op]) => op === 'apply'), false)

  // 手选 Steam 目录后仅记住 Steam 目录，切简体携带 Steam clientKind 与路径
  await view.button('选择目录').props.onClick()
  await Vue.nextTick()
  assert.equal(view.find(node => node.type === 'input').props['model-value'], 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile')
  assert.equal(view.button('恢复原版').props.disabled, false)
  await view.button('切简体').props.onClick()
  await Vue.nextTick()
  assert.deepEqual(calls.at(-1), ['apply', {
    clientKind: 'steam',
    gameDirectory: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile',
    mode: 'simplified'
  }])

  // 切回官网版：恢复记住的官网版目录与已汉化状态
  segmented.props['onUpdate:modelValue']('standalone')
  await segmented.props.onChange('standalone')
  await Vue.nextTick()
  assert.equal(view.find(node => node.type === 'input').props['model-value'], 'E:\\POE Guojifu')
  assert.match(view.text(view.root), /3\.30\.0f/)
  assert.equal(view.find(node => node.type === 'switch').props.disabled, true)
})

test('LocalizationService 双版本路径记忆、旧配置兼容、自动探测不串用与状态隔离', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'localization-store')
  const standaloneDir = path.join(root, 'POE Guojifu')
  const steamDir = makeSteamFixture(root, 'steam-lib', '27317162', 'steam-original-index')
  const standaloneFixture = createStandaloneGameFixture(standaloneDir, { indexBytes: Buffer.from('standalone-applied-index') })
  const standaloneRoot = localizationInstallationRoot(storageRoot, standaloneDir)
  fs.mkdirSync(standaloneRoot, { recursive: true })
  fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'standalone',
    buildId: `ggpk-${standaloneFixture.indexHash.slice(0, 16)}`,
    outputHash: standaloneFixture.indexHash,
    releaseId: 'shared-rel-1',
    generation: 'g-standalone',
    mode: 'simplified'
  }))
  // 模拟旧版 settings.json（仅有 gameDirectory 与 preferredMode）
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    gameDirectory: standaloneDir,
    preferredMode: 'simplified'
  }))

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
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: {}
  }

  let helperCalls = 0
  let discoveredGames = [{ clientKind: 'standalone', gameDirectory: standaloneDir, ggpkPath: standaloneFixture.ggpkPath }]
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? sharedBundle : null },
    helper: { available: () => true, run: async () => { helperCalls++; return { applied: false } } },
    discover: async () => discoveredGames
  })

  // 1. 旧配置自动识别为官网版，Steam 路径为空
  const initial = service.getStatus()
  assert.equal(initial.clientKind, 'standalone')
  assert.equal(initial.gameDirectory, path.resolve(standaloneDir))
  assert.deepEqual(initial.gameDirectories, { standalone: path.resolve(standaloneDir), steam: '' })
  assert.equal(initial.mode, 'simplified')
  assert.equal(initial.mappingState, 'active')
  assert.equal(helperCalls, 0)

  // 2. 切到 Steam 版（机器未装 Steam）：不串用官网版路径，不报错警告，不自动打补丁
  const steamEmpty = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamEmpty.clientKind, 'steam')
  assert.equal(steamEmpty.gameDirectory, '')
  assert.deepEqual(steamEmpty.gameDirectories, { standalone: path.resolve(standaloneDir), steam: '' })
  assert.equal(steamEmpty.mode, null)
  assert.equal(steamEmpty.preferredMode, null)
  assert.equal(steamEmpty.mappingState, 'none')
  assert.equal(steamEmpty.mappingWarning, '')
  assert.equal(helperCalls, 0)

  // 3. Steam 未配置且探测仅见官网版时，点切简体/恢复原版绝不串用官网版
  await assert.rejects(service.apply({ clientKind: 'steam', gameDirectory: '', mode: 'simplified' }), /未检测到Steam 版|未检测到 Steam 版/)
  await assert.rejects(service.restore({ clientKind: 'steam', gameDirectory: '' }), /请先选择Steam 版|请先选择 Steam 版/)
  assert.equal(helperCalls, 0)

  // 4. 在官网版下手选 Steam 目录（或反之）应被明确拒绝且不覆盖原路径
  await assert.rejects(service.selectClient({ clientKind: 'standalone', gameDirectory: steamDir }), /所选目录为 Steam 版/)
  await assert.rejects(service.selectClient({ clientKind: 'steam', gameDirectory: standaloneDir }), /所选目录为官网独立客户端/)
  assert.deepEqual(service.getStatus().gameDirectories, { standalone: path.resolve(standaloneDir), steam: '' })

  // 5. 自动探测发现双装后，切换未配置 Steam 版仅填充 Steam 自身路径且不自动打补丁
  discoveredGames = [
    { clientKind: 'standalone', gameDirectory: standaloneDir, ggpkPath: standaloneFixture.ggpkPath },
    { clientKind: 'steam', gameDirectory: steamDir }
  ]
  service.discoveredOnce = false
  service.state.games = []
  const steamDetected = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamDetected.clientKind, 'steam')
  assert.equal(steamDetected.gameDirectory, path.resolve(steamDir))
  assert.deepEqual(steamDetected.gameDirectories, {
    standalone: path.resolve(standaloneDir),
    steam: path.resolve(steamDir)
  })
  assert.equal(steamDetected.mode, null)
  assert.equal(steamDetected.mappingState, 'none')
  assert.equal(helperCalls, 0)

  // 6. 重启后两个版本目录与当前选中版本均被记住，切回官网版立即恢复已汉化状态
  const restarted = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? sharedBundle : null },
    helper: { available: () => true, run: async () => { helperCalls++; return { applied: false } } },
    discover: async () => discoveredGames
  })
  assert.equal(restarted.getStatus().clientKind, 'steam')
  assert.equal(restarted.getStatus().gameDirectory, path.resolve(steamDir))
  assert.equal(restarted.getStatus().mode, null)
  const backStandalone = await restarted.selectClient({ clientKind: 'standalone' })
  assert.equal(backStandalone.clientKind, 'standalone')
  assert.equal(backStandalone.gameDirectory, path.resolve(standaloneDir))
  assert.equal(backStandalone.mode, 'simplified')
  assert.equal(backStandalone.mappingState, 'active')
  assert.equal(helperCalls, 0)

  // 7. 清空 Steam 目录后切走再切回保持空白，但双装恢复一端不影响另一端已汉化状态
  await restarted.selectClient({ clientKind: 'steam', gameDirectory: '' })
  await restarted.selectClient({ clientKind: 'standalone' })
  const steamStillCleared = await restarted.selectClient({ clientKind: 'steam' })
  assert.equal(steamStillCleared.gameDirectory, '')

  // 双装均已应用简体时，恢复 Steam 版不破坏官网版已应用词库
  const steamRoot = localizationInstallationRoot(storageRoot, steamDir)
  fs.mkdirSync(steamRoot, { recursive: true })
  fs.writeFileSync(path.join(steamRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'steam',
    buildId: '27317162',
    outputHash: createHash('sha256').update('steam-original-index').digest('hex'),
    releaseId: 'shared-rel-1',
    generation: 'g-steam',
    mode: 'simplified'
  }))
  const dualService = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? sharedBundle : null },
    helper: {
      available: () => true,
      run: async (op, payload) => {
        if (op === 'restore' && path.resolve(payload.gameDirectory) === path.resolve(steamDir)) {
          fs.rmSync(path.join(steamRoot, 'transaction-active.json'), { force: true })
          return { clientKind: 'steam', applied: false, restored: true }
        }
        return { applied: false }
      }
    },
    assertWritable: async dir => inspectGameClient(dir),
    discover: async () => discoveredGames
  })
  await dualService.selectClient({ clientKind: 'steam', gameDirectory: steamDir })
  assert.equal(dualService.getStatus().mode, 'simplified')
  await dualService.restore({ clientKind: 'steam', gameDirectory: steamDir })
  assert.equal(dualService.getStatus().mode, null)
  assert.equal(dualService.getActiveEntries().length, 0)
  const standaloneAfterSteamRestore = await dualService.selectClient({ clientKind: 'standalone' })
  assert.equal(standaloneAfterSteamRestore.mode, 'simplified')
  assert.equal(standaloneAfterSteamRestore.mappingState, 'active')
  assert.equal(dualService.getActiveEntries().length, 1)

  // 8. localization:select-client IPC 受服模式门禁保护
  assert.equal(serverChannelFailure({ id: 'international' }, 'localization:select-client'), null)
  assert.equal(serverChannelFailure({ id: 'cn' }, 'localization:select-client').code, 'SERVER_FEATURE_UNAVAILABLE')
  assert.equal(serverChannelFailure({ id: 'international' }, 'localization:select-client', true).code, 'SERVER_SWITCHING')
})

test('官网版同版本被官方修复/PackCheck 还原后：清除陈旧 applied、允许用 LibGGPK3 重新应用，且不影响 Steam 路径与已汉化状态', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'storage')
  const standaloneDir = path.join(root, 'POE Guojifu')
  const steamDir = makeSteamFixture(root, 'steam-dual', '27317162', 'steam-patched-index')
  const baselineIndexBytes = Buffer.from('official-3-30-0f-baseline-index')
  const patchedIndexBytes = Buffer.from('patched-3-30-0f-simplified-index')
  const baselineHash = createHash('sha256').update(baselineIndexBytes).digest('hex')
  const patchedHash = createHash('sha256').update(patchedIndexBytes).digest('hex')
  const steamPatchedHash = createHash('sha256').update('steam-patched-index').digest('hex')
  const standaloneFixture = createStandaloneGameFixture(standaloneDir, { indexBytes: patchedIndexBytes })
  const standaloneRoot = localizationInstallationRoot(storageRoot, standaloneDir)
  const steamRoot = localizationInstallationRoot(storageRoot, steamDir)
  fs.mkdirSync(standaloneRoot, { recursive: true })
  fs.mkdirSync(steamRoot, { recursive: true })

  fs.writeFileSync(path.join(standaloneRoot, 'baseline.json'), JSON.stringify({
    version: 1,
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    gameVersion: '3.30.0f',
    indexHash: baselineHash,
    indexFile: 'baselines/test.index.bin',
    clientKind: 'standalone'
  }))
  fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'standalone',
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    outputHash: patchedHash,
    releaseId: 'shared-rel-1',
    generation: 'g-standalone',
    mode: 'simplified'
  }))
  fs.writeFileSync(path.join(steamRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'steam',
    buildId: '27317162',
    outputHash: steamPatchedHash,
    releaseId: 'shared-rel-1',
    generation: 'g-steam',
    mode: 'simplified'
  }))
  fs.writeFileSync(path.join(storageRoot, 'active.json'), JSON.stringify({ manifest: { releaseId: 'shared-rel-1' } }))
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    clientKind: 'standalone',
    gameDirectory: standaloneDir,
    gameDirectories: { standalone: standaloneDir, steam: steamDir },
    preferredMode: 'simplified',
    preferredModes: { standalone: 'simplified', steam: 'simplified' }
  }))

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
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: {}
  }

  let checkCalled = 0
  const helperCalls = []
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: {
      load: file => (file === 'active.json' || file === 'ready.json') ? sharedBundle : null,
      check: async () => { checkCalled += 1; return { releaseId: 'shared-rel-1', gameVersion: '3.30.0f', missingObjects: 0 } },
      download: async () => ({ releaseId: 'shared-rel-1', downloadedBytes: 0, downloadedObjects: 0 }),
      activate: () => {}
    },
    helper: {
      available: () => true,
      run: async (op, input) => {
        helperCalls.push({ op, input })
        if (op === 'scan') {
          return {
            clientKind: 'standalone',
            gameVersion: '3.30.0f',
            applied: false,
            externalRevertDetected: true,
            externalRevertCode: 'standalone_external_restored',
            externalRevertMessage: '检测到官网版 Content.ggpk 索引已被官方修复或还原为原版，汉化未生效。'
          }
        }
        if (op === 'apply') {
          const appliedGgpk = buildSyntheticGgpk({ indexBytes: patchedIndexBytes })
          fs.writeFileSync(standaloneFixture.ggpkPath, appliedGgpk.buffer)
          return {
            clientKind: 'standalone',
            gameVersion: '3.30.0f',
            applied: true,
            mode: input.mode || 'simplified',
            resourceVersion: 'shared-rel-1'
          }
        }
        throw new Error(`unexpected op ${op}`)
      }
    },
    discover: async () => [
      { clientKind: 'standalone', gameDirectory: standaloneDir, ggpkPath: standaloneFixture.ggpkPath },
      { clientKind: 'steam', gameDirectory: steamDir }
    ],
    assertWritable: async dir => inspectGameClient(dir)
  })

  service.state.scan = { clientKind: 'standalone', gameVersion: '3.30.0f', applied: true, mode: 'simplified', resourceVersion: 'shared-rel-1' }
  assert.equal(service.getStatus().mappingState, 'active')
  assert.equal(service.getStatus().scan.applied, true)

  // PackCheck / official repair restores _.index.bin back to same-version baselineHash.
  const revertedGgpk = buildSyntheticGgpk({ indexBytes: baselineIndexBytes })
  fs.writeFileSync(standaloneFixture.ggpkPath, revertedGgpk.buffer)

  const statusAfterRevert = service.getStatus()
  assert.equal(statusAfterRevert.mappingState, 'unavailable')
  assert.equal(statusAfterRevert.mode, null)
  assert.equal(statusAfterRevert.scan.applied, false)
  assert.equal(statusAfterRevert.scan.externalRevertDetected, true)
  assert.match(statusAfterRevert.mappingWarning, /官方修复或还原为原版/)
  assert.equal(service.getActiveEntries().length, 0)

  // Switching to Steam preserves Steam's path, applied mode, and active dictionary.
  const steamStatus = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamStatus.clientKind, 'steam')
  assert.equal(steamStatus.gameDirectory, path.resolve(steamDir))
  assert.equal(steamStatus.mode, 'simplified')
  assert.equal(steamStatus.mappingState, 'active')
  assert.equal(service.getActiveEntries().length, 1)

  // Switching back to standalone and re-applying via LibGGPK3 succeeds cleanly with zero stale warning!
  await service.selectClient({ clientKind: 'standalone' })
  const reapplied = await service.apply({ clientKind: 'standalone', gameDirectory: standaloneDir, mode: 'simplified' })
  assert.equal(checkCalled, 1)
  assert.deepEqual(helperCalls.map(c => c.op), ['scan', 'apply'])
  assert.equal(reapplied.mode, 'simplified')
  assert.equal(reapplied.mappingState, 'active')
  assert.equal(reapplied.resourceWarning, '')
  assert.equal(fs.existsSync(path.join(storageRoot, 'active.json')), true)

  // Legacy baseline with stale revertedIndexHash residue does NOT falsely flag externalRevertDetected once active is cleared.
  fs.unlinkSync(path.join(standaloneRoot, 'transaction-active.json'))
  fs.writeFileSync(standaloneFixture.ggpkPath, revertedGgpk.buffer)
  fs.writeFileSync(path.join(standaloneRoot, 'baseline.json'), JSON.stringify({
    version: 1,
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    gameVersion: '3.30.0f',
    indexHash: baselineHash,
    indexFile: 'baselines/test.index.bin',
    clientKind: 'standalone',
    revertedIndexHash: baselineHash,
    revertedReasonCode: 'standalone_integrity_reverted'
  }))
  const standaloneClean = await service.selectClient({ clientKind: 'standalone' })
  assert.equal(standaloneClean.mappingState, 'none')
  assert.equal(standaloneClean.mappingWarning, '')
  assert.equal(standaloneClean.resourceWarning, '')
})

test('GameLocalizationSettings 在官网版正式接入后显示正常绿灯成功，并在被官方修复还原后准确显示未生效且切 Steam 不串态', async t => {
  const standaloneAppliedState = {
    helperAvailable: true,
    busy: false,
    clientKind: 'standalone',
    mode: 'simplified',
    mappingState: 'active',
    gameDirectory: 'E:\\POE Guojifu',
    gameDirectories: {
      standalone: 'E:\\POE Guojifu',
      steam: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile'
    },
    scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
  }
  let emitState
  const view = mountSettings(
    {
      status: async () => ({ success: true, data: standaloneAppliedState }),
      onState: cb => { emitState = cb; return () => {} },
      selectClient: async ({ clientKind }) => ({
        success: true,
        data: clientKind === 'steam'
          ? {
              helperAvailable: true,
              busy: false,
              clientKind: 'steam',
              mode: 'simplified',
              mappingState: 'active',
              gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile',
              gameDirectories: standaloneAppliedState.gameDirectories,
              scan: { clientKind: 'steam', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
            }
          : standaloneAppliedState
      })
    },
    { status: async () => ({ success: true, data: { state: 'disabled', autoEnabled: false, enabled: false, busy: false } }), onState: () => () => {} }
  )
  t.after(() => view.app.unmount())
  await flush()
  const appliedText = view.text(view.root)
  assert.match(appliedText, /已切换简体，可以启动游戏。/)
  const appliedAlert = view.find(node => node.props?.title === '已切换简体，可以启动游戏。')
  assert.equal(appliedAlert?.props?.type, 'success')
  assert.equal(view.find(node => node.type === 'switch').props.disabled, true)

  // After external repair/restore detected: no applied alert, clear status label.
  emitState({
    ...standaloneAppliedState,
    mode: null,
    mappingState: 'unavailable',
    mappingWarning: '检测到官网版 Content.ggpk 索引已被官方修复或还原为原版',
    scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: false, externalRevertDetected: true }
  })
  await Vue.nextTick()
  const revertedText = view.text(view.root)
  assert.match(revertedText, /已被官方修复还原（未生效）/)
  assert.doesNotMatch(revertedText, /已切换简体，可以启动游戏/)

  // Switch segmented control to Steam: Steam still displays normal green applied status!
  const segmented = view.find(node => node.props.ariaLabel === '国际服客户端版本' || node.props['aria-label'] === '国际服客户端版本')
  await segmented.props.onChange('steam')
  await flush()
  const steamText = view.text(view.root)
  assert.match(steamText, /已切换简体，可以启动游戏/)
  assert.doesNotMatch(steamText, /已被官方修复还原/)
})

test('官网版原型汉化残留只读安全核验：验证通过自动激活查价映射，未知第三方补丁绝不盲目接管，且旧版双路径配置平滑迁移', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'storage')
  const standaloneDir = path.join(root, 'POE Guojifu')
  const steamDir = makeSteamFixture(root, 'steam-dual', '27317162', 'steam-applied-index')
  const baselineIndexBytes = Buffer.from('pristine-3-30-0-9-2-index')
  const prototypeIndexBytes = Buffer.from('prototype-route-a-index')
  const baselineHash = createHash('sha256').update(baselineIndexBytes).digest('hex')
  const prototypeHash = createHash('sha256').update(prototypeIndexBytes).digest('hex')

  // Build synthetic GGPK containing a PoEHelper entry inside Bundles2 (matching real prototype layout).
  const protoFixture = createStandaloneGameFixture(standaloneDir, {
    indexBytes: prototypeIndexBytes,
    bundles: [{ name: 'PoEHelper', bytes: Buffer.from('dir-placeholder') }]
  })
  assert.equal(hashGgpkIndex(protoFixture.ggpkPath).location.hasPoeHelperDir, true)

  const standaloneRoot = localizationInstallationRoot(storageRoot, standaloneDir)
  fs.mkdirSync(standaloneRoot, { recursive: true })
  fs.writeFileSync(path.join(standaloneRoot, 'baseline.json'), JSON.stringify({
    version: 1,
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    gameVersion: '3.30.0f',
    indexHash: baselineHash,
    indexFile: 'baselines/test.index.bin',
    clientKind: 'standalone',
    origGgpkLength: 74441312919
  }))
  // Stale transaction-active.json from old writer (different outputHash & generation).
  fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'standalone',
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    outputHash: '7'.repeat(64),
    releaseId: 'shared-rel-proto',
    generation: 'g-stale-old',
    mode: 'simplified',
    tailManaged: true
  }))
  // Legacy settings.json format (exact shape observed on user's machine: standalone + legacyGameDirectory=steam).
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    gameDirectory: standaloneDir,
    legacyGameDirectory: steamDir,
    preferredMode: 'simplified'
  }))

  const sharedBundle = {
    manifest: { releaseId: 'shared-rel-proto', gameVersion: '3.30.0f' },
    entries: [{
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'Metadata/Items/Currency/CurrencyRerollSocketLinks',
      field: 'Name',
      en: 'Orb of Fusing',
      tw: '連結石',
      cn: '链结石',
      sourceHash: createHash('sha256').update('Orb of Fusing').digest('hex')
    }],
    envelope: {}
  }

  let reconcileCalls = 0
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: {
      load: file => (file === 'active.json' || file === 'ready.json') ? sharedBundle : null,
      activate: () => {}
    },
    helper: {
      available: () => true,
      run: async (op, input) => {
        if (op === 'reconcile-standalone') {
          reconcileCalls += 1
          assert.equal(path.resolve(input.gameDirectory), path.resolve(standaloneDir))
          assert.equal(input.manifest.releaseId, 'shared-rel-proto')
          fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
            version: 1,
            clientKind: 'standalone',
            buildId: `ggpk-${baselineHash.slice(0, 16)}`,
            outputHash: prototypeHash,
            releaseId: 'shared-rel-proto',
            generation: 'g-20261221175547',
            mode: 'simplified',
            writerEngine: 'libggpk3'
          }))
          return {
            adopted: true,
            alreadyActive: false,
            reason: 'verified_adopted',
            scan: {
              clientKind: 'standalone',
              gameVersion: '3.30.0f',
              applied: true,
              mode: 'simplified',
              resourceVersion: 'shared-rel-proto',
              counts: { simplified: 171273, traditional: 254, english: 6117, skipped: 11 }
            }
          }
        }
        throw new Error(`unexpected op ${op}`)
      }
    }
  })

  // Legacy settings.json migrated BOTH standalone and steam paths cleanly.
  assert.deepEqual(service.gameDirectories, {
    standalone: standaloneDir,
    steam: steamDir
  })

  // Wait for read-only background cryptographic verification to finish.
  await service.reconcilePending
  assert.equal(reconcileCalls, 1)
  const afterAdopt = service.getStatus()
  assert.equal(afterAdopt.mappingState, 'active')
  assert.equal(afterAdopt.mode, 'simplified')
  assert.equal(afterAdopt.mappingWarning, '')
  assert.equal(service.getActiveEntries().length, 1)

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => service.getActiveEntries(),
    revision: () => service.getActiveRevision(),
    status: () => service.getStatus()
  })
  assert.equal(runtime.current().revision, 'shared-rel-proto')
  assert.equal(runtime.dictionary.localize('Orb of Fusing'), '链结石')

  // Unknown third-party GGPK (no PoEHelper dir, e.g. LibGGPK3/VPatchGGPK3) must NOT trigger adoption or activate mapping.
  const unknownDir = path.join(root, 'POE ThirdParty')
  const unknownFixture = createStandaloneGameFixture(unknownDir, {
    indexBytes: Buffer.from('third-party-vpatch-index'),
    bundles: [{ name: 'LibGGPK3', bytes: Buffer.from('third-party') }]
  })
  assert.equal(hashGgpkIndex(unknownFixture.ggpkPath).location.hasPoeHelperDir, false)
  const unknownRoot = localizationInstallationRoot(storageRoot, unknownDir)
  fs.mkdirSync(unknownRoot, { recursive: true })
  fs.writeFileSync(path.join(unknownRoot, 'baseline.json'), JSON.stringify({
    version: 1,
    buildId: `ggpk-${baselineHash.slice(0, 16)}`,
    gameVersion: '3.30.0f',
    indexHash: baselineHash,
    indexFile: 'baselines/test.index.bin',
    clientKind: 'standalone'
  }))
  const verify = createInstalledLocalizationVerifier()
  const unknownCheck = verify({ storageRoot, gameDirectory: unknownDir, releaseId: 'shared-rel-proto', allowTraditional: true })
  assert.equal(unknownCheck.ready, false)
  assert.equal(unknownCheck.needsStandaloneReconcile, undefined)
})

test('原生构建 libs/Directory.Build.props 按项目名显式隔离 obj/bin 与 NuGet 资产路径', () => {
  const propsPath = new URL('../electron/native/localization-helper/libs/Directory.Build.props', import.meta.url)
  const content = fs.readFileSync(propsPath, 'utf8')
  assert.match(content, /<BaseIntermediateOutputPath>[^<]*\$\(MSBuildProjectName\)[^<]*<\/BaseIntermediateOutputPath>/)
  assert.match(content, /<MSBuildProjectExtensionsPath>[^<]*<\/MSBuildProjectExtensionsPath>/)
  assert.match(content, /<BaseOutputPath>[^<]*\$\(MSBuildProjectName\)[^<]*<\/BaseOutputPath>/)
})

test('旧版单目录布局升级后选择未汉化官网独立版：不误回退旧 Steam 根目录事务且不阻断查价', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'legacy-store')
  const steamDir = makeSteamFixture(root, 'steam-legacy', '27317162', 'steam-legacy-applied-index')
  const standaloneDir = path.join(root, 'POE Guojifu Unpatched')
  createStandaloneGameFixture(standaloneDir, { indexBytes: Buffer.from('pristine-english-standalone-index') })
  fs.mkdirSync(storageRoot, { recursive: true })

  const steamIndexHash = createHash('sha256').update('steam-legacy-applied-index').digest('hex')
  // 旧版单目录布局：根目录有旧 Steam 事务（无 clientKind、纯数字 buildId），且尚无 transaction-installation.json
  fs.writeFileSync(path.join(storageRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    buildId: '27317162',
    outputHash: steamIndexHash,
    releaseId: 'legacy-steam-rel-1',
    generation: 'g-legacy-steam'
  }))
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    gameDirectory: steamDir
  }))

  const steamBundle = {
    manifest: { releaseId: 'legacy-steam-rel-1', gameVersion: '3.30.0f' },
    entries: [{
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'Metadata/Items/Armours/BodyArmours/BodyInt16',
      field: 'Name',
      en: 'Vaal Regalia',
      tw: '瓦爾法衣',
      cn: '瓦尔法衣',
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: {}
  }

  // 1. resolveInstalledLocalizationRoot 不将未汉化官网版目录误回退到旧 Steam 根目录
  assert.equal(resolveInstalledLocalizationRoot(storageRoot, standaloneDir), localizationInstallationRoot(storageRoot, standaloneDir))
  assert.equal(resolveInstalledLocalizationRoot(storageRoot, steamDir), storageRoot)

  // 2. 即使没有 settings.json，也不把无 clientKind 的旧 Steam 记录套用到官网版目录
  const noSettingsStore = path.join(root, 'legacy-no-settings')
  fs.mkdirSync(noSettingsStore, { recursive: true })
  fs.writeFileSync(path.join(noSettingsStore, 'transaction-active.json'), JSON.stringify({
    version: 1,
    buildId: '27317162',
    outputHash: steamIndexHash,
    releaseId: 'legacy-steam-rel-1',
    generation: 'g-legacy-steam'
  }))
  assert.equal(resolveInstalledLocalizationRoot(noSettingsStore, standaloneDir), localizationInstallationRoot(noSettingsStore, standaloneDir))
  const verify = createInstalledLocalizationVerifier()
  const standaloneVerifyNoSettings = verify({ storageRoot: noSettingsStore, gameDirectory: standaloneDir, releaseId: 'legacy-steam-rel-1', allowTraditional: true })
  assert.equal(standaloneVerifyNoSettings.ready, false)
  assert.equal(standaloneVerifyNoSettings.installed, false)

  // 3. 防御纵深：即使官网版 scoped 目录中意外存在旧 Steam 记录（无 clientKind 且 buildId 非 ggpk-），同样返回 installed: false 而非 unavailable
  const pollutedStore = path.join(root, 'polluted-store')
  const pollutedStandaloneRoot = localizationInstallationRoot(pollutedStore, standaloneDir)
  fs.mkdirSync(pollutedStandaloneRoot, { recursive: true })
  fs.writeFileSync(path.join(pollutedStandaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    buildId: '27317162',
    outputHash: steamIndexHash,
    releaseId: 'legacy-steam-rel-1',
    generation: 'g-legacy-steam'
  }))
  const pollutedResult = verify({ storageRoot: pollutedStore, gameDirectory: standaloneDir, releaseId: 'legacy-steam-rel-1', allowTraditional: true })
  assert.equal(pollutedResult.ready, false)
  assert.equal(pollutedResult.installed, false)

  // 4. 在 LocalizationService 中切换到未汉化官网独立版：保持 mappingState='none'、无警告，英文物品解析不被阻断；切回 Steam 端仍可正常激活旧根目录汉化
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: { load: file => file === 'active.json' ? steamBundle : null },
    helper: { available: () => true }
  })
  assert.equal(service.getStatus().clientKind, 'steam')
  assert.equal(service.getStatus().mappingState, 'active')

  const standaloneStatus = await service.selectClient({ clientKind: 'standalone', gameDirectory: standaloneDir })
  assert.equal(standaloneStatus.clientKind, 'standalone')
  assert.equal(standaloneStatus.mappingState, 'none')
  assert.equal(standaloneStatus.mappingWarning, '')
  assert.equal(standaloneStatus.mode, null)
  assert.equal(standaloneStatus.preferredMode, null)

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => service.getActiveEntries(),
    revision: () => service.getActiveRevision(),
    status: () => service.getStatus()
  })
  const englishItem = [
    'Item Class: Body Armours',
    'Rarity: Rare',
    'Tempest Shroud',
    'Vaal Regalia',
    '--------',
    'Item Level: 86'
  ].join('\n')
  const parsed = runtime.parseItem(englishItem)
  assert.equal(parsed.baseName, 'Vaal Regalia')

  const backToSteam = await service.selectClient({ clientKind: 'steam' })
  assert.equal(backToSteam.clientKind, 'steam')
  assert.equal(backToSteam.mappingState, 'active')
  assert.equal(backToSteam.resourceVersion, 'legacy-steam-rel-1')
})

test('双装（Steam + 官网版）应用不同版本词库时互不误报版本不匹配，市集翻译与单端恢复均保持隔离', async t => {
  const root = temporary(t)
  const storageRoot = path.join(root, 'dual-multi-rel-store')
  const steamDir = makeSteamFixture(root, 'steam-rel1', '27317162', 'steam-rel1-index')
  const standaloneDir = path.join(root, 'POE Guojifu Rel2')
  const standaloneFixture = createStandaloneGameFixture(standaloneDir, { indexBytes: Buffer.from('standalone-rel2-index') })
  const steamRoot = localizationInstallationRoot(storageRoot, steamDir)
  const standaloneRoot = localizationInstallationRoot(storageRoot, standaloneDir)
  fs.mkdirSync(steamRoot, { recursive: true })
  fs.mkdirSync(standaloneRoot, { recursive: true })

  fs.writeFileSync(path.join(steamRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'steam',
    buildId: '27317162',
    outputHash: createHash('sha256').update('steam-rel1-index').digest('hex'),
    releaseId: 'rel-1',
    generation: 'g-steam-1',
    mode: 'simplified'
  }))
  fs.writeFileSync(path.join(standaloneRoot, 'transaction-active.json'), JSON.stringify({
    version: 1,
    clientKind: 'standalone',
    buildId: `ggpk-${standaloneFixture.indexHash.slice(0, 16)}`,
    outputHash: standaloneFixture.indexHash,
    releaseId: 'rel-2',
    generation: 'g-standalone-2',
    mode: 'simplified'
  }))
  fs.writeFileSync(path.join(storageRoot, 'active.json'), JSON.stringify({ manifest: { releaseId: 'rel-2' } }))
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    clientKind: 'standalone',
    gameDirectory: standaloneDir,
    gameDirectories: { standalone: standaloneDir, steam: steamDir },
    preferredMode: 'simplified',
    preferredModes: { standalone: 'simplified', steam: 'simplified' }
  }))

  const bundleRel1 = {
    manifest: { releaseId: 'rel-1', gameVersion: '3.30.0e' },
    entries: [{
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'Metadata/Items/Armours/BodyArmours/BodyInt16',
      field: 'Name',
      en: 'Vaal Regalia',
      tw: '瓦爾法衣',
      cn: '瓦尔法衣旧版',
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: { manifest: { releaseId: 'rel-1' } }
  }
  const bundleRel2 = {
    manifest: { releaseId: 'rel-2', gameVersion: '3.30.0f' },
    entries: [{
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'Metadata/Items/Armours/BodyArmours/BodyInt16',
      field: 'Name',
      en: 'Vaal Regalia',
      tw: '瓦爾法衣',
      cn: '瓦尔法衣新版',
      sourceHash: createHash('sha256').update('Vaal Regalia').digest('hex')
    }],
    envelope: { manifest: { releaseId: 'rel-2' } }
  }
  const revisions = new Map([['rel-1', bundleRel1], ['rel-2', bundleRel2]])
  let loadRevisionCalls = 0

  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader: {
      load: file => (file === 'active.json' || file === 'ready.json') ? bundleRel2 : null,
      loadRevision: id => {
        loadRevisionCalls += 1
        return revisions.get(id) || null
      },
      activate: () => {}
    },
    helper: {
      available: () => true,
      run: async (op, payload) => {
        if (op === 'restore' && path.resolve(payload.gameDirectory) === path.resolve(standaloneDir)) {
          fs.rmSync(path.join(standaloneRoot, 'transaction-active.json'), { force: true })
          return { clientKind: 'standalone', applied: false, restored: true }
        }
        return { applied: false }
      }
    },
    assertWritable: async dir => inspectGameClient(dir)
  })

  // 1. 当前在官网版（rel-2）：正常激活 rel-2
  assert.equal(service.getStatus().mappingState, 'active')
  assert.equal(service.getActiveRevision(), 'rel-2')
  assert.equal(service.getActiveEntries()[0].cn, '瓦尔法衣新版')

  // 2. 切回 Steam 版（rel-1）：不被全局 activeCandidate=rel-2 短路误报不匹配，正确加载 rel-1 且市集翻译可用
  const steamStatus = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamStatus.mappingState, 'active')
  assert.equal(steamStatus.mappingWarning, '')
  assert.equal(steamStatus.resourceVersion, 'rel-1')
  assert.equal(service.getActiveEntries()[0].cn, '瓦尔法衣旧版')
  const market = new MarketLocalizationService({
    serverId: 'international',
    platform: 'win32',
    storageRoot: path.join(root, 'market-store'),
    executable: path.join(root, 'helper.exe'),
    catalogPath: path.join(root, 'catalog.json'),
    localization: service,
    processProbe: async () => []
  })
  assert.equal(market.managedState().gameDirectory, path.resolve(steamDir))
  assert.equal(loadRevisionCalls, 1, '已验证的历史词库 revision 在内存缓存，避免重复读盘校验')

  // 3. 切回官网版并恢复原版：hasOtherActiveSimplified 能正确识别 Steam 端 rel-1 仍有效，不删共享 active.json
  await service.selectClient({ clientKind: 'standalone' })
  assert.equal(service.hasOtherActiveSimplified(), true)
  await service.restore({ clientKind: 'standalone', gameDirectory: standaloneDir })
  assert.equal(service.getStatus().mappingState, 'none')
  assert.equal(fs.existsSync(path.join(storageRoot, 'active.json')), true)

  // 4. 恢复官网版后再切回 Steam 端：Steam 仍保持 rel-1 激活状态
  const steamAfterStandaloneRestore = await service.selectClient({ clientKind: 'steam' })
  assert.equal(steamAfterStandaloneRestore.mappingState, 'active')
  assert.equal(steamAfterStandaloneRestore.resourceVersion, 'rel-1')
})

test('GameLocalizationSettings 分段切换并发时忽略非目标端旧推送闪烁，并保留前一段脏路径保存失败的错误提示', async t => {
  const standaloneAppliedState = {
    helperAvailable: true,
    busy: false,
    clientKind: 'standalone',
    mode: 'simplified',
    mappingState: 'active',
    gameDirectory: 'E:\\POE Guojifu',
    gameDirectories: {
      standalone: 'E:\\POE Guojifu',
      steam: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile'
    },
    scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: true, mode: 'simplified' }
  }
  const steamIdleState = {
    helperAvailable: true,
    busy: false,
    clientKind: 'steam',
    mode: null,
    mappingState: 'none',
    gameDirectory: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile',
    gameDirectories: {
      standalone: 'E:\\POE Guojifu',
      steam: 'D:\\SteamLibrary\\steamapps\\common\\Path of Exile'
    },
    scan: null
  }
  let emitState
  let resolveSwitchToStandalone
  const selectCalls = []
  const view = mountSettings(
    {
      status: async () => ({ success: true, data: steamIdleState }),
      onState: cb => { emitState = cb; return () => {} },
      selectClient: async payload => {
        selectCalls.push(payload)
        if (payload.clientKind === 'steam' && typeof payload.gameDirectory === 'string') {
          if (payload.gameDirectory.includes('BadStandalonePath')) {
            return { success: false, error: { message: '当前选择的是 Steam 版，所选目录为官网独立客户端' } }
          }
          // 模拟保存旧端成功并异步广播旧端推送
          const updatedSteam = {
            ...steamIdleState,
            gameDirectory: payload.gameDirectory,
            gameDirectories: { ...steamIdleState.gameDirectories, steam: payload.gameDirectory }
          }
          emitState(updatedSteam)
          return { success: true, data: updatedSteam }
        }
        if (payload.clientKind === 'standalone' && payload.gameDirectory === undefined) {
          return new Promise(resolve => {
            resolveSwitchToStandalone = () => {
              // 模拟后端在返回前先通过 onState 推送目标端已汉化状态
              emitState(standaloneAppliedState)
              resolve({ success: true, data: standaloneAppliedState })
            }
          })
        }
        return { success: true, data: steamIdleState }
      }
    },
    { status: async () => ({ success: true, data: { state: 'disabled', autoEnabled: false, enabled: false, busy: false } }), onState: () => () => {} }
  )
  t.after(() => view.app.unmount())
  await flush()

  const segmented = view.find(node => node.type === 'segmented')
  const inputNode = () => view.find(node => node.type === 'input')
  const emitInput = value => (inputNode().props['onUpdate:modelValue'] || inputNode().props['onUpdate:model-value'])(value)
  assert.equal(segmented.props.modelValue, 'steam')

  // 场景 1：在 Steam 输入框输入脏路径（错选了官网目录），直接分段切到已汉化的官网版
  emitInput('E:\\BadStandalonePath')
  await Vue.nextTick()
  segmented.props['onUpdate:modelValue']('standalone')
  const switchPromise = segmented.props.onChange('standalone')
  await flush()

  // 切换尚未结束前收到非目标端（steam）旧推送：不回写回 steam、不闪烁输入框，仅更新 rememberedDirectories
  emitState({
    ...steamIdleState,
    gameDirectory: 'D:\\SteamNewRemembered\\Path of Exile',
    gameDirectories: {
      standalone: 'E:\\POE Guojifu',
      steam: 'D:\\SteamNewRemembered\\Path of Exile'
    }
  })
  await Vue.nextTick()
  assert.equal(segmented.props.modelValue, 'standalone')
  assert.equal(inputNode().props['model-value'], 'E:\\POE Guojifu')

  // 释放切向官网版的响应（内部同时触发目标端已汉化状态的 onState 推送 + receive(response.data)）
  resolveSwitchToStandalone()
  await switchPromise
  await flush()

  // 切换后位于官网版，且前一段保存脏路径失败的错误提示未被紧随的 receive() 静默清空
  assert.equal(segmented.props.modelValue, 'standalone')
  assert.equal(inputNode().props['model-value'], 'E:\\POE Guojifu')
  assert.match(view.text(view.root), /所选目录为官网独立客户端/)

  // 场景 2：@blur 触发 commitDirectory() 正在飞行中且最终失败，同时立刻分段切到已汉化官网版
  segmented.props['onUpdate:modelValue']('steam')
  await segmented.props.onChange('steam')
  await flush()
  emitInput('E:\\BadStandalonePath2')
  await Vue.nextTick()
  const blurCommit = inputNode().props.onBlur()
  segmented.props['onUpdate:modelValue']('standalone')
  const switchPromise2 = segmented.props.onChange('standalone')
  await flush()
  resolveSwitchToStandalone()
  await Promise.all([blurCommit, switchPromise2])
  await flush()
  assert.equal(segmented.props.modelValue, 'standalone')
  assert.match(view.text(view.root), /所选目录为官网独立客户端/)
  assert.ok(selectCalls.length >= 4)
})

test('GGPK 容器校验细化子因（ggpk_format_invalid:<subReason>）正确透传到 helperClient、service 状态与诊断事件', async t => {
  const root = temporary(t)

  const { parseHelperStderrMeta, classifyHelperPreconditionError } = await import('../electron/modules/localization/helperClient.js')
  const stderrMeta = parseHelperStderrMeta('[scan] InvalidDataException reasonCode=ggpk_format_invalid:hash_mismatch hresult=0x80131501')
  assert.equal(stderrMeta.phase, 'scan')
  assert.equal(stderrMeta.reasonCode, 'ggpk_format_invalid:hash_mismatch')
  assert.equal(stderrMeta.errorType, 'InvalidDataException')

  // 绝不能被误降级为前置条件（必须维持 LOCALIZATION_FAILED）
  assert.equal(classifyHelperPreconditionError({
    code: 'LOCALIZATION_FAILED',
    reasonCode: 'ggpk_format_invalid:hash_mismatch',
    errorType: 'InvalidDataException',
    message: '官网版 Content.ggpk 资源容器校验失败 [hash_mismatch]（文件可能损坏、版本变更或被第三方修改），请先运行游戏目录内的 PackCheck.exe 修复后重试'
  }), null)

  const recordedDiagnostics = []
  const fixture = createStandaloneGameFixture(path.join(root, 'standalone'))
  const service = new LocalizationService({
    storageRoot: path.join(root, 'storage'),
    configPath: path.join(root, 'My Games', 'Path of Exile', 'production_Config.ini'),
    serverId: 'international',
    discover: async () => [{ clientKind: 'standalone', gameDirectory: fixture.gameDirectory, ggpkPath: fixture.ggpkPath }],
    assertWritable: async () => ({ clientKind: 'standalone', gameDirectory: fixture.gameDirectory, ggpkPath: fixture.ggpkPath }),
    helper: {
      available: () => true,
      waitForIdle: async () => {},
      run: async () => {
        throw Object.assign(
          new Error('官网版 Content.ggpk 资源容器校验失败 [hash_mismatch]（文件可能损坏、版本变更或被第三方修改），请先运行游戏目录内的 PackCheck.exe 修复后重试'),
          {
            code: 'LOCALIZATION_FAILED',
            reasonCode: 'ggpk_format_invalid:hash_mismatch',
            phase: 'scan',
            errorType: 'InvalidDataException'
          }
        )
      }
    },
    diagnosticEvents: {
      record: event => recordedDiagnostics.push(event)
    }
  })

  await assert.rejects(
    () => service.scan({ clientKind: 'standalone', gameDirectory: fixture.gameDirectory }),
    err => err?.code === 'LOCALIZATION_FAILED' && err?.reasonCode === 'ggpk_format_invalid:hash_mismatch'
  )
  const status = service.getStatus()
  assert.equal(status.lastErrorReasonCode, 'ggpk_format_invalid:hash_mismatch')
  assert.equal(recordedDiagnostics.length, 1)
  assert.equal(recordedDiagnostics[0].reasonCode, 'data_invalid')
  assert.equal(recordedDiagnostics[0].metadata.errorCode, 'ggpk_format_invalid:hash_mismatch')
})

test('原生 LocalizationHelper.exe 在隔离合成 GGPK 夹具上完成 LibGGPK3/LibBundledGGPK3 全链路验收（无需常驻官网安装）', async t => {
  const executable = path.resolve('.runtime', 'localization-helper', 'LocalizationHelper.exe')
  if (!fs.existsSync(executable)) {
    t.skip('未构建 .runtime/localization-helper/LocalizationHelper.exe')
    return
  }
  const { LocalizationHelperClient } = await import('../electron/modules/localization/helperClient.js')
  const client = new LocalizationHelperClient({ executable, timeoutMs: 120000 })
  const selfTest = await client.run('self-test', {})
  assert.equal(selfTest.passed, true)
  assert.ok(selfTest.errorCases >= 30, `expected errorCases >= 30, got ${selfTest.errorCases}`)
  assert.ok(selfTest.ggpkCases >= 10, `expected ggpkCases >= 10, got ${selfTest.ggpkCases}`)
  assert.ok(selfTest.transaction.standaloneCases >= 14, `expected standaloneCases >= 14, got ${selfTest.transaction.standaloneCases}`)

  // 端到端验证真实 LocalizationHelper.exe 针对不同损坏形态返回精确的 GGPK 细化子因
  const tmpRoot = temporary(t)
  const cfgPath = path.join(tmpRoot, 'My Games', 'Path of Exile', 'production_Config.ini')
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
  fs.writeFileSync(cfgPath, '[LANGUAGE]\r\nlanguage=en\r\n')

  const makeStandaloneDir = (name, mutate) => {
    const sub = path.join(tmpRoot, name)
    const fx = createStandaloneGameFixture(sub)
    const loc = hashGgpkIndex(fx.ggpkPath).location
    const raw = fs.readFileSync(fx.ggpkPath)
    fs.writeFileSync(fx.ggpkPath, mutate(raw, loc))
    return fx.gameDirectory
  }

  const cases = [
    {
      name: 'truncated',
      dir: makeStandaloneDir('truncated', raw => raw.subarray(0, 12)),
      expectedReason: 'ggpk_format_invalid:truncated',
      expectedTag: '[truncated]'
    },
    {
      name: 'bad-header',
      dir: makeStandaloneDir('bad-header', raw => {
        const copy = Buffer.from(raw)
        copy[4] ^= 0xff
        return copy
      }),
      expectedReason: 'ggpk_format_invalid:bad_header',
      expectedTag: '[bad_header]'
    },
    {
      name: 'bad-version',
      dir: makeStandaloneDir('bad-version', raw => {
        const copy = Buffer.from(raw)
        copy.writeUInt32LE(4, 8)
        return copy
      }),
      expectedReason: 'ggpk_format_invalid:unsupported_version',
      expectedTag: '[unsupported_version]'
    },
    {
      name: 'hash-mismatch',
      dir: makeStandaloneDir('hash-mismatch', (raw, loc) => {
        const copy = Buffer.from(raw)
        copy[loc.indexDataOffset] ^= 0xff
        return copy
      }),
      expectedReason: 'ggpk_format_invalid:hash_mismatch',
      expectedTag: '[hash_mismatch]'
    }
  ]

  for (const item of cases) {
    await assert.rejects(
      () => client.run('scan', { gameDirectory: item.dir, configPath: cfgPath }),
      err => {
        assert.equal(err?.code, 'LOCALIZATION_FAILED', `${item.name} code mismatch`)
        assert.equal(err?.reasonCode, item.expectedReason, `${item.name} reasonCode mismatch`)
        assert.ok(String(err?.message || '').includes(item.expectedTag), `${item.name} message missing ${item.expectedTag}`)
        assert.ok(String(err?.stderrSummary || '').includes(`reasonCode=${item.expectedReason}`), `${item.name} stderr missing ${item.expectedReason}`)
        return true
      }
    )
  }
})
