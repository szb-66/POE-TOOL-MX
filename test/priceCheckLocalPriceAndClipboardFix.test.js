import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { CHAOS_ERROR_CODES } from '../electron/modules/chaosRecipe/errors.js'
import {
  captureFreshClipboardText
} from '../electron/modules/priceCheck/clipboardCapture.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import {
  buildOfficialTradeQuery,
  createPriceCheckModel,
  sanitizePriceCheckModel
} from '../electron/modules/priceCheck/query.js'
import {
  extractStackSizeFromItemText,
  resolveLocalPriceQuote
} from '../electron/modules/priceCheck/localPriceQuote.js'
import { buildCnPriceCatalogFromSnapshot } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import {
  PoeNinjaPriceProvider,
  buildPriceCatalog
} from '../electron/modules/stashValuation/priceProvider.js'
import { buildPriceCheckErrorGuide } from '../src/domains/priceCheck/priceCheckErrorGuide.js'

const cnCatalogPath = new URL('../electron/modules/priceCheck/catalog.json', import.meta.url)

function loadOverlayManagerClass() {
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, '')
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')
  return vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    structuredClone,
    setTimeout,
    clearTimeout,
    createLoadAwarePublisher,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: {} }) }
  })
}

// =====================================================================
// 1. clipboard_empty 失焦 / 权限归因、阶梯兜底重试与浮窗焦点保护
// =====================================================================

test('captureFreshClipboardText 成功路径 0ms 零额外重试且不触发 diagnoseEmpty', async () => {
  let clip = '原有剪贴板'
  const clipboard = { readText: () => clip, writeText: (v) => { clip = v } }
  let sendCalls = 0
  let diagnoseCalls = 0

  const text = await captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 300,
    retryCopyDelaysMs: [40, 100],
    sendCopy: async () => {
      sendCalls += 1
      clip = '物品类别: 可堆叠通货\n稀 有 度: 通货\n混沌石\n--------'
      return { channel: 'local-resident' }
    },
    diagnoseEmpty: async () => {
      diagnoseCalls += 1
      return { emptyCause: 'item_not_hovered' }
    }
  })

  assert.match(text, /混沌石/)
  assert.equal(sendCalls, 1)
  assert.equal(diagnoseCalls, 0)
  assert.equal(clip, '原有剪贴板')
})

test('captureFreshClipboardText 首次读空时按 retryCopyDelaysMs 兜底重试并提升第二次保持时长', async () => {
  let clip = '原文本'
  const clipboard = { readText: () => clip, writeText: (v) => { clip = v } }
  const calls = []

  const text = await captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 300,
    retryCopyDelaysMs: [15, 45],
    sendCopy: async (meta) => {
      calls.push(meta)
      if (meta.attempt === 3) {
        clip = '物品类别: 可堆叠通货\n稀 有 度: 通货\n神圣石\n--------'
      }
      return { channel: 'local-resident' }
    }
  })

  assert.match(text, /神圣石/)
  assert.equal(calls.length, 3)
  assert.equal(calls[0].holdMs, 10)
  assert.equal(calls[1].holdMs, 16)
  assert.equal(calls[2].holdMs, 24)
  assert.equal(clip, '原文本')
})

test('captureFreshClipboardText 最终为空时精准透传失焦、浮窗抢焦与权限不匹配归因，前端引导文案如实展示', async () => {
  const cases = [
    {
      diagnosis: {
        emptyCause: 'game_focus_lost',
        foregroundWindowKind: 'other',
        foregroundBranch: 'title_mismatch',
        privilegeMismatch: false
      },
      expectedPattern: /游戏窗口已失去焦点/
    },
    {
      diagnosis: {
        emptyCause: 'helper_overlay_focused',
        foregroundWindowKind: 'helper_overlay',
        foregroundBranch: 'title_mismatch',
        privilegeMismatch: false
      },
      expectedPattern: /悬浮窗当前占用了焦点/
    },
    {
      diagnosis: {
        emptyCause: 'privilege_mismatch',
        foregroundWindowKind: 'game',
        foregroundBranch: 'elevation_required',
        privilegeMismatch: true
      },
      expectedPattern: /管理员权限运行/
    }
  ]

  for (const item of cases) {
    let clip = 'prev'
    const clipboard = { readText: () => clip, writeText: (v) => { clip = v } }
    let caught = null
    try {
      await captureFreshClipboardText({
        clipboard,
        pollMs: 2,
        timeoutMs: 20,
        sendCopy: async () => ({ channel: 'local-resident' }),
        diagnoseEmpty: async () => item.diagnosis
      })
    } catch (error) {
      caught = error
    }

    assert.equal(caught?.code, CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY)
    assert.equal(caught?.details?.emptyCause, item.diagnosis.emptyCause)
    assert.match(caught?.message || '', item.expectedPattern)

    const guide = buildPriceCheckErrorGuide({ error: caught, failureReason: 'clipboard_empty' })
    assert.equal(guide.reason, 'clipboard_empty')
    assert.match(guide.message, item.expectedPattern)
    assert.equal(guide.primaryAction?.type, 'close-return-game')
  }
})

