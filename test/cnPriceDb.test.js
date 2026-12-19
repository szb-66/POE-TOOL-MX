import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { getServer, featureAvailability, serverContext } from '../shared/serverMode.js'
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
  CnPriceObservationReporter,
  buildStandardItemKey,
  computeObservationPriceStats,
  evaluateStandardObservationCandidate
} from '../electron/modules/cnPriceDb/observationReporter.js'
import { matchSingleItem, valuateStashItems } from '../electron/modules/stashValuation/valuator.js'
import { StashValuationRepository } from '../electron/modules/stashValuation/repository.js'
import { StashValuationService } from '../electron/modules/stashValuation/service.js'
import { createMapTrackerPriceAdapter } from '../electron/modules/mapTracker/priceAdapter.js'
import { CraftingPriceService } from '../electron/modules/crafting/priceService.js'
import { CnDcRateService } from '../electron/modules/faustus/cnDcRate.js'
import { FaustusManager } from '../electron/modules/faustus/manager.js'
import { ValuableBasesService } from '../electron/modules/valuableBases/service.js'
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

  // 前端展示优先级同样屏蔽永久区 cn-price-db
  const permDisplay = resolveDisplayDcRate({
    statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
    league: '永久区',
    manualDcRate: 520,
    manualDcRateOverride: false
  })
  assert.equal(permDisplay.source, 'manual')
  assert.equal(permDisplay.value, 520)

  const challengeDisplay = resolveDisplayDcRate({
    statusDcRate: { value: 395, source: 'cn-price-db', league: 'S31赛季' },
    league: 'S31赛季',
    manualDcRate: 520,
    manualDcRateOverride: false
  })
  assert.equal(challengeDisplay.source, 'cn-price-db')
  assert.equal(challengeDisplay.value, 395)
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

  // 4. 高方差暗金标记 low_confidence: true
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
  assert.equal(watchersEye?.lowConfidence, true)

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
      cnPriceDbProvider: provider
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
