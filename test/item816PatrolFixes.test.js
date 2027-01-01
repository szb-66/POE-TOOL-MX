import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const mockElectronState = {
  ipcMain: {
    handle() {},
    on() {},
    removeHandler() {}
  }
}
globalThis.__ITEM816_MOCK_ELECTRON__ = mockElectronState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { shortCircuit: true, url: 'mock:electron-item816' }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:electron-item816') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export const app = {
            isPackaged: false,
            getPath: () => ${JSON.stringify(os.tmpdir())},
            getAppPath: () => ${JSON.stringify(process.cwd())}
          }
          export const screen = {
            getAllDisplays: () => [],
            dipToScreenPoint: (p) => p
          }
          export const ipcMain = {
            handle: (...args) => globalThis.__ITEM816_MOCK_ELECTRON__.ipcMain.handle(...args),
            on: (...args) => globalThis.__ITEM816_MOCK_ELECTRON__.ipcMain.on(...args),
            removeHandler: (...args) => globalThis.__ITEM816_MOCK_ELECTRON__.ipcMain.removeHandler(...args)
          }
          export default { app, screen, ipcMain }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')
const {
  WINDOW_ACTIVATION_CODES,
  createGameActivationError,
  normalizeGameActivationErrorCode
} = await import('../electron/modules/window/activation.js')
const { POE2_UNSUPPORTED_MESSAGE } = await import('../shared/gameWindowDiagnostics.js')
const {
  installIpcErrorDiagnostics,
  shouldIgnoreRuntimeError
} = await import('../electron/modules/telemetry/errorDiagnosticsReporter.js')
const { extractRuntimeErrorPayload } = await import('../src/utils/runtimeErrorReporter.js')
const { ChaosRecipeAutomationManager } = await import('../electron/modules/chaosRecipe/automation.js')
const { BestiaryWithdrawManager } = await import('../electron/modules/bestiary/manager.js')
const { JunfengHighlightManager } = await import('../electron/modules/junfeng/manager.js')
const { FaustusManager } = await import('../electron/modules/faustus/manager.js')
const { createDefaultFaustusConfig } = await import('../shared/faustusPricing.js')
const { StashPickupManager } = await import('../electron/modules/stashPickup/manager.js')
const { withCalibrationGameWindow } = await import('../electron/modules/sanctum/calibrationWindow.js')
const { SanctumLiveDriver } = await import('../electron/modules/sanctum/liveDriver.js')
const { AutomationLock } = await import('../electron/modules/automation/lock.js')
const { liveProfile } = await import('../shared/sanctumLive.js')
const { registerStashTabHandlers } = await import('../electron/modules/ipc/stashTabs.js')
const { registerChaosRecipeHandlers } = await import('../electron/modules/ipc/chaosRecipe.js')
const { registerStashPickupHandlers } = await import('../electron/modules/ipc/stashPickup.js')
const { registerJunfengHandlers } = await import('../electron/modules/ipc/junfeng.js')
const { registerFaustusHandlers } = await import('../electron/modules/ipc/faustus.js')
const { registerSanctumHandlers } = await import('../electron/modules/ipc/sanctum.js')
const { createLocalizationDictionary } = await import('../electron/modules/localization/text.js')
const { LocalizationDownloader } = await import('../electron/modules/localization/downloader.js')
const { PriceCheckService } = await import('../electron/modules/priceCheck/service.js')
const { bundleAnalysisEngine } = await import('../scripts/rules/packAndSign.js')
const { loadSandboxedAnalysisEngine } = await import('../electron/modules/analysisRules/sandbox.js')

const intlCatalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)

const sha = (value) => createHash('sha256').update(value).digest('hex')
const dat = (table, id, field, en, tw, cn = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  ...(tw ? { tw } : {}),
  ...(cn ? { cn } : {}),
  sourceHash: sha(en)
})

