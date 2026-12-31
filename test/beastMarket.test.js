import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { createServer, loadConfigFromFile } from 'vite'

import {
  BEAST_FAMILIES,
  BEAST_MARKET_CATALOG,
  HOT_BEAST_IDS,
  findBeastCatalogEntry
} from '../shared/beastMarketCatalog.js'
import {
  BEAST_MARKET_TRADE_CACHE_TTL_MS,
  BeastMarketService,
  buildBeastTradeQuery,
  matchCnSnapshotBeastPrice,
  matchIntlCatalogBeastPrice,
  parseAllowedBeastTradeUrl,
  resolveBeastCrowdsourcedItemKey
} from '../electron/modules/beastMarket/service.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import { buildPriceCatalog, normalizeNameKey } from '../electron/modules/stashValuation/priceProvider.js'
import { buildCnPriceCatalogFromSnapshot } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import { serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { BEAST_CROSS_SERVER_ENTRIES } from '../src/domains/regex/beastData.js'
import { generateBeastRegex } from '../src/domains/regex/beastRegex.js'
import {
  BEAST_REGEX_SYNC_PRESET_NAMES,
  BESTIARY_REGEX_SOFT_LIMIT,
  buildBeastMarketRegex,
  resolveBeastThresholdChaos,
  resolveRegexRouteTab,
  selectBeastIdsByThreshold,
  syncBeastSelectionToRegexStore
} from '../src/domains/valuableBases/beastMarketRegex.js'

function createTradeEntries(pricesChaos = [100, 110, 120, 125], icon = 'https://web.poecdn.com/beast.png') {
  return pricesChaos.map((amount, idx) => ({
    id: `listing_${idx}`,
    item: { icon, ilvl: 83 },
    listing: {
      indexed: '2026-12-30T08:00:00Z',
      account: { name: `seller_${idx}`, lastCharacterName: `char_${idx}` },
      price: { amount, currency: 'chaos' }
    }
  }))
}

test('野兽行情目录与 BEAST_CROSS_SERVER_ENTRIES 保持 51/51 严格一致且 Top 16 热门集有效', () => {
  assert.equal(BEAST_MARKET_CATALOG.length, 51)
  assert.equal(BEAST_CROSS_SERVER_ENTRIES.length, 51)

  const crossById = new Map(BEAST_CROSS_SERVER_ENTRIES.map((e) => [e.id, e]))
  const validFamilies = new Set(BEAST_FAMILIES.map((f) => f.id))
  const seenIds = new Set()

  for (const entry of BEAST_MARKET_CATALOG) {
    assert.ok(!seenIds.has(entry.id), `重复野兽 ID: ${entry.id}`)
    seenIds.add(entry.id)
    assert.ok(validFamilies.has(entry.family), `非法科目: ${entry.family}`)
    const cross = crossById.get(entry.id)
    assert.ok(cross, `BEAST_CROSS_SERVER_ENTRIES 缺少 ${entry.id}`)
    assert.equal(entry.enName, cross.enName, `英文名不一致: ${entry.id}`)
    assert.equal(entry.cnName, cross.cnName, `中文名不一致: ${entry.id}`)
  }

  assert.equal(HOT_BEAST_IDS.length, 16)
  assert.equal(new Set(HOT_BEAST_IDS).size, 16)
  for (const hotId of HOT_BEAST_IDS) {
    const found = findBeastCatalogEntry(hotId)
    assert.ok(found && found.isHot, `热门野兽未在目录中或未标记 isHot: ${hotId}`)
  }
})

test('buildBeastTradeQuery: 双服仅按 type + monster.beast 查询且绝不发 query.name', () => {
  const morrigan = findBeastCatalogEntry('Black_Mórrigan')
  const cnQuery = buildBeastTradeQuery(morrigan, { serverId: 'cn' })
  assert.equal(cnQuery.query.name, undefined)
  assert.equal(cnQuery.query.type, '黑羽之莫丽根')
  assert.equal(cnQuery.query.status.option, 'securable')
  assert.equal(cnQuery.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.equal(cnQuery.query.filters.trade_filters.filters.collapse.option, 'true')
  assert.equal(cnQuery.query.filters.trade_filters.filters.price.option, 'chaos_divine')

  const intlQuery = buildBeastTradeQuery(morrigan, { serverId: 'international' })
  assert.equal(intlQuery.query.name, undefined)
  assert.equal(intlQuery.query.type, 'Black Mórrigan')
  assert.equal(intlQuery.query.status.option, 'available')
  assert.equal(intlQuery.query.filters.type_filters.filters.category.option, 'monster.beast')
})

test('双服严格隔离：国服无价野兽严禁回退国际服 poe.ninja，国际服 51/51 精准命中 poe.ninja', async () => {
  // 构造覆盖全部 51 只红兽的 poe.ninja 共享目录
  const ninjaStashEntries = BEAST_MARKET_CATALOG.map((beast, index) => ({
    kind: 'exact',
    name: beast.enName,
    baseType: `${beast.family}|Group|Family`,
    category: 'invitation',
    confidence: 'exact',
    chaosValue: 10 + index * 3,
    change7d: index % 2 === 0 ? 4.5 : -2.5,
    listingCount: 20 + index,
    icon: `https://web.poecdn.com/beasts/${index}.png`,
    lowConfidence: false,
    source: 'poe.ninja:stash:Beast'
  }))
  const intlCatalog = buildPriceCatalog({
    league: 'Covens',
    provider: 'poe.ninja',
    chaosPerDivine: 160,
    stashEntries: ninjaStashEntries
  })

  let ninjaCalledOnCn = false
  const spyNinjaProvider = {
    async fetchLeaguePrices() {
      ninjaCalledOnCn = true
      return intlCatalog
    }
  }

  // 1. 国服服务：即使同时注入了 poeNinjaPriceProvider，也严禁调用或泄露国际服价格
  const cnSnapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-30T08:00:00Z',
    currency: { divineChaosRate: 210, items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 210 }] },
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'beast:Black_Mórrigan': {
          itemKey: 'beast:Black_Mórrigan',
          kind: 'beast',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 320,
          divineValue: 1.52,
          sellerCount: 15,
          reporterCount: 4,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T07:50:00Z'
        },
        'exact:invitation:荒野母兽': {
          itemKey: 'exact:invitation:荒野母兽',
          kind: 'exact',
          category: 'invitation',
          nameZh: '荒野母兽',
          nameEn: 'Wild Bristle Matron',
          chaosValue: 190,
          divineValue: 0.9,
          sellerCount: 12,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T07:45:00Z'
        }
      }
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [
          {
            key: 'exact:invitation:深海鸣蛙',
            kind: 'exact',
            category: 'invitation',
            name: '深海鸣蛙',
            baseType: '深海鸣蛙',
            chaos: 135,
            samples: 18,
            reporters: 4,
            lastObservedAt: '2026-12-30T07:30:00Z'
          }
        ]
      }
    }
  }
  const cnCatalog = buildCnPriceCatalogFromSnapshot(cnSnapshot, { league: 'S31赛季' })
  const cnProvider = {
    async fetchLeaguePrices() {
      return { ...cnCatalog, snapshotAvailable: true }
    },
    getCachedSnapshotSync() {
      return cnSnapshot
    }
  }

  const cnService = new BeastMarketService({
    server: serverContext('cn'),
    cnPriceDbProvider: cnProvider,
    poeNinjaPriceProvider: spyNinjaProvider,
    getLeague: () => 'S31赛季'
  })

  const cnRes = await cnService.getSnapshot()
  assert.equal(ninjaCalledOnCn, false, '国服严禁调用 poeNinjaPriceProvider')
  assert.equal(cnRes.totalCount, 51)
  assert.equal(cnRes.pricedCount, 3)
  assert.equal(cnRes.unpricedCount, 48)
  assert.equal(cnRes.chaosPerDivine, 210)

  const cnMorrigan = cnRes.items.find((i) => i.id === 'Black_Mórrigan')
  assert.equal(cnMorrigan.isPriced, true)
  assert.equal(cnMorrigan.chaosValue, 320)
  assert.equal(cnMorrigan.sellerCount, 15)
  assert.equal(cnMorrigan.reporterCount, 4)
  assert.equal(cnMorrigan.priceSource, 'crowdsourced')

  const cnMatron = cnRes.items.find((i) => i.id === 'Wild_Bristle_Matron')
  assert.equal(cnMatron.isPriced, true)
  assert.equal(cnMatron.chaosValue, 190)

  const cnCroaker = cnRes.items.find((i) => i.id === 'Craicic_Croaker')
  assert.equal(cnCroaker.isPriced, true)
  assert.equal(cnCroaker.chaosValue, 135)
  assert.equal(cnCroaker.priceSource, 'crowdsourced')

  // 未采集到的野兽严格保持未核价，绝不混入国际服价格
  const cnVulture = cnRes.items.find((i) => i.id === 'Vivid_Vulture')
  assert.equal(cnVulture.isPriced, false)
  assert.equal(cnVulture.chaosValue, null)
  assert.equal(cnVulture.priceSource, 'unpriced')

  // 2. 国际服服务：51/51 命中 poe.ninja 并保留图标与趋势字段
  const intlService = new BeastMarketService({
    server: serverContext('international'),
    poeNinjaPriceProvider: {
      async fetchLeaguePrices() {
        return { ...intlCatalog, snapshotAvailable: true }
      }
    },
    getLeague: () => 'Covens'
  })

  const intlRes = await intlService.getSnapshot()
  assert.equal(intlRes.totalCount, 51)
  assert.equal(intlRes.pricedCount, 51)
  assert.equal(intlRes.unpricedCount, 0)
  assert.equal(intlRes.chaosPerDivine, 160)
  for (const item of intlRes.items) {
    assert.equal(item.isPriced, true)
    assert.equal(item.priceSource, 'poe.ninja')
    assert.ok(item.chaosValue > 0)
    assert.ok(item.icon.startsWith('https://web.poecdn.com/'))
    assert.ok(item.baseType.includes('|'))
    assert.equal(typeof item.change7d, 'number')
    assert.equal(typeof item.listingCount, 'number')
  }
})

