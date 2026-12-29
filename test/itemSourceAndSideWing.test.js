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
  BOSS_PROFIT_CATALOG,
  findBossVariantById,
  flattenBossVariants
} from '../shared/bossProfitCatalog.js'
import { calculateBossVariantProfit } from '../shared/bossProfitCalculator.js'
import {
  ITEM_SOURCE_KINDS,
  ITEM_SOURCE_SCHEMA_VERSION,
  buildBossProfitReverseIndex,
  evaluateBossMatchesWithProfit,
  formatBossDropRateText,
  lookupBossProfitMatchesByNames,
  parseBossProfitStoredOverrides,
  resolveItemSourceForModel
} from '../shared/itemSource.js'
import { BossProfitService } from '../electron/modules/bossProfit/service.js'
import {
  PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
  getPriceCheckOverlayBounds,
  getPriceCheckOverlayWingBounds
} from '../electron/modules/priceCheck/overlayPosition.js'
import { PriceCheckOverlaySizeController } from '../electron/modules/priceCheck/overlaySize.js'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

function createModel({
  rarity = '传奇',
  category = 'accessory.amulet',
  categoryLabel = '护身符',
  name = '',
  queryName = '',
  displayName = '',
  type = '',
  queryType = '',
  baseType = '',
  unidentified = false,
  identityResolution = null
} = {}) {
  return {
    item: {
      rarity,
      category: categoryLabel,
      name: name || displayName || queryName,
      baseType: baseType || type || queryType,
      itemLevel: 85,
      unidentified
    },
    identity: {
      name: name || queryName,
      type: type || baseType,
      ...(queryName ? { queryName } : {}),
      ...(queryType ? { queryType } : {}),
      ...(displayName ? { displayName } : {}),
      category,
      categoryLabel,
      nameEnabled: true
    },
    ...(identityResolution ? { identityResolution } : {}),
    flags: { unidentified },
    facts: { identified: !unidentified },
    properties: [],
    stats: [],
    unknownStats: []
  }
}

test('Boss 利润倒排索引：全量 134 项独立掉落中/英文均 O(1) 命中，且无底材/稀有物品误配', () => {
  const index = buildBossProfitReverseIndex(BOSS_PROFIT_CATALOG)
  const uniqueDrops = new Map()
  for (const variant of flattenBossVariants(BOSS_PROFIT_CATALOG)) {
    for (const drop of variant.drops) {
      if (!uniqueDrops.has(drop.itemKey)) uniqueDrops.set(drop.itemKey, drop)
    }
  }
  assert.equal(uniqueDrops.size, 134)

  for (const drop of uniqueDrops.values()) {
    const isUnique = ['catalog_unique', 'trade_unidentified', 'trade_special'].includes(drop.pricingPolicy)
    const isGem = drop.pricingPolicy === 'catalog_gem_lv1'
    const rarity = isUnique ? '传奇' : (isGem ? '宝石' : '通货')
    const category = isUnique ? 'accessory' : (isGem ? 'gem' : 'currency')

    const enHits = lookupBossProfitMatchesByNames({ names: [drop.nameEn], rarity, category, index })
    assert.ok(enHits.length > 0, `英文名未命中: ${drop.nameEn}`)
    assert.ok(enHits.some((m) => m.itemKey === drop.itemKey), `英文名未命中自身 itemKey: ${drop.itemKey}`)

    const cnHits = lookupBossProfitMatchesByNames({ names: [drop.nameCn], rarity, category, index })
    assert.ok(cnHits.length > 0, `中文名未命中: ${drop.nameCn}`)
    assert.ok(cnHits.some((m) => m.itemKey === drop.itemKey), `中文名未命中自身 itemKey: ${drop.itemKey}`)
  }

  // 多变体、双语与装饰符清洗场景
  const ashesCn = resolveItemSourceForModel(createModel({ name: '秽生 群星之灰', baseType: '黑曜护身符' }))
  assert.equal(ashesCn?.schemaVersion, ITEM_SOURCE_SCHEMA_VERSION)
  assert.equal(ashesCn?.primaryKind, ITEM_SOURCE_KINDS.BOSS_DROP)
  assert.deepEqual(ashesCn?.bossProfitMatches.map((m) => m.variantId), ['eater:normal', 'eater:uber'])
  assert.equal(ashesCn?.badgeText, 'Boss 掉落 · 灭界者 2~4%')

  const nimisEn = resolveItemSourceForModel(createModel({
    rarity: 'Unique',
    category: 'accessory.ring',
    name: '<<set:MS>>Nimis',
    queryName: 'Nimis',
    baseType: 'Topaz Ring'
  }))
  assert.deepEqual(nimisEn?.bossProfitMatches.map((m) => m.variantId), ['eater:uber'])
  assert.equal(nimisEn?.badgeText, 'Boss 掉落 · 终极灭界者 ≈2%')

  const dominance = resolveItemSourceForModel(createModel({
    rarity: '通货',
    category: 'currency',
    categoryLabel: '通货',
    name: '统御宝珠',
    type: '统御宝珠',
    baseType: '统御宝珠'
  }))
  assert.equal(dominance?.bossProfitMatches.length, 11)
  assert.match(dominance?.badgeText || '', /^Boss 掉落 · 塑界者等 \d+ 处$/)

  const awakenedEnlighten = resolveItemSourceForModel(createModel({
    rarity: '宝石',
    category: 'gem.supportgem',
    categoryLabel: '辅助宝石',
    name: '启蒙(强辅)',
    type: '启蒙（强辅）'
  }))
  assert.deepEqual(awakenedEnlighten?.bossProfitMatches.map((m) => m.variantId), ['maven:normal', 'maven:uber'])

  // 语义防误配：传奇近卫「启蒙」与普通辅助宝石「启蒙」绝不能误配「启蒙（强辅）」
  assert.equal(resolveItemSourceForModel(createModel({
    rarity: '传奇',
    category: 'weapon.mace',
    categoryLabel: '单手锤',
    name: '启蒙',
    baseType: '近卫锤'
  })), null)
  assert.equal(resolveItemSourceForModel(createModel({
    rarity: '宝石',
    category: 'gem.supportgem',
    categoryLabel: '辅助宝石',
    name: '启蒙',
    type: '启蒙'
  })), null)

  // 语义防误配：世界掉落暗金与普通黄装底材必须返回 null
  assert.equal(resolveItemSourceForModel(createModel({ name: '猎首', queryName: 'Headhunter', baseType: '皮革腰带' })), null)
  assert.equal(resolveItemSourceForModel(createModel({ rarity: '稀有', name: '无畏之星', baseType: '黑曜护身符' })), null)
  assert.equal(resolveItemSourceForModel(createModel({ rarity: '稀有', name: '裂空者', baseType: '狱炎重剑' })), null)
})

