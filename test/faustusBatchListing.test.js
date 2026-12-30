import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FAUSTUS_BATCH_ITEM_STATUS,
  FAUSTUS_BATCH_LISTING_STORAGE_KEY,
  buildBatchListingPreviewItem,
  computeAutoListingPrice,
  createDefaultFaustusBatchListingConfig,
  createFaustusBatchListingConfigRepository,
  normalizeBatchListingExecutionItems,
  normalizeFaustusBatchListingConfig,
  recalculateBatchListingItems,
  validateFaustusBatchListingConfig
} from '../shared/faustusBatchListing.js'
import { FaustusManager } from '../electron/modules/faustus/manager.js'
import { resolveLocalPriceQuote } from '../electron/modules/priceCheck/localPriceQuote.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  normalizeFaustusBatchPriceCheckRequest,
  normalizeFaustusBatchScanRequest,
  normalizeFaustusBatchStartRequest
} from '../electron/modules/faustus/schema.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepo = rel => readFileSync(path.join(projectRoot, rel), 'utf8')

function createMockChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = signal => {
    child.killed = true
    child.signalCode = signal
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0, signal))
    return true
  }
  return child
}

test('shared/faustusBatchListing: 默认配置归一化、持久化与校验规则', () => {
  const defaults = createDefaultFaustusBatchListingConfig()
  assert.deepEqual(defaults, {
    pricingMode: 'auto',
    priceMultiplierPercent: 95,
    minListChaos: 5,
    divineSwitchThreshold: 1,
    highValueWarnDivine: 5,
    fixedPriceAmount: 10,
    fixedPriceCurrency: 'chaos'
  })

  // 范围钳制与非法回退
  const normalized = normalizeFaustusBatchListingConfig({
    pricingMode: 'fixed',
    priceMultiplierPercent: 300,
    minListChaos: -10,
    divineSwitchThreshold: 0,
    highValueWarnDivine: 0.01,
    fixedPriceAmount: 25.9,
    fixedPriceCurrency: 'divine'
  })
  assert.equal(normalized.pricingMode, 'fixed')
  assert.equal(normalized.priceMultiplierPercent, 150)
  assert.equal(normalized.minListChaos, 0)
  assert.equal(normalized.divineSwitchThreshold, 0.1)
  assert.equal(normalized.highValueWarnDivine, 0.1)
  assert.equal(normalized.fixedPriceAmount, 25)
  assert.equal(normalized.fixedPriceCurrency, 'divine')

  // 校验失败场景
  const invalid = validateFaustusBatchListingConfig({
    pricingMode: 'auto',
    priceMultiplierPercent: 20,
    fixedPriceAmount: 0,
    fixedPriceCurrency: 'exalted'
  })
  assert.equal(invalid.valid, false)
  assert.ok(invalid.errors.some(e => e.code === 'invalid_multiplier'))
  assert.ok(invalid.errors.some(e => e.code === 'invalid_fixed_amount'))
  assert.ok(invalid.errors.some(e => e.code === 'invalid_fixed_currency'))

  // 存储仓库读写与坏数据兜底
  const disk = new Map()
  const storage = {
    getItem: k => disk.get(k) ?? null,
    setItem: (k, v) => disk.set(k, String(v))
  }
  const repo = createFaustusBatchListingConfigRepository(storage)
  assert.deepEqual(repo.load(), defaults)
  repo.save({ pricingMode: 'fixed', fixedPriceAmount: 15, fixedPriceCurrency: 'chaos' })
  assert.ok(disk.has(FAUSTUS_BATCH_LISTING_STORAGE_KEY))
  assert.equal(repo.load().pricingMode, 'fixed')
  assert.equal(repo.load().fixedPriceAmount, 15)
  disk.set(FAUSTUS_BATCH_LISTING_STORAGE_KEY, '{broken-json')
  assert.deepEqual(repo.load(), defaults)
})

