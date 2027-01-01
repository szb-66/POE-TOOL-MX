import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'
import { fileURLToPath } from 'node:url'
import {
  REQUIRED_ENGINE_EXPORTS,
  loadSandboxedAnalysisEngine
} from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { applyGameTextPresentation } from '../electron/modules/priceCheck/gameText.js'
import { createApproximateStatIndex } from '../electron/modules/localization/approximateStat.js'
import { capturePoeItemText, isClipboardCaptureSentinel } from '../electron/modules/priceCheck/clipboardCapture.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { PriceCheckService, extractQuickItemPreview } from '../electron/modules/priceCheck/service.js'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { getPriceCheckOverlayBounds } from '../electron/modules/priceCheck/overlayPosition.js'
import { PriceCheckOverlaySizeController } from '../electron/modules/priceCheck/overlaySize.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'

const readRepoFile = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function createOverlayTestHarness() {
  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 480, height: options.height ?? 640 }
      this.visible = Boolean(options.show ?? false)
      this.opacity = options.opacity ?? 1
      this.focusable = options.focusable ?? true
      this.destroyed = false
      this.crashed = false
      this.calls = []
      this.throttlingCalls = []
      this.ignoreMouseCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        sent: [],
        send: (...args) => this.webContents.sent.push(args),
        isLoadingMainFrame: () => false,
        isDestroyed: () => this.destroyed,
        isCrashed: () => this.crashed,
        setBackgroundThrottling: (value) => {
          this.throttlingCalls.push(value)
          this.calls.push(['throttling', value])
        }
      })
      instances.push(this)
    }
    setTitle() {}
    setAlwaysOnTop(...args) { this.calls.push(['alwaysOnTop', ...args]) }
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]); this.calls.push(['ignoreMouse', ignore, opts]) }
    setFocusable(value) { this.focusable = value; this.calls.push(['focusable', value]) }
    setOpacity(value) { this.opacity = value; this.calls.push(['opacity', value]) }
    setMinimumSize() {}
    setMaximumSize() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true; this.calls.push(['showInactive']) }
    hide() { this.visible = false; this.calls.push(['hide']); this.emit('hide') }
    focus() { this.calls.push(['focus']) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    destroy() {
      if (this.destroyed) return
      this.destroyed = true
      this.visible = false
      this.calls.push(['destroy'])
      this.emit('closed')
    }
  }

  const overlaySource = readRepoFile('electron/modules/priceCheck/overlay.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getCursorScreenPoint: () => ({ x: 400, y: 400 }),
      getDisplayNearestPoint: () => display
    },
    path,
    process: { ...process, env: {} },
    setTimeout,
    clearTimeout,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    structuredClone,
    createLoadAwarePublisher,
    PriceCheckOverlayPresentation,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    getPriceCheckOverlayBounds,
    cursorInsideBounds: () => false,
    hasLeftPriceCheckIntent: () => false,
    loadPriceCheckOverlaySize: () => null,
    savePriceCheckOverlaySize: () => {},
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle
  })
  return { manager: new Manager({ renderTimeoutMs: 1500 }), instances }
}

test('sandbox: 沙箱对象回传自动解包为内部原始引用（零跨 VM 穿壳）且保留超时隔离', () => {
  const stubs = REQUIRED_ENGINE_EXPORTS.map((name) => `${name}: () => null`).join(',\n')
  const code = `
    let originalResolver = null;
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      createLocalizationDictionary: () => {
        originalResolver = {
          localize(v) { return 'ok:' + v },
          hang() { while (true) {} }
        };
        return originalResolver;
      },
      applyGameTextPresentation: (_model, opts) => ({
        sameRef: opts.resolver === originalResolver,
        sameFnRef: opts.fn === originalResolver.localize,
        val: opts.resolver.localize('chaos')
      })
    };
  `
  const engine = loadSandboxedAnalysisEngine({ code, timeoutMs: 80, heavyTimeoutMs: 300 })
  const resolver = engine.createLocalizationDictionary([])
  const result = engine.applyGameTextPresentation({}, { resolver, fn: resolver.localize })
  assert.equal(result.sameRef, true, '沙箱产出的对象回传沙箱函数时必须解包回内部原始对象')
  assert.equal(result.sameFnRef, true, '沙箱产出的函数回传沙箱函数时必须解包回内部原始函数')
  assert.equal(result.val, 'ok:chaos')

  // 直接从宿主调用成员方法仍受常规 timeoutMs 保护
  assert.throws(
    () => resolver.hang(),
    (error) => error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
  )
})

