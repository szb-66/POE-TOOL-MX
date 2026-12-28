import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import {
  ATLAS_CONSUMABLE_SPECS,
  ATLAS_THREAD_SPECS,
  MAIN_STRATEGIES,
  PRICEABLE_VARIANT_NODE_IDS,
  PRICEABLE_VARIANT_SPECS,
  buildAtlasGraph,
  encodeAtlasTreeUrl,
  evaluateVariantMarketPrices,
  extractRecommendedVariantMap,
  isPriceableVariantNode,
  resolveAtlasMapSetup,
  solveAtlasPlan
} from '../src/utils/atlasTree/index.js'
import { useAtlasTreeStore } from '../src/stores/atlasTree.js'
import { AtlasTreeVariantMarketService } from '../electron/modules/atlasTree/variantMarketService.js'
import {
  POE_NINJA_EXCHANGE_TYPES,
  PoeNinjaPriceProvider,
  buildPriceCatalog
} from '../electron/modules/stashValuation/priceProvider.js'
import { buildCnPriceCatalogFromSnapshot } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
const CN_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
const EN_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))
const GRAPH = buildAtlasGraph(SNAPSHOT)

function readRepo(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8')
}

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear()
  }
}

function extractExposedApiFromPreload(relPath) {
  const code = readRepo(relPath)
  let exposedApi = null
  const invokedChannels = []
  const subscribedChannels = []
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(_name, api) {
        exposedApi = api
      }
    },
    ipcRenderer: {
      invoke: (channel, ...args) => {
        invokedChannels.push({ channel, args })
        return Promise.resolve({ ok: true })
      },
      send: () => {},
      sendSync: () => ({ id: 'cn', capabilities: {} }),
      on: (channel) => {
        subscribedChannels.push(channel)
      },
      removeListener: () => {}
    },
    webUtils: { getPathForFile: () => '' }
  }
  const sandbox = {
    require: (id) => {
      if (id === 'electron') return mockElectron
      throw new Error(`Unexpected require: ${id}`)
    },
    module: { exports: {} },
    exports: {},
    console,
    process
  }
  vm.runInNewContext(code, sandbox, { filename: relPath })
  return { exposedApi, invokedChannels, subscribedChannels }
}