test('国服单条核价、30分钟实价缓存优先、过期失效与匿名众包回传', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beast-market-test-'))
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
  const cacheFile = path.join(tmpDir, 'trade-cache.json')

  let nowMs = 1_760_000_000_000
  let searchCalls = 0
  const reportedObservations = []

  const tradeClient = {
    getRecommendedDelayMs: () => 0,
    async search(league, payload) {
      searchCalls += 1
      assert.equal(league, 'S31赛季')
      assert.equal(payload.query.name, undefined)
      assert.equal(payload.query.filters.type_filters.filters.category.option, 'monster.beast')
      return { id: `q_${searchCalls}`, total: 18, result: ['id1', 'id2', 'id3', 'id4'] }
    },
    async fetch() {
      return { result: createTradeEntries([140, 150, 160, 170]) }
    }
  }

  const cnSnapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-30T08:00:00Z',
    currency: { divineChaosRate: 200, items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 200 }] },
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'beast:Black_Mórrigan': {
          itemKey: 'beast:Black_Mórrigan',
          kind: 'beast',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 100,
          divineValue: 0.5,
          sellerCount: 5,
          reporterCount: 2,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T07:00:00Z'
        }
      }
    }
  }

  const service = new BeastMarketService({
    server: serverContext('cn'),
    cacheFile,
    cnPriceDbProvider: {
      async fetchLeaguePrices() { return { provider: 'cn-price-db', chaosPerDivine: 200, snapshotAvailable: true, indexes: { exactByName: {} } } },
      getCachedSnapshotSync() { return cnSnapshot }
    },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'my_account' }) },
    observationReporter: {
      recordDirectObservation(obs) {
        reportedObservations.push(obs)
      }
    },
    waitImpl: async () => {},
    now: () => nowMs
  })

  // 首次单条核价
  const check1 = await service.checkBeastPrice({ beastId: 'Black_Mórrigan', league: 'S31赛季' })
  assert.equal(searchCalls, 1)
  assert.equal(check1.quote.chaosValue, 155)
  assert.equal(check1.quote.fromCache, false)
  assert.equal(reportedObservations.length, 1)
  assert.equal(reportedObservations[0].candidate.itemKey, 'exact:beast:黑羽之莫丽根')
  assert.equal(reportedObservations[0].candidate.category, 'beast')

  // 30 分钟内再查命中本地实价缓存，且 snapshot 中实价覆盖众包旧价（155 覆盖 100）
  const check2 = await service.checkBeastPrice({ beastId: 'Black_Mórrigan', league: 'S31赛季' })
  assert.equal(searchCalls, 1)
  assert.equal(check2.quote.fromCache, true)

  const snapFresh = await service.getSnapshot()
  const morriganFresh = snapFresh.items.find((i) => i.id === 'Black_Mórrigan')
  assert.equal(morriganFresh.chaosValue, 155)
  assert.equal(morriganFresh.priceSource, 'trade')

  // 超过 30 分钟 TTL 后，实价缓存自动失效并回落至国服众包快照（100）
  nowMs += BEAST_MARKET_TRADE_CACHE_TTL_MS + 1000
  const snapExpired = await service.getSnapshot()
  const morriganExpired = snapExpired.items.find((i) => i.id === 'Black_Mórrigan')
  assert.equal(morriganExpired.chaosValue, 100)
  assert.equal(morriganExpired.priceSource, 'crowdsourced')
})

