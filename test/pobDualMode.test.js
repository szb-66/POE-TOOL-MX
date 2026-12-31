import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import {
  resolvePobLayout,
  detectDefaultPobInstall,
  readManifestVersionSync,
  samePobVersion
} from '../electron/modules/pobLauncher/layout.js'
import { PobLauncherService, PROGRAMS } from '../electron/modules/pobLauncher/service.js'
import { commitFiles, joinRelativePrefix, safePath } from '../electron/modules/pobLauncher/files.js'
import { errorMessage, resolvePobLauncherErrorCode } from '../electron/modules/pobLauncher/errors.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { listLocalBuilds, readLocalBuild } from '../electron/modules/pobAdvisor/xmlCodec.js'
import { PobChineseLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'

async function makeTempDir(t, prefix = 'pob-dual-mode-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => {
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith(prefix)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
  return dir
}

async function writeFile(root, rel, content = 'MZ-test') {
  const target = path.join(root, rel)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content, 'utf8')
  return target
}

async function seedPobRuntime(dir, { version = '', withExe = true, withLaunch = true, withDll = true } = {}) {
  if (withExe) await writeFile(dir, 'Path of Building.exe', 'MZ-pob')
  if (withLaunch) await writeFile(dir, 'Launch.lua', '-- launch')
  if (withDll) await writeFile(dir, 'lua51.dll', 'MZ-dll')
  if (version) {
    await writeFile(dir, 'manifest.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion>\n\t<Version number="${version}" platform="win32" branch="master"/>\n</PoBVersion>\n`)
  }
}

function createFakeLauncherFixture(temp, options = {}) {
  const calls = []
  const launches = []
  const defaults = {
    userData: path.join(temp, 'userData'),
    running: async () => false,
    detectDefaultInstall: () => null,
    resolve: async component => ({ component, version: component === 'pob' ? 'v2.70.0' : 'a1b2c3d4e5f6' }),
    fetchArchive: async release => { calls.push(release.component) },
    extract: async (archive, destination) => {
      const isCharm = path.basename(archive) === 'charm.zip'
      const sub = isCharm ? 'PoeCharm-main/' : ''
      await writeFile(destination, sub + (isCharm ? 'PoeCharm3.exe' : 'Path of Building.exe'), isCharm ? 'MZ-charm-new' : 'MZ-pob-new')
      if (!isCharm) {
        await writeFile(destination, `${sub}Launch.lua`, '-- new-launch')
        await writeFile(destination, `${sub}lua51.dll`, 'MZ-dll-new')
        await writeFile(destination, `${sub}manifest.xml`, '<PoBVersion><Version number="2.70.0"/></PoBVersion>')
      }
      await writeFile(destination, `${sub}Data/core.lua`, 'new-core')
      await writeFile(destination, `${sub}Builds/Default.xml`, '<PathOfBuilding><Build level="1"/></PathOfBuilding>')
      await writeFile(destination, `${sub}Settings.xml`, '<Settings default="true"/>')
      await writeFile(destination, `${sub}imgui.ini`, '[Default]')
      await writeFile(destination, `${sub}custom.conf`, 'default=1')
    },
    launch: async (root, info) => { launches.push({ root, ...info }) }
  }
  const service = new PobLauncherService({ ...defaults, ...options })
  return { service, calls, launches, defaults }
}

function mountLauncherPanel(api) {
  const source = fsSync.readFileSync(new URL('../src/domains/pobExport/PobLauncherPanel.vue', import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  const compiled = compileScript(descriptor, { id: 'pob-launcher-dual-test', inlineTemplate: true, genDefaultAs: 'component' }).content
    .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
    .replace(/^import .*$/gm, '')
  const component = new Function('Vue', 'electronApi', `${compiled}; return component`)(Vue, { pobLauncher: api })
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: type => node(type),
    createText: text => node('text', text),
    createComment: text => node('comment', text),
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
  for (const name of ['el-alert', 'el-button', 'el-input', 'el-tag', 'el-progress', 'el-tooltip']) {
    app.component(name, {
      setup: (_, { attrs, slots }) => () => Vue.h(name === 'el-button' ? 'button' : 'div', { 'data-comp': name, ...attrs }, slots.default?.())
    })
  }
  app.mount(root)
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  return {
    app,
    root,
    text,
    find: predicate => flatten(root).find(predicate),
    findAll: predicate => flatten(root).filter(predicate),
    buttons: () => flatten(root).filter(target => target.type === 'button')
  }
}

const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Vue.nextTick() }

test('共享布局解析器兼容 4 种目录结构并解析 manifest.xml 版本号', async t => {
  const temp = await makeTempDir(t)
  const fakeEnv = {
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(temp, 'AppData', 'Local'),
    PROGRAMFILES: path.join(temp, 'Program Files'),
    PROGRAMDATA: path.join(temp, 'ProgramData'),
    USERPROFILE: path.join(temp, 'UserHome')
  }
  const layoutOpts = { env: fakeEnv, homedir: fakeEnv.USERPROFILE }

  // 1. 标准 PoeCharm 整合目录
  const standardRoot = path.join(temp, 'std-charm')
  await writeFile(standardRoot, 'PoeCharm3.exe', 'MZ-charm')
  await seedPobRuntime(path.join(standardRoot, 'PathOfBuildingCommunity-Portable'), { version: '2.68.1' })
  const stdLayout = resolvePobLayout(standardRoot, layoutOpts)
  assert.equal(stdLayout.layoutKind, 'charm-portable')
  assert.equal(stdLayout.charm.installed, true)
  assert.equal(stdLayout.pob.installed, true)
  assert.equal(stdLayout.pob.headlessReady, true)
  assert.equal(stdLayout.pob.installKind, 'portable')
  assert.equal(stdLayout.pob.relativePrefix, 'PathOfBuildingCommunity-Portable/')
  assert.equal(stdLayout.pob.manifestVersion, 'v2.68.1')
  assert.equal(stdLayout.pob.updatable, true)

  // 2a. 变体子目录（带版本号）与单层嵌套
  const variantRoot = path.join(temp, 'variant-charm')
  await writeFile(variantRoot, 'PoeCharm3.exe', 'MZ-charm')
  await seedPobRuntime(path.join(variantRoot, 'PathOfBuildingCommunity-2.69.0'), { version: '2.69.0' })
  const varLayout = resolvePobLayout(variantRoot, layoutOpts)
  assert.equal(varLayout.layoutKind, 'charm-portable')
  assert.equal(varLayout.pob.relativePrefix, 'PathOfBuildingCommunity-2.69.0/')
  assert.equal(varLayout.pob.manifestVersion, 'v2.69.0')

  const nestedRoot = path.join(temp, 'nested-charm')
  await writeFile(nestedRoot, 'PoeCharm3.exe', 'MZ-charm')
  await seedPobRuntime(path.join(nestedRoot, 'PathOfBuildingCommunity-Portable', 'PathOfBuildingCommunity-Portable'), { version: '2.69.2' })
  const nestedLayout = resolvePobLayout(nestedRoot, layoutOpts)
  assert.equal(nestedLayout.pob.headlessReady, true)
  assert.equal(nestedLayout.pob.relativePrefix, 'PathOfBuildingCommunity-Portable/PathOfBuildingCommunity-Portable/')

  // 2b. 根目录平铺整合目录
  const flatRoot = path.join(temp, 'flat-charm')
  await writeFile(flatRoot, 'PoeCharm3.exe', 'MZ-charm')
  await writeFile(flatRoot, 'Data/Translate/zh-rCN/tree_dn.csv', '"Test Node","测试大点"\n')
  await seedPobRuntime(flatRoot, { version: '2.69.3' })
  const flatLayout = resolvePobLayout(flatRoot, layoutOpts)
  assert.equal(flatLayout.layoutKind, 'charm-flat')
  assert.equal(flatLayout.charm.installed, true)
  assert.equal(flatLayout.pob.relativePrefix, '')
  assert.equal(flatLayout.charm.translateDir, path.join(flatRoot, 'Data', 'Translate', 'zh-rCN'))

  // 3. 纯英文原版 PoB Portable 根目录
  const enPortableRoot = path.join(temp, 'en-pob-portable')
  await seedPobRuntime(enPortableRoot, { version: '2.69.4' })
  const enPortableLayout = resolvePobLayout(enPortableRoot, layoutOpts)
  assert.equal(enPortableLayout.layoutKind, 'pob-portable')
  assert.equal(enPortableLayout.charm.installed, false)
  assert.equal(enPortableLayout.pob.installed, true)
  assert.equal(enPortableLayout.pob.headlessReady, true)
  assert.equal(enPortableLayout.pob.installKind, 'portable')
  assert.equal(enPortableLayout.pob.relativePrefix, '')
  assert.equal(enPortableLayout.pob.updatable, true)
  assert.equal(enPortableLayout.pob.manifestVersion, 'v2.69.4')

  // 4a. 官方安装版（AppData 统一目录）
  const officialAppData = path.join(fakeEnv.APPDATA, 'Path of Building Community')
  await seedPobRuntime(officialAppData, { version: '2.69.5' })
  await writeFile(officialAppData, 'unins000.exe', 'MZ-unins')
  const officialLayout = resolvePobLayout(officialAppData, layoutOpts)
  assert.equal(officialLayout.layoutKind, 'pob-installed')
  assert.equal(officialLayout.pob.installKind, 'installed')
  assert.equal(officialLayout.pob.updatable, false)
  assert.equal(officialLayout.pob.relativePrefix, null)
  assert.equal(officialLayout.pob.manifestVersion, 'v2.69.5')
  assert.equal(officialLayout.pob.buildsDirs[0], path.join(fakeEnv.USERPROFILE, 'Documents', 'Path of Building', 'Builds'))

  // 4b. 官方安装版（Program Files 可执行文件 + ProgramData 脚本数据分离目录）
  const splitEnv = {
    ...fakeEnv,
    APPDATA: path.join(temp, 'SplitEnv', 'AppData', 'Roaming'),
    PROGRAMDATA: path.join(temp, 'SplitEnv', 'ProgramData'),
    PROGRAMFILES: path.join(temp, 'SplitEnv', 'Program Files')
  }
  const splitExeDir = path.join(splitEnv.PROGRAMFILES, 'Path of Building Community')
  const splitDataDir = path.join(splitEnv.PROGRAMDATA, 'Path of Building')
  await seedPobRuntime(splitExeDir, { withExe: true, withLaunch: false, withDll: true })
  await seedPobRuntime(splitDataDir, { version: '2.69.6', withExe: false, withLaunch: true, withDll: false })
  const splitLayout = resolvePobLayout(splitExeDir, { env: splitEnv, homedir: fakeEnv.USERPROFILE })
  assert.equal(splitLayout.layoutKind, 'pob-installed')
  assert.equal(splitLayout.pob.installKind, 'installed')
  assert.equal(splitLayout.pob.launchable, true)
  assert.equal(splitLayout.pob.headlessReady, true)
  assert.equal(splitLayout.pob.exeDir, splitExeDir)
  assert.equal(splitLayout.pob.dataDir, splitDataDir)
  assert.equal(splitLayout.pob.runtimeDir, splitExeDir)
  assert.equal(splitLayout.pob.manifestVersion, 'v2.69.6')
  assert.equal(splitLayout.pob.updatable, false)

  // 4c. 用户直接关联官方安装版分离数据目录（仅含 Launch.lua + manifest.xml，exe/dll 位于安装目录）
  const splitDataLayout = resolvePobLayout(splitDataDir, { env: splitEnv, homedir: fakeEnv.USERPROFILE })
  assert.equal(splitDataLayout.layoutKind, 'pob-installed')
  assert.equal(splitDataLayout.pob.installKind, 'installed')
  assert.equal(splitDataLayout.pob.launchable, true)
  assert.equal(splitDataLayout.pob.headlessReady, true)
  assert.equal(splitDataLayout.pob.exeDir, splitExeDir)
  assert.equal(splitDataLayout.pob.exePath, path.join(splitExeDir, 'Path of Building.exe'))
  assert.equal(splitDataLayout.pob.dataDir, splitDataDir)
  assert.equal(splitDataLayout.pob.runtimeDir, splitExeDir)
  assert.equal(splitDataLayout.pob.manifestVersion, 'v2.69.6')
  assert.equal(splitDataLayout.pob.updatable, false)

  // 无 exe/无 dll/无 Launch.lua 的空目录及非官方残缺目录仍正确判定为空
  const emptyDir = path.join(temp, 'truly-empty')
  await fs.mkdir(emptyDir, { recursive: true })
  const emptyLayout = resolvePobLayout(emptyDir, { env: splitEnv, homedir: fakeEnv.USERPROFILE })
  assert.equal(emptyLayout.layoutKind, 'empty')
  assert.equal(emptyLayout.pob.installed, false)
  assert.equal(emptyLayout.pob.installKind, 'none')

  const strayLaunchDir = path.join(temp, 'stray-launch-only')
  await writeFile(strayLaunchDir, 'Launch.lua', '-- stray')
  const strayLayout = resolvePobLayout(strayLaunchDir, { env: splitEnv, homedir: fakeEnv.USERPROFILE })
  assert.equal(strayLayout.layoutKind, 'empty')
  assert.equal(strayLayout.pob.installed, false)

  // manifest.xml 独立读取与版本号等价比较
  assert.equal(readManifestVersionSync(splitDataDir), 'v2.69.6')
  assert.equal(samePobVersion('2.69.6', 'v2.69.6'), true)
  assert.equal(samePobVersion('v2.69.6', 'v2.70.0'), false)
})

test('xmlCodec 兼容官方安装版 Documents/Path of Building/Builds 优先读取与合并，并拒绝越界路径', async t => {
  const temp = await makeTempDir(t)
  const fakeEnv = {
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    USERPROFILE: path.join(temp, 'UserHome')
  }
  const officialDir = path.join(fakeEnv.APPDATA, 'Path of Building Community')
  await seedPobRuntime(officialDir, { version: '2.69.5' })

  const docsBuilds = path.join(fakeEnv.USERPROFILE, 'Documents', 'Path of Building', 'Builds')
  const localBuilds = path.join(officialDir, 'Builds')
  await writeFile(docsBuilds, 'Main.xml', '<PathOfBuilding><Build level="99" className="Witch"/></PathOfBuilding>')
  await writeFile(docsBuilds, 'Sub/DocsOnly.xml', '<PathOfBuilding><Build level="95" className="Ranger"/></PathOfBuilding>')
  await writeFile(localBuilds, 'Main.xml', '<PathOfBuilding><Build level="50" className="Duelist"/></PathOfBuilding>')
  await writeFile(localBuilds, 'LocalOnly.xml', '<PathOfBuilding><Build level="88" className="Shadow"/></PathOfBuilding>')

  const layout = resolvePobLayout(officialDir, { env: fakeEnv, homedir: fakeEnv.USERPROFILE })
  const listed = await listLocalBuilds(officialDir, { buildsDirs: layout.pob.buildsDirs })
  const names = listed.map(item => item.relativePath).sort()
  assert.deepEqual(names, ['LocalOnly.xml', 'Main.xml', 'Sub/DocsOnly.xml'])

  // 同名文件优先读取 Documents 目录
  const mainXml = await readLocalBuild(officialDir, 'Main.xml', { buildsDirs: layout.pob.buildsDirs })
  assert.match(mainXml, /level="99"/)

  // 兜底读取本地目录独有文件
  const localXml = await readLocalBuild(officialDir, 'LocalOnly.xml', { buildsDirs: layout.pob.buildsDirs })
  assert.match(localXml, /level="88"/)

  // 越界路径被严格拒绝
  await assert.rejects(readLocalBuild(officialDir, '../manifest.xml', { buildsDirs: layout.pob.buildsDirs }))
  await assert.rejects(readLocalBuild(officialDir, '/abs.xml', { buildsDirs: layout.pob.buildsDirs }))
})

test('默认官方安装版首次自动探测，清空目录后重启绝不自动填回', async t => {
  const temp = await makeTempDir(t)
  const fakeEnv = {
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    USERPROFILE: path.join(temp, 'UserHome')
  }
  const officialDir = path.join(fakeEnv.APPDATA, 'Path of Building Community')
  await seedPobRuntime(officialDir, { version: '2.69.1' })

  const layoutOptions = { env: fakeEnv, homedir: fakeEnv.USERPROFILE }
  const detected = detectDefaultPobInstall(layoutOptions)
  assert.equal(detected?.root, officialDir)

  // 1. 首次未配置目录时自动探测并关联
  const { service: first, defaults } = createFakeLauncherFixture(temp, {
    layoutOptions,
    detectDefaultInstall: opts => detectDefaultPobInstall(opts)
  })
  const firstState = (await first.getState()).state
  assert.equal(firstState.directory, officialDir)
  assert.equal(firstState.pob.installed, true)
  assert.equal(firstState.pob.installKind, 'installed')
  assert.equal(firstState.pob.version, 'v2.69.1')

  // 2. 用户主动点击清空目录 -> 解除关联，文件保留
  const cleared = (await first.setDirectory('')).state
  assert.equal(cleared.directory, '')
  assert.equal(cleared.detectedOfficialDirectory, officialDir)
  assert.equal(fsSync.existsSync(path.join(officialDir, 'Path of Building.exe')), true)

  // 3. 模拟重启创建新实例 -> 严格保持空白，绝不自动填回
  const restarted = new PobLauncherService({
    ...defaults,
    layoutOptions,
    detectDefaultInstall: opts => detectDefaultPobInstall(opts)
  })
  const restartedState = (await restarted.getState()).state
  assert.equal(restartedState.directory, '')
  assert.equal(restartedState.detectedOfficialDirectory, officialDir)
})

test('localizer 兼容平铺 PoeCharm 词典路径与纯英文 PoB 安全回退内置词典', async t => {
  const temp = await makeTempDir(t)
  const flatRoot = path.join(temp, 'flat-charm')
  await writeFile(flatRoot, 'Data/Translate/zh-rCN/tree_dn.csv', '"Custom Flat Keystone","自定义平铺核心天赋"\n')
  const enRoot = path.join(temp, 'en-only')
  await seedPobRuntime(enRoot, { version: '2.69.1' })

  const localizer = new PobChineseLocalizer()
  localizer.attachPoeCharmDir(flatRoot)
  assert.equal(localizer.passive('Custom Flat Keystone'), '自定义平铺核心天赋')

  // 切换至纯英文目录：不抛错，清理旧 PoeCharm 词典并安全回退内置词典
  assert.doesNotThrow(() => localizer.attachPoeCharmDir(enRoot))
  assert.equal(localizer.passive('Custom Flat Keystone'), 'Custom Flat Keystone')
  assert.equal(localizer.className('Witch'), '女巫')
  assert.ok(localizer.skill('Fireball') !== 'Fireball')
})

test('双启动目标分流、补装 PoB 不覆盖 PoeCharm、纯英文根目录安装与更新保护及官方版禁覆盖', async t => {
  const temp = await makeTempDir(t)

  // 1. 截图场景：charm=true, pob=false -> 仅补装 PoB，不覆盖已有 PoeCharm
  const partialRoot = path.join(temp, 'partial-charm')
  await writeFile(partialRoot, PROGRAMS.charm, 'MZ-existing-charm')
  const f1 = createFakeLauncherFixture(temp)
  await f1.service.setDirectory(partialRoot)
  assert.equal((await f1.service.start()).success, false)
  const patchRes = await f1.service.install('install')
  assert.equal(patchRes.success, true, patchRes.error)
  assert.deepEqual(f1.calls, ['pob'])
  assert.equal(await fs.readFile(path.join(partialRoot, PROGRAMS.charm), 'utf8'), 'MZ-existing-charm')
  assert.equal(patchRes.state.pob.installed, true)
  assert.equal(patchRes.state.pob.version, 'v2.70.0')

  // 双版本均已安装 -> auto/charm 启动 PoeCharm，pob 启动 Path of Building.exe
  assert.equal((await f1.service.start()).success, true)
  assert.equal((await f1.service.start('pob')).success, true)
  assert.equal((await f1.service.start('charm')).success, true)
  assert.equal(f1.launches[0].target, 'charm')
  assert.equal(f1.launches[0].cwd, partialRoot)
  assert.equal(f1.launches[1].target, 'pob')
  assert.equal(f1.launches[1].executable, path.join(partialRoot, 'PathOfBuildingCommunity-Portable', 'Path of Building.exe'))
  assert.equal(f1.launches[1].cwd, path.join(partialRoot, 'PathOfBuildingCommunity-Portable'))
  assert.equal(f1.launches[2].target, 'charm')

  // 2. 空目录仅安装英文原版 PoB 到根目录，支持独立启动与根目录更新并保留用户文件
  const enRoot = path.join(temp, 'en-portable-root')
  await fs.mkdir(enRoot, { recursive: true })
  const f2 = createFakeLauncherFixture(temp, { userData: path.join(temp, 'ud2') })
  await f2.service.setDirectory(enRoot)
  const enInstall = await f2.service.install('install', null, { target: 'pob' })
  assert.equal(enInstall.success, true, enInstall.error)
  assert.deepEqual(f2.calls, ['pob'])
  assert.equal(enInstall.state.charm.installed, false)
  assert.equal(enInstall.state.pob.installed, true)
  assert.equal(enInstall.state.pob.relativePrefix, '')
  assert.equal(fsSync.existsSync(path.join(enRoot, 'Path of Building.exe')), true)

  // 无参 start 自动启动英文原版 PoB
  assert.equal((await f2.service.start()).success, true)
  assert.equal(f2.launches[0].target, 'pob')
  assert.equal(f2.launches[0].executable, path.join(enRoot, 'Path of Building.exe'))

  // 写入用户个人存档/配置，然后升级版本触发根目录原地更新
  await writeFile(enRoot, 'Builds/Default.xml', '<PathOfBuilding><Build level="100"/></PathOfBuilding>')
  await writeFile(enRoot, 'Settings.xml', '<Settings user="keep"/>')
  await writeFile(enRoot, 'imgui.ini', '[UserIni]')
  await writeFile(enRoot, 'custom.conf', 'user=keep')
  f2.service.resolve = async () => ({ component: 'pob', version: 'v2.71.0' })
  const enUpdate = await f2.service.install('update')
  assert.equal(enUpdate.success, true, enUpdate.error)
  assert.equal(enUpdate.state.pob.version, 'v2.71.0')
  assert.equal(await fs.readFile(path.join(enRoot, 'Builds/Default.xml'), 'utf8'), '<PathOfBuilding><Build level="100"/></PathOfBuilding>')
  assert.equal(await fs.readFile(path.join(enRoot, 'Settings.xml'), 'utf8'), '<Settings user="keep"/>')
  assert.equal(await fs.readFile(path.join(enRoot, 'imgui.ini'), 'utf8'), '[UserIni]')
  assert.equal(await fs.readFile(path.join(enRoot, 'custom.conf'), 'utf8'), 'user=keep')

  // 3. 路径越界防护（根目录前缀 "" 与子目录前缀 "PathOfBuildingCommunity-Portable/"）
  assert.throws(() => joinRelativePrefix('', '../escape.exe'), /非法路径/)
  assert.throws(() => joinRelativePrefix('PathOfBuildingCommunity-Portable/', '../../escape.exe'), /非法路径/)
  assert.throws(() => joinRelativePrefix('../bad/', 'Path of Building.exe'), /非法路径/)
  const srcFile = await writeFile(temp, 'payload.txt', 'data')
  await assert.rejects(commitFiles(enRoot, [{ relative: '../outside.txt', source: srcFile }]), /非法路径/)
  await assert.rejects(safePath(enRoot, '../outside.txt'), /非法路径/)

  // 4. 官方安装版禁止 Portable zip 覆盖安装与更新，但允许启动
  const fakeEnv = { APPDATA: path.join(temp, 'OfficialAppData'), USERPROFILE: path.join(temp, 'OfficialUser') }
  const officialDir = path.join(fakeEnv.APPDATA, 'Path of Building Community')
  await seedPobRuntime(officialDir, { version: '2.69.1' })
  const f3 = createFakeLauncherFixture(temp, {
    userData: path.join(temp, 'ud3'),
    layoutOptions: { env: fakeEnv, homedir: fakeEnv.USERPROFILE }
  })
  await f3.service.setDirectory(officialDir)
  const blockedUpdate = await f3.service.install('update')
  assert.equal(blockedUpdate.success, false)
  assert.match(blockedUpdate.error, /官方安装版请使用 PoB 内置更新/)
  const blockedInstall = await f3.service.install('install')
  assert.equal(blockedInstall.success, false)
  assert.match(blockedInstall.error, /官方安装版/)
  assert.equal(f3.calls.length, 0)
  const officialStart = await f3.service.start()
  assert.equal(officialStart.success, true, officialStart.error)
  assert.equal(f3.launches[0].target, 'pob')
  assert.equal(f3.launches[0].executable, path.join(officialDir, 'Path of Building.exe'))
})

test('IPC handler 白名单透传 install/start target，拒绝未授权字段', async () => {
  const source = (await fs.readFile(new URL('../electron/modules/ipc/pobLauncher.js', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '')
    .replace('export function', 'function')
  const handlers = new Map()
  const calls = []
  const owner = { isDestroyed: () => false, webContents: { mainFrame: {}, send: () => {} } }
  const service = new EventEmitter()
  for (const method of ['getState', 'setDirectory', 'pickDirectory', 'install', 'start', 'stop']) {
    service[method] = async (...args) => { calls.push([method, ...args]); return { success: true } }
  }
  const context = {
    errorMessage,
    resolvePobLauncherErrorCode,
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    dialog: { showOpenDialog: async () => ({ canceled: true }) }
  }
  vm.runInNewContext(`${source}\nregisterPobLauncherHandlers`, context)(service, () => owner)
  const trusted = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame }

  await handlers.get('pob-launcher:install')(trusted, { target: 'pob', url: 'https://evil.invalid' })
  assert.equal(calls[0][0], 'install')
  assert.equal(calls[0][1], 'install')
  assert.deepEqual({ ...calls[0][3] }, { target: 'pob' })

  await handlers.get('pob-launcher:start')(trusted, 'pob')
  assert.deepEqual(calls[1], ['start', 'pob'])

  await handlers.get('pob-launcher:start')(trusted, { target: 'evil-target' })
  assert.deepEqual(calls[2], ['start'])
})

test('PobAdvisorService 与 PobLauncherService 共享目录真相源，纯英文与官方安装版实时联动', async t => {
  const temp = await makeTempDir(t)
  const fakeEnv = {
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    PROGRAMFILES: path.join(temp, 'Program Files'),
    PROGRAMDATA: path.join(temp, 'ProgramData'),
    USERPROFILE: path.join(temp, 'UserHome')
  }
  const layoutOptions = { env: fakeEnv, homedir: fakeEnv.USERPROFILE }

  // 1. 纯英文 Portable 根目录联动
  const enRoot = path.join(temp, 'en-pob')
  await seedPobRuntime(enRoot, { version: '2.69.4' })
  await writeFile(enRoot, 'Builds/EnglishStarter.xml', '<PathOfBuilding><Build level="92" className="Witch"/></PathOfBuilding>')

  const launcher = new PobLauncherService({
    userData: path.join(temp, 'ud'),
    running: async () => false,
    detectDefaultInstall: () => null,
    layoutOptions
  })
  await launcher.setDirectory(enRoot)

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: () => advisor.resolveLauncherState(),
    resolvePython: async () => 'python.exe',
    layoutOptions
  })
  const advisor = new PobAdvisorService({
    pobExport: null,
    pobLauncher: launcher,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: path.join(temp, 'ud'),
    runtime
  })

  const statusEn = await advisor.getStatus({ checkOnline: false })
  assert.equal(statusEn.pobInstalled, true)
  assert.equal(statusEn.pobDir, enRoot)
  assert.equal(statusEn.pobVersion, 'v2.69.4')
  assert.equal(statusEn.pobInstallKind, 'portable')
  assert.deepEqual(statusEn.localBuilds.map(b => b.relativePath), ['EnglishStarter.xml'])
  assert.equal(resolvePobPortableDir({ directory: enRoot }, layoutOptions), enRoot)

  // 2. 切换至官方安装版（分离目录 + Documents 存档）联动
  const splitExe = path.join(fakeEnv.PROGRAMFILES, 'Path of Building Community')
  const splitData = path.join(fakeEnv.PROGRAMDATA, 'Path of Building')
  await seedPobRuntime(splitExe, { withExe: true, withLaunch: false, withDll: true })
  await seedPobRuntime(splitData, { version: '2.69.8', withExe: false, withLaunch: true, withDll: false })
  await writeFile(
    path.join(fakeEnv.USERPROFILE, 'Documents', 'Path of Building', 'Builds'),
    'OfficialBuild.xml',
    '<PathOfBuilding><Build level="98" className="Shadow"/></PathOfBuilding>'
  )

  await launcher.setDirectory(splitExe)
  const statusOfficial = await advisor.getStatus({ checkOnline: false })
  assert.equal(statusOfficial.pobInstalled, true)
  assert.equal(statusOfficial.pobDir, splitData)
  assert.equal(statusOfficial.pobRuntimeDir, splitExe)
  assert.equal(statusOfficial.pobVersion, 'v2.69.8')
  assert.equal(statusOfficial.pobInstallKind, 'installed')
  assert.deepEqual(statusOfficial.localBuilds.map(b => b.relativePath), ['OfficialBuild.xml'])

  const loadedXml = await advisor.resolveSourceXml({ source: 'localBuild', localBuildPath: 'OfficialBuild.xml' }, statusOfficial)
  assert.match(loadedXml.xml, /level="98"/)
})

test('用户直接关联官方安装版分离数据目录（仅含 Launch.lua + manifest.xml）可正常启动、本地诊断且严禁便携版覆盖', async t => {
  const temp = await makeTempDir(t)
  const splitEnv = {
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    PROGRAMFILES: path.join(temp, 'Program Files'),
    PROGRAMDATA: path.join(temp, 'ProgramData'),
    USERPROFILE: path.join(temp, 'UserHome')
  }
  const layoutOptions = { env: splitEnv, homedir: splitEnv.USERPROFILE }

  const splitExeDir = path.join(splitEnv.PROGRAMFILES, 'Path of Building Community')
  const splitDataDir = path.join(splitEnv.PROGRAMDATA, 'Path of Building')
  await seedPobRuntime(splitExeDir, { withExe: true, withLaunch: false, withDll: true })
  await seedPobRuntime(splitDataDir, { version: '2.69.9', withExe: false, withLaunch: true, withDll: false })
  await writeFile(
    path.join(splitEnv.USERPROFILE, 'Documents', 'Path of Building', 'Builds'),
    'SplitDataBuild.xml',
    '<PathOfBuilding><Build level="97" className="Ranger"/></PathOfBuilding>'
  )

  const { service: launcher, calls, launches } = createFakeLauncherFixture(temp, { layoutOptions })
  const linked = await launcher.setDirectory(splitDataDir)
  assert.equal(linked.success, true, linked.error)
  assert.equal(linked.state.layoutKind, 'pob-installed')
  assert.equal(linked.state.pob.installed, true)
  assert.equal(linked.state.pob.headlessReady, true)
  assert.equal(linked.state.pob.installKind, 'installed')
  assert.equal(linked.state.pob.updatable, false)
  assert.equal(linked.state.pob.version, 'v2.69.9')

  // 启动命中真实安装目录下的 Path of Building.exe
  const started = await launcher.start()
  assert.equal(started.success, true, started.error)
  assert.equal(launches.length, 1)
  assert.equal(launches[0].target, 'pob')
  assert.equal(launches[0].executable, path.join(splitExeDir, 'Path of Building.exe'))
  assert.equal(launches[0].cwd, splitExeDir)

  // 严禁 Portable zip 覆盖更新或安装
  const blockedUpdate = await launcher.install('update')
  assert.equal(blockedUpdate.success, false)
  assert.match(blockedUpdate.error, /官方安装版请使用 PoB 内置更新/)
  const blockedInstall = await launcher.install('install')
  assert.equal(blockedInstall.success, false)
  assert.match(blockedInstall.error, /官方安装版/)
  assert.equal(calls.length, 0)

  // 构筑诊断本地引擎与文档目录存档均立即可用
  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: () => advisor.resolveLauncherState(),
    resolvePython: async () => 'python.exe',
    layoutOptions
  })
  const advisor = new PobAdvisorService({
    pobExport: null,
    pobLauncher: launcher,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: path.join(temp, 'userData'),
    runtime
  })
  const status = await advisor.getStatus({ checkOnline: false })
  assert.equal(status.pobInstalled, true)
  assert.equal(status.ready, true)
  assert.equal(status.pobInstallKind, 'installed')
  assert.equal(status.pobDir, splitDataDir)
  assert.equal(status.pobRuntimeDir, splitExeDir)
  assert.equal(status.pobVersion, 'v2.69.9')
  assert.deepEqual(status.localBuilds.map(b => b.relativePath), ['SplitDataBuild.xml'])
  const xml = await advisor.resolveSourceXml({ source: 'localBuild', localBuildPath: 'SplitDataBuild.xml' }, status)
  assert.match(xml.xml, /level="97"/)
})