const DARK_MONARCH_FIXTURE_ENTRIES = [
  dat('itemclasses', 'Helmet', 'Name', 'Helmets', '頭部', '头部'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Helmets/HelmetInt11', 'Name', "Lich's Circlet", '巫妖之冠', '巫妖之冠'),
  dat('words', 'hash:52ae5024', 'Text2', 'The Dark Monarch', '黑暗君主', '黑暗君主'),
  dat('miniondoublingstattypes', '8', 'Name', 'Sentinels of Dominance', '統御護衛', '统御哨兵'),
  dat('miniondoublingstattypes', '3', 'Name', 'Raised Spectres', '喚醒幽魂', '召唤的灵体'),
  {
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'maximum_number_of_X_minion_type_doubled',
    field: 'variant:0',
    en: 'Maximum number of {0} is Doubled\\nCannot have Minions other than {0}',
    sourceHash: sha('Maximum number of {0} is Doubled\\nCannot have Minions other than {0}'),
    stats: {
      ids: ['maximum_number_of_X_minion_type_doubled'],
      variants: [
        {
          condition: '#',
          handlers: 'minion_doubling_type 1',
          placeholders: ['{0}', '{0}']
        }
      ]
    }
  }
]

function createFakeIpcHarness() {
  const handlers = new Map()
  const captured = []
  const fakeIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener)
    },
    on() {},
    removeHandler(channel) {
      handlers.delete(channel)
    }
  }
  const reporter = {
    recordRuntimeError(payload) {
      captured.push(payload)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, () => reporter)
  mockElectronState.ipcMain = fakeIpcMain
  return { fakeIpcMain, handlers, captured }
}