test('matchCnSnapshotBeastPrice: 同时兼容派单键 beast:<slug>、新键 exact:beast:<中文名> 与旧键 exact:invitation:<中文名> 并严守优先级', () => {
  const morrigan = findBeastCatalogEntry('Black_Mórrigan')
  const matron = findBeastCatalogEntry('Wild_Bristle_Matron')
  const croaker = findBeastCatalogEntry('Craicic_Croaker')
  const vulture = findBeastCatalogEntry('Vivid_Vulture')

  const snapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-30T09:00:00Z',
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'beast:Black_Mórrigan': {
          itemKey: 'beast:Black_Mórrigan',
          kind: 'beast',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 350,
          sellerCount: 16,
          reporterCount: 5,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:50:00Z'
        },
        'exact:beast:黑羽之莫丽根': {
          itemKey: 'exact:beast:黑羽之莫丽根',
          kind: 'exact',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 310,
          sellerCount: 10,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:40:00Z'
        },
        'exact:invitation:黑羽之莫丽根': {
          itemKey: 'exact:invitation:黑羽之莫丽根',
          kind: 'exact',
          category: 'invitation',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 260,
          sellerCount: 8,
          reporterCount: 2,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:30:00Z'
        },
        // 仅存在新键与旧键：新键 exact:beast:* 必须优先于旧键 exact:invitation:*
        'exact:invitation:荒野母兽': {
          itemKey: 'exact:invitation:荒野母兽',
          kind: 'exact',
          category: 'invitation',
          nameZh: '荒野母兽',
          nameEn: 'Wild Bristle Matron',
          chaosValue: 160,
          sellerCount: 9,
          reporterCount: 2,
          confidence: 'crowdsourced'
        },
        'exact:beast:荒野母兽': {
          itemKey: 'exact:beast:荒野母兽',
          kind: 'exact',
          category: 'beast',
          nameZh: '荒野母兽',
          nameEn: 'Wild Bristle Matron',
          chaosValue: 205,
          sellerCount: 14,
          reporterCount: 4,
          confidence: 'crowdsourced'
        }
      }
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [
          // itemsByLeague 中旧键排在新键前面，验证依然优先命中新键 exact:beast:*
          {
            key: 'exact:invitation:深海鸣蛙',
            kind: 'exact',
            category: 'invitation',
            name: '深海鸣蛙',
            baseType: '深海鸣蛙',
            chaos: 110,
            samples: 8,
            reporters: 2
          },
          {
            key: 'exact:beast:深海鸣蛙',
            kind: 'exact',
            category: 'beast',
            name: '深海鸣蛙',
            baseType: '深海鸣蛙',
            chaos: 145,
            samples: 12,
            reporters: 4
          },
          // 仅有旧键时平滑兼容零断裂
          {
            key: 'exact:invitation:活性匿者',
            kind: 'exact',
            category: 'invitation',
            name: '活性匿者',
            baseType: '活性匿者',
            chaos: 88,
            samples: 7,
            reporters: 3
          }
        ]
      }
    }
  }
  const catalog = buildCnPriceCatalogFromSnapshot(snapshot, { league: 'S31赛季' })

  assert.equal(matchCnSnapshotBeastPrice(morrigan, { snapshot, catalog, league: 'S31赛季' })?.chaosValue, 350, '派单键 beast:<slug> 优先级最高')
  assert.equal(matchCnSnapshotBeastPrice(matron, { snapshot, catalog, league: 'S31赛季' })?.chaosValue, 205, '新键 exact:beast:<中文名> 应优先于旧键 exact:invitation:<中文名>')
  assert.equal(matchCnSnapshotBeastPrice(croaker, { snapshot, catalog, league: 'S31赛季' })?.chaosValue, 145, 'itemsByLeague 中新键 exact:beast:<中文名> 应优先于旧键')
  assert.equal(matchCnSnapshotBeastPrice(vulture, { snapshot, catalog, league: 'S31赛季' })?.chaosValue, 88, '仅有旧键 exact:invitation:<中文名> 时必须平滑兼容读取')
})

