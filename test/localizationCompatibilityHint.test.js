import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'

import {
  BUILTIN_LOCALIZATION_HINT_TEXT,
  BUILTIN_LOCALIZATION_LINK_LABEL,
  isOwnBuiltinLocalizationApplied,
  isThirdPartyAffixErrorCode,
  shouldShowBuiltinLocalizationHint,
  shouldShowPriceCheckViewLocalizationHint
} from '../shared/localizationCompatibilityHint.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'

const FORBIDDEN_PRESCRIPTIVE_RE = /建议|还原|停用|更换|卸载|移除|关闭补丁/

function readRepo(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')
}

test('isOwnBuiltinLocalizationApplied 精准区分纯净自带汉化与第三方残留/外部还原/仅只读词库/国服', () => {
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    serverId: 'international',
    mode: 'simplified',
    mappingState: 'active',
    thirdPartyPatchSignals: [],
    scan: { applied: true, mode: 'simplified', externalRevertDetected: false }
  }), true)

  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    serverId: 'international',
    mode: 'traditional',
    mappingState: 'none',
    thirdPartyPatchSignals: [],
    scan: { applied: true, mode: 'traditional' }
  }), true)

  assert.equal(isOwnBuiltinLocalizationApplied({
    data: {
      supported: true,
      mode: null,
      mappingState: 'active',
      scan: { applied: true, mode: 'simplified' }
    }
  }), true)

  // 含第三方补丁残留信号 -> false
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: 'simplified',
    mappingState: 'active',
    thirdPartyPatchSignals: ['libggpk3_modified'],
    scan: { applied: true, mode: 'simplified' }
  }), false)
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: 'simplified',
    mappingState: 'active',
    scan: { applied: true, mode: 'simplified', thirdPartyPatchSignals: ['third_party_bundle'] }
  }), false)

  // 外部更新/PackCheck 还原或映射不可用 -> false
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: 'simplified',
    mappingState: 'active',
    scan: { applied: true, mode: 'simplified', externalRevertDetected: true }
  }), false)
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: 'simplified',
    mappingState: 'unavailable',
    scan: { applied: true, mode: 'simplified' }
  }), false)

  // 仅拉取了只读查价词库但未应用自带汉化 -> false
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: null,
    mappingState: 'none',
    resourceVersion: '2026-12-30',
    readOnlyRevision: '2026-12-30',
    scan: { applied: false, mode: null }
  }), false)

  // 仅另一客户端启用自带汉化 -> false
  assert.equal(isOwnBuiltinLocalizationApplied({
    supported: true,
    mode: null,
    mappingState: 'none',
    otherClientActive: true,
    otherActiveClientKind: 'steam'
  }), false)

  // 国服或空态 -> false
  assert.equal(isOwnBuiltinLocalizationApplied({ supported: false, mode: 'simplified' }), false)
  assert.equal(isOwnBuiltinLocalizationApplied({ supported: true, serverId: 'cn', mode: 'simplified' }), false)
  assert.equal(isOwnBuiltinLocalizationApplied(null), false)
  assert.equal(isOwnBuiltinLocalizationApplied({}), false)
})