test('线上回归 runtime_error:685cae8a：captureBagTemplate 与 startBatchInventoryScan 遇 PoE 2 透传 POE2_UNSUPPORTED 且零遥测上报，真实失败仍上报', async () => {
  assert.equal(normalizeGameActivationErrorCode(WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED), 'POE2_UNSUPPORTED')
  const actErr = createGameActivationError({
    success: false,
    code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
    message: POE2_UNSUPPORTED_MESSAGE
  })
  assert.equal(actErr.code, 'POE2_UNSUPPORTED')
  assert.equal(actErr.message, POE2_UNSUPPORTED_MESSAGE)

  // 回归守卫：无 activation.message 且回调仅认字符串 code（如 SanctumLiveDriver / bag 既有契约）时，必须传入字符串 code，绝不产出 [object Object]
  const receivedArgs = []
  const stringOnlyDescriber = (code) => {
    receivedArgs.push(code)
    return `激活失败：${code}`
  }
  const focusErr = createGameActivationError(
    { success: false, code: WINDOW_ACTIVATION_CODES.FOCUS_REFUSED },
    stringOnlyDescriber
  )
  assert.equal(focusErr.code, 'FOCUS_REFUSED')
  assert.equal(focusErr.message, '激活失败：focus-refused')
  assert.doesNotMatch(focusErr.message, /\[object Object\]/)
  assert.deepEqual(receivedArgs, ['focus-refused'])

  // 若 activation.message 已存在，直接优先使用该动态消息，不把对象误传给字符串回调
  const directMsgArgs = []
  const directErr = createGameActivationError(
    { success: false, code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED, message: POE2_UNSUPPORTED_MESSAGE },
    (code) => {
      directMsgArgs.push(code)
      return `激活失败：${code}`
    }
  )
  assert.equal(directErr.code, 'POE2_UNSUPPORTED')
  assert.equal(directErr.message, POE2_UNSUPPORTED_MESSAGE)
  assert.deepEqual(directMsgArgs, [])

  const controller = new BagRuntimeController({
    app: { getPath: () => os.tmpdir(), isPackaged: false },
    nativeImage: {},
    screen: { getAllDisplays: () => [] }
  })

  const { fakeIpcMain, handlers, captured } = createFakeIpcHarness()
  const poe2PickerWindow = {
    async pickScreenRegion() {
      return {
        success: false,
        canceled: false,
        error: {
          code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
          message: POE2_UNSUPPORTED_MESSAGE
        }
      }
    }
  }
  const brokenPickerWindow = {
    async pickScreenRegion() {
      return {
        success: false,
        canceled: false,
        error: {
          code: 'SCREEN_CAPTURE_FAILED',
          message: '屏幕捕获失败'
        }
      }
    }
  }

  fakeIpcMain.handle('capture-bag-template', async (_event, mode) => (
    controller.captureBagTemplate(mode === 'poe2' ? poe2PickerWindow : brokenPickerWindow, {}, 'stashTitle', null)
  ))

  const poe2Res = await handlers.get('capture-bag-template')({}, 'poe2')
  assert.equal(poe2Res.success, false)
  assert.equal(poe2Res.code, 'POE2_UNSUPPORTED')
  assert.equal(poe2Res.error, POE2_UNSUPPORTED_MESSAGE)
  assert.equal(captured.length, 0, 'PoE 2 拦截通过 capture-bag-template 返回时绝不应上报 IPC_FAILED')

  // 反向守卫：真实屏幕捕获失败仍携带原错误码并正常上报
  const realFailRes = await handlers.get('capture-bag-template')({}, 'broken')
  assert.equal(realFailRes.success, false)
  assert.equal(realFailRes.code, 'SCREEN_CAPTURE_FAILED')
  assert.equal(captured.length, 1)
  assert.equal(captured[0].errorCode, 'SCREEN_CAPTURE_FAILED')
  assert.equal(captured[0].stage, 'ipc:capture-bag-template')

  // startBatchInventoryScan 遇 PoE 2 不被 SCAN_START_FAILED 覆盖且零上报
  controller.bindDependencies({
    window: {
      getMainWindow: () => null,
      minimizeMainWindowForAutomation: async () => true,
      restoreMainWindowToForeground: async () => true,
      activateGameWindow: async () => ({
        success: false,
        code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
        message: POE2_UNSUPPORTED_MESSAGE
      }),
      describeGameActivationFailure: () => POE2_UNSUPPORTED_MESSAGE
    },
    shared: {}
  })
  fakeIpcMain.handle('batch-crafting-scan-inventory', async () => (
    controller.startBatchInventoryScan(null, null, {
      inventory: { region: { left: 100, top: 100, right: 700, bottom: 350 } }
    })
  ))
  const scanPoe2Res = await handlers.get('batch-crafting-scan-inventory')({})
  assert.equal(scanPoe2Res.success, false)
  assert.equal(scanPoe2Res.code, 'POE2_UNSUPPORTED')
  assert.equal(scanPoe2Res.errorCode, 'POE2_UNSUPPORTED')
  assert.equal(scanPoe2Res.error, POE2_UNSUPPORTED_MESSAGE)
  assert.equal(captured.length, 1, 'startBatchInventoryScan 遇 PoE 2 不应触发遥测上报')

  // startBatchInventoryScan 遇无 message 激活失败时，向仅认字符串 code 的 describeGameActivationFailure 传入 activation.code，绝不产出 [object Object]
  const scanDescriberArgs = []
  controller.bindDependencies({
    window: {
      getMainWindow: () => null,
      minimizeMainWindowForAutomation: async () => true,
      restoreMainWindowToForeground: async () => true,
      activateGameWindow: async () => ({
        success: false,
        code: WINDOW_ACTIVATION_CODES.FOCUS_REFUSED
      }),
      describeGameActivationFailure: (code) => {
        scanDescriberArgs.push(code)
        return `激活失败:${code}`
      }
    },
    shared: {}
  })
  const scanFocusRes = await controller.startBatchInventoryScan(null, null, {
    inventory: { region: { left: 100, top: 100, right: 700, bottom: 350 } }
  })
  assert.equal(scanFocusRes.success, false)
  assert.equal(scanFocusRes.code, 'FOCUS_REFUSED')
  assert.equal(scanFocusRes.errorCode, 'FOCUS_REFUSED')
  assert.equal(scanFocusRes.error, '激活失败:focus-refused')
  assert.doesNotMatch(scanFocusRes.error, /\[object Object\]/)
  assert.deepEqual(scanDescriberArgs, ['focus-refused'])
})