test('批量补齐热门缺价支持跳过已有价格、推送进度与中途取消', async () => {
  const cnSnapshot = {
    schemaVersion: 1,
    generatedAt: '2026-12-30T08:00:00Z',
    currency: { divineChaosRate: 200, items: [] },
    crowdsourcedByKeyByLeague: {
      'S31赛季': Object.fromEntries(
        HOT_BEAST_IDS.slice(0, 12).map((id) => {
          const entry = findBeastCatalogEntry(id)
          return [`beast:${id}`, {
            itemKey: `beast:${id}`,
            kind: 'beast',
            category: 'beast',
            nameZh: entry.cnName,
            nameEn: entry.enName,
            chaosValue: 80,
            divineValue: 0.4,
            sellerCount: 8,
            reporterCount: 2,
            confidence: 'crowdsourced',
            updatedAt: '2026-12-30T08:00:00Z'
          }]
        })
      )
    }
  }

  let queried = []
  let serviceRef = null
  const progressEvents = []

  const service = new BeastMarketService({
    server: serverContext('cn'),
    cnPriceDbProvider: {
      async fetchLeaguePrices() { return { provider: 'cn-price-db', chaosPerDivine: 200, snapshotAvailable: true, indexes: { exactByName: {} } } },
      getCachedSnapshotSync() { return cnSnapshot }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      async search(_league, payload) {
        queried.push(payload.query.type)
        return { id: `q_${queried.length}`, total: 6, result: ['a', 'b', 'c'] }
      },
      async fetch() {
        return { result: createTradeEntries([50, 60, 70]) }
      }
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'me' }) },
    waitImpl: async (_ms, signal) => {
      // 在第 2 只开始等待前主动取消
      if (queried.length === 1) {
        serviceRef.cancelBatchCheck()
      }
      if (signal?.aborted) {
        throw signal.reason || new DOMException('已取消', 'AbortError')
      }
    }
  })
  serviceRef = service
  service.onProgress((p) => progressEvents.push(p))

  const res = await service.batchCheckBeasts({ mode: 'hot-missing', league: 'S31赛季' })
  // Top 16 有 12 只已有价，仅剩 4 只缺价；第 1 只完成后被取消
  assert.equal(res.total, 4)
  assert.equal(res.checkedCount, 1)
  assert.equal(res.cancelled, true)
  assert.equal(Object.keys(res.results).length, 1)
  assert.ok(progressEvents.some((e) => e.running === true))
  assert.equal(progressEvents[progressEvents.length - 1].running, false)
  assert.equal(progressEvents[progressEvents.length - 1].cancelled, true)
})

test('serverIpcPolicy 双服放行 beast-market:* 且切服仅允许取消通道', () => {
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')

  for (const ch of [
    'beast-market:get-snapshot',
    'beast-market:check-price',
    'beast-market:batch-check',
    'beast-market:cancel-batch-check',
    'beast-market:open-trade'
  ]) {
    assert.equal(serverChannelFailure(cnCtx, ch, false), null, `国服应放行 ${ch}`)
    assert.equal(serverChannelFailure(intlCtx, ch, false), null, `国际服应放行 ${ch}`)
  }

  assert.equal(serverChannelFailure(intlCtx, 'beast-market:cancel-batch-check', true), null)
  assert.equal(serverChannelFailure(intlCtx, 'beast-market:get-snapshot', true)?.code, 'SERVER_SWITCHING')
})

test('openBeastTrade: 严格校验官方市集 URL，放行合法链接并拒绝伪造域名/userinfo/非 /trade/ 路径/跨服与非法 URL', async () => {
  const cnOpened = []
  let searchCalls = 0
  const cnService = new BeastMarketService({
    server: serverContext('cn'),
    shell: { openExternal: async (url) => cnOpened.push(url) },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'me' }) },
    tradeClient: {
      async search() {
        searchCalls += 1
        return { id: 'generatedQuery123', result: [] }
      },
      async fetch() {
        return { result: [] }
      }
    }
  })

  // 1. 合法国服交易链接放行，并传入规范化的 parsed.toString()
  const validCnUrl = 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/abc123'
  const validRes = await cnService.openBeastTrade({ tradeUrl: `  ${validCnUrl}  ` })
  assert.equal(validRes.tradeUrl, validCnUrl)
  assert.deepEqual(cnOpened, [validCnUrl])
  assert.equal(searchCalls, 0)

  // 2. 恶意与非法 URL 全部拒绝，且绝不触发 openExternal 或 tradeClient.search
  const rejectedOnCn = [
    'https://poe.game.qq.com.evil.example/trade/search',
    'https://poe.game.qq.com@evil.example/trade/search',
    'https://user:pass@poe.game.qq.com/trade/search/S31/abc123',
    'https://user@poe.game.qq.com/trade/search/S31/abc123',
    'https://poe.game.qq.com/account/view-profile',
    'https://poe.game.qq.com/trade',
    'https://poe.game.qq.com/trade/../account',
    'https://poe.game.qq.com:8443/trade/search/S31/abc123',
    'http://poe.game.qq.com/trade/search/S31/abc123',
    'https://www.pathofexile.com/trade/search/Covens/xyz789',
    'javascript:alert(1)',
    'not-a-valid-url'
  ]
  for (const badUrl of rejectedOnCn) {
    assert.equal(parseAllowedBeastTradeUrl(badUrl, 'https://poe.game.qq.com'), '', `parseAllowedBeastTradeUrl 应拒绝: ${badUrl}`)
    await assert.rejects(
      () => cnService.openBeastTrade({ beastId: 'Black_Mórrigan', league: 'S31赛季', tradeUrl: badUrl }),
      (err) => err?.code === 'INVALID_REQUEST',
      `openBeastTrade 应拒绝非法链接: ${badUrl}`
    )
  }
  assert.deepEqual(cnOpened, [validCnUrl], '被拒绝的链接绝不可触发 shell.openExternal')
  assert.equal(searchCalls, 0, '显式传入非法 tradeUrl 时不应继续发起搜索')

  // 3. 未传 tradeUrl 时按野兽生成合法官方市集链接并放行
  const createdRes = await cnService.openBeastTrade({ beastId: 'Black_Mórrigan', league: 'S31赛季' })
  assert.equal(searchCalls, 1)
  assert.equal(createdRes.tradeUrl, 'https://poe.game.qq.com/trade/search/S31%E8%B5%9B%E5%AD%A3/generatedQuery123')
  assert.equal(cnOpened[1], createdRes.tradeUrl)

  // 4. 国际服仅放行国际服官方 /trade/ 链接，拒绝国服链接
  const intlOpened = []
  const intlService = new BeastMarketService({
    server: serverContext('international'),
    shell: { openExternal: async (url) => intlOpened.push(url) }
  })
  const validIntlUrl = 'https://www.pathofexile.com/trade/search/Covens/xyz789'
  const intlRes = await intlService.openBeastTrade({ tradeUrl: validIntlUrl })
  assert.equal(intlRes.tradeUrl, validIntlUrl)
  assert.deepEqual(intlOpened, [validIntlUrl])

  await assert.rejects(
    () => intlService.openBeastTrade({ tradeUrl: validCnUrl }),
    (err) => err?.code === 'INVALID_REQUEST'
  )
  assert.deepEqual(intlOpened, [validIntlUrl])
})

