import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { getServer, featureAvailability, serverContext } from '../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague as sharedIsIsolatedLeague } from '../shared/leagueScope.js'
import { isLiveMarketLookupSupportedItem, isRemoveOnlyTabName } from '../shared/stashValuation.js'
import { resolveTrackedLootEntry } from '../shared/mapTrackerDashboard.js'
import { resolveDisplayDcRate } from '../src/utils/priceCheckSettings.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import {
  buildCnPriceNameDictionary,
  getCnPriceNameDictionary,
  mapCnCurrencyCategory
} from '../electron/modules/cnPriceDb/nameDictionary.js'
import {
  CnPriceDbProvider,
  buildCnPriceCatalogFromSnapshot,
  isChallengeCurrencyIsolatedLeague
} from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import {
  ALLOWED_CATEGORIES,
  CnPriceObservationReporter,
  HIGH_VARIANCE_UNIQUE_NAMES,
  buildStandardItemKey,
  computeObservationPriceStats,
  evaluateStandardObservationCandidate,
  isHighVarianceUnique,
  mapExactOfficialCategory,
  normalizeBlightType
} from '../electron/modules/cnPriceDb/observationReporter.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { matchCnSnapshotBeastPrice } from '../electron/modules/beastMarket/service.js'
import { matchSingleItem, valuateStashItems } from '../electron/modules/stashValuation/valuator.js'
import { StashValuationRepository } from '../electron/modules/stashValuation/repository.js'
import { StashValuationService } from '../electron/modules/stashValuation/service.js'
import { createMapTrackerPriceAdapter } from '../electron/modules/mapTracker/priceAdapter.js'
import { CraftingPriceService } from '../electron/modules/crafting/priceService.js'
import { CnDcRateService } from '../electron/modules/faustus/cnDcRate.js'
import { InternationalDcRateService } from '../electron/modules/faustus/internationalDcRate.js'
import { FaustusManager } from '../electron/modules/faustus/manager.js'
import { ValuableBasesNinjaClient } from '../electron/modules/valuableBases/ninjaClient.js'
import { ValuableBasesService } from '../electron/modules/valuableBases/service.js'
import { PoeNinjaPriceProvider } from '../electron/modules/stashValuation/priceProvider.js'
import { CostEstimator } from '../electron/modules/pobAdvisor/costEstimator.js'

const SAMPLE_SNAPSHOT = Object.freeze({
  schemaVersion: 1,
  generatedAt: '2026-12-20T03:00:00.000Z',
  currency: {
    scope: 'current_challenge',
    source: 'poecurrency.top',
    divineChaosRate: 395.0,
    cleanedAt: '2026-12-20T03:00:00.000Z',
    upstreamUpdatedAt: '2026-12-20T02:00:00.000Z',
    staleSeconds: 3600,
    isStale: false,
    items: [
      {
        name: '神圣石',
        engname: 'Divine Orb',
        category: '通货仓库',
        chaos: 395.0,
        divine: 1.0,
        bidChaos: 390.0,
        askChaos: 400.0,
        depthScore: 5,
        source: 'auto'
      },
      {
        name: '剥离石',
        engname: 'Orb of Annulment',
        category: '通货仓库',
        chaos: 12.5,
        divine: 0.0316,
        bidChaos: 12.0,
        askChaos: 13.0,
        depthScore: 4,
        source: 'auto'
      },
      {
        name: '改造石',
        engname: 'Orb of Alteration',
        category: '通货仓库',
        chaos: 0.12,
        divine: 0.0003,
        bidChaos: 0.11,
        askChaos: 0.13,
        depthScore: 5,
        source: 'auto'
      },
      {
        name: '增幅石',
        engname: 'Orb of Augmentation',
        category: '通货仓库',
        chaos: 0.05,
        divine: 0.0001,
        bidChaos: 0.04,
        askChaos: 0.06,
        depthScore: 5,
        source: 'auto'
      },
      {
        name: '深渊丝线(简称)',
        engname: 'Abyss Thread',
        category: '赛季通货',
        chaos: 18.0,
        divine: 0.0456,
        bidChaos: 17.5,
        askChaos: 18.5,
        depthScore: 4,
        source: 'auto'
      },
      {
        name: '混沌星盘',
        engname: 'Chaotic Astrolabe',
        category: '赛季通货',
        chaos: 24.0,
        divine: 0.0608,
        bidChaos: 23.0,
        askChaos: 25.0,
        depthScore: 3,
        source: 'auto'
      }
    ]
  },
  itemsByLeague: {
    'S31赛季': {
      updatedAt: '2026-12-20T03:00:00.000Z',
      count: 4,
      entries: [
        {
          key: 'unique:猎首::皮革腰带:0l',
          kind: 'unique',
          category: 'unique',
          name: '猎首',
          baseType: '皮革腰带',
          links: 0,
          gemLevel: null,
          gemQuality: null,
          corrupted: false,
          mapTier: null,
          blightType: null,
          chaos: 16200.0,
          divine: 41.0127,
          reporters: 4,
          samples: 28,
          confidence: 'high',
          lowConfidence: false,
          source: 'auto',
          lastObservedAt: '2026-12-20T02:50:00.000Z'
        },
        {
          key: 'divination_card:药剂师',
          kind: 'divination_card',
          category: 'divination',
          name: '药剂师',
          baseType: '药剂师',
          links: 0,
          gemLevel: null,
          gemQuality: null,
          corrupted: false,
          mapTier: null,
          blightType: null,
          chaos: 9800.0,
          divine: 24.81,
          reporters: 5,
          samples: 20,
          confidence: 'high',
          lowConfidence: false,
          source: 'auto',
          lastObservedAt: '2026-12-20T02:50:00.000Z'
        },
        {
          key: 'gem:启蒙(辅):lv4:q0:c1',
          kind: 'gem',
          category: 'gem',
          name: '启蒙(辅)',
          baseType: '启蒙(辅)',
          links: 0,
          gemLevel: 4,
          gemQuality: 0,
          corrupted: true,
          mapTier: null,
          blightType: null,
          chaos: 3200.0,
          divine: 8.1,
          reporters: 3,
          samples: 14,
          confidence: 'high',
          lowConfidence: false,
          source: 'auto',
          lastObservedAt: '2026-12-20T02:50:00.000Z'
        },
        {
          key: 'map:blighted:海滩地图:t16',
          kind: 'map',
          category: 'map',
          name: '海滩地图',
          baseType: '海滩地图',
          links: 0,
          gemLevel: null,
          gemQuality: null,
          corrupted: false,
          mapTier: 16,
          blightType: 'blighted',
          chaos: 32.0,
          divine: 0.081,
          reporters: 3,
          samples: 15,
          confidence: 'high',
          lowConfidence: false,
          source: 'auto',
          lastObservedAt: '2026-12-20T02:50:00.000Z'
        }
      ]
    },
    '永久区': {
      updatedAt: '2026-12-20T03:00:00.000Z',
      count: 1,
      entries: [
        {
          key: 'unique:猎首::皮革腰带:0l',
          kind: 'unique',
          category: 'unique',
          name: '猎首',
          baseType: '皮革腰带',
          links: 0,
          gemLevel: null,
          gemQuality: null,
          corrupted: false,
          mapTier: null,
          blightType: null,
          chaos: 28000.0,
          divine: 0,
          reporters: 3,
          samples: 10,
          confidence: 'high',
          lowConfidence: false,
          source: 'auto',
          lastObservedAt: '2026-12-20T02:50:00.000Z'
        }
      ]
    }
  }
})

function makeListing(id, sellerAccount, charName, amount, currency = 'chaos') {
  return {
    id,
    listing: {
      indexed: '2026-12-20T02:00:00Z',
      whisper: `@${charName} Hi, I would like to buy your item for ${amount} ${currency}`,
      price: { type: '~price', amount, currency },
      account: { name: sellerAccount, lastCharacterName: charName, online: { league: 'S31赛季' } }
    },
    item: { ilvl: 84 }
  }
}

test('双服 currencyLabels 词典三键对齐与分类映射', () => {
  const dict = getCnPriceNameDictionary()
  assert.ok(dict.enToCn.size >= 1000, '应加载双服官方 slug 交集词典')

  const threadResolved = dict.resolveAliases({ name: '深渊丝线(简称)', engname: 'Abyss Thread' })
  assert.equal(threadResolved.officialSlug, 'abyss-thread')
  assert.equal(threadResolved.officialCn, '深渊丝线')
  assert.ok(threadResolved.aliasKeys.includes('深渊丝线'))
  assert.ok(threadResolved.aliasKeys.includes('深渊丝线(简称)'))
  assert.ok(threadResolved.aliasKeys.includes('abyss thread'))

  const catalog = buildCnPriceCatalogFromSnapshot(SAMPLE_SNAPSHOT, { league: 'S31赛季' })
  assert.equal(catalog.chaosPerDivine, 395)
  assert.equal(catalog.indexes.exactByName['深渊丝线'].chaosValue, 18)
  assert.equal(catalog.indexes.exactByName['深渊丝线(简称)'].chaosValue, 18)
  assert.equal(catalog.indexes.exactByName['abyss thread'].chaosValue, 18)
  assert.equal(catalog.indexes.exactByName['剥离石'].chaosValue, 12.5)
  assert.equal(catalog.indexes.exactByName['orb of annulment'].chaosValue, 12.5)
  assert.equal(mapCnCurrencyCategory('赛季通货', '深渊丝线', 'Abyss Thread'), 'seasonal')
  assert.equal(mapCnCurrencyCategory('赛季通货', '混沌星盘', 'Chaotic Astrolabe'), 'seasonal')
  assert.ok(catalog.stats.totalEntries > 0)

  const customDict = buildCnPriceNameDictionary({
    cnCurrencyLabels: { annul: '无效石' },
    enCurrencyLabels: { annul: 'Orb of Annulment' }
  })
  const annul = customDict.resolveAliases({ name: '剥离石', engname: 'Orb of Annulment' })
  assert.equal(annul.displayName, '无效石')
  assert.deepEqual(annul.aliasKeys.sort(), ['orb of annulment', '剥离石', '无效石'].sort())
})

test('CnPriceDbProvider: If-None-Match/304、磁盘缓存、离线兜底与 30% 骤降防崩坏', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-price-db-'))
  try {
    let currentTime = Date.parse('2026-12-20T03:00:00.000Z')
    const seenIfNoneMatch = []
    let mode = 'ok'

    const fetchImpl = async (_url, options) => {
      seenIfNoneMatch.push(options?.headers?.['If-None-Match'] || '')
      if (mode === '304') {
        return { status: 304, ok: false, headers: new Headers({ etag: '"v1"' }) }
      }
      if (mode === 'drop') {
        return {
          status: 200,
          ok: true,
          headers: new Headers({ etag: '"v-bad"' }),
          json: async () => ({
            schemaVersion: 1,
            generatedAt: '2026-12-20T04:00:00.000Z',
            currency: { divineChaosRate: 395, items: [{ name: '神圣石', engname: 'Divine Orb', chaos: 395 }] },
            itemsByLeague: {}
          })
        }
      }
      if (mode === 'error') {
        throw new Error('ECONNRESET')
      }
      return {
        status: 200,
        ok: true,
        headers: new Headers({ etag: '"v1"' }),
        json: async () => SAMPLE_SNAPSHOT
      }
    }

    const provider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: tmpDir,
      fetchImpl,
      now: () => currentTime
    })

    // 1. 首次拉取落盘
    const first = await provider.fetchLeaguePrices({ league: 'S31赛季' })
    assert.equal(first.fromCache, false)
    assert.equal(first.chaosPerDivine, 395)
    assert.equal(seenIfNoneMatch.length, 1)

    // 2. 15 分钟内命中内存缓存，不发网络请求
    currentTime += 5 * 60 * 1000
    const cached = await provider.fetchLeaguePrices({ league: 'S31赛季' })
    assert.equal(cached.fromCache, true)
    assert.equal(seenIfNoneMatch.length, 1)

    // 3. 超过 15 分钟后携带 If-None-Match 收到 304
    currentTime += 15 * 60 * 1000
    mode = '304'
    const notMod = await provider.fetchLeaguePrices({ league: 'S31赛季' })
    assert.equal(notMod.notModified, true)
    assert.equal(seenIfNoneMatch[1], '"v1"')

    // 4. 新快照通货骤降（6 -> 1 <= 30%），拒绝覆写并保留旧缓存 + warning
    currentTime += 20 * 60 * 1000
    mode = 'drop'
    const guarded = await provider.fetchLeaguePrices({ league: 'S31赛季' })
    assert.equal(guarded.fromCache, true)
    assert.equal(guarded.indexes.exactByName['混沌星盘'].chaosValue, 24)
    assert.ok(guarded.warnings.some((w) => w.includes('骤降')))

    // 5. 新实例冷启动遇网络失败，回退磁盘持久化缓存
    const coldProvider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: tmpDir,
      fetchImpl: async () => { throw new Error('offline') },
      now: () => currentTime + 60 * 60 * 1000
    })
    const offline = await coldProvider.fetchLeaguePrices({ league: 'S31赛季' })
    assert.equal(offline.fromCache, true)
    assert.equal(offline.chaosPerDivine, 395)
    assert.ok(offline.warnings.some((w) => w.includes('沿用上次缓存')))
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('永久区 / 专家 / 无情严格隔离挑战赛季通货快照', () => {
  for (const isolatedLeague of ['永久区', '标准区', 'S31专家赛季', 'S31无情赛季', 'Standard', 'Hardcore']) {
    assert.equal(isChallengeCurrencyIsolatedLeague(isolatedLeague), true, `${isolatedLeague} 必须隔离`)
  }
  assert.equal(isChallengeCurrencyIsolatedLeague('S31赛季'), false)

  const permCatalog = buildCnPriceCatalogFromSnapshot(SAMPLE_SNAPSHOT, { league: '永久区' })
  assert.equal(permCatalog.isolatedLeague, true)
  assert.equal(permCatalog.chaosPerDivine, 0, '永久区绝不加载挑战赛季 D:C')
  assert.equal(permCatalog.indexes.exactByName['神圣石'], undefined, '永久区绝不加载挑战赛季通货')
  assert.equal(permCatalog.indexes.exactByName['混沌星盘'], undefined)
  // 永久区自身的众包条目仍应正常加载
  assert.equal(permCatalog.indexes.uniques['猎首::皮革腰带'][0].chaosValue, 28000)

  // 前端展示优先级同样屏蔽永久区 cn-price-db，且平滑忽略历史手动值
  const permDisplay = resolveDisplayDcRate({
    statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
    league: '永久区',
    manualDcRate: 520,
    manualDcRateOverride: true
  })
  assert.equal(permDisplay.source, 'unavailable')
  assert.equal(permDisplay.value, null)

  const challengeDisplay = resolveDisplayDcRate({
    statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
    league: 'S31赛季',
    manualDcRate: 520,
    manualDcRateOverride: true
  })
  assert.equal(challengeDisplay.source, 'cn-price-db')
  assert.equal(challengeDisplay.value, 395)

  // 快照 divineChaosRate 缺失时，从 currency.items 中的神圣石回退解析；itemsByLeague 支持 S31 <-> S31赛季 归一化
  const fallbackCatalog = buildCnPriceCatalogFromSnapshot({
    ...SAMPLE_SNAPSHOT,
    currency: {
      ...SAMPLE_SNAPSHOT.currency,
      divineChaosRate: 0
    },
    itemsByLeague: {
      S31: SAMPLE_SNAPSHOT.itemsByLeague['S31赛季']
    }
  }, { league: 'S31赛季' })
  assert.equal(fallbackCatalog.chaosPerDivine, 395)
  assert.ok(fallbackCatalog.indexes.uniques['猎首::皮革腰带']?.length > 0)
})

