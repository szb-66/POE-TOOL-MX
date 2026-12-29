import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { parseConfigLanguageText, readConfigLanguage } from '../electron/modules/localization/configLanguage.js'
import { formatMissingLocalizationError, LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationHelperClient } from '../electron/modules/localization/helperClient.js'
import { AffixPatchDetectionService } from '../electron/modules/affixPatch/service.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { validateSafeExternalUrl } from '../electron/modules/window/externalLinks.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')
const HELPER_EXE = path.join(PROJECT_ROOT, '.runtime', 'localization-helper', 'LocalizationHelper.exe')

function mountLocalizationSettings(localization, marketLocalization) {
  const { descriptor } = parse(fs.readFileSync(new URL('../src/domains/settings/GameLocalizationSettings.vue', import.meta.url), 'utf8'))
  const compiled = compileScript(descriptor, { id: 'localization-reset-ui-test', inlineTemplate: true, genDefaultAs: 'component' }).content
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
    app.component(name, {
      setup: (_, { attrs, slots }) => () => Vue.h(
        name === 'el-button' ? 'button' : 'div',
        attrs,
        name === 'el-alert'
          ? attrs.title
          : name === 'el-dialog'
            ? [slots.default?.(), slots.footer?.()]
            : slots.default?.()
      )
    })
  }
  app.mount(root)
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  return {
    app,
    root,
    text,
    buttons: () => flatten(root).filter(target => target.type === 'button').map(text),
    button: label => flatten(root).find(target => target.type === 'button' && text(target) === label),
    find: predicate => flatten(root).find(predicate)
  }
}

const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Vue.nextTick() }

test('configLanguage 只读解析支持标准值、大小写规范化、重复键、缺失及 UTF-16LE 文件', t => {
  assert.equal(parseConfigLanguageText('[LANGUAGE]\r\nlanguage=en\r\n'), 'en')
  assert.equal(parseConfigLanguageText('[LANGUAGE]\r\nlanguage=zh-tw\r\n'), 'zh-TW')
  assert.equal(parseConfigLanguageText('[LANGUAGE]\r\nlanguage=zh-cn\r\n'), 'zh-CN')
  assert.equal(parseConfigLanguageText('[LANGUAGE]\r\nlanguage=FR\r\n'), 'fr')
  assert.equal(parseConfigLanguageText('[LANGUAGE]\r\nlanguage=zh-TW\r\nlanguage=fr\r\n'), 'duplicate')
  assert.equal(parseConfigLanguageText('[DISPLAY]\r\nfullscreen=false\r\n'), 'missing')
  assert.equal(readConfigLanguage(''), null)
  assert.equal(readConfigLanguage(null), null)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-cfg-lang-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const iniPath = path.join(dir, 'production_Config.ini')
  assert.equal(readConfigLanguage(iniPath), 'missing')

  const utf16Content = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('[LANGUAGE]\r\nlanguage=zh-TW\r\n', 'utf16le')])
  fs.writeFileSync(iniPath, utf16Content)
  assert.equal(readConfigLanguage(iniPath), 'zh-TW')
})