test('shared/faustusBatchListing: 自动估价倍率向下取整、自动切神圣石、粉尘过滤与堆叠总价计算', () => {
  const cfg = {
    pricingMode: 'auto',
    priceMultiplierPercent: 95,
    minListChaos: 5,
    divineSwitchThreshold: 1,
    highValueWarnDivine: 5
  }

  // 1. 常规混沌石估价向下取整：100 C * 95% = 95 C
  assert.deepEqual(computeAutoListingPrice({ totalChaos: 100, chaosPerDivine: 200, config: cfg }), {
    price: 95,
    currency: 'chaos',
    adjustedChaos: 95
  })

  // 2. 极小正值向下取整至少为 1
  assert.deepEqual(computeAutoListingPrice({ totalChaos: 1.2, chaosPerDivine: 200, config: cfg }), {
    price: 1,
    currency: 'chaos',
    adjustedChaos: 1.14
  })

  // 3. 达到切神圣石阈值（>= 1D = 200C）自动切 D 且正整数向下取整
  // 250 C * 95% = 237.5 C >= 200 C -> floor(237.5 / 200) = 1 D
  assert.deepEqual(computeAutoListingPrice({ totalChaos: 250, chaosPerDivine: 200, config: cfg }), {
    price: 1,
    currency: 'divine',
    adjustedChaos: 237.5
  })
  // 680 C * 95% = 646 C -> floor(646 / 200) = 3 D
  assert.deepEqual(computeAutoListingPrice({ totalChaos: 680, chaosPerDivine: 200, config: cfg }), {
    price: 3,
    currency: 'divine',
    adjustedChaos: 646
  })

  // 4. 堆叠物品按 unitChaos * stackSize 算整格总价：12 个 × 2.5 C = 30 C -> * 95% = 28 C
  const stacked = buildBatchListingPreviewItem({
    scannedItem: {
      id: 's1',
      slot: { column: 0, row: 0, x: 1300, y: 620 },
      displayName: '伏击圣甲虫',
      rarity: '普通',
      stackSize: 12,
      rawText: '物品类别: 地图碎片\n稀有度: 普通\n伏击圣甲虫\n--------\n堆叠数量: 12/20'
    },
    quote: { matched: true, unitChaos: 2.5, source: 'cn-price-db', sourceLabel: '国服价格库' },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(stacked.totalChaos, 30)
  assert.equal(stacked.price, 28)
  assert.equal(stacked.currency, 'chaos')
  assert.equal(stacked.selected, true)
  assert.equal(stacked.belowMinThreshold, false)

  // 5. 低于 minListChaos (5C) 的低价粉尘默认不勾选
  const dust = buildBatchListingPreviewItem({
    scannedItem: {
      id: 's2',
      slot: { column: 1, row: 0 },
      displayName: '低阶圣甲虫',
      rarity: '普通',
      stackSize: 2
    },
    quote: { matched: true, unitChaos: 1.5, source: 'cn-price-db', sourceLabel: '国服价格库' },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(dust.totalChaos, 3)
  assert.equal(dust.price, 2)
  assert.equal(dust.belowMinThreshold, true)
  assert.equal(dust.selected, false)
})

test('shared/faustusBatchListing: 保护格/基础通货/卷轴/不可交易排除、高价值防误卖与高方差已鉴定暗金判待定价', () => {
  const cfg = createDefaultFaustusBatchListingConfig()

  // 1. 保护格直接排除
  assert.equal(buildBatchListingPreviewItem({
    scannedItem: { id: 'p1', slot: { column: 0, row: 4 }, displayName: '远古石', rarity: '通货' },
    quote: { matched: true, unitChaos: 20 },
    config: cfg,
    chaosPerDivine: 200,
    excludedSlots: [{ column: 0, row: 4 }]
  }), null)

  // 2. 混沌石、神圣石、知识卷轴、传送卷轴排除
  for (const name of ['混沌石', 'Chaos Orb', '神圣石', 'Divine Orb', '知识卷轴', 'Scroll of Wisdom', '传送卷轴', 'Portal Scroll']) {
    assert.equal(buildBatchListingPreviewItem({
      scannedItem: { id: `ex-${name}`, slot: { column: 2, row: 1 }, displayName: name, rarity: '通货' },
      quote: { matched: true, unitChaos: 10 },
      config: cfg,
      chaosPerDivine: 200
    }), null, `${name} 应被默认排除`)
  }

  // 3. 不可交易 / 任务物品排除
  assert.equal(buildBatchListingPreviewItem({
    scannedItem: {
      id: 'q1',
      slot: { column: 3, row: 1 },
      displayName: '某任务信物',
      rarity: '任务物品',
      rawText: '物品类别: 任务物品\n稀有度: 任务物品\n某任务信物'
    },
    config: cfg,
    chaosPerDivine: 200
  }), null)
  assert.equal(buildBatchListingPreviewItem({
    scannedItem: {
      id: 'b1',
      slot: { column: 3, row: 2 },
      displayName: '绑定护符',
      rarity: '稀有',
      rawText: '物品类别: 项链\n稀有度: 稀有\n绑定护符\n--------\n账号绑定'
    },
    config: cfg,
    chaosPerDivine: 200
  }), null)

  // 4. 高价值重宝（药剂师 / 魔镜碎片）或总价 >= 5D 标记 isHighValueWarning 且默认不勾选
  const mirrorShard = buildBatchListingPreviewItem({
    scannedItem: { id: 'hv1', slot: { column: 4, row: 0 }, displayName: '魔镜碎片', rarity: '通货', stackSize: 1 },
    quote: { matched: true, unitChaos: 4000, source: 'poe.ninja', sourceLabel: 'poe.ninja' },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(mirrorShard.isHighValueWarning, true)
  assert.equal(mirrorShard.selected, false)

  const bigStack = buildBatchListingPreviewItem({
    scannedItem: { id: 'hv2', slot: { column: 4, row: 1 }, displayName: '高价精华', rarity: '通货', stackSize: 100 },
    quote: { matched: true, unitChaos: 12, source: 'cn-price-db', sourceLabel: '国服价格库' },
    config: cfg,
    chaosPerDivine: 200
  })
  // 1200 C = 6 D >= 5 D
  assert.equal(bigStack.isHighValueWarning, true)
  assert.equal(bigStack.selected, false)

  // 5. 高方差已鉴定暗金（如守望之眼 / 魔血）绝不套用普通地板价，归入待定价默认不勾选
  const watchersEye = buildBatchListingPreviewItem({
    scannedItem: {
      id: 'u1',
      slot: { column: 5, row: 0 },
      displayName: '守望之眼',
      baseType: '三相珠宝',
      rarity: '传奇',
      isUnidentified: false
    },
    quote: { matched: true, unitChaos: 50, highVolatility: true, source: 'cn-price-db' },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(watchersEye.highVarianceUnique, true)
  assert.equal(watchersEye.pricingStatus, 'pending')
  assert.equal(watchersEye.price, null)
  assert.equal(watchersEye.selected, false)

  // 6. 统一固定价模式：黄装也填入统一固定价并默认勾选，高价值重宝仍默认不勾选
  const fixedCfg = { ...cfg, pricingMode: 'fixed', fixedPriceAmount: 15, fixedPriceCurrency: 'chaos' }
  const rareItem = buildBatchListingPreviewItem({
    scannedItem: { id: 'r1', slot: { column: 6, row: 0 }, displayName: '灵巧之戒', rarity: '稀有' },
    quote: null,
    config: fixedCfg,
    chaosPerDivine: 200
  })
  assert.equal(rareItem.pricingStatus, 'fixed')
  assert.equal(rareItem.price, 15)
  assert.equal(rareItem.currency, 'chaos')
  assert.equal(rareItem.selected, true)

  const fixedMirrorCard = buildBatchListingPreviewItem({
    scannedItem: { id: 'r2', slot: { column: 6, row: 1 }, displayName: '明镜殿', rarity: '命运卡' },
    quote: null,
    config: fixedCfg,
    chaosPerDivine: 200
  })
  assert.equal(fixedMirrorCard.isHighValueWarning, true)
  assert.equal(fixedMirrorCard.selected, false)

  // 7. 切模式重算：保留手动编辑与已上架项
  const listedItem = { ...rareItem, id: 'r-listed', status: FAUSTUS_BATCH_ITEM_STATUS.LISTED, price: 2 }
  const recalc = recalculateBatchListingItems(
    [
      { ...rareItem, manualEdited: true, price: 88 },
      listedItem
    ],
    { ...cfg, pricingMode: 'auto' },
    { chaosPerDivine: 200 }
  )
  assert.equal(recalc[0].price, 88)
  assert.equal(recalc[1].status, FAUSTUS_BATCH_ITEM_STATUS.LISTED)

  // 8. 执行清单校验：正整数价格、合法坐标与币种
  const execItems = normalizeBatchListingExecutionItems([
    { id: 'e1', slot: { column: 0, row: 0, x: 1300, y: 600 }, price: 25, currency: 'chaos', itemName: '圣甲虫' }
  ])
  assert.equal(execItems.length, 1)
  assert.equal(execItems[0].price, 25)
  assert.throws(() => normalizeBatchListingExecutionItems([{ slot: { column: 0, row: 0 }, price: 1.5, currency: 'chaos' }]), /正整数/)
  assert.throws(() => normalizeBatchListingExecutionItems([{ slot: { column: 12, row: 0 }, price: 10, currency: 'chaos' }]), /坐标/)
  assert.throws(() => normalizeBatchListingExecutionItems([]), /至少勾选/)
})

test('主进程批上架服务：扫描合并估价、单件查价回填、执行上架满页停机与剩余保留', async () => {
  const sentEvents = []
  const mainActivations = []
  const locks = []
  const scanChildren = []
  const listChildren = []

  const priceCheckService = {
    getStatus: () => ({ league: 'S28' }),
    currentDcRate: () => ({ value: 200 }),
    ensureLocalPriceCacheLoaded: async () => null,
    resolveLocalQuoteForText: ({ item }) => {
      if (item.displayName === '伏击圣甲虫') {
        return { matched: true, unitChaos: 5, source: 'cn-price-db', sourceLabel: '国服价格库' }
      }
      if (item.displayName === '守望之眼') {
        return { matched: true, unitChaos: 60, highVolatility: true, source: 'cn-price-db', sourceLabel: '国服价格库' }
      }
      return null
    },
    quoteSingleItemHeadless: async ({ text }) => {
      assert.match(text, /灵巧之戒/)
      return {
        league: 'S28',
        queryId: 'q-1',
        totalListings: 18,
        sampleCount: 10,
        unitChaos: 80,
        dcRate: 200,
        listings: [{ amount: 80, currency: 'chaos', currencyLabel: '混沌石' }]
      }
    }
  }

  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    fileSystem: { existsSync: () => true, mkdirSync() {}, writeFileSync() {}, rmSync() {} },
    scriptPath: () => 'faustus_market_repricing.py',
    bagScriptPath: () => 'bag_auto_stash_template.py',
    priceCheckService,
    windowActivation: {
      activateGame: async () => ({ success: true }),
      activateMain: async opts => { mainActivations.push(opts); return { success: true } }
    },
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: {
      acquire: owner => { locks.push(['acquire', owner]); return { success: true } },
      release: owner => { locks.push(['release', owner]) }
    },
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send: (_ch, payload) => sentEvents.push(payload) }
    }),
    getGameClientBounds: async () => ({
      success: true,
      clientRect: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 },
      scaleFactor: 1
    }),
    batchScanProcessFactory: () => {
      const child = createMockChild()
      scanChildren.push(child)
      queueMicrotask(() => {
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({ event: 'inventory-scan-progress', scanned: 30, total: 60 }) + '\n')
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'inventory-scan-completed',
          snapshot: {
            scanId: 'scan-1',
            scannedAt: '2026-12-30T10:00:00Z',
            items: [
              { id: 'i1', slot: { column: 0, row: 0, x: 1300, y: 620 }, displayName: '伏击圣甲虫', rarity: '普通', stackSize: 4, rawText: '伏击圣甲虫' },
              { id: 'i2', slot: { column: 1, row: 0, x: 1350, y: 620 }, displayName: '混沌石', rarity: '通货', stackSize: 20, rawText: '混沌石' },
              { id: 'i3', slot: { column: 2, row: 0, x: 1400, y: 620 }, displayName: '守望之眼', rarity: '传奇', stackSize: 1, rawText: '守望之眼' },
              { id: 'i4', slot: { column: 3, row: 0, x: 1450, y: 620 }, displayName: '灵巧之戒', rarity: '稀有', stackSize: 1, rawText: '稀有度: 稀有\n灵巧之戒' }
            ]
          }
        }) + '\n')
        child.emit('close', 0)
      })
      return child
    },
    batchListProcessFactory: () => {
      const child = createMockChild()
      listChildren.push(child)
      queueMicrotask(() => {
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'batch-list-item', id: 'i1', itemName: '伏击圣甲虫', slot: { column: 0, row: 0 }, price: 19, currency: 'chaos', status: 'listed', reasonCode: 'item_listed'
        }) + '\n')
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'batch-list-item', id: 'i4', itemName: '灵巧之戒', slot: { column: 3, row: 0 }, price: 76, currency: 'chaos', status: 'remaining', reasonCode: 'shop_full'
        }) + '\n')
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'batch-list-shop-full', reasonCode: 'shop_full', remainingIds: ['i4'], processed: 1, total: 2, listedCount: 1, skippedCount: 0, failedCount: 0
        }) + '\n')
        child.emit('close', 0)
      })
      return child
    }
  })

  // 1. 悬浮条触发扫描背包 -> 自动过滤混沌石、合并估价、推 batch-list-preview-ready 并唤醒主窗
  const scanned = await manager.startBatchListingScanFromOverlay()
  assert.equal(scanChildren.length, 1)
  assert.equal(scanned.items.length, 3)
  assert.equal(scanned.items[0].itemName, '伏击圣甲虫')
  assert.equal(scanned.items[0].totalChaos, 20)
  assert.equal(scanned.items[0].price, 19)
  assert.equal(scanned.items[0].selected, true)
  assert.equal(scanned.items[1].itemName, '守望之眼')
  assert.equal(scanned.items[1].pricingStatus, 'pending')
  assert.equal(scanned.items[1].selected, false)
  assert.equal(scanned.items[2].itemName, '灵巧之戒')
  assert.equal(scanned.items[2].pricingStatus, 'pending')
  assert.ok(sentEvents.some(e => e.type === 'batch-list-preview-ready'))
  assert.ok(mainActivations.length >= 1)

  // 2. 单件查价回填
  const single = await manager.priceCheckBatchItem({
    itemId: 'i4',
    rawText: '稀有度: 稀有\n灵巧之戒',
    league: 'S28',
    stackSize: 1,
    config: { pricingMode: 'auto', priceMultiplierPercent: 95 },
    chaosPerDivine: 200
  })
  assert.equal(single.unitChaos, 80)
  assert.equal(single.suggestedPrice, 76)
  assert.equal(single.suggestedCurrency, 'chaos')
  assert.equal(single.source, 'live_trade')

  // 3. 执行批量上架 -> 满页停机并保留 remainingIds
  await manager.startBatchListing({
    items: [
      { id: 'i1', slot: { column: 0, row: 0, x: 1300, y: 620 }, price: 19, currency: 'chaos', itemName: '伏击圣甲虫' },
      { id: 'i4', slot: { column: 3, row: 0, x: 1450, y: 620 }, price: 76, currency: 'chaos', itemName: '灵巧之戒' }
    ]
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(listChildren.length, 1)
  const finalStatus = manager.getBatchListingStatus()
  assert.equal(finalStatus.status, 'shop_full')
  assert.equal(finalStatus.listedCount, 1)
  assert.deepEqual(finalStatus.remainingIds, ['i4'])
  assert.ok(sentEvents.some(e => e.type === 'batch-list-shop-full' && e.remainingIds[0] === 'i4'))
  assert.equal(locks.filter(l => l[0] === 'acquire').length, locks.filter(l => l[0] === 'release').length)
})