test('全仓 pickScreenRegion IPC 与业务自动化入口遇 PoE 2 统一透传 POE2_UNSUPPORTED 且零上报，双端遥测均豁免连字符与大蛇形码', async () => {
  const { handlers, captured } = createFakeIpcHarness()
  const poe2PickWindow = {
    async pickScreenRegion() {
      return {
        success: false,
        canceled: false,
        error: {
          code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
          message: POE2_UNSUPPORTED_MESSAGE
        }
      }
    }
  }
  const fakeMainWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    webContents: { id: 1, send() {} },
    restore() {},
    show() {}
  }

  registerStashTabHandlers(null, poe2PickWindow, null)
  registerChaosRecipeHandlers({ control: null, overlay: { close() {}, getState: () => ({}) }, automation: {} }, poe2PickWindow, {})
  registerStashPickupHandlers({ runtime: {}, getStatus: () => ({}) }, poe2PickWindow, {})
  registerJunfengHandlers({ runtime: {}, getStatus: () => ({}) }, poe2PickWindow, {})
  registerFaustusHandlers({ getStatus: () => ({}) }, poe2PickWindow, () => fakeMainWindow)

  const stashTabsRes = await handlers.get('stash-tabs-pick-root-region')({})
  assert.equal(stashTabsRes.success, false)
  assert.equal(stashTabsRes.code, 'POE2_UNSUPPORTED')

  const chaosPickRes = await handlers.get('chaos-recipe-pick-grid-region')({})
  assert.equal(chaosPickRes.success, false)
  assert.equal(chaosPickRes.error.code, 'POE2_UNSUPPORTED')

  const stashPickRes = await handlers.get('stash-pickup-pick-grid-region')({})
  assert.equal(stashPickRes.success, false)
  assert.equal(stashPickRes.error.code, 'POE2_UNSUPPORTED')

  const junfengPickRes = await handlers.get('junfeng-pick-grid-region')({})
  assert.equal(junfengPickRes.success, false)
  assert.equal(junfengPickRes.error.code, 'POE2_UNSUPPORTED')

  const faustusPickRes = await handlers.get('faustus-grid-pick')({ sender: fakeMainWindow.webContents })
  assert.equal(faustusPickRes.success, false)
  assert.equal(faustusPickRes.error.code, 'POE2_UNSUPPORTED')

  const disposeSanctum = registerSanctumHandlers(
    {
      subscribe: () => () => {},
      assertEnabled() {},
      startLive: async () => {
        throw createGameActivationError({
          success: false,
          code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
          message: POE2_UNSUPPORTED_MESSAGE
        })
      }
    },
    { getMainWindow: () => fakeMainWindow, emergencyStop: { stopAll: async () => {} } }
  )
  const sanctumRes = await handlers.get('sanctum:startLive')({ sender: fakeMainWindow.webContents })
  disposeSanctum()
  assert.equal(sanctumRes.success, false)
  assert.equal(sanctumRes.code, 'POE2_UNSUPPORTED')
  assert.equal(captured.length, 0, '所有 pickScreenRegion / sanctum IPC 遇 PoE 2 均不得触发运行期报错上报')

  const poe2Activation = {
    activateGame: async () => ({
      success: false,
      code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
      message: POE2_UNSUPPORTED_MESSAGE
    }),
    activateMain: async () => ({ success: true }),
    gameFailureMessage: () => POE2_UNSUPPORTED_MESSAGE
  }

  // 1) ChaosRecipeAutomationManager.start / resume
  const chaosAuto = new ChaosRecipeAutomationManager({
    windowActivation: poe2Activation,
    overlay: { create() {}, close() {} },
    fileWatcher: null,
    pythonPath: () => 'python'
  })
  await assert.rejects(
    () => chaosAuto.start({ tabs: [] }, {}),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )
  chaosAuto.status = 'paused'
  const resumeRes = await chaosAuto.resume()
  assert.equal(resumeRes.success, false)
  assert.equal(resumeRes.code, 'POE2_UNSUPPORTED')

  // 2) BestiaryWithdrawManager.start
  const bestiary = new BestiaryWithdrawManager({ windowActivation: poe2Activation })
  bestiary.ensureReady = () => {}
  await assert.rejects(
    () => bestiary.start({ mode: 'withdraw' }),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )

  // 3) JunfengHighlightManager.preview / start
  const junfeng = new JunfengHighlightManager({ windowActivation: poe2Activation })
  junfeng.ensureReady = () => {}
  await assert.rejects(
    () => junfeng.preview(),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )
  await assert.rejects(
    () => junfeng.start(),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )

  // 4) FaustusManager.start
  const faustus = new FaustusManager({ windowActivation: poe2Activation })
  faustus.assertGridCalibration = () => {}
  faustus.ensureStaticReady = async () => ({})
  const faustusConfig = {
    ...createDefaultFaustusConfig(),
    chaosPerDivine: '150',
    bands: [
      {
        id: 'band-1',
        start: '10',
        rangeCurrency: 'chaos',
        retainPercent: '90',
        outputCurrency: 'chaos'
      }
    ],
    gridCalibration: { left: 100, top: 100, right: 500, bottom: 500, displayId: '1', scaleFactor: 1 }
  }
  await assert.rejects(
    () => faustus.start({ config: faustusConfig }),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )

  // 5) StashPickupManager.preview / start
  const stashPickup = new StashPickupManager({ windowActivation: poe2Activation })
  stashPickup.ensureReady = () => {}
  await assert.rejects(
    () => stashPickup.preview(),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )
  await assert.rejects(
    () => stashPickup.start(),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )

  // 6) Sanctum withCalibrationGameWindow + SanctumLiveDriver.prepare（含字符串 code 回调防 [object Object] 回归）
  await assert.rejects(
    () => withCalibrationGameWindow(
      { getMainWindow: () => fakeMainWindow, minimizeMainWindow: async () => true, activation: poe2Activation },
      async () => ({ ok: true })
    ),
    (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
  )
  await assert.rejects(
    () => withCalibrationGameWindow(
      {
        getMainWindow: () => fakeMainWindow,
        minimizeMainWindow: async () => true,
        activation: {
          activateGame: async () => ({ success: false, code: 'focus-refused' }),
          activateMain: async () => ({ success: true }),
          gameFailureMessage: (code) => `激活失败：${code}`
        }
      },
      async () => ({ ok: true })
    ),
    (err) => err?.code === 'FOCUS_REFUSED' && err?.message === '激活失败：focus-refused'
  )

  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
  const env = { windowId: 'game', processId: 123, width: 1920, height: 1080, dpi: 96 }
  const rect = { x: 0, y: 0, width: 1000, height: 700 }
  const sanctumProfile = liveProfile({
    version: 2,
    environment: env,
    mapRegion: rect,
    effectIconsRegion: rect,
    captures: {
      mapRegion: { png: tinyPng, environment: env, region: rect },
      effectIconsRegion: { png: tinyPng, environment: env, region: rect }
    }
  })
  const sanctumDriver = new SanctumLiveDriver({
    catalog: { entries: [] },
    clientEvents: { ensureStarted: async () => {}, ensureCurrentContext: async () => {}, onEvent: () => () => {} },
    windowActivation: {
      async activateGame() { return { success: false, code: 'focus-refused' } },
      gameFailureMessage: (code) => `激活失败：${code}`
    },
    detection: {
      getTitleConfig: () => ({
        templates: {
          'sanctum-hud': { png: tinyPng, environment: env },
          'sanctum-map': { png: tinyPng, environment: env }
        },
        threshold: 0.8
      }),
      registerConsumer: async () => {},
      unregisterConsumer() {},
      subscribe: () => () => {},
      getState: () => ({ running: true, foreground: true, receivedAt: Date.now(), interfaces: {} })
    },
    makeClient: () => ({ abort() {}, shutdown: async () => {}, request: async () => ({}) })
  })
  try {
    await assert.rejects(
      () => sanctumDriver.prepare(sanctumProfile, new AbortController().signal, new AutomationLock()),
      (err) => err?.code === 'FOCUS_REFUSED' && err?.message === '激活失败：focus-refused'
    )
    sanctumDriver.windowActivation = poe2Activation
    await assert.rejects(
      () => sanctumDriver.prepare(sanctumProfile, new AbortController().signal, new AutomationLock()),
      (err) => err?.code === 'POE2_UNSUPPORTED' && err?.message === POE2_UNSUPPORTED_MESSAGE
    )
  } finally {
    await sanctumDriver.close()
  }

  // 7) 双端遥测豁免（含连字符 poe2-unsupported 与所有 PoE 2 前置码）及反向守卫
  for (const code of [
    'poe2-unsupported',
    'POE2_UNSUPPORTED',
    'UNSUPPORTED_POE2_GAME',
    'POE2_NOT_SUPPORTED',
    'UNSUPPORTED_POE2_ITEM',
    'POE2_ITEM_UNSUPPORTED'
  ]) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: code, message: POE2_UNSUPPORTED_MESSAGE }), true, `主进程应豁免 ${code}`)
    assert.equal(
      extractRuntimeErrorPayload({ moduleKey: 'ipc_main', errorCode: code, message: POE2_UNSUPPORTED_MESSAGE }),
      null,
      `渲染端应豁免 ${code}`
    )
  }
  for (const realCode of ['IPC_FAILED', 'SCREEN_CAPTURE_FAILED', 'SCAN_START_FAILED']) {
    assert.equal(shouldIgnoreRuntimeError({ errorCode: realCode, message: '真实运行期故障' }), false, `主进程绝不豁免 ${realCode}`)
    assert.ok(
      extractRuntimeErrorPayload({ moduleKey: 'ipc_main', errorCode: realCode, message: '真实运行期故障' }),
      `渲染端绝不豁免 ${realCode}`
    )
  }
})

