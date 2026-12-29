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
  buildWikiItemSourceIndex,
  evaluateBossMatchesWithProfit,
  formatBossDropRateText,
  formatWikiItemSource,
  lookupBossProfitMatchesByNames,
  lookupWikiItemSource,
  parseBossProfitStoredOverrides,
  resolveItemSourceForModel
} from '../shared/itemSource.js'
import {
  cleanWikiMarkup,
  decodeWikiHtmlEntities,
  extractDropNoteCn,
  loadOfficialCatalogAreaNames,
  localizeCardRewardText,
  stripWikiHoverboxDisplays,
  translateRecipeNote,
  validateItemSourceCatalog
} from '../scripts/generateItemSourceCatalog.js'
import {
  inspect as seasonInspect,
  registry as seasonRegistry,
  summarize as seasonSummarize
} from '../scripts/season/modules.js'
import {
  clearWikiItemSourceIndexCache,
  loadWikiItemSourceIndex,
  resolveItemSourceCatalogPath
} from '../electron/modules/priceCheck/itemSourceCatalog.js'
import { BossProfitService } from '../electron/modules/bossProfit/service.js'
import {
  PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
  PRICE_CHECK_SIDE_WING_GAP,
  PRICE_CHECK_SIDE_WING_WIDTH,
  cursorInsidePriceCheckZone,
  getPriceCheckOverlayBounds,
  getPriceCheckOverlayWingBounds,
  getPriceCheckSideWingWindowBounds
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
  // 6. 独立伴随侧翼窗几何与统一交互区（主窗纹丝不动、高度自适应内容、8px 缝隙桥接）
  const wingRight = getPriceCheckSideWingWindowBounds({
    mainBounds: { x: 120, y: 0, width: 580, height: 1040 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    wingHeight: 220
  })
  assert.equal(wingRight.wingSide, 'right')
  assert.equal(wingRight.x, 120 + 580 + PRICE_CHECK_SIDE_WING_GAP)
  assert.equal(wingRight.y, 0)
  assert.equal(wingRight.width, PRICE_CHECK_SIDE_WING_WIDTH)
  assert.equal(wingRight.height, 220)

  const wingLeft = getPriceCheckSideWingWindowBounds({
    mainBounds: { x: 1300, y: 0, width: 580, height: 1040 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    wingHeight: 2400
  })
  assert.equal(wingLeft.wingSide, 'left')
  assert.equal(wingLeft.x, 1300 - PRICE_CHECK_SIDE_WING_GAP - PRICE_CHECK_SIDE_WING_WIDTH)
  assert.equal(wingLeft.height, 1040, '超高内容应封顶 workArea.height 并由内部滚动')

  const wingSecondary = getPriceCheckSideWingWindowBounds({
    mainBounds: { x: -650, y: 0, width: 600, height: 1400 },
    workArea: { x: -1920, y: 0, width: 1920, height: 1400 },
    wingHeight: 420
  })
  assert.equal(wingSecondary.wingSide, 'left')
  assert.equal(wingSecondary.x, -650 - PRICE_CHECK_SIDE_WING_GAP - PRICE_CHECK_SIDE_WING_WIDTH)
  assert.equal(wingSecondary.height, 420)

  const mainRect = { x: 120, y: 0, width: 580, height: 1040 }
  assert.equal(cursorInsidePriceCheckZone({ x: 300, y: 200 }, mainRect, wingRight), true)
  assert.equal(cursorInsidePriceCheckZone({ x: 704, y: 100 }, mainRect, wingRight), true, '主窗与侧翼间 8px 缝隙应视为交互区内')
  assert.equal(cursorInsidePriceCheckZone({ x: 820, y: 120 }, mainRect, wingRight), true, '侧翼内容区内应视为交互区内')
  assert.equal(cursorInsidePriceCheckZone({ x: 820, y: 400 }, mainRect, wingRight), false, '侧翼下方透明空白区应视为交互区外')

  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const savedSizes = []
  let bounds = { x: 1300, y: 0, width: 580, height: 1040 }
  let mainSetBoundsCalls = 0
  const listeners = new Map()
  const mainSentMessages = []
  const fakeWindow = {
    webContents: {
      send: (ch, payload) => mainSentMessages.push({ ch, payload }),
      setBackgroundThrottling() {},
      isDestroyed: () => false,
      isCrashed: () => false,
      on() {}
    },
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => {
      mainSetBoundsCalls += 1
      bounds = { ...next }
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

  const createdWings = []
  class FakeWingBrowserWindow {
    constructor(options = {}) {
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.visible = Boolean(options.show)
      this.opacity = options.opacity ?? 1
      this.focusable = options.focusable ?? true
      this.ignoreMouse = false
      this.destroyed = false
      this.focused = false
      this.alwaysOnTopCalls = []
      this.sent = []
      this.events = new Map()
      this.webContents = {
        isDestroyed: () => false,
        isCrashed: () => false,
        isLoadingMainFrame: () => false,
        setBackgroundThrottling() {},
        send: (ch, payload) => this.sent.push({ ch, payload }),
        on() {}
      }
      createdWings.push(this)
    }
    static getFocusedWindow() { return createdWings.find((w) => w.focused) || null }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop(...args) { this.alwaysOnTopCalls.push(args) }
    setIgnoreMouseEvents(v) { this.ignoreMouse = v }
    setFocusable(v) { this.focusable = v }
    setOpacity(v) { this.opacity = v }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    isFocused() { return this.focused }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    on(ev, fn) {
      const list = this.events.get(ev) || []
      list.push(fn)
      this.events.set(ev, list)
    }
    destroy() { this.destroyed = true; this.visible = false }
  }

  const sizeController = new PriceCheckOverlaySizeController({
    load: () => ({ width: 580 }),
    save: (size) => savedSizes.push(size),
    schedule: (cb) => { cb(); return 1 },
    cancel: () => {}
  })

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeWingBrowserWindow,
    structuredClone,
    createLoadAwarePublisher: () => ({ publish: (_wc, fn) => fn(), dispose() {} }),
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    loadPriceCheckOverlaySize: () => ({ width: 580 }),
    savePriceCheckOverlaySize: () => {},
    PriceCheckOverlayPresentation,
    getPriceCheckOverlayBounds,
    getPriceCheckSideWingWindowBounds,
    cursorInsidePriceCheckZone,
    PRICE_CHECK_SIDE_WING_WIDTH,
    PRICE_CHECK_SIDE_WING_GAP,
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
  manager.snapshot = { status: 'ready', itemSource: { matched: true, badgeText: '限定掉落' } }
  manager.presentation = new PriceCheckOverlayPresentation(fakeWindow)
  const initialDisplay = manager.presentation.beginDisplay()
  manager.presentation.reveal(initialDisplay.generation, { focus: true })
  manager.ensureWindow = () => false
  manager.startCursorMonitor = () => {}
  // 绑定与 ensureWindow 一致的 will-resize / move / resize 监听
  fakeWindow.on('will-resize', (_ev, newBounds) => {
    if (manager.window !== fakeWindow || manager.programmaticResize) return
    manager.sideWing.mainWidth = Math.round(Number(newBounds?.width))
    manager.sizeController.queueUserResize(newBounds)
  })
  fakeWindow.on('move', () => { if (manager.sideWing.expanded) manager.syncSideWingWindowBounds() })
  fakeWindow.on('resize', () => { if (manager.sideWing.expanded) manager.syncSideWingWindowBounds() })

  // 展开侧翼（x=1300, width=580 -> 右侧仅剩 40px，独立伴随窗自动向左展开，主窗纹丝不动且 0 次 setBounds）
  const expandedState = manager.setSideWingExpanded(true)
  assert.equal(expandedState.expanded, true)
  assert.equal(expandedState.side, 'left')
  assert.equal(mainSetBoundsCalls, 0, '展开侧翼严禁调用主窗 setBounds')
  assert.deepEqual(bounds, { x: 1300, y: 0, width: 580, height: 1040 })
  assert.equal(createdWings.length, 1)
  const wingWin = createdWings[0]
  assert.equal(wingWin.options.focusable, false)
  assert.equal(wingWin.getTitle(), WINDOW_TITLES.PRICE_CHECK_SOURCE_WING_OVERLAY)
  assert.deepEqual(wingWin.alwaysOnTopCalls.at(-1), [true, 'screen-saver'])
  assert.equal(wingWin.bounds.x, 1300 - PRICE_CHECK_SIDE_WING_GAP - PRICE_CHECK_SIDE_WING_WIDTH)
  assert.equal(wingWin.bounds.width, PRICE_CHECK_SIDE_WING_WIDTH)
  // 程序展开侧翼绝不污染持久化宽度
  assert.deepEqual(savedSizes, [])

  // 侧翼渲染器回执精确自然高度 -> 伴随窗一次性调整高度并 showInactive 揭示，过期 requestId 忽略
  const reqId = manager.sideWingRequestId
  assert.equal(manager.reportSideWingMetrics(wingWin.webContents, { requestId: reqId - 1, height: 999 }), false)
  assert.equal(manager.reportSideWingMetrics(wingWin.webContents, { requestId: reqId, height: 248 }), true)
  assert.equal(wingWin.bounds.height, 248)
  assert.equal(wingWin.isVisible(), true)
  assert.equal(wingWin.opacity, 1)
  assert.equal(wingWin.focusable, false)

  // 伴随窗获得焦点时 isSideWingFocused 返回 true（主窗 blur 白名单防互杀）
  wingWin.focused = true
  assert.equal(manager.isSideWingFocused(), true)
  wingWin.focused = false

  // 用户在展开态手工拖拽主窗宽度到 646px -> 直接持久化纯净主面板宽度 646，伴随窗实时紧贴跟随
  bounds = { x: 1250, y: 0, width: 646, height: 1040 }
  for (const fn of listeners.get('will-resize') || []) fn({}, { ...bounds })
  for (const fn of listeners.get('resize') || []) fn()
  assert.deepEqual(savedSizes, [{ width: 646 }])
  assert.equal(wingWin.bounds.x, 1250 - PRICE_CHECK_SIDE_WING_GAP - PRICE_CHECK_SIDE_WING_WIDTH)

  // 收起侧翼 -> 主窗仍 0 次 setBounds、尺寸位置纹丝不动，伴随窗隐藏停泊并通知主窗同步状态
  const collapsedState = manager.setSideWingExpanded(false)
  assert.equal(collapsedState.expanded, false)
  assert.equal(mainSetBoundsCalls, 0, '收起侧翼严禁调用主窗 setBounds')
  assert.deepEqual(bounds, { x: 1250, y: 0, width: 646, height: 1040 })
  assert.equal(wingWin.isVisible(), false)
  assert.equal(wingWin.opacity, 0)
  assert.equal(mainSentMessages.at(-1)?.ch, 'price-check-overlay-side-wing-state')
  assert.equal(mainSentMessages.at(-1)?.payload?.expanded, false)

  manager.destroy()
  assert.equal(wingWin.isDestroyed(), true, 'destroy 必须同步销毁伴随侧翼窗防止孤儿窗')
})

test('P1-1 伴随侧翼窗生命周期竞态与 P2 回归：Repro A/B/C、过期 sessionId、主窗揭示前不提前弹出、异常销毁复位与单调 requestId', () => {
  const overlaySource = readFileSync(new URL('../electron/modules/priceCheck/overlay.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  let mainBounds = { x: 200, y: 0, width: 560, height: 1040 }
  let mainVisible = false
  const mainSent = []
  const scheduledTimers = []
  const createdWings = []

  const fakeMainWindow = {
    webContents: {
      send: (ch, payload) => mainSent.push({ ch, payload }),
      setBackgroundThrottling() {},
      isDestroyed: () => false,
      isCrashed: () => false,
      on() {}
    },
    isDestroyed: () => false,
    isVisible: () => mainVisible,
    getBounds: () => ({ ...mainBounds }),
    setBounds: (next) => { mainBounds = { ...mainBounds, ...next } },
    setMinimumSize() {},
    setMaximumSize() {},
    setOpacity() {},
    setFocusable() {},
    setIgnoreMouseEvents() {},
    setAlwaysOnTop() {},
    showInactive() { mainVisible = true },
    hide() { mainVisible = false },
    focus() {},
    on() {},
    once() {},
    destroy() { mainVisible = false }
  }

  class FakeWingWindow {
    constructor(options = {}) {
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.visible = false
      this.opacity = options.opacity ?? 0
      this.ignoreMouse = true
      this.focusable = options.focusable ?? false
      this.destroyed = false
      this.webContents = {
        send() {},
        setBackgroundThrottling() {},
        isDestroyed: () => false,
        isCrashed: () => false,
        isLoadingMainFrame: () => false,
        on() {}
      }
      createdWings.push(this)
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(v) { this.ignoreMouse = v }
    setFocusable(v) { this.focusable = v }
    setOpacity(v) { this.opacity = v }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    on() {}
    destroy() { this.destroyed = true; this.visible = false }
  }

  const flushTimers = () => {
    const pending = scheduledTimers.splice(0, scheduledTimers.length)
    for (const t of pending) {
      if (!t.cleared) t.fn()
    }
  }

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeWingWindow,
    structuredClone,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    setTimeout: (fn, ms) => {
      const entry = { fn, ms, cleared: false, unref() {} }
      scheduledTimers.push(entry)
      return entry
    },
    clearTimeout: (entry) => { if (entry) entry.cleared = true },
    createLoadAwarePublisher: () => ({ publish: (_wc, fn) => fn(), dispose() {} }),
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    loadPriceCheckOverlaySize: () => ({ width: 560 }),
    savePriceCheckOverlaySize: () => {},
    PriceCheckOverlayPresentation,
    getPriceCheckOverlayBounds,
    getPriceCheckSideWingWindowBounds,
    cursorInsidePriceCheckZone,
    PRICE_CHECK_SIDE_WING_WIDTH,
    PRICE_CHECK_SIDE_WING_GAP,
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
  manager.window = fakeMainWindow
  manager.ready = true
  manager.rendererMounted = true
  manager.presentation = new PriceCheckOverlayPresentation(fakeMainWindow)
  manager.ensureWindow = () => false
  manager.startCursorMonitor = () => {}
  manager.scheduleRenderWatchdog = () => {}

  const validSource = { matched: true, badgeText: '限定掉落 · 仪式' }

  // --- 1. 主窗揭示前不早于主窗弹出：pendingShow 期间先 expand + metrics / 350ms 定时器均不提前 showInactive，待主窗揭示后顺带弹出 ---
  manager.create({ status: 'ready', model: {}, itemSource: validSource }, { reposition: true })
  assert.equal(manager.presentation.isVisible(), false, '主窗尚未 markRendered，应仍处于未揭示态')
  const activeSession = manager.sideWingSessionId
  const pendingRes = manager.setSideWingExpanded(true, { sessionId: activeSession })
  assert.equal(pendingRes.expanded, true)
  const wingWin = createdWings.at(-1)
  assert.ok(wingWin)
  assert.equal(wingWin.isVisible(), false, '伴随窗揭示前不可见')

  // 伴随窗先回执精确高度（且 350ms 兜底定时器也模拟触发），因为主窗还未揭示，伴随窗绝不得提前弹出！
  manager.reportSideWingMetrics(wingWin.webContents, { requestId: manager.sideWingRequestId, height: 222 })
  flushTimers()
  assert.equal(wingWin.bounds.height, 222)
  assert.equal(wingWin.isVisible(), false, '主窗未揭示时伴随窗绝不得早于主窗弹出')
  assert.equal(manager.sideWingPendingReveal, true)
  assert.equal(manager.sideWingReadyToReveal, true)

  // 主窗完成渲染回执 -> showPreparedWindow 揭示主窗并顺带揭示已就绪伴随窗
  manager.markRendered(fakeMainWindow.webContents, manager.displayGeneration)
  assert.equal(manager.presentation.isVisible(), true)
  assert.equal(wingWin.isVisible(), true, '主窗揭示后应顺带揭示已就绪的伴随窗')
  assert.equal(wingWin.opacity, 1)

  // --- 2. 过期 sessionId 被拒：主窗活动且有来源，但传入旧 sessionId 直接拒绝并停泊、绝不启动 350ms 定时器 ---
  scheduledTimers.length = 0
  const staleRes = manager.setSideWingExpanded(true, { sessionId: activeSession - 1 })
  assert.equal(staleRes.expanded, false)
  assert.equal(wingWin.isVisible(), false)
  assert.equal(scheduledTimers.length, 0, '过期 sessionId 被拒不得启动 350ms 兜底揭示定时器')

  // --- 3. Repro A：close 后迟到 expand + 350ms 定时器绝不产生孤儿伴随窗 ---
  manager.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
  scheduledTimers.length = 0
  const afterCloseRes = manager.setSideWingExpanded(true)
  assert.equal(afterCloseRes.expanded, false)
  assert.equal(scheduledTimers.length, 0, 'close 后迟到 expand 绝不启动 350ms 定时器')
  flushTimers()
  assert.equal(wingWin.isVisible(), false)
  assert.equal(wingWin.opacity, 0)

  // --- 4. Repro B：prepareForRecapture 强制停泊伴随窗（含主窗不可见但侧翼残留活动态），且之后迟到 expand + 350ms 定时器不复活 ---
  manager.create({ status: 'ready', model: {}, itemSource: validSource }, { reposition: true })
  manager.markRendered(fakeMainWindow.webContents, manager.displayGeneration)
  const sessionBeforeRecapture = manager.sideWingSessionId
  manager.setSideWingExpanded(true, { sessionId: sessionBeforeRecapture })
  manager.reportSideWingMetrics(wingWin.webContents, { requestId: manager.sideWingRequestId, height: 260 })
  assert.equal(wingWin.isVisible(), true)

  manager.prepareForRecapture()
  assert.equal(wingWin.isVisible(), false)
  assert.equal(manager.sideWing.expanded, false)
  assert.equal(manager.sideWingSessionId, sessionBeforeRecapture + 1)

  // 即使主窗已被停泊（wasInteractive=false, wasVisible=false, hadPendingShow=false），若侧翼残留活动标志，prepareForRecapture 也必须强制清理
  manager.sideWing.expanded = true
  manager.sideWingPendingReveal = true
  manager.prepareForRecapture()
  assert.equal(manager.sideWing.expanded, false)
  assert.equal(manager.sideWingPendingReveal, false)
  assert.equal(wingWin.isVisible(), false)

  // prepareForRecapture 之后迟到的 expand（带旧 sessionId 或不带 sessionId）均被拦截，不启 350ms 定时器
  scheduledTimers.length = 0
  assert.equal(manager.setSideWingExpanded(true, { sessionId: sessionBeforeRecapture }).expanded, false)
  assert.equal(manager.setSideWingExpanded(true).expanded, false)
  assert.equal(scheduledTimers.length, 0, 'prepareForRecapture 后迟到 expand 绝不启动 350ms 定时器')
  flushTimers()
  assert.equal(wingWin.isVisible(), false)

  // --- 5. Repro C：无 itemSource 或未鉴定状态时迟到 expand + 350ms 定时器绝不出现 286×360 点击黑洞 ---
  manager.create({ status: 'ready', model: {}, itemSource: null }, { reposition: true })
  manager.markRendered(fakeMainWindow.webContents, manager.displayGeneration)
  scheduledTimers.length = 0
  const noSourceRes = manager.setSideWingExpanded(true, { sessionId: manager.sideWingSessionId })
  assert.equal(noSourceRes.expanded, false)
  assert.equal(scheduledTimers.length, 0, '无 itemSource 时绝不启动 350ms 定时器')
  flushTimers()
  assert.equal(wingWin.isVisible(), false)

  manager.update({ status: 'identity-required', itemSource: validSource })
  assert.equal(manager.hasActiveSideWingSource(), false)
  assert.equal(manager.setSideWingExpanded(true, { sessionId: manager.sideWingSessionId }).expanded, false)
  assert.equal(wingWin.isVisible(), false)

  // --- 6. P2-1：destroySideWingWindow 复位 expanded 并通知主窗，防止 .source-pill 卡在激活态 ---
  manager.create({ status: 'ready', model: {}, itemSource: validSource }, { reposition: true })
  manager.markRendered(fakeMainWindow.webContents, manager.displayGeneration)
  manager.setSideWingExpanded(true, { sessionId: manager.sideWingSessionId })
  assert.equal(manager.sideWing.expanded, true)
  mainSent.length = 0
  manager.destroySideWingWindow()
  assert.equal(manager.sideWing.expanded, false)
  assert.equal(manager.sideWingWindow, null)
  assert.equal(mainSent.at(-1)?.ch, 'price-check-overlay-side-wing-state')
  assert.equal(mainSent.at(-1)?.payload?.expanded, false)

  // --- 7. P2-2 静态校验：前端透传 sessionId、service 透传 sessionId、侧翼视图单调 requestId 防乱序 ---
  const overlayViewSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  assert.match(overlayViewSrc, /const sessionId = activeSideWingSessionId\.value[\s\S]{0,320}\{\s*sessionId\s*\}/)
  const serviceSrc = readFileSync(new URL('../electron/modules/priceCheck/service.js', import.meta.url), 'utf8')
  assert.match(serviceSrc, /setOverlaySideWing[\s\S]{0,420}sessionId/)
  const wingViewSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckSourceWingView.vue', import.meta.url), 'utf8')
  assert.match(wingViewSrc, /if\s*\(\s*reqId\s*<\s*activeRequestId\s*\)\s*return/)

  manager.destroy()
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
  let mainSetBoundsCalls = 0
  let pollFn = null
  const closeReasons = []

  const fakeWindow = {
    webContents: { send() {}, setBackgroundThrottling() {}, isDestroyed: () => false, isCrashed: () => false, on() {} },
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => { mainSetBoundsCalls += 1; bounds = { ...next } },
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

  class FakeWingWindow {
    constructor(options = {}) {
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.visible = false
      this.destroyed = false
      this.webContents = {
        send() {},
        setBackgroundThrottling() {},
        isDestroyed: () => false,
        isCrashed: () => false,
        isLoadingMainFrame: () => false,
        on() {}
      }
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    setOpacity() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() { return Promise.resolve() }
    on() {}
    destroy() { this.destroyed = true; this.visible = false }
  }

  const FakeDate = class extends Date {
    static now() { return nowMs }
  }

  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeWingWindow,
    Date: FakeDate,
    structuredClone,
    setInterval: (fn) => { pollFn = fn; return { unref() {} } },
    clearInterval: () => { pollFn = null },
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
    getPriceCheckSideWingWindowBounds,
    cursorInsidePriceCheckZone,
    PRICE_CHECK_SIDE_WING_WIDTH,
    PRICE_CHECK_SIDE_WING_GAP,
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
  manager.create({ status: 'ready', model: {}, itemSource: { matched: true } }, { reposition: false })

  // 1. 鼠标先进入主窗（模拟点击来源徽章展开侧翼），再横向滑过 8px 缝隙移动到右侧伴随侧翼窗右上角 ×
  cursor = { x: 420, y: 120 }
  pollFn()
  assert.equal(manager.cursorEnteredWindow, true)

  const expanded = manager.setSideWingExpanded(true)
  assert.equal(expanded.expanded, true)
  assert.equal(expanded.side, 'right')
  assert.equal(mainSetBoundsCalls, 0, '展开侧翼主窗 bounds 不变')
  assert.equal(bounds.width, 560)
  manager.reportSideWingMetrics(manager.sideWingWindow.webContents, { requestId: manager.sideWingRequestId, height: 240 })

  // 鼠标位于主窗与侧翼间 8px 缝隙内，不得触发离区关闭
  cursor = { x: 200 + 560 + 4, y: 60 }
  pollFn()
  assert.equal(closeReasons.length, 0)

  // 鼠标位于右侧伴随侧翼右上角 ×（收起后该点位于主窗 bounds 外）
  cursor = { x: 200 + 560 + 8 + 260, y: 36 }
  pollFn()
  assert.equal(closeReasons.length, 0)

  // 2. 点击 × 收起侧翼
  const collapsed = manager.setSideWingExpanded(false)
  assert.equal(collapsed.expanded, false)
  assert.equal(mainSetBoundsCalls, 0, '收起侧翼主窗 bounds 不变')
  assert.equal(bounds.width, 560)
  assert.equal(manager.sideWingWindow.isVisible(), false)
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

  // 6. 此后再移出主窗并超过 160ms，应正常触发 POINTER_LEAVE 关闭并同步停泊侧翼窗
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
  // 国际服只读通道策略放行侧翼及独立伴随窗 IPC
  assert.equal(serverChannelFailure(serverContext('international'), 'price-check-overlay-side-wing'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'price-check-side-wing-state'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'price-check-side-wing-metrics'), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'price-check-side-wing-auto-expand'), null)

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

    // 5. 阶段 2 SSR：非 Boss 利润限定暗金 / 世界掉落含命运卡 / 命运卡 / 特殊底材 / 纯世界掉落低调徽章
    const wikiIndex = loadWikiItemSourceIndex('cn')
    assert.ok(wikiIndex, '应成功加载本地 itemSourceCatalog.json')

    const originalSinModel = createModel({ name: '原初之罪', queryName: 'Original Sin', baseType: '紫晶戒指', category: 'accessory.ring' })
    const originalSinSrc = resolveItemSourceForModel(originalSinModel, { wikiIndex })
    const $os = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: originalSinModel, itemSource: originalSinSrc },
      previewWingExpanded: true
    })
    assert.match($os('.source-pill').text(), /限定掉落 · 禁忌圣域/)
    assert.equal($os('.source-pill.is-subtle').length, 0)
    assert.match($os('.source-wing').text(), /天灾先驱利西亚/)
    assert.match($os('.source-wing').text(), /仅在区域等级 83\+ 禁忌圣域携带「原初经书」击杀掉落/)
    assert.doesNotMatch($os('.source-wing').text(), /Drops from|Forbidden Tome|Original Scripture/i)

    // 实机反馈回归：传奇盾牌「耀日」（Helial, the Day Unending -> 恒日之女贺莉娅）零英文泄露
    const invictusModel = createModel({ name: '耀日', queryName: 'Invictus Solaris', baseType: '威能鸢盾', category: 'armour.shield', categoryLabel: '盾' })
    const invictusSrc = resolveItemSourceForModel(invictusModel, { wikiIndex })
    const $sun = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S31', model: invictusModel, itemSource: invictusSrc },
      previewWingExpanded: true
    })
    assert.match($sun('.source-pill').text(), /限定掉落 · 恒日之女贺莉娅/)
    assert.doesNotMatch($sun('.source-pill').text(), /Helial|Day Unending/i)
    assert.match($sun('.source-wing').text(), /由 恒日之女贺莉娅 掉落/)
    assert.match($sun('.source-wing').text(), /恒日之女贺莉娅/)
    assert.doesNotMatch($sun('.source-wing').text(), /Helial|Day Unending/i)

    const magebloodModel = createModel({ name: '法师之血', queryName: 'Mageblood', baseType: '重革腰带', category: 'accessory.belt' })
    const magebloodSrc = resolveItemSourceForModel(magebloodModel, { wikiIndex })
    const $mb = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: magebloodModel, itemSource: magebloodSrc },
      previewWingExpanded: true
    })
    assert.match($mb('.source-pill').text(), /世界掉落 · 含命运卡/)
    assert.match($mb('.source-wing').text(), /药剂师/)
    assert.match($mb('.source-wing').text(), /恶念牢笼/)

    const apothecaryModel = createModel({ rarity: '命运卡', category: 'card', categoryLabel: '命运卡', name: '药剂师', queryName: 'The Apothecary', baseType: '药剂师' })
    const apothecarySrc = resolveItemSourceForModel(apothecaryModel, { wikiIndex })
    const $card = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: apothecaryModel, itemSource: apothecarySrc },
      previewWingExpanded: true
    })
    assert.match($card('.source-pill').text(), /命运卡 · 恶念牢笼/)
    assert.match($card('.source-wing').text(), /法师之血/)

    const blizzardModel = createModel({ rarity: '稀有', category: 'armour.helmet', categoryLabel: '头盔', name: '噩梦之冠', baseType: '暴雪之冠', queryType: 'Blizzard Crown' })
    const blizzardSrc = resolveItemSourceForModel(blizzardModel, { wikiIndex })
    const $base = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: blizzardModel, itemSource: blizzardSrc },
      previewWingExpanded: true
    })
    assert.match($base('.source-pill').text(), /仪式底材/)
    assert.match($base('.source-wing').text(), /迷雾之王/)
    assert.match($base('.source-wing').text(), /仅在 T16\+（区域等级 83\+）仪式获取/)
    assert.doesNotMatch($base('.source-wing').text(), /Can be obtained|Rituals|King in the Mists/i)

    const goldrimModel = createModel({ name: '金缕帽', queryName: 'Goldrim', baseType: '皮帽', category: 'armour.helmet' })
    const goldrimSrc = resolveItemSourceForModel(goldrimModel, { wikiIndex })
    const $world = await render({
      previewMode: true,
      previewState: { status: 'ready-to-query', league: 'S30', model: goldrimModel, itemSource: goldrimSrc },
      previewWingExpanded: false
    })
    assert.equal($world('.source-pill.is-subtle').length, 1)
    assert.match($world('.source-pill').text(), /世界掉落/)

    // 6. 独立伴随侧翼视图 SSR 可安全渲染，且主查价视图非预览态绝不内嵌挂载 .overlay-side-wing
    const wingViewMod = await server.ssrLoadModule('/src/domains/priceCheck/PriceCheckSourceWingView.vue')
    const wingApp = createSSRApp({ render: () => h(wingViewMod.default) })
    wingApp.use(createPinia())
    const $wingView = load(await renderToString(wingApp))
    assert.equal($wingView('.source-wing-window-root').length, 1)

    const overlayViewSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
    assert.match(overlayViewSrc, /<PriceCheckSourceWing\s+v-if="props\.previewMode && sideWingVisible"/)
    assert.match(overlayViewSrc, /'has-side-wing': props\.previewMode && sideWingVisible/)
  } finally {
    await server.close()
  }
})