test('PobLauncherPanel 根据 5 种目录状态正确切换文案、双启动与官方版更新保护', async t => {
  const mkState = overrides => ({
    directory: 'D:\\PoB',
    detectedOfficialDirectory: '',
    layoutKind: 'empty',
    charm: { installed: false, version: '' },
    pob: { installed: false, version: '', headlessReady: false, installKind: 'none', updatable: false, relativePrefix: null },
    busy: false,
    supported: true,
    revision: 1,
    ...overrides
  })

  // 1. 截图场景：charm=true, pob=false -> 「补装 PoB」
  let receive
  const calls = []
  const api = {
    getState: async () => ({ success: true, state: mkState({ charm: { installed: true, version: '' } }) }),
    onState: cb => { receive = cb; return () => {} },
    install: async arg => { calls.push(['install', arg]); return { success: true } },
    update: async () => { calls.push(['update']); return { success: true } },
    start: async arg => { calls.push(['start', arg]); return { success: true } },
    setDirectory: async arg => { calls.push(['setDirectory', arg]); return { success: true } }
  }
  const view = mountLauncherPanel(api)
  t.after(() => view.app.unmount())
  await flush()
  const btn = label => view.buttons().find(n => view.text(n) === label)

  assert.match(view.text(view.root), /PoB \/ PoeCharm 目录/)
  assert.ok(btn('补装 PoB'))
  assert.equal(btn('补装 PoB').props.disabled, false)
  assert.equal(btn('启动').props.disabled, true)

  // 2. 空目录：同时提供「安装」与「仅装英文 PoB」，以及探测官方版按钮
  receive(mkState({
    revision: 2,
    directory: '',
    detectedOfficialDirectory: 'C:\\Users\\Test\\AppData\\Roaming\\Path of Building Community'
  }))
  await flush()
  assert.ok(btn('安装'))
  assert.ok(btn('仅装英文 PoB'))
  assert.ok(btn('探测官方版'))
  await btn('仅装英文 PoB').props.onClick()
  await flush()
  assert.deepEqual(calls.at(-1), ['install', { target: 'pob' }])

  // 3. 官方安装版：显示「已安装 · 官方安装版」+ 版本号，更新禁用并带 Tooltip，启动直接启动英文版
  receive(mkState({
    revision: 3,
    layoutKind: 'pob-installed',
    pob: { installed: true, version: 'v2.69.5', headlessReady: true, installKind: 'installed', updatable: false, relativePrefix: null }
  }))
  await flush()
  assert.match(view.text(view.root), /已安装 · 官方安装版/)
  assert.match(view.text(view.root), /v2\.69\.5/)
  assert.equal(btn('更新').props.disabled, true)
  assert.ok(view.find(n => n.props['data-comp'] === 'el-tooltip' && n.props.content === '官方安装版请使用 PoB 内置更新'))
  assert.equal(btn('启动').props.disabled, false)
  await btn('启动').props.onClick()
  await flush()
  assert.deepEqual(calls.at(-1), ['start', 'pob'])

  // 4. 双版本均已安装：提供「启动中文版」与「启动英文原版」双启动入口
  receive(mkState({
    revision: 4,
    layoutKind: 'charm-portable',
    charm: { installed: true, version: 'abcdef123456' },
    pob: { installed: true, version: 'v2.70.0', headlessReady: true, installKind: 'portable', updatable: true, relativePrefix: 'PathOfBuildingCommunity-Portable/' }
  }))
  await flush()
  assert.ok(btn('启动中文版'))
  assert.ok(btn('启动英文原版'))
  await btn('启动中文版').props.onClick()
  await flush()
  assert.deepEqual(calls.at(-1), ['start', 'charm'])
  await btn('启动英文原版').props.onClick()
  await flush()
  assert.deepEqual(calls.at(-1), ['start', 'pob'])
})