test('3.30 全部 13 个可计价变体大点的节点/effect ID 与官方中英文映射 100% 精准对齐', () => {
  assert.equal(PRICEABLE_VARIANT_NODE_IDS.length, 13)

  const cnLabelValues = new Set(Object.values(CN_CATALOG.currencyLabels || {}))
  const enLabelValues = new Set(Object.values(EN_CATALOG.currencyLabels || {}))

  for (const nodeId of PRICEABLE_VARIANT_NODE_IDS) {
    const spec = PRICEABLE_VARIANT_SPECS[nodeId]
    const node = GRAPH.getNode(nodeId)
    assert.ok(node && node.isVariant, `节点 ${nodeId} 必须是 3.30 变体大点`)
    assert.equal(
      spec.options.length,
      node.variantEffects.length,
      `节点 ${nodeId} (${node.name}) 规则选项数必须与 3.30 快照完全一致`
    )

    const validEffects = new Set(node.variantEffects.map((ef) => ef.effect))
    for (const opt of spec.options) {
      assert.ok(validEffects.has(opt.effectId), `节点 ${nodeId} 包含未知 effectId ${opt.effectId}`)
      assert.ok(opt.tiers.length >= 1)
      // 除野兽族群（7018，物品在 stash Beast 而非 currencyLabels）外，核验首层官方中英文名均存在于官方目录
      if (nodeId !== '7018') {
        const primaryItem = opt.tiers[0].items[0]
        assert.ok(
          cnLabelValues.has(primaryItem.canonicalName),
          `节点 ${nodeId} 缺少国服官方目录项: ${primaryItem.canonicalName}`
        )
        assert.ok(
          enLabelValues.has(primaryItem.canonicalNameEn),
          `节点 ${nodeId} 缺少国际服官方目录项: ${primaryItem.canonicalNameEn}`
        )
      }
    }
  }

  // 显式核对庄园 12826（树木栽培）三种根须中英文 100% 精确配对
  const harvestNode = GRAPH.getNode('12826')
  const harvestEffectById = new Map(harvestNode.variantEffects.map((ef) => [ef.effect, ef]))
  assert.equal(harvestEffectById.get(10181).cleanStats[0], '活性根须')
  assert.equal(harvestEffectById.get(10181).cleanStatsEn[0], 'Vivid Roots')
  assert.equal(harvestEffectById.get(47548).cleanStats[0], '荒野根须')
  assert.equal(harvestEffectById.get(47548).cleanStatsEn[0], 'Wild Roots')
  assert.equal(harvestEffectById.get(13897).cleanStats[0], '原始根须')
  assert.equal(harvestEffectById.get(13897).cleanStatsEn[0], 'Primal Roots')

  const harvestSpecById = new Map(PRICEABLE_VARIANT_SPECS['12826'].options.map((o) => [o.effectId, o]))
  assert.equal(harvestSpecById.get(10181).tiers[0].items[0].canonicalName, '活性黄晶命能')
  assert.equal(harvestSpecById.get(10181).tiers[0].items[0].canonicalNameEn, 'Vivid Crystallised Lifeforce')
  assert.equal(harvestSpecById.get(47548).tiers[0].items[0].canonicalName, '狂野紫晶命能')
  assert.equal(harvestSpecById.get(47548).tiers[0].items[0].canonicalNameEn, 'Wild Crystallised Lifeforce')
  assert.equal(harvestSpecById.get(13897).tiers[0].items[0].canonicalName, '原始蓝晶命能')
  assert.equal(harvestSpecById.get(13897).tiers[0].items[0].canonicalNameEn, 'Primal Crystallised Lifeforce')

  // 纯机制偏好变体不得纳入计价
  for (const nonPriceableId of ['712', '3926', '5138', '12887', '28029', '28477', '44063', '61698']) {
    assert.equal(isPriceableVariantNode(nonPriceableId), false)
  }
})