test('shouldShowBuiltinLocalizationHint 覆盖全部允许场景与负例，文案严守中性克制无违禁词', () => {
  assert.doesNotMatch(BUILTIN_LOCALIZATION_HINT_TEXT, FORBIDDEN_PRESCRIPTIVE_RE)
  assert.doesNotMatch(BUILTIN_LOCALIZATION_LINK_LABEL, FORBIDDEN_PRESCRIPTIVE_RE)

  // 允许触发场景（国际服 + 未启用自带汉化）
  assert.equal(shouldShowBuiltinLocalizationHint({
    serverId: 'international',
    ownLocalizationApplied: false,
    failureReason: 'affix_patch_suspected'
  }), true)
  assert.equal(shouldShowBuiltinLocalizationHint({
    serverId: 'international',
    ownLocalizationApplied: false,
    hasAffixPatchHint: true
  }), true)
  for (const code of [
    'AFFIX_PATCH_UNSUPPORTED',
    'AFFIX_PATCH_SUSPECTED',
    'GREEN_COLOR_MASK',
    'LOCALIZATION_UNRESOLVED',
    'LOCALIZATION_HEADER_UNRESOLVED',
    'LOCALIZATION_AMBIGUOUS',
    'LOCALIZATION_TEMPLATE_INCOMPATIBLE'
  ]) {
    assert.equal(isThirdPartyAffixErrorCode(code), true)
    assert.equal(shouldShowBuiltinLocalizationHint({
      serverId: 'international',
      ownLocalizationApplied: false,
      errorCode: code
    }), true, `国际服未用自带汉化时应触发：${code}`)
  }

  // 负例：国服绝不触发
  assert.equal(shouldShowBuiltinLocalizationHint({
    serverId: 'cn',
    ownLocalizationApplied: false,
    failureReason: 'affix_patch_suspected',
    errorCode: 'AFFIX_PATCH_UNSUPPORTED',
    hasAffixPatchHint: true
  }), false)

  // 负例：已纯净启用自带汉化绝不触发
  assert.equal(shouldShowBuiltinLocalizationHint({
    serverId: 'international',
    ownLocalizationApplied: true,
    failureReason: 'affix_patch_suspected',
    errorCode: 'LOCALIZATION_UNRESOLVED',
    hasAffixPatchHint: true
  }), false)
  assert.equal(shouldShowBuiltinLocalizationHint({
    serverId: 'international',
    localizationStatus: { supported: true, mode: 'simplified', mappingState: 'active' },
    failureReason: 'affix_patch_suspected',
    hasAffixPatchHint: true
  }), false)

  // 负例：非词缀兼容类错误绝不触发
  for (const code of [
    'NETWORK_ERROR',
    'RATE_LIMITED',
    'LOCALIZATION_UNAVAILABLE',
    'LOCALIZATION_CHANGED',
    'LOCALIZATION_HELPER_UNAVAILABLE',
    'CLIPBOARD_CAPTURE_EMPTY',
    'SESSION_EXPIRED'
  ]) {
    assert.equal(isThirdPartyAffixErrorCode(code), false)
    assert.equal(shouldShowBuiltinLocalizationHint({
      serverId: 'international',
      ownLocalizationApplied: false,
      failureReason: 'network_error',
      errorCode: code
    }), false, `非词缀兼容类错误不应触发：${code}`)
  }
})

test('PriceCheckService.overlaySnapshot 安全计算并透传 ownLocalizationApplied（异常回退 false）', async () => {
  const { catalog, status: catalogStatus } = await loadTradeCatalog()
  const auth = { getStatus: () => ({ authenticated: true, accountName: 'tester' }) }

  let currentLocStatus = { supported: true, mode: null, mappingState: 'none', thirdPartyPatchSignals: [] }
  const intlService = new PriceCheckService({
    auth,
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus,
    localizationStatusProvider: () => currentLocStatus
  })

  assert.equal(intlService.overlaySnapshot({ status: 'error', error: { code: 'LOCALIZATION_UNRESOLVED', message: 'fail' } }).ownLocalizationApplied, false)

  currentLocStatus = { supported: true, mode: 'simplified', mappingState: 'active', thirdPartyPatchSignals: [] }
  assert.equal(intlService.overlaySnapshot({ status: 'ready' }).ownLocalizationApplied, true)

  currentLocStatus = { supported: true, mode: 'simplified', mappingState: 'active', thirdPartyPatchSignals: ['third_party'] }
  assert.equal(intlService.overlaySnapshot({ status: 'ready' }).ownLocalizationApplied, false)

  // provider 抛错或缺失时安全回退 false，绝不抛错
  const throwingService = new PriceCheckService({
    auth,
    client: { server: { id: 'international', label: '国际服' } },
    catalog,
    catalogStatus,
    localizationStatusProvider: () => { throw new Error('status broken') }
  })
  assert.equal(throwingService.overlaySnapshot({ status: 'error', error: { code: 'INVALID_REQUEST', message: 'x' } }).ownLocalizationApplied, false)

  const cnService = new PriceCheckService({
    auth,
    client: { server: { id: 'cn', label: '国服' } },
    catalog,
    catalogStatus,
    localizationStatusProvider: () => ({ supported: true, mode: 'simplified', mappingState: 'active' })
  })
  assert.equal(cnService.overlaySnapshot({ status: 'error', error: { code: 'INVALID_REQUEST', message: 'x' } }).ownLocalizationApplied, false)
})