test('野兽正则联动：按阈值勾选（严禁勾选待核价）、留高价/清低价 ! 语法与 100 字符预警', () => {
  // 1. 阈值解析
  assert.deepEqual(resolveBeastThresholdChaos({ preset: '30', chaosPerDivine: 200 }), { minChaos: 30, usedFallbackRate: false })
  assert.deepEqual(resolveBeastThresholdChaos({ preset: '1d', chaosPerDivine: 210 }), { minChaos: 210, usedFallbackRate: false })
  assert.deepEqual(resolveBeastThresholdChaos({ preset: 'custom', customValue: 1.5, customUnit: 'divine', chaosPerDivine: 200 }), { minChaos: 300, usedFallbackRate: false })

  // 2. 按阈值筛选：待核价野兽绝不被勾选
  const sampleBeasts = [
    { id: 'Black_Mórrigan', cnName: '黑羽之莫丽根', enName: 'Black Mórrigan', isPriced: true, chaosValue: 320 },
    { id: 'Wild_Bristle_Matron', cnName: '荒野母兽', enName: 'Wild Bristle Matron', isPriced: true, chaosValue: 180 },
    { id: 'Craicic_Croaker', cnName: '深海鸣蛙', enName: 'Craicic Croaker', isPriced: true, chaosValue: 45 },
    { id: 'Farric_Wolf_Alpha', cnName: '大地巨狼', enName: 'Farric Wolf Alpha', isPriced: true, chaosValue: 8 },
    { id: 'Vivid_Vulture', cnName: '活性匿者', enName: 'Vivid Vulture', isPriced: false, chaosValue: null }
  ]
  const picked = selectBeastIdsByThreshold(sampleBeasts, 30)
  assert.deepEqual(picked, ['Black_Mórrigan', 'Wild_Bristle_Matron', 'Craicic_Croaker'])

  // 3. 正向「留高价」与 beastRegex.js 100% 同口径
  const keepCn = buildBeastMarketRegex({ selectedIds: picked, mode: 'keep', language: 'zh-CN' })
  const directKeepCn = generateBeastRegex({ includeIds: picked, excludeIds: [] }, 'zh-CN')
  assert.equal(keepCn.regex, directKeepCn.regex)
  assert.equal(keepCn.overSoftLimit, false)
  assert.equal(keepCn.softLimitWarning, '')
  assert.equal(keepCn.canCopy, true)
  assert.ok(keepCn.regex.startsWith('"') && keepCn.regex.endsWith('"') && !keepCn.regex.startsWith('"!'))

  const keepPatternCn = new RegExp(keepCn.regex.slice(1, -1), 'u')
  assert.equal(keepPatternCn.test('黑羽之莫丽根'), true)
  assert.equal(keepPatternCn.test('荒野母兽'), true)
  assert.equal(keepPatternCn.test('深海鸣蛙'), true)
  assert.equal(keepPatternCn.test('大地巨狼'), false)
  assert.equal(keepPatternCn.test('活性匿者'), false)

  // 4. 反向「清低价（! 排除）」与 PoE1 猎魔笔记搜索语法一致
  const clearCn = buildBeastMarketRegex({ selectedIds: picked, mode: 'clear', language: 'zh-CN' })
  const directClearCn = generateBeastRegex({ includeIds: [], excludeIds: picked }, 'zh-CN')
  assert.equal(clearCn.regex, directClearCn.regex)
  assert.ok(clearCn.regex.startsWith('"!') && clearCn.regex.endsWith('"'), `排除正则应为 "!..." 格式，实际：${clearCn.regex}`)

  const clearInnerPattern = new RegExp(clearCn.regex.slice(2, -1), 'u')
  // 游戏内 `!` 排除匹配项：高价兽匹配 innerPattern -> 被隐藏；低价兽不匹配 -> 留在搜索结果中等待清仓
  assert.equal(clearInnerPattern.test('黑羽之莫丽根'), true)
  assert.equal(clearInnerPattern.test('荒野母兽'), true)
  assert.equal(clearInnerPattern.test('大地巨狼'), false)

  // 5. 国际服英文模式验证
  const clearEn = buildBeastMarketRegex({ selectedIds: picked, mode: 'clear', language: 'en' })
  assert.ok(clearEn.regex.startsWith('"!') && clearEn.regex.endsWith('"'))
  assert.equal(/[\u3400-\u9fff]/.test(clearEn.regex), false)
  const clearEnInner = new RegExp(clearEn.regex.slice(2, -1), 'iu')
  assert.equal(clearEnInner.test('Black Mórrigan'), true)
  assert.equal(clearEnInner.test('Wild Bristle Matron'), true)
  assert.equal(clearEnInner.test('Farric Wolf Alpha'), false)

  // 6. 超过 100 字符猎魔笔记软上限提醒：触发温和预警但不阻断复制
  const all51Ids = BEAST_MARKET_CATALOG.map((b) => b.id)
  const longCn = buildBeastMarketRegex({ selectedIds: all51Ids, mode: 'keep', language: 'zh-CN' })
  assert.ok(longCn.length > BESTIARY_REGEX_SOFT_LIMIT, `全选 51 只应超 100 字符（实际 ${longCn.length}）`)
  assert.equal(longCn.overSoftLimit, true)
  assert.equal(longCn.overHardLimit, false)
  assert.ok(longCn.softLimitWarning.includes('100'))
  assert.equal(longCn.canCopy, true, '超 100 字符软上限不得阻断一键复制')
})