test('市价波动时庄园命能、精华、丝线（增率 max / 屏蔽 min）与军团（水晶优先 / 印记回退）精准切换', () => {
  // 场景 A：黄命能 > 蓝命能 > 紫命能
  const marketA = evaluateVariantMarketPrices({
    '活性黄晶命能': 0.08,
    '原始蓝晶命能': 0.05,
    '狂野紫晶命能': 0.02,
    '傲视之破空精华': 60,
    '忌妒之破空精华': 7,
    '忌惮之破空精华': 11,
    '凄惨之破空精华': 10,
    '致命贪婪丝线': 30.5,
    '裂隙丝线': 1.0,
    '仪式丝线': 2.0,
    '先祖秘藏丝线': 0.5,
    '穿越丝线': 0.75,
    '马拉克斯雾隐水晶': 730,
    '圣堂雾隐水晶': 240,
    '瓦尔雾隐水晶': 34,
    '卡鲁雾隐水晶': 20,
    '帝国雾隐水晶': 10
  }, { serverId: 'cn', league: 'S31赛季' })

  assert.equal(marketA.ready, true)
  assert.equal(marketA.nodes['12826'].recommendedEffectId, 10181) // 活性根须
  assert.equal(marketA.nodes['12826'].options['10181'].displayText, '80 C/千')
  assert.equal(marketA.nodes['12826'].options['10181'].unitDisplayText, '0.08 C/个')
  assert.equal(marketA.nodes['42092'].recommendedEffectId, 30259) // 傲视 60 C
  assert.equal(marketA.nodes['54685'].recommendedEffectId, 64463) // 右旋丝线 -> 致命贪婪 30.5 C (max)
  assert.equal(marketA.nodes['64980'].recommendedEffectId, 43149) // 残损丝线 -> 先祖秘藏 0.5 C (min 屏蔽最便宜)
  assert.equal(marketA.nodes['64980'].selectionMode, 'min')
  assert.equal(marketA.nodes['39977'].recommendedEffectId, 64739) // 马拉克斯雾隐水晶 730 C
  assert.equal(marketA.nodes['39977'].basisLabel, '雾隐水晶')

  // 场景 B：翻转市价——紫命能最高、忌妒精华反超、国际服无雾隐水晶时自动一致回退永恒印记
  const marketB = evaluateVariantMarketPrices({
    'Vivid Crystallised Lifeforce': 0.0403,
    'Primal Crystallised Lifeforce': 0.0481,
    'Wild Crystallised Lifeforce': 0.0612,
    'Deafening Essence of Scorn': 12,
    'Deafening Essence of Envy': 45,
    'Deafening Essence of Dread': 8,
    'Deafening Essence of Misery': 9,
    'Timeless Eternal Emblem': 52,
    'Timeless Maraketh Emblem': 37,
    'Timeless Templar Emblem': 26,
    'Timeless Karui Emblem': 7,
    'Timeless Vaal Emblem': 4,
    'Burial Medallion': 1.08,
    'Exotic Coinage': 2.02,
    'Astragali': 0.46,
    'Scrap Metal': 0.18
  }, { serverId: 'international', league: 'Covens' })

  assert.equal(marketB.nodes['12826'].recommendedEffectId, 47548) // 荒野根须 (Wild)
  assert.equal(marketB.nodes['12826'].options['47548'].displayTextEn, '61.2 C/1k')
  assert.equal(marketB.nodes['42092'].recommendedEffectId, 2272) // 忌妒反超
  assert.equal(marketB.nodes['39977'].recommendedEffectId, 34298) // 永恒帝国印记 52 C
  assert.equal(marketB.nodes['39977'].basisLabelEn, 'Timeless Emblem')
  assert.equal(marketB.nodes['7788'].recommendedEffectId, 131) // 图金 Exotic Coinage 2.02 C

  // 校验 solveAtlasPlan 接入实时推荐后自动切换
  const solvedHarvestA = solveAtlasPlan(GRAPH, {
    budget: 125,
    mainStrategyId: 'sacred_flora',
    marketRecommendedVariants: extractRecommendedVariantMap(marketA)
  })
  const solvedHarvestB = solveAtlasPlan(GRAPH, {
    budget: 125,
    mainStrategyId: 'sacred_flora',
    marketRecommendedVariants: extractRecommendedVariantMap(marketB)
  })
  assert.equal(solvedHarvestA.variants['12826'], 10181)
  assert.equal(solvedHarvestB.variants['12826'], 47548)
})