test('阶段 2 Wiki 富文本与 HTML 实体清洗：精准剥离嵌套 hoverbox__display 并还原链接文案', () => {
  assert.equal(decodeWikiHtmlEntities('A Mother&#039;s Parting Gift &amp; &quot;Test&quot;'), 'A Mother\'s Parting Gift & "Test"')
  assert.equal(decodeWikiHtmlEntities('Precursor&amp;#039;s Emblem'), "Precursor's Emblem")

  const rawHoverbox = 'Drops from [[Lycia, Herald of the Scourge]] when &lt;span class=&quot;hoverbox c-item-hoverbox&quot;&gt;&lt;span class=&quot;hoverbox__activator&quot;&gt;[[File:Icon.png|16x16px]][[The Original Scripture|The Original Scripture]]&lt;/span&gt;&lt;span class=&quot;hoverbox__display&quot;&gt;&lt;span class=&quot;item-box&quot;&gt;&lt;span class=&quot;inner&quot;&gt;HIDDEN TOOLTIP TEXT&lt;/span&gt;&lt;/span&gt;&lt;/span&gt;&lt;/span&gt; is applied to [[Sanctum]].&lt;br&gt;Area level 83.'
  const stripped = stripWikiHoverboxDisplays(decodeWikiHtmlEntities(rawHoverbox))
  assert.doesNotMatch(stripped, /HIDDEN TOOLTIP TEXT/)
  assert.match(stripped, /The Original Scripture/)

  const cleaned = cleanWikiMarkup(rawHoverbox)
  assert.equal(cleaned, 'Drops from Lycia, Herald of the Scourge when The Original Scripture is applied to Sanctum。Area level 83.')
  assert.doesNotMatch(cleaned, /\[\[|\]\]|<span|hoverbox|HIDDEN TOOLTIP/)
})