test('匿名查价观测上报器：三层纯净度门禁、分布升级防重与零 PII 硬断言', async () => {
  const baseUniqueModel = {
    item: { rarity: '传奇', name: '猎首', baseType: '皮革腰带', links: 0, unidentified: false, corrupted: false },
    identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', nameEnabled: true },
    facts: { identified: true, corrupted: false, mirrored: false, split: false, fractured: false, mutated: false, synthesised: false, searing: false, tangled: false },
    rarityFilter: 'unique',
    stateFilters: { corrupted: 'false' },
    properties: [],
    stats: [{ id: 'explicit.stat_1', enabled: false }],
    mercenarySkillGroups: []
  }

  // 1. 纯净暗金通过
  const okCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: baseUniqueModel,
    effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(okCandidate?.itemKey, 'unique:猎首::皮革腰带:0l')
  assert.equal(okCandidate?.lowConfidence, false)

  // 2. 勾选任意词缀 → 拒绝
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: { ...baseUniqueModel, stats: [{ id: 'explicit.stat_1', enabled: true }] },
    effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null)

  // 3. 未鉴定 / 同底材未消歧 / 秽生 / 腐化暗金 / 国际服 → 全部拒绝
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'international', league: 'Mercenaries', model: baseUniqueModel, effectiveQuery: {}, options: { currency: 'any', status: 'available' }
  }), null)
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...baseUniqueModel, facts: { ...baseUniqueModel.facts, identified: false } },
    effectiveQuery: {}, options: { currency: 'any', status: 'available' }
  }), null)
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...baseUniqueModel, identityResolution: { required: true, candidates: [{}, {}] } },
    effectiveQuery: {}, options: { currency: 'any', status: 'available' }
  }), null)
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...baseUniqueModel, stateFilters: { corrupted: 'true' } },
    effectiveQuery: {}, options: { currency: 'any', status: 'available' }
  }), null)

  // 4. 已鉴定高方差暗金严格拦截，禁止被动查价上报污染标准物价榜
  const watchersEye = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: {
      ...baseUniqueModel,
      item: { ...baseUniqueModel.item, name: '守望者之眼', baseType: '三相珠宝' },
      identity: { name: '守望者之眼', type: '三相珠宝', category: 'jewel', nameEnabled: true }
    },
    effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(watchersEye, null, '已鉴定守望者之眼严禁通过被动查价上报')

  // 5. 宝石按实际 effectiveQuery 归档，高等级未勾选等级筛选直接拒
  const gemModel = {
    item: { rarity: '宝石', name: '启蒙(辅)', baseType: '启蒙(辅)', gemLevel: 20, quality: 20, unidentified: false },
    identity: { name: '', type: '启蒙(辅)', category: 'gem.supportgem', nameEnabled: true },
    facts: { identified: true, corrupted: true },
    stateFilters: { corrupted: 'true' },
    properties: [{ id: 'misc.gemLevel', enabled: true }, { id: 'misc.quality', enabled: true }],
    stats: []
  }
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...gemModel, properties: [] },
    effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null, '20 级宝石未启用 gem_level 过滤时不得上报')
  const gemCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: gemModel,
    effectiveQuery: { query: { filters: { misc_filters: { filters: { gem_level: { min: 20 }, quality: { min: 20 } } } } } },
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(gemCandidate?.itemKey, 'gem:启蒙(辅):lv20:q20:c1')

  // 6. 本地剔除本人 + 按卖家去重 + 最少 3 个独立卖家
  const entriesWithSelfAndDup = [
    makeListing('l1', 'MyOwnAccount', 'MyChar', 100),
    makeListing('l2', 'SellerA', 'CharA1', 150),
    makeListing('l3', 'SellerA', 'CharA2', 155),
    makeListing('l4', 'SellerB', 'CharB', 160)
  ]
  assert.equal(computeObservationPriceStats(entriesWithSelfAndDup, { accountName: 'MyOwnAccount', league: 'S31赛季' }), null)

  // 永久区无手动/采样 D:C 时拒绝神圣石标价挂单
  const divineOnlyEntries = [
    makeListing('d1', 'SellerA', 'CharA', 10, 'divine'),
    makeListing('d2', 'SellerB', 'CharB', 11, 'divine'),
    makeListing('d3', 'SellerC', 'CharC', 12, 'divine')
  ]
  assert.equal(computeObservationPriceStats(divineOnlyEntries, {
    league: '永久区',
    dcRate: { value: 395, source: 'cn-price-db' }
  }), null)
  const permManualStats = computeObservationPriceStats(divineOnlyEntries, {
    league: '永久区',
    dcRate: { value: 500, source: 'manual' }
  })
  assert.equal(permManualStats?.chaosValue, 5500)

  // 7. 分布升级防重 + 零 PII 泄露硬断言
  const postedPayloads = []
  const reporter = new CnPriceObservationReporter({
    cloudClient: {
      request: async (pathname, { method, body }) => {
        assert.equal(pathname, '/cn-prices/observations')
        assert.equal(method, 'POST')
        postedPayloads.push(body)
        return { ok: true }
      }
    },
    appVersion: '2.6.3',
    runtimeMode: 'packaged',
    debounceMs: 60_000
  })

  const initial10 = [
    makeListing('1', 'SecretSellerAlpha', 'CharAlpha', 40, 'divine'),
    makeListing('2', 'SecretSellerBeta', 'CharBeta', 41, 'divine'),
    makeListing('3', 'SecretSellerGamma', 'CharGamma', 42, 'divine')
  ]
  const dist20 = [
    ...initial10,
    makeListing('4', 'SecretSellerDelta', 'CharDelta', 43, 'divine'),
    makeListing('5', 'SecretSellerEpsilon', 'CharEpsilon', 44, 'divine')
  ]

  assert.equal(reporter.recordPriceCheck({
    serverMode: 'cn', league: 'S31赛季', queryId: 'q-hh-1',
    model: baseUniqueModel, effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' },
    rawEntries: initial10, total: 50, accountName: 'MyPrivateAccount',
    dcRate: { value: 400, source: 'cn-price-db' }
  }), true)

  // 同一 queryId 分布完成后原地升级，不产生第二条记录
  assert.equal(reporter.recordPriceCheck({
    serverMode: 'cn', league: 'S31赛季', queryId: 'q-hh-1',
    model: baseUniqueModel, effectiveQuery: { query: { filters: {} } },
    options: { currency: 'any', status: 'available' },
    rawEntries: dist20, total: 50, accountName: 'MyPrivateAccount',
    dcRate: { value: 400, source: 'cn-price-db' }
  }), true)

  await reporter.flush()
  reporter.stop()

  assert.equal(postedPayloads.length, 1)
  assert.equal(postedPayloads[0].observations.length, 1)
  assert.equal(postedPayloads[0].observations[0].listing_count, 5, '应使用分布升级后的 5 个独立卖家样本')
  assert.equal(postedPayloads[0].observations[0].item_key, 'unique:猎首::皮革腰带:0l')

  const rawJson = JSON.stringify(postedPayloads)
  for (const forbidden of ['SecretSellerAlpha', 'CharAlpha', 'MyPrivateAccount', 'Hi, I would like to buy']) {
    assert.equal(rawJson.includes(forbidden), false, `上报载荷绝对禁止包含 PII: ${forbidden}`)
  }
})