test('Store 自动优选 + 手动改选/导入链接不被覆盖 + 一键恢复最高价 + 同步编码与浮窗快照', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const store = useAtlasTreeStore()

  // 初始蓝命能最高 (13897)
  const primalBest = evaluateVariantMarketPrices({
    '原始蓝晶命能': 0.1,
    '活性黄晶命能': 0.0625,
    '狂野紫晶命能': 0.01
  }, { serverId: 'cn', league: 'S31赛季' })

  await store.ensureLoaded({
    graphOverride: GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  // 切到神圣植物（庄园）主玩法：先是静态默认 10181（活性根须）
  store.selectMainStrategy('sacred_flora')
  assert.ok(store.allocatedSet.has('12826'))
  assert.equal(store.variants['12826'], 10181)

  // 行情异步就绪 -> 自动优选为原始根须 (13897)，且同步更新编码与浮窗快照
  store.applyVariantMarketSnapshot(primalBest)
  assert.equal(store.variants['12826'], 13897)
  assert.equal(store.overlaySnapshot.variants['12826'], 13897)
  const hashPrimal = store.encodedLink.hash

  // 行情翻转紫命能最高 (47548) -> 未手动改选时自动跟随切换
  const wildBest = evaluateVariantMarketPrices({
    '原始蓝晶命能': 0.04,
    '活性黄晶命能': 0.05,
    '狂野紫晶命能': 0.09
  }, { serverId: 'cn', league: 'S31赛季' })
  store.applyVariantMarketSnapshot(wildBest)
  assert.equal(store.variants['12826'], 47548)
  assert.notEqual(store.encodedLink.hash, hashPrimal)

  // 用户手动改选活性根须 (10181) -> 后续行情再怎么变都不得悄悄覆盖
  assert.equal(store.setVariantEffect('12826', 10181), true)
  assert.equal(store.variants['12826'], 10181)
  store.applyVariantMarketSnapshot(primalBest)
  assert.equal(store.variants['12826'], 10181, '用户手动改选的变体不得被行情刷新覆盖')
  store.selectMainStrategy('sacred_flora')
  assert.equal(store.variants['12826'], 10181, '重新算盘时也必须保留用户手动改选')

  // 点击「按当前最高价选」-> 立即切到当前最高价 (13897) 并解除锁定
  assert.equal(store.applyMarketRecommendedVariant('12826'), true)
  assert.equal(store.variants['12826'], 13897)
  assert.equal(store.overlaySnapshot.variants['12826'], 13897)

  // 撤销可回滚到手动改选态，重做/再应用后又能随行情切换
  assert.equal(store.undo(), true)
  assert.equal(store.variants['12826'], 10181)
  assert.equal(store.applyMarketRecommendedVariant('12826'), true)
  store.applyVariantMarketSnapshot(wildBest)
  assert.equal(store.variants['12826'], 47548, '恢复最高价后应重新跟随后续行情切换')

  // 导入带显式变体的官方链接 -> 必须严格保留链接内变体，不得被自动行情覆盖
  const explicitUrl = encodeAtlasTreeUrl({
    allocatedNodeIds: store.allocatedNodeIds,
    variants: { ...store.variants, '12826': 10181 },
    serverId: 'cn'
  }).cnUrl
  const imported = store.importOfficialUrl(explicitUrl)
  assert.equal(imported.ok, true)
  assert.equal(store.variants['12826'], 10181)
  store.applyVariantMarketSnapshot(primalBest)
  assert.equal(store.variants['12826'], 10181, '导入官方链接的显式变体不得被行情自动覆盖')

  // 未点亮变体 12826 时点击「按当前最高价选」：自动最短路径点亮并采用当前最高价(13897)，一次 undo 回滚
  store.clearBoard()
  assert.equal(store.allocatedSet.has('12826'), false)
  assert.equal(store.applyMarketRecommendedVariant('12826'), true)
  assert.equal(store.allocatedSet.has('12826'), true)
  assert.equal(store.variants['12826'], 13897)
  assert.equal(store.overlaySnapshot.variants['12826'], 13897)
  assert.equal(store.undo(), true)
  assert.equal(store.allocatedSet.has('12826'), false)
  assert.equal(store.usedPoints, 0)
})

test('无价格数据 / 部分缺失 / 异常值时优雅降级零报错且无 NaN', () => {
  // 1. 完全空数据 / null / undefined
  for (const input of [null, undefined, {}, { indexes: { exactByName: {} } }]) {
    const res = evaluateVariantMarketPrices(input)
    assert.equal(res.ready, false)
    assert.equal(res.pricedNodeCount, 0)
    assert.deepEqual(res.nodes, {})
    assert.deepEqual(extractRecommendedVariantMap(res), {})
  }

  // 2. 仅 1 个选项有效价格 + 其他选项缺失/NaN/负数 -> 不盲目产出推荐，展示无 NaN
  const partial = evaluateVariantMarketPrices({
    '活性黄晶命能': 0.05,
    '狂野紫晶命能': Number.NaN,
    '原始蓝晶命能': -3
  })
  assert.equal(partial.ready, false)
  assert.equal(partial.nodes['12826'].recommendedEffectId, null)
  assert.equal(partial.nodes['12826'].options['10181'].displayText, '50 C/千')
  assert.equal(partial.nodes['12826'].options['47548'].displayText, '')
  assert.equal(partial.nodes['12826'].options['13897'].displayText, '')
  assert.doesNotMatch(JSON.stringify(partial), /NaN|Infinity/)

  // 3. solveAtlasPlan 在无行情时回退到静态默认（神圣植物 -> 活性根须 10181）
  const fallbackPlan = solveAtlasPlan(GRAPH, {
    budget: 125,
    mainStrategyId: 'sacred_flora',
    marketRecommendedVariants: extractRecommendedVariantMap(partial)
  })
  assert.equal(fallbackPlan.variants['12826'], 10181)
})

test('主进程 AtlasTreeVariantMarketService: 缓存命中零阻塞、过期静默刷新推送与国服/国际服兼容', async () => {
  const nowMs = 1_700_000_000_000
  const cnCatalog = buildCnPriceCatalogFromSnapshot({
    schemaVersion: 1,
    generatedAt: new Date(nowMs - 60_000).toISOString(),
    currency: {
      cleanedAt: new Date(nowMs - 60_000).toISOString(),
      items: [
        { name: '原始蓝晶命能', engname: 'Primal Crystallised Lifeforce', chaos: 0.1 },
        { name: '活性黄晶命能', engname: 'Vivid Crystallised Lifeforce', chaos: 0.0625 },
        { name: '狂野紫晶命能', engname: 'Wild Crystallised Lifeforce', chaos: 0.01 }
      ]
    }
  }, { league: 'S31赛季', fetchedAt: nowMs - 60_000 })

  let fetchCount = 0
  const fakeCnProvider = {
    getCachedCatalogSync: () => cnCatalog,
    loadCachedCatalog: async () => cnCatalog,
    fetchLeaguePrices: async () => {
      fetchCount += 1
      return cnCatalog
    }
  }

  const cnService = new AtlasTreeVariantMarketService({
    server: { id: 'cn' },
    cnPriceDbProvider: fakeCnProvider,
    getLeague: () => 'S31赛季',
    now: () => nowMs
  })

  // 新鲜缓存：直接返回且不触发网络请求
  const freshRes = await cnService.getVariantMarketPrices()
  assert.equal(freshRes.ready, true)
  assert.equal(freshRes.fromCache, true)
  assert.equal(freshRes.refreshing, false)
  assert.equal(freshRes.nodes['12826'].recommendedEffectId, 13897)
  assert.equal(fetchCount, 0)

  // 国际服缓存缺失：立即非阻塞返回 refreshing=true，后台刷新完成后推送 onUpdated
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    fetchedAt: nowMs,
    exchangeEntries: [
      { name: 'Wild Crystallised Lifeforce', category: 'currency', chaosValue: 0.0545 },
      { name: 'Primal Crystallised Lifeforce', category: 'currency', chaosValue: 0.0481 },
      { name: 'Vivid Crystallised Lifeforce', category: 'currency', chaosValue: 0.0403 }
    ]
  })
  const pushed = []
  const intlService = new AtlasTreeVariantMarketService({
    server: { id: 'international' },
    poeNinjaPriceProvider: {
      getCachedCatalogSync: () => null,
      loadCachedCatalog: async () => null,
      fetchLeaguePrices: async () => intlCatalog
    },
    getLeague: () => 'Covens',
    now: () => nowMs,
    onUpdated: (payload) => pushed.push(payload)
  })

  const immediate = await intlService.getVariantMarketPrices()
  assert.equal(immediate.ready, false)
  assert.equal(immediate.refreshing, true)
  await intlService.backgroundRefreshInFlight
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].ready, true)
  assert.equal(pushed[0].serverId, 'international')
  assert.equal(pushed[0].nodes['12826'].recommendedEffectId, 47548)
})

