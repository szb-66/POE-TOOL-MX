import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { createPinia, setActivePinia } from 'pinia'
import { getServer, serverContext } from '../shared/serverMode.js'
import {
  PoeCnAuthService,
  isLoadUrlAbortedError,
  isMatchingServerCookieDomain,
  shouldValidateWebLoginNavigation
} from '../electron/modules/chaosRecipe/auth.js'
import { isPoeCnAllowedUrl, requestPoeCnJson } from '../electron/modules/chaosRecipe/http.js'

function createFakeSession(fetchImpl, initialCookies = []) {
  const state = {
    cookies: [...initialCookies],
    removed: [],
    cleared: 0,
    cacheCleared: 0
  }
  const cookies = new EventEmitter()
  cookies.get = async (filter = {}) => state.cookies.filter(c => !filter.name || c.name === filter.name)
  cookies.set = async (cookie) => { state.cookies.push(cookie) }
  cookies.remove = async (url, name) => {
    state.removed.push({ url, name })
    const host = new URL(url).hostname.toLowerCase()
    state.cookies = state.cookies.filter(c => !(c.name === name && String(c.domain || '').replace(/^\./, '').toLowerCase() === host))
  }
  return {
    state,
    fetch: fetchImpl,
    cookies,
    clearStorageData: async () => { state.cleared += 1 },
    clearCache: async () => { state.cacheCleared += 1 }
  }
}

class FakeLoginWindow extends EventEmitter {
  static instances = []

  constructor(options) {
    super()
    this.options = options
    this.destroyed = false
    this.closeCalls = 0
    this.focusCalls = 0
    this.currentUrl = ''
    this.webContents = new EventEmitter()
    this.webContents.setWindowOpenHandler = (handler) => { this.windowOpenHandler = handler }
    this.webContents.getURL = () => this.currentUrl
    FakeLoginWindow.instances.push(this)
  }

  removeMenu() {}
  show() {}
  focus() { this.focusCalls += 1 }
  async loadURL(url) { this.currentUrl = url }
  isDestroyed() { return this.destroyed }
  close() {
    if (this.destroyed) return
    this.closeCalls += 1
    this.destroyed = true
    this.emit('closed')
  }
}

const flushTimers = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' }
})

function memoryStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
    setItem: (key, value) => { map.set(String(key), String(value)) },
    removeItem: (key) => { map.delete(String(key)) },
    clear: () => { map.clear() }
  }
}

test('国际服 Cookie 域名与登录导航判定覆盖 .pathofexile.com 与官方登录路径', () => {
  const intl = getServer('international')
  const cn = getServer('cn')

  assert.equal(isMatchingServerCookieDomain('.pathofexile.com', intl), true)
  assert.equal(isMatchingServerCookieDomain('pathofexile.com', intl), true)
  assert.equal(isMatchingServerCookieDomain('www.pathofexile.com', intl), true)
  assert.equal(isMatchingServerCookieDomain('.www.pathofexile.com', intl), true)
  assert.equal(isMatchingServerCookieDomain('poe.game.qq.com', intl), false)
  assert.equal(isMatchingServerCookieDomain('pathofexile.com.evil.test', intl), false)
  assert.equal(isMatchingServerCookieDomain('.poe.game.qq.com', cn), true)
  assert.equal(isMatchingServerCookieDomain('.pathofexile.com', cn), false)

  assert.equal(shouldValidateWebLoginNavigation('https://www.pathofexile.com/login', intl), false)
  assert.equal(shouldValidateWebLoginNavigation('https://www.pathofexile.com/login/steam', intl), false)
  assert.equal(shouldValidateWebLoginNavigation('https://www.pathofexile.com/logout', intl), false)
  assert.equal(shouldValidateWebLoginNavigation('https://steamcommunity.com/openid/login', intl), false)
  assert.equal(shouldValidateWebLoginNavigation('https://www.pathofexile.com/', intl), true)
  assert.equal(shouldValidateWebLoginNavigation('https://www.pathofexile.com/my-account', intl), true)
  assert.equal(shouldValidateWebLoginNavigation('https://pathofexile.com/account/view-profile/Exile-1234', intl), true)

  assert.equal(isPoeCnAllowedUrl('https://www.pathofexile.com/login', intl), true)
  assert.equal(isPoeCnAllowedUrl('https://auth.pathofexile.com/oauth', intl), true)
  assert.equal(isPoeCnAllowedUrl('https://steamcommunity.com/openid/login', intl), true)
  assert.equal(isPoeCnAllowedUrl('https://login.steampowered.com/jwt/finalizelogin', intl), true)
  assert.equal(isPoeCnAllowedUrl('https://accounts.epicgames.com/authorize', intl), true)
  assert.equal(isPoeCnAllowedUrl('https://www.pathofexile.com.evil.test/', intl), false)
  assert.equal(isPoeCnAllowedUrl('https://poe.game.qq.com/login', intl), false)
})