test('线上回归 unmatched_cn_line:00de8f9f & 996298b8：黑暗君主双行枚举词缀（简繁/混排/带与不带 (...)）精确还原且随 analysisRules 沙箱生效', async () => {
  const dictionary = createLocalizationDictionary(DARK_MONARCH_FIXTURE_ENTRIES)
  const expectedLine1 = 'Maximum number of Sentinels of Dominance is Doubled'
  const expectedLine2 = 'Cannot have Minions other than Sentinels of Dominance'

  const cases = [
    ['统御哨兵(...)的最大數量加倍', '無法擁有统御哨兵(...)以外的召喚物'],
    ['統御護衛(...)的最大數量加倍', '無法擁有統御護衛(...)以外的召喚物'],
    ['統御護衛的最大數量加倍', '無法擁有統御護衛以外的召喚物'],
    ['统御哨兵(...)的最大数量加倍', '无法拥有统御哨兵(...)以外的召唤物'],
    ['统御哨兵(...) 的最大数量翻倍', '不能拥有除 统御哨兵(...) 之外的其他召唤生物'],
    ['统御哨兵的最大数量翻倍', '不能拥有除统御哨兵之外的其他召唤生物']
  ]

  const buildClip = (l1, l2) => [
    '物品種類: 頭部',
    '稀 有 度: 傳奇',
    '黑暗君主',
    '巫妖之冠',
    '--------',
    '物品等級: 85',
    '--------',
    l1,
    l2
  ].join('\n')

  for (const [l1, l2] of cases) {
    const resolved = dictionary.resolve(buildClip(l1, l2), {
      catalog: intlCatalog,
      allowUnresolvedModifiers: true
    })
    assert.equal(resolved.unresolvedModifierLines, undefined, `${l1} / ${l2} 不应触发未匹配词缀行`)
    const lines = resolved.text.split('\n')
    assert.ok(lines.includes(expectedLine1), `缺少还原行 ${expectedLine1}，实际：\n${resolved.text}`)
    assert.ok(lines.includes(expectedLine2), `缺少还原行 ${expectedLine2}，实际：\n${resolved.text}`)
  }

  // 沙箱规则引擎回归
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const sandboxDict = sandbox.createLocalizationDictionary(DARK_MONARCH_FIXTURE_ENTRIES)
  const sandboxResolved = sandboxDict.resolve(
    buildClip('统御哨兵(...)的最大數量加倍', '無法擁有统御哨兵(...)以外的召喚物'),
    { catalog: intlCatalog, allowUnresolvedModifiers: true }
  )
  assert.equal(sandboxResolved.unresolvedModifierLines, undefined)
  assert.ok(sandboxResolved.text.split('\n').includes(expectedLine1))
  assert.ok(sandboxResolved.text.split('\n').includes(expectedLine2))
})