test('未鉴定暗金兼容：多候选待选时返回 null，单候选或选定后立即产出 itemSource', () => {
  const ambiguous = createModel({
    rarity: '传奇',
    category: 'jewel',
    categoryLabel: '珠宝',
    name: '',
    baseType: '三相珠宝',
    unidentified: true,
    identityResolution: {
      required: true,
      baseType: '三相珠宝',
      candidates: [
        { key: '守望之眼\u0000三相珠宝', name: '守望之眼', baseType: '三相珠宝' },
        { key: '崇高愿景\u0000三相珠宝', name: '崇高愿景', baseType: '三相珠宝' }
      ]
    }
  })
  assert.equal(resolveItemSourceForModel(ambiguous), null)

  // 玩家在浮窗点击选择「守望之眼」后
  const resolved = createModel({
    rarity: '传奇',
    category: 'jewel',
    categoryLabel: '珠宝',
    name: '守望之眼',
    baseType: '三相珠宝',
    unidentified: true,
    identityResolution: {
      required: false,
      baseType: '三相珠宝',
      selectedKey: '守望之眼\u0000三相珠宝',
      candidates: ambiguous.identityResolution.candidates
    }
  })
  const source = resolveItemSourceForModel(resolved)
  assert.ok(source?.matched)
  assert.deepEqual(source.bossProfitMatches.map((m) => m.variantId), [
    'elder:normal',
    'uber-elder:normal',
    'uber-elder:uber'
  ])

  // 单底材自动确定的未鉴定暗金（如无尽呢喃 / 海晶护符）
  const singleCandidate = createModel({
    rarity: '传奇',
    category: 'accessory.amulet',
    name: '无尽呢喃',
    baseType: '海晶护符',
    unidentified: true,
    identityResolution: { required: false, baseType: '海晶护符', candidates: [{ key: 'k', name: '无尽呢喃', baseType: '海晶护符' }] }
  })
  const singleSource = resolveItemSourceForModel(singleCandidate)
  assert.ok(singleSource?.matched)
  assert.equal(singleSource.bossProfitMatches.length, 4)
})