test('阶段 2 全量 PoE Wiki 静态索引 O(1) 查表、Boss 利润融合、自动展开边界与双服兼容', () => {
  clearWikiItemSourceIndexCache()
  const catalogPath = resolveItemSourceCatalogPath('cn')
  const rawCatalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  assert.equal(validateItemSourceCatalog(rawCatalog), true)

  const wikiIndex = loadWikiItemSourceIndex('cn')
  assert.ok(wikiIndex)
  assert.equal(loadWikiItemSourceIndex('cn'), wikiIndex, '同路径应命中内存缓存')

  // 1. 非 Boss 利润表限定暗金（禁忌圣域 / 君锋镇 / 仿品）
  const osCn = resolveItemSourceForModel(createModel({ name: '原初之罪', baseType: '紫晶戒指', category: 'accessory.ring' }), { wikiIndex })
  assert.equal(osCn?.primaryKind, ITEM_SOURCE_KINDS.MECHANIC_DROP)
  assert.equal(osCn?.autoExpandEligible, true)
  assert.equal(osCn?.badgeText, '限定掉落 · 禁忌圣域')
  assert.ok(osCn?.wikiSource?.dropBosses?.some((b) => b.cn === '天灾先驱利西亚'))

  // 社区俗称别名兼容（原始梦魇 -> Original Sin）
  const osAlias = resolveItemSourceForModel(createModel({ name: '原始梦魇', baseType: '紫晶戒指', category: 'accessory.ring' }), { wikiIndex })
  assert.equal(osAlias?.itemNameEn, 'Original Sin')

  const svalinn = resolveItemSourceForModel(createModel({ name: '斯瓦林', baseType: '征战塔盾', category: 'armour.shield' }), { wikiIndex })
  assert.equal(svalinn?.primaryKind, ITEM_SOURCE_KINDS.MECHANIC_DROP)
  assert.equal(svalinn?.autoExpandEligible, true)
  assert.equal(svalinn?.badgeText, '限定掉落 · 君锋镇')
  assert.ok(svalinn?.wikiSource?.dropBosses?.some((b) => b.cn === '黑骑士'))
  assert.ok(svalinn?.wikiSource?.divinationCards?.length > 0)

  const replica = resolveItemSourceForModel(createModel({ rarity: 'Unique', name: "Replica Alberon's Warpath", baseType: 'Soldier Boots', category: 'armour.boots' }), { wikiIndex })
  assert.equal(replica?.wikiSource?.replica, true)
  assert.equal(replica?.badgeText, '仿品 · 大劫案')
  assert.equal(replica?.autoExpandEligible, true)

  // 2. 商贩配方（Arborix / Duskdawn / The Anima Stone）
  const arborix = resolveItemSourceForModel(createModel({ rarity: 'Unique', name: 'Arborix', baseType: 'Assassin Bow', category: 'weapon.bow' }), { wikiIndex })
  assert.equal(arborix?.primaryKind, ITEM_SOURCE_KINDS.VENDOR_RECIPE)
  assert.equal(arborix?.badgeText, '商贩配方')
  assert.equal(arborix?.autoExpandEligible, true)
  assert.ok(arborix?.wikiSource?.recipes?.[0]?.ingredients?.length >= 3)

  // 3. 世界通用掉落：含命运卡可自动展开（魔血 / 猎首），无命运卡绝不自动展开（金缕帽）
  const mageblood = resolveItemSourceForModel(createModel({ name: '魔血', baseType: '重革腰带', category: 'accessory.belt' }), { wikiIndex })
  assert.equal(mageblood?.primaryKind, ITEM_SOURCE_KINDS.WORLD_DROP)
  assert.equal(mageblood?.badgeText, '世界掉落 · 含命运卡')
  assert.equal(mageblood?.autoExpandEligible, true)
  assert.ok(mageblood?.wikiSource?.divinationCards?.some((c) => c.en === 'The Apothecary' && c.cn === '药剂师'))

  const headhunter = resolveItemSourceForModel(createModel({ name: '猎首', queryName: 'Headhunter', baseType: '皮革腰带', category: 'accessory.belt' }), { wikiIndex })
  assert.equal(headhunter?.primaryKind, ITEM_SOURCE_KINDS.WORLD_DROP)
  assert.equal(headhunter?.badgeText, '世界掉落 · 含命运卡')
  assert.equal(headhunter?.autoExpandEligible, true)
  assert.ok(headhunter?.wikiSource?.divinationCards?.some((c) => c.en === 'The Doctor'))

  const goldrim = resolveItemSourceForModel(createModel({ name: '金缕帽', queryName: 'Goldrim', baseType: '皮帽', category: 'armour.helmet' }), { wikiIndex })
  assert.equal(goldrim?.primaryKind, ITEM_SOURCE_KINDS.WORLD_DROP)
  assert.equal(goldrim?.autoExpandEligible, false, '无命运卡纯世界掉落绝不得触发自动展开')
  assert.match(goldrim?.badgeText || '', /^世界掉落 Lv\d+\+$/)

  // 4. 命运卡（双语 + 常用别名）
  const apothecary = resolveItemSourceForModel(createModel({ rarity: '命运卡', category: 'card', categoryLabel: '命运卡', name: '药剂师', baseType: '药剂师' }), { wikiIndex })
  assert.equal(apothecary?.primaryKind, ITEM_SOURCE_KINDS.DIVINATION_CARD)
  assert.equal(apothecary?.badgeText, '命运卡 · 恶念牢笼')
  assert.equal(apothecary?.wikiSource?.rewardTextCn, '法师之血')
  assert.equal(apothecary?.autoExpandEligible, true)

  const doctorAlias = resolveItemSourceForModel(createModel({ rarity: '命运卡', category: 'card', categoryLabel: '命运卡', name: '医生', baseType: '医生' }), { wikiIndex })
  assert.equal(doctorAlias?.itemNameEn, 'The Doctor')
  assert.equal(doctorAlias?.badgeText, '命运卡 · 幽闭墓领')

  // 5. 特殊底材 vs 普通白/蓝/黄底材
  const blizzard = resolveItemSourceForModel(createModel({ rarity: '稀有', category: 'armour.helmet', categoryLabel: '头盔', name: '绝望面具', baseType: '暴雪之冠' }), { wikiIndex })
  assert.equal(blizzard?.primaryKind, ITEM_SOURCE_KINDS.SPECIAL_BASE)
  assert.equal(blizzard?.badgeText, '仪式底材')
  assert.equal(blizzard?.autoExpandEligible, true)

  const simplexAlias = resolveItemSourceForModel(createModel({ rarity: '普通', category: 'accessory.amulet', categoryLabel: '护身符', name: '单纯护身符', baseType: '单纯护身符' }), { wikiIndex })
  assert.equal(simplexAlias?.itemNameEn, 'Simplex Amulet')
  assert.equal(simplexAlias?.badgeText, '劫盗底材')
  assert.equal(simplexAlias?.autoExpandEligible, true)

  const plainRare = resolveItemSourceForModel(createModel({ rarity: '稀有', category: 'accessory.belt', categoryLabel: '腰带', name: '风暴之带', baseType: '皮革腰带', queryType: 'Leather Belt' }), { wikiIndex })
  assert.equal(plainRare, null, '普通非特殊底材黄装必须静默返回 null')

  // 6. Boss 利润 + Wiki 融合（保留阶段 1 Boss 利润变体卡并附加关联命运卡）
  const nimis = resolveItemSourceForModel(createModel({ name: '尼米斯', queryName: 'Nimis', baseType: '黄玉戒指', category: 'accessory.ring' }), { wikiIndex })
  assert.equal(nimis?.primaryKind, ITEM_SOURCE_KINDS.BOSS_DROP)
  assert.equal(nimis?.bossProfitMatches?.length, 1)
  assert.equal(nimis?.bossProfitMatches?.[0]?.variantId, 'eater:uber')
  assert.ok(nimis?.wikiSource?.divinationCards?.some((c) => c.en === 'Fire Of Unknown Origin'))

  // 7. P1 回归：建索引不剥离 Foulborn/秽生 前缀，普通国际服通货绝不误配，秽生通货精确命中，秽生传奇兜底命中原传奇
  for (const plainCurrency of ['Exalted Orb', 'Regal Orb', 'Orb of Augmentation']) {
    const hit = resolveItemSourceForModel(createModel({
      rarity: 'Currency',
      category: 'currency',
      categoryLabel: 'Stackable Currency',
      name: plainCurrency,
      queryName: plainCurrency,
      type: plainCurrency,
      queryType: plainCurrency,
      baseType: plainCurrency
    }), { wikiIndex })
    assert.equal(hit, null, `普通通货 ${plainCurrency} 不得误配为 Foulborn 限定通货`)
  }

  const foulbornExalted = resolveItemSourceForModel(createModel({
    rarity: 'Currency',
    category: 'currency',
    categoryLabel: 'Stackable Currency',
    name: 'Foulborn Exalted Orb',
    queryName: 'Foulborn Exalted Orb',
    type: 'Foulborn Exalted Orb',
    queryType: 'Foulborn Exalted Orb',
    baseType: 'Foulborn Exalted Orb'
  }), { wikiIndex })
  assert.ok(foulbornExalted?.matched, 'Foulborn Exalted Orb 应精确命中秽生崇高石')
  assert.equal(foulbornExalted?.itemNameEn, 'Foulborn Exalted Orb')

  const foulbornAshesCn = resolveItemSourceForModel(createModel({
    rarity: '传奇',
    category: 'accessory.amulet',
    name: '秽生 群星之灰',
    baseType: '黑曜护身符'
  }), { wikiIndex })
  assert.equal(foulbornAshesCn?.itemNameEn, 'Ashes of the Stars')
  assert.deepEqual(foulbornAshesCn?.bossProfitMatches?.map((m) => m.variantId), ['eater:normal', 'eater:uber'])
  assert.equal(foulbornAshesCn?.wikiSource?.en, 'Ashes of the Stars')

  const foulbornAshesEn = resolveItemSourceForModel(createModel({
    rarity: 'Unique',
    category: 'accessory.amulet',
    name: 'Foulborn Ashes of the Stars',
    queryName: 'Foulborn Ashes of the Stars',
    baseType: 'Onyx Amulet'
  }), { wikiIndex })
  assert.equal(foulbornAshesEn?.itemNameEn, 'Ashes of the Stars')
  assert.deepEqual(foulbornAshesEn?.bossProfitMatches?.map((m) => m.variantId), ['eater:normal', 'eater:uber'])
  assert.equal(foulbornAshesEn?.wikiSource?.en, 'Ashes of the Stars')

  // 8. 遗产停产物品标注校验
  const mockLegacyIndex = buildWikiItemSourceIndex({
    patch: '3.30.0',
    items: [{
      en: 'Legacy Test Ring',
      cn: '遗产测试戒',
      type: 'unique',
      kind: 'world_drop',
      dropEnabled: false,
      dropLevel: 68
    }]
  })
  const legacyHit = lookupWikiItemSource({ names: ['遗产测试戒'], rarity: '传奇', category: 'accessory.ring', wikiIndex: mockLegacyIndex })
  assert.equal(legacyHit?.legacy, true)
  assert.equal(legacyHit?.badgeLabel, '遗产 · 停产')
  assert.match(legacyHit?.summaryCn || '', /遗产（当前版本不再常规掉落）/)
  assert.equal(legacyHit?.targetable, false)

  // 9. O(1) 热路径性能验证（1000 次查表 < 80ms）
  const start = performance.now()
  for (let i = 0; i < 1000; i += 1) {
    resolveItemSourceForModel(createModel({ name: '法师之血', baseType: '重革腰带', category: 'accessory.belt' }), { wikiIndex })
  }
  const elapsedMs = performance.now() - start
  assert.ok(elapsedMs < 80, `1000 次 O(1) 查表耗时过长: ${elapsedMs.toFixed(2)}ms`)
})