test('PriceCheckOverlayManager 在常态隐藏下零开销，在浮窗聚焦或焦点归还中自动释放并等待焦点归还', async () => {
  const PriceCheckOverlayManager = loadOverlayManagerClass()
  let restoreCalls = 0
  let resolveRestore = null
  const manager = new PriceCheckOverlayManager({
    sizeController: { flush() {} },
    restoreGameFocus: () => {
      restoreCalls += 1
      return new Promise((resolve) => {
        resolveRestore = () => resolve(true)
      })
    }
  })

  // 1. 常态无打开浮窗：needsFocusRestoreBeforeCapture 为 false，ensureGameFocusBeforeCapture 直接返回 false
  assert.equal(manager.needsFocusRestoreBeforeCapture(), false)
  assert.equal(await manager.ensureGameFocusBeforeCapture(), false)
  assert.equal(restoreCalls, 0)

  // 2. 模拟浮窗当前处于可交互聚焦态
  let parked = false
  manager.window = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, isCrashed: () => false }
  }
  manager.presentation = {
    generation: 2,
    isInteractive: () => !parked,
    isVisible: () => !parked,
    park: () => { parked = true; return true },
    destroy: () => {}
  }

  assert.equal(manager.needsFocusRestoreBeforeCapture(), true)
  const pending = manager.ensureGameFocusBeforeCapture({ timeoutMs: 200 })
  assert.equal(parked, true, '重新捕获前必须先同步停泊隐藏聚焦浮窗')
  await Promise.resolve()
  assert.equal(restoreCalls, 1)
  resolveRestore()
  assert.equal(await pending, true)
  assert.equal(manager.needsFocusRestoreBeforeCapture(), false)

  // 3. 模拟刚刚 USER_DISMISS 关闭浮窗后焦点恢复仍在异步进行中
  manager.focusSession.begin()
  manager.focusSession.markShown()
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
  assert.equal(manager.needsFocusRestoreBeforeCapture(), true)
  const pendingAfterClose = manager.ensureGameFocusBeforeCapture({ timeoutMs: 200 })
  await new Promise((resolve) => setImmediate(resolve))
  resolveRestore()
  assert.equal(await pendingAfterClose, true)
})

// =====================================================================
// 2. 国服 cnPriceDb 与国际服 poe.ninja 0ms 本地参考价 + 置信度标签
// =====================================================================

function buildSampleCnCatalog({ isStale = false } = {}) {
  return buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-28T08:55:00.000Z',
    currency: {
      scope: 'current_challenge',
      cleanedAt: '2026-12-28T08:55:00.000Z',
      isStale,
      divineChaosRate: 168,
      items: [
        { name: '神圣石', engname: 'Divine Orb', chaos: 168, depthScore: 9, bidChaos: 166, askChaos: 170, change7d: 4.5 },
        { name: '混沌石', engname: 'Chaos Orb', chaos: 1, depthScore: 10, change7d: 0 },
        { name: '创造之丝线', engname: 'Thread of Creation', category: '丝线', chaos: 4.5, depthScore: 6, change7d: 12.4 },
        { name: '制图圣甲虫', engname: 'Cartography Scarab', category: '圣甲虫', chaos: 2.2, depthScore: 3, change7d: -3.2 },
        { name: '稀缺精华', engname: 'Rare Essence', category: '精华', chaos: 15, depthScore: 1, change7d: 8.0 },
        { name: '卡兰德的魔镜', engname: 'Mirror of Kalandra', category: '通货', chaos: 85000, depthScore: 8, change7d: 2.1 }
      ]
    },
    itemsByLeague: {
      S31赛季: {
        entries: [
          {
            kind: 'unique',
            name: '意志交锋',
            baseType: '黄金之面',
            chaos: 24,
            samples: 18,
            reporters: 6,
            change7d: -5.5
          },
          {
            kind: 'unique',
            name: '守望之眼',
            baseType: '三相珠宝',
            chaos: 420,
            samples: 30,
            reporters: 12,
            change7d: 3.1
          }
        ]
      }
    }
  }, { league: 'S31赛季', fetchedAt: Date.parse('2026-12-28T08:56:00.000Z') })
}