test('runtime formatMissingLocalizationError 精准提示联网拉取只读词库并彻底移除拒第三方硬拦截', () => {
  const errZhTw = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    configLanguage: 'zh-TW',
    thirdPartyPatchSignals: []
  })
  assert.equal(errZhTw.code, 'LOCALIZATION_UNAVAILABLE')
  assert.match(errZhTw.message, /官方繁体中文（zh-TW）/)
  assert.match(errZhTw.message, /只读/)
  assert.doesNotMatch(errZhTw.message, /不支持第三方汉化包/)

  const errFr = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    configLanguage: 'fr',
    thirdPartyPatchSignals: []
  })
  assert.match(errFr.message, /法语汉化槽位（fr）/)
  assert.match(errFr.message, /重置为英文原版/)
  assert.doesNotMatch(errFr.message, /不支持第三方汉化包/)

  const errDuplicate = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    configLanguage: 'duplicate',
    thirdPartyPatchSignals: []
  })
  assert.match(errDuplicate.message, /重复的语言项/)
  assert.match(errDuplicate.message, /重置为英文原版/)

  const errThirdPartySteam = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    clientKind: 'steam',
    configLanguage: 'zh-TW',
    thirdPartyPatchSignals: ['libggpk3_reference']
  })
  assert.match(errThirdPartySteam.message, /第三方汉化/)
  assert.match(errThirdPartySteam.message, /可直接配合第三方汉化使用/)
  assert.match(errThirdPartySteam.message, /只读词库/)
  assert.doesNotMatch(errThirdPartySteam.message, /不支持第三方汉化包/)

  const errThirdPartyStandalone = formatMissingLocalizationError(new Error('unresolved'), {
    mappingState: 'none',
    mode: null,
    clientKind: 'standalone',
    configLanguage: 'en',
    thirdPartyPatchSignals: ['dat_probe_mismatch']
  })
  assert.match(errThirdPartyStandalone.message, /可直接配合第三方汉化使用/)
  assert.match(errThirdPartyStandalone.message, /只读词库/)
  assert.doesNotMatch(errThirdPartyStandalone.message, /不支持第三方汉化包/)

  // 运行时链路集成验证：无只读词库缓存但 configLanguage=zh-TW 时提示联网拉取只读词库，不再硬拒
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({ mappingState: 'none', mode: null, configLanguage: 'zh-TW', thirdPartyPatchSignals: [] })
  })
  assert.throws(
    () => runtime.parseItem('物品类别: 戒指\n稀 有 度: 稀有\n测试戒指\n珊瑚戒指\n--------\n需求:\n等级: 10'),
    error => error?.code === 'LOCALIZATION_UNAVAILABLE' && /只读/.test(error.message) && !/不支持第三方汉化包/.test(error.message)
  )
})