test('批上架 IPC Schema、跨服门禁与前端/悬浮条静态契约守卫', () => {
  // Schema 白名单校验
  assert.throws(() => normalizeFaustusBatchScanRequest({ unknownField: 1 }), /不支持/)
  assert.throws(() => normalizeFaustusBatchPriceCheckRequest({ itemId: '1', rawText: '' }), /缺少/)
  assert.throws(() => normalizeFaustusBatchStartRequest({ items: [] }), /至少勾选/)

  // 跨服门禁策略
  const intl = serverContext('international')
  assert.equal(serverChannelFailure(intl, 'faustus-batch-list-status', false), null)
  assert.equal(serverChannelFailure(intl, 'faustus-batch-list-stop', true), null)
  assert.equal(serverChannelFailure(intl, 'faustus-batch-list-stop-scan', true), null)

  // 前端子标签页与悬浮条契约
  const faustusView = readRepo('src/domains/faustus/FaustusView.vue')
  assert.match(faustusView, /PrimaryPageShell[\s\S]*?:tabs="pageTabs"/)
  assert.match(faustusView, /分段改价与取出/)
  assert.match(faustusView, /批量上架/)
  assert.match(faustusView, /FaustusBatchListingTab/)

  const batchTab = readRepo('src/domains/faustus/FaustusBatchListingTab.vue')
  assert.match(batchTab, /自动估价/)
  assert.match(batchTab, /统一固定价/)
  assert.match(batchTab, /扫描背包/)
  assert.match(batchTab, /开始上架/)
  assert.match(batchTab, /高价值警示/)
  assert.doesNotMatch(batchTab, /<el-radio(?:-button)?\b[^>]*\slabel=/)

  const overlayView = readRepo('src/domains/faustus/FaustusRepriceOverlayView.vue')
  assert.match(overlayView, /批量上架/)
  assert.match(overlayView, /startBatchListScanFromOverlay/)
})

