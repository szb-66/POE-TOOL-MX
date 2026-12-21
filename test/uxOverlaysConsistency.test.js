import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { load } from 'cheerio'

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('variables.less 在 .business-overlay-theme 中定义了统一浮窗提示与按键令牌', () => {
  const variables = readSource('../src/styles/variables.less')
  const overlayThemeBlock = variables.match(/html\.business-overlay-theme,\s*\.business-overlay-theme\s*\{[\s\S]*?\}/)?.[0] || ''

  assert.ok(overlayThemeBlock, '应存在 .business-overlay-theme 令牌块')
  for (const token of [
    '--overlay-hint-bg',
    '--overlay-hint-text',
    '--overlay-kbd-bg',
    '--overlay-kbd-border',
    '--overlay-border',
    '--overlay-shadow'
  ]) {
    assert.match(overlayThemeBlock, new RegExp(`${token}:`), `应定义 ${token}`)
  }
})

test('制作与洗图浮窗使用统一边框阴影、语义令牌并透传动态急停键', () => {
  const overlayView = readSource('../src/domains/overlay/OverlayView.vue')
  const overlayContent = readSource('../src/domains/overlay/components/OverlayContent.vue')
  const overlayMapStats = readSource('../src/domains/overlay/components/OverlayMapStats.vue')
  const overlayFailureBanner = readSource('../src/domains/overlay/components/OverlayFailureBanner.vue')

  assert.match(overlayView, /emergencyStopShortcut = computed\(\(\) => settingsStore\.globalShortcuts\?\.end \|\| 'Alt\+3'\)/)
  assert.match(overlayView, /:emergency-stop-shortcut="emergencyStopShortcut"/)

  assert.match(overlayContent, /border:\s*1px solid var\(--overlay-border\)/)
  assert.match(overlayContent, /box-shadow:\s*var\(--overlay-shadow\)/)
  assert.match(overlayContent, /:emergency-stop-shortcut="emergencyStopShortcut"/)
  assert.match(overlayContent, /var\(--success-color\)/)
  assert.match(overlayContent, /var\(--font-numeric\)/)
  assert.doesNotMatch(overlayContent, /#55ff55|#66ff00|#ffff55|#ff5555/i)
  assert.ok(overlayContent.split(/\r?\n/).length <= 600, 'OverlayContent.vue 行数应维持在 600 行以内')

  assert.match(overlayMapStats, /emergencyStopShortcut:\s*\{\s*type:\s*String,\s*default:\s*'Alt\+3'\s*\}/)
  assert.match(overlayMapStats, /var\(--success-color\)/)
  assert.match(overlayMapStats, /var\(--brand-color\)/)
  assert.match(overlayMapStats, /var\(--text-primary\)/)
  assert.match(overlayMapStats, /var\(--border-base\)/)
  assert.match(overlayMapStats, /var\(--font-numeric\)/)
  assert.doesNotMatch(overlayMapStats, /#66ff00|#55ff55|#ffff55|#ff5555|color:\s*#fff/i)

  assert.match(overlayFailureBanner, /var\(--overlay-shadow\)/)
  assert.match(overlayFailureBanner, /var\(--font-numeric\)/)
  assert.doesNotMatch(overlayFailureBanner, /#F6D3D1|#f0d7a1/i)
  assert.match(overlayFailureBanner, /v-if="canRescan && !canRetry"/)
  assert.match(overlayFailureBanner, /\.failure-actions\s*\{[\s\S]*flex-wrap:\s*wrap;[\s\S]*max-width:\s*100%;[\s\S]*box-sizing:\s*border-box;/)
  assert.match(overlayFailureBanner, /:deep\(\.el-button\)\s*\{[\s\S]*margin-left:\s*0;/)
})

test('查价浮窗保留 6 列挂单结构（无复制私聊残留）、Esc 快捷关闭、规范设置图标与语义化配色', () => {
  const view = readSource('../src/domains/priceCheck/PriceCheckOverlayView.vue')

  assert.doesNotMatch(view, />⚙</)
  assert.match(view, /<svg class="settings-icon"/)
  assert.doesNotMatch(view, /import \{[^}]*Setting[^}]*\} from '@element-plus\/icons-vue'/)

  assert.doesNotMatch(view, /copiedListingId|handleCopyWhisper|copyWhisper|copiedResetTimer|复制私聊|已复制 ✓/)
  assert.match(view, /<span>价格<\/span><span[^>]*>物等<\/span><span[^>]*>状态<\/span><span[^>]*>时间<\/span><span>卖家<\/span><span[^>]*>藏身处<\/span>/)
  assert.match(view, /handleTravelToHideout\(listing\)/)
  assert.match(view, /普通在线挂单暂不支持直传藏身处/)

  assert.match(view, /function handleKeydown\(event\)/)
  assert.match(view, /event\.key !== 'Escape'/)
  assert.match(view, /tag === 'INPUT' \|\| tag === 'TEXTAREA'/)
  assert.match(view, /active\.blur\(\)/)
  assert.match(view, /window\.addEventListener\('keydown', handleKeydown\)/)
  assert.match(view, /window\.removeEventListener\('keydown', handleKeydown\)/)

  assert.match(view, /点击词缀开关筛选/)
  assert.match(view, /<kbd class="overlay-kbd">Esc<\/kbd> 关闭/)
  assert.match(view, /拖动顶栏移动/)
  assert.doesNotMatch(view, /#747d8c|#808896|#1d2f25|#48c985|#858d9c|#747985/i)
})

test('背包入库浮窗具备安全急停键回退、入库中呼吸提示与玩家化禁用文案', () => {
  const view = readSource('../src/domains/bag/BagStashOverlayView.vue')

  assert.match(view, /getCurrentInstance/)
  assert.match(view, /settingsStore\?\.globalShortcuts\?\.end \|\| 'Alt\+3'/)
  assert.match(view, /请同时打开仓库与背包/)
  assert.match(view, /入库中 · <kbd class="overlay-kbd">\{\{ emergencyStopShortcut \}\}<\/kbd> 急停/)
  assert.match(view, /class="status-icon stashing-dot"/)
  assert.match(view, /@keyframes bag-stashing-breathe/)
  assert.match(view, /button\.is-stashing/)
})

test('三大浮窗 SSR 渲染验证动态急停提示、查价底栏提示及背包无 Pinia 安全挂载', async (t) => {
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

  const [
    { default: OverlayContent },
    { default: PriceCheckOverlayView },
    { default: BagStashOverlayView }
  ] = await Promise.all([
    vite.ssrLoadModule('/src/domains/overlay/components/OverlayContent.vue'),
    vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/bag/BagStashOverlayView.vue')
  ])

  const renderOverlay = async (props) => {
    const app = createSSRApp(OverlayContent, { settings: { backgroundMode: 'none' }, ...props })
    for (const name of ['el-button', 'el-icon']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  // 1. 物品制作运行中显示脉冲点与动态急停键
  const craftingRunning = await renderOverlay({
    itemInfo: { name: '重革腰带', baseName: '重革腰带', rarity: '稀有', explicitMods: ['+80 最大生命'] },
    isCompleted: false,
    isStopped: false,
    emergencyStopShortcut: 'F9'
  })
  assert.equal(craftingRunning('.status-footer .pulse-dot').length, 1)
  assert.equal(craftingRunning('.status-footer .overlay-kbd').text().trim(), 'F9')
  assert.match(craftingRunning('.status-footer .match-pending').text(), /制作中 · 按 F9 随时急停/)

  // 2. 洗图运行中显示洗图中与动态急停键
  const mapRunning = await renderOverlay({
    itemInfo: { category: '异界地图', name: '赤红神殿' },
    mapStats: { processedCount: 5, qualifiedCount: 2, blacklistStats: {}, whitelistStats: {} },
    isCompleted: false,
    isStopped: false,
    emergencyStopShortcut: 'Ctrl+Q'
  })
  assert.equal(mapRunning('.status-footer .pulse-dot').length, 1)
  assert.equal(mapRunning('.status-footer .overlay-kbd').text().trim(), 'Ctrl+Q')
  assert.match(mapRunning('.status-footer .match-pending').text(), /洗图中 · 按 Ctrl\+Q 随时急停/)

  // 3. 完成后切换结果态且隐藏运行中急停提示
  const mapDone = await renderOverlay({
    itemInfo: { category: '异界地图', name: '赤红神殿' },
    mapStats: { processedCount: 5, qualifiedCount: 5, blacklistStats: {}, whitelistStats: {} },
    isCompleted: true,
    isStopped: false
  })
  assert.equal(mapDone('.status-footer .match-success').text().trim(), '已完成')
  assert.equal(mapDone('.status-footer .match-pending').length, 0)

  // 3b. 制作异常停止态下按钮栏防重复（重试与返回重新扫描互斥）
  const craftingStopped = await renderOverlay({
    stopReason: '无法复制重铸石位置的物品信息',
    failureDetail: {
      configurationIssueId: 'currency.scour',
      expected: '重铸石（Orb of Scouring / 重鑄石）',
      actual: '未检测到物品'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true,
    canRescan: true
  })
  const failureButtons = craftingStopped('.failure-actions > div').map((_, el) => craftingStopped(el).text().trim()).get()
  assert.deepEqual(failureButtons, ['重新定位', '重试', '关闭'])

  // 4. 查价浮窗预览态渲染 6 列挂单（含藏身处列、无复制私聊按钮）、规范图标与底部快捷提示
  const priceApp = createSSRApp(PriceCheckOverlayView, {
    previewMode: true,
    previewState: {
      status: 'ready',
      league: 'S28',
      shortcut: 'Ctrl+D',
      model: {
        item: { name: '猎首', baseType: '皮革腰带', rarity: '传奇', category: 'belt' },
        identity: { displayName: '猎首', category: 'belt', categoryLabel: '腰带' },
        stateFilters: {},
        properties: [],
        stats: []
      },
      result: {
        total: 2,
        listings: [
          { id: 'listing-1', amount: 80, currency: 'divine', itemLevel: 84, online: true, instantBuyout: true, hasHideoutToken: true, seller: 'Exile' },
          { id: 'listing-2', amount: 85, currency: 'divine', itemLevel: 85, online: true, instantBuyout: false, hasHideoutToken: false, seller: 'NormalSeller' }
        ]
      }
    }
  }).use(createPinia())
  for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
    priceApp.component(name, { render() { return h('div', this.$slots.default?.()) } })
  }
  const priceHtml = load(await renderToString(priceApp))
  const headLabels = priceHtml('.listing-head > span').map((_, el) => priceHtml(el).text().trim()).get()
  assert.deepEqual(headLabels, ['价格', '物等', '状态', '时间', '卖家', '藏身处'])
  assert.equal(priceHtml('.listing .copy').length, 0)
  assert.equal(priceHtml('.listing .travel-btn').text().trim(), '进藏身处')
  assert.equal(priceHtml('.listing .travel-unavailable').text().trim(), '-')
  assert.equal(priceHtml('.listing .travel-unavailable').attr('title'), '普通在线挂单暂不支持直传藏身处')
  assert.equal(priceHtml('.overlay-footer .overlay-kbd').text().trim(), 'Esc')
  assert.match(priceHtml('.overlay-footer .footer-hints').text(), /点击词缀开关筛选 · Esc 关闭 · 拖动顶栏移动/)
  assert.match(priceHtml('.overlay-footer .disclaimer').text(), /挂单参考，不代表成交价/)

  // 5. 背包入库浮窗在无 Pinia 环境下也可安全挂载并展示玩家化默认禁用提示
  const bagApp = createSSRApp(BagStashOverlayView)
  const bagHtml = load(await renderToString(bagApp))
  assert.equal(bagHtml('.bag-overlay').attr('title'), '请同时打开仓库与背包')
  assert.equal(bagHtml('button').attr('aria-label'), '请同时打开仓库与背包')
  assert.equal(bagHtml('.waiting-icon').length, 1)
})