test('price-check-open-main-route 与 window-overlay-open-main-route 严格白名单与区服门禁', async () => {
  // 1) price-check-open-main-route
  const pcSrc = readRepo('electron/modules/ipc/priceCheck.js')
  const pcBody = pcSrc
    .replace(/^import[\s\S]*?;\s*$|^import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    .replace(/export\s+function\s+registerPriceCheckHandlers/, 'function registerPriceCheckHandlers')

  const createPcHarness = (serverModeValue) => {
    const handlers = new Map()
    const navCalls = []
    let closedCount = 0
    let activatedSource = ''
    const mockIpcMain = {
      on: () => {},
      handle: (ch, fn) => handlers.set(ch, fn)
    }
    const register = vm.runInNewContext(`(function(BrowserWindow, ipcMain, CHAOS_ERROR_CODES, isExpectedHideoutTravelError, serializeChaosError, PRICE_CHECK_OVERLAY_CLOSE_REASONS, reportPriceCheckError) { ${pcBody}; return registerPriceCheckHandlers; })`)(
      { getAllWindows: () => [] },
      mockIpcMain,
      { SESSION_EXPIRED: 'SESSION_EXPIRED' },
      () => false,
      (e) => ({ message: e?.message }),
      { USER_DISMISS: 'user-dismiss' },
      async () => ({ success: true })
    )
    register({
      serverMode: () => serverModeValue,
      closeOverlay: () => { closedCount += 1 },
      onHabitsChanged: () => {},
      onHotkeyResult: () => {},
      onDcRateChanged: () => {}
    }, {
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (ch, route) => navCalls.push({ ch, route })
        }
      }),
      windowActivation: { activateMain: async ({ source }) => { activatedSource = source; return { success: true } } }
    })
    return {
      handler: handlers.get('price-check-open-main-route'),
      getState: () => ({ navCalls, closedCount, activatedSource })
    }
  }

  const intlPc = createPcHarness('international')
  const intlOk = await intlPc.handler({}, 'localization')
  assert.equal(intlOk.success, true)
  assert.equal(intlPc.getState().closedCount, 1)
  assert.equal(intlPc.getState().activatedSource, 'price-check-localization-link')
  assert.deepEqual(JSON.parse(JSON.stringify(intlPc.getState().navCalls.at(-1))), {
    ch: 'price-check:navigate-main',
    route: { path: '/localization' }
  })

  const invalidPc = await intlPc.handler({}, 'evil-route')
  assert.equal(invalidPc.success, false)
  assert.equal(invalidPc.error.code, 'INVALID_ROUTE')

  const cnPc = createPcHarness('cn')
  const cnDenied = await cnPc.handler({}, 'localization')
  assert.equal(cnDenied.success, false)
  assert.equal(cnDenied.error.code, 'SERVER_FEATURE_UNAVAILABLE')
  assert.equal(cnPc.getState().navCalls.length, 0)

  // 2) window-overlay-open-main-route
  const winSrc = readRepo('electron/modules/ipc/window.js')
  const winBody = winSrc
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    .replace(/^export\s+\{[\s\S]*?\}\s*$/gm, '')
    .replace(/export\s+function\s+registerWindowHandlers/, 'function registerWindowHandlers')

  const createWinHarness = (serverId) => {
    const handlers = new Map()
    const navCalls = []
    let overlayClosed = 0
    let activatedSource = ''
    const overlayWebContents = { id: 'overlay-wc' }
    const otherWebContents = { id: 'other-wc' }
    const register = vm.runInNewContext(`(function(ipcMain, BrowserWindow, dialog, app, saveWindowState, importOverlayBackgroundAsync, OverlayDragSession, batchRecoveryStore, getGameClientPhysicalBounds, overlayFontScaleState, resolveOverlayFontScaleFactor, attachRelativeToPickedPoint, resolvePickAnchorHint) { ${winBody}; return registerWindowHandlers; })`)(
      { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
      { getAllWindows: () => [] },
      {},
      {},
      () => {},
      async () => ({}),
      class OverlayDragSession {},
      { clear: () => {} },
      () => null,
      {},
      () => 1,
      () => null,
      () => null
    )
    register({
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (ch, route) => navCalls.push({ ch, route })
        }
      }),
      getOverlayWindow: () => ({ isDestroyed: () => false, webContents: overlayWebContents }),
      closeOverlayWindow: () => { overlayClosed += 1 },
      armOverlayOutsideClickClose: () => {},
      disarmOverlayOutsideClickClose: () => {}
    }, {
      windowActivation: { activateMain: async ({ source }) => { activatedSource = source; return { success: true } } },
      server: { id: serverId }
    })
    return {
      handler: handlers.get('window-overlay-open-main-route'),
      overlayEvent: { sender: overlayWebContents },
      otherEvent: { sender: otherWebContents },
      getState: () => ({ navCalls, overlayClosed, activatedSource })
    }
  }

  const intlWin = createWinHarness('international')
  const rejectedSender = await intlWin.handler(intlWin.otherEvent, 'localization')
  assert.equal(rejectedSender.success, false)
  assert.equal(rejectedSender.error.code, 'OVERLAY_SENDER_REJECTED')

  const rejectedRoute = await intlWin.handler(intlWin.overlayEvent, 'settings')
  assert.equal(rejectedRoute.success, false)
  assert.equal(rejectedRoute.error.code, 'INVALID_ROUTE')

  const okJump = await intlWin.handler(intlWin.overlayEvent, 'localization')
  assert.equal(okJump.success, true)
  assert.equal(intlWin.getState().overlayClosed, 1)
  assert.equal(intlWin.getState().activatedSource, 'crafting-overlay-route-link')
  assert.deepEqual(JSON.parse(JSON.stringify(intlWin.getState().navCalls.at(-1))), {
    ch: 'window:navigate-main',
    route: { path: '/localization' }
  })

  const cnWin = createWinHarness('cn')
  const cnWinDenied = await cnWin.handler(cnWin.overlayEvent, 'localization')
  assert.equal(cnWinDenied.success, false)
  assert.equal(cnWinDenied.error.code, 'SERVER_FEATURE_UNAVAILABLE')

  // P0 回归：server 未传入时同样严格拒绝 localization 路由，避免默认放行
  const missingServerWin = createWinHarness(undefined)
  const missingServerDenied = await missingServerWin.handler(missingServerWin.overlayEvent, 'localization')
  assert.equal(missingServerDenied.success, false)
  assert.equal(missingServerDenied.error.code, 'SERVER_FEATURE_UNAVAILABLE')

  // P0 回归：真实执行 electron/overlayPreload.cjs，核验制作/洗图浮窗暴露 openOverlayMainRoute 并正确转发 IPC
  const overlayPreloadSrc = readRepo('electron/overlayPreload.cjs')
  let exposedName = ''
  let exposedApi = null
  const invokeCalls = []
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld: (name, api) => {
        exposedName = name
        exposedApi = api
      }
    },
    ipcRenderer: {
      sendSync: () => ({ id: 'international' }),
      send: () => {},
      on: () => {},
      removeListener: () => {},
      invoke: async (channel, ...args) => {
        invokeCalls.push({ channel, args })
        return { success: true }
      }
    }
  }
  vm.runInNewContext(`(function(require) { ${overlayPreloadSrc} })`)((id) => {
    if (id === 'electron') return mockElectron
    throw new Error(`unexpected require: ${id}`)
  })
  assert.equal(exposedName, 'electronAPI')
  assert.equal(typeof exposedApi?.openOverlayMainRoute, 'function')
  const preloadRes = await exposedApi.openOverlayMainRoute('localization')
  assert.equal(preloadRes.success, true)
  assert.deepEqual(JSON.parse(JSON.stringify(invokeCalls)), [
    { channel: 'window-overlay-open-main-route', args: ['localization'] }
  ])
})