test('真实 ready.json 回归：黑暗君主全部 16 种召唤物（含线上统御哨兵(...)）与釋界之令繁体舆图定位地图碎片均零未匹配', (t) => {
  const storageRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'),
    '流放助手/servers/international/localization'
  )
  if (!existsSync(path.join(storageRoot, 'ready.json'))) {
    t.skip(`本机未安装签名 ready.json（${storageRoot}），跳过真实现场校验`)
    return
  }
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')

  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => bundle.entries,
    localizationRevisionProvider: () => 'test-item816-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async () => ({ id: 'test-search', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true

  // 1) 黑暗君主 16 种召唤物全覆盖
  const mdtEntries = bundle.entries.filter(e => String(e.table || '').toLowerCase().includes('miniondoubling'))
  assert.equal(mdtEntries.length, 16)
  for (const entry of mdtEntries) {
    unmatchedReports.length = 0
    const clip = [
      '物品種類: 頭部',
      '稀 有 度: 傳奇',
      '黑暗君主',
      '巫妖之冠',
      '--------',
      '物品等級: 85',
      '--------',
      `${entry.cn}(...)的最大數量加倍`,
      `無法擁有${entry.cn}(...)以外的召喚物`
    ].join('\n')
    const model = service.parse(clip, { initialSelection: 'none' })
    assert.equal(model.identity.name, 'The Dark Monarch')
    assert.equal(model.identity.type, "Lich's Circlet")
    assert.deepEqual(model.unknownStats, [], `${entry.en} 不应产生 unknownStats`)
    assert.equal(unmatchedReports.length, 0, `${entry.en} 不应上报 unmatched_cn_line`)
    assert.ok(
      model.stats.some(s => String(s.id || '').startsWith('explicit.stat_56473917|') && s.text.includes(entry.en)),
      `${entry.en} 应精确解析出 explicit.stat_56473917`
    )
  }

  // 2) 第 3 条：釋界之令繁体地图碎片 + 舆图定位后缀（75ac9bcd 已覆盖验证）
  unmatchedReports.length = 0
  const mavenWritClip = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '釋界之令',
    '--------',
    '在個人地圖裝置使用此物品開啟前往無悲憫與同情之地的時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')
  const writModel = service.parse(mavenWritClip, { initialSelection: 'none' })
  assert.equal(writModel.identity.type, "The Maven's Writ")
  assert.deepEqual(writModel.unknownStats, [])
  assert.equal(unmatchedReports.length, 0)
})