test('阶段 2 赛季统一更新工具集成：itemSource 注册、inspect 校验与 summarize 统计', async () => {
  const cnModules = seasonRegistry({ server: 'cn', patch: '3.30.0', leagueId: 'S30' })
  const intlModules = seasonRegistry({ server: 'international', patch: '3.30.0', leagueId: 'Keepers' })
  assert.ok(cnModules.itemSource)
  assert.ok(intlModules.itemSource)
  assert.equal(cnModules.itemSource.file, 'electron/modules/priceCheck/itemSourceCatalog.json')
  assert.deepEqual(cnModules.itemSource.args, ['generateItemSourceCatalog.js', '--patch', '3.30.0'])

  const seasonModulesSource = readFileSync(new URL('../scripts/season/modules.js', import.meta.url), 'utf8')
  assert.match(seasonModulesSource, /electron\/assets\/crafting-base-names-cn\.json/)
  assert.match(seasonModulesSource, /electron\/assets\/unique-items\/catalog\.json/)

  const catalogPath = resolveItemSourceCatalogPath('cn')
  const raw = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const summary = seasonSummarize('itemSource', raw, 'cn')
  assert.ok(summary.count >= 1500)
  assert.equal(summary.version, raw.patch)

  const inspected = await seasonInspect('itemSource', catalogPath, { server: 'cn', patch: raw.patch })
  assert.equal(inspected.count, raw.items.length)
})