test('国际服请求默认不覆写 User-Agent（与浏览器 cf_clearance 一致），国服保持原请求头', async () => {
  const captured = []
  const session = createFakeSession(async (url, options) => {
    captured.push({ url, headers: options.headers })
    return jsonResponse({ name: 'Exile#1234' })
  })

  await requestPoeCnJson(session, 'https://www.pathofexile.com/api/profile')
  await requestPoeCnJson(session, 'https://poe.game.qq.com/api/profile')

  assert.equal('User-Agent' in captured[0].headers, false)
  assert.match(captured[1].headers['User-Agent'], /exile-helper/i)
})

test('国际服写入 .pathofexile.com 根域 POESESSID 后自动验证、广播并只关闭一次登录窗口', async () => {
  FakeLoginWindow.instances.length = 0
  const intl = getServer('international')
  let profileCalls = 0
  const session = createFakeSession(async (url) => {
    assert.equal(url, 'https://www.pathofexile.com/api/profile')
    profileCalls += 1
    return jsonResponse({ uuid: 'u-1', name: 'Exile#1234' })
  })
  const auth = new PoeCnAuthService({
    session,
    server: intl,
    BrowserWindow: FakeLoginWindow,
    webLoginDebounceMs: 0
  })
  const broadcasts = []
  auth.subscribe((status) => broadcasts.push(status))

  const open1 = await auth.openWebLogin()
  const open2 = await auth.openWebLogin()
  assert.equal(open1.existing, false)
  assert.equal(open2.existing, true)
  assert.equal(FakeLoginWindow.instances.length, 1)
  const win = FakeLoginWindow.instances[0]
  assert.equal(win.focusCalls, 1)

  session.cookies.emit('changed', {}, {
    name: 'POESESSID',
    domain: '.pathofexile.com',
    value: 'intl-secret-token'
  }, 'explicit', false)
  await flushTimers()

  assert.equal(profileCalls, 1)
  assert.equal(win.closeCalls, 1)
  assert.deepEqual(auth.getStatus(), { authenticated: true, mode: 'web', accountName: 'Exile#1234' })
  assert.deepEqual(broadcasts, [{ authenticated: true, mode: 'web', accountName: 'Exile#1234' }])
  assert.equal(session.cookies.listenerCount('changed'), 0)
  assert.equal(win.webContents.listenerCount('did-navigate'), 0)
  assert.equal(win.webContents.listenerCount('did-finish-load'), 0)
})

test('国际服旧 POESESSID 复用场景：导航回 /my-account 且 in-flight 401 后自动重检并关窗', async () => {
  FakeLoginWindow.instances.length = 0
  const intl = getServer('international')
  let profileCalls = 0
  let releaseFirst
  const session = createFakeSession(async () => {
    profileCalls += 1
    if (profileCalls === 1) {
      await new Promise((resolve) => { releaseFirst = resolve })
      return new Response('<title>Log in - Path of Exile</title>', { status: 200 })
    }
    return jsonResponse({ name: 'SteamExile#8888' })
  })
  const auth = new PoeCnAuthService({
    session,
    server: intl,
    BrowserWindow: FakeLoginWindow,
    webLoginDebounceMs: 0
  })

  await auth.openWebLogin()
  const win = FakeLoginWindow.instances[0]

  // 1) 登录前先写入匿名/过期 Cookie，触发第 1 次验证（in-flight 中）
  session.cookies.emit('changed', {}, { name: 'POESESSID', domain: '.pathofexile.com' }, 'explicit', false)
  await flushTimers()
  assert.equal(profileCalls, 1)

  // 2) 第 1 次验证尚未结束时，Steam 登录回调跳转到站内 /my-account
  win.currentUrl = 'https://www.pathofexile.com/my-account'
  win.webContents.emit('did-navigate', {}, 'https://www.pathofexile.com/my-account')
  win.webContents.emit('did-finish-load')

  // 3) 释放第 1 次失败响应，应自动重检第 2 次并成功关闭窗口
  releaseFirst()
  await flushTimers(30)

  assert.equal(profileCalls, 2)
  assert.equal(win.closeCalls, 1)
  assert.equal(auth.getStatus().authenticated, true)
  assert.equal(auth.getStatus().accountName, 'SteamExile#8888')
  assert.equal(session.cookies.listenerCount('changed'), 0)
  assert.equal(win.webContents.listenerCount('did-navigate'), 0)
})