test('[P0-1] 追梦重宝与高方差暗金国服/国际服官方名称完整对齐与 localPriceQuote 同步', () => {
  const autoCfg = createDefaultFaustusBatchListingConfig()
  const fixedCfg = { ...autoCfg, pricingMode: 'fixed', fixedPriceAmount: 10, fixedPriceCurrency: 'chaos' }

  // 1. 国服正式高价值重宝名单：即使无本地报价（quote=null）且在统一固定价模式下，也绝不默认勾选且必标警示
  const cnHighValueItems = [
    { name: '法师之血', baseType: '重革腰带', rarity: '传奇' },
    { name: 'Mageblood', baseType: 'Heavy Belt', rarity: 'Unique' },
    { name: '猎首', baseType: '皮革腰带', rarity: '传奇' },
    { name: 'Headhunter', baseType: 'Leather Belt', rarity: 'Unique' },
    { name: '卡兰德的魔镜', rarity: '通货' },
    { name: '卡兰德的魔镜碎片', rarity: '通货' },
    { name: '辛格拉的发辫', rarity: '通货' },
    { name: '辛格拉发丝', rarity: '通货' },
    { name: '明镜', rarity: '命运卡' },
    { name: '明镜殿', rarity: '命运卡' },
    { name: '药剂师', rarity: '命运卡' },
    { name: '一厢情愿', rarity: '命运卡' },
    { name: '瓦尔多的谜之匣', rarity: '通货' },
    { name: '原初之罪', baseType: '紫晶戒指', rarity: '传奇' },
    { name: '茁育助长', baseType: '紫晶药剂', rarity: '传奇' },
    { name: '再生的罪恶', baseType: '迷雾药剂', rarity: '传奇' },
    { name: '浮华', baseType: '赤红珠宝', rarity: '传奇' },
    { name: '卡兰德之触', baseType: '戒指', rarity: '传奇' }
  ]

  for (const [idx, item] of cnHighValueItems.entries()) {
    const preview = buildBatchListingPreviewItem({
      scannedItem: { id: `hv-cn-${idx}`, slot: { column: idx % 12, row: Math.floor(idx / 12) }, displayName: item.name, baseType: item.baseType || '', rarity: item.rarity },
      quote: null,
      config: fixedCfg,
      chaosPerDivine: 200
    })
    assert.equal(preview.isHighValueWarning, true, `${item.name} 必须触发高价值警示`)
    assert.equal(preview.selected, false, `${item.name} 在统一固定价下严禁默认勾选`)
  }

  // 2. 国服 + 英文高方差已鉴定暗金名单：自动估价绝不套用地板价（即使 quote.highVolatility=false）
  const highVarianceUniques = [
    { name: '禁断之火', baseType: '赤红珠宝' },
    { name: '禁断之肉', baseType: '钴蓝珠宝' },
    { name: '希望之线', baseType: '赤红珠宝' },
    { name: 'Thread of Hope', baseType: 'Crimson Jewel' },
    { name: '守望之眼', baseType: '三相珠宝' },
    { name: '崇高愿景', baseType: '三相珠宝' },
    { name: 'Sublime Vision', baseType: 'Prismatic Jewel' },
    { name: '无所遁形', baseType: '翠绿珠宝' },
    { name: '命运的拘束', baseType: '三相珠宝' },
    { name: '意义的光辉', baseType: '三相珠宝' },
    { name: 'The Light of Meaning', baseType: 'Prismatic Jewel' },
    { name: '再造恶意', baseType: '聚合之凝珠宝' },
    { name: '禁断的军帽', baseType: '强化巨盔' },
    { name: 'Forbidden Shako', baseType: 'Great Crown' },
    { name: '君主之肤', baseType: '简易之袍' },
    { name: '残酷的约束', baseType: '永恒珠宝' },
    { name: '好战的信仰', baseType: '永恒珠宝' },
    { name: '英勇悲剧', baseType: '永恒珠宝' },
    { name: '妄想症', baseType: '中型星团珠宝' },
    { name: '天神之音', baseType: '大型星团珠宝' },
    { name: '先祖回音', baseType: '钴蓝珠宝' },
    { name: '聚光之石', baseType: '赤红珠宝' },
    { name: '巨光谱', baseType: '赤红珠宝' },
    { name: '剥夺之念', baseType: '赤红珠宝' },
    { name: '恐惧之平衡', baseType: '钴蓝珠宝' },
    { name: '浮华', baseType: '赤红珠宝' }
  ]

  for (const [idx, uniq] of highVarianceUniques.entries()) {
    const isEn = /^[A-Za-z]/.test(uniq.name)
    const preview = buildBatchListingPreviewItem({
      scannedItem: {
        id: `var-${idx}`,
        slot: { column: idx % 12, row: Math.floor(idx / 12) },
        displayName: uniq.name,
        baseType: uniq.baseType,
        rarity: isEn ? 'Unique' : '传奇',
        isUnidentified: false
      },
      quote: { matched: true, unitChaos: 20, highVolatility: false, source: 'cn-price-db' },
      config: autoCfg,
      chaosPerDivine: 200
    })
    assert.equal(preview.highVarianceUnique, true, `${uniq.name} 必须识别为高方差暗金`)
    assert.equal(preview.pricingStatus, 'pending', `${uniq.name} 不得套用地板价`)
    assert.equal(preview.price, null, `${uniq.name} 价格必须为空待定价`)
    assert.equal(preview.selected, false, `${uniq.name} 严禁默认勾选`)
  }

  // 3. 同步验证 localPriceQuote 对国服官方重宝与高方差暗金均标 highVolatility=true
  const mockCatalog = {
    provider: 'cn-price-db',
    chaosPerDivine: 200,
    indexes: {
      exactByName: {
        '辛格拉的发辫': { name: '辛格拉的发辫', category: 'currency', chaosValue: 1000 },
        '卡兰德的魔镜碎片': { name: '卡兰德的魔镜碎片', category: 'currency', chaosValue: 800 },
        '明镜': { name: '明镜', category: 'divination', chaosValue: 900 },
        '一厢情愿': { name: '一厢情愿', category: 'divination', chaosValue: 300 },
        '瓦尔多的谜之匣': { name: '瓦尔多的谜之匣', category: 'currency', chaosValue: 200 }
      },
      uniques: {
        '禁断之火': [{ name: '禁断之火', chaosValue: 30 }],
        '禁断之肉': [{ name: '禁断之肉', chaosValue: 30 }],
        '希望之线': [{ name: '希望之线', chaosValue: 40 }],
        '无所遁形': [{ name: '无所遁形', chaosValue: 50 }],
        '崇高愿景': [{ name: '崇高愿景', chaosValue: 60 }],
        '意义的光辉': [{ name: '意义的光辉', chaosValue: 70 }],
        '命运的拘束': [{ name: '命运的拘束', chaosValue: 80 }],
        '再造恶意': [{ name: '再造恶意', chaosValue: 90 }],
        '禁断的军帽': [{ name: '禁断的军帽', chaosValue: 50 }],
        '君主之肤': [{ name: '君主之肤', chaosValue: 50 }],
        '天神之音': [{ name: '天神之音', chaosValue: 100 }],
        '聚光之石': [{ name: '聚光之石', chaosValue: 100 }],
        '残酷的约束': [{ name: '残酷的约束', chaosValue: 30 }],
        '好战的信仰': [{ name: '好战的信仰', chaosValue: 30 }],
        '英勇悲剧': [{ name: '英勇悲剧', chaosValue: 30 }]
      }
    }
  }
  for (const name of Object.keys(mockCatalog.indexes.exactByName)) {
    const q = resolveLocalPriceQuote({
      model: { item: { rarity: '通货', name, baseType: name }, identity: { name, type: name, displayName: name } },
      catalog: mockCatalog
    })
    assert.equal(q?.highVolatility, true, `localPriceQuote: ${name} 必须 highVolatility=true`)
    assert.equal(q?.autoSkippedOfficialQuery, false, `localPriceQuote: ${name} 不得跳过官网查价`)
  }
  for (const name of Object.keys(mockCatalog.indexes.uniques)) {
    const q = resolveLocalPriceQuote({
      model: { item: { rarity: '传奇', name, baseType: '珠宝' }, identity: { name, type: '珠宝', displayName: name }, facts: { identified: true } },
      catalog: mockCatalog
    })
    assert.equal(q?.highVolatility, true, `localPriceQuote: ${name} 必须 highVolatility=true`)
  }
})