test('extractStackSizeFromItemText 兼容中英文与千分位堆叠数量', () => {
  assert.equal(extractStackSizeFromItemText('堆叠数量: 18 / 20'), 18)
  assert.equal(extractStackSizeFromItemText('堆疊數量: 1,234 / 5,000'), 1234)
  assert.equal(extractStackSizeFromItemText('Stack Size: 45/100'), 45)
  assert.equal(extractStackSizeFromItemText('无堆叠行'), 1)
})

test('国服 cnPriceDb 0ms 参考价：高/中/低置信度标签、堆叠总价、7日涨跌、通货跳过自动查询与手动查官方挂单', async () => {
  const { catalog, status } = await loadTradeCatalog(cnCatalogPath)
  const cnPriceCatalog = buildSampleCnCatalog()
  const overlays = []
  let searchCalls = 0

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      async search() {
        searchCalls += 1
        return { id: 'q-live-1', total: 2, result: ['id-1'] }
      },
      async fetch() {
        return {
          result: [{
            id: 'id-1',
            listing: {
              indexed: '2026-12-28T08:59:00Z',
              price: { amount: 4.5, currency: 'chaos', type: '~b/o' },
              account: { name: 'seller1', online: {} }
            },
            item: { frameType: 5, typeLine: '神圣石' }
          }]
        }
      }
    },
    catalog,
    catalogStatus: status,
    localPriceCatalogReader: () => cnPriceCatalog,
    overlay: {
      create: (snapshot) => overlays.push(structuredClone(snapshot)),
      update: (snapshot) => overlays.push(structuredClone(snapshot)),
      getState: () => overlays.at(-1) || null
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季', queryImmediately: true })

  // A. 3.30 丝线可堆叠物品（高置信 + 堆叠 ×18 = 81C + 7日涨跌 + 跳过自动官方查询）
  const threadText = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '创造之丝线',
    '--------',
    '堆叠数量: 18 / 20'
  ].join('\n')
  const threadRes = await service.check({ text: threadText, league: 'S31赛季', execute: true, queryImmediately: true })
  assert.equal(searchCalls, 0, '标准可堆叠物品命中本地参考价后不应自动消耗官方 /api/trade/search')
  assert.equal(overlays.at(-1)?.status, 'ready-to-query')
  assert.equal(threadRes.localPrice?.unitChaos, 4.5)
  assert.equal(threadRes.localPrice?.stackSize, 18)
  assert.equal(threadRes.localPrice?.totalChaos, 81)
  assert.equal(threadRes.localPrice?.change7d, 12.4)
  assert.equal(threadRes.localPrice?.confidence?.level, 'high')
  assert.equal(threadRes.localPrice?.confidence?.label, '高置信')
  assert.equal(threadRes.localPrice?.autoSkippedOfficialQuery, true)

  // B. 用户点击「查官方挂单」触发 rerun：正常发起官方查询并保留顶部参考价条
  const rerunRes = await service.rerun({ league: 'S31赛季' })
  assert.equal(searchCalls, 1)
  assert.equal(overlays.at(-1)?.status, 'ready')
  assert.equal(rerunRes.localPrice?.unitChaos, 4.5)
  assert.equal(rerunRes.localPrice?.autoSkippedOfficialQuery, false)

  // C. 中置信度（depthScore = 3）与低置信度（depthScore = 1）准确映射
  const midQuote = resolveLocalPriceQuote({
    model: { item: { rarity: '通货', category: '可堆叠通货', baseType: '制图圣甲虫' }, identity: { type: '制图圣甲虫' } },
    rawItemText: '堆叠数量: 10 / 20',
    catalog: cnPriceCatalog,
    serverMode: 'cn'
  })
  assert.equal(midQuote?.confidence?.level, 'medium')
  assert.equal(midQuote?.confidence?.label, '中置信')
  assert.equal(midQuote?.totalChaos, 22)
  assert.equal(midQuote?.change7d, -3.2)

  const lowQuote = resolveLocalPriceQuote({
    model: { item: { rarity: '通货', category: '可堆叠通货', baseType: '稀缺精华' }, identity: { type: '稀缺精华' } },
    catalog: cnPriceCatalog,
    serverMode: 'cn'
  })
  assert.equal(lowQuote?.confidence?.level, 'low')
  assert.equal(lowQuote?.confidence?.label, '低置信')

  // D. 过期行情快照统一降级为低置信
  const staleCatalog = buildSampleCnCatalog({ isStale: true })
  const staleQuote = resolveLocalPriceQuote({
    model: { item: { rarity: '通货', category: '可堆叠通货', baseType: '创造之丝线' }, identity: { type: '创造之丝线' } },
    catalog: staleCatalog,
    serverMode: 'cn'
  })
  assert.equal(staleQuote?.confidence?.level, 'low')
  assert.equal(staleQuote?.isStale, true)

  // E. 极高价值/高波动通货特例（卡兰德的魔镜）不抑制官方查询
  const mirrorText = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '卡兰德的魔镜',
    '--------',
    '堆叠数量: 1 / 10'
  ].join('\n')
  await service.check({ text: mirrorText, league: 'S31赛季', execute: true, queryImmediately: true })
  assert.equal(searchCalls, 2, '高波动顶级通货仍应自动发起官方实时挂单查询')
  assert.equal(overlays.at(-1)?.localPrice?.highVolatility, true)

  // F. 高波动 Roll 传奇（守望之眼）与腐化暗金绝不抑制实时查询，loading 帧即 0ms 展示参考价 + 低置信
  const watcherText = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '守望之眼',
    '三相珠宝',
    '--------',
    '物品等级: 86'
  ].join('\n')
  overlays.length = 0
  await service.check({ text: watcherText, league: 'S31赛季', execute: true, queryImmediately: true })
  assert.equal(searchCalls, 3)
  const loadingFrame = overlays.find((frame) => frame.status === 'loading')
  assert.ok(loadingFrame, '高波动传奇必须进入官方 loading 实时查询')
  assert.equal(loadingFrame.localPrice?.unitChaos, 420)
  assert.equal(loadingFrame.localPrice?.confidence?.level, 'low')
  assert.equal(loadingFrame.localPrice?.confidence?.label, '低置信')
  assert.match(loadingFrame.localPrice?.volatilityHint || '', /实时挂单/)
})

