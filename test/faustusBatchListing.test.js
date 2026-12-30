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