test('[P0-2] 统一固定价模式与参数重算严守高方差暗金与 quote.highVolatility 防误卖红线', () => {
  const autoCfg = createDefaultFaustusBatchListingConfig()
  const fixedCfg = { ...autoCfg, pricingMode: 'fixed', fixedPriceAmount: 10, fixedPriceCurrency: 'chaos' }

  // 1. 英文/国服高方差暗金（不在 FAUSTUS_HIGH_VALUE_WARN_NAMES 内）在统一固定价模式下也必须标警示且默认不勾选
  for (const [idx, item] of [
    { name: "Watcher's Eye", baseType: 'Prismatic Jewel', rarity: 'Unique' },
    { name: 'Forbidden Flame', baseType: 'Crimson Jewel', rarity: 'Unique' },
    { name: 'Thread of Hope', baseType: 'Crimson Jewel', rarity: 'Unique' },
    { name: 'Voices', baseType: 'Large Cluster Jewel', rarity: 'Unique' },
    { name: 'Megalomaniac', baseType: 'Medium Cluster Jewel', rarity: 'Unique' },
    { name: '守望之眼', baseType: '三相珠宝', rarity: '传奇' },
    { name: '光彩夺目', baseType: '永恒珠宝', rarity: '传奇' }
  ].entries()) {
    const builtFixed = buildBatchListingPreviewItem({
      scannedItem: { id: `fx-${idx}`, slot: { column: idx, row: 0 }, displayName: item.name, baseType: item.baseType, rarity: item.rarity, isUnidentified: false },
      quote: null,
      config: fixedCfg,
      chaosPerDivine: 200
    })
    assert.equal(builtFixed.highVarianceUnique, true)
    assert.equal(builtFixed.isHighValueWarning, true, `${item.name} 统一固定价必须标警示`)
    assert.equal(builtFixed.selected, false, `${item.name} 统一固定价严禁自动勾选`)

    // 从自动模式构建后再切换到固定价模式重算，同样严禁勾选
    const builtAuto = buildBatchListingPreviewItem({
      scannedItem: { id: `au-${idx}`, slot: { column: idx, row: 1 }, displayName: item.name, baseType: item.baseType, rarity: item.rarity, isUnidentified: false },
      quote: { matched: true, unitChaos: 30 },
      config: autoCfg,
      chaosPerDivine: 200
    })
    const recalcFixed = recalculateBatchListingItems([builtAuto], fixedCfg, { chaosPerDivine: 200 })[0]
    assert.equal(recalcFixed.isHighValueWarning, true, `${item.name} 切固定价重算后必须保留警示`)
    assert.equal(recalcFixed.selected, false, `${item.name} 切固定价重算后严禁勾选`)
  }

  // 2. 靠 quote.highVolatility 标记的高波动堆叠重宝，在多次切模式/调倍率重算后绝不丢失警示与未勾选状态
  const volatileStackable = buildBatchListingPreviewItem({
    scannedItem: { id: 'vol-1', slot: { column: 0, row: 2 }, displayName: '某高波动赛季重宝', rarity: '通货', stackSize: 1 },
    quote: { matched: true, unitChaos: 50, highVolatility: true, source: 'cn-price-db', sourceLabel: '国服价格库' },
    config: autoCfg,
    chaosPerDivine: 200
  })
  assert.equal(volatileStackable.quoteHighVolatility, true)
  assert.equal(volatileStackable.isHighValueWarning, true)
  assert.equal(volatileStackable.selected, false)

  const afterMultiplier = recalculateBatchListingItems(
    [volatileStackable],
    { ...autoCfg, priceMultiplierPercent: 90 },
    { chaosPerDivine: 200 }
  )[0]
  assert.equal(afterMultiplier.isHighValueWarning, true, '调倍率重算后不得丢失 quote.highVolatility 警示')
  assert.equal(afterMultiplier.selected, false, '调倍率重算后不得自动勾选高波动重宝')

  const afterFixed = recalculateBatchListingItems([afterMultiplier], fixedCfg, { chaosPerDivine: 200 })[0]
  assert.equal(afterFixed.isHighValueWarning, true, '切固定价重算后不得丢失 quote.highVolatility 警示')
  assert.equal(afterFixed.selected, false, '切固定价重算后不得自动勾选高波动重宝')

  // 3. 验证重算时通过 itemName 依然命中 FAUSTUS_HIGH_VALUE_WARN_NAMES（防止只有 itemName 而无 name/displayName 时漏判）
  const magebloodPreview = buildBatchListingPreviewItem({
    scannedItem: { id: 'mb-1', slot: { column: 1, row: 2 }, displayName: '法师之血', baseType: '重革腰带', rarity: '传奇' },
    quote: null,
    config: autoCfg,
    chaosPerDivine: 200
  })
  const mbRecalcFixed = recalculateBatchListingItems([magebloodPreview], fixedCfg, { chaosPerDivine: 200 })[0]
  assert.equal(mbRecalcFixed.isHighValueWarning, true)
  assert.equal(mbRecalcFixed.selected, false)
})