test('国际服 PoeNinjaPriceProvider 0ms 同步内存缓存命中与无缓存安全降级', async () => {
  let networkCalls = 0
  const provider = new PoeNinjaPriceProvider({
    fetchImpl: async () => {
      networkCalls += 1
      throw new Error('不应触发网络请求')
    }
  })

  // 无缓存时同步读返回 null，不触发网络
  assert.equal(provider.getCachedCatalogSync('Settlers'), null)
  assert.equal(networkCalls, 0)

  const ninjaCatalog = buildPriceCatalog({
    league: 'Settlers',
    provider: 'poe.ninja',
    fetchedAt: Date.now(),
    chaosPerDivine: 150,
    exchangeEntries: [
      {
        name: 'Divine Orb',
        category: 'currency',
        confidence: 'exact',
        chaosValue: 150,
        change7d: 3.5,
        lowConfidence: false,
        source: 'poe.ninja:exchange'
      },
      {
        name: 'Thread of Creation',
        category: 'seasonal',
        confidence: 'exact',
        chaosValue: 6,
        change7d: -2.0,
        lowConfidence: false,
        source: 'poe.ninja:exchange'
      }
    ],
    stashEntries: [
      {
        kind: 'unique',
        name: 'Goldrim',
        baseType: 'Leather Cap',
        category: 'unique',
        confidence: 'estimated',
        chaosValue: 5,
        change7d: -1.2,
        listingCount: 40,
        lowConfidence: false,
        source: 'poe.ninja:stash:UniqueArmour'
      }
    ]
  })
  provider.memoryCache.set('Settlers', ninjaCatalog)

  const cached = provider.getCachedCatalogSync('Settlers')
  assert.ok(cached)
  assert.equal(networkCalls, 0)

  const threadQuote = resolveLocalPriceQuote({
    model: {
      item: { rarity: 'Currency', category: 'Stackable Currency', baseType: 'Thread of Creation' },
      identity: { type: 'Thread of Creation' }
    },
    rawItemText: 'Stack Size: 12 / 20',
    catalog: cached,
    serverMode: 'international'
  })
  assert.equal(threadQuote?.source, 'poe.ninja')
  assert.equal(threadQuote?.unitChaos, 6)
  assert.equal(threadQuote?.stackSize, 12)
  assert.equal(threadQuote?.totalChaos, 72)
  assert.equal(threadQuote?.confidence?.level, 'high')
  assert.equal(threadQuote?.confidence?.label, '高置信')
  assert.equal(threadQuote?.autoSkippedOfficialQuery, true)

  const uniqueQuote = resolveLocalPriceQuote({
    model: {
      item: { rarity: 'Unique', category: 'Helmets', name: 'Goldrim', baseType: 'Leather Cap' },
      identity: { name: 'Goldrim', type: 'Leather Cap', category: 'armour.helmet' },
      facts: { identified: true, corrupted: false }
    },
    catalog: cached,
    serverMode: 'international'
  })
  assert.equal(uniqueQuote?.unitChaos, 5)
  assert.equal(uniqueQuote?.autoSkippedOfficialQuery, false)
  assert.equal(uniqueQuote?.confidence?.level, 'high')

  // 无缓存安全降级
  const emptyQuote = resolveLocalPriceQuote({
    model: {
      item: { rarity: 'Currency', category: 'Stackable Currency', baseType: 'Thread of Creation' },
      identity: { type: 'Thread of Creation' }
    },
    catalog: null,
    serverMode: 'international'
  })
  assert.equal(emptyQuote, null)
})