test('LocalizationService.resetToEnglish 校验进程退出、归档缓存、清理 affixPatch 缓存并报告双端共存与残留', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-loc-reset-svc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const storageRoot = path.join(root, 'storage')
  const userDataPath = path.join(root, 'userData')
  const steamDir = path.join(root, 'SteamLibrary', 'steamapps', 'common', 'Path of Exile')
  const standaloneDir = path.join(root, 'StandalonePoE')
  const iniPath = path.join(root, 'Documents', 'My Games', 'Path of Exile', 'production_Config.ini')
  fs.mkdirSync(path.join(steamDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(standaloneDir, { recursive: true })
  fs.mkdirSync(path.dirname(iniPath), { recursive: true })
  fs.mkdirSync(storageRoot, { recursive: true })
  fs.writeFileSync(iniPath, '[LANGUAGE]\r\nlanguage=zh-TW\r\n')
  fs.writeFileSync(path.join(storageRoot, 'active.json'), JSON.stringify({ fake: true }))

  const affixPatchService = new AffixPatchDetectionService({
    userDataPath,
    serverId: 'international',
    helperClient: { available: () => false }
  })
  await affixPatchService._saveCache({
    entries: { international: { gameDirectory: steamDir, evaluation: { status: 'attention' } } },
    dismissedByServer: { international: { patchSignatureHash: 'abc' } }
  })

  let gameRunning = true
  let siblingActive = true
  const helperCalls = []
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    configPath: iniPath,
    affixPatchService,
    helper: {
      available: () => true,
      async run(op, payload) {
        helperCalls.push({ op, payload })
        if (op === 'reset-to-english') {
          fs.writeFileSync(iniPath, '[LANGUAGE]\r\nlanguage=en\r\n')
          return {
            reset: true,
            restoredManagedPatch: false,
            previousConfigLanguage: 'zh-TW',
            configLanguage: 'en',
            collapsedDuplicateLanguageKeys: false,
            sharedConfigAffected: true,
            archivedLocalState: true,
            remainingThirdPartySignals: ['libggpk3_reference'],
            scan: {
              clientKind: 'steam',
              gameVersion: '3.30.0f',
              applied: false,
              configLanguage: 'en',
              thirdPartyPatchSignals: ['libggpk3_reference']
            }
          }
        }
        if (op === 'scan') {
          return {
            clientKind: 'steam',
            gameVersion: '3.30.0f',
            applied: false,
            configLanguage: 'en',
            thirdPartyPatchSignals: []
          }
        }
        throw new Error(`unexpected op: ${op}`)
      }
    },
    inspect: dir => {
      if (path.resolve(dir).toLowerCase() === path.resolve(standaloneDir).toLowerCase()) {
        return { clientKind: 'standalone', gameDirectory: standaloneDir, ggpkPath: path.join(standaloneDir, 'Content.ggpk') }
      }
      return { clientKind: 'steam', gameDirectory: steamDir, indexPath: path.join(steamDir, 'Bundles2', '_.index.bin') }
    },
    assertWritable: async dir => {
      if (gameRunning) throw new Error('请先完全退出流放之路再应用或还原汉化')
      return { clientKind: 'steam', gameDirectory: dir }
    },
    verifyInstalled: ({ gameDirectory }) => {
      if (siblingActive && path.resolve(gameDirectory).toLowerCase() === path.resolve(standaloneDir).toLowerCase()) {
        return { ready: true, mode: 'traditional', installed: true, hasActiveRecord: true, clientKind: 'standalone' }
      }
      return { ready: false, installed: false }
    }
  })

  await service.selectClient({ clientKind: 'standalone', gameDirectory: standaloneDir })
  await service.selectClient({ clientKind: 'steam', gameDirectory: steamDir })

  const beforeStatus = service.getStatus()
  assert.equal(beforeStatus.configLanguage, 'zh-TW')
  assert.equal(beforeStatus.otherClientActive, true)
  assert.equal(beforeStatus.otherActiveClientKind, 'standalone')

  // 游戏运行中必须拒绝重置并给出清晰提示
  await assert.rejects(
    () => service.resetToEnglish({ clientKind: 'steam', gameDirectory: steamDir }),
    error => error?.reasonCode === 'game_running' && /写回配置文件/.test(error.message)
  )
  assert.equal(helperCalls.length, 0)
  assert.equal(readConfigLanguage(iniPath), 'zh-TW')

  // 游戏退出后允许重置，验证归档 active.json、清理 affixPatch 缓存、透出残留信号与双端提醒
  gameRunning = false
  const resetStatus = await service.resetToEnglish({ clientKind: 'steam', gameDirectory: steamDir })
  assert.equal(helperCalls[0].op, 'reset-to-english')
  assert.equal(resetStatus.configLanguage, 'en')
  assert.deepEqual(resetStatus.thirdPartyPatchSignals, ['libggpk3_reference'])
  assert.equal(resetStatus.lastResetResult.sharedConfigAffected, true)
  assert.equal(resetStatus.lastResetResult.otherActiveClientKind, 'standalone')
  assert.deepEqual(resetStatus.lastResetResult.remainingThirdPartySignals, ['libggpk3_reference'])
  assert.equal(fs.existsSync(path.join(storageRoot, 'active.json')), false)
  const archivedFiles = fs.readdirSync(path.join(storageRoot, 'reset-archive'))
  assert.ok(archivedFiles.some(name => name.endsWith('-active.json')), '应归档 active.json 保留排错证据')

  const affixCacheAfter = JSON.parse(fs.readFileSync(path.join(userDataPath, 'affix-patch-check-cache.json'), 'utf8'))
  assert.equal(affixCacheAfter.entries?.international, undefined)
  assert.equal(affixCacheAfter.dismissedByServer?.international, undefined)

  // 修复游戏后重新 diagnosticOnly 扫描，残留信号清空
  const rescanStatus = await service.scan({ clientKind: 'steam', gameDirectory: steamDir, diagnosticOnly: true })
  assert.equal(helperCalls[1].op, 'scan')
  assert.equal(helperCalls[1].payload.diagnosticOnly, true)
  assert.deepEqual(rescanStatus.thirdPartyPatchSignals, [])
  assert.deepEqual(rescanStatus.lastResetResult.remainingThirdPartySignals, [])
})