test('gameText: includeAllCurrencies=false 瘦身快照且按需缓存避免重复遍历千条通货', async () => {
  let localizeCalls = 0
  const resolver = {
    localize(value, { locale } = {}) {
      localizeCalls += 1
      if (locale === 'cn' && value === 'Chaos Orb') return '混沌石'
      if (locale === 'cn' && value === 'Divine Orb') return '神圣石'
      if (locale === 'cn' && value === 'Fracturing Orb') return '分裂宝珠'
      return value
    }
  }
  const currencyLabels = { chaos: 'Chaos Orb', divine: 'Divine Orb', fracturing: 'Fracturing Orb' }
  for (let i = 0; i < 1200; i += 1) {
    currencyLabels[`mock_${i}`] = `Mock Currency ${i}`
  }
  const catalog = { currencyLabels }
  const source = '物品类别: 戒指\n稀 有 度: 稀有\n测试 之环\n紫晶戒指\n--------\n物品等级: 85'

  // 1. includeAllCurrencies=false 只翻译常用通货，不塞入 1,200 条冷门通货
  const slimModel = { item: { name: 'Test', baseType: 'Amethyst Ring', category: '戒指', rarity: '稀有' }, identity: { type: 'Amethyst Ring' }, stats: [] }
  applyGameTextPresentation(slimModel, { source, resolver, catalog, includeAllCurrencies: false })
  const callsAfterSlim = localizeCalls
  assert.ok(Object.keys(slimModel.presentation.texts).length < 300, '精简展示映射不应包含全量 1,200 条通货')
  assert.equal(slimModel.presentation.texts['Chaos Orb'], '混沌石')
  assert.equal(slimModel.presentation.texts['Mock Currency 999'], undefined)
  assert.ok(callsAfterSlim < 150, `首次精简调用次数应远低于千次（实际 ${callsAfterSlim}）`)

  // 2. 第二次调用命中 terms 缓存，调用数极少
  const slimModel2 = { item: { name: 'Test', baseType: 'Amethyst Ring', category: '戒指', rarity: '稀有' }, identity: { type: 'Amethyst Ring' }, stats: [] }
  applyGameTextPresentation(slimModel2, { source, resolver, catalog, includeAllCurrencies: false })
  const secondDelta = localizeCalls - callsAfterSlim
  assert.ok(secondDelta < 40, `命中缓存后第二次调用应极少触发 localize（实际 ${secondDelta}）`)

  // 3. PriceCheckService.createResult 按需翻译冷门挂单通货并缓存
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })
  const entries = [
    { kind: 'dat', table: 'baseitemtypes', id: 'c1', field: 'Name', en: 'Fracturing Orb', cn: '分裂宝珠', tw: '破裂玉', sourceHash: createHash('sha256').update('Fracturing Orb').digest('hex') },
    { kind: 'dat', table: 'baseitemtypes', id: 'c2', field: 'Name', en: 'Chaos Orb', cn: '混沌石', tw: '混沌石', sourceHash: createHash('sha256').update('Chaos Orb').digest('hex') }
  ]
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalog: { items: [], stats: [], currencyLabels },
    catalogStatus: { ready: true },
    analysisRules: { call: (name, ...args) => sandboxed[name](...args) },
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'rev-1'
  })
  service.localizationResolver = service.callRule('createLocalizationDictionary', entries)
  const model = { item: {}, identity: {}, presentation: { language: 'cn', texts: {} } }
  const result = service.createResult('q1', 1, [{
    id: 'l1',
    listing: {
      indexed: '2026-12-20T00:00:00Z',
      account: { name: 'seller1', online: true },
      price: { amount: 5, currency: 'fracturing', type: '~price' }
    }
  }], 'Standard', model)
  assert.equal(result.listings[0].currencyLabel, 'Fracturing Orb')
  assert.equal(model.presentation.texts['Fracturing Orb'], '分裂宝珠', '结果中出现的冷门通货必须按需补齐翻译')
})