test('IPC / preload.cjs / src/api/electron.js 通道完整对齐校验', async () => {
  const { exposedApi, invokedChannels, subscribedChannels } = extractExposedApiFromPreload('electron/preload.cjs')
  assert.ok(exposedApi.atlasTree, 'preload.cjs 必须暴露 atlasTree 命名空间')
  assert.equal(typeof exposedApi.atlasTree.getVariantMarketPrices, 'function')
  assert.equal(typeof exposedApi.atlasTree.onVariantMarketUpdated, 'function')

  await exposedApi.atlasTree.getVariantMarketPrices({ force: true })
  assert.equal(invokedChannels[0].channel, 'atlas-tree:get-variant-market-prices')
  assert.deepEqual(invokedChannels[0].args, [{ force: true }])

  const unsub = exposedApi.atlasTree.onVariantMarketUpdated(() => {})
  assert.equal(typeof unsub, 'function')
  assert.ok(subscribedChannels.includes('atlas-tree:variant-market-updated'))

  const electronJsSrc = readRepo('src/api/electron.js')
  assert.match(electronJsSrc, /atlasTree:\s*\{[\s\S]*?getVariantMarketPrices:/)
  assert.match(electronJsSrc, /window\.electronAPI\.atlasTree\?\.getVariantMarketPrices/)
  assert.match(electronJsSrc, /window\.electronAPI\.atlasTree\?\.onVariantMarketUpdated/)

  const ipcAtlasSrc = readRepo('electron/modules/ipc/atlasTree.js')
  assert.match(ipcAtlasSrc, /ipcMain\.handle\('atlas-tree:get-variant-market-prices'/)
  assert.match(ipcAtlasSrc, /'atlas-tree:variant-market-updated'/)
})

test('itemPrices 覆盖全部 10 种 3.30 丝线与常用耗材，且国际服 Thread 缺失时静默兼容不报错', async () => {
  assert.equal(ATLAS_THREAD_SPECS.length, 10)
  assert.ok(ATLAS_CONSUMABLE_SPECS.length >= 4)

  const market = evaluateVariantMarketPrices({
    '先祖秘藏丝线': 0.5,
    '菌潮丝线': 0.5,
    '穿越丝线': 0.75,
    '背叛者丝线': 0.3,
    '猎魔丝线': 0.2,
    '裂隙丝线': 1.0,
    '仪式丝线': 2.0,
    '军团丝线': 3.0,
    '深渊丝线': 3.44,
    '致命贪婪丝线': 30.5,
    '回廊之不灭余烬': 30,
    '贪婪之贤主钉': 819.5,
    '丝线之贤主钉': 5.36,
    '丝线的雾魇宝珠': 15.21
  }, { serverId: 'cn', league: 'S31赛季' })

  for (const spec of ATLAS_THREAD_SPECS) {
    assert.ok(market.itemPrices[spec.id]?.chaosValue > 0, `itemPrices 应覆盖丝线 ${spec.id}`)
  }
  assert.equal(market.itemPrices.allflame_cloister.chaosValue, 30)
  assert.equal(market.itemPrices.chisel_avarice.chaosValue, 819.5)
  assert.equal(market.itemPrices.chisel_threads.chaosValue, 5.36)
  assert.equal(market.itemPrices.threaded_delirium_orb.chaosValue, 15.21)

  // 无效值/负值/0 不得入库
  const invalidMarket = evaluateVariantMarketPrices({
    '先祖秘藏丝线': 0,
    '菌潮丝线': -2,
    '穿越丝线': Number.NaN
  })
  assert.deepEqual(invalidMarket.itemPrices, {})

  // POE_NINJA_EXCHANGE_TYPES 应包含 optional: true 的 Thread，404/500 时静默忽略不影响其他品类
  const threadExchangeSpec = POE_NINJA_EXCHANGE_TYPES.find((s) => s.type === 'Thread')
  assert.ok(threadExchangeSpec && threadExchangeSpec.optional === true)

  const provider = new PoeNinjaPriceProvider({
    fetchImpl: async (url) => {
      if (url.includes('type=Thread')) {
        return { ok: false, status: 500, json: async () => ({}) }
      }
      if (url.includes('type=Currency')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            core: { primary: 'chaos', rates: { divine: 0.005 }, items: [] },
            items: [{ id: 'divine', name: 'Divine Orb', category: 'Currency' }],
            lines: [{ id: 'divine', primaryValue: 200 }]
          })
        }
      }
      return { ok: false, status: 404, json: async () => null }
    }
  })
  const catalog = await provider.fetchLeaguePrices({ league: 'Covens', force: true })
  assert.equal(catalog.indexes.exactByName['divine orb'].chaosValue, 200)
  assert.equal(catalog.warnings.some((w) => w.includes('Thread')), false, 'optional Thread 失败不得污染 warnings')
})

