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
import { parseItemInfo } from '../electron/modules/item/parser.js'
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

test('Item 708 Slice A: localPriceQuote 解锁未鉴定盲盒/红兽/无阶级T17/禁域典籍/日志/菌潮图/6L暗金/变体宝石', () => {
  const catalog = {
    provider: 'cn-price-db',
    league: 'S31赛季',
    chaosPerDivine: 200,
    updatedAt: '2026-12-30T10:00:00.000Z',
    indexes: { exactByName: {}, uniques: {}, gems: {}, maps: {} },
    crowdsourcedByKey: {
      'unid:watchers-eye-ilvl85': {
        itemKey: 'unid:watchers-eye-ilvl85', kind: 'unidentified_unique', category: 'unique',
        nameZh: '守望之眼（2词）', nameEn: "Watcher's Eye", chaosValue: 600, sellerCount: 12, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'unid:watchers-eye-ilvl86': {
        itemKey: 'unid:watchers-eye-ilvl86', kind: 'unidentified_unique', category: 'unique',
        nameZh: '守望之眼（3词）', nameEn: "Watcher's Eye", chaosValue: 1800, sellerCount: 8, reporterCount: 1,
        confidence: 'single_reporter', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'unid:voices': {
        itemKey: 'unid:voices', kind: 'unidentified_unique', category: 'unique',
        nameZh: '天神之音', nameEn: 'Voices', chaosValue: 900, sellerCount: 9, reporterCount: 3,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'unid:the-adorned': {
        itemKey: 'unid:the-adorned', kind: 'unidentified_unique', category: 'unique',
        nameZh: '浮华', nameEn: 'The Adorned', chaosValue: 2400, sellerCount: 6, reporterCount: 2,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'beast:black-morrigan': {
        itemKey: 'beast:black-morrigan', kind: 'beast', category: 'beast',
        nameZh: '黑羽之莫丽根', nameEn: 'Black Mórrigan', chaosValue: 320, sellerCount: 15, reporterCount: 5,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'beast:craicic-chimeral': {
        itemKey: 'beast:craicic-chimeral', kind: 'beast', category: 'beast',
        nameZh: '深海鸣蛙', nameEn: 'Craicic Chimeral', chaosValue: 145, sellerCount: 11, reporterCount: 3,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'map:fortress': {
        itemKey: 'map:fortress', kind: 'map', category: 'map',
        nameZh: '堡垒', nameEn: 'Fortress Map', chaosValue: 110, sellerCount: 20, reporterCount: 6,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'map:blighted:t16': {
        itemKey: 'map:blighted:t16', kind: 'map', category: 'map',
        nameZh: '菌潮地图 (T16)', nameEn: 'Blighted Map (T16)', chaosValue: 18, sellerCount: 18, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'map:blight-ravaged:t16': {
        itemKey: 'map:blight-ravaged:t16', kind: 'map', category: 'map',
        nameZh: '菌潮毁灭地图 (T16)', nameEn: 'Blight-ravaged Map (T16)', chaosValue: 45, sellerCount: 14, reporterCount: 3,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'sanctum:forbidden-tome:83': {
        itemKey: 'sanctum:forbidden-tome:83', kind: 'exact', category: 'seasonal',
        nameZh: '禁域典籍（83+）', nameEn: 'Forbidden Tome (Lv83+)', chaosValue: 26, sellerCount: 22, reporterCount: 5,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'logbook:83:mercenaries': {
        itemKey: 'logbook:83:mercenaries', kind: 'exact', category: 'seasonal',
        nameZh: '先祖秘藏日志·黑镰佣兵 (83+)', nameEn: 'Expedition Logbook - Black Scythe Mercenaries (83+)', chaosValue: 48,
        sellerCount: 12, reporterCount: 3, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'logbook:83:knights': {
        itemKey: 'logbook:83:knights', kind: 'exact', category: 'seasonal',
        nameZh: '先祖秘藏日志·烈日骑士 (83+)', nameEn: 'Expedition Logbook - Knights of the Sun (83+)', chaosValue: 62,
        sellerCount: 10, reporterCount: 3, confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'unique6l:lightning-coil': {
        itemKey: 'unique6l:lightning-coil', kind: 'unique', category: 'unique',
        nameZh: '雷语', nameEn: 'Lightning Coil', chaosValue: 560, sellerCount: 10, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'gem:penance-brand:l20:q20:c0:dalt_x': {
        itemKey: 'gem:penance-brand:l20:q20:c0:dalt_x', kind: 'gem', category: 'gem',
        nameZh: '辐照之忏悔烙印', nameEn: 'Penance Brand of Dissipation', chaosValue: 420, sellerCount: 12, reporterCount: 3,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'gem:enlighten-support:l3:q0:c0': {
        itemKey: 'gem:enlighten-support:l3:q0:c0', kind: 'gem', category: 'gem',
        nameZh: '启蒙（辅）(3级)', nameEn: 'Enlighten Support (Lv3)', chaosValue: 980, sellerCount: 16, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      }
    }
  }

  // 1. 未鉴定守望之眼严格按 ilvl 85 vs 86+ 区分，且 autoSkippedOfficialQuery 为 false
  const eye85 = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '守望之眼', baseType: '三相珠宝', level: 85, unidentified: true }, identity: { name: '守望之眼', type: '三相珠宝' }, facts: { identified: false, corrupted: false } },
    catalog
  })
  assert.equal(eye85?.unitChaos, 600)
  assert.equal(eye85?.confidence?.level, 'medium')
  assert.equal(eye85?.autoSkippedOfficialQuery, false)

  const eye86 = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '守望之眼', baseType: '三相珠宝', level: 86, unidentified: true }, identity: { name: '守望之眼', type: '三相珠宝' }, facts: { identified: false, corrupted: false } },
    catalog
  })
  assert.equal(eye86?.unitChaos, 1800)
  assert.equal(eye86?.confidence?.level, 'low', 'single_reporter 应标低置信')
  assert.equal(eye86?.autoSkippedOfficialQuery, false)

  // 未鉴定 ilvl 84 守望之眼 / 未知三相珠宝不乱匹配
  assert.equal(resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '守望之眼', baseType: '三相珠宝', level: 84, unidentified: true }, identity: { name: '守望之眼', type: '三相珠宝' }, facts: { identified: false } },
    catalog
  }), null)
  assert.equal(resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '', baseType: '三相珠宝', level: 86, unidentified: true }, identity: { name: '', type: '三相珠宝' }, facts: { identified: false } },
    catalog
  }), null)

  // 唯一底材未鉴定天神之音 & 天生腐化未鉴定浮华
  const unidVoices = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '', baseType: '大型星团珠宝', unidentified: true }, identity: { name: '', type: '大型星团珠宝' }, facts: { identified: false, corrupted: false } },
    catalog
  })
  assert.equal(unidVoices?.unitChaos, 900)
  const unidAdorned = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '浮华', baseType: '赤红珠宝', unidentified: true, corrupted: true }, identity: { name: '浮华', type: '赤红珠宝' }, facts: { identified: false, corrupted: true } },
    catalog
  })
  assert.equal(unidAdorned?.unitChaos, 2400)

  // 2. 已捕获红兽（传奇黑羽之莫丽根 & 稀有深海鸣蛙 Craicic_Croaker -> craicic-chimeral）
  const beastMorrigan = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', category: '已捕获野兽', baseType: '黑羽之莫丽根' }, identity: { type: '黑羽之莫丽根', category: 'monster.beast' } },
    catalog
  })
  assert.equal(beastMorrigan?.unitChaos, 320)
  assert.equal(beastMorrigan?.category, 'beast')
  assert.equal(beastMorrigan?.autoSkippedOfficialQuery, false)

  const beastCroaker = resolveLocalPriceQuote({
    model: { item: { rarity: '稀有', category: '已捕获野兽', baseType: 'Craicic Croaker' }, identity: { type: 'Craicic Croaker', category: 'monster.beast' } },
    catalog
  })
  assert.equal(beastCroaker?.unitChaos, 145)

  // 3. 3.30 无阶级 T17 梦魇地图（tier <= 0）
  const t17 = resolveLocalPriceQuote({
    model: { item: { rarity: '普通', category: '异界地图', baseType: '梦魇地图', mapTier: 0 }, identity: { type: '梦魇地图', category: 'map' }, facts: { corrupted: false } },
    catalog
  })
  assert.equal(t17?.unitChaos, 110)
  assert.equal(t17?.category, 'map')

  // 4. 菌潮图 T16 & 菌潮毁灭图 T16
  const blighted = resolveLocalPriceQuote({
    model: { item: { rarity: '普通', category: '异界地图', baseType: '菌潮地图', mapTier: 16, blightType: 'blighted' }, identity: { type: '菌潮地图', category: 'map', discriminator: 'blighted' } },
    catalog
  })
  assert.equal(blighted?.unitChaos, 18)
  const ravaged = resolveLocalPriceQuote({
    model: { item: { rarity: '普通', category: '异界地图', baseType: '菌潮毁灭地图', mapTier: 16, blightType: 'uberblighted' }, identity: { type: '菌潮毁灭地图', category: 'map', discriminator: 'uberblighted' } },
    catalog
  })
  assert.equal(ravaged?.unitChaos, 45)

  // 5. 83+ 禁域典籍 & 83+ 先祖秘藏日志（低于 83 拦截；多派系取最高价）
  const tome83 = resolveLocalPriceQuote({
    model: { item: { rarity: '普通', baseType: '禁域典籍', areaLevel: 83 }, identity: { type: '禁域典籍', category: 'sanctum.research' } },
    catalog
  })
  assert.equal(tome83?.unitChaos, 26)
  assert.equal(resolveLocalPriceQuote({
    model: { item: { rarity: '普通', baseType: '禁域典籍', areaLevel: 82 }, identity: { type: '禁域典籍', category: 'sanctum.research' } },
    catalog
  }), null)

  const logbook83 = resolveLocalPriceQuote({
    model: {
      item: { rarity: '稀有', baseType: '先祖秘藏日志', areaLevel: 83 },
      identity: { type: '先祖秘藏日志', category: 'logbook' },
      stats: [
        { id: 'pseudo.pseudo_logbook_faction_mercenaries', label: '有日志派系：黑镰佣兵' },
        { id: 'pseudo.pseudo_logbook_faction_knights', label: '有日志派系：烈日骑士' }
      ]
    },
    catalog
  })
  assert.equal(logbook83?.unitChaos, 62, '多派系日志应命中高价值派系')

  // 6. 6L 未腐化暗金 unique6l:<slug>
  const coil6l = resolveLocalPriceQuote({
    model: { item: { rarity: '传奇', name: '雷语', baseType: '荒野锁铠', links: 6 }, identity: { name: '雷语', type: '荒野锁铠' }, facts: { identified: true, corrupted: false } },
    catalog
  })
  assert.equal(coil6l?.unitChaos, 560)

  // 7. 变体宝石：转质宝石隔离（原版不误中 alt_x）+ 启蒙 Lv3
  const penanceAltX = resolveLocalPriceQuote({
    model: { item: { rarity: '技能宝石', baseType: '忏悔烙印', gemLevel: 20, quality: 20 }, identity: { type: '忏悔烙印', displayName: '辐照之忏悔烙印', discriminator: 'alt_x', category: 'gem.activegem' }, facts: { corrupted: false } },
    catalog
  })
  assert.equal(penanceAltX?.unitChaos, 420)
  const penanceBase = resolveLocalPriceQuote({
    model: { item: { rarity: '技能宝石', baseType: '忏悔烙印', gemLevel: 20, quality: 20 }, identity: { type: '忏悔烙印', category: 'gem.activegem' }, facts: { corrupted: false } },
    catalog
  })
  assert.equal(penanceBase, null, '原版宝石严禁误命中转质宝石 alt_x 价格')

  const enlighten = resolveLocalPriceQuote({
    model: { item: { rarity: '技能宝石', baseType: '启蒙（辅）', gemLevel: 3, quality: 0 }, identity: { type: '启蒙（辅）', category: 'gem.supportgem' }, facts: { corrupted: false } },
    catalog
  })
  assert.equal(enlighten?.unitChaos, 980)
})