test('approximateStat: 2-gram 倒排剪枝在大词库下亚毫秒/数毫秒级完成且支持超时预算保护', () => {
  const entries = [
    {
      kind: 'stat', table: 'stat_descriptions', id: 'rampage_immunity',
      en: 'Gain Immunity to Physical Damage for {0} seconds on Rampage',
      cn: '暴走状态时免疫物理伤害 {0} 秒',
      sourceHash: 'h1'
    }
  ]
  // 构造 6,000 条不同结构的中文词缀模板模拟真实国际服大体量词库
  const topics = ['火焰', '冰霜', '闪电', '混沌', '物理', '护甲', '闪避', '护盾', '生命', '魔力', '暴击', '攻速', '施法', '召唤', '图腾', '陷阱', '地雷', '光环', '诅咒', '药剂']
  const actions = ['击中敌人时附加', '击败敌人后获得', '移动期间额外提高', '格挡成功时回复', '使用位移技能后增加', '受到持续伤害时降低', '满血状态下提升', '低魔状态下获得', '触发暴击后延长', '激活护体时增强']
  const suffixes = ['点基础数值效果', '倍穿透抗性上限', '层充能持续时间', '码影响范围半径', '次额外连锁弹射', '秒冷却回复速度', '点最大护盾回复', '层狂怒球获取几率', '点护甲额外减伤', '秒元素异常免疫']
  for (let i = 0; i < 6000; i += 1) {
    const t1 = topics[i % topics.length]
    const t2 = topics[Math.floor(i / topics.length) % topics.length]
    const act = actions[Math.floor(i / 400) % actions.length]
    const suf = suffixes[i % suffixes.length]
    entries.push({
      kind: 'stat',
      table: 'stat_descriptions',
      id: `synth_${i}`,
      en: `Synthetic stat ${i} grants {0} bonus`,
      cn: `${t1}${t2}${act} {0} ${suf}`,
      sourceHash: `hs_${i}`
    })
  }
  const index = createApproximateStatIndex({
    entries,
    simplify: (v) => v.replace('狀態', '状态').replace('時', '时').replace('傷害', '伤害'),
    template: (v) => /\{\d/.test(v) ? { tokens: [{ key: 0 }] } : null
  })
  assert.ok(index.size >= 6000)

  // 1. 准确命中原有近似词缀
  const hitStart = performance.now()
  const hit = index.match('暴怒狀態時免疫物理傷害 1.5 秒')
  const hitMs = performance.now() - hitStart
  assert.equal(hit.candidates.length, 1)
  assert.equal(hit.candidates[0].entry.id, 'rampage_immunity')
  assert.ok(hitMs < 40, `近似命中耗时应极快（实测 ${hitMs.toFixed(2)}ms）`)

  // 2. 未命中长词缀经 2-gram 预筛快速剪枝，不再百毫秒卡顿
  const missStart = performance.now()
  const miss = index.match('这是一条全新赛季中完全不存在于词库里的复杂传奇特效描述 25 效果')
  const missMs = performance.now() - missStart
  assert.deepEqual(miss.candidates, [])
  assert.ok(missMs < 30, `6,000 条模板未命中扫描耗时应 < 30ms（实测 ${missMs.toFixed(2)}ms）`)

  // 3. 超时预算保护：已过期的 deadline 立刻安全退出
  const expired = index.match('暴怒狀態時免疫物理傷害 1.5 秒', { deadline: Date.now() - 1 })
  assert.deepEqual(expired.candidates, [])
  assert.equal(expired.timedOut, true)
})

test('overlay: create 等待渲染握手绝不揭幕空窗，关闭与 prepareForRecapture 均推干净 idle 重置帧且永不启用背景节流', async (t) => {
  const { manager, instances } = createOverlayTestHarness()
  manager.prepare()
  const win = instances[0]
  win.emit('ready-to-show')
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(manager.ready, true)
  // 模拟 Vue 挂载完成回执
  manager.markRendered(win.webContents, null)
  assert.equal(manager.rendererMounted, true)

  // 1. 即使传入 immediateReveal=true，create() 也必须等待渲染层匹配 displayGeneration 的握手回执，绝不提前亮出 idle 黑屏或旧 DOM
  manager.create({ status: 'parsing', shortcut: 'Ctrl+D', preview: { title: '猎首', subtitle: '皮革腰带' } }, { reposition: true, immediateReveal: true })
  assert.equal(win.isVisible(), false, '未收到渲染层当前代际握手前不得同步揭幕窗口')
  assert.equal(manager.presentation.isInteractive(), false)

  // 2. 渲染回执到达后立即显示并升级交互态
  assert.equal(manager.markRendered(win.webContents, manager.displayGeneration), true)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.equal(manager.focusSession.round.shown, true)

  // 3. 关闭时立即停泊并向渲染进程发送干净 idle 重置帧，绝不切回 backgroundThrottling=true
  win.webContents.sent.length = 0
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
  assert.equal(win.isVisible(), false)
  const resetCall = win.webContents.sent.find(([channel, snap]) => channel === 'price-check-overlay-state' && snap?.status === 'idle')
  assert.ok(resetCall, 'close() 应推送干净 idle 重置帧以清除上一件装备残影')
  assert.equal(resetCall[2]?.generation, null)
  assert.equal(resetCall[2]?.reset, true)
  assert.equal(win.throttlingCalls.includes(true), false, '查价浮窗绝不再切回 setBackgroundThrottling(true)')
  for (const [, opts] of win.ignoreMouseCalls) {
    assert.notEqual(opts?.forward, true)
  }

  // 4. SSR 验证 PriceCheckOverlayView 渲染 parsing 骨架无动画、idle 态清空 DOM
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())
  const { default: PriceCheckOverlayView } = await vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')

  const renderState = async (previewState) => {
    const app = createSSRApp(PriceCheckOverlayView, { previewMode: true, previewState }).use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  const parsingDom = await renderState({
    status: 'parsing',
    shortcut: 'Ctrl+D',
    preview: { title: '猎首', subtitle: '皮革腰带' },
    dictionaryWarming: true
  })
  assert.equal(parsingDom('.parsing-title').text().trim(), '猎首')
  assert.equal(parsingDom('.parsing-subtitle').text().trim(), '皮革腰带')
  assert.match(parsingDom('.parsing-status').text(), /正在加载汉化词库并识别物品/)
  assert.equal(parsingDom('.action-row button:disabled').length, 3)
  assert.equal(parsingDom('.state-filter-panel').length, 1)

  const idleDom = await renderState({ status: 'idle', shortcut: 'Ctrl+D' })
  assert.equal(idleDom('main.content').length, 0, 'idle 重置态应彻底清空主内容 DOM 避免残影')
})

test('overlay+service: prepareForRecapture 彻底清空旧物品快照与 DOM，阻断后台重推与 retryLastCapture 串台，且焦点恢复失败直接归因 GAME_NOT_FOREGROUND', async () => {
  const { manager, instances } = createOverlayTestHarness()
  const { catalog, status } = await loadTradeCatalog()
  let restoreResult = true
  let restoreDelayMs = 0
  let restoreCalls = 0
  manager.restoreGameFocus = async () => {
    restoreCalls += 1
    if (restoreDelayMs > 0) await new Promise((r) => setTimeout(r, restoreDelayMs))
    return restoreResult
  }

  let captureCalls = 0
  let nextClip = '物品类别: 项链\n稀 有 度: 传奇\n信念之砧\n琥珀护身符\n--------\n物品等级: 84'
  let now = 10_000
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Tester' }) },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      async search() { return { id: 'q_anvil', total: 0, result: [] } },
      async fetch() { return { result: [] } }
    },
    catalog,
    catalogStatus: status,
    now: () => now,
    overlay: manager,
    captureClipboard: async () => {
      captureCalls += 1
      return nextClip
    }
  })
  service.updateRuntime({ enabled: true, league: 'S31赛季', shortcut: 'Ctrl+D', queryImmediately: false })

  const win = instances[0]
  win.emit('ready-to-show')
  await new Promise((r) => setTimeout(r, 25))
  manager.markRendered(win.webContents, null)

  // 1. 先查「信念之砧」并完成渲染进入交互态
  const first = service.triggerHotkeyCapture()
  await first.promise
  assert.equal(manager.getState()?.model?.identity?.name, '信念之砧')
  assert.equal(manager.markRendered(win.webContents, manager.displayGeneration), true)
  assert.equal(manager.presentation.isInteractive(), true)
  assert.equal(win.isVisible(), true)

  // 2. prepareForRecapture 必须清空 this.snapshot、递增 snapshotVersion 并立即向渲染层推送 reset idle 帧
  const versionBefore = manager.snapshotVersion
  win.webContents.sent.length = 0
  const recaptureInfo = manager.prepareForRecapture()
  assert.equal(recaptureInfo.wasInteractive, true)
  assert.equal(win.isVisible(), false)
  assert.equal(manager.getState(), null, 'prepareForRecapture 后 overlay.getState() 必须立即为 null')
  assert.equal(manager.snapshotVersion, versionBefore + 1)
  const resetFrame = win.webContents.sent.find(([ch, snap, meta]) => (
    ch === 'price-check-overlay-state' && snap?.status === 'idle' && meta?.reset === true && meta?.generation === null
  ))
  assert.ok(resetFrame, 'prepareForRecapture 必须向渲染层发送 reset idle 帧清空旧 DOM')

  // 3. 捕获窗口期内后台 updateOverlay({ dcRate }) 绝不再把「信念之砧」重推给渲染层
  win.webContents.sent.length = 0
  service.updateOverlay({ dcRate: { valid: true, value: 210, source: 'cn-price-db' } })
  assert.equal(win.webContents.sent.length, 0, 'prepareForRecapture 清空快照后，后台局部 updateOverlay 不得重推旧物品')

  // 4. 清除 service.latest 后调用 retryLastCapture() 不得从 overlay.getState() 捞回「信念之砧」重查
  service.latest = null
  service.lastItemText = ''
  const retryOutcome = await service.retryLastCapture({ league: 'S31赛季' })
  assert.equal(retryOutcome?.closed, true, '无有效新物品时 retryLastCapture 应安全关闭而非捞回旧物品')

  // 5. 再次打开「信念之砧」进入交互态，随后焦点恢复超时/失败 -> 必须按 GAME_NOT_FOREGROUND 明确归因，绝不盲发 Ctrl+C
  now += 1000
  const second = service.triggerHotkeyCapture()
  await second.promise
  manager.markRendered(win.webContents, manager.displayGeneration)
  assert.equal(manager.presentation.isInteractive(), true)

  restoreResult = false
  const capturesBeforeFailedFocus = captureCalls
  now += 1000
  const third = service.triggerHotkeyCapture()
  await third.promise
  assert.equal(captureCalls, capturesBeforeFailedFocus, '焦点恢复明确失败时严禁盲发 Ctrl+C')
  assert.equal(manager.getState()?.status, 'error')
  assert.equal(manager.getState()?.error?.code, CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND)
  assert.equal(manager.getState()?.error?.details?.foregroundStage, 'focus_restore')

  // 6. 焦点恢复耗时 320ms（超过旧 250ms 阈值但在新 700ms 放宽范围内）且成功 -> 等待短稳态间隔后正常捕获「点金石」
  manager.markRendered(win.webContents, manager.displayGeneration)
  restoreResult = true
  restoreDelayMs = 320
  nextClip = '物品类别: 可堆叠通货\n稀 有 度: 通货\n点金石\n--------\n堆叠数量: 12/20'
  now += 1000
  const t0 = Date.now()
  const fourth = service.triggerHotkeyCapture()
  await fourth.promise
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= 340, `焦点恢复(320ms) + 稳态等待(30ms) 应完整生效（实测 ${elapsed}ms）`)
  assert.equal(manager.getState()?.model?.identity?.type, '点金石', '焦点恢复稳态后应准确展示点金石，零信念之砧串台')
  assert.ok(restoreCalls >= 2)
})