test('国服仓库资产：区服放行、中文官网 JSON 匹配与未计价标准品「查实价」IPC 链路', async () => {
  // 1. 区服能力与 IPC 门禁验证
  assert.equal(featureAvailability('cn', 'stash-valuation').available, true)
  const cnCtx = serverContext('cn')
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:scan'), null)
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:query-item-market-price'), null)
  assert.equal(serverChannelFailure(cnCtx, 'stash-valuation:fetch-sell-comparison')?.code, 'SERVER_FEATURE_UNAVAILABLE')
  assert.equal(isRemoveOnlyTabName('旧通货页 (仅可取出)'), true)
  assert.equal(isRemoveOnlyTabName('旧通货页（仅可取出）'), true)

  // 2. 国服中文物品匹配（中文属性名、菌潮地图、星团、未计价标准品 marketQuery）
  const catalog = buildCnPriceCatalogFromSnapshot(SAMPLE_SNAPSHOT, { league: 'S31赛季' })
  const cnGem = matchSingleItem({
    name: '',
    baseType: '启蒙(辅)',
    typeLine: '启蒙(辅)',
    frameType: 4,
    corrupted: true,
    properties: [
      { name: '等级', values: ['4 (最大)'] },
      { name: '品质', values: ['+0%'] }
    ]
  }, catalog)
  assert.equal(cnGem.matched, true)
  assert.equal(cnGem.entry.chaosValue, 3200)

  const cnBlightMap = matchSingleItem({
    name: '',
    baseType: '菌潮海滩地图',
    typeLine: '菌潮海滩地图',
    frameType: 0,
    properties: [{ name: '地图阶级', values: ['16'] }]
  }, catalog)
  assert.equal(cnBlightMap.matched, true)
  assert.equal(cnBlightMap.entry.chaosValue, 32)

  // 未命中的唯一暗金：生成 marketQuery 支持「查实价」
  const unpricedUnique = matchSingleItem({
    name: '魔血',
    baseType: '重革腰带',
    typeLine: '重革腰带',
    frameType: 3,
    identified: true,
    corrupted: false,
    maxLinks: 0,
    properties: []
  }, catalog)
  assert.equal(unpricedUnique.matched, false)
  assert.equal(isLiveMarketLookupSupportedItem(unpricedUnique), true)

  // 稀有黄装不支持「查实价」
  const rareItem = matchSingleItem({
    name: '命运之握',
    baseType: '重革腰带',
    typeLine: '重革腰带',
    frameType: 2,
    identified: true
  }, catalog)
  assert.equal(isLiveMarketLookupSupportedItem(rareItem), false)

  // 3. 端到端 StashValuationService.scan + queryItemMarketPrice + 匿名观测联动
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-stash-val-'))
  try {
    const repo = new StashValuationRepository(tmpDir)
    const reportedBatches = []
    const reporter = new CnPriceObservationReporter({
      cloudClient: { request: async (_p, { body }) => { reportedBatches.push(body); return { ok: true } } },
      runtimeMode: 'packaged',
      appVersion: '2.6.3',
      debounceMs: 60_000
    })
    const service = new StashValuationService({
      server: getServer('cn'),
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnPlayer1' }), registerCacheClearer() {} },
      stashClient: {
        getCachedTabs: () => [],
        listTabs: async () => [{ id: 'tab-1', index: 0, name: '暗金与通货', rawType: 'NormalStash', typeLabel: '普通页', supported: true, recommended: true }],
        fetchTabs: async () => ({
          tabs: [{ id: 'tab-1', index: 0, name: '暗金与通货', rawType: 'NormalStash', typeLabel: '普通页', supported: true, recommended: true }],
          selectedTabs: [{ id: 'tab-1', index: 0, name: '暗金与通货', rawType: 'NormalStash', typeLabel: '普通页', supported: true, recommended: true }],
          tabResults: [{
            tab: { id: 'tab-1', index: 0, name: '暗金与通货' },
            items: [
              { id: 'i1', name: '', baseType: '深渊丝线', typeLine: '深渊丝线', frameType: 5, stackSize: 5, identified: true, properties: [] },
              { id: 'i2', name: '魔血', baseType: '重革腰带', typeLine: '重革腰带', frameType: 3, stackSize: 1, identified: true, corrupted: false, maxLinks: 0, properties: [] }
            ]
          }]
        })
      },
      priceProvider: {
        loadCachedCatalog: async () => catalog,
        fetchLeaguePrices: async () => catalog
      },
      repository: repo,
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async () => ({ id: 'search-mb-1', total: 25, result: ['m1', 'm2', 'm3', 'm4'] }),
        fetch: async () => ({
          result: [
            makeListing('m1', 'Seller1', 'C1', 110, 'divine'),
            makeListing('m2', 'Seller2', 'C2', 115, 'divine'),
            makeListing('m3', 'Seller3', 'C3', 120, 'divine'),
            makeListing('m4', 'Seller4', 'C4', 125, 'divine')
          ]
        })
      },
      observationReporter: reporter,
      waitImpl: async () => {}
    })

    const scanRes = await service.scan({ league: 'S31赛季', selectedTabIds: ['tab-1'] })
    const mbItem = scanRes.latestSnapshot.items.find((i) => i.name === '魔血')
    assert.ok(mbItem)
    assert.equal(mbItem.confidence, 'unpriced')
    assert.equal(isLiveMarketLookupSupportedItem(mbItem), true)

    const liveRes = await service.queryItemMarketPrice({ league: 'S31赛季', valuationKey: mbItem.valuationKey })
    assert.equal(liveRes.listingCount, 4)
    assert.equal(liveRes.chaosValue, 117.5 * 395)
    assert.equal(liveRes.reported, true)
    assert.equal(liveRes.preferences.overrides[mbItem.valuationKey].chaosValue, 117.5 * 395)

    await reporter.flush()
    reporter.stop()
    assert.equal(reportedBatches.length, 1)
    assert.equal(reportedBatches[0].observations[0].item_key, 'unique:魔血::重革腰带:0l')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('mapTracker、crafting、faustus、valuableBases、pobAdvisor 全链路消费国服价格库', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-consumers-'))
  try {
    const provider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: path.join(tmpDir, 'price-cache'),
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: new Headers({ etag: '"e1"' }),
        json: async () => SAMPLE_SNAPSHOT
      })
    })

    // 1. mapTracker: CnPriceDbAdapter + 旧版 item: 覆盖键向后兼容
    const adapter = createMapTrackerPriceAdapter({
      server: getServer('cn'),
      priceProvider: provider
    })
    const mtStatus = await adapter.refreshPrices({ league: 'S31赛季', force: true })
    assert.equal(mtStatus.provider, 'cn-price-db')
    assert.equal(mtStatus.available, true)
    assert.equal(mtStatus.chaosPerDivine, 395)
    assert.ok(mtStatus.itemCount > 0)

    const decoratedDivine = adapter.decorateEvent({ name: '神圣石', baseType: '神圣石', rarity: '通货', quantity: 2 })
    assert.equal(decoratedDivine.unitChaos, 395)
    assert.equal(decoratedDivine.valuationKey, 'exact:神圣石')

    // 旧版 CnPlaceholderPriceAdapter 保存的 item:神圣石 覆盖键依然生效
    const resolvedWithLegacyOverride = resolveTrackedLootEntry(decoratedDivine, {
      overrides: { 'item:神圣石': { chaosValue: 410 } },
      chaosPerDivine: 395
    })
    assert.equal(resolvedWithLegacyOverride.overridden, true)
    assert.equal(resolvedWithLegacyOverride.unitChaos, 410)
    assert.equal(resolvedWithLegacyOverride.effectiveTotalChaos, 820)

    // 2. crafting/priceService: 通过 CnPriceDbProvider 刷新，不直连 poecurrency.top
    const craftingPrices = new CraftingPriceService({
      storageRoot: path.join(tmpDir, 'crafting'),
      cnPriceDbProvider: provider,
      now: () => Date.parse('2026-12-20T04:00:00.000Z')
    })
    await craftingPrices.initialize()
    const craftSnap = await craftingPrices.refresh({ force: true })
    const divRec = craftSnap.records.find((r) => r.resourceId === 'currency:divine')
    assert.equal(divRec?.chaosValue, 395)
    assert.equal(divRec?.source, 'cn-price-db')

    // 3. faustus: CnDcRateService 挑战赛季成功、永久区拒绝
    const cnDc = new CnDcRateService({ cnPriceDbProvider: provider, getLeague: () => 'S31赛季' })
    const faustusMgr = new FaustusManager({ server: getServer('cn'), dcRateService: cnDc })
    const rate = await faustusMgr.fetchInternationalDcRate({ force: false })
    assert.equal(rate.chaosPerDivine, 395)
    assert.equal(rate.source, 'cn-price-db')
    await assert.rejects(
      () => faustusMgr.fetchInternationalDcRate({ league: '永久区' }),
      /永久区/
    )

    // 4. valuableBases: 优先消费 CnPriceDbProvider
    const vbService = new ValuableBasesService({
      server: getServer('cn'),
      cacheDir: path.join(tmpDir, 'vb'),
      customPresetsFile: path.join(tmpDir, 'vb-presets.json'),
      getLeague: () => 'S31赛季',
      cnPriceDbProvider: provider
    })
    const vbPrices = await vbService.resolveCurrencyPrices()
    assert.equal(vbPrices.source, 'cn-price-db')
    assert.equal(vbPrices.chaosPerDivine, 395)
    assert.equal(vbPrices.alterationChaos, 0.12)
    assert.equal(vbPrices.augmentationChaos, 0.05)

    // 5. pobAdvisor CostEstimator: 零阻塞读取 CnPriceDbProvider 内存缓存
    const estimator = new CostEstimator({
      server: getServer('cn'),
      cnPriceDbProvider: provider,
      getLeague: () => 'S31赛季'
    })
    const dcInfo = estimator.resolveDcRateInfo('S31赛季')
    assert.equal(dcInfo.source, 'cnPriceDb')
    assert.equal(dcInfo.value, 395)
    const altInfo = estimator.lookupCurrencyPrice('alteration', 'S31赛季')
    assert.equal(altInfo.source, 'cnPriceDb')
    assert.equal(altInfo.chaos, 0.12)

    // 6. 标准 item_key 契约覆盖全部 6 种 kind
    assert.equal(buildStandardItemKey({ kind: 'unique', name: '猎首', baseType: '皮革腰带', links: 6 }), 'unique:猎首::皮革腰带:6l')
    assert.equal(buildStandardItemKey({ kind: 'unique_map', name: '神秘之殿', mapTier: 16 }), 'unique_map:神秘之殿::t16')
    assert.equal(buildStandardItemKey({ kind: 'divination_card', name: '药剂师' }), 'divination_card:药剂师')
    assert.equal(buildStandardItemKey({ kind: 'map', baseType: '海滩地图', mapTier: 16, blightType: 'blighted' }), 'map:blighted:海滩地图:t16')
    assert.equal(buildStandardItemKey({ kind: 'gem', name: '启蒙(辅)', gemLevel: 4, gemQuality: 0, corrupted: true }), 'gem:启蒙(辅):lv4:q0:c1')
    assert.equal(buildStandardItemKey({ kind: 'exact', category: 'scarab', name: '深渊圣甲虫' }), 'exact:scarab:深渊圣甲虫')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('盲审回归 P0-1：非标准赛季（永久 / 专家 / 无情 / 独狼）跨模块通货与 D:C 汇率完全隔离', async () => {
  assert.equal(sharedIsIsolatedLeague('永久'), true)
  assert.equal(sharedIsIsolatedLeague('永久区'), true)
  assert.equal(sharedIsIsolatedLeague('S31赛季（专家）'), true)
  assert.equal(sharedIsIsolatedLeague('S31赛季（无情）'), true)
  assert.equal(sharedIsIsolatedLeague('S31赛季（独狼）'), true)
  assert.equal(sharedIsIsolatedLeague('S31赛季'), false)

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-p0-isolation-'))
  try {
    let snapshotFetchCount = 0
    const provider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: path.join(tmpDir, 'price-cache'),
      fetchImpl: async () => {
        snapshotFetchCount += 1
        return {
          status: 200,
          ok: true,
          headers: new Headers({ etag: '"e-iso"' }),
          json: async () => SAMPLE_SNAPSHOT
        }
      }
    })
    // 先在标准挑战赛季预热缓存
    await provider.fetchLeaguePrices({ league: 'S31赛季', force: true })
    assert.equal(snapshotFetchCount, 1)

    // 1. CraftingPriceService：先在 S31 缓存价格，再切专家区 & 永久区，不得泄漏挑战赛季远程价，但保留手动覆盖
    let activeLeague = 'S31赛季'
    const craftingPrices = new CraftingPriceService({
      storageRoot: path.join(tmpDir, 'crafting'),
      cnPriceDbProvider: provider,
      getLeague: () => activeLeague,
      now: () => Date.parse('2026-12-20T04:00:00.000Z')
    })
    await craftingPrices.initialize()
    const s31Snap = await craftingPrices.refresh({ force: true })
    assert.equal(s31Snap.records.find((r) => r.resourceId === 'currency:divine')?.chaosValue, 395)

    activeLeague = 'S31赛季（专家）'
    const hcSnap = await craftingPrices.refresh({ force: true })
    assert.equal(hcSnap.isolated, true)
    assert.equal(hcSnap.records.length, 0, '专家区不得返回挑战赛季远程通货价')
    assert.equal(snapshotFetchCount, 1, '专家区刷新不得再次请求挑战赛季快照')

    await craftingPrices.setOverride('currency:divine', 520)
    const hcSnapWithOverride = craftingPrices.getSnapshot()
    assert.equal(hcSnapWithOverride.isolated, true)
    assert.equal(hcSnapWithOverride.records.length, 1)
    assert.equal(hcSnapWithOverride.records[0].chaosValue, 520)
    assert.equal(hcSnapWithOverride.records[0].source, 'override')

    // 2. ValuableBasesService：在专家/无情区即使 craftingService.prices 内存里仍有 S31 远程 records，绝不回退读取
    const craftingServiceMock = {
      prices: {
        records: [{ resourceId: 'currency:divine', valid: true, chaosValue: 395 }, { resourceId: 'currency:alteration', valid: true, chaosValue: 0.12 }],
        overrides: {},
        getSnapshot: () => ({
          records: [{ resourceId: 'currency:divine', valid: true, chaosValue: 395 }, { resourceId: 'currency:alteration', valid: true, chaosValue: 0.12 }],
          overrides: {}
        })
      },
      initializePrices: async () => {}
    }
    const vbHc = new ValuableBasesService({
      server: getServer('cn'),
      cacheDir: path.join(tmpDir, 'vb-hc'),
      customPresetsFile: path.join(tmpDir, 'vb-hc-presets.json'),
      getLeague: () => 'S31赛季（无情）',
      cnPriceDbProvider: provider,
      craftingService: craftingServiceMock
    })
    const vbHcPrices = await vbHc.resolveCurrencyPrices()
    assert.equal(vbHcPrices.source, 'fallback', '无情区不得回退到挑战赛季 craftingService.prices')
    assert.notEqual(vbHcPrices.chaosPerDivine, 395)
    assert.notEqual(vbHcPrices.alterationChaos, 0.12)

    // 3. PobAdvisor CostEstimator：全局在 S31，但显式传入「永久」或「专家」时绝不泄漏 S31 通货价与 D:C
    const estimator = new CostEstimator({
      server: getServer('cn'),
      cnPriceDbProvider: provider,
      craftingService: craftingServiceMock,
      priceCheckService: {
        getStatus: () => ({ dcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' } })
      },
      getLeague: () => 'S31赛季'
    })
    const permDc = estimator.resolveDcRateInfo('永久')
    assert.equal(permDc.source, 'baseline', '显式传入永久区时不得读取 S31 的 cn-price-db 或 craftingCache')
    const permAlt = estimator.lookupCurrencyPrice('alteration', '永久')
    assert.equal(permAlt.source, 'baseline', '显式传入永久区时 _readCnCraftingUnitPrice 必须透传赛季且不回退 craftingCache')
    const hcDc = estimator.resolveDcRateInfo('S31赛季（专家）')
    assert.equal(hcDc.source, 'baseline')

    // 4. PriceCheckService 与前端 resolveDisplayDcRate：专家/无情区拦截标准赛季缓存汇率且不污染 1h 刷新冷却
    let dcProviderCalls = 0
    const pcService = new PriceCheckService({
      server: getServer('cn'),
      auth: { registerCacheClearer() {}, getStatus: () => ({ authenticated: false, accountName: '' }) },
      overlay: { update() {}, show() {}, hide() {}, destroy() {} },
      dcRateProvider: async () => {
        dcProviderCalls += 1
        return { valid: true, chaosValue: 395, source: 'cn-price-db', observedAt: '2026-12-20T03:00:00.000Z' }
      }
    })
    // 先在专家区尝试刷新：必须直接跳过，不得写入 dcRateAttemptedAt 污染 1h 冷却
    const hcBefore = await pcService.refreshDcRate('S31赛季（专家）')
    assert.equal(hcBefore.source, 'unavailable')
    assert.equal(dcProviderCalls, 0)
    assert.equal(pcService.dcRateAttemptedAt, 0, '隔离赛季不得污染 1h 刷新冷却时间戳')

    // 切回标准挑战赛季后应立即可以刷新拿到 395
    const s31Rate = await pcService.refreshDcRate('S31赛季')
    assert.equal(s31Rate.value, 395)
    assert.equal(s31Rate.source, 'cn-price-db')
    assert.equal(dcProviderCalls, 1)

    // 内存已缓存 395 后，切到专家/无情区不得泄漏 395
    assert.equal(pcService.currentDcRate('S31赛季（专家）').source, 'unavailable')
    assert.equal(pcService.currentDcRate('S31赛季（无情）').source, 'unavailable')

    // 前端 resolveDisplayDcRate 同步拦截专家/无情区的挑战赛季自动汇率，且忽略历史手动值
    const uiHcDisplay = resolveDisplayDcRate({
      statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
      league: 'S31赛季（专家）',
      manualDcRate: 0,
      manualDcRateOverride: false
    })
    assert.equal(uiHcDisplay.source, 'unavailable')
    assert.equal(uiHcDisplay.value, null)
    const uiHcLegacyManual = resolveDisplayDcRate({
      statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
      league: 'S31赛季（无情）',
      manualDcRate: 610,
      manualDcRateOverride: true
    })
    assert.equal(uiHcLegacyManual.source, 'unavailable')
    assert.equal(uiHcLegacyManual.value, null)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('盲审回归 P0-2 & P1-3 & P1-4 & P2-3：查实价防残单误覆写、并发防重串行、原子写锁与未计价变体隔离', async () => {
  const emptyCatalog = buildCnPriceCatalogFromSnapshot({ ...SAMPLE_SNAPSHOT, itemsByLeague: {} }, { league: '永久区' })

  // 1. P1-4：未计价暗金 0L / 6L / 已腐化、传奇图与普通图必须拥有独立 valuationKey 与 displayVariant
  const u0 = matchSingleItem({ name: '魔血', baseType: '重革腰带', typeLine: '重革腰带', frameType: 3, identified: true, corrupted: false, maxLinks: 0, properties: [] }, emptyCatalog)
  const u6 = matchSingleItem({ name: '魔血', baseType: '重革腰带', typeLine: '重革腰带', frameType: 3, identified: true, corrupted: false, maxLinks: 6, properties: [] }, emptyCatalog)
  const uc = matchSingleItem({ name: '魔血', baseType: '重革腰带', typeLine: '重革腰带', frameType: 3, identified: true, corrupted: true, maxLinks: 0, properties: [] }, emptyCatalog)
  assert.notEqual(u0.valuationKey, u6.valuationKey)
  assert.notEqual(u0.valuationKey, uc.valuationKey)
  assert.equal(u0.valuationKey, 'unpriced:unique:魔血:重革腰带:0l:c0')
  assert.equal(u6.valuationKey, 'unpriced:unique:魔血:重革腰带:6l:c0')
  assert.equal(uc.valuationKey, 'unpriced:unique:魔血:重革腰带:0l:c1')
  assert.ok(u6.displayVariant.includes('6L'))
  assert.ok(uc.displayVariant.includes('已腐化'))

  const um1 = matchSingleItem({ name: '神秘之殿', baseType: '海滩地图', typeLine: '海滩地图', frameType: 3, identified: true, corrupted: false, properties: [{ name: '地图阶级', values: ['14'] }] }, emptyCatalog)
  const um2 = matchSingleItem({ name: '神秘之殿', baseType: '海滩地图', typeLine: '海滩地图', frameType: 3, identified: true, corrupted: true, properties: [{ name: '地图阶级', values: ['16'] }] }, emptyCatalog)
  assert.equal(um1.valuationKey, 'unpriced:unique-map:神秘之殿:t14:c0')
  assert.equal(um2.valuationKey, 'unpriced:unique-map:神秘之殿:t16:c1')
  assert.ok(um2.displayVariant.includes('已腐化'))

  const mNormal = matchSingleItem({ name: '', baseType: '海滩地图', typeLine: '海滩地图', frameType: 0, identified: true, corrupted: false, properties: [{ name: '地图阶级', values: ['16'] }] }, emptyCatalog)
  const mCorrupted = matchSingleItem({ name: '', baseType: '海滩地图', typeLine: '海滩地图', frameType: 0, identified: true, corrupted: true, properties: [{ name: '地图阶级', values: ['16'] }] }, emptyCatalog)
  assert.equal(mNormal.valuationKey, 'unpriced:map:海滩地图:t16:c0')
  assert.equal(mCorrupted.valuationKey, 'unpriced:map:海滩地图:t16:c1')

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-p02-p13-'))
  try {
    const repo = new StashValuationRepository(tmpDir)

    // 2. P0-2：永久/专家区无可靠汇率时，存在 4 条 5D + 1 条 10C 低价残单，绝不能写入 10C 覆盖价
    const permSnap = {
      id: 'snap-perm',
      league: '永久区',
      chaosPerDivine: 395, // 模拟被污染的快照汇率也必须被忽略
      items: [
        {
          valuationKey: u0.valuationKey,
          name: '魔血',
          category: 'unique',
          confidence: 'unpriced',
          marketQuery: u0.marketQuery
        },
        {
          valuationKey: u6.valuationKey,
          name: '魔血',
          category: 'unique',
          confidence: 'unpriced',
          marketQuery: u6.marketQuery
        }
      ]
    }
    await repo.saveSnapshot('永久区', permSnap)

    const permService = new StashValuationService({
      server: getServer('cn'),
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnPlayer1' }), registerCacheClearer() {} },
      stashClient: { getCachedTabs: () => [] },
      priceProvider: { loadCachedCatalog: async () => emptyCatalog },
      priceCheckService: {
        // 故意返回挑战赛季来源的自动汇率，验证隔离区严格拒绝
        currentDcRate: () => ({ value: 395, source: 'cn-price-db', league: 'S31赛季' })
      },
      repository: repo,
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async () => ({ id: 'q-perm-1', total: 5, result: ['p1', 'p2', 'p3', 'p4', 'p5'] }),
        fetch: async () => ({
          result: [
            makeListing('p1', 'S1', 'C1', 5, 'divine'),
            makeListing('p2', 'S2', 'C2', 5, 'divine'),
            makeListing('p3', 'S3', 'C3', 5, 'divine'),
            makeListing('p4', 'S4', 'C4', 5, 'divine'),
            makeListing('p5', 'BaitSeller', 'BaitChar', 10, 'chaos')
          ]
        })
      },
      waitImpl: async () => {}
    })

    // P2-3：IPC 传 null 抛出 INVALID_REQUEST 而非 TypeError
    await assert.rejects(
      () => permService.queryItemMarketPrice(null),
      (err) => err?.code === 'INVALID_REQUEST'
    )

    await assert.rejects(
      () => permService.queryItemMarketPrice({ league: '永久区', valuationKey: u0.valuationKey }),
      /神圣石标价/
    )
    const prefsAfterReject = await repo.getLeaguePreferences('永久区')
    assert.equal(prefsAfterReject.overrides[u0.valuationKey], undefined, '不得把 10C 残单误写入本地覆盖价')

    // 3. P1-3：同 key 并发复用 inFlight、不同 key 严格串行执行 + repository 原子写无丢数据
    const events = []
    let searchCalls = 0
    const serialService = new StashValuationService({
      server: getServer('cn'),
      auth: { getStatus: () => ({ authenticated: true, accountName: 'CnPlayer1' }), registerCacheClearer() {} },
      stashClient: { getCachedTabs: () => [] },
      priceProvider: { loadCachedCatalog: async () => emptyCatalog },
      priceCheckService: {
        currentDcRate: () => ({ value: 500, source: 'manual', league: '永久区' })
      },
      repository: repo,
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        search: async (_league, query) => {
          searchCalls += 1
          const tag = query?.query?.filters?.socket_filters?.filters?.links?.min === 6 ? '6L' : '0L'
          events.push(`start:${tag}`)
          await new Promise((r) => setTimeout(r, 25))
          return { id: `q-${tag}`, total: 3, result: [`${tag}-1`, `${tag}-2`, `${tag}-3`] }
        },
        fetch: async (qid) => {
          const tag = qid.replace('q-', '')
          const price = tag === '6L' ? 20 : 10
          events.push(`end:${tag}`)
          return {
            result: [
              makeListing(`${tag}-1`, 'A', 'CA', price, 'chaos'),
              makeListing(`${tag}-2`, 'B', 'CB', price, 'chaos'),
              makeListing(`${tag}-3`, 'C', 'CC', price, 'chaos')
            ]
          }
        }
      },
      waitImpl: async () => {}
    })

    // 同一 key 发起两次并发 + 另一个 key 同时发起：总 search 应为 2 次且 0L 完全结束后才开始 6L
    const [r0a, r0b, r6] = await Promise.all([
      serialService.queryItemMarketPrice({ league: '永久区', valuationKey: u0.valuationKey }),
      serialService.queryItemMarketPrice({ league: '永久区', valuationKey: u0.valuationKey }),
      serialService.queryItemMarketPrice({ league: '永久区', valuationKey: u6.valuationKey })
    ])
    assert.equal(searchCalls, 2, '同 key 并发必须复用 inFlight，不重复打官方市集')
    assert.deepEqual(events, ['start:0L', 'end:0L', 'start:6L', 'end:6L'], '不同 key 必须按单通道串行执行')
    assert.equal(r0a.chaosValue, 10)
    assert.equal(r0b.chaosValue, 10)
    assert.equal(r6.chaosValue, 20)

    // 并发写 repository.setOverride：验证串行写锁 + 原子 rename 不丢覆盖价、不损坏 JSON
    await Promise.all([
      repo.setOverride('永久区', 'k1', 11),
      repo.setOverride('永久区', 'k2', 22),
      repo.setOverride('永久区', 'k3', 33),
      repo.setOverride('永久区', 'k4', 44)
    ])
    const parsedPrefs = JSON.parse(await readFile(repo.preferencesFile, 'utf8'))
    assert.equal(parsedPrefs.byLeague['永久区'].overrides.k1.chaosValue, 11)
    assert.equal(parsedPrefs.byLeague['永久区'].overrides.k2.chaosValue, 22)
    assert.equal(parsedPrefs.byLeague['永久区'].overrides.k3.chaosValue, 33)
    assert.equal(parsedPrefs.byLeague['永久区'].overrides.k4.chaosValue, 44)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('盲审回归 P1-1 & P1-2 & P2-1 & P2-2：菌潮灭绝映射、纯净度门禁漏洞封堵与边界加固', async () => {
  // 1. P1-1：uberblighted / 菌潮灭绝映射到 blight-ravaged
  assert.equal(normalizeBlightType('uberblighted'), 'blight-ravaged')
  assert.equal(normalizeBlightType('菌潮灭绝海滩地图'), 'blight-ravaged')
  assert.equal(normalizeBlightType('菌潮滅絕海灘地圖'), 'blight-ravaged')

  const ravagedSnap = {
    ...SAMPLE_SNAPSHOT,
    itemsByLeague: {
      S31赛季: {
        updatedAt: '2026-12-20T03:00:00.000Z',
        count: 1,
        entries: [{
          key: 'map:blight-ravaged:海滩地图:t16',
          kind: 'map',
          category: 'map',
          name: '海滩地图',
          baseType: '海滩地图',
          mapTier: 16,
          blightType: 'blight-ravaged',
          chaos: 88,
          divine: 0.22,
          reporters: 4,
          samples: 20,
          confidence: 'high',
          lowConfidence: false
        }]
      }
    }
  }
  const ravagedCatalog = buildCnPriceCatalogFromSnapshot(ravagedSnap, { league: 'S31赛季' })
  const matchedRavaged = matchSingleItem({
    name: '',
    baseType: '菌潮灭绝海滩地图',
    typeLine: '菌潮灭绝海滩地图',
    frameType: 0,
    properties: [{ name: '地图阶级', values: ['16'] }]
  }, ravagedCatalog)
  assert.equal(matchedRavaged.matched, true)
  assert.equal(matchedRavaged.valuationKey, 'map:blight-ravaged:t16')
  assert.equal(matchedRavaged.entry.chaosValue, 88)

  // 2. P1-2：地图未勾选 map.tier 或存在不等 max 时严禁回退 model.item.mapTier
  const mapModel = {
    item: { rarity: '普通', name: '', baseType: '海滩地图', mapTier: 16, blightType: 'uberblighted', unidentified: false },
    identity: { name: '', type: '海滩地图', category: 'map', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'false' },
    properties: [{ id: 'map.tier', enabled: false }],
    stats: []
  }
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: mapModel,
    effectiveQuery: { query: { status: { option: 'available' }, filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null, '常规地图未勾选 map.tier 不得回退 model.item.mapTier')

  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...mapModel, properties: [{ id: 'map.tier', enabled: true }] },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { map_filters: { filters: { map_tier: { min: 14, max: 16 } } } } } },
    options: { currency: 'any', status: 'available' }
  }), null, '常规地图范围查阶级不得上报')

  const validRavagedMap = evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...mapModel, properties: [{ id: 'map.tier', enabled: true }] },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { map_filters: { filters: { map_tier: { min: 16, max: 16 } } } } } },
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(validRavagedMap?.itemKey, 'map:blight-ravaged:海滩地图:t16')

  const uniqueMapModel = {
    item: { rarity: '传奇', name: '神秘之殿', baseType: '海滩地图', mapTier: 16, unidentified: false },
    identity: { name: '神秘之殿', type: '海滩地图', category: 'map', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'false' },
    properties: [{ id: 'map.tier', enabled: false }],
    stats: []
  }
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: uniqueMapModel,
    effectiveQuery: { query: { status: { option: 'available' }, filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null, '传奇地图未勾选 map.tier 不得回退 model.item.mapTier')

  // 3. P1-2：技能宝石 corrupted='any' 严禁错标 c0；quality.min='' 不得被误转为 0
  const gemBase = {
    item: { rarity: '宝石', name: '启蒙(辅)', baseType: '启蒙(辅)', gemLevel: 20, quality: 20, unidentified: false },
    identity: { name: '', type: '启蒙(辅)', category: 'gem.supportgem', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    properties: [{ id: 'misc.gemLevel', enabled: true }, { id: 'misc.quality', enabled: true }],
    stats: []
  }
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...gemBase, stateFilters: { corrupted: 'any' } },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { misc_filters: { filters: { gem_level: { min: 20 }, quality: { min: 20 } } } } } },
    options: { currency: 'any', status: 'available' }
  }), null, '宝石 corrupted=any 时严禁混报为 c0')

  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...gemBase, stateFilters: { corrupted: 'false' } },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { misc_filters: { filters: { gem_level: { min: 20 }, quality: { min: '' } } } } } },
    options: { currency: 'any', status: 'available' }
  }), null, '20 品质宝石 quality.min 为空字符串时不得误转为 0')

  const cleanGem = evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...gemBase, stateFilters: { corrupted: 'false' } },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { misc_filters: { filters: { gem_level: { min: 20 }, quality: { min: 20 }, corrupted: { option: 'false' } } } } } },
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(cleanGem?.itemKey, 'gem:启蒙(辅):lv20:q20:c0')

  // 4. P2-1：大小写不敏感剔除本人、20% 无汇率 D 单拦截、effectiveQuery status=any / uniquefoil / 4L 拦截
  const caseEntries = [
    makeListing('c1', 'myaccount', 'C1', 100, 'chaos'),
    makeListing('c2', 'SellerA', 'CA', 150, 'chaos'),
    makeListing('c3', 'SellerB', 'CB', 160, 'chaos')
  ]
  assert.equal(computeObservationPriceStats(caseEntries, { accountName: 'MyAccount', league: 'S31赛季' }), null, '大小写不敏感剔除本人后仅剩 2 卖家应返回 null')

  const mixed20PctDivine = [
    makeListing('x1', 'S1', 'C1', 10, 'chaos'),
    makeListing('x2', 'S2', 'C2', 11, 'chaos'),
    makeListing('x3', 'S3', 'C3', 12, 'chaos'),
    makeListing('x4', 'S4', 'C4', 13, 'chaos'),
    makeListing('x5', 'S5', 'C5', 5, 'divine') // 1 / 5 = 20%
  ]
  assert.equal(computeObservationPriceStats(mixed20PctDivine, { league: '永久区', dcRate: null }), null, '无汇率跳过 D 单占比达到 20% 应拒绝返回 null')

  const uniqueModel = {
    item: { rarity: '传奇', name: '猎首', baseType: '皮革腰带', unidentified: false },
    identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'false' },
    properties: [],
    stats: []
  }
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: uniqueModel,
    effectiveQuery: { query: { status: { option: 'any' }, filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null, 'effectiveQuery status=any 必须拦截')

  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: uniqueModel,
    effectiveQuery: { query: { status: { option: 'available' }, filters: { type_filters: { filters: { rarity: { option: 'uniquefoil' } } } } } },
    options: { currency: 'any', status: 'available' }
  }), null, 'effectiveQuery rarity=uniquefoil 必须拦截')

  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn', league: 'S31赛季',
    model: { ...uniqueModel, properties: [{ id: 'socket.links', enabled: true }] },
    effectiveQuery: { query: { status: { option: 'available' }, filters: { socket_filters: { filters: { links: { min: 4 } } } } } },
    options: { currency: 'any', status: 'available' }
  }), null, 'socket.links 启用但 min=4 时不得归入 0l 上报')

  // 5. P2-2：currency.scope 非 current_challenge 时跳过挑战通货；mapTracker 空赛季回退 getLeagues()[0]
  const badScopeCatalog = buildCnPriceCatalogFromSnapshot({
    ...SAMPLE_SNAPSHOT,
    currency: { ...SAMPLE_SNAPSHOT.currency, scope: 'standard_archive' }
  }, { league: 'S31赛季' })
  assert.equal(badScopeCatalog.chaosPerDivine, 0)
  assert.equal(badScopeCatalog.indexes.exactByName['神圣石'], undefined)

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-p22-'))
  try {
    const provider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: path.join(tmpDir, 'price-cache'),
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: new Headers({ etag: '"e-p22"' }),
        json: async () => SAMPLE_SNAPSHOT
      })
    })
    const mtAdapter = createMapTrackerPriceAdapter({
      server: getServer('cn'),
      priceProvider: provider,
      getLeagues: () => [{ id: '永久区', name: '永久区' }]
    })
    const status = await mtAdapter.refreshPrices({ league: '', force: true })
    assert.equal(status.league, '永久区', '空赛季应回退 getLeagues()[0]')
    assert.equal(status.chaosPerDivine, 0, '回退到永久区后必须隔离挑战赛季通货汇率')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('审查回归：国服 PriceCheckService.currentDcRate 严守赛季匹配 & 仓库资产永久区回退本服采样 D:C', () => {
  const pcService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
    client: { origin: 'https://poe.game.qq.com', server: { id: 'cn' }, clearCache: () => {} },
    catalog: { stats: [], items: [], staticItems: [] },
    catalogStatus: {}
  })
  pcService.dcRate = { value: 395, source: 'cn-price-db', league: 'S31赛季', updatedAt: new Date().toISOString() }
  assert.equal(pcService.currentDcRate('S31赛季').value, 395)
  assert.equal(pcService.currentDcRate('活动赛季').value, null, '国服不同赛季不可串用另一赛季的 this.dcRate 兜底')

  const stashSvc = new StashValuationService({
    server: getServer('cn'),
    auth: { getStatus: () => ({ authenticated: true, accountName: 'CnExile' }) },
    stashClient: { getCachedTabs: () => [], clearCache: () => {} },
    priceProvider: {},
    repository: {},
    priceCheckService: {
      currentDcRate: (league) => {
        if (league === '永久区') return { value: 410, source: 'trade-sample', league }
        if (league === 'S31赛季（专家）') return { value: 395, source: 'cn-price-db', league }
        return null
      }
    }
  })
  assert.equal(stashSvc.resolveEffectiveChaosPerDivine('永久区', 0), 410, '国服永久区应回退本服 trade-sample 汇率')
  assert.equal(stashSvc.resolveEffectiveChaosPerDivine('S31赛季（专家）', 0), 0, '国服专家区不可采信 cn-price-db 汇率')
  assert.equal(stashSvc.resolveEffectiveChaosPerDivine('S31赛季', 395), 395)
})