test('跨页同步到 regexPresetStore 与 RegexView route.query.tab=beast 跳转支持', async (t) => {
  // 模拟 Pinia regexPresetStore 最小接口
  const presets = [{ id: 'default', name: '默认预设', beastRegex: { priceRange: { min: null, max: null, currencies: [] }, includeIds: ['Vivid_Vulture'], excludeIds: [] } }]
  let currentId = 'default'
  let saveCalls = 0
  const mockStore = {
    get beastRegexPresets() { return presets },
    get currentBeastRegexPresetId() { return currentId },
    add(_kind, name) {
      const created = { id: `beast_sync_${presets.length}`, name, beastRegex: { priceRange: { min: null, max: null, currencies: [] }, includeIds: [], excludeIds: [] } }
      presets.push(created)
      currentId = created.id
      return created
    },
    switchTo(_kind, id) {
      currentId = id
      return true
    },
    update(_kind, patch) {
      const target = presets.find((p) => p.id === currentId)
      if (target) Object.assign(target, patch)
    },
    save() {
      saveCalls += 1
    }
  }

  // 首次同步「清低价」应新建专用预设，绝不修改 default
  const first = syncBeastSelectionToRegexStore({
    selectedIds: ['Black_Mórrigan', 'Wild_Bristle_Matron'],
    mode: 'clear',
    presetStore: mockStore,
    language: 'zh-CN'
  })
  assert.equal(first.created, true)
  assert.equal(first.presetName, BEAST_REGEX_SYNC_PRESET_NAMES.clear)
  assert.equal(presets.length, 2)
  assert.deepEqual(presets[0].beastRegex.includeIds, ['Vivid_Vulture'], '不应覆盖用户的 default 预设')
  assert.deepEqual(presets[1].beastRegex.includeIds, [])
  assert.deepEqual(presets[1].beastRegex.excludeIds, ['Black_Mórrigan', 'Wild_Bristle_Matron'])
  assert.ok(saveCalls >= 1)

  // 二次同步同模式应复用已有预设，不重复创建垃圾预设
  const second = syncBeastSelectionToRegexStore({
    selectedIds: ['Craicic_Croaker'],
    mode: 'clear',
    presetStore: mockStore,
    language: 'zh-CN'
  })
  assert.equal(second.created, false)
  assert.equal(second.presetId, first.presetId)
  assert.equal(presets.length, 2)
  assert.deepEqual(presets[1].beastRegex.excludeIds, ['Craicic_Croaker'])

  // 路由查询参数解析
  assert.equal(resolveRegexRouteTab('beast'), 'beast')
  assert.equal(resolveRegexRouteTab('map'), 'map')
  assert.equal(resolveRegexRouteTab('invalid'), '')

  // RegexView.vue & BeastMarketPanel.vue & ValuableBasesView.vue 源码与 Vite 编译验证
  const regexViewSrc = readFileSync(new URL('../src/domains/regex/RegexView.vue', import.meta.url), 'utf8')
  assert.match(regexViewSrc, /route\.query\?\.tab/)
  assert.match(regexViewSrc, /resolveRegexRouteTab/)

  const vbViewSrc = readFileSync(new URL('../src/domains/valuableBases/ValuableBasesView.vue', import.meta.url), 'utf8')
  assert.match(vbViewSrc, /name:\s*'beasts',\s*label:\s*'野兽行情'/)
  assert.match(vbViewSrc, /<BeastMarketPanel\b/)

  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' })
  const server = await createServer({
    ...config,
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())

  for (const url of [
    '/src/domains/valuableBases/BeastMarketPanel.vue',
    '/src/domains/valuableBases/ValuableBasesView.vue',
    '/src/domains/regex/RegexView.vue'
  ]) {
    const transformed = await server.transformRequest(url)
    assert.ok(transformed?.code, `${url} Vite 转换应成功`)
  }
})

test('Item 708 Slice A: 51/51 野兽 slug 规范对齐服务端目录，且支持 crowdsourcedPriceProvider 读取合并与双向回写', async (t) => {
  // 1. 全量 51/51 野兽 slug 对齐服务端 market-price-catalog.js + market-price-longtail-catalog.json
  const EXPECTED_51_SERVER_BEAST_KEYS = new Set([
    'beast:black-morrigan',
    'beast:craicic-chimeral',
    'beast:wild-bristle-matron',
    'beast:wild-hellion-alpha',
    'beast:fenumal-plagued-arachnid',
    'beast:vivid-vulture',
    'beast:vivid-watcher',
    'beast:wild-brambleback',
    'beast:primal-cystcaller',
    'beast:craicic-vassal',
    'beast:farric-tiger-alpha',
    'beast:farrul-first-of-the-plains',
    'beast:fenumus-first-of-the-night',
    'beast:saqawal-first-of-the-sky',
    'beast:craiceann-first-of-the-deep',
    'beast:farric-wolf-alpha',
    'beast:farric-lynx-alpha',
    'beast:fenumal-hybrid-arachnid',
    'beast:primal-crushclaw',
    'beast:vivid-abberarach',
    'beast:primal-rhex-matriarch',
    'beast:craicic-maw',
    'beast:craicic-squid',
    'beast:craicic-watcher',
    'beast:craicic-sand-spitter',
    'beast:craicic-shield-crab',
    'beast:craicic-savage-crab',
    'beast:craicic-spider-crab',
    'beast:fenumal-queen',
    'beast:fenumal-scrabbler',
    'beast:fenumal-devourer',
    'beast:fenumal-widow',
    'beast:fenumal-scorpion',
    'beast:farric-flame-hellion-alpha',
    'beast:farric-frost-hellion-alpha',
    'beast:farric-chieftain',
    'beast:farric-ape',
    'beast:farric-goatman',
    'beast:farric-magma-hound',
    'beast:farric-pit-hound',
    'beast:farric-gargantuan',
    'beast:farric-ursa',
    'beast:farric-taurus',
    'beast:farric-goliath',
    'beast:saqawine-chimeral',
    'beast:saqawine-retch',
    'beast:saqawine-vulture',
    'beast:saqawine-rhoa',
    'beast:saqawine-rhex',
    'beast:saqawine-cobra',
    'beast:saqawine-blood-viper'
  ])
  assert.equal(BEAST_MARKET_CATALOG.length, 51)
  const generatedKeys = new Set()
  for (const beast of BEAST_MARKET_CATALOG) {
    const key = resolveBeastCrowdsourcedItemKey(beast)
    assert.match(key, /^beast:[a-z0-9-]+$/, `非法野兽键格式: ${beast.id} -> ${key}`)
    assert.ok(EXPECTED_51_SERVER_BEAST_KEYS.has(key), `野兽 ${beast.id} (${beast.cnName}) 生成的键 ${key} 与服务端目录不对齐`)
    assert.equal(generatedKeys.has(key), false, `重复野兽键: ${key}`)
    generatedKeys.add(key)
  }
  assert.equal(generatedKeys.size, 51, '51/51 野兽键必须全量 1:1 对齐')

  // 2. crowdsourcedPriceProvider 合并读取（含 localOverlay）+ 核价成功后双向回写（sellerCount >= 3 触发 backfillReporter）
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beast-708-'))
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
  const cacheFile = path.join(tmpDir, 'trade-cache.json')

  const crowdProvider = new CrowdsourcedPriceProvider({
    realm: 'cn',
    fetchImpl: async () => new Response(JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-30T09:00:00.000Z',
      realms: { cn: { leagues: {} } }
    }), { status: 200 })
  })
  crowdProvider.mergeLocalObservation('S31赛季', {
    itemKey: 'beast:wild-bristle-matron',
    kind: 'beast',
    category: 'beast',
    nameZh: '荒野母兽',
    nameEn: 'Wild Bristle Matron',
    chaosValue: 185,
    sellerCount: 9,
    confidence: 'crowdsourced',
    updatedAt: '2026-12-30T10:00:00.000Z'
  })

  const backfillCalls = []
  let sellerMode = 'enough'
  const service = new BeastMarketService({
    server: serverContext('cn'),
    cacheFile,
    cnPriceDbProvider: {
      async fetchLeaguePrices() {
        return { provider: 'cn-price-db', chaosPerDivine: 200, snapshotAvailable: true, indexes: { exactByName: {} } }
      },
      getCachedSnapshotSync() {
        return { schemaVersion: 1, generatedAt: '2026-12-30T09:00:00Z', currency: { divineChaosRate: 200, items: [] } }
      }
    },
    crowdsourcedPriceProvider: crowdProvider,
    backfillReporter: {
      async reportBackfillObservation(payload) {
        backfillCalls.push(payload)
        return true
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      async search() {
        return { id: 'q-beast-1', total: 12, result: ['id1', 'id2', 'id3', 'id4'] }
      },
      async fetch() {
        if (sellerMode === 'too_few') {
          return { result: createTradeEntries([90, 95]) }
        }
        return { result: createTradeEntries([120, 130, 140, 150]) }
      }
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'my_acct' }) },
    waitImpl: async () => {},
    now: () => Date.parse('2026-12-30T10:30:00.000Z')
  })

  // 读取合并 crowdsourcedPriceProvider 的 localOverlay
  const snap = await service.getSnapshot({ league: 'S31赛季' })
  const matron = snap.items.find((i) => i.id === 'Wild_Bristle_Matron')
  assert.equal(matron.isPriced, true)
  assert.equal(matron.chaosValue, 185)
  assert.equal(matron.priceSource, 'crowdsourced')

  // 核价深海鸣蛙（4 个独立卖家 >= 3）：立即写入 localOverlay（beast:craicic-chimeral）并调用 backfillReporter
  await service.checkBeastPrice({ beastId: 'Craicic_Croaker', league: 'S31赛季' })
  const overlayCroaker = crowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['beast:craicic-chimeral']
  assert.ok(overlayCroaker, '应使用服务端规范键 beast:craicic-chimeral 写入 localOverlay')
  assert.equal(overlayCroaker.chaosValue, 135)
  assert.equal(backfillCalls.length, 1)
  assert.equal(backfillCalls[0].itemKey, 'beast:craicic-chimeral')
  assert.equal(backfillCalls[0].sellerCount, 4)

  // 核价活性匿者（仅 2 个独立卖家 < 3）：写入本机 localOverlay，但绝不触发 backfillReporter
  sellerMode = 'too_few'
  await service.checkBeastPrice({ beastId: 'Vivid_Vulture', league: 'S31赛季' })
  const overlayVulture = crowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['beast:vivid-vulture']
  assert.ok(overlayVulture)
  assert.equal(overlayVulture.chaosValue, 92.5)
  assert.equal(backfillCalls.length, 1, 'sellerCount < 3 绝不能调用 reportBackfillObservation')
})