test('[P1-2] quoteSingleItemHeadless 缺缓存汇率时使用传入/预热汇率，无汇率遇神圣石触发防污染守卫', async () => {
  const makeStubPriceCheckService = ({ cachedRate = null, refreshedRate = null, listings = [] } = {}) => {
    let currentRate = cachedRate
    let refreshCalls = 0
    const service = Object.create(PriceCheckService.prototype)
    service.runtime = { league: 'S28', options: {} }
    service.client = {
      server: { id: 'cn', label: '国服' },
      search: async () => ({ id: 'q-div', total: listings.length, result: listings.map((_, i) => `id-${i}`) }),
      fetch: async () => ({ result: listings })
    }
    service.auth = { getStatus: () => ({ authenticated: true, accountName: 'my-account' }) }
    service.syncLocalizationRevision = () => {}
    service.sanitizeOptions = opts => opts
    service.parse = () => ({ item: { name: '测试传奇' } })
    service.callRule = () => ({ query: {} })
    service.createResult = (queryId, total, rawEntries) => ({
      queryId,
      total,
      listings: rawEntries
    })
    service.currentDcRate = () => currentRate
    service.isIsolatedDcLeague = () => false
    service.refreshDcRate = async () => {
      refreshCalls += 1
      if (refreshedRate) currentRate = { value: refreshedRate }
      return currentRate
    }
    return { service, getRefreshCalls: () => refreshCalls }
  }

  // 场景 A：缓存无汇率，调用方传入 dcRate=200 -> 正确折算神圣石挂单（5D, 6D, 7D -> 中位数 6D = 1200C）
  const caseA = makeStubPriceCheckService({
    cachedRate: null,
    listings: [
      { id: '1', accountName: 's1', amount: 5, currency: 'divine', currencyLabel: '神圣石' },
      { id: '2', accountName: 's2', amount: 6, currency: 'divine', currencyLabel: '神圣石' },
      { id: '3', accountName: 's3', amount: 7, currency: 'divine', currencyLabel: '神圣石' }
    ]
  })
  const resA = await caseA.service.quoteSingleItemHeadless({ text: '稀有度: 传奇\n测试物品', league: 'S28', dcRate: 200 })
  assert.equal(resA.unitChaos, 1200)
  assert.equal(resA.dcRate, 200)
  assert.equal(resA.missingDcRate, false)
  assert.equal(resA.skippedDivineBecauseNoRate, 0)
  assert.equal(caseA.getRefreshCalls(), 0)

  // 场景 B：缓存无汇率且未传 dcRate -> 主动调用 refreshDcRate 预热后成功折算神圣石挂单
  const caseB = makeStubPriceCheckService({
    cachedRate: null,
    refreshedRate: 180,
    listings: [
      { id: '1', accountName: 's1', amount: 2, currency: 'divine', currencyLabel: '神圣石' },
      { id: '2', accountName: 's2', amount: 3, currency: 'divine', currencyLabel: '神圣石' }
    ]
  })
  const resB = await caseB.service.quoteSingleItemHeadless({ text: '稀有度: 传奇\n测试物品', league: 'S28' })
  assert.equal(caseB.getRefreshCalls(), 1)
  assert.equal(resB.dcRate, 180)
  assert.equal(resB.unitChaos, 450)
  assert.equal(resB.missingDcRate, false)

  // 场景 C：汇率预热也失败（dcRate <= 0），且挂单中既有神圣石又有残余低价 5C -> 必须熔断，绝不用 5C 污染！
  const caseC = makeStubPriceCheckService({
    cachedRate: null,
    refreshedRate: null,
    listings: [
      { id: '1', accountName: 's1', amount: 5, currency: 'chaos', currencyLabel: '混沌石' },
      { id: '2', accountName: 's2', amount: 10, currency: 'divine', currencyLabel: '神圣石' },
      { id: '3', accountName: 's3', amount: 12, currency: 'divine', currencyLabel: '神圣石' }
    ]
  })
  const resC = await caseC.service.quoteSingleItemHeadless({ text: '稀有度: 传奇\n测试物品', league: 'S28' })
  assert.equal(resC.skippedDivineBecauseNoRate, 2)
  assert.equal(resC.missingDcRate, true)
  assert.equal(resC.unitChaos, null, '缺汇率且存在神圣石挂单时严禁拿 5C 低价回填')
  assert.equal(resC.sampleCount, 0)

  // 场景 D：batchListingService.priceCheckSingleItem 必须先解析汇率并传入 quoteSingleItemHeadless
  let receivedDcRate = null
  const manager = new FaustusManager({
    priceCheckService: {
      getStatus: () => ({ league: 'S28' }),
      currentDcRate: () => null,
      quoteSingleItemHeadless: async ({ dcRate }) => {
        receivedDcRate = dcRate
        return {
          league: 'S28',
          totalListings: 3,
          sampleCount: 3,
          unitChaos: dcRate ? 6 * dcRate : null,
          dcRate: dcRate || null,
          missingDcRate: !dcRate,
          skippedDivineBecauseNoRate: dcRate ? 0 : 3,
          listings: []
        }
      }
    },
    dcRateService: {
      fetchRate: async () => ({ chaosPerDivine: 210 })
    }
  })
  const single = await manager.priceCheckBatchItem({
    itemId: 'div-item',
    rawText: '稀有度: 传奇\n高价珠宝',
    league: 'S28',
    config: { pricingMode: 'auto', priceMultiplierPercent: 95, divineSwitchThreshold: 1 }
  })
  assert.equal(receivedDcRate, 210, 'priceCheckSingleItem 必须提前解析并传入 dcRate')
  assert.equal(single.unitChaos, 1260)
  assert.equal(single.suggestedCurrency, 'divine')
  assert.equal(single.suggestedPrice, 5)
  assert.equal(single.missingDcRate, false)
})