test('[Spec-P1-13] 并发冷启动读盘单飞串行化 & 系统时钟回拨（age < 0）不锁死缓存与冷却', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cn-p1-13-'))
  try {
    // 1. CnPriceDbProvider: 并发冷启动 ensureDiskLoaded 共享单飞读盘，绝不返回空缓存；时钟回拨穿透缓存与冷却
    const cnCacheDir = path.join(tmpDir, 'cn-cache')
    let cnNow = Date.parse('2026-12-20T04:00:00.000Z')
    const seedProvider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: cnCacheDir,
      now: () => cnNow,
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: new Headers({ etag: '"e-seed"' }),
        json: async () => SAMPLE_SNAPSHOT
      })
    })
    await seedProvider.fetchSnapshot({ force: true })

    let cnFetchCount = 0
    const coldProvider = new CnPriceDbProvider({
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: cnCacheDir,
      now: () => cnNow,
      fetchImpl: async () => {
        cnFetchCount += 1
        return {
          status: 200,
          ok: true,
          headers: new Headers({ etag: '"e-fresh"' }),
          json: async () => SAMPLE_SNAPSHOT
        }
      }
    })
    const [r1, r2, r3] = await Promise.all([
      coldProvider.loadCachedCatalog('S31赛季'),
      coldProvider.loadCachedCatalog('S31赛季'),
      coldProvider.ensureDiskLoaded()
    ])
    assert.ok(r1 && r1.chaosPerDivine === 395, '并发冷启动第一个调用方必须等到磁盘缓存读完')
    assert.ok(r2 && r2.chaosPerDivine === 395, '并发冷启动第二个调用方不得因提前置位读到 null')
    assert.ok(r3?.snapshot, '并发 ensureDiskLoaded 必须共享单飞结果')

    // 时钟回拨（now < fetchedAt -> age < 0）时，普通与强制刷新均不可被旧缓存锁死
    cnNow -= 3_600_000
    const rolledRes = await coldProvider.fetchSnapshot({ force: true })
    assert.equal(cnFetchCount, 1, '时钟回拨后 force 刷新必须穿透冷却重新请求')
    assert.equal(rolledRes.fromCache, false)

    // 2. InternationalDcRateService: 并发冷启动 ensureLoaded 单飞 & 时钟回拨不锁死
    const dcFile = path.join(tmpDir, 'intl-dc-cache.json')
    let dcNow = Date.parse('2026-12-20T04:00:00.000Z')
    await writeFile(dcFile, JSON.stringify({
      leagues: { items: [{ id: 'Settlers', name: 'Settlers' }], fetchedAt: dcNow },
      rates: { Settlers: { rawChaosPerDivine: 165, fetchedAt: dcNow } }
    }), 'utf8')
    let dcFetchCalls = 0
    const dcService = new InternationalDcRateService({
      server: getServer('international'),
      cacheFile: dcFile,
      now: () => dcNow,
      fetchImpl: async (url) => {
        dcFetchCalls += 1
        if (url.includes('leagues') || url.includes('index-state')) {
          return { ok: true, status: 200, json: async () => [{ id: 'Settlers', text: 'Settlers' }] }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ lines: [{ currencyTypeName: 'Divine Orb', chaosEquivalent: 170 }] })
        }
      }
    })
    const [d1, d2] = await Promise.all([
      dcService.fetchRate({ league: 'Settlers' }),
      dcService.fetchRate({ league: 'Settlers' })
    ])
    assert.equal(d1.chaosPerDivine, 165)
    assert.equal(d2.chaosPerDivine, 165)
    assert.equal(dcFetchCalls, 0, '并发冷启动命中本地磁盘缓存，无需多余网络请求')

    dcNow -= 3_600_000
    const dcAfterRollback = await dcService.fetchRate({ league: 'Settlers', force: true })
    assert.ok(dcFetchCalls >= 1, '时钟回拨后国际服 D/C 汇率必须穿透缓存与冷却')
    assert.equal(dcAfterRollback.chaosPerDivine, 170)

    // 3. ValuableBasesNinjaClient: 并发冷启动 ensureLeaguesLoaded & 时钟回拨不产生异常大冷却倒计时
    const vbCacheDir = path.join(tmpDir, 'vb-ninja')
    let vbNow = Date.parse('2026-12-20T04:00:00.000Z')
    const seedNinja = new ValuableBasesNinjaClient({ cacheDir: vbCacheDir, now: () => vbNow })
    seedNinja.leaguesCache = { items: [{ id: 'Settlers', name: 'Settlers' }], fetchedAt: vbNow }
    await seedNinja.persistLeagues()
    await seedNinja.saveCachedSnapshot('Settlers', {
      version: 1,
      league: 'Settlers',
      fetchedAt: vbNow,
      updatedAt: new Date(vbNow).toISOString(),
      chaosPerDivine: 160,
      currencyRates: { chaosPerDivine: 160, alterationChaos: 0.2, augmentationChaos: 0.05 },
      items: []
    })

    let vbFetchCalls = 0
    const coldNinja = new ValuableBasesNinjaClient({
      cacheDir: vbCacheDir,
      now: () => vbNow,
      fetchImpl: async (url) => {
        vbFetchCalls += 1
        if (url.includes('index-state') || url.includes('leagues')) {
          return { ok: true, status: 200, json: async () => ({ economyLeagues: [{ name: 'Settlers', url: 'settlers' }] }) }
        }
        return { ok: true, status: 200, json: async () => ({ lines: [], items: [] }) }
      }
    })
    const [l1, l2] = await Promise.all([
      coldNinja.listLeagues(),
      coldNinja.listLeagues()
    ])
    assert.equal(l1[0]?.id, 'Settlers')
    assert.equal(l2[0]?.id, 'Settlers')
    assert.equal(vbFetchCalls, 0)

    vbNow -= 86_400_000
    const snapAfterRollback = await coldNinja.fetchSnapshot({ league: 'Settlers', force: true })
    assert.ok(vbFetchCalls >= 1, '时钟回拨后 poe.ninja 快照必须重新拉取而非被负 age 锁死')
    assert.equal(snapAfterRollback.cooldownRemainingSec || 0, 0)

    // 4. PoeNinjaPriceProvider (stashValuation): 时钟回拨使 catalog 与 pairQuotes 缓存失效
    const stashCacheDir = path.join(tmpDir, 'stash-ninja')
    let stashNow = Date.parse('2026-12-20T04:00:00.000Z')
    let stashFetchCalls = 0
    const stashProvider = new PoeNinjaPriceProvider({
      cacheDir: stashCacheDir,
      now: () => stashNow,
      fetchImpl: async () => {
        stashFetchCalls += 1
        return { ok: true, status: 200, json: async () => ({ core: { rates: { divine: 1 / 160 } }, lines: [], items: [] }) }
      }
    })
    await stashProvider.saveCachedCatalog('Settlers', {
      version: 1,
      league: 'Settlers',
      fetchedAt: stashNow,
      chaosPerDivine: 160,
      indexes: { exactByName: {} }
    })
    await stashProvider.saveCachedPairQuotes('Settlers', {
      'exact:divine': { fetchedAt: stashNow, detailsId: 'divine', exchangeType: 'Currency', chaos: { value: 160 }, divine: null }
    })
    stashNow -= 3_600_000
    const rolledPairs = await stashProvider.loadCachedPairQuotes('Settlers')
    assert.deepEqual(rolledPairs, {}, '时钟回拨后双价缓存条目必须判定过期')
    await stashProvider.fetchLeaguePrices({ league: 'Settlers', force: true })
    assert.ok(stashFetchCalls > 0, '时钟回拨后 stashValuation 价格库必须穿透冷却重新拉取')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('国服季价按目标、补丁与后台 revision 隔离，缺价补源和回退不命中旧汇率', async t => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'cn-season-price-'))
  t.after(() => rm(cacheDir, { recursive: true, force: true }))
  const old = { server: 'cn', leagueId: '旧区', patch: '3.30', revision: '1' }
  const next = { server: 'cn', leagueId: '新区', patch: '3.31', revision: '2' }
  const body = (season, rate, count = 105) => ({ schemaVersion: 1, season, currency: {
    scope: 'current_challenge', divineChaosRate: rate,
    items: Array.from({ length: count }, (_, i) => ({ name: i ? '通货' + i : '神圣石', chaos: rate }))
  } })
  let payload = body(undefined, 200)
  let clock = 10000
  const seen = []
  const create = season => new CnPriceDbProvider({ cacheDir, season, now: () => clock,
    fetchImpl: async (_, { headers }) => {
      seen.push(headers['If-None-Match'])
      if (!payload) throw new Error('offline')
      return new Response(JSON.stringify(payload), { headers: { etag: '"' + seen.length + '"' } })
    } })
  const provider = create(null)
  const rate = async (api, league) => (await api.fetchCurrencySummary({ league, force: true })).divineChaosRate
  assert.equal(await rate(provider, '旧区'), 200)
  clock += 1000000
  payload = body(next, null, 0)
  assert.equal(await rate(provider, '新区'), 0)
  assert.equal(seen.at(-1), undefined)
  assert.equal(provider.getCachedCatalogSync('旧区'), null)
  payload = body(next, 300)
  assert.equal((await provider.fetchLeaguePrices({ league: '新区' })).chaosPerDivine, 300)
  payload = body(next, 4, 1)
  assert.equal(await rate(provider, '新区'), 300)
  assert.equal(seen.at(-1), '"3"')
  assert.equal((await create(null).loadCachedCatalog('旧区')), null)
  const scoped = create(next)
  assert.equal(await scoped.loadCachedCatalog('新区'), null)
  for (const season of [undefined, old, { ...next, server: 'international' }, { ...next, patch: '3.30' }]) {
    payload = body(season, 200)
    assert.equal(await rate(scoped, '新区'), 0)
    assert.equal(seen.at(-1), undefined)
  }
  payload = body(next, 400)
  assert.equal(await rate(scoped, '新区'), 400)
  payload = null
  assert.equal(await rate(create(next), '新区'), 400)
  await assert.rejects(rate(create(old), '旧区'), /offline/)
  payload = body(next, null, 0)
  assert.equal(await rate(scoped, '新区'), 0)
  payload = body(next, 400)
  assert.equal(await rate(scoped, '新区'), 400)
  payload = body({ ...next, revision: '3' }, null, 0)
  assert.equal(await rate(scoped, '新区'), 0)
  payload = body(undefined, 200)
  assert.equal(await rate(provider, '新区'), 0)
  assert.equal(await rate(create(null), '新区'), 0)
  assert.equal(scoped.getCachedCurrencySummarySync('新区'), null)
})