// =====================================================================
// 3. 负值词缀限制修复（前端移除 :min="0" + 后端模型清洗与查询构造完整保留负数）
// =====================================================================

test('负值词缀：正向词缀手动编辑负值在 sanitizePriceCheckModel 与 buildOfficialTradeQuery 中完整保留负数', async () => {
  const { catalog } = await loadTradeCatalog(cnCatalogPath)
  const item = {
    category: '戒指',
    rarity: '传奇',
    name: '赌神芬多',
    baseName: '金光戒指',
    modifiers: [
      { type: 'unique', text: '+12% 闪电抗性' },
      { type: 'unique', text: '-24% 火焰抗性' }
    ]
  }
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'all' })
  const lightning = model.stats.find((stat) => stat.text.includes('闪电抗性'))
  const fire = model.stats.find((stat) => stat.text.includes('火焰抗性'))
  assert.ok(lightning, '应解析出闪电抗性词缀')
  assert.ok(fire, '应解析出负火焰抗性词缀')
  assert.equal(lightning.valueMultiplier, 1)
  assert.equal(fire.valueMultiplier, -1)

  // 用户在界面手动把正向闪电抗性词缀编辑为负值范围 [-150, -20]
  const editedModel = structuredClone(model)
  const editedLightning = editedModel.stats.find((stat) => stat.id === lightning.id)
  editedLightning.min = -150
  editedLightning.max = -20
  editedLightning.enabled = true

  const sanitized = sanitizePriceCheckModel(editedModel, catalog)
  const sanitizedLightning = sanitized.stats.find((stat) => stat.id === lightning.id)
  assert.equal(sanitizedLightning.min, -150, '正向词缀手动输入的负 min 不得被 Math.abs 或钳位为 0')
  assert.equal(sanitizedLightning.max, -20, '正向词缀手动输入的负 max 不得被 Math.abs 或钳位为 0')

  const query = buildOfficialTradeQuery(sanitized)
  const filters = query.query.stats.flatMap((group) => group.filters)
  const lightningFilter = filters.find((entry) => entry.id === lightning.id)
  const fireFilter = filters.find((entry) => entry.id === fire.id)

  assert.deepEqual(lightningFilter?.value, {
    min: -150,
    max: -20,
    option: undefined
  })
  assert.equal(fireFilter?.value?.min, -24)
})

test('PriceCheckOverlayView 词缀范围输入框已移除 :min="0" 限制且严守红线不加私聊按钮或顶部设置行', () => {
  const vueSource = readFileSync(
    new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url),
    'utf8'
  )
  const statInputLines = vueSource
    .split(/\r?\n/)
    .filter((line) => line.includes('setNumericField(stat,'))
  assert.equal(statInputLines.length, 2, '词缀应有最小与最大两个数值输入框')
  for (const line of statInputLines) {
    assert.doesNotMatch(line, /:min="0"/, '词缀数值输入框不得硬编码 :min="0"')
  }
  assert.doesNotMatch(vueSource, /复制私聊|一键私聊/, '严禁开发一键复制私聊功能')
  assert.match(vueSource, /local-price-bar/, '应包含 0ms 本地参考价条')
  assert.match(vueSource, /local-price-confidence/, '应包含置信度标签')
  assert.match(vueSource, /查官方挂单/, '应包含手动按需查官方挂单按钮')
  assert.match(
    vueSource,
    /\.overlay-shell \.error-primary-btn,[\s\S]*?border-image:\s*url\('\.\/art\/amber\.png'\)/,
    '报错按钮应沿用游戏原生 amber.png 纹路风格，不得回退为纯色块原型按钮'
  )
  assert.match(
    vueSource,
    /<section v-if="state\.model \|\| state\.result" class="action-row">/,
    '无物品模型（如未读取到物品）时应隐藏无用的搜索/折叠过滤器/网页市集操作行'
  )
})