test('clipboardCapture: 单次原子捕获省去重复前台校验，返回 23/24 时立刻还原原剪贴板', async () => {
  let clip = '用户原始剪贴板'
  const clipboard = { readText: () => clip, writeText: (v) => { clip = v } }
  let sendCalls = 0

  // 非游戏前台（23）
  await assert.rejects(
    capturePoeItemText({
      clipboard,
      pollMs: 2,
      timeoutMs: 100,
      sendCopy: async () => {
        sendCalls += 1
        assert.equal(isClipboardCaptureSentinel(clip), true)
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', { exitCode: 23 })
      }
    }),
    (err) => err?.code === CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND && err?.details?.exitCode === 23
  )
  assert.equal(sendCalls, 1)
  assert.equal(clip, '用户原始剪贴板')

  // 成功捕获（仅 1 次 sendCopy 调用）
  const text = await capturePoeItemText({
    clipboard,
    pollMs: 2,
    timeoutMs: 100,
    sendCopy: async () => {
      sendCalls += 1
      clip = '物品类别: 通货\n稀 有 度: 普通\n神圣石\n--------'
    }
  })
  assert.equal(sendCalls, 2)
  assert.match(text, /神圣石/)
  assert.equal(clip, '用户原始剪贴板')
})

test('hotkey: 主进程热键直驱闭环同步 runtime/queryImmediately，业务失败不污染快捷键分发遥测', async () => {
  const { catalog, status } = await loadTradeCatalog()
  const overlayStates = []
  const hotkeyResults = []
  let successCount = 0
  let nextClip = '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------'
  let now = 1000
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    now: () => now,
    captureClipboard: async () => {
      if (nextClip instanceof Error) throw nextClip
      return nextClip
    },
    overlay: {
      captureHotkeyCursor: () => ({ x: 200, y: 200 }),
      create: (snap, opts) => overlayStates.push({ snap: structuredClone(snap), opts })
    }
  })
  service.onHotkeyResult((payload) => hotkeyResults.push(payload))

  // 未启用或未选赛季时，不接管（回退渲染进程配置引导）
  assert.equal(service.canHandleHotkeyDirectly(), false)
  assert.deepEqual(service.triggerHotkeyCapture(), { handled: false })

  // 启用并同步 queryImmediately=false 后，主进程直接闭环
  service.updateRuntime({ enabled: true, league: 'S31', shortcut: 'Ctrl+D', queryImmediately: false })
  assert.equal(service.canHandleHotkeyDirectly(), true)
  const run1 = service.triggerHotkeyCapture({ onSuccess: () => { successCount += 1 } })
  assert.equal(run1.handled, true)
  await run1.promise
  assert.equal(successCount, 1)
  assert.deepEqual(overlayStates.map((e) => e.snap.status), ['parsing', 'ready-to-query'])
  assert.equal(overlayStates[0].opts.immediateReveal, true)
  assert.equal(overlayStates[1].opts.reposition, false)
  assert.equal(hotkeyResults.at(-1)?.ok, true)

  // updateSettings 同步 queryImmediately 到主进程 runtime
  service.updateSettings({ queryImmediately: true })
  assert.equal(service.getStatus().queryImmediately, true)

  // 业务失败（非游戏前台）应通过 onHotkeyResult 上报，且 promise 正常 resolve（不误触发 shortcut dispatch_failed）
  now += 500
  nextClip = new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', { exitCode: 23 })
  const run2 = service.triggerHotkeyCapture({ onSuccess: () => { successCount += 1 } })
  assert.equal(run2.handled, true)
  const outcome = await run2.promise
  assert.deepEqual(outcome, { failed: true })
  assert.equal(successCount, 1)
  assert.equal(hotkeyResults.at(-1)?.ok, false)
  assert.equal(hotkeyResults.at(-1)?.error?.code, CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND)

  // extractQuickItemPreview 快速提取头部预览
  assert.deepEqual(extractQuickItemPreview('Item Class: Belts\nRarity: Unique\nHeadhunter\nLeather Belt\n--------\nItem Level: 85'), {
    title: 'Headhunter',
    subtitle: 'Leather Belt',
    rarity: 'Unique',
    itemClass: 'Belts'
  })
  assert.equal(extractQuickItemPreview('__poe_price_check_1323cff3-43fd-4fc6-8a61-21318e437aa3__'), null)
})