test('P1 回归：错误卡阶段门控与 PriceCheckView 防陈旧 overlayState 污染', () => {
  // 1) 错误卡片上下文（isErrorContext: true）带 affixPatchHint 时仅允许 parse/model/resolve 阶段触发
  for (const stage of ['parse', 'model', 'resolve']) {
    assert.equal(shouldShowBuiltinLocalizationHint({
      serverId: 'international',
      ownLocalizationApplied: false,
      isErrorContext: true,
      failureStage: stage,
      failureReason: 'parse_failed',
      hasAffixPatchHint: true
    }), true, `解析阶段 ${stage} 带 affixPatchHint 应在错误卡片下展示提示`)
  }
  for (const [stage, reason, code] of [
    ['query', 'unknown', 'RATE_LIMITED'],
    ['query', 'network_error', 'NETWORK_ERROR'],
    ['query', 'trade_api_timeout', 'TIMEOUT'],
    ['query', 'session_expired', 'SESSION_EXPIRED'],
    ['precondition', 'unauthenticated', 'UNAUTHENTICATED'],
    ['query', 'query_too_complex', 'QUERY_TOO_COMPLEX']
  ]) {
    assert.equal(shouldShowBuiltinLocalizationHint({
      serverId: 'international',
      ownLocalizationApplied: false,
      isErrorContext: true,
      failureStage: stage,
      failureReason: reason,
      errorCode: code,
      hasAffixPatchHint: true
    }), false, `非解析阶段报错 ${code}/${reason} 绝不应在错误卡片下误显提示`)
  }

  // 2) PriceCheckView 存在旧 overlayState 时触发无关报错（NO_LEAGUE / PRICE_CHECK_DISABLED / updateSetting）不误显
  const staleAffixOverlay = {
    status: 'error',
    failureReason: 'affix_patch_suspected',
    failureStage: 'parse',
    error: { code: 'INVALID_REQUEST', message: '中文物品身份未匹配国际服交易目录' },
    affixPatchHint: { message: '检测到未适配的词缀格式修改' }
  }
  const notAppliedLoc = { supported: true, mode: null, mappingState: 'none', thirdPartyPatchSignals: [] }

  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '请选择国际服赛季',
    failure: { failureCode: 'NO_LEAGUE', message: '请选择国际服赛季' },
    overlayState: staleAffixOverlay
  }), false)

  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '查价器尚未启用',
    failure: { failureCode: 'PRICE_CHECK_DISABLED', message: '查价器尚未启用' },
    overlayState: staleAffixOverlay
  }), false)

  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '查价设置同步失败',
    failure: { failureCode: '', message: '查价设置同步失败' },
    overlayState: staleAffixOverlay
  }), false)

  // 同源 parse 阶段报错（与 overlayState 匹配）-> 精准展示
  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '中文物品身份未匹配国际服交易目录',
    failure: { failureCode: 'INVALID_REQUEST', message: '中文物品身份未匹配国际服交易目录' },
    overlayState: staleAffixOverlay
  }), true)

  // 同源 query 阶段限流报错（即使 overlayState 带 affixPatchHint）-> 不误显
  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '官方接口限制请求频率',
    failure: { failureCode: 'RATE_LIMITED', message: '官方接口限制请求频率' },
    overlayState: {
      status: 'error',
      failureReason: 'unknown',
      failureStage: 'query',
      error: { code: 'RATE_LIMITED', message: '官方接口限制请求频率' },
      affixPatchHint: { message: '检测到词缀存在未适配标记' }
    }
  }), false)

  // 直接 LOCALIZATION_UNRESOLVED 报错（不依赖 overlayState）-> 精准展示
  assert.equal(shouldShowPriceCheckViewLocalizationHint({
    serverId: 'international',
    localizationStatus: notAppliedLoc,
    error: '有 1 行中文未匹配当前汉化资源',
    failure: { failureCode: 'LOCALIZATION_UNRESOLVED', message: '有 1 行中文未匹配当前汉化资源' },
    overlayState: null
  }), true)
})