test('观测门禁放开 3.30 无阶级梦魇地图与无阶级传奇地图，更新简体高方差暗金译名并兼容 crowdsourcedByKeyByLeague', () => {
  // 1. 3.30 无阶级梦魇地图（T17）不带 map.tier 合法通过上报门禁
  const nightmareMapModel = {
    item: { rarity: '普通', name: '', baseType: '梦魇地图', mapTier: null, unidentified: false },
    identity: { name: '', type: '梦魇地图', category: 'map', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'false' },
    properties: [],
    stats: []
  }
  const nightmareCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: nightmareMapModel,
    effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
    options: { currency: 'chaos_divine', status: 'available' }
  })
  assert.equal(nightmareCandidate?.kind, 'map')
  assert.equal(nightmareCandidate?.mapTier, null)
  assert.equal(nightmareCandidate?.itemKey, 'map:normal:梦魇地图:t0')

  // 2. 3.30 无阶级传奇地图（脑层）不带 map.tier 合法通过上报门禁
  const cortexModel = {
    item: { rarity: '传奇', name: '脑层', baseType: '脑层', mapTier: null, unidentified: false },
    identity: { name: '脑层', type: '脑层', category: 'map', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'false' },
    properties: [],
    stats: []
  }
  const cortexCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: cortexModel,
    effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
    options: { currency: 'chaos_divine', status: 'available' }
  })
  assert.equal(cortexCandidate?.kind, 'unique_map')
  assert.equal(cortexCandidate?.mapTier, null)
  assert.equal(cortexCandidate?.itemKey, 'unique_map:脑层::t0')

  // 3. 现行国服简体官方盲盒译名全部标记为高方差（low_confidence: true）
  for (const cnName of [
    '守望之眼',
    '禁断之火',
    '禁断之肉',
    '无所遁形',
    '崇高愿景',
    '命运的拘束',
    '意义的光辉',
    '再造恶意',
    '禁断的军帽',
    '君主之肤'
  ]) {
    assert.equal(HIGH_VARIANCE_UNIQUE_NAMES.has(cnName), true, `HIGH_VARIANCE_UNIQUE_NAMES 应包含 ${cnName}`)
    assert.equal(isHighVarianceUnique(cnName, '三相珠宝'), true, `isHighVarianceUnique 应命中 ${cnName}`)
  }

  // 4. buildCnPriceCatalogFromSnapshot 解析 crowdsourcedByKeyByLeague，且盲盒不污染普通 uniques 索引
  const catalogWithCrowd = buildCnPriceCatalogFromSnapshot({
    ...SAMPLE_SNAPSHOT,
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'unid:sublime-vision': {
          itemKey: 'unid:sublime-vision',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '崇高愿景',
          nameEn: 'Sublime Vision',
          chaosValue: 18500,
          divineValue: 46.8,
          sellerCount: 6,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-20T02:55:00.000Z'
        }
      }
    }
  }, { league: 'S31赛季' })
  assert.equal(catalogWithCrowd.crowdsourcedByKey['unid:sublime-vision']?.chaosValue, 18500)
  assert.equal(catalogWithCrowd.indexes.uniques['崇高愿景'], undefined, '未鉴定盲盒不得混入普通 uniques 索引')
})