test('BossProfitService.getCachedSnapshotSync：纯内存零网络、作用域裁剪、30 分钟实价优先与无缓存降级', () => {
  const nowMs = 1_700_000_000_000
  const mockCatalog = {
    provider: 'cn-price-db',
    chaosPerDivine: 200,
    updatedAt: '2026-12-29T08:00:00.000Z',
    stale: false,
    snapshotAvailable: true,
    indexes: {
      exactByName: {
        'screaming invitation': { chaosValue: 160, icon: 'icon-invite' },
        'devouring fragment': { chaosValue: 100, icon: 'icon-frag' },
        'eldritch chaos orb': { chaosValue: 40 },
        'eldritch orb of annulment': { chaosValue: 25 },
        'eldritch exalted orb': { chaosValue: 30 },
        'orb of conflict': { chaosValue: 120 },
        'exceptional eldritch ichor': { chaosValue: 50 }
      },
      uniques: {
        'ashes of the stars::onyx amulet': [{ chaosValue: 1000, corrupted: false, links: 0 }],
        'nimis::topaz ring': [{ chaosValue: 12000, corrupted: false, links: 0 }],
        'melding of the flesh::cobalt jewel': [{ chaosValue: 200, corrupted: false, links: 0 }]
      },
      gems: {},
      maps: {},
      uniqueMaps: {}
    }
  }

  const service = new BossProfitService({
    server: { id: 'cn', label: '国服' },
    cnPriceDbProvider: {
      getCachedCatalogSync: () => mockCatalog,
      fetchLeaguePrices: async () => {
        throw new Error('热路径禁止调用 fetchLeaguePrices')
      }
    },
    now: () => nowMs
  })
  service.tradeCacheLoaded = true
  service.setTradeCacheEntries('S30', {
    'unid:forbidden-flesh': { chaosValue: 2400, checkedAtMs: nowMs - 60_000, listingCount: 12 },
    'unique:ashes-of-the-stars': { chaosValue: 9999, checkedAtMs: nowMs - 40 * 60_000 } // 超过 30 分钟应自动失效
  })

  const ctx = service.getCachedSnapshotSync({ league: 'S30', variantIds: ['eater:normal'] })
  assert.equal(ctx.serverId, 'cn')
  assert.equal(ctx.league, 'S30')
  assert.equal(ctx.chaosPerDivine, 200)
  assert.equal(ctx.catalogAvailable, true)
  // 命中变体的 30 分钟内 trade 缓存生效，过期 trade 缓存自动回退到共享价格库
  assert.equal(ctx.priceMap['unid:forbidden-flesh']?.source, 'trade')
  assert.equal(ctx.priceMap['unid:forbidden-flesh']?.chaosValue, 2400)
  assert.equal(ctx.priceMap['unique:ashes-of-the-stars']?.source, 'catalog')
  assert.equal(ctx.priceMap['unique:ashes-of-the-stars']?.chaosValue, 1000)
  // 作用域裁剪：不应混入其他未请求 Boss（如 eater:uber 的 Nimis）
  assert.equal(ctx.priceMap['unique:nimis'], undefined)

  // 同口径计算验证：evaluateBossMatchesWithProfit 与 calculateBossVariantProfit 100% 一致
  const customOverrides = {
    itemPrices: { 'exact:screaming-invitation': 180 },
    dropRates: { 'eater:normal::unique:ashes-of-the-stars': 3.5 },
    durations: { 'eater:normal': 60 },
    chaosPerDivine: 180,
    minDropChaos: 10
  }
  const source = resolveItemSourceForModel(
    createModel({ name: '群星之灰', baseType: '黑曜护身符' }),
    { bossProfitContext: ctx }
  )
  const evaluated = evaluateBossMatchesWithProfit(
    source.bossProfitMatches.filter((m) => m.variantId === 'eater:normal'),
    { bossProfitContext: ctx, overrides: JSON.stringify(customOverrides) }
  )
  const direct = calculateBossVariantProfit(findBossVariantById('eater:normal'), {
    priceMap: ctx.priceMap,
    overrides: parseBossProfitStoredOverrides(customOverrides),
    chaosPerDivine: ctx.chaosPerDivine,
    minDropChaos: 10
  })
  assert.equal(evaluated.length, 1)
  assert.equal(evaluated[0].profitReady, true)
  assert.equal(evaluated[0].cacheMissing, false)
  assert.equal(evaluated[0].effectiveDropRatePct, 3.5)
  assert.equal(evaluated[0].isManualRate, true)
  assert.equal(evaluated[0].dropRateText, '3.5%')
  assert.equal(evaluated[0].profit.ticketCostChaos, direct.ticketCostChaos)
  assert.equal(evaluated[0].profit.expectedValueChaos, direct.expectedValueChaos)
  assert.equal(evaluated[0].profit.profitChaos, direct.profitChaos)
  assert.equal(evaluated[0].profit.roiPct, direct.roiPct)
  assert.equal(evaluated[0].profit.divinesPerHour, direct.divinesPerHour)

  // 无缓存降级测试：绝不虚构价格
  const emptyService = new BossProfitService({
    server: { id: 'international', label: '国际服' },
    poeNinjaPriceProvider: {
      getCachedCatalogSync: () => null,
      fetchLeaguePrices: async () => {
        throw new Error('禁止联网')
      }
    }
  })
  const emptyCtx = emptyService.getCachedSnapshotSync({ league: 'Standard', variantIds: ['eater:uber'] })
  assert.equal(emptyCtx.catalogAvailable, false)
  assert.deepEqual(emptyCtx.priceMap, {})
  const degraded = evaluateBossMatchesWithProfit(
    lookupBossProfitMatchesByNames({ names: ['Nimis'], rarity: 'Unique' }),
    { bossProfitContext: emptyCtx }
  )
  assert.equal(degraded[0].cacheMissing, true)
  assert.equal(degraded[0].profitReady, false)

  // 其他 Boss 存在手动改价时，不得掩盖当前 Boss 的缺缓存状态
  const degradedWithOtherOverride = evaluateBossMatchesWithProfit(
    lookupBossProfitMatchesByNames({ names: ['Nimis'], rarity: 'Unique' }),
    {
      bossProfitContext: emptyCtx,
      overrides: { itemPrices: { 'exact:the-mavens-writ': 220 } }
    }
  )
  assert.equal(degradedWithOtherOverride[0].cacheMissing, true)
  assert.equal(degradedWithOtherOverride[0].profitReady, false)
})