test('resolveAtlasMapSetup: 倍增最便宜 3 丝线避开扰图、坚决凝望收束、势力动态跟随与缺价静默隐藏', async () => {
  const byId = new Map(MAIN_STRATEGIES.map((s) => [s.id, s]))
  const itemPrices = evaluateVariantMarketPrices({
    '猎魔丝线': 0.1,      // 扰图，即便最便宜也不应被自动凑数选中
    '背叛者丝线': 0.2,    // 扰图，即便更便宜也不应被自动凑数选中
    '先祖秘藏丝线': 0.5,
    '菌潮丝线': 0.6,
    '穿越丝线': 0.75,
    '裂隙丝线': 1.2,
    '仪式丝线': 2.0,
    '军团丝线': 3.0,
    '深渊丝线': 3.5,
    '致命贪婪丝线': 30,
    '回廊之不灭余烬': 30
  }).itemPrices

  // 1. 噩梦速刷 Boss：倍增词缀自动挑 3 条最便宜且不扰图丝线（避开猎魔 0.1C / 背叛者 0.2C）
  const nightmareSetup = resolveAtlasMapSetup({
    strategy: byId.get('nightmare_boss_rush'),
    mode: 'guided',
    allocatedNodeIds: ['30266', '64222', '41053'],
    itemPrices,
    lang: 'zh'
  })
  assert.deepEqual(nightmareSetup.threads.map((t) => t.id), ['expedition', 'blight', 'incursion'])
  assert.ok(nightmareSetup.threads.every((t) => t.autoPicked && t.tooltip.includes('按市价优选')))
  assert.equal(nightmareSetup.influenceId, 'eater')
  assert.equal(nightmareSetup.totalChaos, 1.85)
  assert.equal(nightmareSetup.totalPriceText, '单图约 1.85 C')

  // 2. 命运牌组：仪式 ×1 + 2 条最便宜不扰图丝线 + 回廊之不灭余烬 ×1，红王势力
  const stackedSetup = resolveAtlasMapSetup({
    strategy: byId.get('stacked_deck'),
    mode: 'guided',
    allocatedNodeIds: ['30266', '58081', '55003'],
    itemPrices,
    lang: 'zh'
  })
  assert.deepEqual(stackedSetup.threads.map((t) => t.id), ['ritual', 'expedition', 'blight'])
  assert.equal(stackedSetup.extras.length, 1)
  assert.equal(stackedSetup.extras[0].id, 'allflame_cloister')
  assert.equal(stackedSetup.extras[0].priceText, '30C')
  assert.equal(stackedSetup.influenceId, 'exarch')
  assert.equal(stackedSetup.totalChaos, 33.1)
  assert.equal(stackedSetup.totalPriceText, '单图约 33.1 C')

  // 3. 稀有怪堆叠：军团 ×8 + 深渊 ×8 + 猎魔 ×8（策略明确指定猎魔，附可换裂隙提示）
  const rareSetup = resolveAtlasMapSetup({
    strategy: byId.get('rare_stacking'),
    mode: 'guided',
    allocatedNodeIds: ['30266', '10029', '29909', '41053'],
    itemPrices,
    lang: 'zh'
  })
  assert.deepEqual(
    rareSetup.threads.map((t) => `${t.id}:${t.count}`),
    ['legion:8', 'abyss:8', 'bestiary:8']
  )
  assert.match(rareSetup.threads[2].tooltip, /裂隙丝线/)
  assert.equal(rareSetup.totalChaos, 52.8)

  // 4. 点亮 65225 坚决凝望：收束为单丝线模式并标注「坚决凝望：限 1 种 · 额外 +2」
  const unwaveringRare = resolveAtlasMapSetup({
    strategy: byId.get('rare_stacking'),
    mode: 'guided',
    allocatedNodeIds: ['65225', '30266', '41053'],
    itemPrices,
    lang: 'zh'
  })
  assert.equal(unwaveringRare.hasUnwavering, true)
  assert.equal(unwaveringRare.unwaveringBadge, '坚决凝望：限 1 种 · 额外 +2')
  assert.equal(unwaveringRare.threads.length, 1)
  assert.equal(unwaveringRare.threads[0].id, 'legion')

  const unwaveringBoss = resolveAtlasMapSetup({
    strategy: byId.get('nightmare_boss_rush'),
    mode: 'guided',
    allocatedNodeIds: ['65225', '30266', '41053'],
    itemPrices,
    lang: 'zh'
  })
  assert.equal(unwaveringBoss.threads.length, 1)
  assert.equal(unwaveringBoss.threads[0].id, 'expedition')

  // 5. 势力动态跟随盘面（红王 / 蓝王 / 贤主 / 冲突）
  const mavenDyn = resolveAtlasMapSetup({
    strategy: byId.get('strongboxes'),
    mode: 'guided',
    allocatedNodeIds: ['34384'],
    itemPrices
  })
  assert.equal(mavenDyn.influenceId, 'maven')

  const conflictDyn = resolveAtlasMapSetup({
    strategy: byId.get('strongboxes'),
    mode: 'guided',
    allocatedNodeIds: ['55003', '41053'],
    itemPrices
  })
  assert.equal(conflictDyn.influenceId, 'conflict')

  // 6. 无任何价格数据 / 部分缺价：固定不扰图顺序展示名称，静默隐藏缺价单价与合计，绝不出现 0 C
  const noPriceSetup = resolveAtlasMapSetup({
    strategy: byId.get('nightmare_boss_rush'),
    mode: 'guided',
    allocatedNodeIds: ['30266', '41053'],
    itemPrices: {},
    lang: 'zh'
  })
  assert.deepEqual(noPriceSetup.threads.map((t) => t.id), ['expedition', 'blight', 'incursion'])
  assert.ok(noPriceSetup.threads.every((t) => t.priceText === '' && !t.autoPicked))
  assert.equal(noPriceSetup.totalChaos, null)
  assert.equal(noPriceSetup.totalPriceText, '')
  assert.doesNotMatch(JSON.stringify(noPriceSetup), /0 C|0C|NaN/)

  const partialMissingExtra = resolveAtlasMapSetup({
    strategy: byId.get('stacked_deck'),
    mode: 'guided',
    allocatedNodeIds: ['30266', '55003'],
    itemPrices: { expedition: { chaosValue: 0.5 }, blight: { chaosValue: 0.6 }, ritual: { chaosValue: 2 } }
  })
  assert.equal(partialMissingExtra.extras[0].priceText, '')
  assert.equal(partialMissingExtra.totalChaos, null, '缺少必需耗材价格时应隐藏单图合计')
  assert.equal(partialMissingExtra.totalPriceText, '')

  // 7. Store 响应式联动：切换策略、切换势力、行情更新时 store.mapSetup 实时同步
  setActivePinia(createPinia())
  const store = useAtlasTreeStore()
  await store.ensureLoaded({ graphOverride: GRAPH, storageOverride: createMemoryStorage(), skipAutoMarketLoad: true })
  store.selectMainStrategy('stacked_deck')
  assert.equal(store.mapSetup.influenceId, 'exarch')
  assert.equal(store.mapSetup.extras.length, 1)
  assert.equal(store.mapSetup.totalPriceText, '')

  store.applyVariantMarketSnapshot(evaluateVariantMarketPrices({
    '仪式丝线': 2,
    '先祖秘藏丝线': 0.5,
    '菌潮丝线': 0.5,
    '回廊之不灭余烬': 30
  }))
  assert.equal(store.mapSetup.totalPriceText, '单图约 33 C')

  store.toggleSecondaryModule('eater_of_worlds')
  assert.equal(store.mapSetup.influenceId, 'eater')
})