test('[P1-3] 国际服汉化冷启动直接 startBatchListing 时先预热只读本地化词典并下发中文锚点', async () => {
  let ensureCalled = 0
  let revision = ''
  let writtenConfig = null
  let childRef = null

  const manager = new FaustusManager({
    server: serverContext('international'),
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    fileSystem: {
      existsSync: () => true,
      mkdirSync() {},
      writeFileSync(_p, content) { writtenConfig = JSON.parse(String(content)) },
      rmSync() {}
    },
    scriptPath: () => 'faustus_market_repricing.py',
    windowActivation: {
      activateGame: async () => ({ success: true }),
      activateMain: async () => ({ success: true })
    },
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    getGameClientBounds: async () => ({
      success: true,
      clientRect: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 },
      scaleFactor: 1
    }),
    localizationRevisionProvider: () => revision,
    localizationStatusProvider: () => ({ mode: 'simplified', mappingState: 'active' }),
    localizationProvider: () => revision ? [
      { kind: 'dat', table: 'clientstrings2', id: 'AsyncTradeStashPanelTitle', field: 'Text', en: 'Merchant', cn: '商人' },
      { kind: 'dat', table: 'clientstrings2', id: 'AsyncTradeStashTabName', field: 'Text', en: 'Shop', cn: '商店' },
      { kind: 'dat', table: 'clientstrings2', id: 'AsyncTradeStashPanelPriceItemConfirmationTitle', field: 'Text', en: 'Set Item Price', cn: '设置物品价格' },
      { kind: 'dat', table: 'clientstrings2', id: 'AsyncTradeStashPanelPriceItemConfirmationActionButton', field: 'Text', en: 'List Item', cn: '上架物品' },
      { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyRerollRare', field: 'Name', en: 'Chaos Orb', cn: '混沌石' },
      { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyModValues', field: 'Name', en: 'Divine Orb', cn: '神圣石' }
    ] : [],
    ensureLocalization: async () => {
      ensureCalled += 1
      revision = 'rev-intl-cn-1'
    },
    batchListProcessFactory: () => {
      const child = createMockChild()
      childRef = child
      queueMicrotask(() => {
        child.stdout.emit('data', 'EVENT ' + JSON.stringify({
          event: 'batch-list-completed', processed: 1, total: 1, listedCount: 1, skippedCount: 0, failedCount: 0
        }) + '\n')
        child.emit('close', 0)
      })
      return child
    }
  })

  await manager.startBatchListing({
    items: [
      { id: 'intl-1', slot: { column: 0, row: 0, x: 1300, y: 620 }, price: 15, currency: 'chaos', itemName: '伏击圣甲虫' }
    ]
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(childRef)
  assert.equal(ensureCalled, 1, '国际服汉化冷启动 startBatchListing 必须调用 ensureLocalization')
  assert.ok(writtenConfig?.runtime_language?.anchors?.priceTitle?.includes('设置物品价格'), '必须包含中文价格窗标题锚点')
  assert.ok(writtenConfig?.runtime_language?.anchors?.submit?.includes('上架物品'), '必须包含中文上架按钮锚点')
  assert.ok(writtenConfig?.runtime_language?.anchors?.merchant?.includes('商人'), '必须包含中文商人锚点')
  assert.ok(writtenConfig?.runtime_language?.anchors?.shop?.includes('商店'), '必须包含中文商店锚点')
})

test('Item 708 Slice A: 浮士德批上架放通未鉴定盲盒/红兽/T17 0ms 估价，且未鉴定盲盒与热门红兽保留防误低价警示', () => {
  const cfg = createDefaultFaustusBatchListingConfig()

  // 1. 未鉴定暗金盲盒（守望之眼 300C = 1.5D < 5D 警戒线）：获得 0ms 参考价，同时强制 isHighValueWarning=true 且默认不勾选
  const unidEye = buildBatchListingPreviewItem({
    scannedItem: {
      id: 'unid-eye',
      slot: { column: 0, row: 0 },
      displayName: '守望之眼',
      baseType: '三相珠宝',
      rarity: '传奇',
      isUnidentified: true
    },
    quote: {
      matched: true,
      kind: 'unique',
      category: 'unique',
      unitChaos: 300,
      source: 'crowdsourced',
      sourceLabel: '众包行情',
      highVolatility: true
    },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(unidEye.pricingStatus, 'priced')
  assert.equal(unidEye.unitChaos, 300)
  assert.equal(unidEye.highVarianceUnique, false, '未鉴定盲盒不应被当成已鉴定高方差传奇判待定价')
  assert.equal(unidEye.isHighValueWarning, true, '未鉴定盲盒必须保留高风险防误卖警示')
  assert.equal(unidEye.selected, false, '未鉴定盲盒默认不可自动勾选')

  // 2. 热门高价值传奇红兽（黑羽之莫丽根 320C）：获得 0ms 参考价，同时强制 isHighValueWarning=true 且默认不勾选
  const hotBeast = buildBatchListingPreviewItem({
    scannedItem: {
      id: 'hot-beast',
      slot: { column: 1, row: 0 },
      displayName: '黑羽之莫丽根',
      baseType: '黑羽之莫丽根',
      rarity: '传奇',
      categoryRaw: '已捕获野兽'
    },
    quote: {
      matched: true,
      kind: 'beast',
      category: 'beast',
      unitChaos: 320,
      source: 'crowdsourced',
      sourceLabel: '众包行情'
    },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(hotBeast.pricingStatus, 'priced')
  assert.equal(hotBeast.unitChaos, 320)
  assert.equal(hotBeast.highVarianceUnique, false)
  assert.equal(hotBeast.isHighValueWarning, true, '热门高价值红兽必须保留防误低价警示')
  assert.equal(hotBeast.selected, false)

  // 3. 3.30 无阶级 T17 梦魇地图（110C）：获得 0ms 参考价并可自动勾选
  const t17Map = buildBatchListingPreviewItem({
    scannedItem: {
      id: 't17-map',
      slot: { column: 2, row: 0 },
      displayName: '梦魇地图',
      baseType: '梦魇地图',
      rarity: '普通'
    },
    quote: {
      matched: true,
      kind: 'map',
      category: 'map',
      unitChaos: 110,
      source: 'crowdsourced',
      sourceLabel: '众包行情'
    },
    config: cfg,
    chaosPerDivine: 200
  })
  assert.equal(t17Map.pricingStatus, 'priced')
  assert.equal(t17Map.price, 104) // floor(110 * 0.95)
  assert.equal(t17Map.isHighValueWarning, false)
  assert.equal(t17Map.selected, true)

  // 4. 切换参数重算后未鉴定盲盒与热门红兽仍保持警示不误勾选
  const recalculated = recalculateBatchListingItems([unidEye, hotBeast, t17Map], {
    ...cfg,
    priceMultiplierPercent: 90
  }, { chaosPerDivine: 200 })
  assert.equal(recalculated[0].isHighValueWarning, true)
  assert.equal(recalculated[0].selected, false)
  assert.equal(recalculated[1].isHighValueWarning, true)
  assert.equal(recalculated[1].selected, false)
  assert.equal(recalculated[2].price, 99)
  assert.equal(recalculated[2].selected, true)
})