test('IPC 安全边界：专用 steam://validate/238960 绝不放开通用外链，目录打开校验合法性并受国际服门禁保护', async t => {
  // 1. 通用 validateSafeExternalUrl 严禁放开 steam:// 协议
  assert.throws(() => validateSafeExternalUrl('steam://validate/238960'), /不允许打开不安全协议/)
  assert.throws(() => validateSafeExternalUrl('steam://run/238960'), /不允许打开不安全协议/)

  // 2. serverIpcPolicy 门禁：国服拒绝所有新增 localization:* 通道，国际服放行
  for (const ch of ['localization:reset-to-english', 'localization:open-game-directory', 'localization:open-steam-validate']) {
    assert.equal(serverChannelFailure({ id: 'cn' }, ch, false)?.code, 'SERVER_FEATURE_UNAVAILABLE')
    assert.equal(serverChannelFailure({ id: 'international' }, ch, false), null)
    assert.equal(serverChannelFailure({ id: 'international' }, ch, true)?.code, 'SERVER_SWITCHING')
  }

  // 3. 校验 IPC 源码与实际处理器行为
  const ipcSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'electron', 'modules', 'ipc', 'localization.js'), 'utf8')
  assert.match(ipcSrc, /const STEAM_VALIDATE_POE1_URL = 'steam:\/\/validate\/238960'/)
  assert.match(ipcSrc, /electronShell\.openExternal\(STEAM_VALIDATE_POE1_URL\)/)

  // 用 vm 隔离加载验证 open-steam-validate / open-game-directory 真实逻辑
  const vm = await import('node:vm')
  const handlers = new Map()
  const openedUrls = []
  const highlighted = []
  const openedDirs = []
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-ipc-open-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const packCheckPath = path.join(tmpDir, 'PackCheck.exe')
  fs.writeFileSync(packCheckPath, '')

  const stripped = ipcSrc
    .replace(/^import .*$/gm, '')
    .replace('export function registerLocalizationHandlers', 'function registerLocalizationHandlers')
  const register = vm.runInNewContext(`${stripped}\nregisterLocalizationHandlers`, {
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    dialog: {},
    localizedSearchExpression: () => ({ expression: '', mapped: false, complete: true })
  })
  const webContents = { mainFrame: {}, send() {} }
  const service = {
    requireInternational() {},
    getStatus: () => ({}),
    on() {},
    resolveDirectoryForOpen: input => {
      if (input?.gameDirectory === 'C:\\Windows\\System32') throw new Error('所选目录不是有效的国际服客户端目录')
      return { gameDirectory: tmpDir, clientKind: 'standalone' }
    }
  }
  register(service, () => ({ isDestroyed: () => false, webContents }), null, null, null, {
    shell: {
      openExternal: async url => { openedUrls.push(url) },
      showItemInFolder: target => { highlighted.push(target) },
      openPath: async dir => { openedDirs.push(dir); return '' }
    },
    fs,
    path
  })
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  // 即使恶意传入其他 URL，也只唤起硬编码常量 steam://validate/238960
  const steamRes = await handlers.get('localization:open-steam-validate')(event, { url: 'steam://run/999999' })
  assert.equal(steamRes.success, true)
  assert.deepEqual(openedUrls, ['steam://validate/238960'])

  // 存在 PackCheck.exe 时优先精准定位 PackCheck.exe
  const openRes = await handlers.get('localization:open-game-directory')(event, { clientKind: 'standalone', gameDirectory: tmpDir })
  assert.equal(openRes.success, true)
  assert.equal(openRes.data.highlightedPackCheck, true)
  assert.deepEqual(highlighted, [packCheckPath])

  // 非法目录被拒绝
  const badRes = await handlers.get('localization:open-game-directory')(event, { clientKind: 'standalone', gameDirectory: 'C:\\Windows\\System32' })
  assert.equal(badRes.success, false)
  assert.match(badRes.error.message, /不是有效的国际服/)
})