test('host.py: Windows Overlapped 全双工命名管道在空闲 120ms 后首包唤醒延迟 < 25ms 且断连干净退出', async () => {
  if (process.platform !== 'win32') return
  const { spawn } = await import('node:child_process')
  const net = await import('node:net')
  const { randomUUID } = await import('node:crypto')
  const { detectPythonPath } = await import('../electron/modules/python/detector.js')
  const { resolveElevatedHostPath, resolveElevatedResourceRoot } = await import('../electron/modules/elevatedAutomation/index.js')

  const pythonPath = process.env.POE_TEST_PYTHON || detectPythonPath()
  if (!pythonPath) return

  const hostPath = resolveElevatedHostPath({ isPackaged: false })
  const resourceRoot = resolveElevatedResourceRoot({ isPackaged: false })
  const pipeName = `\\\\.\\pipe\\PoECNHelper.ElevatedAutomation.ov${randomUUID().replaceAll('-', '').slice(0, 16)}`
  const descriptor = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    pipeName,
    parentProcessId: process.pid,
    resourceRoot
  }), 'utf8').toString('base64')

  const proc = spawn(pythonPath, [hostPath, '--descriptor-base64', descriptor], { windowsHide: true, stdio: 'ignore' })
  let socket = null
  try {
    const deadline = Date.now() + 4000
    while (!socket && Date.now() < deadline) {
      try {
        socket = await new Promise((resolve, reject) => {
          const s = net.createConnection(pipeName, () => resolve(s))
          s.once('error', reject)
        })
      } catch {
        await new Promise((r) => setTimeout(r, 15))
      }
    }
    assert.ok(socket, '应成功连接 Overlapped 命名管道')
    let buf = ''
    const queue = []
    const waiters = []
    const nextMsg = () => queue.length
      ? Promise.resolve(queue.shift())
      : new Promise((resolve) => waiters.push(resolve))
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const line of lines) {
        if (!line.trim()) continue
        const msg = JSON.parse(line)
        const waiter = waiters.shift()
        if (waiter) waiter(msg)
        else queue.push(msg)
      }
    })

    const hello = await nextMsg()
    assert.equal(hello.type, 'hello')

    const reqId = randomUUID()
    socket.write(`${JSON.stringify({
      type: 'spawn',
      requestId: reqId,
      operationId: 'price.copy-item',
      args: ['resident'],
      env: {},
      stdin: 'pipe'
    })}\n`)
    const started = await nextMsg()
    assert.equal(started.type, 'started')

    // 预热一次
    socket.write(`${JSON.stringify({ type: 'stdin', requestId: reqId, data: '{"id":0,"action":"check"}\n' })}\n`)
    await nextMsg()

    // 空闲 120ms（旧版 sleep(0.05) 退避必触发 25~50ms 延迟），验证 Overlapped 阻塞唤醒 < 25ms
    const rtts = []
    for (let i = 1; i <= 3; i += 1) {
      await new Promise((r) => setTimeout(r, 120))
      const t0 = performance.now()
      socket.write(`${JSON.stringify({ type: 'stdin', requestId: reqId, data: `${JSON.stringify({ id: i, action: 'check' })}\n` })}\n`)
      const resp = await nextMsg()
      const rtt = performance.now() - t0
      assert.equal(resp.type, 'stdout')
      rtts.push(rtt)
    }
    const avg = rtts.reduce((a, b) => a + b, 0) / rtts.length
    assert.ok(avg < 25, `Overlapped 管道空闲唤醒均值应 < 25ms（实测 ${avg.toFixed(2)}ms: ${rtts.map(v => v.toFixed(2)).join(', ')}）`)

    const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)))
    socket.write(`${JSON.stringify({ type: 'stop', requestId: reqId })}\n`)
    socket.write(`${JSON.stringify({ type: 'shutdown' })}\n`)
    socket.end()
    const exitCode = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 4000))])
    assert.equal(exitCode, 0, `host.py 收到 shutdown 后应以 0 干净退出，实际: ${exitCode}`)
  } finally {
    try { socket?.destroy() } catch { /* ignore */ }
    if (proc.exitCode === null) {
      try { proc.kill() } catch { /* ignore */ }
    }
  }
})