test('登录中途手动关闭窗口会彻底清理所有 Cookie 与导航监听且不误认证', async () => {
  FakeLoginWindow.instances.length = 0
  const intl = getServer('international')
  let profileCalls = 0
  const session = createFakeSession(async () => {
    profileCalls += 1
    return jsonResponse({ name: 'ShouldNotLogin' })
  })
  const auth = new PoeCnAuthService({
    session,
    server: intl,
    BrowserWindow: FakeLoginWindow,
    webLoginDebounceMs: 50
  })

  await auth.openWebLogin()
  const win = FakeLoginWindow.instances[0]
  assert.equal(session.cookies.listenerCount('changed'), 1)
  assert.equal(win.webContents.listenerCount('did-navigate'), 1)
  assert.equal(win.webContents.listenerCount('did-navigate-in-page'), 1)
  assert.equal(win.webContents.listenerCount('did-redirect-navigation'), 1)
  assert.equal(win.webContents.listenerCount('did-finish-load'), 1)

  win.close()
  await flushTimers(80)

  assert.equal(profileCalls, 0)
  assert.equal(auth.getStatus().authenticated, false)
  assert.equal(session.cookies.listenerCount('changed'), 0)
  assert.equal(win.webContents.listenerCount('did-navigate'), 0)
  assert.equal(win.webContents.listenerCount('did-finish-load'), 0)
})

test('国际服 setSessionToken 与 logout 会清理 .pathofexile.com 残留旧 POESESSID', async () => {
  const intl = getServer('international')
  const session = createFakeSession(
    async () => jsonResponse({ name: 'TokenExile#0001' }),
    [{ name: 'POESESSID', domain: '.pathofexile.com', path: '/', value: 'stale-old-cookie' }]
  )
  const auth = new PoeCnAuthService({ session, server: intl, BrowserWindow: FakeLoginWindow })

  await auth.setSessionToken('0123456789abcdef0123456789abcdef')
  assert.equal(session.state.removed.some(r => r.url === 'https://pathofexile.com/' && r.name === 'POESESSID'), true)
  assert.equal(auth.getStatus().authenticated, true)

  await auth.logout()
  assert.equal(session.state.cleared, 1)
  assert.equal(session.state.cookies.filter(c => c.name === 'POESESSID').length, 0)
})