test('全量非定制化标准品众包口径对齐：15 分类白名单、野兽新旧键兼容、标准耗材放行与高方差/定制品严拦', async () => {
  // 1. 15 大标准业务分类 + 兜底 other 严格对齐反馈后台 026 迁移
  const expected15Categories = [
    'currency', 'fragment', 'invitation', 'scarab', 'divination',
    'essence', 'fossil', 'oil', 'catalyst', 'delirium',
    'seasonal', 'unique', 'gem', 'map', 'beast', 'other'
  ]
  for (const cat of expected15Categories) {
    assert.equal(ALLOWED_CATEGORIES.has(cat), true, `ALLOWED_CATEGORIES 应包含 ${cat}`)
  }
  assert.equal(ALLOWED_CATEGORIES.size, expected15Categories.length)

  // 2. stashValuation/valuator.js 产出的 essence/fossil/oil/catalyst/delirium 不再被 observationReporter 静默降级为 other
  const emptyCatalog = buildCnPriceCatalogFromSnapshot({ ...SAMPLE_SNAPSHOT, currency: { scope: 'current_challenge', items: [] }, itemsByLeague: {} }, { league: 'S31赛季' })
  const stashSubtypeSamples = [
    { baseType: '贪婪之破空精华', expectedCategory: 'essence' },
    { baseType: '原始化石', expectedCategory: 'fossil' },
    { baseType: '金色圣油', expectedCategory: 'oil' },
    { baseType: '肥沃催化剂', expectedCategory: 'catalyst' },
    { baseType: '精密的雾魇宝珠', expectedCategory: 'delirium' }
  ]
  const postedBatches = []
  const reporter = new CnPriceObservationReporter({
    cloudClient: {
      request: async (_pathname, { body }) => {
        postedBatches.push(body)
        return { ok: true }
      }
    },
    runtimeMode: 'packaged',
    appVersion: '2.6.4',
    debounceMs: 60_000
  })
  const sampleListings = [
    makeListing('s1', 'SellerOne', 'C1', 15, 'chaos'),
    makeListing('s2', 'SellerTwo', 'C2', 16, 'chaos'),
    makeListing('s3', 'SellerThree', 'C3', 17, 'chaos')
  ]
  for (const { baseType, expectedCategory } of stashSubtypeSamples) {
    const matched = matchSingleItem({
      name: '',
      baseType,
      typeLine: baseType,
      frameType: 5,
      identified: true,
      properties: []
    }, emptyCatalog)
    assert.equal(matched.category, expectedCategory)
    assert.equal(matched.marketQuery?.category, expectedCategory)
    assert.equal(
      buildStandardItemKey({ kind: 'exact', category: matched.marketQuery.category, name: baseType }),
      `exact:${expectedCategory}:${baseType}`
    )
    assert.equal(reporter.recordDirectObservation({
      serverMode: 'cn',
      league: 'S31赛季',
      queryId: `q-${expectedCategory}`,
      candidate: {
        kind: matched.marketQuery.kind,
        category: matched.marketQuery.category,
        name: baseType,
        baseType
      },
      rawEntries: sampleListings,
      total: 10
    }), true)
  }

  // 直接上报通道同样严格拦截已鉴定高方差暗金
  assert.equal(reporter.recordDirectObservation({
    serverMode: 'cn',
    league: 'S31赛季',
    queryId: 'q-high-var-direct',
    candidate: { kind: 'unique', category: 'unique', name: '守望之眼', baseType: '三相珠宝', links: 0 },
    rawEntries: sampleListings,
    total: 10
  }), false, 'recordDirectObservation 严禁上报已鉴定守望之眼')

  await reporter.flush()
  reporter.stop()
  assert.equal(postedBatches.length, 1)
  const reportedByName = new Map(postedBatches[0].observations.map((obs) => [obs.name, obs]))
  for (const { baseType, expectedCategory } of stashSubtypeSamples) {
    const obs = reportedByName.get(baseType)
    assert.ok(obs, `应上报 ${baseType}`)
    assert.equal(obs.category, expectedCategory, `${baseType} 不得降级为 other`)
    assert.equal(obs.item_key, `exact:${expectedCategory}:${baseType}`)
  }

  // 3. monster.beast 准确归类为 beast（不再误归入 invitation），且 cnPriceDbProvider 兼容读取派单键/新键/旧键
  const beastModel = {
    item: { rarity: '传奇', name: '黑羽之莫丽根', baseType: '黑羽之莫丽根', unidentified: false },
    identity: { name: '', type: '黑羽之莫丽根', category: 'monster.beast', nameEnabled: true },
    facts: { identified: true, corrupted: false },
    stateFilters: { corrupted: 'any' },
    properties: [],
    stats: []
  }
  const beastCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: beastModel,
    effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
    options: { currency: 'chaos_divine', status: 'available' }
  })
  assert.equal(beastCandidate?.kind, 'exact')
  assert.equal(beastCandidate?.category, 'beast')
  assert.equal(beastCandidate?.itemKey, 'exact:beast:黑羽之莫丽根')
  assert.equal(mapCnCurrencyCategory('封印野兽', '黑羽之莫丽根', 'Black Mórrigan'), 'beast')

  // buildCnPriceCatalogFromSnapshot 同时兼容派单键 beast:<slug>、新键 exact:beast:<名> 与旧键 exact:invitation:<名>
  const beastCompatCatalog = buildCnPriceCatalogFromSnapshot({
    ...SAMPLE_SNAPSHOT,
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'beast:Black_Mórrigan': {
          itemKey: 'beast:Black_Mórrigan',
          kind: 'beast',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 360,
          divineValue: 0.91,
          sellerCount: 14,
          reporterCount: 4,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:00:00Z'
        }
      }
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [
          // 故意将旧键排在新键前面，验证新键 exact:beast:* 优先于旧键 exact:invitation:*
          {
            key: 'exact:invitation:荒野母兽',
            kind: 'exact',
            category: 'invitation',
            name: '荒野母兽',
            baseType: '荒野母兽',
            chaos: 150,
            samples: 10,
            reporters: 3
          },
          {
            key: 'exact:beast:荒野母兽',
            kind: 'exact',
            category: 'beast',
            name: '荒野母兽',
            baseType: '荒野母兽',
            chaos: 210,
            samples: 12,
            reporters: 4
          },
          // 仅有旧键时仍平滑兼容可读
          {
            key: 'exact:invitation:深海鸣蛙',
            kind: 'exact',
            category: 'invitation',
            name: '深海鸣蛙',
            baseType: '深海鸣蛙',
            chaos: 125,
            samples: 8,
            reporters: 3
          }
        ]
      }
    }
  }, { league: 'S31赛季' })
  assert.equal(beastCompatCatalog.indexes.exactByName['黑羽之莫丽根']?.chaosValue, 360)
  assert.equal(beastCompatCatalog.indexes.exactByName['黑羽之莫丽根']?.category, 'beast')
  assert.equal(beastCompatCatalog.indexes.exactByName['black mórrigan']?.chaosValue, 360)
  assert.equal(beastCompatCatalog.indexes.exactByName['荒野母兽']?.chaosValue, 210, '新键 exact:beast:* 应优先于旧键 exact:invitation:*')
  assert.equal(beastCompatCatalog.indexes.exactByName['荒野母兽']?.category, 'beast')
  assert.equal(beastCompatCatalog.indexes.exactByName['深海鸣蛙']?.chaosValue, 125, '仅存在旧键 exact:invitation:* 时应平滑兼容读取')

  // 4. 放开被误拦的非定制化标准品被动上报 & 细分类别准确映射
  const makeExactModel = (category, type, extra = {}) => ({
    item: { rarity: extra.rarity || '普通', name: '', baseType: type, unidentified: false },
    identity: { name: '', type, category, nameEnabled: true, discriminator: extra.discriminator || '' },
    facts: { identified: true, corrupted: false, ...(extra.facts || {}) },
    stateFilters: { corrupted: 'any', ...(extra.stateFilters || {}) },
    properties: extra.properties || [],
    stats: extra.stats || [],
    mercenarySkillGroups: extra.mercenarySkillGroups || []
  })

  const allowedExactCases = [
    { officialCategory: 'currency.incubator', type: '占卜师的孕育石', expectedCategory: 'seasonal' },
    { officialCategory: 'currency.resonator', type: '威能混乱共振器', expectedCategory: 'fossil' },
    { officialCategory: 'currency.piece', type: '先驱者之剑第一块碎片', expectedCategory: 'currency' },
    { officialCategory: 'memoryline', type: '基拉克的回忆：幸存者的愧疚', expectedCategory: 'seasonal' },
    { officialCategory: 'corpse', type: '完美海军军官', expectedCategory: 'seasonal' },
    { officialCategory: 'wombgift', type: '丰裕孕育赠礼', expectedCategory: 'seasonal' },
    { officialCategory: 'currency.fossil', type: '原始化石', expectedCategory: 'fossil' },
    { officialCategory: 'essence', type: '尖啸恐惧精华', expectedCategory: 'essence' },
    { officialCategory: 'fossil', type: '原始化石', expectedCategory: 'fossil' },
    { officialCategory: 'oil', type: '金色圣油', expectedCategory: 'oil' },
    { officialCategory: 'catalyst', type: '肥沃催化剂', expectedCategory: 'catalyst' },
    { officialCategory: 'delirium', type: '精密的雾魇宝珠', expectedCategory: 'delirium' },
    // Item Class 为 Stackable Currency（officialCategory === 'currency'）时按名称精准细分
    { officialCategory: 'currency', type: '贪婪之破空精华', expectedCategory: 'essence' },
    { officialCategory: 'currency', type: '原始化石', expectedCategory: 'fossil' },
    { officialCategory: 'currency', type: '金色圣油', expectedCategory: 'oil' },
    { officialCategory: 'currency', type: '肥沃催化剂', expectedCategory: 'catalyst' },
    { officialCategory: 'currency', type: '精密的雾魇宝珠', expectedCategory: 'delirium' },
    { officialCategory: 'currency', type: '魔镜碎片', expectedCategory: 'currency' }
  ]
  for (const tc of allowedExactCases) {
    assert.equal(mapExactOfficialCategory(tc.officialCategory, tc.type), tc.expectedCategory)
    const candidate = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model: makeExactModel(tc.officialCategory, tc.type, { rarity: '通货' }),
      effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
      options: { currency: 'any', status: 'available' }
    })
    assert.ok(candidate, `${tc.officialCategory} (${tc.type}) 应被放行`)
    assert.equal(candidate.kind, 'exact')
    assert.equal(candidate.category, tc.expectedCategory)
    assert.equal(candidate.itemKey, `exact:${tc.expectedCategory}:${tc.type.toLowerCase()}`)
  }

  // 5. 已鉴定高方差随机词缀暗金严格拒绝被动上报（含现行简体/英文/永恒珠宝/星团暗金）
  const rejectedHighVarianceUniques = [
    { name: '守望之眼', baseType: '三相珠宝', category: 'jewel' },
    { name: "Watcher's Eye", baseType: 'Prismatic Jewel', category: 'jewel' },
    { name: '禁断之火', baseType: '赤红珠宝', category: 'jewel' },
    { name: '禁断之肉', baseType: '钴蓝珠宝', category: 'jewel' },
    { name: '希望之线', baseType: '赤红珠宝', category: 'jewel' },
    { name: '无所遁形', baseType: '翠绿珠宝', category: 'jewel' },
    { name: '崇高愿景', baseType: '三相珠宝', category: 'jewel' },
    { name: '命运的拘束', baseType: '三相珠宝', category: 'jewel' },
    { name: '意义的光辉', baseType: '三相珠宝', category: 'jewel' },
    { name: '再造恶意', baseType: '聚合之凝珠宝', category: 'jewel' },
    { name: '禁断的军帽', baseType: '强化巨盔', category: 'armour.helmet' },
    { name: '君主之肤', baseType: '简易之袍', category: 'armour.chest' },
    { name: '光彩夺目', baseType: '永恒珠宝', category: 'jewel' },
    { name: '残酷的约束', baseType: '永恒珠宝', category: 'jewel' },
    { name: '英勇悲剧', baseType: '永恒珠宝', category: 'jewel' },
    { name: '妄想症', baseType: '中型星团珠宝', category: 'jewel.cluster' },
    { name: '天神之音', baseType: '大型星团珠宝', category: 'jewel.cluster' },
    { name: '先祖之声', baseType: '大型星团珠宝', category: 'jewel.cluster' },
    { name: '巨光谱', baseType: '赤红珠宝', category: 'jewel' },
    { name: '聚光之石', baseType: '赤红珠宝', category: 'jewel' },
    { name: '恐惧之平衡', baseType: '钴蓝珠宝', category: 'jewel' }
  ]
  for (const item of rejectedHighVarianceUniques) {
    assert.equal(isHighVarianceUnique(item.name, item.baseType), true, `isHighVarianceUnique 应命中 ${item.name}`)
    const res = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model: {
        item: { rarity: '传奇', name: item.name, baseType: item.baseType, links: 0, unidentified: false, corrupted: false },
        identity: { name: item.name, type: item.baseType, category: item.category, nameEnabled: true },
        facts: { identified: true, corrupted: false },
        stateFilters: { corrupted: 'false' },
        properties: [],
        stats: []
      },
      effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
      options: { currency: 'any', status: 'available' }
    })
    assert.equal(res, null, `已鉴定高方差暗金 ${item.name} 必须严格拦截`)
  }

  // 6. 定制化物品与异常态严格拦截
  const rejectedCustomizedCases = [
    { label: '稀有黄装', model: makeExactModel('armour.chest', '瓦尔法衣', { rarity: '稀有' }) },
    { label: '魔法蓝装', model: makeExactModel('accessory.ring', '双玉戒指', { rarity: '魔法' }) },
    { label: '白底星团珠宝', model: makeExactModel('jewel.cluster', '大型星团珠宝', { rarity: '普通' }) },
    { label: '先祖日志', model: makeExactModel('logbook', '先祖秘藏日志') },
    { label: '海图', model: makeExactModel('chart', '异界海图') },
    { label: '佣兵凭证', model: makeExactModel('map.fragment', '佣兵凭证', { discriminator: 'mercenary_warrant' }) },
    { label: '内脏', model: makeExactModel('viscera', '魔物内脏') },
    { label: '盗贼装备', model: makeExactModel('heistequipment.heistweapon', '箭头') },
    { label: '盗贼蓝图', model: makeExactModel('heistmission.blueprint', '蓝图：地下仓库') },
    { label: '盗贼契约', model: makeExactModel('heistmission.contract', '契约：地下仓库') },
    { label: '禁域圣物', model: makeExactModel('sanctum.relic', '圣坛遗物') },
    { label: '禁域典籍', model: makeExactModel('sanctum.research', '禁域典籍') },
    { label: '雕像', model: makeExactModel('idol', '小型雕像') },
    { label: '移植物', model: makeExactModel('graft', '扭曲移植物') },
    {
      label: '工艺态暗金',
      model: {
        item: { rarity: '传奇', name: '猎首', baseType: '皮革腰带', unidentified: false },
        identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', nameEnabled: true },
        facts: { identified: true, corrupted: false, crafted: true },
        stateFilters: { corrupted: 'false', crafted: 'any' },
        properties: [],
        stats: []
      }
    },
    {
      label: 'facts.corrupted=true 暗金',
      model: {
        item: { rarity: '传奇', name: '猎首', baseType: '皮革腰带', unidentified: false },
        identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', nameEnabled: true },
        facts: { identified: true, corrupted: true },
        stateFilters: { corrupted: 'any' },
        properties: [],
        stats: []
      }
    },
    {
      label: '秽生暗金',
      model: {
        item: { rarity: '传奇', name: '猎首', baseType: '皮革腰带', unidentified: false },
        identity: { name: '猎首', type: '皮革腰带', category: 'accessory.belt', nameEnabled: true },
        facts: { identified: true, corrupted: false, mutated: true },
        stateFilters: { corrupted: 'false' },
        properties: [],
        stats: []
      }
    }
  ]
  for (const tc of rejectedCustomizedCases) {
    const res = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model: tc.model,
      effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
      options: { currency: 'any', status: 'available' }
    })
    assert.equal(res, null, `定制化/异常物品「${tc.label}」必须严格拦截`)
  }
})