test('Item 708 Slice A 盲审 P1-1 回归：真实 parseItemInfo -> createPriceCheckModel 产物（model.item.itemLevel / areaLevel）端到端命中守望之眼 85/86+、83+ 禁域典籍与 83+ 日志', async () => {
  const { catalog: tradeCatalog } = await loadTradeCatalog(cnCatalogPath)
  const priceCatalog = {
    provider: 'cn-price-db',
    league: 'S31赛季',
    chaosPerDivine: 200,
    updatedAt: '2026-12-30T10:00:00.000Z',
    indexes: { exactByName: {}, uniques: {}, gems: {}, maps: {} },
    crowdsourcedByKey: {
      'unid:watchers-eye-ilvl85': {
        itemKey: 'unid:watchers-eye-ilvl85', kind: 'unidentified_unique', category: 'unique',
        nameZh: '守望之眼（2词）', nameEn: "Watcher's Eye", chaosValue: 620, sellerCount: 10, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'unid:watchers-eye-ilvl86': {
        itemKey: 'unid:watchers-eye-ilvl86', kind: 'unidentified_unique', category: 'unique',
        nameZh: '守望之眼（3词）', nameEn: "Watcher's Eye", chaosValue: 1850, sellerCount: 12, reporterCount: 5,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'sanctum:forbidden-tome:83': {
        itemKey: 'sanctum:forbidden-tome:83', kind: 'exact', category: 'seasonal',
        nameZh: '禁域典籍（83+）', nameEn: 'Forbidden Tome (Lv83+)', chaosValue: 29, sellerCount: 18, reporterCount: 4,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      },
      'logbook:83:mercenaries': {
        itemKey: 'logbook:83:mercenaries', kind: 'exact', category: 'seasonal',
        nameZh: '先祖秘藏日志·黑镰佣兵 (83+)', chaosValue: 55, sellerCount: 14, reporterCount: 3,
        confidence: 'crowdsourced', updatedAt: '2026-12-30T10:00:00.000Z'
      }
    }
  }

  // 1. 真实剪贴板文本 -> parseItemInfo -> createPriceCheckModel：仅存在 model.item.itemLevel（无 level/ilvl）
  const buildUnidEyeModel = (ilvl) => {
    const rawText = [
      '物品类别: 珠宝',
      '稀 有 度: 传奇',
      '三相珠宝',
      '--------',
      `物品等级: ${ilvl}`,
      '--------',
      '未鉴定'
    ].join('\n')
    const parsed = parseItemInfo(rawText)
    const model = createPriceCheckModel(parsed, tradeCatalog)
    assert.equal(model.item.itemLevel, ilvl)
    assert.equal(model.item.level, undefined)
    model.identity.name = '守望之眼'
    return { rawText, model }
  }

  const eye85 = buildUnidEyeModel(85)
  const quote85 = resolveLocalPriceQuote({ model: eye85.model, rawItemText: eye85.rawText, catalog: priceCatalog })
  assert.equal(quote85?.unitChaos, 620)
  assert.equal(quote85?.autoSkippedOfficialQuery, false)

  const eye86 = buildUnidEyeModel(86)
  const quote86 = resolveLocalPriceQuote({ model: eye86.model, rawItemText: eye86.rawText, catalog: priceCatalog })
  assert.equal(quote86?.unitChaos, 1850)
  assert.equal(quote86?.autoSkippedOfficialQuery, false)

  const eye84 = buildUnidEyeModel(84)
  assert.equal(resolveLocalPriceQuote({ model: eye84.model, rawItemText: eye84.rawText, catalog: priceCatalog }), null)

  // 2. 真实 83+ 禁域典籍（仅带 物品等级: 83 且 areaLevel=0 时，通过 model.item.itemLevel 兜底）
  const tomeText = [
    '物品类别: 禁域典籍',
    '稀 有 度: 普通',
    '禁域典籍',
    '--------',
    '区域等级: 83',
    '--------',
    '物品等级: 83'
  ].join('\n')
  const tomeModel = createPriceCheckModel(parseItemInfo(tomeText), tradeCatalog)
  assert.equal(tomeModel.item.itemLevel, 83)
  const tomeQuote = resolveLocalPriceQuote({ model: tomeModel, rawItemText: tomeText, catalog: priceCatalog })
  assert.equal(tomeQuote?.unitChaos, 29)

  // 若 rawItemText 缺省区域等级行、仅靠 model.item.itemLevel=83 也能正确读取
  const tomeModelNoArea = structuredClone(tomeModel)
  tomeModelNoArea.item.areaLevel = 0
  const tomeQuoteFallback = resolveLocalPriceQuote({ model: tomeModelNoArea, rawItemText: '', catalog: priceCatalog })
  assert.equal(tomeQuoteFallback?.unitChaos, 29)

  // 3. 真实 83+ 黑镰佣兵先祖秘藏日志
  const logbookText = [
    '物品类别: 先祖秘藏日志',
    '稀 有 度: 稀有',
    '远古日志',
    '先祖秘藏日志',
    '--------',
    '区域等级: 83',
    '--------',
    '物品等级: 83',
    '--------',
    '腐朽墓地',
    '黑镰佣兵',
    '区域内的怪物群大小提高 15% (implicit)'
  ].join('\n')
  const logbookModel = createPriceCheckModel(parseItemInfo(logbookText), tradeCatalog)
  const logbookQuote = resolveLocalPriceQuote({ model: logbookModel, rawItemText: logbookText, catalog: priceCatalog })
  assert.equal(logbookQuote?.unitChaos, 55)
})

test('技能宝石参考价严禁向上跨级/跨品/跨腐化错配，并修复 lowConfidence 排序与近似档位标注', () => {
  const updatedAt = '2026-12-31T04:09:09.352Z'
  const catalog = {
    provider: 'cn-price-db',
    league: 'S31赛季',
    chaosPerDivine: 301.5,
    updatedAt,
    indexes: {
      exactByName: {},
      uniques: {},
      maps: {},
      gems: {
        '瓦尔：绝命之镰': [
          {
            name: '瓦尔：绝命之镰',
            category: 'gem',
            chaosValue: 9888.1,
            gemLevel: 21,
            gemQuality: 20,
            corrupted: true,
            listingCount: 6,
            reporters: 1,
            samples: 6,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '瓦尔：优雅': [
          {
            name: '瓦尔：优雅',
            category: 'gem',
            chaosValue: 9127.5,
            gemLevel: 21,
            gemQuality: 20,
            corrupted: true,
            listingCount: 5,
            reporters: 1,
            samples: 5,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '冰霜闪现': [
          {
            name: '冰霜闪现',
            category: 'gem',
            chaosValue: 1,
            gemLevel: 1,
            gemQuality: 0,
            corrupted: false,
            listingCount: 80,
            reporters: 5,
            samples: 80,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '冰爆之冰霜闪现': [
          {
            name: '冰爆之冰霜闪现',
            category: 'gem',
            chaosValue: 4259.5,
            gemLevel: 20,
            gemQuality: 20,
            corrupted: false,
            listingCount: 8,
            reporters: 2,
            samples: 8,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          },
          {
            name: '冰爆之冰霜闪现',
            category: 'gem',
            chaosValue: 7910.5,
            gemLevel: 21,
            gemQuality: 20,
            corrupted: true,
            listingCount: 4,
            reporters: 1,
            samples: 4,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '启蒙（辅）': [
          {
            name: '启蒙（辅）',
            category: 'gem',
            chaosValue: 10,
            gemLevel: 1,
            gemQuality: 0,
            corrupted: true,
            listingCount: 2,
            reporters: 1,
            samples: 2,
            lowConfidence: true,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          },
          {
            name: '启蒙（辅）',
            category: 'gem',
            chaosValue: 1331.87,
            gemLevel: 4,
            gemQuality: 0,
            corrupted: true,
            listingCount: 15,
            reporters: 3,
            samples: 15,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '元素净化': [
          {
            name: '元素净化',
            category: 'gem',
            chaosValue: 19.5,
            gemLevel: 1,
            gemQuality: 0,
            corrupted: false,
            listingCount: 40,
            reporters: 4,
            samples: 40,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          },
          {
            name: '元素净化',
            category: 'gem',
            chaosValue: 350,
            gemLevel: 21,
            gemQuality: 20,
            corrupted: true,
            listingCount: 10,
            reporters: 2,
            samples: 10,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '电弧': [
          {
            name: '电弧',
            category: 'gem',
            chaosValue: 12,
            gemLevel: 20,
            gemQuality: 0,
            corrupted: false,
            listingCount: 30,
            reporters: 4,
            samples: 30,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          },
          {
            name: '电弧',
            category: 'gem',
            chaosValue: 300,
            gemLevel: 21,
            gemQuality: 20,
            corrupted: true,
            listingCount: 12,
            reporters: 3,
            samples: 12,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ],
        '瓦尔：惩击': [
          {
            name: '瓦尔：惩击',
            category: 'gem',
            chaosValue: 2434,
            gemLevel: 20,
            gemQuality: 20,
            corrupted: true,
            listingCount: 10,
            reporters: 3,
            samples: 10,
            lowConfidence: false,
            lastObservedAt: updatedAt,
            source: 'cn-price-db:crowdsourced'
          }
        ]
      }
    },
    crowdsourcedByKey: {
      'gem:vaal-reap:l21:q20:c1': {
        itemKey: 'gem:vaal-reap:l21:q20:c1',
        kind: 'gem',
        category: 'gem',
        nameZh: '瓦尔：绝命之镰',
        nameEn: 'Vaal Reap',
        chaosValue: 9888.1,
        sellerCount: 4,
        reporterCount: 1,
        confidence: 'single_reporter',
        updatedAt
      }
    }
  }

  const mkGemModel = ({ name, displayName = name, level = 1, quality = 0, corrupted = false, discriminator = undefined }) => ({
    item: { rarity: '技能宝石', baseType: name, gemLevel: level, quality },
    identity: { type: name, displayName, ...(discriminator ? { discriminator } : {}), category: 'gem.activegem' },
    facts: { corrupted }
  })

  // 1. 1/0c 瓦尔：绝命之镰 与 瓦尔：优雅 绝不得向上错配 21/20c
  assert.equal(
    resolveLocalPriceQuote({ model: mkGemModel({ name: '瓦尔：绝命之镰', level: 1, quality: 0, corrupted: true }), catalog }),
    null,
    '1/0c 瓦尔：绝命之镰 严禁向上错配 21/20c'
  )
  assert.equal(
    resolveLocalPriceQuote({ model: mkGemModel({ name: '瓦尔：优雅', level: 1, quality: 0, corrupted: true }), catalog }),
    null,
    '1/0c 瓦尔：优雅 严禁向上错配 21/20c'
  )

  // 2. 转质宝石 冰爆之冰霜闪现 1/0c 与 1/0 均不得向上错配 20/20 / 21/20c，亦不得退回原版 冰霜闪现 1/0
  assert.equal(
    resolveLocalPriceQuote({
      model: mkGemModel({ name: '冰霜闪现', displayName: '冰爆之冰霜闪现', level: 1, quality: 0, corrupted: true, discriminator: 'alt_x' }),
      catalog
    }),
    null,
    '冰爆之冰霜闪现 1/0c 不得向上错配 21/20c'
  )
  assert.equal(
    resolveLocalPriceQuote({
      model: mkGemModel({ name: '冰霜闪现', displayName: '冰爆之冰霜闪现', level: 1, quality: 0, corrupted: false, discriminator: 'alt_x' }),
      catalog
    }),
    null,
    '冰爆之冰霜闪现 1/0 不得向上错配 20/20 或错落原版冰霜闪现'
  )

  // 3. 启蒙（辅）1/0c 精确命中低置信 10 C，不被可靠 4/0c (1331.87 C) 反杀
  const enlighten1c = resolveLocalPriceQuote({
    model: mkGemModel({ name: '启蒙（辅）', level: 1, quality: 0, corrupted: true }),
    catalog
  })
  assert.equal(enlighten1c?.unitChaos, 10)
  assert.equal(enlighten1c?.approximateMatch, false)
  assert.equal(enlighten1c?.confidence?.level, 'low')

  // 4. 元素净化 1/0c 严格腐化隔离：不向上跳 21/20c，也不把废瓦 1/0c 错按未腐化 1/0 估价；未腐化 1/0 仍精确命中
  assert.equal(
    resolveLocalPriceQuote({ model: mkGemModel({ name: '元素净化', level: 1, quality: 0, corrupted: true }), catalog }),
    null,
    '元素净化 1/0c 不得向上跳 21/20c 或跨腐化套用未腐化 1/0'
  )
  const purity1 = resolveLocalPriceQuote({
    model: mkGemModel({ name: '元素净化', level: 1, quality: 0, corrupted: false }),
    catalog
  })
  assert.equal(purity1?.unitChaos, 19.5)
  assert.equal(purity1?.approximateMatch, false)

  // 5. 正常 21/20c 精确命中
  const vaalReap21 = resolveLocalPriceQuote({
    model: mkGemModel({ name: '瓦尔：绝命之镰', level: 21, quality: 20, corrupted: true }),
    catalog
  })
  assert.equal(vaalReap21?.unitChaos, 9888.1)
  assert.equal(vaalReap21?.approximateMatch, false)
  assert.equal(vaalReap21?.approximateVariantLabel, '')
  assert.equal(vaalReap21?.confidence?.level, 'low', 'single_reporter 众包 21/20c 应保留低置信')

  // 6. 合理向下档位保守估值：20/20 命中 20/0，21/20c 命中 20/20c，并携带近似档位标签
  const arc2020 = resolveLocalPriceQuote({
    model: mkGemModel({ name: '电弧', level: 20, quality: 20, corrupted: false }),
    catalog
  })
  assert.equal(arc2020?.unitChaos, 12)
  assert.equal(arc2020?.approximateMatch, true)
  assert.equal(arc2020?.approximateVariantLabel, '20/0')
  assert.equal(arc2020?.confidence?.level, 'low')
  assert.match(arc2020?.confidence?.reason || '', /按 20\/0 估算/)

  const vaalSmite21 = resolveLocalPriceQuote({
    model: mkGemModel({ name: '瓦尔：惩击', level: 21, quality: 20, corrupted: true }),
    catalog
  })
  assert.equal(vaalSmite21?.unitChaos, 2434)
  assert.equal(vaalSmite21?.approximateMatch, true)
  assert.equal(vaalSmite21?.approximateVariantLabel, '20/20c')
  assert.equal(vaalSmite21?.confidence?.level, 'low')

  // 7. 前端 PriceCheckOverlayView 简洁展示近似档位元信息
  const vueSource = readFileSync(
    new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url),
    'utf8'
  )
  assert.match(vueSource, /quote\.approximateMatch[\s\S]*?按 \$\{quote\.approximateVariantLabel\} 估算/, '非精确参考价应在参考价元信息中简洁标明参考档位')
})