test('GameLocalizationSettings.vue 正常英文态、非英文提示条、双端二次确认及第三方残留引导交互完整', async t => {
  let emitState
  const calls = []
  const view = mountLocalizationSettings({
    status: async () => ({
      success: true,
      data: {
        helperAvailable: true,
        clientKind: 'steam',
        gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile',
        configLanguage: 'en',
        thirdPartyPatchSignals: [],
        otherClientActive: false,
        busy: false
      }
    }),
    onState: cb => { emitState = cb; return () => {} },
    resetToEnglish: async input => {
      calls.push(['resetToEnglish', input])
      return {
        success: true,
        data: {
          helperAvailable: true,
          clientKind: 'steam',
          gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile',
          configLanguage: 'en',
          thirdPartyPatchSignals: ['libggpk3_reference', 'dat_probe_mismatch'],
          lastResetResult: {
            reset: true,
            clientKind: 'steam',
            configLanguage: 'en',
            sharedConfigAffected: true,
            remainingThirdPartySignals: ['libggpk3_reference', 'dat_probe_mismatch']
          }
        }
      }
    },
    openSteamValidate: async () => { calls.push(['openSteamValidate']); return { success: true, data: { opened: true } } },
    openGameDirectory: async input => { calls.push(['openGameDirectory', input]); return { success: true, data: { opened: true, highlightedPackCheck: true } } },
    scan: async input => {
      calls.push(['scan', input])
      return {
        success: true,
        data: {
          helperAvailable: true,
          clientKind: 'steam',
          gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile',
          configLanguage: 'en',
          thirdPartyPatchSignals: [],
          lastResetResult: { reset: true, clientKind: 'steam', configLanguage: 'en', remainingThirdPartySignals: [] }
        }
      }
    }
  })
  t.after(() => view.app.unmount())
  await flush()

  // 1. 正常英文态：展示 英文 (en)，不展示黄色提示条与 Steam 验证引导
  assert.match(view.text(view.root), /游戏配置语言英文 \(en\)/)
  assert.equal(view.button('一键重置为英文原版'), undefined)
  assert.equal(view.button('Steam 验证游戏完整性'), undefined)

  // 2. 语言残留非英文（zh-TW）且双端共存：展示提示条与双端提醒弹窗
  emitState({
    helperAvailable: true,
    clientKind: 'steam',
    gameDirectory: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile',
    configLanguage: 'zh-TW',
    thirdPartyPatchSignals: [],
    otherClientActive: true,
    otherActiveClientKind: 'standalone',
    busy: false
  })
  await Vue.nextTick()
  assert.match(view.text(view.root), /繁体中文 \(zh-TW\) · 未切回英文/)
  assert.ok(view.button('一键重置为英文原版'))
  view.button('一键重置为英文原版').props.onClick()
  await Vue.nextTick()
  assert.match(view.text(view.root), /绝不修改或覆写第三方补丁/)
  assert.match(view.text(view.root), /检测到官网独立客户端当前正启用助手汉化/)
  assert.ok(view.button('确认重置为英文原版'))

  // 3. 确认重置后检出第三方残留：Steam 版展示 Steam 验证与重新检测按钮
  await view.button('确认重置为英文原版').props.onClick()
  await flush()
  assert.equal(calls[0][0], 'resetToEnglish')
  assert.match(view.text(view.root), /LibGGPK3\//)
  assert.match(view.text(view.root), /ClientStrings/)
  assert.ok(view.button('Steam 验证游戏完整性'))
  await view.button('Steam 验证游戏完整性').props.onClick()
  await flush()
  assert.equal(calls[1][0], 'openSteamValidate')

  // 4. 官网版残留场景展示 打开游戏目录（运行 PackCheck.exe）
  emitState({
    helperAvailable: true,
    clientKind: 'standalone',
    gameDirectory: 'D:\\Games\\Path of Exile',
    gameDirectories: { standalone: 'D:\\Games\\Path of Exile', steam: 'E:\\SteamLibrary\\steamapps\\common\\Path of Exile' },
    configLanguage: 'en',
    thirdPartyPatchSignals: ['languages_dat_modified'],
    lastResetResult: { reset: true, clientKind: 'standalone', configLanguage: 'en', remainingThirdPartySignals: ['languages_dat_modified'] }
  })
  await Vue.nextTick()
  assert.ok(view.button('打开游戏目录（运行 PackCheck.exe）'))
  await view.button('打开游戏目录（运行 PackCheck.exe）').props.onClick()
  await flush()
  assert.equal(calls[2][0], 'openGameDirectory')
  assert.match(view.text(view.root), /已定位目录中的 PackCheck\.exe/)

  // 5. 重新检测干净后，残留引导消失并展示绿色成功提示
  await view.button('重新检测').props.onClick()
  await flush()
  assert.equal(calls[3][0], 'scan')
  assert.equal(calls[3][1].diagnosticOnly, true)
  assert.equal(view.button('Steam 验证游戏完整性'), undefined)
  assert.match(view.text(view.root), /已重置为英文原版/)
})

test('真实 LocalizationHelper.exe 端到端验证：重复 language= 原子收敛且严守红线不修改含 LibGGPK3/ 的索引', async t => {
  if (!fs.existsSync(HELPER_EXE)) {
    t.skip('LocalizationHelper.exe 尚未构建')
    return
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-e2e-reset-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const steamapps = path.join(root, 'library', 'steamapps')
  const gameDir = path.join(steamapps, 'common', 'Path of Exile')
  const bundlesDir = path.join(gameDir, 'Bundles2')
  const storageRoot = path.join(root, 'cache')
  const iniPath = path.join(root, 'Documents', 'My Games', 'Path of Exile', 'production_Config.ini')
  fs.mkdirSync(path.join(bundlesDir, 'LibGGPK3'), { recursive: true })
  fs.mkdirSync(path.dirname(iniPath), { recursive: true })
  fs.writeFileSync(path.join(gameDir, 'PathOfExileSteam.exe'), Buffer.alloc(0))
  fs.writeFileSync(
    path.join(steamapps, 'appmanifest_238960.acf'),
    '"AppState" { "appid" "238960" "installdir" "Path of Exile" "buildid" "999" "StateFlags" "4" }'
  )

  // 构造一个最小的合法未压缩 Oodle/raw envelope（与 GameTransaction.FixtureEnvelope 同格式）
  const wrapEnvelope = payload => {
    const count = payload.length === 0 ? 0 : 1
    const packed = count === 0 ? 0 : payload.length + 2
    const out = Buffer.alloc(60 + count * 4 + packed)
    out.writeInt32LE(payload.length, 0)
    out.writeInt32LE(packed, 4)
    out.writeInt32LE(48 + 4 * count, 8)
    out.writeInt32LE(8, 12)
    out.writeInt32LE(1, 16)
    out.writeBigInt64LE(BigInt(payload.length), 20)
    out.writeBigInt64LE(BigInt(packed), 28)
    out.writeInt32LE(count, 36)
    out.writeInt32LE(262144, 40)
    if (count !== 0) {
      out.writeInt32LE(packed, 60)
      out[64] = 0xcc
      out[65] = 6
      payload.copy(out, 66)
    }
    return out
  }

  // 构造含 LibGGPK3/0 引用与被修改 data/languages.dat 的合法 _.index.bin
  const buildModifiedLanguagesDat = () => {
    const chunks = []
    const countBuf = Buffer.alloc(4)
    countBuf.writeInt32LE(3, 0)
    chunks.push(countBuf)
    const rows = [
      ['English', 'en'],
      ['Traditional Chinese', 'fr'],
      ['French', 'zh-TW']
    ]
    rows.forEach(([name, tag], idx) => {
      const idxBuf = Buffer.alloc(4)
      idxBuf.writeInt32LE(idx, 0)
      chunks.push(idxBuf)
      for (const value of [name, name, tag, tag]) {
        chunks.push(Buffer.from(`${value}\0`, 'utf16le'))
      }
      chunks.push(Buffer.alloc(12))
    })
    return Buffer.concat(chunks)
  }
  const fnv1a64PathHash = resourcePath => {
    let hash = 0xcbf29ce484222325n
    const prime = 0x100000001b3n
    const mask = 0xffffffffffffffffn
    for (const byte of Buffer.from(`${resourcePath}++`, 'utf8')) {
      hash = ((hash ^ BigInt(byte)) * prime) & mask
    }
    return hash
  }

  const langBytes = buildModifiedLanguagesDat()
  const resourcePath = 'data/languages.dat'
  const bundleName = Buffer.from('LibGGPK3/0', 'utf8')
  const pathTable = Buffer.concat([
    (() => { const b = Buffer.alloc(4); b.writeInt32LE(1, 0); return b })(),
    Buffer.from(`${resourcePath}\0`, 'utf8')
  ])
  const pathPayload = wrapEnvelope(pathTable)
  const body = Buffer.concat([
    (() => {
      const b = Buffer.alloc(4 + 4 + bundleName.length + 4 + 4 + 20 + 4 + 8 + 4 + 4 + 4)
      let o = 0
      b.writeInt32LE(1, o); o += 4
      b.writeInt32LE(bundleName.length, o); o += 4
      bundleName.copy(b, o); o += bundleName.length
      b.writeInt32LE(langBytes.length, o); o += 4
      b.writeInt32LE(1, o); o += 4
      b.writeBigUInt64LE(fnv1a64PathHash(resourcePath), o); o += 8
      b.writeInt32LE(0, o); o += 4
      b.writeInt32LE(0, o); o += 4
      b.writeInt32LE(langBytes.length, o); o += 4
      b.writeInt32LE(1, o); o += 4
      b.writeBigUInt64LE(0x07e47507b4a92e53n, o); o += 8
      b.writeInt32LE(0, o); o += 4
      b.writeInt32LE(pathTable.length, o); o += 4
      b.writeInt32LE(pathTable.length, o)
      return b
    })(),
    pathPayload
  ])
  const indexBytes = wrapEnvelope(body)
  const indexPath = path.join(bundlesDir, '_.index.bin')
  fs.writeFileSync(indexPath, indexBytes)
  fs.writeFileSync(path.join(bundlesDir, 'LibGGPK3', '0.bundle.bin'), wrapEnvelope(langBytes))
  const indexHashBefore = createHash('sha256').update(indexBytes).digest('hex')

  fs.writeFileSync(iniPath, '[DISPLAY]\r\nfullscreen=false\r\n[LANGUAGE]\r\nlanguage=zh-TW\r\nlanguage=fr\r\n[SOUND]\r\nmaster_volume2=50\r\n')

  const helper = new LocalizationHelperClient({ executable: HELPER_EXE })
  const scanBefore = await helper.run('scan', {
    gameDirectory: gameDir,
    storageRoot,
    configPath: iniPath,
    diagnosticOnly: true
  })
  assert.equal(scanBefore.configLanguage, 'duplicate')
  assert.ok(scanBefore.thirdPartyPatchSignals.includes('libggpk3_reference'))
  assert.ok(scanBefore.thirdPartyPatchSignals.includes('languages_dat_modified'))

  const resetResult = await helper.run('reset-to-english', {
    gameDirectory: gameDir,
    storageRoot,
    configPath: iniPath
  })
  assert.equal(resetResult.reset, true)
  assert.equal(resetResult.restoredManagedPatch, false)
  assert.equal(resetResult.previousConfigLanguage, 'duplicate')
  assert.equal(resetResult.configLanguage, 'en')
  assert.equal(resetResult.collapsedDuplicateLanguageKeys, true)
  assert.ok(resetResult.remainingThirdPartySignals.includes('libggpk3_reference'))
  assert.ok(resetResult.remainingThirdPartySignals.includes('languages_dat_modified'))

  // 严守安全红线：_.index.bin 字节一字未改
  const indexHashAfter = createHash('sha256').update(fs.readFileSync(indexPath)).digest('hex')
  assert.equal(indexHashAfter, indexHashBefore)

  // production_Config.ini 保留其他配置项且仅剩单条 language=en
  const iniAfter = fs.readFileSync(iniPath, 'utf8')
  assert.equal(readConfigLanguage(iniPath), 'en')
  assert.match(iniAfter, /fullscreen=false/)
  assert.match(iniAfter, /master_volume2=50/)
  assert.equal((iniAfter.match(/^[ \t]*language[ \t]*=/gim) || []).length, 1)
})