test('盲审 P1 回归：真实国服剪贴板 parseItemInfo -> createPriceCheckModel -> observationReporter 全链路与野兽覆盖防脑裂', async () => {
  const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const sampleListings = [
    makeListing('r1', 'SellerAlpha', 'CharAlpha', 25, 'chaos'),
    makeListing('r2', 'SellerBeta', 'CharBeta', 26, 'chaos'),
    makeListing('r3', 'SellerGamma', 'CharGamma', 27, 'chaos')
  ]

  // 1) P1-1：全部先驱者传奇碎片（currency.piece）与双行传奇通货保留完整 identityName，绝不撞在共享 baseType 键上
  const harbingerPieceTexts = [
    { name: '秘法先驱者碎片I', base: '军团长剑(碎片)' },
    { name: '秘法先驱者碎片II', base: '军团长剑(碎片)' },
    { name: '秘法先驱者碎片III', base: '军团长剑(碎片)' },
    { name: '不屈先驱者I', base: '威能鸢盾(碎片)' },
    { name: '不屈先驱者II', base: '威能鸢盾(碎片)' },
    { name: '不屈先驱者III', base: '威能鸢盾(碎片)' },
    { name: '不屈先驱者IV', base: '威能鸢盾(碎片)' }
  ]
  const seenPieceKeys = new Set()
  for (const piece of harbingerPieceTexts) {
    const parsed = parseItemInfo(`物品类别: 传奇碎片
稀 有 度: 传奇
${piece.name}
${piece.base}
--------
右击此物与其他先驱碎片组合。`)
    const model = createPriceCheckModel(parsed, cnCatalog)
    assert.equal(model.identity.category, 'currency.piece')
    assert.equal(model.identity.name, piece.name)
    assert.equal(model.identity.type, piece.base)
    const effectiveQuery = buildOfficialTradeQuery(model, { status: 'available' })
    const candidate = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model,
      effectiveQuery,
      options: { currency: 'any', status: 'available' }
    })
    assert.ok(candidate, `先驱者传奇碎片 ${piece.name} 应通过标准品门禁`)
    assert.equal(candidate.kind, 'unique')
    assert.equal(candidate.category, 'unique')
    assert.equal(candidate.name, piece.name, '不得丢弃 identityName')
    assert.equal(candidate.baseType, piece.base)
    assert.equal(candidate.itemKey, `unique:${piece.name.toLowerCase()}::${piece.base.toLowerCase()}:0l`)
    assert.equal(seenPieceKeys.has(candidate.itemKey), false, `先驱者碎片键名不得碰撞: ${candidate.itemKey}`)
    seenPieceKeys.add(candidate.itemKey)
  }

  // 全量校验 catalog.json 中所有 17 件先驱者传奇碎片 + 双行传奇通货均零键名碰撞
  const allUniqueCurrencyCatalogItems = cnCatalog.items.filter((i) => i.unique && i.category === 'currency')
  assert.ok(allUniqueCurrencyCatalogItems.length >= 25, 'catalog.json 应包含全部先驱者碎片与双行传奇通货')
  const allUniqueCurrencyKeys = new Set()
  for (const entry of allUniqueCurrencyCatalogItems) {
    const itemClass = entry.baseType.includes('(碎片)') ? '传奇碎片' : '通货'
    const parsed = parseItemInfo(`物品类别: ${itemClass}\n稀 有 度: 传奇\n${entry.name}\n${entry.baseType}\n--------`)
    const model = createPriceCheckModel(parsed, cnCatalog)
    const effectiveQuery = buildOfficialTradeQuery(model, { status: 'available' })
    const candidate = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model,
      effectiveQuery,
      options: { currency: 'any', status: 'available' }
    })
    assert.ok(candidate, `${entry.name} / ${entry.baseType} 应通过上报门禁`)
    assert.equal(candidate.kind, 'unique')
    assert.equal(candidate.name, entry.name)
    assert.equal(allUniqueCurrencyKeys.has(candidate.itemKey), false, `唯一通货/碎片不得碰撞: ${candidate.itemKey}`)
    allUniqueCurrencyKeys.add(candidate.itemKey)
  }

  // 双行传奇通货以「可堆叠通货」与「通货」两种物品类别进入均不碰撞
  for (const [itemClass, name, base] of [
    ['可堆叠通货', '同化奇珍', '始源碎片'],
    ['通货', '同化奇珍', '始源碎片'],
    ['通货', '噬灭奇珍', '始源碎片'],
    ['通货', '求知', '瓦尔之相'],
    ['通货', '合作', '瓦尔之相']
  ]) {
    const parsed = parseItemInfo(`物品类别: ${itemClass}\n稀 有 度: 传奇\n${name}\n${base}\n--------\n堆叠数量: 1 / 10`)
    const model = createPriceCheckModel(parsed, cnCatalog)
    const effectiveQuery = buildOfficialTradeQuery(model, { status: 'available' })
    const candidate = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model,
      effectiveQuery,
      options: { currency: 'any', status: 'available' }
    })
    assert.equal(candidate?.kind, 'unique')
    assert.equal(candidate?.name, name)
    assert.equal(candidate?.itemKey, `unique:${name.toLowerCase()}::${base.toLowerCase()}:0l`)
  }

  // 单行传奇已捕获野兽（无 identityName）仍正确走 exact:beast:<名>
  const parsedMorrigan = parseItemInfo(`物品类别: 可堆叠通货
稀 有 度: 传奇
黑羽之莫丽根
--------
属类: 歌利亚
组别: 超自然
科目: 荒野
--------
物品等级: 83
--------
右键点击后加入你的猎魔笔记。`)
  const morriganModel = createPriceCheckModel(parsedMorrigan, cnCatalog)
  assert.equal(morriganModel.identity.category, 'monster.beast')
  assert.equal(morriganModel.identity.name, '')
  const morriganCandidate = evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: morriganModel,
    effectiveQuery: buildOfficialTradeQuery(morriganModel, { status: 'available' }),
    options: { currency: 'any', status: 'available' }
  })
  assert.equal(morriganCandidate?.kind, 'exact')
  assert.equal(morriganCandidate?.category, 'beast')
  assert.equal(morriganCandidate?.itemKey, 'exact:beast:黑羽之莫丽根')

  // 第 6 分支防御：若异常构造非传奇却携带独立 identityName 的 exact 模型，不得静默丢弃名称碰撞到 baseType
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: 'S31赛季',
    model: {
      item: { rarity: '通货', name: '秘法先驱者碎片I', baseType: '军团长剑(碎片)', unidentified: false },
      identity: { name: '秘法先驱者碎片I', type: '军团长剑(碎片)', category: 'currency.piece', nameEnabled: true },
      facts: { identified: true, corrupted: false },
      stateFilters: { corrupted: 'any' },
      properties: [],
      stats: []
    },
    effectiveQuery: { query: { status: { option: 'securable' }, filters: {} } },
    options: { currency: 'any', status: 'available' }
  }), null)

  // 2) P1-2：真实国服剪贴板「可堆叠通货」（5 类耗材 + 常规通货）与「地心探索可堆叠可插入通货」（共振器）端到端上报
  const realCnClipboardCases = [
    {
      label: '精华',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n贪婪之破空精华\n--------\n堆叠数量: 1 / 9',
      expectedCategory: 'essence',
      expectedKey: 'exact:essence:贪婪之破空精华'
    },
    {
      label: '化石',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n原始化石\n--------\n堆叠数量: 1 / 20',
      expectedCategory: 'fossil',
      expectedKey: 'exact:fossil:原始化石'
    },
    {
      label: '圣油',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n金色圣油\n--------\n堆叠数量: 1 / 10',
      expectedCategory: 'oil',
      expectedKey: 'exact:oil:金色圣油'
    },
    {
      label: '催化剂',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n肥沃催化剂\n--------\n堆叠数量: 1 / 10',
      expectedCategory: 'catalyst',
      expectedKey: 'exact:catalyst:肥沃催化剂'
    },
    {
      label: '雾魇宝珠',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n精密的雾魇宝珠\n--------\n堆叠数量: 1 / 10',
      expectedCategory: 'delirium',
      expectedKey: 'exact:delirium:精密的雾魇宝珠'
    },
    {
      label: '常规通货',
      text: '物品类别: 可堆叠通货\n稀 有 度: 通货\n混沌石\n--------\n堆叠数量: 10 / 20',
      expectedCategory: 'currency',
      expectedKey: 'exact:currency:混沌石'
    },
    {
      label: '共振器',
      text: '物品类别: 地心探索可堆叠可插入通货\n稀 有 度: 通货\n巨能混乱共振器\n--------\n堆叠数量: 1 / 10',
      expectedCategory: 'fossil',
      expectedKey: 'exact:fossil:巨能混乱共振器'
    }
  ]
  const postedPayloads = []
  const reporter = new CnPriceObservationReporter({
    cloudClient: {
      request: async (_pathname, { body }) => {
        postedPayloads.push(body)
        return { ok: true }
      }
    },
    runtimeMode: 'packaged',
    appVersion: '2.6.4',
    debounceMs: 60_000
  })

  for (const tc of realCnClipboardCases) {
    const parsed = parseItemInfo(tc.text)
    const model = createPriceCheckModel(parsed, cnCatalog)
    assert.equal(model.identity.category, '', `${tc.label} 经 createPriceCheckModel 后 identity.category 确为空字符串，走兜底识别`)
    const effectiveQuery = buildOfficialTradeQuery(model, { status: 'available' })
    const candidate = evaluateStandardObservationCandidate({
      serverMode: 'cn',
      league: 'S31赛季',
      model,
      effectiveQuery,
      options: { currency: 'any', status: 'available' }
    })
    assert.ok(candidate, `${tc.label} 真实国服剪贴板必须通过标准品上报门禁`)
    assert.equal(candidate.kind, 'exact')
    assert.equal(candidate.category, tc.expectedCategory)
    assert.equal(candidate.itemKey, tc.expectedKey)

    assert.equal(reporter.recordPriceCheck({
      serverMode: 'cn',
      league: 'S31赛季',
      queryId: `q-e2e-${tc.label}`,
      model,
      effectiveQuery,
      options: { currency: 'any', status: 'available' },
      rawEntries: sampleListings,
      total: 12
    }), true, `${tc.label} 应成功入队上报`)
  }

  await reporter.flush()
  reporter.stop()
  assert.equal(postedPayloads.length, 1)
  const wireByKey = new Map(postedPayloads[0].observations.map((obs) => [obs.item_key, obs]))
  for (const tc of realCnClipboardCases) {
    const wire = wireByKey.get(tc.expectedKey)
    assert.ok(wire, `上报载荷应包含 ${tc.expectedKey}`)
    assert.equal(wire.category, tc.expectedCategory)
    assert.equal(wire.kind, 'exact')
  }

  // 3) P1-3：crowdsourcedByKey 中的 beast:<slug> 统一覆盖 itemsByLeague 的 exact:beast:<zh>，消除 exactByName 中英文脑裂
  const splitBrainSnapshot = {
    ...SAMPLE_SNAPSHOT,
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'beast:Black_Mórrigan': {
          itemKey: 'beast:Black_Mórrigan',
          kind: 'beast',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 350,
          divineValue: 0.89,
          sellerCount: 15,
          reporterCount: 5,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T09:00:00Z'
        },
        'exact:beast:黑羽之莫丽根': {
          itemKey: 'exact:beast:黑羽之莫丽根',
          kind: 'exact',
          category: 'beast',
          nameZh: '黑羽之莫丽根',
          nameEn: 'Black Mórrigan',
          chaosValue: 320,
          sellerCount: 10,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T08:00:00Z'
        },
        'exact:beast:荒野母兽': {
          itemKey: 'exact:beast:荒野母兽',
          kind: 'exact',
          category: 'beast',
          nameZh: '荒野母兽',
          nameEn: 'Wild Bristle Matron',
          chaosValue: 215,
          sellerCount: 12,
          reporterCount: 4,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T09:00:00Z'
        },
        'beast:Craicic_Chimeral': {
          itemKey: 'beast:Craicic_Chimeral',
          kind: 'beast',
          category: 'beast',
          nameZh: '深海奇美拉',
          nameEn: 'Craicic Chimeral',
          chaosValue: 140,
          sellerCount: 11,
          reporterCount: 3,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T09:00:00Z'
        },
        // 极端防御：即使野兽名与通货重名，也不得覆盖 cn-price-db:currency
        'beast:Fake_Divine_Collision': {
          itemKey: 'beast:Fake_Divine_Collision',
          kind: 'beast',
          category: 'beast',
          nameZh: '神圣石',
          nameEn: 'Divine Orb',
          chaosValue: 9,
          sellerCount: 3,
          reporterCount: 1,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-30T09:00:00Z'
        }
      }
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [
          {
            key: 'exact:beast:黑羽之莫丽根',
            kind: 'exact',
            category: 'beast',
            name: '黑羽之莫丽根',
            baseType: '黑羽之莫丽根',
            chaos: 310,
            samples: 9,
            reporters: 3
          },
          {
            key: 'exact:beast:荒野母兽',
            kind: 'exact',
            category: 'beast',
            name: '荒野母兽',
            baseType: '荒野母兽',
            chaos: 180,
            samples: 8,
            reporters: 3
          },
          {
            key: 'exact:other:深海奇美拉',
            kind: 'exact',
            category: 'other',
            name: '深海奇美拉',
            baseType: '深海奇美拉',
            chaos: 90,
            samples: 6,
            reporters: 2
          }
        ]
      }
    }
  }
  const unifiedCatalog = buildCnPriceCatalogFromSnapshot(splitBrainSnapshot, { league: 'S31赛季' })
  const morriganDirectMatch = matchCnSnapshotBeastPrice(
    { id: 'Black_Mórrigan', cnName: '黑羽之莫丽根', enName: 'Black Mórrigan' },
    { snapshot: splitBrainSnapshot, catalog: unifiedCatalog, league: 'S31赛季' }
  )
  assert.equal(morriganDirectMatch?.chaosValue, 350)
  assert.equal(unifiedCatalog.indexes.exactByName['黑羽之莫丽根']?.chaosValue, 350, '派单键 beast:<slug> 必须覆盖 itemsByLeague 的 exact:beast:<zh>')
  assert.equal(unifiedCatalog.indexes.exactByName['black mórrigan']?.chaosValue, 350, '中英文 exactByName 必须完全一致，禁止价格脑裂')
  assert.equal(unifiedCatalog.indexes.exactByName['黑羽之莫丽根']?.detailsId, 'beast:Black_Mórrigan')
  assert.equal(unifiedCatalog.indexes.exactByName['black mórrigan']?.detailsId, 'beast:Black_Mórrigan')

  // 同为 exact:beast:* 时，crowdsourcedByKey 同样统一覆盖 itemsByLeague，避免中英文脑裂
  assert.equal(unifiedCatalog.indexes.exactByName['荒野母兽']?.chaosValue, 215)
  assert.equal(unifiedCatalog.indexes.exactByName['wild bristle matron']?.chaosValue, 215)

  // beast:<slug> 覆盖历史 exact:other:* 兜底键
  assert.equal(unifiedCatalog.indexes.exactByName['深海奇美拉']?.chaosValue, 140)
  assert.equal(unifiedCatalog.indexes.exactByName['craicic chimeral']?.chaosValue, 140)
  assert.equal(unifiedCatalog.indexes.exactByName['深海奇美拉']?.category, 'beast')

  // 严守绝不覆盖通货原则
  assert.equal(unifiedCatalog.indexes.exactByName['神圣石']?.chaosValue, 395)
  assert.equal(unifiedCatalog.indexes.exactByName['divine orb']?.chaosValue, 395)
  assert.equal(unifiedCatalog.indexes.exactByName['神圣石']?.source, 'cn-price-db:currency')
})