test('国服官方地图/区域名称一致性回归：Cage -> 恶念牢笼、全量交叉校验 catalog.json、命运卡中文奖励与 Boss 利润表一致', () => {
  const officialAreas = loadOfficialCatalogAreaNames()
  assert.ok(officialAreas.size >= 170, `应从国服官方 catalog.json 提取至少 170 项地图/区域，实际=${officialAreas.size}`)
  assert.equal(officialAreas.get('cage')?.cn, '恶念牢笼')
  assert.equal(officialAreas.get('crimson temple')?.cn, '玫红神殿')
  assert.equal(officialAreas.get('defiled cathedral')?.cn, '不洁教堂')
  assert.equal(officialAreas.get('volcano')?.cn, '火山炎域')
  assert.equal(officialAreas.get("acton's nightmare")?.cn, '轮回的梦魇')
  assert.equal(officialAreas.get('mao kun')?.cn, '贼窝')
  assert.equal(officialAreas.get('vaal temple')?.cn, '瓦尔密殿')

  const catalogPath = resolveItemSourceCatalogPath('cn')
  const rawCatalog = JSON.parse(readFileSync(catalogPath, 'utf8'))

  // 1. 全量交叉校验：凡出现在国服官方 catalog.json 的地图/区域，itemSourceCatalog.json 中译名必须 100% 一致
  const areaMismatches = []
  const seenAreaByEn = new Map()
  for (const item of rawCatalog.items || []) {
    for (const area of item.dropAreas || []) {
      const en = String(area.en || '').trim()
      const cn = String(area.cn || '').trim()
      if (!en) continue
      const norm = en.toLowerCase()
      if (!seenAreaByEn.has(norm)) seenAreaByEn.set(norm, { en, cn })
      const official = officialAreas.get(norm)
        || officialAreas.get(norm.replace(/\s+map$/i, ''))
        || officialAreas.get(norm.replace(/^the\s+/i, ''))
      if (official && cn !== official.cn) {
        areaMismatches.push(`${en}: 实际=${cn || '(空)'}, 国服官方=${official.cn} (${official.source})`)
      }
    }
  }
  assert.deepEqual(areaMismatches, [], `itemSourceCatalog.json 存在与国服官方 catalog.json 不一致的地图名:\n${areaMismatches.slice(0, 20).join('\n')}`)

  // 2. 关键高频地图/T17/守卫图/特殊区域定向防回退断言
  const expectedAreas = {
    cage: '恶念牢笼',
    'burial chambers': '幽闭墓领',
    'cold river': '寒霜之河',
    'defiled cathedral': '不洁教堂',
    volcano: '火山炎域',
    sanctuary: '没落圣所',
    citadel: '幽闭城塞',
    fortress: '上古堡垒',
    abomination: '憎恨之地',
    ziggurat: '灵祭塔庙',
    'pit of the chimera': '奇美拉领域',
    'forge of the phoenix': '不死鸟锻台',
    'vaal temple': '瓦尔密殿',
    "the maven's crucible": '贤主熔炉'
  }
  for (const [enKey, expectedCn] of Object.entries(expectedAreas)) {
    const hit = seenAreaByEn.get(enKey)
    assert.ok(hit, `itemSourceCatalog.json 应包含区域 ${enKey}`)
    assert.equal(hit.cn, expectedCn, `区域 ${hit.en} 必须为国服官方名 ${expectedCn}，实际=${hit.cn}`)
  }

  // 3. 命运卡《药剂师》与《法师之血》关联掉落摘要防回退（禁止出现非官译「牢笼」与裸英文 Mageblood）
  const apothecary = rawCatalog.items.find((i) => i.type === 'card' && i.en === 'The Apothecary')
  assert.ok(apothecary)
  assert.ok(apothecary.dropAreas?.some((a) => a.en === 'Cage' && a.cn === '恶念牢笼'))
  assert.equal(apothecary.rewardTextCn, '法师之血')

  const mageblood = rawCatalog.items.find((i) => i.type === 'unique' && i.en === 'Mageblood')
  assert.ok(mageblood)
  const linkedApoth = mageblood.divinationCards?.find((c) => c.en === 'The Apothecary')
  assert.ok(linkedApoth?.drop?.includes('恶念牢笼'), `Mageblood 关联药剂师掉落摘要应包含「恶念牢笼」，实际=${linkedApoth?.drop}`)
  assert.ok(!linkedApoth?.drop?.includes('、牢笼') && linkedApoth?.drop !== '牢笼')

  // 4. 命运卡中文奖励格式化校验
  const mockDict = {
    itemEnToCn: new Map([
      ['mageblood', '法师之血'],
      ['exalted orb', '崇高石'],
      ['cortex', '脑层'],
      ['vaal cold snap', '瓦尔·霜暴']
    ]),
    itemAliasesByEn: new Map(),
    cnOfficialNames: new Set(['法师之血', '崇高石', '脑层', '瓦尔·霜暴'])
  }
  assert.equal(localizeCardRewardText('Mageblood', mockDict), '法师之血')
  assert.equal(localizeCardRewardText('3x Exalted Orb', mockDict), '3× 崇高石')
  assert.equal(localizeCardRewardText('Cortex； Corrupted', mockDict), '脑层 · 已腐化')
  assert.equal(
    localizeCardRewardText('Level 21 Vaal Cold Snap； Quality: +20%； Twice Corrupted', mockDict),
    '21级 瓦尔·霜暴 · 品质 +20% · 双重腐化'
  )

  // 5. Boss 利润表核心 Boss 与 Wiki 索引一致（防止静态译表覆盖 BOSS_PROFIT_CATALOG）
  const bossProfitByEn = new Map()
  for (const variant of flattenBossVariants(BOSS_PROFIT_CATALOG)) {
    bossProfitByEn.set(variant.bossNameEn.toLowerCase(), variant.bossNameCn)
  }
  const bossMismatches = []
  const checkedBosses = new Set()
  for (const item of rawCatalog.items || []) {
    for (const boss of item.dropBosses || []) {
      const key = String(boss.en || '').trim().toLowerCase()
      if (!key || checkedBosses.has(key)) continue
      checkedBosses.add(key)
      const bpCn = bossProfitByEn.get(key)
      if (bpCn && boss.cn !== bpCn) {
        bossMismatches.push(`${boss.en}: itemSource=${boss.cn}, BossProfit=${bpCn}`)
      }
    }
  }
  assert.deepEqual(bossMismatches, [], `itemSourceCatalog.json 存在与 Boss 利润表不一致的 Boss 译名:\n${bossMismatches.join('\n')}`)
})