test('前端国际服登录广播即时刷新 poeAccount、配置向导按钮文案为“完成”且不误触发悬停查价', async (t) => {
  const previousStorage = globalThis.localStorage
  const previousWindow = globalThis.window
  const storage = memoryStorage()
  globalThis.localStorage = storage

  let statusHandler = null
  let captureCalls = 0
  let listLeaguesCalls = 0
  globalThis.window = {
    navigator: { userAgent: '' },
    electronAPI: {
      getPoeCnAccountStatus: async () => ({ success: true, data: { authenticated: false, mode: null, accountName: '' } }),
      restorePoeCnAccount: async () => ({ success: true, data: { authenticated: false, mode: null, accountName: '' } }),
      openPoeCnAccountWebLogin: async () => ({ success: true, data: { opened: true, existing: false } }),
      listPoeCnAccountLeagues: async () => {
        listLeaguesCalls += 1
        return { success: true, data: [{ id: 'Keepers', name: 'Keepers' }, { id: 'Standard', name: 'Standard' }] }
      },
      setPoeCnAccountLeague: async (league) => ({ success: true, data: { league } }),
      onPoeCnAccountStatusChanged: (cb) => {
        statusHandler = cb
        return () => { statusHandler = null }
      },
      capturePriceCheckItem: async () => {
        captureCalls += 1
        return { success: false, error: { message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上' } }
      },
      updatePriceCheckRuntime: async () => ({ success: true, data: { enabled: true } })
    }
  }

  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  t.after(async () => {
    await server.close()
    globalThis.localStorage = previousStorage
    globalThis.window = previousWindow
  })

  const { currentServer } = await server.ssrLoadModule('/src/utils/serverContext.js')
  const { usePoeAccountStore } = await server.ssrLoadModule('/src/stores/poeAccount.js')
  const { usePriceCheckStore } = await server.ssrLoadModule('/src/stores/priceCheck.js')
  const { useFeatureModulesStore } = await server.ssrLoadModule('/src/stores/featureModules.js')
  const { useConfigurationGuideStore } = await server.ssrLoadModule('/src/domains/configurationGuide/configurationGuideStore.js')
  const { openConfigurationCorrectionGuide } = await server.ssrLoadModule('/src/domains/configurationGuide/configurationCorrection.js')
  const { collectPriceCheckConfigurationIssues } = await server.ssrLoadModule('/src/domains/configurationGuide/configurationIssues.js')

  Object.assign(currentServer, serverContext('international'))
  setActivePinia(createPinia())
  useFeatureModulesStore().enable('price-check')
  const account = usePoeAccountStore()
  const priceCheck = usePriceCheckStore()
  const guide = useConfigurationGuideStore()

  const dispose = account.listenStatus()
  t.after(() => dispose())

  priceCheck.settings.enabled = true
  const opened = await priceCheck.checkHoveredItem()
  assert.equal(opened.configurationRequired, true)
  assert.equal(guide.visible, true)
  assert.equal(guide.request.title, '完成查价配置')
  assert.equal(guide.request.closeOnly, true)
  assert.equal(guide.continueLabel, '完成')
  assert.match(guide.completeSubtitle, /完成/)

  // 模拟国际服登录窗口自动关闭后主进程广播登录成功
  statusHandler({ authenticated: true, mode: 'web', accountName: 'Exile#1234' })
  await flushTimers()
  assert.equal(account.status.authenticated, true)
  assert.equal(account.status.accountName, 'Exile#1234')
  assert.equal(listLeaguesCalls, 1)
  assert.equal(account.leagues.length, 2)

  // 模拟弹窗响应账号登录 + 赛季选择后点击「完成」
  guide.markIssueConfigured('account.poe-cn')
  assert.deepEqual(guide.issues.map(i => i.id), ['account.league'])
  await account.setLeague('Keepers')
  guide.markIssueConfigured('account.league')
  assert.equal(guide.remainingCount, 0)
  assert.equal(guide.canContinue, true)

  const finished = await guide.continueAction()
  assert.equal(finished.success, true)
  assert.equal(finished.completedOnly, true)
  assert.equal(guide.visible, false)
  assert.equal(captureCalls, 0)

  // 纠错弹窗（无自定义 execute）也使用“完成”按钮且仅关闭弹窗
  const correction = openConfigurationCorrectionGuide({
    moduleId: 'price-check',
    actionId: 'capture',
    title: '重新配置国际服查价',
    failure: { failureCode: 'SESSION_EXPIRED' },
    collect: () => collectPriceCheckConfigurationIssues({
      actionId: 'capture',
      authenticated: priceCheck.authenticated,
      league: priceCheck.league
    })
  })
  assert.equal(correction.configurationRequired, true)
  assert.equal(guide.continueLabel, '完成')
  guide.markIssueConfigured('account.poe-cn')
  const doneCorrection = await guide.continueAction()
  assert.equal(doneCorrection.success, true)
  assert.equal(guide.visible, false)
  assert.equal(captureCalls, 0)
})

test('全仓依赖鼠标悬停或游戏前景的配置弹窗均仅保存关闭且主按钮为“完成”', () => {
  const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

  const poeCnAccountIpc = read('electron/modules/ipc/poeCnAccount.js')
  assert.match(poeCnAccountIpc, /'poe-cn-account-complete-web'[\s\S]*expireOnSessionExpired:\s*false/)
  assert.match(poeCnAccountIpc, /!mainWindow\.webContents\?\.isDestroyed\?\.\(\)/)

  const priceCheck = read('src/stores/priceCheck.js')
  assert.doesNotMatch(priceCheck, /actionLabel:\s*'开始查价'/)
  assert.match(priceCheck, /continueLabel:\s*'完成'[\s\S]*closeOnly:\s*true/)

  const guideDialog = read('src/domains/configurationGuide/ConfigurationGuideDialog.vue')
  assert.match(guideDialog, /usePoeAccountStore/)
  assert.match(guideDialog, /markIssueConfigured\('account\.poe-cn'\)/)
  assert.match(guideDialog, /:sub-title="store\.completeSubtitle"/)

  const accountField = read('src/components/configuration/AccountLeagueConfigurationField.vue')
  assert.match(accountField, /notifyConfigured:\s*false/)

  for (const [file, forbiddenPattern] of [
    ['src/utils/combatService.js', /actionLabel:\s*'执行回城'/],
    ['src/utils/bagService.js', /actionLabel:\s*'开始入库'/],
    ['src/stores/stashPickup.js', /actionLabel:\s*'(?:运行预览|开始取件)'/],
    ['src/stores/junfeng.js', /actionLabel:\s*'(?:运行预览|开始拾取)'/],
    ['src/stores/chaosRecipe.js', /actionLabel:\s*'开始取件'/],
    ['src/utils/scriptService.js', /actionLabel:\s*'(?:开始制作|开始批量制作)'/],
    ['src/domains/dashboard/useDashboard.js', /actionLabel:\s*'(?:开始制作|开始洗练)'/]
  ]) {
    const src = read(file)
    assert.doesNotMatch(src, forbiddenPattern, `${file} 不应保留自动触发游戏内操作的按钮文案`)
    assert.match(src, /closeOnly:\s*true/, `${file} 应启用 closeOnly`)
  }
})

test('首页 openModuleCalibration 与 quickSession 校验复用查价快捷键，录入放行且清空即时回退', async (t) => {
  const previousStorage = globalThis.localStorage
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const storage = memoryStorage()
  let captureCalls = 0
  let registerCalls = 0
  let runtimeEnableCalls = 0

  globalThis.localStorage = storage
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    createElement: () => ({ style: {} })
  }
  globalThis.window = {
    navigator: { userAgent: '' },
    addEventListener() {},
    removeEventListener() {},
    electronAPI: {
      getPoeCnAccountStatus: async () => ({ success: true, data: { authenticated: true, mode: 'web', accountName: 'Exile#1234' } }),
      restorePoeCnAccount: async () => ({ success: true, data: { authenticated: true, mode: 'web', accountName: 'Exile#1234' } }),
      listPoeCnAccountLeagues: async () => ({ success: true, data: [{ id: 'Covens', name: 'Covens' }] }),
      setPoeCnAccountLeague: async (league) => ({ success: true, data: { league } }),
      onPoeCnAccountStatusChanged: () => () => {},
      onPoeCnAccountLeagueChanged: () => () => {},
      capturePriceCheckItem: async () => {
        captureCalls += 1
        return { success: false, error: { message: '不应在启用校准时触发悬停抓取' } }
      },
      updatePriceCheckRuntime: async (payload) => {
        if (payload?.enabled) runtimeEnableCalls += 1
        return { success: true, data: { enabled: Boolean(payload?.enabled) } }
      },
      registerGlobalShortcut: async () => {
        registerCalls += 1
        return { success: true }
      },
      unregisterGlobalShortcut: async () => ({ success: true }),
      getPriceCheckStatus: async () => ({ success: true, data: { enabled: false } }),
      getShortcutsStatus: async () => ({ success: true, data: {} }),
      getInterfaceDetectionStatus: async () => ({ success: true, data: {} }),
      getClientEventsStatus: async () => ({ success: true, data: {} }),
      onShortcutTriggered: () => () => {}
    }
  }

  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  t.after(async () => {
    await server.close()
    globalThis.localStorage = previousStorage
    globalThis.window = previousWindow
    globalThis.document = previousDocument
  })

  const { createSSRApp } = await import('vue')
  const { routerKey } = await import('vue-router')
  const { currentServer } = await server.ssrLoadModule('/src/utils/serverContext.js')
  const { usePoeAccountStore } = await server.ssrLoadModule('/src/stores/poeAccount.js')
  const { useSettingsStore } = await server.ssrLoadModule('/src/domains/settings/settingsStore.js')
  const { usePriceCheckStore } = await server.ssrLoadModule('/src/stores/priceCheck.js')
  const { useFeatureModulesStore } = await server.ssrLoadModule('/src/stores/featureModules.js')
  const { useQuickSessionStore } = await server.ssrLoadModule('/src/stores/quickSession.js')
  const { useConfigurationGuideStore } = await server.ssrLoadModule('/src/domains/configurationGuide/configurationGuideStore.js')
  const { useDashboard } = await server.ssrLoadModule('/src/domains/dashboard/useDashboard.js')

  Object.assign(currentServer, serverContext('international'))
  const pinia = createPinia()
  setActivePinia(pinia)
  const pushedRoutes = []
  const fakeRouter = {
    push: (target) => {
      pushedRoutes.push(target)
      return Promise.resolve()
    }
  }

  const app = createSSRApp({ template: '<div />' })
  app.use(pinia)
  app.provide(routerKey, fakeRouter)

  useFeatureModulesStore().enable('price-check')
  const account = usePoeAccountStore()
  const settings = useSettingsStore()
  const priceCheck = usePriceCheckStore()
  const quickSession = useQuickSessionStore()
  const guide = useConfigurationGuideStore()

  account.status.authenticated = true
  account.settings.league = 'Covens'
  settings.globalShortcuts.priceCheck = 'Ctrl+D'

  const dashboard = app.runWithContext(() => useDashboard())
  quickSession.setSelectedIds(['priceCheck'])

  // 1. 已配置账号、赛季与 Ctrl+D 时，一键开刷校验通过且 openModuleCalibration 不误弹校准窗
  const quickReportReady = await quickSession.startSession()
  assert.equal(quickReportReady.needsCalibration.length, 0)
  assert.deepEqual(quickReportReady.started.map(item => item.id), ['priceCheck'])
  assert.equal(priceCheck.settings.enabled, true)
  assert.equal(guide.visible, false)
  assert.equal(captureCalls, 0)

  // 重置启用态，测试 openModuleCalibration 在已就绪时直接跳转 /price-check 而不弹窗
  priceCheck.settings.enabled = false
  await dashboard.openModuleCalibration('priceCheck')
  assert.equal(guide.visible, false)
  assert.deepEqual(pushedRoutes, ['/price-check'])

  // 2. 缺失快捷键时，一键开刷正确报待校准，点击去校准弹出“完成查价配置”弹窗
  settings.globalShortcuts.priceCheck = ''
  const quickReportMissing = await quickSession.startSession()
  assert.equal(quickReportMissing.needsCalibration.length, 1)
  assert.equal(quickReportMissing.needsCalibration[0].id, 'priceCheck')
  assert.deepEqual(quickReportMissing.needsCalibration[0].issues.map(i => i.id), ['shortcut.price-check'])

  dashboard.openModuleCalibration('priceCheck')
  assert.equal(guide.visible, true)
  assert.equal(guide.request.title, '完成查价配置')
  assert.equal(guide.continueLabel, '配置完成并启用查价')
  assert.equal(guide.remainingCount, 1)
  assert.equal(guide.canContinue, false)
  assert.deepEqual(guide.issues.map(i => i.id), ['shortcut.price-check'])

  // 3. 录入快捷键后，remainingCount 立即归零、canContinue 变为 true
  settings.globalShortcuts.priceCheck = 'Ctrl+D'
  guide.markIssueConfigured('shortcut.price-check')
  assert.equal(guide.remainingCount, 0)
  assert.equal(guide.canContinue, true)

  // 4. 清空快捷键触发 refresh 后，进度与按钮禁用态即时回退
  settings.globalShortcuts.priceCheck = ''
  guide.refresh()
  assert.equal(guide.remainingCount, 1)
  assert.equal(guide.canContinue, false)
  assert.deepEqual(guide.issues.map(i => i.id), ['shortcut.price-check'])

  // 5. 重新录入后点击主按钮，仅启用查价并关闭弹窗，绝不自动触发悬停抓图
  settings.globalShortcuts.priceCheck = 'Ctrl+D'
  guide.markIssueConfigured('shortcut.price-check')
  assert.equal(guide.canContinue, true)
  const done = await guide.continueAction()
  assert.equal(done, true)
  assert.equal(guide.visible, false)
  assert.equal(priceCheck.settings.enabled, true)
  assert.ok(registerCalls >= 2)
  assert.ok(runtimeEnableCalls >= 2)
  assert.equal(captureCalls, 0)

  // 6. 静态契约：提示语中性化 + 清空快捷键触发 refresh + 弹窗监听 @refresh
  const editorSrc = readFileSync(new URL('../src/domains/configurationGuide/ConfigurationIssueEditor.vue', import.meta.url), 'utf8')
  const dialogSrc = readFileSync(new URL('../src/domains/configurationGuide/ConfigurationGuideDialog.vue', import.meta.url), 'utf8')
  const dashboardSrc = readFileSync(new URL('../src/domains/dashboard/useDashboard.js', import.meta.url), 'utf8')
  assert.match(editorSrc, /录入后点击底部按钮即可完成/)
  assert.match(editorSrc, /defineEmits\(\['configured',\s*'refresh'\]\)/)
  assert.match(editorSrc, /emit\('refresh'\)/)
  assert.match(dialogSrc, /@refresh="store\.refresh"/)
  assert.match(dashboardSrc, /priceCheckStore\.collectConfiguration\(CONFIGURATION_ACTIONS\.enable\)/)
  assert.doesNotMatch(dashboardSrc, /完成查价账号与赛季配置/)
})

test('首页一键收工：悬停查价正常关闭不误报失败，已关闭状态幂等跳过，真实异常与部分失败准确回报', async (t) => {
  const previousStorage = globalThis.localStorage
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const storage = memoryStorage()
  let unregisterCalls = 0
  let runtimeDisableCalls = 0
  let failDisableRuntime = false
  let failMapTrackerStop = false

  globalThis.localStorage = storage
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    createElement: () => ({ style: {} })
  }
  globalThis.window = {
    navigator: { userAgent: '' },
    addEventListener() {},
    removeEventListener() {},
    electronAPI: {
      getPoeCnAccountStatus: async () => ({ success: true, data: { authenticated: true, mode: 'web', accountName: 'Exile#1234' } }),
      restorePoeCnAccount: async () => ({ success: true, data: { authenticated: true, mode: 'web', accountName: 'Exile#1234' } }),
      listPoeCnAccountLeagues: async () => ({ success: true, data: [{ id: 'Covens', name: 'Covens' }] }),
      setPoeCnAccountLeague: async (league) => ({ success: true, data: { league } }),
      onPoeCnAccountStatusChanged: () => () => {},
      onPoeCnAccountLeagueChanged: () => () => {},
      updatePriceCheckRuntime: async (payload) => {
        if (payload?.enabled === false) {
          runtimeDisableCalls += 1
          if (failDisableRuntime) {
            return { success: false, error: { code: 'IPC_ERROR', message: '关闭查价运行时失败' } }
          }
        }
        return { success: true, data: { enabled: Boolean(payload?.enabled) } }
      },
      registerGlobalShortcut: async () => ({ success: true }),
      unregisterGlobalShortcut: async () => {
        unregisterCalls += 1
        return { success: true }
      },
      getPriceCheckStatus: async () => ({ success: true, data: { enabled: false } }),
      getShortcutsStatus: async () => ({ success: true, data: {} }),
      getInterfaceDetectionStatus: async () => ({ success: true, data: {} }),
      getClientEventsStatus: async () => ({ success: true, data: { enabled: true, state: 'started', logPath: 'C:/poe/Client.txt' } }),
      updateMapTrackerSettings: async (patch) => {
        if (patch?.enabled === false && failMapTrackerStop) {
          return { success: false, error: { message: '地图追踪关闭失败' } }
        }
        return {
          success: true,
          data: {
            settings: { enabled: Boolean(patch?.enabled), enhancements: { loot: true }, overlay: { enabled: false }, valuation: { league: 'Covens', displayUnit: 'divine', overrides: {}, excludedKeys: [] } },
            activeRun: null,
            priceStatus: { available: true },
            summary: {},
            errors: []
          }
        }
      },
      onShortcutTriggered: () => () => {}
    }
  }

  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  t.after(async () => {
    await server.close()
    globalThis.localStorage = previousStorage
    globalThis.window = previousWindow
    globalThis.document = previousDocument
  })

  const { createSSRApp } = await import('vue')
  const { routerKey } = await import('vue-router')
  const { currentServer } = await server.ssrLoadModule('/src/utils/serverContext.js')
  const { usePoeAccountStore } = await server.ssrLoadModule('/src/stores/poeAccount.js')
  const { useSettingsStore } = await server.ssrLoadModule('/src/domains/settings/settingsStore.js')
  const { usePriceCheckStore } = await server.ssrLoadModule('/src/stores/priceCheck.js')
  const { useMapTrackerStore } = await server.ssrLoadModule('/src/stores/mapTracker.js')
  const { useFeatureModulesStore } = await server.ssrLoadModule('/src/stores/featureModules.js')
  const { useQuickSessionStore } = await server.ssrLoadModule('/src/stores/quickSession.js')
  const { useDashboard } = await server.ssrLoadModule('/src/domains/dashboard/useDashboard.js')

  Object.assign(currentServer, serverContext('cn'))
  const pinia = createPinia()
  setActivePinia(pinia)
  const app = createSSRApp({ template: '<div />' })
  app.use(pinia)
  app.provide(routerKey, { push: () => Promise.resolve() })

  const featureModules = useFeatureModulesStore()
  featureModules.enable('price-check')
  featureModules.enable('map-tracker')
  const account = usePoeAccountStore()
  const settings = useSettingsStore()
  const priceCheck = usePriceCheckStore()
  const mapTracker = useMapTrackerStore()
  const quickSession = useQuickSessionStore()

  account.status.authenticated = true
  account.settings.league = 'Covens'
  settings.globalShortcuts.priceCheck = 'Ctrl+D'

  app.runWithContext(() => useDashboard())
  quickSession.setSelectedIds(['mapTracker', 'priceCheck'])

  // 1. 正常开启后一键收工：悬停查价与地图追踪均应成功收工，不再误报「部分收工失败：悬停查价」
  const startReport = await quickSession.startSession()
  assert.deepEqual(startReport.started.map(item => item.id), ['mapTracker', 'priceCheck'])
  assert.equal(startReport.failed.length, 0)
  assert.equal(priceCheck.settings.enabled, true)
  assert.equal(mapTracker.enabled, true)

  const stopReport = await quickSession.stopSession()
  assert.deepEqual(stopReport.stopped.map(item => item.id), ['mapTracker', 'priceCheck'])
  assert.deepEqual(stopReport.failed, [])
  assert.equal(priceCheck.settings.enabled, false)
  assert.equal(mapTracker.enabled, false)
  assert.equal(quickSession.hasRunning, false)
  assert.equal(unregisterCalls, 1)
  assert.equal(runtimeDisableCalls, 1)

  // 2. 已关闭状态下再次幂等一键收工：直接跳过，无失败项，不重复注销
  const idempotentReport = await quickSession.stopSession()
  assert.deepEqual(idempotentReport.stopped, [])
  assert.deepEqual(idempotentReport.failed, [])
  assert.equal(unregisterCalls, 1)
  assert.equal(runtimeDisableCalls, 1)

  // 3. 部分模块失败：地图追踪停止失败时，悬停查价仍正常收工且仅地图追踪记入 failed
  await quickSession.startSession()
  failMapTrackerStop = true
  const partialReport = await quickSession.stopSession()
  assert.deepEqual(partialReport.stopped.map(item => item.id), ['priceCheck'])
  assert.deepEqual(partialReport.failed.map(item => item.id), ['mapTracker'])
  assert.match(partialReport.failed[0].error, /地图追踪关闭失败/)
  assert.equal(priceCheck.settings.enabled, false)

  // 4. 悬停查价真实关闭异常时，仍准确记入 failed 而不被吞掉
  failMapTrackerStop = false
  await quickSession.startSession()
  failDisableRuntime = true
  const priceFailReport = await quickSession.stopSession()
  assert.deepEqual(priceFailReport.stopped.map(item => item.id), ['mapTracker'])
  assert.deepEqual(priceFailReport.failed.map(item => item.id), ['priceCheck'])
  assert.match(priceFailReport.failed[0].error, /关闭查价运行时失败/)
})

