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
  localizationInstallationRoot
} from '../electron/modules/localization/installedState.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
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
  for (const name of ['el-card', 'el-form', 'el-form-item', 'el-input', 'el-select', 'el-option', 'el-button', 'el-alert', 'el-switch']) {
    app.component(name, {
      setup: (_, { attrs, slots }) => () => Vue.h(name === 'el-button' ? 'button' : name === 'el-switch' ? 'switch' : 'div', attrs, name === 'el-alert' ? attrs.title : slots.default?.())
    })
  }
  app.mount(root)
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  return { app, root, text, flatten, find: predicate => flatten(root).find(predicate) }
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

test('GameLocalizationSettings 双装展示客户端标签并在官网版禁用市集翻译开关', async t => {
  const state = {
    helperAvailable: true,
    busy: false,
    clientKind: 'standalone',
    gameDirectory: 'E:\\POE Guojifu',
    games: [
      { clientKind: 'steam', gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile' },
      { clientKind: 'standalone', gameDirectory: 'E:\\POE Guojifu' }
    ],
    scan: { clientKind: 'standalone', gameVersion: '3.30.0f', applied: false }
  }
  const view = mountSettings(
    { status: async () => ({ success: true, data: state }), onState: () => () => {} },
    { status: async () => ({ success: true, data: { state: 'disabled', autoEnabled: false, enabled: false, busy: false } }), onState: () => () => {} }
  )
  t.after(() => view.app.unmount())
  await flush()
  const fullText = view.text(view.root)
  assert.match(fullText, /支持 Steam 与官网独立客户端本体简繁汉化/)
  assert.match(fullText, /官网独立客户端（Content\.ggpk）/)
  assert.match(fullText, /官网独立客户端暂不支持市集翻译/)
  assert.match(fullText, /PackCheck\.exe/)
  const marketSwitch = view.find(node => node.type === 'switch')
  assert.equal(marketSwitch.props.disabled, true)
})