test('同窗侧翼 4K/多屏左右避让与主面板宽度持久化严格隔离', () => {
  // 1. 4K 屏幕左侧区域 -> 优先向右展开，主面板原地不动
  const workArea4K = { x: 0, y: 0, width: 3840, height: 2100 }
  const rightWing = getPriceCheckOverlayWingBounds({
    mainBounds: { x: 800, width: 600 },
    workArea: workArea4K,
    expanded: true
  })
  assert.equal(rightWing.wingSide, 'right')
  assert.equal(rightWing.x, 800)
  assert.equal(rightWing.width, 600 + PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  assert.equal(rightWing.mainWidth, 600)

  // 2. 4K 屏幕右侧贴边 -> 自动向左展开，x 左移 wingExtraWidth，主面板视觉原地不动且不越界
  const leftWing = getPriceCheckOverlayWingBounds({
    mainBounds: { x: 3220, width: 600 },
    workArea: workArea4K,
    expanded: true
  })
  assert.equal(leftWing.wingSide, 'left')
  assert.equal(leftWing.x, 3220 - PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  assert.equal(leftWing.x + leftWing.width, 3820)
  assert.ok(leftWing.x >= workArea4K.x && leftWing.x + leftWing.width <= workArea4K.width)

  // 3. 副屏负坐标 clamp 验证
  const secondaryArea = { x: -1920, y: 0, width: 1920, height: 1040 }
  const secLeft = getPriceCheckOverlayWingBounds({
    mainBounds: { x: -620, width: 600 },
    workArea: secondaryArea,
    expanded: true
  })
  assert.equal(secLeft.wingSide, 'left')
  assert.equal(secLeft.x, -620 - PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  assert.ok(secLeft.x >= secondaryArea.x && secLeft.x + secLeft.width <= secondaryArea.x + secondaryArea.width)

  // 4. OverlayManager 侧翼展开/拖拽/收起宽度持久化隔离验证
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const savedSizes = []
  let bounds = { x: 1300, y: 0, width: 580, height: 1040 }
  const listeners = new Map()
  const fakeWindow = {
    webContents: { send() {}, setBackgroundThrottling() {}, isDestroyed: () => false, isCrashed: () => false, on() {} },
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => {
      bounds = { ...next }
      // 模拟某些平台 setBounds 同步触发 will-resize
      for (const fn of listeners.get('will-resize') || []) fn({}, { ...next })
    },
    setMinimumSize() {},
    setMaximumSize() {},
    setOpacity() {},
    setFocusable() {},
    setIgnoreMouseEvents() {},
    setAlwaysOnTop() {},
    showInactive() {},
    hide() {},
    focus() {},
    on: (ev, fn) => {
      const list = listeners.get(ev) || []
      list.push(fn)
      listeners.set(ev, list)
    },
    once() {},
    loadFile: () => Promise.resolve(),
    destroy() {}
  }

  const sizeController = new PriceCheckOverlaySizeController({
    load: () => ({ width: 580 }),
    save: (size) => savedSizes.push(size),
    schedule: (cb) => { cb(); return 1 },
    cancel: () => {}
  })

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    structuredClone,
    createLoadAwarePublisher,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    loadPriceCheckOverlaySize: () => ({ width: 560 }),
    savePriceCheckOverlaySize: () => {},
    PriceCheckOverlayPresentation,
    getPriceCheckOverlayBounds,
    getPriceCheckOverlayWingBounds,
    PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle,
    screen: {
      getCursorScreenPoint: () => ({ x: 1200, y: 400 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
    }
  })

  const manager = new Manager({ sizeController })
  manager.window = fakeWindow
  manager.ready = true
  manager.presentation = new PriceCheckOverlayPresentation(fakeWindow)
  manager.ensureWindow = () => false
  manager.startCursorMonitor = () => {}
  // 绑定真实 will-resize 监听器逻辑（通过模拟 ensureWindow 绑定）
  fakeWindow.on('will-resize', (_ev, newBounds) => {
    if (manager.window !== fakeWindow || manager.programmaticResize) return
    if (manager.sideWing.expanded && manager.sideWing.extraWidth > 0) {
      const mainWidth = Math.max(320, Math.round(Number(newBounds?.width) - manager.sideWing.extraWidth))
      manager.sideWing.mainWidth = mainWidth
      manager.sizeController.queueUserResize({ ...newBounds, width: mainWidth })
      return
    }
    manager.sizeController.queueUserResize(newBounds)
  })

  // 展开侧翼（x=1300, width=580 -> 右侧仅剩 40px，自动向左展开）
  const expandedState = manager.setSideWingExpanded(true)
  assert.equal(expandedState.expanded, true)
  assert.equal(expandedState.side, 'left')
  assert.equal(bounds.width, 580 + PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  assert.equal(bounds.x, 1300 - PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  // 程序展开侧翼绝不污染持久化宽度
  assert.deepEqual(savedSizes, [])

  // 用户在展开态手工拖拽窗口到 940px -> 仅持久化主面板宽度 (940 - 294 = 646)
  for (const fn of listeners.get('will-resize') || []) fn({}, { ...bounds, width: 940 })
  assert.deepEqual(savedSizes, [{ width: 646 }])

  // 收起侧翼 -> 精准恢复主面板宽度 646，且因 1300 + 646 > 1920 自动右缘钳制到 1274 防出屏
  const collapsedState = manager.setSideWingExpanded(false)
  assert.equal(collapsedState.expanded, false)
  assert.equal(bounds.width, 646)
  assert.equal(bounds.x, 1920 - 646)
})

test('P1-1 回归：点击侧翼 × 收起后，鼠标停在原侧翼区域 160ms 内不误关查价主窗，移入主窗后恢复正常离区监测', () => {
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  let nowMs = 1_700_000_000_000
  let cursor = { x: 400, y: 300 }
  let bounds = { x: 200, y: 0, width: 560, height: 1040 }
  let pollFn = null
  const closeReasons = []

  const fakeWindow = {
    webContents: { send() {}, setBackgroundThrottling() {}, isDestroyed: () => false, isCrashed: () => false, on() {} },
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => { bounds = { ...next } },
    setMinimumSize() {},
    setMaximumSize() {},
    setOpacity() {},
    setFocusable() {},
    setIgnoreMouseEvents() {},
    setAlwaysOnTop() {},
    showInactive() {},
    hide() {},
    focus() {},
    on() {},
    once() {},
    destroy() {}
  }

  const FakeDate = class extends Date {
    static now() { return nowMs }
  }

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    Date: FakeDate,
    structuredClone,
    setInterval: (fn) => { pollFn = fn; return { unref() {} } },
    clearInterval: () => { pollFn = null },
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    createLoadAwarePublisher,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    loadPriceCheckOverlaySize: () => ({ width: 560 }),
    savePriceCheckOverlaySize: () => {},
    PriceCheckOverlayPresentation,
    getPriceCheckOverlayBounds,
    getPriceCheckOverlayWingBounds,
    PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
    cursorInsideBounds: (point, rect) => (
      point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height
    ),
    hasLeftPriceCheckIntent: (point, anchor, rect, entered) => {
      if (entered) return true
      const dx = point.x - anchor.x
      const dy = point.y - anchor.y
      return Math.hypot(dx, dy) > 120
    },
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle,
    screen: {
      getCursorScreenPoint: () => ({ ...cursor }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
    }
  })

  const manager = new Manager({
    onClose: (reason) => closeReasons.push(reason)
  })
  manager.window = fakeWindow
  manager.ready = true
  manager.presentation = {
    isVisible: () => true,
    isInteractive: () => true,
    beginDisplay: () => ({ generation: 1, needsReveal: false }),
    park() {},
    destroy() {}
  }
  manager.ensureWindow = () => false
  manager.create({ status: 'ready', model: {} }, { reposition: false })

  // 1. 鼠标先进入主窗（模拟点击来源徽章展开侧翼），再移动到右侧侧翼右上角 ×
  cursor = { x: 420, y: 120 }
  pollFn()
  assert.equal(manager.cursorEnteredWindow, true)

  const expanded = manager.setSideWingExpanded(true)
  assert.equal(expanded.expanded, true)
  assert.equal(expanded.side, 'right')
  assert.equal(bounds.width, 560 + PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)

  // 鼠标位于右侧侧翼右上角 ×（新主窗收起后该点位于 bounds 外）
  cursor = { x: 200 + 560 + 260, y: 36 }
  pollFn()
  assert.equal(closeReasons.length, 0)

  // 2. 点击 × 收起侧翼
  const collapsed = manager.setSideWingExpanded(false)
  assert.equal(collapsed.expanded, false)
  assert.equal(bounds.width, 560)
  assert.equal(manager.cursorEnteredWindow, false)

  // 3. 收起后鼠标仍停在原 × 处，推进 400ms（远超原 160ms）必须保持主窗不关闭
  nowMs += 100; pollFn()
  nowMs += 100; pollFn()
  nowMs += 100; pollFn()
  nowMs += 100; pollFn()
  assert.deepEqual(closeReasons, [])

  // 4. 即使超过 900ms 宽限期，鼠标停在原地不动看价格也不误关
  nowMs += 700; pollFn()
  nowMs += 200; pollFn()
  assert.deepEqual(closeReasons, [])

  // 5. 鼠标移回主窗内后，立即清零宽限并恢复正常离区监测
  cursor = { x: 400, y: 300 }
  pollFn()
  assert.equal(manager.cursorEnteredWindow, true)
  assert.equal(manager.sideWingCollapseGraceUntil, 0)

  // 6. 此后再移出主窗并超过 160ms，应正常触发 POINTER_LEAVE 关闭
  cursor = { x: 1400, y: 300 }
  pollFn()
  nowMs += 180
  pollFn()
  assert.deepEqual(closeReasons, [PRICE_CHECK_OVERLAY_CLOSE_REASONS.POINTER_LEAVE])
})

test('P1-2 回归：同次查价状态流转与重搜不递增 sideWingSessionId，且视图 watch 签名不含 state.status', () => {
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const sentMeta = []
  let bounds = { x: 200, y: 0, width: 560, height: 1040 }
  const fakeWindow = {
    webContents: {
      send: (_ch, _snap, meta) => sentMeta.push(meta),
      setBackgroundThrottling() {},
      isDestroyed: () => false,
      isCrashed: () => false,
      on() {}
    },
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => { bounds = { ...next } },
    setMinimumSize() {},
    setMaximumSize() {},
    setOpacity() {},
    setFocusable() {},
    setIgnoreMouseEvents() {},
    setAlwaysOnTop() {},
    showInactive() {},
    hide() {},
    focus() {},
    on() {},
    once() {},
    destroy() {}
  }

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    structuredClone,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    createLoadAwarePublisher: () => ({ publish: (_wc, fn) => fn(), dispose() {} }),
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    loadPriceCheckOverlaySize: () => ({ width: 560 }),
    savePriceCheckOverlaySize: () => {},
    PriceCheckOverlayPresentation,
    getPriceCheckOverlayBounds,
    getPriceCheckOverlayWingBounds,
    PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle,
    screen: {
      getCursorScreenPoint: () => ({ x: 400, y: 300 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
    }
  })

  const manager = new Manager()
  manager.window = fakeWindow
  manager.ready = true
  manager.rendererMounted = true
  manager.presentation = {
    isVisible: () => true,
    isInteractive: () => true,
    beginDisplay: () => ({ generation: 1, needsReveal: false }),
    park() {},
    destroy() {}
  }
  manager.ensureWindow = () => false

  // 新查价（reposition: true）开启会话 1
  manager.create({ status: 'loading', model: {} }, { reposition: true })
  const session1 = manager.getPresentation().sideWingSessionId
  assert.ok(session1 >= 1)

  // 流式更新 loading -> ready 不递增 sideWingSessionId
  manager.update({ status: 'ready', model: {} })
  assert.equal(manager.getPresentation().sideWingSessionId, session1)

  // 同窗点击「搜索」重跑（reposition: false）不递增 sideWingSessionId
  manager.create({ status: 'loading', model: {} }, { reposition: false })
  assert.equal(manager.getPresentation().sideWingSessionId, session1)

  // 再次热键查价新物品（reposition: true）递增到会话 2
  manager.create({ status: 'loading', model: {} }, { reposition: true })
  const session2 = manager.getPresentation().sideWingSessionId
  assert.equal(session2, session1 + 1)

  // 关闭复原也递增会话 ID
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER)
  assert.equal(manager.sideWingSessionId, session2 + 1)
  assert.equal(sentMeta.at(-1)?.sideWingSessionId, session2 + 1)

  // 视图代码静态核查：watch 签名不得拼入 state.value?.status，且监听 sideWingSessionId 复位
  const viewSource = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  const watchBlock = viewSource.match(/watch\(\s*\(\)\s*=>\s*\{[\s\S]*?\},\s*\(sig\)/)?.[0] || ''
  assert.ok(watchBlock.length > 0)
  assert.doesNotMatch(watchBlock, /state\.value\?\.status/)
  assert.match(viewSource, /sideWingSessionId/)

  // 联动静态核查：ValuableBasesView 与 BossProfitPanel 均监听 focusToken / focusSeq
  const basesSource = readFileSync(new URL('../src/domains/valuableBases/ValuableBasesView.vue', import.meta.url), 'utf8')
  const panelSource = readFileSync(new URL('../src/domains/valuableBases/BossProfitPanel.vue', import.meta.url), 'utf8')
  assert.match(basesSource, /focusSeq/)
  assert.match(basesSource, /:focus-token="bossFocusToken"/)
  assert.match(panelSource, /focusToken/)
})

test('IPC 路由与国际服只读策略：price-check-overlay-side-wing 放行，bossProfit 跳转携带 bossId', async () => {
  // 国际服只读通道策略放行侧翼 IPC
  assert.equal(serverChannelFailure(serverContext('international'), 'price-check-overlay-side-wing'), null)

  // 验证 registerPriceCheckHandlers 路由映射（通过源码逻辑模拟 ipcMain）
  const ipcSource = readFileSync(new URL('../electron/modules/ipc/priceCheck.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('export function', 'function')

  const handlers = new Map()
  const navCalls = []
  let closedCount = 0
  let activatedSource = ''
  const register = vm.runInNewContext(`${ipcSource}\nregisterPriceCheckHandlers`, {
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: {
      on() {},
      handle: (ch, fn) => handlers.set(ch, fn)
    },
    CHAOS_ERROR_CODES: { SESSION_EXPIRED: 'SESSION_EXPIRED' },
    serializeChaosError: (e) => ({ message: e?.message || '' }),
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    reportPriceCheckError: async () => ({ success: true })
  })

  const mockService = {
    closeOverlay: () => { closedCount += 1 },
    setOverlaySideWing: (payload) => ({ expanded: Boolean(payload.expanded), side: 'right', extraWidth: 294, mainWidth: 560 })
  }
  const mockMainWin = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (ch, route) => navCalls.push({ ch, route })
    }
  }
  register(mockService, {
    getMainWindow: () => mockMainWin,
    windowActivation: { activateMain: async ({ source }) => { activatedSource = source } }
  })

  const sideRes = await handlers.get('price-check-overlay-side-wing')({}, { expanded: true })
  assert.equal(sideRes.success, true)
  assert.equal(sideRes.data.expanded, true)

  const jumpRes = await handlers.get('price-check-open-main-route')({}, { target: 'bossProfit', bossId: 'eater:uber' })
  assert.equal(jumpRes.success, true)
  assert.equal(closedCount, 1)
  assert.equal(activatedSource, 'price-check-boss-profit-link')
  assert.deepEqual(JSON.parse(JSON.stringify(navCalls.at(-1))), {
    ch: 'price-check:navigate-main',
    route: { path: '/valuable-bases', query: { tab: 'boss-profit', bossId: 'eater:uber', focusSeq: '1' } }
  })

  // P1-3 回归：连续二次点击同一 bossId 必须生成递增 focusSeq 令牌，避免 Vue Router 忽略同 URL 导航
  const jumpRes2 = await handlers.get('price-check-open-main-route')({}, { target: 'bossProfit', bossId: 'eater:uber' })
  assert.equal(jumpRes2.success, true)
  assert.equal(closedCount, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(navCalls.at(-1))), {
    ch: 'price-check:navigate-main',
    route: { path: '/valuable-bases', query: { tab: 'boss-profit', bossId: 'eater:uber', focusSeq: '2' } }
  })

  // 非法 bossId 被安全过滤
  await handlers.get('price-check-open-main-route')({}, { target: 'bossProfit', bossId: '../bad?x=1' })
  assert.deepEqual(JSON.parse(JSON.stringify(navCalls.at(-1))), {
    ch: 'price-check:navigate-main',
    route: { path: '/valuable-bases', query: { tab: 'boss-profit' } }
  })

  // 向后兼容旧字符串 target
  await handlers.get('price-check-open-main-route')({}, 'account')
  assert.deepEqual(JSON.parse(JSON.stringify(navCalls.at(-1))), {
    ch: 'price-check:navigate-main',
    route: { path: '/settings', query: { tab: 'general', section: 'account' } }
  })
})

test('SSR 渲染验证：查价浮窗来源徽章、同窗侧翼展开（右/左）及无来源静默隐藏', async () => {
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
    const mod = await server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')
    const Component = mod.default

    const bossCtx = {
      serverId: 'cn',
      league: 'S30',
      provider: 'cn-price-db',
      chaosPerDivine: 200,
      catalogAvailable: true,
      catalogStale: false,
      priceMap: {
        'exact:screaming-invitation': { chaosValue: 160, source: 'catalog' },
        'exact:devouring-fragment': { chaosValue: 100, source: 'catalog' },
        'unique:ashes-of-the-stars': { chaosValue: 1000, source: 'catalog' },
        'unique:nimis': { chaosValue: 12000, source: 'catalog' },
        'exact:orb-of-conflict': { chaosValue: 120, source: 'catalog' },
        'exact:eldritch-chaos-orb': { chaosValue: 40, source: 'catalog' }
      }
    }
    const model = createModel({ name: '群星之灰', baseType: '黑曜护身符' })
    const itemSource = resolveItemSourceForModel(model, { bossProfitContext: bossCtx })
    const previewState = { status: 'ready-to-query', league: 'S30', model, itemSource }

    const render = async (props) => {
      const app = createSSRApp({ render: () => h(Component, props) })
      app.use(createPinia())
      return load(await renderToString(app))
    }

    // 1. 收起态：显示紧凑来源徽章，不渲染侧翼
    const $collapsed = await render({ previewMode: true, previewState, previewWingExpanded: false })
    assert.equal($collapsed('.source-pill').length, 1)
    assert.match($collapsed('.source-pill').text(), /Boss 掉落 · 灭界者 2~4%/)
    assert.equal($collapsed('.source-wing').length, 0)

    // 2. 右侧展开态：渲染同窗侧翼、2 个灭界者难度变体卡片与跳转按钮
    const $right = await render({ previewMode: true, previewState, previewWingExpanded: true, previewWingSide: 'right' })
    assert.equal($right('.overlay-frame.has-side-wing.wing-right').length, 1)
    assert.equal($right('.source-wing').length, 1)
    assert.equal($right('.boss-card').length, 2)
    assert.match($right('.source-wing').text(), /灭界者/)
    assert.match($right('.source-wing').text(), /在行情 → Boss 利润中查看/)

    // 3. 左侧展开态
    const $left = await render({ previewMode: true, previewState, previewWingExpanded: true, previewWingSide: 'left' })
    assert.equal($left('.overlay-frame.has-side-wing.wing-left').length, 1)

    // 4. 无来源物品：不渲染徽章也不渲染侧翼
    const $none = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: createModel({ name: '猎首', baseType: '皮革腰带' }), itemSource: null },
      previewWingExpanded: true
    })
    assert.equal($none('.source-pill').length, 0)
    assert.equal($none('.source-wing').length, 0)
  } finally {
    await server.close()
  }
})