test('野兽行情「无挂单 vs 待核价」闭环：消费 emptyByKey/emptyByKeyByLeague、本地核价无挂单即时态与重查恢复', async () => {
  let nowMs = Date.parse('2026-12-31T08:00:00.000Z')
  let tradeMode = 'empty'

  const crowdProvider = new CrowdsourcedPriceProvider({
    realm: 'cn',
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-31T07:55:00.000Z',
      realms: {
        cn: {
          leagues: {
            'S31赛季': {
              updatedAt: '2026-12-31T07:55:00.000Z',
              chaosPerDivine: 210,
              itemsByKey: {},
              emptyByKey: {
                'beast:craicic-chimeral': {
                  itemKey: 'beast:craicic-chimeral',
                  kind: 'beast',
                  category: 'beast',
                  nameZh: '深海奇美拉',
                  nameEn: 'Craicic Chimeral',
                  status: 'no_listings',
                  checkedAt: '2026-12-31T07:45:00.000Z',
                  expiresAt: '2026-12-31T10:45:00.000Z',
                  emptyCount: 2
                }
              }
            }
          }
        }
      }
    }), { status: 200, headers: { etag: '"bm-empty-1"' } })
  })

  const cnSnap = {
    schemaVersion: 1,
    generatedAt: '2026-12-31T07:55:00.000Z',
    currency: { scope: 'current_challenge', divineChaosRate: 210, items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 210 }] },
    itemsByLeague: {},
    crowdsourcedByKeyByLeague: {},
    emptyByKeyByLeague: {
      'S31赛季': {
        'beast:vivid-vulture': {
          itemKey: 'beast:vivid-vulture',
          kind: 'beast',
          category: 'beast',
          nameZh: '活性匿者',
          nameEn: 'Vivid Vulture',
          status: 'no_listings',
          checkedAt: '2026-12-31T07:50:00.000Z',
          expiresAt: '2026-12-31T10:50:00.000Z',
          emptyCount: 1
        }
      }
    }
  }
  const cnCatalog = buildCnPriceCatalogFromSnapshot(cnSnap, { league: 'S31赛季', nowMs })

  const service = new BeastMarketService({
    server: { id: 'cn' },
    cnPriceDbProvider: {
      fetchLeaguePrices: async () => cnCatalog,
      getCachedSnapshotSync: () => cnSnap
    },
    crowdsourcedPriceProvider: crowdProvider,
    tradeClient: {
      isRateLimited: () => false,
      getRecommendedDelayMs: () => 0,
      search: async () => {
        if (tradeMode === 'empty') return { id: 'q-beast-empty', total: 0, result: [] }
        return { id: 'q-beast-ok', total: 6, result: ['b1', 'b2', 'b3', 'b4'] }
      },
      fetch: async () => ({ result: createTradeEntries([160, 170, 180, 190]) })
    },
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    waitImpl: async () => {},
    now: () => nowMs
  })

  // 1. 快照正确识别来自 crowdsourced.json 与 snapshot.json 的无挂单红兽，且不计入 unpricedCount 与 hotMissingIds
  const snap = await service.getSnapshot({ league: 'S31赛季' })
  const chimeral = snap.items.find((i) => i.id === 'Craicic_Croaker')
  const vulture = snap.items.find((i) => i.id === 'Vivid_Vulture')
  assert.equal(chimeral?.priceSource, 'no_listings')
  assert.equal(chimeral?.isNoListings, true)
  assert.equal(vulture?.priceSource, 'no_listings')
  assert.equal(vulture?.isNoListings, true)
  assert.equal(snap.noListingCount, 2)
  assert.equal(snap.pricedCount + snap.noListingCount + snap.unpricedCount, snap.totalCount)
  assert.equal(snap.hotMissingIds.includes('Craicic_Croaker'), false)
  assert.equal(snap.hotMissingIds.includes('Vivid_Vulture'), false)

  // 2. 单条核价查出 0 挂单：不抛异常，返回 noListing 并写本地缓存
  const emptyCheck = await service.checkBeastPrice({ beastId: 'Black_Mórrigan', league: 'S31赛季', force: true })
  assert.equal(emptyCheck.quote, null)
  assert.equal(emptyCheck.noListing?.priceSource, 'no_listings')
  assert.equal(emptyCheck.noListing?.isNoListings, true)
  assert.equal(
    crowdProvider.getCachedLeagueItemsSync('S31赛季').emptyByKey['beast:black-morrigan']?.status,
    'no_listings'
  )

  // 3. 批量核价遇 0 挂单归入 noListings 且通过进度事件 lastNoListing 通知，不误归 errors
  const progressEvents = []
  service.onProgress((ev) => progressEvents.push(ev))
  const batchEmpty = await service.batchCheckBeasts({
    beastIds: ['Wild_Bristle_Matron'],
    league: 'S31赛季',
    force: true
  })
  assert.equal(batchEmpty.failedCount, 0)
  assert.equal(batchEmpty.noListingCount, 1)
  assert.equal(batchEmpty.noListings.Wild_Bristle_Matron?.priceSource, 'no_listings')
  assert.ok(progressEvents.some((ev) => ev.lastNoListing?.id === 'Wild_Bristle_Matron'))

  // 4. 再次点击单行核价（force: true）且市集出现挂单：恢复为 trade 并清掉无挂单缓存
  tradeMode = 'ok'
  const pricedCheck = await service.checkBeastPrice({ beastId: 'Black_Mórrigan', league: 'S31赛季', force: true })
  assert.equal(pricedCheck.quote?.priceSource, 'trade')
  assert.equal(pricedCheck.quote?.chaosValue, 175)
  assert.equal(pricedCheck.noListing, null)
  assert.equal(service._getFreshNoListingEntry('S31赛季', 'Black_Mórrigan'), null)
  assert.equal(crowdProvider.getCachedLeagueItemsSync('S31赛季').emptyByKey['beast:black-morrigan'], undefined)

  // 5. BeastMarketPanel.vue 源码契约：区分「无挂单」与「待核价」
  const panelSrc = readFileSync(new URL('../src/domains/valuableBases/BeastMarketPanel.vue', import.meta.url), 'utf8')
  assert.match(panelSrc, /无挂单 \{\{ noListingCount \}\}/)
  assert.match(panelSrc, /value="no_listings"/)
  assert.match(panelSrc, /if \(source === 'no_listings'\) return '无挂单'/)
  assert.match(panelSrc, /applyNoListingToItem/)
})