test('SSR 渲染验证：PriceCheckOverlayView 与 OverlayFailureBanner 轻量提示展示边界与不重复渲染', async () => {
  const server = await createServer({
    root: process.cwd(),
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    plugins: [vue()],
    resolve: { alias: { '@': `${process.cwd()}/src` } }
  })
  try {
    const [{ currentServer }, { default: PriceCheckOverlayView }, { default: OverlayFailureBanner }] = await Promise.all([
      server.ssrLoadModule('/src/utils/serverContext.js'),
      server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue'),
      server.ssrLoadModule('/src/domains/overlay/components/OverlayFailureBanner.vue')
    ])

    const origServerId = currentServer.id
    const renderPriceOverlay = async (previewState) => {
      const app = createSSRApp({
        render: () => h(PriceCheckOverlayView, { previewMode: true, previewState })
      }).use(createPinia())
      return load(await renderToString(app))
    }

    try {
      // 1) 国际服 + 查价报错 affix_patch_suspected + 同时带顶部 affixPatchHint -> 仅在错误卡片下渲染 1 次，不重复
      currentServer.id = 'international'
      const $errWithBoth = await renderPriceOverlay({
        status: 'error',
        failureReason: 'affix_patch_suspected',
        ownLocalizationApplied: false,
        affixPatchHint: { message: '检测到未适配的词缀格式修改' },
        error: { code: 'AFFIX_PATCH_SUSPECTED', message: '解析失败' }
      })
      assert.equal($errWithBoth('.builtin-localization-hint').length, 1, '错误卡片与顶部提示条同时存在时不应重复渲染两次提示')
      assert.equal($errWithBoth('.error-state-card .builtin-localization-hint').length, 1)
      assert.match($errWithBoth('.error-state-card .builtin-localization-hint').text(), /使用流放助手自带「游戏汉化」/)
      assert.equal($errWithBoth('.error-state-card .builtin-localization-link').text().trim(), '前往游戏汉化')
      assert.doesNotMatch($errWithBoth('.error-state-text').text(), FORBIDDEN_PRESCRIPTIVE_RE)

      // 2) 国际服 + LOCALIZATION_UNRESOLVED 报错 + 未用自带汉化 -> 展示轻提示
      const $locErr = await renderPriceOverlay({
        status: 'error',
        failureReason: 'parse_failed',
        ownLocalizationApplied: false,
        error: { code: 'LOCALIZATION_UNRESOLVED', message: '有 1 行中文未匹配当前汉化资源' }
      })
      assert.equal($locErr('.error-state-card .builtin-localization-hint').length, 1)

      // 3) 国际服 + 查价成功（未中断）但顶部有 affixPatchHint + 未用自带汉化 -> 顶部提示条下方展示轻提示
      const $topHintOnly = await renderPriceOverlay({
        status: 'ready',
        ownLocalizationApplied: false,
        affixPatchHint: { message: '检测到词缀存在未适配标记或格式修改' },
        model: { item: { name: '测试戒指', baseType: '锻铁戒指', rarity: '稀有' }, stateFilters: {}, properties: [], stats: [] }
      })
      assert.equal($topHintOnly('.affix-patch-hint .builtin-localization-hint').length, 1)

      // 4) 国际服 + 已纯净启用自带汉化 -> 绝不渲染轻提示
      const $ownApplied = await renderPriceOverlay({
        status: 'error',
        failureReason: 'affix_patch_suspected',
        ownLocalizationApplied: true,
        affixPatchHint: { message: '检测到未适配的词缀格式修改' },
        error: { code: 'AFFIX_PATCH_SUSPECTED', message: '解析失败' }
      })
      assert.equal($ownApplied('.builtin-localization-hint').length, 0)

      // 5) 国际服 + 普通网络错误 -> 不渲染轻提示
      const $netErr = await renderPriceOverlay({
        status: 'error',
        failureReason: 'network_error',
        failureStage: 'query',
        ownLocalizationApplied: false,
        error: { code: 'NETWORK_ERROR', message: '无法连接市集' }
      })
      assert.equal($netErr('.builtin-localization-hint').length, 0)

      // 5b) P1 回归：携带 affixPatchHint 但市集查询报 RATE_LIMITED / network_error / trade_api_timeout -> 错误卡不显示，仅顶部补丁条显示
      for (const queryErr of [
        { failureReason: 'unknown', failureStage: 'query', error: { code: 'RATE_LIMITED', message: '请求过频', details: { retryAfter: 30 } } },
        { failureReason: 'network_error', failureStage: 'query', error: { code: 'NETWORK_ERROR', message: '无法连接市集' } },
        { failureReason: 'trade_api_timeout', failureStage: 'query', error: { code: 'TIMEOUT', message: '请求超时' } }
      ]) {
        const $queryErrWithPatch = await renderPriceOverlay({
          status: 'error',
          ownLocalizationApplied: false,
          affixPatchHint: { message: '检测到词缀存在未适配标记或格式修改' },
          ...queryErr
        })
        assert.equal($queryErrWithPatch('.error-state-card .builtin-localization-hint').length, 0, `${queryErr.error.code} 查询报错时错误卡不应显示自带汉化提示`)
        assert.equal($queryErrWithPatch('.affix-patch-hint .builtin-localization-hint').length, 1, `${queryErr.error.code} 查询报错时应由顶部补丁提示条独立展示`)
      }

      // 5c) P1 回归：携带 affixPatchHint 且解析阶段（parse）报错 -> 仅错误卡显示，顶部条不重复
      const $parseStageWithPatch = await renderPriceOverlay({
        status: 'error',
        failureReason: 'parse_failed',
        failureStage: 'parse',
        ownLocalizationApplied: false,
        affixPatchHint: { message: '检测到物品或底材名称存在未适配修改' },
        error: { code: 'INVALID_REQUEST', message: '中文物品身份未匹配国际服交易目录' }
      })
      assert.equal($parseStageWithPatch('.error-state-card .builtin-localization-hint').length, 1)
      assert.equal($parseStageWithPatch('.affix-patch-hint .builtin-localization-hint').length, 0)

      // 6) 国服 -> 绝不渲染轻提示
      currentServer.id = 'cn'
      const $cnErr = await renderPriceOverlay({
        status: 'error',
        failureReason: 'affix_patch_suspected',
        ownLocalizationApplied: false,
        affixPatchHint: { message: '检测到未适配的词缀格式修改' },
        error: { code: 'AFFIX_PATCH_SUSPECTED', message: '解析失败' }
      })
      assert.equal($cnErr('.builtin-localization-hint').length, 0)
    } finally {
      currentServer.id = origServerId
    }

    // 7) OverlayFailureBanner 渲染校验（与定位引导共存不冲突）
    const renderBanner = async (props) => {
      const app = createSSRApp({
        render: () => h(OverlayFailureBanner, props)
      })
      return load(await renderToString(app))
    }

    const $bannerWithHint = await renderBanner({
      stopReason: '检测到未适配的词缀补丁格式，无法识别词缀，已停止制作',
      stopErrorCode: 'AFFIX_PATCH_UNSUPPORTED',
      showBuiltinLocalizationHint: true,
      failureDetail: { configurationIssueId: 'currency.alteration', expected: '改造石', actual: '空' },
      isStopped: true
    })
    assert.equal($bannerWithHint('.failure-localization-hint').length, 1)
    assert.equal($bannerWithHint('.failure-localization-link').text().trim(), '前往游戏汉化')
    assert.match($bannerWithHint('.failure-reason').text(), /通货仓库页/)

    const $bannerWithoutHint = await renderBanner({
      stopReason: '通货不足，制作已停止',
      stopErrorCode: 'MISSING_CURRENCY',
      showBuiltinLocalizationHint: false,
      isStopped: true
    })
    assert.equal($bannerWithoutHint('.failure-localization-hint').length, 0)
  } finally {
    await server.close()
  }
})