test('CnPriceDbProvider & buildCnPriceCatalogFromSnapshot: 解析 emptyByKeyByLeague、自动过滤过期条目与正价优先压制', async () => {
  let nowMs = Date.parse('2026-12-31T08:00:00.000Z')
  const snapshotWithEmpty = {
    ...SAMPLE_SNAPSHOT,
    crowdsourcedByKeyByLeague: {
      'S31赛季': {
        'unid:sublime-vision': {
          itemKey: 'unid:sublime-vision',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '崇高愿景',
          nameEn: 'Sublime Vision',
          chaosValue: 18500,
          divineValue: 46.8,
          sellerCount: 6,
          reporterCount: 2,
          confidence: 'crowdsourced',
          updatedAt: '2026-12-31T07:50:00.000Z'
        }
      }
    },
    emptyByKeyByLeague: {
      'S31赛季': {
        'unid:impossible-escape': {
          itemKey: 'unid:impossible-escape',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '无所遁形',
          nameEn: 'Impossible Escape',
          status: 'no_listings',
          checkedAt: '2026-12-31T07:45:00.000Z',
          expiresAt: '2026-12-31T09:45:00.000Z',
          emptyCount: 2
        },
        'unid:expired-escape': {
          itemKey: 'unid:expired-escape',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '已过期空单',
          nameEn: 'Expired Escape',
          status: 'no_listings',
          checkedAt: '2026-12-31T05:00:00.000Z',
          expiresAt: '2026-12-31T07:00:00.000Z',
          emptyCount: 1
        },
        'unid:sublime-vision': {
          itemKey: 'unid:sublime-vision',
          kind: 'unidentified_unique',
          category: 'unique',
          nameZh: '崇高愿景',
          nameEn: 'Sublime Vision',
          status: 'no_listings',
          checkedAt: '2026-12-31T07:40:00.000Z',
          expiresAt: '2026-12-31T09:40:00.000Z',
          emptyCount: 1
        }
      }
    }
  }

  const built = buildCnPriceCatalogFromSnapshot(snapshotWithEmpty, { league: 'S31赛季', nowMs })
  assert.equal(built.emptyByKey['unid:impossible-escape']?.status, 'no_listings')
  assert.equal(built.emptyByKey['unid:impossible-escape']?.emptyCount, 2)
  assert.equal(built.emptyByKey['unid:expired-escape'], undefined, '超过 expiresAt 的条目必须自动剔除')
  assert.equal(built.emptyByKey['unid:sublime-vision'], undefined, '已有有效众包价的条目不得同时作为 emptyByKey 下发')

  const provider = new CnPriceDbProvider({
    season: null,
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify(snapshotWithEmpty), {
      status: 200,
      headers: { etag: '"cn-empty-1"' }
    })
  })
  const fetchedCatalog = await provider.fetchLeaguePrices({ league: 'S31赛季', force: true })
  assert.equal(fetchedCatalog.emptyByKey['unid:impossible-escape']?.status, 'no_listings')

  // 推进时间超过 expiresAt，getCachedCatalogSync 必须实时淘汰过期空单
  nowMs = Date.parse('2026-12-31T09:50:00.000Z')
  const afterExpire = provider.getCachedCatalogSync('S31赛季')
  assert.equal(afterExpire.emptyByKey['unid:impossible-escape'], undefined)
})