test('openWebLogin 正确吞并 302/SSO 重定向或早关窗引发的 ERR_ABORTED (-3)，且不误吞真实连接/DNS 失败', async () => {
  // 1) isLoadUrlAbortedError 边界判定
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error("ERR_ABORTED (-3) loading 'https://poe.game.qq.com/login'"), { code: 'ERR_ABORTED', errno: -3 })), true)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error('load aborted'), { errno: -3 })), true)
  assert.equal(isLoadUrlAbortedError(new Error("ERR_ABORTED (-3) loading 'https://poe.game.qq.com/login'")), true)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error("ERR_NAME_NOT_RESOLVED (-105) loading 'https://poe.game.qq.com/login'"), { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 })), false)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error("ERR_CONNECTION_REFUSED (-102) loading 'https://poe.game.qq.com/login'"), { code: 'ERR_CONNECTION_REFUSED', errno: -102 })), false)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error("ERR_CONNECTION_TIMED_OUT (-118) loading 'https://poe.game.qq.com/login'"), { code: 'ERR_CONNECTION_TIMED_OUT', errno: -118 })), false)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error("ERR_CONNECTION_ABORTED (-103) loading 'https://poe.game.qq.com/login'"), { code: 'ERR_CONNECTION_ABORTED', errno: -103 })), false)
  assert.equal(isLoadUrlAbortedError(Object.assign(new Error('socket aborted'), { code: 'ECONNABORTED' })), false)
  assert.equal(isLoadUrlAbortedError(null), false)

  // 2) 302/SSO 重定向引发 ERR_ABORTED (-3)：不弹错、不关窗，且后续 Cookie 登录验证仍可正常完成
  FakeLoginWindow.instances.length = 0
  class RedirectAbortWindow extends FakeLoginWindow {
    async loadURL(url) {
      this.currentUrl = url
      throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { code: 'ERR_ABORTED', errno: -3 })
    }
  }
  let profileCalls = 0
  const session = createFakeSession(async () => {
    profileCalls += 1
    return jsonResponse({ profile: { name: '国服重定向流放者' } })
  })
  const auth = new PoeCnAuthService({
    session,
    server: getServer('cn'),
    BrowserWindow: RedirectAbortWindow,
    webLoginDebounceMs: 0
  })

  const openRes = await auth.openWebLogin()
  assert.deepEqual(openRes, { opened: true, existing: false, aborted: true })
  const win = FakeLoginWindow.instances[0]
  assert.equal(win.isDestroyed(), false)
  assert.equal(win.closeCalls, 0)
  assert.equal(session.cookies.listenerCount('changed'), 1)

  // 后续重定向页面完成登录写入 POESESSID -> 仍能自动校验登录成功并关窗
  session.cookies.emit('changed', {}, {
    name: 'POESESSID',
    domain: '.poe.game.qq.com',
    value: 'cn-login-token'
  }, 'explicit', false)
  await flushTimers()
  assert.equal(profileCalls, 1)
  assert.equal(win.closeCalls, 1)
  assert.deepEqual(auth.getStatus(), { authenticated: true, mode: 'web', accountName: '国服重定向流放者' })
  assert.equal(session.cookies.listenerCount('changed'), 0)

  // 3) 用户在 loadURL 完成前手动关闭窗口导致 ERR_ABORTED (-3)：返回 opened=false 且不抛错不泄漏监听
  FakeLoginWindow.instances.length = 0
  class EarlyCloseWindow extends FakeLoginWindow {
    async loadURL(url) {
      this.currentUrl = url
      this.close()
      throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { code: 'ERR_ABORTED', errno: -3 })
    }
  }
  const earlyCloseSession = createFakeSession(async () => jsonResponse({ profile: { name: 'NeverUsed' } }))
  const earlyCloseAuth = new PoeCnAuthService({
    session: earlyCloseSession,
    server: getServer('cn'),
    BrowserWindow: EarlyCloseWindow,
    webLoginDebounceMs: 0
  })
  const earlyCloseRes = await earlyCloseAuth.openWebLogin()
  assert.deepEqual(earlyCloseRes, { opened: false, existing: false, aborted: true })
  assert.equal(FakeLoginWindow.instances[0].closeCalls, 1)
  assert.equal(earlyCloseSession.cookies.listenerCount('changed'), 0)

  // 4) 真实 DNS / 连接失败（非 ERR_ABORTED）：必须关闭窗口并继续抛出错误，绝不误吞
  FakeLoginWindow.instances.length = 0
  class DnsFailWindow extends FakeLoginWindow {
    async loadURL(url) {
      this.currentUrl = url
      throw Object.assign(new Error(`ERR_NAME_NOT_RESOLVED (-105) loading '${url}'`), { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 })
    }
  }
  const dnsFailAuth = new PoeCnAuthService({
    session: createFakeSession(async () => jsonResponse({})),
    server: getServer('cn'),
    BrowserWindow: DnsFailWindow,
    webLoginDebounceMs: 0
  })
  await assert.rejects(
    () => dnsFailAuth.openWebLogin(),
    (err) => err?.code === 'ERR_NAME_NOT_RESOLVED' && /ERR_NAME_NOT_RESOLVED/.test(err.message)
  )
  assert.equal(FakeLoginWindow.instances[0].isDestroyed(), true)
  assert.equal(FakeLoginWindow.instances[0].closeCalls, 1)
})