test('源码契约校验：OverlayView/python IPC/MapMechanicRollerTab 完整透传且不侵入首页静态提醒', () => {
  const pythonIpc = readRepo('electron/modules/ipc/python.js')
  assert.match(pythonIpc, /ownLocalizationApplied:\s*readOwnLocalizationApplied\(\)/)

  const overlayView = readRepo('src/domains/overlay/OverlayView.vue')
  assert.match(overlayView, /stopErrorCode/)
  assert.match(overlayView, /ownLocalizationApplied/)
  assert.match(overlayView, /openOverlayMainRoute\?\.\('localization'\)/)
  const openLocFnMatch = overlayView.match(/async function handleOpenLocalization\(\)\s*\{[\s\S]*?\n\}/)
  assert.ok(openLocFnMatch, 'OverlayView 应定义 handleOpenLocalization')
  assert.doesNotMatch(openLocFnMatch[0], /stopReason\.value\s*=/)

  const mechanicTab = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.match(mechanicTab, /showAffixPatchLocalizationHint/)
  assert.match(mechanicTab, /router\.push\('\/localization'\)/)

  const dashboardView = readRepo('src/domains/dashboard/DashboardView.vue')
  assert.doesNotMatch(dashboardView, /BUILTIN_LOCALIZATION_HINT_TEXT|前往游戏汉化/)
})