test('全量语言一致性回归门禁：全部 3118 条目零未翻译英文首领/区域/标签/说明句/配方/命运卡奖励泄露', () => {
  const catalogPath = resolveItemSourceCatalogPath('cn')
  const rawCatalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const wikiIndex = buildWikiItemSourceIndex(rawCatalog)

  // 1. 覆盖率门禁：首领/区域/物品中文覆盖率 100%
  assert.equal(rawCatalog.coverage?.bossesCnPct, 100, `首领中文覆盖率应为 100%，实际=${rawCatalog.coverage?.bossesCnPct}%`)
  assert.equal(rawCatalog.coverage?.areasCnPct, 100, `区域中文覆盖率应为 100%，实际=${rawCatalog.coverage?.areasCnPct}%`)
  assert.equal(rawCatalog.coverage?.itemsCnPct, 100, `物品中文覆盖率应为 100%，实际=${rawCatalog.coverage?.itemsCnPct}%`)

  // 2. 耀日（Helial, the Day Unending -> 恒日之女贺莉娅）定向防回退
  const invictus = resolveItemSourceForModel(
    createModel({ name: '耀日', queryName: 'Invictus Solaris', baseType: '威能鸢盾', category: 'armour.shield', categoryLabel: '盾' }),
    { wikiIndex }
  )
  assert.equal(invictus?.badgeText, '限定掉落 · 恒日之女贺莉娅')
  assert.equal(invictus?.wikiSource?.summaryCn, '由 恒日之女贺莉娅 掉落')
  assert.deepEqual(invictus?.wikiSource?.dropBosses, [{ en: 'Helial, the Day Unending', cn: '恒日之女贺莉娅' }])

  // 3. 掉落说明提取器与配方说明翻译单元测试
  assert.equal(
    extractDropNoteCn('Drops from Lycia, Herald of the Scourge when The Original Scripture is applied to a Sanctum with a level 83 Forbidden Tome.'),
    '仅在区域等级 83+ 禁忌圣域携带「原初经书」击杀掉落'
  )
  assert.equal(extractDropNoteCn('Cannot be chanced'), '无法使用机会石点出')
  assert.equal(
    extractDropNoteCn('Can be obtained from Rituals in maps with area level 83 or higher (T16+ maps). Can also drop from The King in the Mists.'),
    '仅在 T16+（区域等级 83+）仪式获取，也可由迷雾之王掉落'
  )
  assert.equal(
    extractDropNoteCn('Replicas can be obtained from Curio Displays in the final reward rooms of any Grand Heist.', { replica: true }),
    '',
    '仿品冗余大劫案说明应直接省略'
  )
  assert.equal(
    extractDropNoteCn('Some completely unknown raw English sentence that should never leak.'),
    '',
    '未匹配英文原句绝不得直接透传给中文 UI'
  )
  assert.equal(translateRecipeNote('Corruption transformation'), '腐化转化')

  // 4. 全量遍历全部条目的所有前端渲染字段，校验零英文单词泄露
  const ALLOWED_SHORT_TOKENS = new Set(['boss', 'lv', 'roi', 'd', 'h', 'c', 'ii', 'iii', 'iv'])
  const findLeakedEnglish = (text = '') => {
    const matches = String(text || '').match(/[A-Za-z][A-Za-z'-]*/g) || []
    return matches.filter((word) => {
      const low = word.toLowerCase()
      if (ALLOWED_SHORT_TOKENS.has(low)) return false
      if (/^t\d+$/i.test(word)) return false
      if (/^lv\d*$/i.test(word)) return false
      return word.length >= 2
    })
  }

  const leaks = []
  for (const entry of rawCatalog.items || []) {
    assert.equal(entry.dropText, undefined, `条目 ${entry.en} 不应再在静态索引中直接暴露原始英文 dropText`)
    const formatted = formatWikiItemSource(entry)
    assert.ok(formatted)

    const checkField = (fieldName, value) => {
      const bad = findLeakedEnglish(value)
      if (bad.length > 0) {
        leaks.push(`${entry.en}.${fieldName}: "${value}" (${bad.join(',')})`)
      }
    }

    checkField('badgeLabel', formatted.badgeLabel)
    checkField('summaryCn', formatted.summaryCn)
    checkField('noteCn', formatted.noteCn)
    for (const boss of formatted.dropBosses || []) checkField('dropBosses', boss.cn)
    for (const area of formatted.dropAreas || []) checkField('dropAreas', area.cn)
    for (const tag of formatted.mechanics || []) checkField('mechanics', tag)
    for (const recipe of formatted.recipes || []) {
      for (const ing of recipe.ingredients || []) checkField('recipes.ingredient', ing.cn)
      checkField('recipes.noteCn', recipe.noteCn)
    }
    if (entry.type === 'card') {
      if (entry.rewardText) {
        assert.ok(formatted.rewardTextCn, `命运卡 ${entry.en} 缺少中文 rewardTextCn (原奖励: ${entry.rewardText})`)
      }
      checkField('rewardTextCn', formatted.rewardTextCn)
    }
    for (const card of formatted.divinationCards || []) {
      checkField('divinationCards.cn', card.cn)
      checkField('divinationCards.drop', card.drop)
    }
  }

  assert.deepEqual(
    leaks,
    [],
    `itemSourceCatalog.json 前端可渲染字段存在 ${leaks.length} 处英文泄露:\n${leaks.slice(0, 30).join('\n')}`
  )
})
