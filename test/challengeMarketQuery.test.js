import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveChallengeTradeStatus,
  CLASSIC_INFLUENCES,
  INFLUENCED_SET_SLOTS,
  CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS,
  CH20_FIXED_UNIQUE_RECIPES,
  CH20_INFLUENCE_RECIPES,
  CORRUPTED_CARD_STACK_SIZES,
  CORRUPTED_CARD_COMMON_FALLBACK_ORDER,
  CH23_UNIQUE_MAPS,
  CH22_VISCERA_ITEMS,
  CH25_TAINTED_CURRENCIES,
  CH15_CURRENCIES,
  CH28_LEAGUE_BOSSES,
  CH34_PINNACLE_BOSSES,
  CH39_UBER_BOSSES,
  MAVEN_INVITATION_GROUPS,
  CHALLENGE_ITEM_SPECS,
  findChallengeItemSpec,
  getMarketSpecForSubItem,
  getMarketSpecForThread,
  buildTradeQueryPayload,
  buildInfluencedSlotQueryPayload,
  buildDirectTradeUrl,
  summarizePurchaseListings,
  formatChallengePickItemPrice,
  formatChallengePickItemMeta,
  formatCorruptedCardSummaryLine
} from '../shared/challengeMarketSpecs.js'
import { ChallengeMarketQueryService } from '../electron/modules/challenges/marketQueryService.js'
import { PRICE_CHECK_CATEGORIES, PRICE_CHECK_RARITY_VALUES } from '../shared/priceCheckMetadata.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { createPinia, setActivePinia } from 'pinia'
import { buildAtlasGraph } from '../src/utils/atlasTree/index.js'
import { useChallengesStore } from '../src/stores/challenges.js'
import {
  getChallengeHeaderMarketAction,
  getSubItemMarketAction,
  getThreadMarketAction,
  getConsumableMarketAction
} from '../src/domains/challenges/marketActions.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeListingEntry(id, amount, currency = 'chaos', {
  seller = `seller_${id}`,
  itemName = '测试物品',
  hideoutToken = `htok_${id}`,
  whisperToken = `wtok_${id}`,
  method = 'securable'
} = {}) {
  return {
    id,
    item: { name: itemName, typeLine: '底材' },
    listing: {
      method,
      indexed: '2026-12-29T12:00:00Z',
      hideout_token: hideoutToken,
      whisper_token: whisperToken,
      whisper: `@${seller} Hi, I would like to buy your ${itemName}`,
      account: { name: seller, lastCharacterName: `${seller}_char` },
      price: { amount, currency }
    }
  }
}

function createMockTradeClient(handler) {
  const searchCalls = []
  const fetchCalls = []
  const travelCalls = []
  let seq = 0

  return {
    searchCalls,
    fetchCalls,
    travelCalls,
    getRecommendedDelayMs: () => 0,
    async search(league, query, opts) {
      seq += 1
      searchCalls.push({ league, query, seq })
      return await handler.search({ league, query, seq, opts })
    },
    async fetch(queryId, ids, opts) {
      fetchCalls.push({ queryId, ids })
      return await handler.fetch({ queryId, ids, opts })
    },
    async travelToHideout(token, opts) {
      travelCalls.push({ token })
      if (typeof handler.travelToHideout === 'function') {
        return await handler.travelToHideout(token, opts)
      }
      return { success: true }
    }
  }
}

function createMockL1Catalog(overrides = {}) {
  return {
    provider: 'cn-price-db',
    league: 'S30巫会赛季',
    chaosPerDivine: 150,
    updatedAt: '2026-12-29T12:00:00Z',
    indexes: {
      exactByName: {
        'the warden': { chaosValue: 0.5 },
        '典狱长': { chaosValue: 0.5 },
        'the gentleman': { chaosValue: 0.4 },
        '绅士之风': { chaosValue: 0.4 },
        'the explorer': { chaosValue: 0.5 },
        '探险家': { chaosValue: 0.5 },
        'the throne': { chaosValue: 1.5 },
        '王座': { chaosValue: 1.5 },
        'lingering remnants': { chaosValue: 1 },
        '稍纵即逝': { chaosValue: 1 },
        '污秽护甲片': { chaosValue: 0.5 },
        "tainted armourer's scrap": { chaosValue: 0.5 },
        '污秽磨刀石': { chaosValue: 0.7 },
        '污秽幻色石': { chaosValue: 1.2 },
        '污秽工匠石': { chaosValue: 2 },
        '污秽链结石': { chaosValue: 5 },
        '机会石': { chaosValue: 0.1 },
        '重铸石': { chaosValue: 0.2 },
        '神圣石': { chaosValue: 150 },
        '卡兰德的魔镜': { chaosValue: 50000 },
        '咆哮的邀请': { chaosValue: 80 },
        '炽焰的邀请': { chaosValue: 90 },
        '贤主敕令': { chaosValue: 120 },
        '寰宇碎片': { chaosValue: 30 },
        '焚焰碎片': { chaosValue: 25 },
        '灭界碎片': { chaosValue: 20 },
        '谒王之约': { chaosValue: 100 },
        '神圣之花': { chaosValue: 40 },
        '梦魇拟像': { chaosValue: 35 },
        '虫脑腺体': { chaosValue: 60 },
        '仪式丝线': { chaosValue: 1.5 },
        ...(overrides.exactByName || {})
      },
      uniques: {
        '苦行之履': [{ name: '苦行之履', baseType: '羊毛之鞋', chaosValue: 1, links: 0, corrupted: false, listingCount: 60 }],
        '金缕帽': [{ name: '金缕帽', baseType: '革帽', chaosValue: 1, links: 0, corrupted: false, listingCount: 55 }],
        '日耀之影': [{ name: '日耀之影', baseType: '贤者法杖', chaosValue: 2, links: 0, corrupted: false, listingCount: 30 }],
        '月影之耀': [{ name: '月影之耀', baseType: '斗士盾', chaosValue: 2, links: 0, corrupted: false, listingCount: 30 }],
        ...(overrides.uniques || {})
      },
      uniqueMaps: {
        '阿兹里的秘宝库': [{ name: '阿兹里的秘宝库', chaosValue: 3, corrupted: false }],
        '混沌之渊': [{ name: '混沌之渊', chaosValue: 4, corrupted: false }],
        '塞尔.布雷德狼穴': [{ name: '塞尔.布雷德狼穴', chaosValue: 6, corrupted: false }],
        '多利亚尼的迷城': [{ name: '多利亚尼的迷城', chaosValue: 180, corrupted: false }],
        '元帅殿堂': [{ name: '元帅殿堂', chaosValue: 200, corrupted: false }],
        'hall of grandmasters': [{ name: 'Hall of Grandmasters', chaosValue: 200, corrupted: false }],
        '脑层': [{ name: '脑层', chaosValue: 110, corrupted: false }],
        ...(overrides.uniqueMaps || {})
      },
      maps: {},
      gems: {}
    }
  }
}

test('challenge-rules-3.30.json #20 过期文案纠偏与避坑说明核验', () => {
  const rulesDoc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const ch20 = rulesDoc.rules.find((r) => r.index === 20)
  assert.ok(ch20)
  const sub202 = ch20.subRules.find((s) => s.subId === '20.2')
  const sub203 = ch20.subRules.find((s) => s.subId === '20.3')
  const sub204 = ch20.subRules.find((s) => s.subId === '20.4')

  assert.match(sub202.tipCn, /未腐化非秽生传奇/)
  assert.match(sub202.tipCn, /西里的嗜血之矢/)
  assert.match(sub203.tipCn, /老势力项链/)
  assert.match(sub203.tipCn, /5 件同底材不继承势力/)
  assert.match(sub204.tipCn, /整颗崇高石/)
  assert.match(sub204.tipCn, /古灵不算/)
  assert.doesNotMatch(sub204.tipCn, /崇高碎片/)
})

test('#20.2 传奇配方比价：排除秽生与腐化、3 合 1 跳第 1 条防钓鱼单并提取去藏身处凭证', async () => {
  const mockCatalog = createMockL1Catalog()
  const tradeClient = createMockTradeClient({
    search({ seq }) {
      return { id: `q202_${seq}`, total: 20, result: ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'] }
    },
    fetch({ queryId }) {
      // 第一条 0.5C 疑似钓鱼单，索引 1..3 为真实价格 2C, 2C, 3C
      if (queryId === 'q202_1') {
        return {
          result: [
            makeListingEntry('l0', 0.5, 'chaos', { seller: 'fixer', itemName: '苦行之履', hideoutToken: 'ht_fix' }),
            makeListingEntry('l1', 2, 'chaos', { seller: 'real1', itemName: '苦行之履', hideoutToken: 'ht_real1' }),
            makeListingEntry('l2', 2, 'chaos', { seller: 'real2', itemName: '苦行之履', hideoutToken: 'ht_real2' }),
            makeListingEntry('l3', 3, 'chaos', { seller: 'real3', itemName: '苦行之履', hideoutToken: 'ht_real3' }),
            makeListingEntry('l4', 4, 'chaos', { seller: 'real4', itemName: '苦行之履', hideoutToken: 'ht_real4' })
          ]
        }
      }
      // 西里的嗜血之矢：箭雨 >=1Q 真实价 1C
      if (queryId === 'q202_2') {
        return {
          result: [
            makeListingEntry('l0', 1, 'chaos', { seller: 'g0', itemName: '箭雨', hideoutToken: 'ht_g0' }),
            makeListingEntry('l1', 1, 'chaos', { seller: 'g1', itemName: '箭雨', hideoutToken: 'ht_g1' }),
            makeListingEntry('l2', 1, 'chaos', { seller: 'g2', itemName: '箭雨', hideoutToken: 'ht_g2' }),
            makeListingEntry('l3', 2, 'chaos', { seller: 'g3', itemName: '箭雨', hideoutToken: 'ht_g3' }),
            makeListingEntry('l4', 2, 'chaos', { seller: 'g4', itemName: '箭雨', hideoutToken: 'ht_g4' })
          ]
        }
      }
      return {
        result: [
          makeListingEntry('l0', 3, 'chaos', { seller: 'p0', hideoutToken: 'ht_p0' }),
          makeListingEntry('l1', 3, 'chaos', { seller: 'p1', hideoutToken: 'ht_p1' }),
          makeListingEntry('l2', 4, 'chaos', { seller: 'p2', hideoutToken: 'ht_p2' }),
          makeListingEntry('l3', 4, 'chaos', { seller: 'p3', hideoutToken: 'ht_p3' }),
          makeListingEntry('l4', 5, 'chaos', { seller: 'p4', hideoutToken: 'ht_p4' })
        ]
      }
    }
  })

  const service = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: 'my_acct' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => mockCatalog },
    waitImpl: async () => {}
  })

  const res = await service.runMarketQuery({ strategyId: 'ch20_unique' })
  assert.equal(res.ok, true)
  assert.equal(res.recipes.length, 3)

  // 验证第一个 3 合 1 请求包含 corrupted: false + mutated: false + status: securable
  const threeForOneCall = tradeClient.searchCalls[0]
  assert.equal(threeForOneCall.query.query.status.option, 'securable')
  assert.equal(threeForOneCall.query.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(threeForOneCall.query.query.filters.misc_filters.filters.mutated.option, 'false')

  // 验证 3 合 1 跳过了第 1 条 0.5C 钓鱼单，取索引 1..3 之和 = 2 + 2 + 3 = 7C
  const threeForOneRecipe = res.recipes.find((r) => r.type === 'three_for_one')
  assert.equal(threeForOneRecipe.totalChaos, 7)
  assert.equal(threeForOneRecipe.parts[0].suspectedPriceFix, true)
  assert.equal(threeForOneRecipe.parts[0].listings.length, 5)
  assert.equal(threeForOneRecipe.parts[0].listings[1].hideoutToken, 'ht_real1')
  assert.equal(threeForOneRecipe.parts[0].listings[1].canTeleport, true)

  // 验证最便宜的是西里的嗜血之矢（1 + 0.5 = 1.5C）排在第一位
  assert.equal(res.recipes[0].id, 'hyrris_bite')
  assert.equal(res.recipes[0].totalChaos, 1.5)
})

test('#20.3 势力物品纠偏：严格仅 2 次 search、6 老势力 count min 1 排除古灵并含避坑提示', async () => {
  const tradeClient = createMockTradeClient({
    search({ seq }) {
      return { id: `q203_${seq}`, total: 50, result: ['a1', 'a2', 'a3', 'a4', 'a5'] }
    },
    fetch({ queryId }) {
      const price = queryId === 'q203_1' ? 1 : 2
      return {
        result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`a${n}`, price, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })

  const service = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    waitImpl: async () => {}
  })

  const res = await service.runMarketQuery({ strategyId: 'ch20_influence' })
  assert.equal(res.ok, true)
  assert.equal(tradeClient.searchCalls.length, 2, '仅应发出 2 次官方市集 search')
  assert.match(res.pitfallWarning, /5 件同底材/)

  // 校验两次查询均用 6 老势力 count min 1（不含古灵）
  for (const call of tradeClient.searchCalls) {
    const statGroup = call.query.query.stats[0]
    assert.equal(statGroup.type, 'count')
    assert.equal(statGroup.value.min, 1)
    assert.equal(statGroup.filters.length, 6)
    const ids = statGroup.filters.map((f) => f.id)
    assert.deepEqual(ids, CLASSIC_INFLUENCES.map((i) => i.statId))
  }
  // 第 2 次武器查询必须限定未腐化未分裂
  const weaponMisc = tradeClient.searchCalls[1].query.query.filters.misc_filters.filters
  assert.equal(weaponMisc.corrupted.option, 'false')
  assert.equal(weaponMisc.split.option, 'false')

  // 项链 1C 排在武器 2C 前面，且透出 hideoutToken
  assert.equal(res.recipes[0].id, 'influenced_onyx_amulet')
  assert.equal(res.recipes[0].totalChaos, 1)
  assert.equal(res.recipes[0].parts[0].listings[0].hideoutToken, 'ht_q203_1_1')
})

test('#20.4 同势力稀有套装：两阶段剪枝 Top 2（~22 次 << 48 次）、specificInfluence 单点 8 次独查、取消与分段进度', async () => {
  const amuletPrices = {
    'pseudo.pseudo_has_shaper_influence': 10,
    'pseudo.pseudo_has_elder_influence': 2,
    'pseudo.pseudo_has_crusader_influence': 3,
    'pseudo.pseudo_has_redeemer_influence': 4,
    'pseudo.pseudo_has_hunter_influence': 15,
    'pseudo.pseudo_has_warlord_influence': 20
  }
  const slotPriceByCat = {
    'accessory.ring': 2,
    'accessory.belt': 2,
    'armour.chest': 1,
    'armour.helmet': 1,
    'armour.gloves': 1,
    'armour.boots': 1,
    'weapon.twomelee': 2
  }

  const queryMeta = new Map()
  const tradeClient = createMockTradeClient({
    search({ query, seq }) {
      const id = `q204_${seq}`
      queryMeta.set(id, query)
      return { id, total: 10, result: ['i1', 'i2', 'i3', 'i4', 'i5'] }
    },
    fetch({ queryId }) {
      const q = queryMeta.get(queryId)
      const statId = q.query.stats[0].filters[0].id
      const cat = q.query.filters.type_filters.filters.category.option
      const price = cat === 'accessory.amulet' ? (amuletPrices[statId] || 5) : (slotPriceByCat[cat] || 2)
      return {
        result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`i${n}`, price, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })

  const service = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    waitImpl: async () => {}
  })

  const progressEvents = []
  const res = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    onProgress: (ev) => progressEvents.push(ev)
  })
  assert.equal(res.ok, true)
  assert.equal(res.mode, 'pruned_top2')
  // 6 项链 + 3*(戒指+腰带)=6 + 2*5=10 = 22 次 search（远低于 48 次）
  assert.equal(tradeClient.searchCalls.length, 22)
  assert.equal(res.sets.length, 2)
  assert.equal(res.sets[0].influenceKey, 'elder')
  assert.equal(res.sets[0].complete, true)
  assert.equal(res.sets[0].slots.length, 8)
  // elder 总价 = 2(项链) + 4(2戒指) + 2(腰带) + 4(4防具) + 2(双手武器) = 14C
  assert.equal(res.sets[0].totalChaos, 14)
  assert.equal(res.sets[1].influenceKey, 'crusader')
  assert.ok(progressEvents.some((e) => e.stage === 'bottleneck_amulet'))
  assert.ok(progressEvents.some((e) => e.stage === 'bottleneck_accessories'))
  assert.ok(progressEvents.some((e) => e.stage === 'remaining_slots'))

  // 测试 specificInfluence 单点独查（同实例复用初筛已查的督军项链，仅需补发 7 次；forceRefresh 则重查全部 8 次）
  const beforeSingle = tradeClient.searchCalls.length
  const singleRes = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    specificInfluence: 'warlord'
  })
  assert.equal(singleRes.ok, true)
  assert.equal(singleRes.mode, 'single')
  assert.equal(singleRes.reusedSubQueryCount, 1)
  assert.equal(tradeClient.searchCalls.length - beforeSingle, 7)
  assert.equal(singleRes.sets.length, 1)
  assert.equal(singleRes.sets[0].influenceKey, 'warlord')

  const beforeForcedSingle = tradeClient.searchCalls.length
  const forcedSingleRes = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    specificInfluence: 'warlord',
    forceRefresh: true
  })
  assert.equal(forcedSingleRes.ok, true)
  assert.equal(forcedSingleRes.reusedSubQueryCount, 0)
  assert.equal(tradeClient.searchCalls.length - beforeForcedSingle, 8)

  // 测试中途取消（第 3 次 search 后 cancelQuery）
  let cancelCount = 0
  const cancelClient = createMockTradeClient({
    async search({ seq, opts }) {
      cancelCount += 1
      if (cancelCount === 3) {
        cancelService.cancelQuery('ch20_influenced_set')
        if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      }
      return { id: `qc_${seq}`, total: 5, result: ['c1', 'c2', 'c3'] }
    },
    async fetch() {
      return { result: [1, 2, 3].map((n) => makeListingEntry(`c${n}`, 2, 'chaos')) }
    }
  })
  const cancelService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: cancelClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    waitImpl: async () => {}
  })
  const cancelledRes = await cancelService.runMarketQuery({ strategyId: 'ch20_influenced_set' })
  assert.equal(cancelledRes.ok, false)
  assert.equal(cancelledRes.code, 'CANCELLED')
  assert.ok(cancelledRes.partialResult?.screenedInfluences?.length >= 1, '取消时应保留已查到的局部结果')
})

test('#20.4 断点续查：429 中断保留局部且按完整度排序、继续查询零重复发包、forceRefresh 重查与切服缓存隔离', async () => {
  // 构造实机场景：elder 项链最便宜(10C)但后续槽位单价较高(10C)，crusader 项链(11C)且后续未查全时局部和更小
  const amuletPrices = {
    'pseudo.pseudo_has_shaper_influence': 40,
    'pseudo.pseudo_has_elder_influence': 10,
    'pseudo.pseudo_has_crusader_influence': 11,
    'pseudo.pseudo_has_redeemer_influence': 15,
    'pseudo.pseudo_has_hunter_influence': 50,
    'pseudo.pseudo_has_warlord_influence': 60
  }
  const slotPriceByCat = {
    'accessory.ring': 5,
    'accessory.belt': 5,
    'armour.chest': 10,
    'armour.helmet': 10,
    'armour.gloves': 10,
    'armour.boots': 10,
    'weapon.twomelee': 4
  }

  let shouldFailOnceAt = 17 // 查完 6 项链 + 6 饰品 + elder 的 4 件防具(共16次成功，elder 7/8，crusader 3/8)后，在第 17 次触发 429
  let attemptCount = 0
  const succeededSlotCalls = new Map()
  const queryMeta = new Map()
  const waitCalls = []

  const tradeClient = createMockTradeClient({
    search({ query, seq }) {
      attemptCount += 1
      if (shouldFailOnceAt && attemptCount === shouldFailOnceAt) {
        shouldFailOnceAt = 0
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '官方市集请求限流，请在 120 秒后重试', { retryAfter: 120 })
      }
      const statId = query.query.stats[0].filters[0].id
      const cat = query.query.filters.type_filters.filters.category.option
      const slotKey = `${statId}::${cat}`
      succeededSlotCalls.set(slotKey, (succeededSlotCalls.get(slotKey) || 0) + 1)
      const id = `qresume_${seq}`
      queryMeta.set(id, query)
      return { id, total: 10, result: ['i1', 'i2', 'i3'] }
    },
    fetch({ queryId }) {
      const q = queryMeta.get(queryId)
      const statId = q.query.stats[0].filters[0].id
      const cat = q.query.filters.type_filters.filters.category.option
      const price = cat === 'accessory.amulet' ? (amuletPrices[statId] || 10) : (slotPriceByCat[cat] || 4)
      return {
        result: [1, 2, 3].map((n) => makeListingEntry(`i${n}`, price, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })
  tradeClient.getRecommendedDelayMs = () => 150

  let currentServerObj = { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' }
  const service = new ChallengeMarketQueryService({
    server: currentServerObj,
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    waitImpl: async (ms) => { waitCalls.push(ms) }
  })

  // 1. 首次查询在第 17 次请求时触发 429
  const firstRes = await service.runMarketQuery({ strategyId: 'ch20_influenced_set' })
  assert.equal(firstRes.ok, false)
  assert.equal(firstRes.code, 'RATE_LIMITED')
  assert.equal(firstRes.retryAfter, 120)
  assert.equal(service.subQueryCache.size, 16, '前 16 次成功的原子子查询必须立即写入 subQueryCache')

  // 校验局部结果排序：elder 查了 7/8（局部和 65C），crusader 查了 3/8（局部和 26C），必须把完整度更高的 7/8 排在第 1 位
  assert.equal(firstRes.partialResult.sets.length, 2)
  assert.equal(firstRes.partialResult.sets[0].influenceKey, 'elder')
  assert.equal(firstRes.partialResult.sets[0].queriedSlots, 7)
  assert.equal(firstRes.partialResult.sets[1].influenceKey, 'crusader')
  assert.equal(firstRes.partialResult.sets[1].queriedSlots, 3)
  assert.equal(firstRes.partialResult.prunedOutInfluences.length, 4, '中断时应保留已初筛淘汰的 4 个势力')

  // 2. 点击「继续」（forceRefresh: false）：已成功的 16 项 100% 命中 subQueryCache，零重复发包、零重复等待
  const beforeResumeAttempts = tradeClient.searchCalls.length
  const waitBeforeResume = waitCalls.length
  const resumeProgress = []
  const resumedRes = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    forceRefresh: false,
    onProgress: (ev) => resumeProgress.push(ev)
  })
  assert.equal(resumedRes.ok, true)
  assert.equal(resumedRes.fromCache, false)
  assert.equal(resumedRes.reusedSubQueryCount, 16)
  assert.equal(resumedRes.searchCount, 6, '续查仅应补发剩余 6 个未查槽位')
  assert.equal(tradeClient.searchCalls.length - beforeResumeAttempts, 6, '续查阶段 search 次数必须严格等于剩余 6 次')
  assert.equal(succeededSlotCalls.size, 22, '两次合计应恰好覆盖 22 个不同原子槽位')
  for (const [slotKey, count] of succeededSlotCalls.entries()) {
    assert.equal(count, 1, `原子槽位 ${slotKey} 绝不得重复发包`)
  }
  assert.equal(resumedRes.sets.length, 2)
  assert.equal(resumedRes.sets[0].complete, true)
  assert.equal(resumedRes.sets[0].queriedSlots, 8)
  assert.equal(resumedRes.sets[1].complete, true)
  assert.equal(resumedRes.sets[1].queriedSlots, 8)
  assert.ok(
    resumeProgress.some((ev) => /已复用\s*16\s*项已查结果/.test(String(ev.message || ''))),
    '进度文案应清晰提示已复用 16 项已查结果'
  )
  // 补发 6 次中第 1 次 search 不等 searchDelay，后续 5 次 search + 6 次 fetch 共 11 次 wait（远少于 22 次全量的 43 次）
  assert.equal(waitCalls.length - waitBeforeResume, 11, '命中 subQueryCache 的 16 项必须跳过限流等待')

  // 3. 点击右上角「刷新」（forceRefresh: true）：绕过整策略缓存与 subQueryCache，全量重查 22 次
  const beforeForceRefresh = tradeClient.searchCalls.length
  const refreshedRes = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    forceRefresh: true
  })
  assert.equal(refreshedRes.ok, true)
  assert.equal(refreshedRes.fromCache, false)
  assert.equal(refreshedRes.reusedSubQueryCount, 0)
  assert.equal(tradeClient.searchCalls.length - beforeForceRefresh, 22, 'forceRefresh 必须绕过 subQueryCache 重新查满 22 次')

  // 4. 切换区服隔离：切到国际服后绝不复用国服 subQueryCache；clearCache 同步清空 subQueryCache
  service.server = { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' }
  const beforeIntlCalls = tradeClient.searchCalls.length
  const intlRes = await service.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    specificInfluence: 'elder',
    league: 'Covens',
    forceRefresh: false
  })
  assert.equal(intlRes.ok, true)
  assert.equal(intlRes.reusedSubQueryCount, 0, '切服后旧服 subQueryCache 绝不可污染新服')
  assert.equal(tradeClient.searchCalls.length - beforeIntlCalls, 8)

  service.clearCache()
  assert.equal(service.cache.size, 0)
  assert.equal(service.subQueryCache.size, 0, 'clearCache 必须同步清空 subQueryCache')
})

test('#19/#25 腐化卡、#23 传奇图译名纠偏与过滤、#28/#34/#39 Boss 门票复用与 #37 T17 不传 map_tier: 17', async () => {
  const mockCatalog = createMockL1Catalog()
  const tradeClient = createMockTradeClient({
    search({ seq }) {
      return { id: `qm_${seq}`, total: 8, result: ['x1', 'x2', 'x3', 'x4', 'x5'] }
    },
    fetch({ queryId }) {
      return {
        result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`x${n}`, 1, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })

  const cnService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => mockCatalog },
    waitImpl: async () => {}
  })

  // 1. #19/#25 腐化命运卡（从真实 itemSourceCatalog.json 读取 109+ 张腐化卡并按 单价×张数 排序核验）
  const cardRes = await cnService.runMarketQuery({ strategyId: 'ch19_25_corrupted_card', topK: 3 })
  assert.equal(cardRes.ok, true)
  assert.ok(cardRes.totalPoolCount >= 100)
  assert.equal(cardRes.items.length, 3)
  // The Gentleman (4张 * 0.4C = 1.6C) 与 The Warden (4张 * 0.5C = 2C) 应在 L1 最前排被核验
  assert.ok(cardRes.items.some((c) => c.nameEn === 'The Gentleman'))
  assert.ok(cardRes.items[0].setChaos > 0)
  assert.equal(cardRes.items[0].x15Chaos, Number((cardRes.items[0].setChaos * 15).toFixed(2)))

  // 2. #23 传奇图译名纠偏（国服 & 国际服）与已完成过滤
  const map12 = CH23_UNIQUE_MAPS.find((m) => m.subId === '23.12')
  const map17 = CH23_UNIQUE_MAPS.find((m) => m.subId === '23.17')
  const map18 = CH23_UNIQUE_MAPS.find((m) => m.subId === '23.18')
  assert.equal(map12.tradeNameCn, '塞尔.布雷德狼穴')
  assert.equal(map17.tradeNameCn, '多利亚尼的迷城')
  assert.equal(map18.tradeNameCn, '元帅殿堂')
  assert.equal(map18.tradeNameEn, 'Hall of Grandmasters')

  const l1Maps = await cnService.getL1Overview({
    strategyId: 'ch23_unique_maps',
    completedSubItemIds: ['23.1', '23.2']
  })
  assert.equal(l1Maps.ok, true)
  assert.equal(l1Maps.completedCount, 2)
  assert.equal(l1Maps.neededCount, 13)
  assert.equal(l1Maps.items.length, 16)
  assert.ok(!l1Maps.items.some((i) => i.subId === '23.1' || i.subId === '23.2'))
  // 元帅殿堂（200C）和多利亚尼的迷城（180C）应落在推荐跳过列表
  assert.ok(l1Maps.recommendedSkip.some((i) => i.subId === '23.18'))

  // 3. #28 / #34 / #39 复用 bossProfitCatalog.js 与已完成过滤
  const l1Ch34 = await cnService.getL1Overview({
    strategyId: 'ch34_pinnacle_boss',
    completedSubItemIds: ['34.5'] // 灭界者已完成
  })
  assert.equal(l1Ch34.ok, true)
  assert.equal(l1Ch34.completedCount, 1)
  assert.equal(l1Ch34.neededCount, 4)
  assert.ok(!l1Ch34.items.some((b) => b.subId === '34.5'))
  assert.equal(l1Ch34.items[0].subId, '34.4', '炽焰的邀请 (90C) 应排在未完成首位')

  const l1Ch39 = await cnService.getL1Overview({ strategyId: 'ch39_uber_boss' })
  assert.equal(l1Ch39.ok, true)
  const uberEater = l1Ch39.items.find((b) => b.subId === '39.5')
  assert.equal(uberEater.l1TotalChaos, 80, '4 × 灭界碎片(20C) = 80C')
  assert.equal(uberEater.pairedSubId34, '34.5')

  // 4. #37 T17 梦魇地图绝不传 map_tier: 17，且 #35/#30/#22/丝线 均有正确构造
  for (const subId of ['37.1', '37.2', '37.3', '37.4', '37.5']) {
    const spec = getMarketSpecForSubItem(subId)
    const cnPayload = buildTradeQueryPayload({ serverId: 'cn', spec })
    const intlPayload = buildTradeQueryPayload({ serverId: 'international', spec })
    assert.equal(cnPayload.query.type, '梦魇地图')
    assert.equal(intlPayload.query.type, 'Nightmare Map')
    assert.equal(cnPayload.query.filters.map_filters, undefined, '3.30 梦魇图绝不可附带 map_tier: 17')
    assert.equal(intlPayload.query.filters.map_filters, undefined)
  }

  // #35 起源者图
  const ch35Spec = findChallengeItemSpec('challenge:35')
  const ch35Payload = buildTradeQueryPayload({ serverId: 'international', spec: ch35Spec })
  assert.equal(ch35Payload.query.status.option, 'available')
  assert.equal(ch35Payload.query.stats[0].filters[0].id, 'implicit.stat_2696470877')
  assert.equal(ch35Payload.query.filters.misc_filters.filters.corrupted.option, 'true')

  // #22 英文内脏 's 修正
  const minotaurViscera = CH22_VISCERA_ITEMS.find((v) => v.subId === '22.1')
  assert.equal(minotaurViscera.tradeNameEn, "Minotaur's Head")

  // 丝线 L0 零请求直达 URL
  const ritualThread = getMarketSpecForThread('ritual')
  const threadUrl = buildDirectTradeUrl({ serverId: 'cn', league: 'S30巫会赛季', spec: ritualThread })
  assert.match(threadUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/exchange\//)
  assert.match(decodeURIComponent(threadUrl), /ritual-thread/)
})

test('双服 status、未登录拦截、429 保留局部结果、缓存命中与 forceRefresh、去藏身处与安全 URL 校验', async () => {
  // 1. 双服 status 断言
  assert.equal(resolveChallengeTradeStatus('cn'), 'securable')
  assert.equal(resolveChallengeTradeStatus('international'), 'available')

  // 2. 国服未登录：L2 返回 NOT_LOGGED_IN 且 0 请求，但 L1/L0 正常返回
  let searchInvoked = 0
  const unauthClient = createMockTradeClient({
    search() { searchInvoked += 1; return { id: 'x', result: [] } },
    fetch() { return { result: [] } }
  })
  const unauthService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: unauthClient,
    auth: { getStatus: () => ({ authenticated: false, league: 'S30巫会赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => createMockL1Catalog() }
  })
  const unauthL2 = await unauthService.runMarketQuery({ strategyId: 'ch20_influence' })
  assert.equal(unauthL2.ok, false)
  assert.equal(unauthL2.code, 'NOT_LOGGED_IN')
  assert.equal(searchInvoked, 0)

  const unauthL1 = await unauthService.getL1Overview({ strategyId: 'ch15_currency' })
  assert.equal(unauthL1.ok, true)
  assert.equal(unauthL1.items.length, 17)
  assert.equal(searchInvoked, 0)

  // 3. 429 限流保留已完成局部结果 + retryAfter
  let rlStep = 0
  const rlClient = createMockTradeClient({
    search({ seq }) {
      rlStep += 1
      if (rlStep === 2) {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '官方市集请求限流，请在 12 秒后重试', { retryAfter: 12 })
      }
      return { id: `qrl_${seq}`, total: 3, result: ['r1', 'r2', 'r3'] }
    },
    fetch() {
      return { result: [1, 2, 3].map((n) => makeListingEntry(`r${n}`, 1, 'chaos')) }
    }
  })
  const rlService = new ChallengeMarketQueryService({
    server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
    tradeClient: rlClient,
    auth: { getStatus: () => ({ authenticated: false, league: 'Covens', accountName: '' }) },
    waitImpl: async () => {}
  })
  const rlRes = await rlService.runMarketQuery({ strategyId: 'ch20_influence' })
  assert.equal(rlRes.ok, false)
  assert.equal(rlRes.code, 'RATE_LIMITED')
  assert.equal(rlRes.retryAfter, 12)
  assert.equal(rlRes.partialResult.recipes.length, 1, '第 1 个已查完的配方必须保留')
  // 验证国际服使用了 available 状态
  assert.equal(rlClient.searchCalls[0].query.query.status.option, 'available')

  // 4. 20 分钟缓存命中与 forceRefresh
  let clock = 1_000_000
  const cacheClient = createMockTradeClient({
    search({ seq }) { return { id: `qcache_${seq}`, total: 3, result: ['k1', 'k2'] } },
    fetch() { return { result: [makeListingEntry('k1', 1), makeListingEntry('k2', 2)] } }
  })
  const cacheService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: cacheClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    waitImpl: async () => {},
    now: () => clock
  })
  const first = await cacheService.runMarketQuery({ strategyId: 'ch20_influence' })
  assert.equal(first.ok, true)
  assert.equal(first.fromCache, false)
  assert.equal(cacheClient.searchCalls.length, 2)

  clock += 5 * 60 * 1000 // +5 分钟仍在 20 分钟缓存期内
  const second = await cacheService.runMarketQuery({ strategyId: 'ch20_influence' })
  assert.equal(second.ok, true)
  assert.equal(second.fromCache, true)
  assert.equal(cacheClient.searchCalls.length, 2, '命中缓存不应再发请求')

  const forced = await cacheService.runMarketQuery({ strategyId: 'ch20_influence', forceRefresh: true })
  assert.equal(forced.ok, true)
  assert.equal(forced.fromCache, false)
  assert.equal(cacheClient.searchCalls.length, 4, 'forceRefresh 应强制重查')

  // 5. 去藏身处（直飞 + 过期令牌刷新单次重试）
  let travelAttempt = 0
  const hideoutClient = createMockTradeClient({
    search() { return { id: 'qh', result: [] } },
    fetch() {
      return { result: [makeListingEntry('lid_1', 1, 'chaos', { hideoutToken: 'fresh_htok' })] }
    },
    travelToHideout(token) {
      travelAttempt += 1
      if (token === 'stale_htok') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '令牌过期', { status: 400 })
      }
      return { ok: true }
    }
  })
  const openedUrls = []
  const hideoutService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: hideoutClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: '' }) },
    shell: { openExternal: async (u) => { openedUrls.push(u) } }
  })
  const tpRes = await hideoutService.teleportToHideout({
    hideoutToken: 'stale_htok',
    queryId: 'qh',
    listingId: 'lid_1'
  })
  assert.equal(tpRes.ok, true)
  assert.equal(tpRes.travelled, true)
  assert.equal(tpRes.refreshedToken, true)
  assert.equal(travelAttempt, 2)
  assert.deepEqual(hideoutClient.travelCalls.map((c) => c.token), ['stale_htok', 'fresh_htok'])

  // 6. 安全外部 URL 校验
  const okUrl = await hideoutService.openTradeUrl('https://poe.game.qq.com/trade/search/S30/abc')
  assert.equal(okUrl.ok, true)
  assert.equal(openedUrls.length, 1)
  const badUrl = await hideoutService.openTradeUrl('javascript:alert(1)')
  assert.equal(badUrl.ok, false)
  assert.equal(badUrl.code, 'INVALID_URL')
  assert.equal(openedUrls.length, 1)
})

test('IPC 通道双服策略放行与零敏感日志静态审计', () => {
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  for (const ch of [
    'challenges:market-l1',
    'challenges:market-query',
    'challenges:market-cancel',
    'challenges:open-trade-url',
    'challenges:teleport-hideout'
  ]) {
    assert.equal(serverChannelFailure(cnCtx, ch, false), null, `国服应放行 ${ch}`)
    assert.equal(serverChannelFailure(intlCtx, ch, false), null, `国际服应放行 ${ch}`)
  }
  assert.equal(serverChannelFailure(cnCtx, 'challenges:market-cancel', true), null, '切服中应允许取消查价')
  assert.equal(serverChannelFailure(cnCtx, 'challenges:market-query', true)?.code, 'SERVER_SWITCHING')

  // 静态审计：严禁打印 console 或直接读取 Cookie/Token
  const marketServiceSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/challenges/marketQueryService.js'), 'utf8')
  const ipcChallengesSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/ipc/challenges.js'), 'utf8')
  for (const src of [marketServiceSrc, ipcChallengesSrc]) {
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.doesNotMatch(codeOnly, /console\.(log|info|warn|error|debug)/)
    assert.doesNotMatch(codeOnly, /POESESSID|cf_clearance|document\.cookie|cookies\.get/i)
  }

  // 验证 summarizePurchaseListings 过滤自身挂单与按卖家去重
  const summary = summarizePurchaseListings([
    makeListingEntry('m1', 1, 'chaos', { seller: 'self_user' }),
    makeListingEntry('m2', 2, 'chaos', { seller: 's1' }),
    makeListingEntry('m3', 2, 'chaos', { seller: 's1' }),
    makeListingEntry('m4', 3, 'chaos', { seller: 's2' })
  ], { quantity: 1, accountName: 'self_user', queryId: 'q1' })
  assert.equal(summary.sampleCount, 2)
  assert.equal(summary.listings.every((l) => l.sellerName !== 'self_user'), true)
  assert.equal(summary.robustChaos, 3)
})

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  }
}

test('Stage 2 Store：加载零自动市集请求、点击触发分段进度流、防连点、单势力切换、429 保留局部、切服清理与去藏身处锁', async () => {
  setActivePinia(createPinia())
  const store = useChallengesStore()
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasGraph = buildAtlasGraph(JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8')))

  // 1. 挂载与加载绝对零自动市集请求
  let progressCb = null
  store.initMarketProgressListener({
    onProgressSubscribe: (cb) => {
      progressCb = cb
      return () => { progressCb = null }
    }
  })
  await store.ensureLoaded({
    catalogOverride: catalog,
    rulesOverride: rules,
    graphOverride: atlasGraph,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })
  assert.deepEqual(store.marketQueries, {}, '加载页面绝不得自动发起市集查询')
  assert.equal(store.expandedKey, '')
  assert.equal(store.resolveCurrentMarketLeague(), 'S31赛季', '未登录/未选赛季时国服 L0 默认赛季应回退为 S31赛季')
  const prevWindow = globalThis.window
  try {
    globalThis.window = { electronAPI: { serverContext: serverContext('international') } }
    const intlLeague = store.resolveCurrentMarketLeague()
    assert.equal(intlLeague, 'Covens', '未登录/未选赛季时国际服 L0 默认联盟应严格回退为 Covens')
    assert.notEqual(intlLeague, 'Covens of Umbra', '国际服默认联盟绝不得使用资料片全称 Covens of Umbra')
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = prevWindow
    }
  }

  // 勾选 #23.1 为已完成，验证后续 ch23_unique_maps 自动透传 completedSubItemIds
  store.toggleSubItem(23, '23.1', true)
  assert.deepEqual(store.getCompletedSubItemIds(23), ['23.1'])

  // 2. 手动触发查询 + 进度流 + 防连点去重
  let resolveQuery = null
  let receivedPayload = null
  const queryPromise = store.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    queryKey: 'quick:sub:20.4:ch20_influenced_set',
    queryImpl: (payload) => {
      receivedPayload = payload
      return new Promise((resolve) => { resolveQuery = resolve })
    }
  })
  assert.equal(store.isMarketPanelOpen('quick:sub:20.4:ch20_influenced_set'), true)
  assert.equal(store.getMarketEntry('quick:sub:20.4:ch20_influenced_set')?.status, 'loading')

  // 重复点击同键应被防抖拦截
  const dupRes = await store.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    queryKey: 'quick:sub:20.4:ch20_influenced_set',
    queryImpl: () => { throw new Error('不应并发重发') }
  })
  assert.equal(dupRes.code, 'IN_FLIGHT')

  // 模拟主进程广播分段进度事件（通过 backendKey 'ch20_influenced_set' 自动路由回 UI key）
  progressCb?.({
    queryKey: 'ch20_influenced_set',
    stage: 'bottleneck_amulet',
    current: 4,
    total: 22,
    message: '第 1/3 阶段：已查 4/6 势力项链',
    partialResult: { sets: [{ influenceKey: 'elder', nameCn: '裂界者', queriedSlots: 1, totalSlots: 8, totalChaos: 2, slots: [] }] }
  })
  const midEntry = store.getMarketEntry('quick:sub:20.4:ch20_influenced_set')
  assert.equal(midEntry.progress.current, 4)
  assert.equal(midEntry.result.partial, true)
  assert.equal(midEntry.result.sets.length, 1)

  // 完成查询
  resolveQuery({
    ok: true,
    strategyId: 'ch20_influenced_set',
    checkedAt: '2026-12-29T12:00:00Z',
    sets: [{ influenceKey: 'elder', nameCn: '裂界者', queriedSlots: 8, totalSlots: 8, totalChaos: 14, slots: [] }]
  })
  const finalRes = await queryPromise
  assert.equal(finalRes.ok, true)
  assert.equal(receivedPayload.strategyId, 'ch20_influenced_set')
  assert.equal(store.getMarketEntry('quick:sub:20.4:ch20_influenced_set')?.status, 'done')

  // 3. 429 限流保留 partialResult、retryAfter 与 retryAvailableAt，且继续查询期间不清空已有局部结果
  const beforeRlTs = Date.now()
  const rlRes = await store.runMarketQuery({
    strategyId: 'ch23_unique_maps',
    queryKey: 'wave:w1:ch23_unique_maps',
    queryImpl: async (payload) => {
      assert.deepEqual(payload.completedSubItemIds, ['23.1'])
      return {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfter: 18,
        message: '限流 18 秒',
        partialResult: { items: [{ subId: '23.2', nameCn: '混沌之渊', robustChaos: 4 }] }
      }
    }
  })
  assert.equal(rlRes.code, 'RATE_LIMITED')
  const rlEntry = store.getMarketEntry('wave:w1:ch23_unique_maps')
  assert.equal(rlEntry.status, 'error')
  assert.equal(rlEntry.error.retryAfter, 18)
  assert.ok(
    rlEntry.error.retryAvailableAt >= beforeRlTs + 17_000 && rlEntry.error.retryAvailableAt <= Date.now() + 19_000,
    'RATE_LIMITED 错误应记录 retryAvailableAt 用于按钮实时倒计时'
  )
  assert.equal(rlEntry.result.items.length, 1, '429 时应保留已查到的局部结果')

  // 继续查询（forceRefresh: false）过渡期平滑保留既有局部结果，且空 partialResult 不会把它清白闪烁
  let resolveResume = null
  const resumePromise = store.runMarketQuery({
    strategyId: 'ch23_unique_maps',
    queryKey: 'wave:w1:ch23_unique_maps',
    forceRefresh: false,
    queryImpl: (payload) => {
      assert.equal(payload.forceRefresh, false, '继续查询必须传 forceRefresh: false')
      return new Promise((resolve) => { resolveResume = resolve })
    }
  })
  const resumingEntry = store.getMarketEntry('wave:w1:ch23_unique_maps')
  assert.equal(resumingEntry.status, 'loading')
  assert.equal(resumingEntry.isResuming, true)
  assert.equal(resumingEntry.result.items.length, 1, '继续查询开始时应保留既有局部结果不闪烁')
  progressCb?.({
    queryKey: 'ch23_unique_maps',
    stage: 'verifying_unique_maps',
    current: 0,
    total: 5,
    message: '已复用 1 项已查结果，正在补查剩余槽位...',
    partialResult: { items: [] }
  })
  assert.equal(
    store.getMarketEntry('wave:w1:ch23_unique_maps')?.result?.items?.length,
    1,
    '过渡期空数组 partialResult 不得把已查结果清白'
  )
  resolveResume({
    ok: true,
    strategyId: 'ch23_unique_maps',
    checkedAt: '2026-12-29T12:05:00Z',
    items: [
      { subId: '23.2', nameCn: '混沌之渊', robustChaos: 4 },
      { subId: '23.3', nameCn: '阿兹里的秘宝库', robustChaos: 3 }
    ]
  })
  const resumedStoreRes = await resumePromise
  assert.equal(resumedStoreRes.ok, true)
  assert.equal(store.getMarketEntry('wave:w1:ch23_unique_maps')?.status, 'done')
  assert.equal(store.getMarketEntry('wave:w1:ch23_unique_maps')?.result?.items?.length, 2)

  // 4. 去藏身处并发锁与载荷透传
  let finishTeleport = null
  const tpCalls = []
  const tpPromise = store.teleportToHideout(
    { listingId: 'L1', queryId: 'Q1', hideoutToken: 'H1', whisperToken: 'W1' },
    {
      teleportImpl: (p) => {
        tpCalls.push(p)
        return new Promise((resolve) => { finishTeleport = resolve })
      }
    }
  )
  assert.equal(store.teleportingListingId, 'L1')
  const concurrentTp = await store.teleportToHideout(
    { listingId: 'L2', hideoutToken: 'H2' },
    { teleportImpl: async () => ({ ok: true }) }
  )
  assert.equal(concurrentTp.code, 'IN_FLIGHT')
  finishTeleport({ ok: true, travelled: true, refreshedToken: false })
  const tpResult = await tpPromise
  assert.equal(tpResult.ok, true)
  assert.equal(store.teleportingListingId, '')
  assert.deepEqual(tpCalls[0], { hideoutToken: 'H1', whisperToken: 'W1', queryId: 'Q1', listingId: 'L1' })

  // 5. L0 零请求直达 URL
  const opened = []
  const openRes = await store.openDirectTrade({
    specId: 'thread:ritual',
    openImpl: async (u) => { opened.push(u); return { ok: true, url: u } }
  })
  assert.equal(openRes.ok, true)
  assert.match(opened[0], /trade\/exchange\//)

  // 6. 切服 / 重置清理：取消在途查询并清空缓存防跨服串价
  const cancelledKeys = []
  await store.resetMarketState({
    cancelInFlight: true,
    cancelImpl: async (k) => { cancelledKeys.push(k); return { ok: true } }
  })
  assert.deepEqual(cancelledKeys, ['all'])
  assert.deepEqual(store.marketQueries, {})
  assert.equal(store.expandedKey, '')
  store.disposeMarketListeners()
})

test('Stage 2 UI 挂载点、动作映射与组件设计红线审计', () => {
  // 1. 验证 marketActions 覆盖核心场景
  assert.equal(getSubItemMarketAction('20.2', { scope: 'quick' })?.strategyId, 'ch20_unique')
  assert.equal(getSubItemMarketAction('20.3', { scope: 'quick' })?.strategyId, 'ch20_influence')
  assert.equal(getSubItemMarketAction('20.4', { scope: 'quick' })?.strategyId, 'ch20_influenced_set')
  assert.equal(getSubItemMarketAction('25.3', { scope: 'quick' })?.strategyId, 'ch25_tainted_currency')
  assert.equal(getSubItemMarketAction('25.5', { scope: 'quick' })?.strategyId, 'ch19_25_corrupted_card')
  assert.equal(getSubItemMarketAction('20.1', { scope: 'quick' })?.specId, 'sub:20.1')
  assert.equal(getChallengeHeaderMarketAction(21, { scope: 'wave:w0' })?.specId, 'challenge:21')
  assert.equal(getChallengeHeaderMarketAction(23, { scope: 'wave:w1' })?.strategyId, 'ch23_unique_maps')
  assert.equal(getChallengeHeaderMarketAction(34, { scope: 'wave:w2' })?.strategyId, 'ch34_pinnacle_boss')
  assert.equal(getChallengeHeaderMarketAction(38, { scope: 'wave:w2' })?.specId, 'challenge:38')
  assert.equal(getChallengeHeaderMarketAction(39, { scope: 'wave:w3' })?.strategyId, 'ch39_uber_boss')
  assert.equal(getChallengeHeaderMarketAction(35, { scope: 'wave:w4' })?.specId, 'challenge:35')
  assert.equal(getSubItemMarketAction('12.2', { scope: 'wave:w1' })?.specId, 'sub:12.2')
  assert.equal(getSubItemMarketAction('21.6', { scope: 'wave:w5' })?.specId, 'sub:21.6')
  assert.equal(getSubItemMarketAction('27.10', { scope: 'wave:w3' })?.specId, 'sub:27.10')
  assert.equal(getSubItemMarketAction('40.2', { scope: 'wave:w9' })?.specId, 'sub:40.2')
  assert.equal(getThreadMarketAction('ritual', { scope: 'wave:w1' })?.specId, 'thread:ritual')
  assert.equal(getConsumableMarketAction('chisel_threads', { scope: 'wave:w1' })?.specId, 'consumable:chisel_threads')

  // 2. 验证统一结果面板与 3 处挂载组件均遵守零原生表单控件红线，且无自动发市集查询
  const panelPath = path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeMarketResultPanel.vue')
  const quickPath = path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeQuickStepList.vue')
  const wavePath = path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeWaveCard.vue')
  const listPath = path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeProgressList.vue')

  const panelSrc = fs.readFileSync(panelPath, 'utf8')
  assert.doesNotMatch(panelSrc, /<select[\s>]/i)
  assert.doesNotMatch(panelSrc, /<input[^>]+type=["']checkbox["']/i)
  assert.doesNotMatch(panelSrc, /<button[\s>]/i, '结果面板应统一使用 Element Plus el-button')
  assert.match(panelSrc, /CLASSIC_INFLUENCES/, '应包含 #20.4 6 老势力切换条')
  assert.match(panelSrc, /去藏身处/, '应包含一等公民「去藏身处」按钮')
  assert.match(panelSrc, /NPC 购买 \/ 自备/, '应标注 NPC 自备材料')
  assert.match(panelSrc, /html\.app-light-theme \.market-panel/, '应适配浅色主题高对比度')
  assert.match(panelSrc, /@click="handleRetryOrResume"/, '错误条按钮应走 handleRetryOrResume 断点续查')
  assert.match(
    panelSrc,
    /function handleRetryOrResume\(\)[\s\S]*?forceRefresh:\s*false/,
    '继续 / 重试必须调用 forceRefresh: false 走断点续查'
  )
  assert.match(
    panelSrc,
    /function handleRefresh\(\)[\s\S]*?forceRefresh:\s*true/,
    '右上角刷新按钮必须保持 forceRefresh: true'
  )
  assert.match(panelSrc, /继续 \(\$\{retryCountdownSec\.value\}s\)/, '限流倒计时期间按钮应实时显示「继续 (Xs)」')
  assert.match(panelSrc, /:disabled="retryCountdownSec > 0"/, '倒计时期间应禁用继续按钮防止提前再吃 429')
  assert.match(panelSrc, /onUnmounted\([\s\S]*stopCountdownTimer/, '组件卸载时必须清理倒计时定时器防止泄漏')
  assert.match(panelSrc, /部分已查/, '#20.4 未查满 8/8 槽位时应标注「部分已查」而非误标 #1 最便宜')

  for (const filePath of [quickPath, wavePath, listPath]) {
    const src = fs.readFileSync(filePath, 'utf8')
    assert.match(src, /ChallengeMarketResultPanel/, `${path.basename(filePath)} 应挂载统一内联查价面板`)
    assert.match(src, /@open-login=/, `${path.basename(filePath)} 应透传登录官网事件`)
    assert.doesNotMatch(src, /onMounted\([\s\S]*runMarketQuery/, `${path.basename(filePath)} 严禁在挂载时自动查价`)
  }
})

// 基于仓库共享 PRICE_CHECK_CATEGORIES + 官方 /api/trade/data/filters 完整 type_filters.category 枚举构建白名单
const OFFICIAL_TRADE_CATEGORY_SUPPLEMENT = Object.freeze([
  'weapon', 'weapon.basedagger', 'weapon.basesword', 'weapon.basemace', 'weapon.basestaff',
  'armour', 'accessory.trinket', 'gem', 'jewel.base',
  'monster.yellowbeast', 'monster.redbeast',
  'heistequipment', 'heistmission',
  'viscera.head', 'viscera.arm', 'viscera.body', 'viscera.leg',
  'currency.fossil', 'currency.heistobjective', 'currency.omen', 'currency.tattoo',
  'microtransaction'
])

const OFFICIAL_TRADE_CATEGORIES = new Set([
  ...Object.values(PRICE_CHECK_CATEGORIES).map((entry) => entry.category),
  ...OFFICIAL_TRADE_CATEGORY_SUPPLEMENT
])

const OFFICIAL_TRADE_RARITIES = new Set(PRICE_CHECK_RARITY_VALUES)

function buildCatalogIndex(catalogJson) {
  const itemNames = new Set()
  const itemTypes = new Set()
  const discriminatedTypes = new Set()
  const visceraTypes = new Set()
  for (const item of catalogJson.items || []) {
    if (item?.name) itemNames.add(item.name)
    if (item?.baseType) itemTypes.add(item.baseType)
    if (item?.name) itemTypes.add(item.name)
    if (item?.discriminator && item?.baseType) {
      discriminatedTypes.add(`${item.discriminator}::${item.baseType}`)
    }
    if (item?.discriminator && item?.name) {
      discriminatedTypes.add(`${item.discriminator}::${item.name}`)
    }
    if (item?.category === 'viscera') {
      if (item.baseType) visceraTypes.add(item.baseType)
      if (item.name) visceraTypes.add(item.name)
    }
  }
  const currencySlugs = new Set()
  for (const [slug, label] of Object.entries(catalogJson.currencyLabels || {})) {
    currencySlugs.add(slug)
    if (label) itemTypes.add(label)
  }
  const statIds = new Set()
  for (const stat of catalogJson.stats || []) {
    for (const id of Object.values(stat?.ids || {})) {
      if (id) statIds.add(id)
    }
  }
  return { itemNames, itemTypes, discriminatedTypes, visceraTypes, currencySlugs, statIds }
}

test('双服官方交易目录静态交叉校验：全部策略与单品 100% 命中双服 catalog（0 拼写漂移、0 非法 category/slug/discriminator）', async () => {
  assert.equal(OFFICIAL_TRADE_CATEGORIES.has('weapon.two'), false, '官方 Trade API 不存在 weapon.two，白名单严禁误收')
  assert.equal(OFFICIAL_TRADE_CATEGORIES.has('weapon.twomelee'), true)
  assert.equal(OFFICIAL_TRADE_CATEGORIES.has('weapon.one'), true)

  const weaponSlot = INFLUENCED_SET_SLOTS.find((s) => s.id === 'weapon')
  assert.equal(weaponSlot?.category, 'weapon.twomelee', '#20.4 武器槽位必须使用合法官方分类 weapon.twomelee')
  assert.equal(weaponSlot?.fallbackCategory, 'weapon.one', '#20.4 武器兜底槽位必须使用合法官方分类 weapon.one')

  const cnCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
  const intlCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))
  const challengesDoc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const ch22SubMap = new Map(
    (challengesDoc.challenges.find((c) => c.index === 22)?.subItems || []).map((s) => [s.id, s.textCn])
  )
  assert.equal(ch22SubMap.size, 17, '#22 应包含全部 17 种内脏官方中文名')

  const indexes = {
    cn: buildCatalogIndex(cnCatalog),
    international: buildCatalogIndex(intlCatalog)
  }
  const errors = []

  const checkPayload = (label, serverId, payload, { cnBossVisceraSubId = '' } = {}) => {
    const idx = indexes[serverId]
    const q = payload?.query || {}
    const typeFilters = q.filters?.type_filters?.filters || {}
    if (typeFilters.category?.option !== undefined) {
      const cat = String(typeFilters.category.option)
      if (!OFFICIAL_TRADE_CATEGORIES.has(cat)) {
        errors.push(`[${serverId}] ${label}: type_filters.category "${cat}" 不存在于官方合法分类枚举`)
      }
    }
    if (typeFilters.rarity?.option !== undefined) {
      const rarity = String(typeFilters.rarity.option)
      if (!OFFICIAL_TRADE_RARITIES.has(rarity)) {
        errors.push(`[${serverId}] ${label}: type_filters.rarity "${rarity}" 不存在于官方合法稀有度枚举`)
      }
    }
    if (q.name !== undefined) {
      if (!idx.itemNames.has(q.name)) {
        errors.push(`[${serverId}] ${label}: query.name "${q.name}" 不存在于官方目录`)
      }
    }
    if (q.type !== undefined) {
      if (typeof q.type === 'object' && q.type !== null) {
        const key = `${q.type.discriminator}::${q.type.option}`
        if (!idx.discriminatedTypes.has(key)) {
          errors.push(`[${serverId}] ${label}: discriminated query.type "${key}" 不存在于官方目录`)
        }
      } else if (typeof q.type === 'string') {
        if (!idx.itemTypes.has(q.type)) {
          // 国服静态 catalog.json 暂未收录 3.30 17 种首领内脏，按官方挑战目录 challenges-3.30.json 精确比对
          const isKnownCnViscera = Boolean(cnBossVisceraSubId) && serverId === 'cn' && ch22SubMap.get(cnBossVisceraSubId) === q.type
          if (!isKnownCnViscera) {
            errors.push(`[${serverId}] ${label}: query.type "${q.type}" 不存在于官方目录`)
          }
        }
      }
    }
    for (const group of q.stats || []) {
      for (const filter of group.filters || []) {
        if (filter?.id && !idx.statIds.has(filter.id)) {
          errors.push(`[${serverId}] ${label}: stat id "${filter.id}" 不存在于官方目录`)
        }
      }
    }
  }

  const checkSlug = (label, slug) => {
    if (!slug) return
    for (const serverId of ['cn', 'international']) {
      if (!indexes[serverId].currencySlugs.has(slug)) {
        errors.push(`[${serverId}] ${label}: exchangeSlug "${slug}" 不存在于 currencyLabels`)
      }
    }
  }

  // 显式核验盲审 6 项 P1 定点修复（P1-1 ~ P1-5；P1-6 已在 Store 测试断言）
  const spec138 = findChallengeItemSpec('sub:13.8')
  for (const serverId of ['cn', 'international']) {
    const p138 = buildTradeQueryPayload({ serverId, spec: spec138 })
    assert.equal(p138.query.type, undefined, '#13.8 不应使用不存在的 blighted discriminator')
    assert.equal(p138.query.filters.type_filters.filters.category.option, 'map')
    assert.equal(p138.query.filters.map_filters.filters.map_tier.min, 14)
    assert.equal(p138.query.filters.map_filters.filters.map_blighted.option, 'true')
  }

  const spec126 = findChallengeItemSpec('sub:12.6')
  assert.equal(spec126.typeCn, '遗忘的腐化器皿')
  assert.equal(spec126.exchangeSlug, undefined)
  assert.equal(spec126.preferExchangeUrl, undefined)
  assert.match(buildDirectTradeUrl({ serverId: 'cn', league: 'S31赛季', spec: spec126 }), /\/trade\/search\//)

  assert.equal(CH15_CURRENCIES.find((c) => c.subId === '15.3')?.exchangeSlug, 'fusing')

  for (const mapId of [
    'sub:20.1',
    'sub:30.5', 'sub:30.6', 'sub:30.7', 'sub:30.8',
    'sub:30.9', 'sub:30.10', 'sub:30.11', 'sub:30.12',
    'challenge:35'
  ]) {
    const mapSpec = findChallengeItemSpec(mapId)
    const cnMap = buildTradeQueryPayload({ serverId: 'cn', spec: mapSpec })
    const intlMap = buildTradeQueryPayload({ serverId: 'international', spec: mapSpec })
    assert.deepEqual(cnMap.query.type, { discriminator: 'map', option: '地图' }, `${mapId} 国服应使用 discriminator: map`)
    assert.deepEqual(intlMap.query.type, { discriminator: 'map', option: 'Map' }, `${mapId} 国际服应使用 discriminator: map`)
    assert.equal(cnMap.query.filters.type_filters.filters.category.option, 'map')
    assert.equal(intlMap.query.filters.type_filters.filters.category.option, 'map')
  }

  assert.equal(CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS.find((u) => u.id === 'lochtonial_caress')?.nameCn, '意识之缘')
  assert.equal(CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS.find((u) => u.id === 'karui_ward')?.nameCn, '卡鲁的战徽')

  // Item 671 新增/纠偏市集规格定向断言
  const spec122 = findChallengeItemSpec('sub:12.2')
  assert.equal(spec122?.nameCn, '欧霸的咒怨宝库')
  assert.equal(spec122?.nameEn, "Oba's Cursed Trove")
  assert.equal(spec122?.exchangeSlug, 'obas-cursed-trove')
  assert.equal(spec122?.quantity, 2)

  const spec2710 = findChallengeItemSpec('sub:27.10')
  for (const serverId of ['cn', 'international']) {
    const p2710 = buildTradeQueryPayload({ serverId, spec: spec2710 })
    assert.deepEqual(p2710.query.type, { discriminator: 'mercenary_warrant', option: 'AbyssalTemplar' })
    assert.equal(p2710.query.filters.type_filters.filters.category.option, 'map')
  }

  const boss281 = CH28_LEAGUE_BOSSES.find((b) => b.subId === '28.1')
  assert.equal(boss281?.tradeable, false, '#28.1 试炼使者不再误绑贪婪战书')
  assert.equal(boss281?.tickets.length, 0)

  // #28.8 法瑞尔与 #13.9 猎魔首领：开门门票必须为「大地巨虎 / Farric Tiger Alpha」，严禁误配首领本体野兽
  const SPIRIT_BEAST_BOSS_BODIES = new Set([
    '大地初子 法瑞尔',
    'Farrul, First of the Plains',
    '苍空初子 萨奇沃',
    'Saqawal, First of the Sky',
    '暗夜初子 费努姆斯',
    'Fenumus, First of the Night',
    '深海初子 克林斯昂',
    'Craiceann, First of the Deep'
  ])
  const boss288 = CH28_LEAGUE_BOSSES.find((b) => b.subId === '28.8')
  assert.equal(boss288?.tradeable, true)
  assert.equal(boss288?.tickets.length, 1)
  assert.equal(boss288?.tickets[0]?.itemKey, 'beast:farric-tiger-alpha')
  assert.equal(boss288?.tickets[0]?.nameCn, '大地巨虎')
  assert.equal(boss288?.tickets[0]?.nameEn, 'Farric Tiger Alpha')
  assert.equal(boss288?.tickets[0]?.category, 'monster.beast')
  assert.equal(boss288?.tickets[0]?.ilvlMin, 81)

  const spec139 = findChallengeItemSpec('sub:13.9')
  assert.equal(spec139?.nameCn, '大地巨虎')
  assert.equal(spec139?.nameEn, 'Farric Tiger Alpha')
  assert.equal(spec139?.typeCn, '大地巨虎')
  assert.equal(spec139?.typeEn, 'Farric Tiger Alpha')
  assert.equal(spec139?.category, 'monster.beast')
  assert.equal(spec139?.ilvlMin, 81)

  for (const [serverId, expectedStatus, expectedType] of [
    ['cn', 'securable', '大地巨虎'],
    ['international', 'available', 'Farric Tiger Alpha']
  ]) {
    const p139 = buildTradeQueryPayload({ serverId, spec: spec139 })
    assert.equal(p139.query.status.option, expectedStatus)
    assert.equal(p139.query.name, undefined, '已捕获野兽查价绝不可发送 query.name')
    assert.equal(p139.query.type, expectedType)
    assert.equal(p139.query.filters.type_filters.filters.category.option, 'monster.beast')
    assert.equal(p139.query.filters.misc_filters.filters.ilvl.min, 81)

    const p288 = buildTradeQueryPayload({
      serverId,
      spec: {
        typeCn: boss288.tickets[0].nameCn,
        typeEn: boss288.tickets[0].nameEn,
        category: boss288.tickets[0].category,
        ilvlMin: boss288.tickets[0].ilvlMin
      }
    })
    assert.deepEqual(p288, p139, `#28.8 与 #13.9 在 ${serverId} 应生成完全一致的 81+ 大地巨虎市集直购载荷`)
  }

  for (const boss of CH28_LEAGUE_BOSSES) {
    for (const ticket of boss.tickets || []) {
      assert.equal(SPIRIT_BEAST_BOSS_BODIES.has(ticket.nameCn), false, `${boss.subId} 不可将魔物园首领本体 ${ticket.nameCn} 误作门票`)
      assert.equal(SPIRIT_BEAST_BOSS_BODIES.has(ticket.nameEn), false, `${boss.subId} 不可将魔物园首领本体 ${ticket.nameEn} 误作门票`)
    }
  }
  for (const spec of Object.values(CHALLENGE_ITEM_SPECS)) {
    assert.equal(SPIRIT_BEAST_BOSS_BODIES.has(spec.typeCn), false, `${spec.id} 不可将魔物园首领本体 ${spec.typeCn} 误作门票`)
    assert.equal(SPIRIT_BEAST_BOSS_BODIES.has(spec.typeEn), false, `${spec.id} 不可将魔物园首领本体 ${spec.typeEn} 误作门票`)
  }

  const boss2811 = CH28_LEAGUE_BOSSES.find((b) => b.subId === '28.11')
  assert.equal(boss2811?.tradeable, true, '#28.11 萨瑞斯应启用可交易门票漆黑巴雅')
  assert.equal(boss2811?.tickets[0]?.nameCn, '漆黑巴雅')
  assert.equal(boss2811?.tickets[0]?.nameEn, 'The Black Barya')
  assert.equal(boss2811?.tickets[0]?.exchangeSlug, 'the-black-barya')

  const spec216 = findChallengeItemSpec('sub:21.6')
  assert.equal(spec216?.typeCn, '漆黑巴雅')
  assert.equal(spec216?.typeEn, 'The Black Barya')
  assert.equal(spec216?.exchangeSlug, 'the-black-barya')

  const specCh21 = findChallengeItemSpec('challenge:21')
  for (const serverId of ['cn', 'international']) {
    const p21 = buildTradeQueryPayload({ serverId, spec: specCh21 })
    assert.equal(p21.query.stats[0].filters[0].id, 'explicit.stat_2436559047')
    assert.equal(p21.query.filters.type_filters.filters.category.option, 'map')
  }

  const spec254 = findChallengeItemSpec('sub:25.4')
  assert.equal(spec254?.statGroups?.[0]?.filters?.[0]?.id, 'pseudo.pseudo_temple_cartography_room_3', '#25.4 应优先纳入 T3 异界图鉴房间')

  const spec402 = findChallengeItemSpec('sub:40.2')
  assert.equal(spec402?.typeCn, '女神之礼')
  assert.equal(spec402?.typeEn, 'Gift to the Goddess')
  assert.equal(spec402?.exchangeSlug, 'offer-gift')

  const specCh38 = findChallengeItemSpec('challenge:38')
  assert.equal(specCh38?.typeCn, '诅咒宝宝')
  assert.equal(specCh38?.typeEn, 'Cursed Poppet')
  assert.equal(specCh38?.exchangeSlug, 'cursed-poppet')

  // Item 673 新增 7 项贤主之邀规格（4 遥远回忆传奇图 + 3 回忆通货）与 6 组 24 项完整性核验
  assert.equal(MAVEN_INVITATION_GROUPS.length, 6)
  for (const dmId of ['maven:distant_rewritten', 'maven:distant_augmented', 'maven:distant_altered', 'maven:distant_twisted']) {
    const dmSpec = findChallengeItemSpec(dmId)
    assert.equal(dmSpec?.rarity, 'unique')
    assert.equal(dmSpec?.category, 'map')
    assert.ok(dmSpec?.exchangeSlug)
  }
  for (const memId of ['maven:memory_loneliness', 'maven:memory_trauma', 'maven:memory_reverence']) {
    const memSpec = findChallengeItemSpec(memId)
    assert.equal(memSpec?.category, 'currency')
    assert.equal(memSpec?.preferExchangeUrl, true)
    assert.ok(memSpec?.exchangeSlug)
  }

  // 1. 遍历全部 CHALLENGE_ITEM_SPECS
  for (const spec of Object.values(CHALLENGE_ITEM_SPECS)) {
    const isBossViscera = String(spec.id).startsWith('sub:22.')
    for (const serverId of ['cn', 'international']) {
      const payload = buildTradeQueryPayload({ serverId, spec })
      checkPayload(`CHALLENGE_ITEM_SPECS[${spec.id}]`, serverId, payload, { cnBossVisceraSubId: isBossViscera ? spec.subId : '' })
      if (isBossViscera && serverId === 'international') {
        assert.ok(indexes.international.visceraTypes.has(payload.query.type), `国际服内脏 ${payload.query.type} 应位于 viscera 分类`)
      }
    }
    checkSlug(`CHALLENGE_ITEM_SPECS[${spec.id}]`, spec.exchangeSlug)
    for (const b of spec.bundleSlugs || []) {
      checkSlug(`CHALLENGE_ITEM_SPECS[${spec.id}].bundle`, b.slug)
    }
  }

  // 2. #20.2 3 合 1 静态兜底清单
  for (const u of CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS) {
    for (const serverId of ['cn', 'international']) {
      const payload = buildTradeQueryPayload({
        serverId,
        spec: {
          nameCn: u.nameCn,
          nameEn: u.nameEn,
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false'
        }
      })
      checkPayload(`CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS[${u.id}]`, serverId, payload)
      const baseType = serverId === 'cn' ? u.baseTypeCn : u.baseTypeEn
      if (!indexes[serverId].itemTypes.has(baseType)) {
        errors.push(`[${serverId}] CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS[${u.id}]: baseType "${baseType}" 不存在于官方目录`)
      }
    }
  }

  // 3. #20.2 固定配方
  for (const recipe of CH20_FIXED_UNIQUE_RECIPES) {
    for (const part of recipe.parts || []) {
      for (const serverId of ['cn', 'international']) {
        const payload = buildTradeQueryPayload({ serverId, spec: part.querySpec })
        checkPayload(`CH20_FIXED_UNIQUE_RECIPES[${recipe.id}.${part.id}]`, serverId, payload)
      }
    }
  }

  // 4. #20.3 势力物品配方
  for (const recipe of CH20_INFLUENCE_RECIPES) {
    for (const serverId of ['cn', 'international']) {
      const payload = buildTradeQueryPayload({ serverId, spec: recipe.part.querySpec })
      checkPayload(`CH20_INFLUENCE_RECIPES[${recipe.id}]`, serverId, payload)
    }
  }

  // 5. #20.4 6 老势力 × 8 槽位（含 fallbackCategory 兜底分类）
  for (const inf of CLASSIC_INFLUENCES) {
    for (const slot of INFLUENCED_SET_SLOTS) {
      for (const serverId of ['cn', 'international']) {
        const payload = buildInfluencedSlotQueryPayload({ serverId, influenceKey: inf.key, category: slot.category })
        checkPayload(`CH20_INFLUENCED_SET[${inf.key}.${slot.id}]`, serverId, payload)
        if (slot.fallbackCategory) {
          const fallbackPayload = buildInfluencedSlotQueryPayload({ serverId, influenceKey: inf.key, category: slot.fallbackCategory })
          checkPayload(`CH20_INFLUENCED_SET_FALLBACK[${inf.key}.${slot.id}]`, serverId, fallbackPayload)
        }
      }
    }
  }

  // 6. #25.3 污秽通货 & #15 通货
  for (const item of [...CH25_TAINTED_CURRENCIES, ...CH15_CURRENCIES]) {
    checkSlug(`CURRENCY[${item.id || item.subId}]`, item.exchangeSlug)
    for (const serverId of ['cn', 'international']) {
      const payload = buildTradeQueryPayload({
        serverId,
        spec: { typeCn: item.nameCn, typeEn: item.nameEn }
      })
      checkPayload(`CURRENCY[${item.id || item.subId}]`, serverId, payload)
    }
  }

  // 7. #28 / #34 / #39 Boss 门票
  for (const boss of [...CH28_LEAGUE_BOSSES, ...CH34_PINNACLE_BOSSES, ...CH39_UBER_BOSSES]) {
    for (const ticket of boss.tickets || []) {
      checkSlug(`BOSS[${boss.subId}.${ticket.itemKey}]`, ticket.exchangeSlug)
      for (const serverId of ['cn', 'international']) {
        const payload = buildTradeQueryPayload({
          serverId,
          spec: {
            typeCn: ticket.baseTypeCn || ticket.nameCn,
            typeEn: ticket.baseTypeEn || ticket.nameEn,
            category: ticket.category,
            areaLevelMin: ticket.areaLevelMin,
            ilvlMin: ticket.ilvlMin
          }
        })
        checkPayload(`BOSS[${boss.subId}.${ticket.itemKey}]`, serverId, payload)
      }
    }
  }

  // 8. 端到端遍历 marketQueryService 全部 A 类策略实际发出的 Query Payload（含 #20.4 武器 >5C 触发 weapon.one 兜底分支）
  const emittedCategories = new Set()
  const mockCatalog = createMockL1Catalog()
  for (const server of [
    { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com', league: 'S31赛季' },
    { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com', league: 'Covens' }
  ]) {
    const queryMeta = new Map()
    const svcTradeClient = createMockTradeClient({
      search({ query, seq }) {
        const cat = query?.query?.filters?.type_filters?.filters?.category?.option
        if (cat !== undefined) {
          emittedCategories.add(cat)
          if (!OFFICIAL_TRADE_CATEGORIES.has(cat)) {
            errors.push(`[${server.id}] marketQueryService.search#${seq}: 非法 type_filters.category "${cat}"`)
          }
        }
        const id = `qaudit_${server.id}_${seq}`
        queryMeta.set(id, query)
        return { id, total: 5, result: ['a1', 'a2', 'a3', 'a4', 'a5'] }
      },
      fetch({ queryId }) {
        const q = queryMeta.get(queryId)
        const cat = q?.query?.filters?.type_filters?.filters?.category?.option
        // 让 weapon.twomelee 报价 8C (>5C)，主动触发 weapon.one ×2 兜底查询，验证两条分支均合法且 8/8 槽位跑通
        const price = cat === 'weapon.twomelee' ? 8 : 2
        return {
          result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`a${n}`, price, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
        }
      }
    })
    const auditService = new ChallengeMarketQueryService({
      server,
      tradeClient: svcTradeClient,
      auth: { getStatus: () => ({ authenticated: true, league: server.league, accountName: '' }) },
      cnPriceDbProvider: server.id === 'cn' ? { getCachedCatalogSync: () => mockCatalog } : null,
      poeNinjaPriceProvider: server.id === 'international' ? { getCachedCatalogSync: () => mockCatalog } : null,
      waitImpl: async () => {}
    })

    for (const strategyId of [
      'ch20_unique',
      'ch20_influence',
      'ch20_influenced_set',
      'ch19_25_corrupted_card',
      'ch23_unique_maps',
      'ch25_tainted_currency',
      'ch28_league_boss',
      'ch34_pinnacle_boss',
      'ch39_uber_boss',
      'ch22_viscera'
    ]) {
      const res = await auditService.runMarketQuery({ strategyId, topK: 1, forceRefresh: true })
      assert.equal(res.ok, true, `[${server.id}] 策略 ${strategyId} 应成功执行`)
      if (strategyId === 'ch20_influenced_set') {
        assert.equal(res.sets.length, 2)
        assert.equal(res.sets[0].queriedSlots, 8)
        assert.equal(res.sets[1].queriedSlots, 8)
        const weaponRes = res.sets[0].slots.find((s) => s.slotId === 'weapon')
        assert.equal(weaponRes?.usedFallback, true, 'weapon.twomelee > 5C 时应自动回退 weapon.one ×2')
        assert.equal(weaponRes?.category, 'weapon.one')
      }
    }
    const singleInfRes = await auditService.runMarketQuery({
      strategyId: 'ch20_influenced_set',
      specificInfluence: 'shaper',
      forceRefresh: true
    })
    assert.equal(singleInfRes.ok, true)
    assert.equal(singleInfRes.sets[0].queriedSlots, 8)
  }

  assert.ok(emittedCategories.has('weapon.twomelee'), '端到端审计必须实际覆盖 weapon.twomelee')
  assert.ok(emittedCategories.has('weapon.one'), '端到端审计必须实际覆盖 weapon.one 兜底')
  assert.equal(emittedCategories.has('weapon.two'), false, '绝不可发出非法分类 weapon.two')

  assert.deepEqual(errors, [], `双服官方交易目录静态交叉校验发现漂移项：\n${errors.join('\n')}`)
})

test('#19.2/#25.5 腐化命运卡：国服 L1 缺低价卡时采用高供给兜底序，L2 遇无货卡自动顺延补查并过滤', async () => {
  // 1. 静态核对高供给常见腐化卡兜底表均在权威张数表与 3.30 腐化命运卡池及国服官方目录中
  const srcCatalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/itemSourceCatalog.json'), 'utf8'))
  const cnOfficial = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
  const cnOfficialCards = new Set((cnOfficial.items || []).filter((i) => i?.category === 'card').map((i) => i.baseType))
  const corruptedByEn = new Map()
  for (const item of srcCatalog.items || []) {
    if (item?.kind === 'divination_card' && /corrupted|已腐化/i.test(`${item.rewardText || ''} ${item.rewardTextCn || ''}`)) {
      corruptedByEn.set(String(item.en || '').toLowerCase(), item)
    }
  }
  for (const key of CORRUPTED_CARD_COMMON_FALLBACK_ORDER) {
    assert.ok(CORRUPTED_CARD_STACK_SIZES[key] > 0, `常见腐化卡 ${key} 必须具备权威整套张数`)
    const meta = corruptedByEn.get(key)
    assert.ok(meta, `常见腐化卡 ${key} 必须存在于 3.30 腐化奖励命运卡池`)
    assert.ok(cnOfficialCards.has(meta.cn), `常见腐化卡 ${meta.cn} (${key}) 必须存在于国服官方 catalog.json`)
  }

  // 2. 模拟真实国服 L1 快照（仅有高价命运卡如 劣魔 912C、王座 50C 昂贵离群，无低价命运卡）
  const cnHighOnlyCatalog = {
    provider: 'cn-price-db',
    chaosPerDivine: 300,
    indexes: {
      exactByName: {
        '劣魔': { chaosValue: 912.75 },
        'the fiend': { chaosValue: 912.75 },
        '王座': { chaosValue: 50 } // 整套 100C > 40C，应归入昂贵桶垫底
      },
      uniques: {},
      uniqueMaps: {},
      maps: {},
      gems: {}
    }
  }

  // 前 2 张（典狱长、背叛者）模拟市集 0 挂单，后续 4 张有货且价格不同
  const emptyTypes = new Set(['典狱长', '背叛者'])
  const priceByType = {
    '绅士之风': 1,     // 4张 -> 4C/套
    '听天由命': 2,     // 4张 -> 8C/套
    '金刚狼': 1.5,     // 4张 -> 6C/套
    '盛宴': 1          // 5张 -> 5C/套
  }
  const searchedTypes = []
  const queryIdToType = new Map()
  const tradeClient = createMockTradeClient({
    search({ query, seq }) {
      const cardType = String(query?.query?.type || '')
      searchedTypes.push(cardType)
      if (emptyTypes.has(cardType)) {
        return { id: `empty_${seq}`, total: 0, result: [] }
      }
      const id = `ok_${seq}`
      queryIdToType.set(id, cardType)
      return { id, total: 6, result: ['c1', 'c2', 'c3', 'c4', 'c5'] }
    },
    fetch({ queryId }) {
      const cardType = queryIdToType.get(queryId)
      const unit = priceByType[cardType] ?? 2
      return {
        result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`c${n}`, unit, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })

  const cnService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => cnHighOnlyCatalog },
    waitImpl: async () => {}
  })

  // L1 概览验证：前 4 位为高供给常见腐化卡，绝不再退化为 王座/意外收获/萨博辛之智/忍辱
  const l1 = await cnService.getL1Overview({ strategyId: 'ch19_25_corrupted_card' })
  assert.equal(l1.ok, true)
  assert.deepEqual(
    l1.items.slice(0, 4).map((c) => c.nameCn),
    ['典狱长', '背叛者', '绅士之风', '听天由命']
  )
  assert.ok(!l1.items.slice(0, 10).some((c) => ['王座', '意外收获', '萨博辛之智', '忍辱', '劣魔'].includes(c.nameCn)))

  // L2 实查验证：自动跳过 2 张无货卡并顺延补查到 4 张全部有货的卡，按实查整套价升序排列
  const l2 = await cnService.runMarketQuery({ strategyId: 'ch19_25_corrupted_card', topK: 4 })
  assert.equal(l2.ok, true)
  assert.equal(l2.allEmpty, false)
  assert.equal(l2.skippedEmptyCount, 2)
  assert.equal(l2.probedCount, 6)
  assert.deepEqual(searchedTypes, ['典狱长', '背叛者', '绅士之风', '听天由命', '金刚狼', '盛宴'])
  assert.equal(l2.items.length, 4)
  assert.deepEqual(
    l2.items.map((c) => ({ name: c.nameCn, setChaos: c.setChaos, noListings: c.noListings })),
    [
      { name: '绅士之风', setChaos: 4, noListings: false },
      { name: '盛宴', setChaos: 5, noListings: false },
      { name: '金刚狼', setChaos: 6, noListings: false },
      { name: '听天由命', setChaos: 8, noListings: false }
    ]
  )
  assert.ok(l2.items.every((c) => c.verified === true && c.listings.length > 0 && c.listings[0].canTeleport))

  // 3. 全部候选均无货时，必须在探测上限 (maxProbeCount = 8) 停止保护限流，并标注 verified/noListings
  const allEmptyClient = createMockTradeClient({
    search({ seq }) {
      return { id: `none_${seq}`, total: 0, result: [] }
    },
    fetch() {
      return { result: [] }
    }
  })
  const emptyService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: allEmptyClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => cnHighOnlyCatalog },
    waitImpl: async () => {}
  })
  const emptyRes = await emptyService.runMarketQuery({ strategyId: 'ch19_25_corrupted_card', topK: 4 })
  assert.equal(emptyRes.ok, true)
  assert.equal(emptyRes.allEmpty, true)
  assert.equal(emptyRes.probedCount, 8)
  assert.equal(emptyRes.skippedEmptyCount, 8)
  assert.equal(allEmptyClient.searchCalls.length, 8)
  assert.equal(emptyRes.items.length, 4)
  assert.ok(emptyRes.items.every((c) => c.verified === true && c.noListings === true && c.setChaos === null))
})

test('#19.2/#25.5 腐化命运卡 P1 回归：首项/中途 429 与取消不误置 allEmpty、断点续查零重查、实查无货不被 L1 估价覆盖', async () => {
  const cnHighOnlyCatalog = {
    provider: 'cn-price-db',
    chaosPerDivine: 300,
    indexes: {
      exactByName: {
        '劣魔': { chaosValue: 912.75 },
        'the fiend': { chaosValue: 912.75 }
      },
      uniques: {},
      uniqueMaps: {},
      maps: {},
      gems: {}
    }
  }

  // 1. 首项即 429：不返回 partialResult，绝不误置 allEmpty: true
  const first429Client = createMockTradeClient({
    search() {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '官方市集请求频率受限', { retryAfter: 12 })
    }
  })
  const first429Service = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: first429Client,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => cnHighOnlyCatalog },
    waitImpl: async () => {}
  })
  const progressEventsFirst429 = []
  const first429Res = await first429Service.runMarketQuery({
    strategyId: 'ch19_25_corrupted_card',
    topK: 4,
    onProgress: (p) => progressEventsFirst429.push(p)
  })
  assert.equal(first429Res.ok, false)
  assert.equal(first429Res.code, 'RATE_LIMITED')
  assert.equal(first429Res.partialResult, undefined, '首项即 429 不得返回空 partialResult')
  assert.ok(progressEventsFirst429.every((p) => p.partialResult === undefined))

  // 2. 首项即取消（CANCELLED）：同样不得返回空 partialResult
  let cancelTrigger = null
  const firstCancelClient = createMockTradeClient({
    search({ opts }) {
      const signal = opts?.signal
      return new Promise((_resolve, reject) => {
        const onAbort = () => reject(signal.reason || new DOMException('已取消', 'AbortError'))
        if (signal?.aborted) return onAbort()
        signal?.addEventListener('abort', onAbort, { once: true })
        cancelTrigger?.()
      })
    }
  })
  const firstCancelService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: firstCancelClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => cnHighOnlyCatalog },
    waitImpl: async () => {}
  })
  cancelTrigger = () => firstCancelService.cancelQuery('ch19_25_corrupted_card')
  const cancelRes = await firstCancelService.runMarketQuery({ strategyId: 'ch19_25_corrupted_card', topK: 4 })
  assert.equal(cancelRes.ok, false)
  assert.equal(cancelRes.code, 'CANCELLED')
  assert.equal(cancelRes.partialResult, undefined, '首项即取消不得返回空 partialResult')

  // 3. 中途 429（前 2 张均无货后第 3 张 429）：返回 partialResult 但 allEmpty 必须为 false；续查零重查
  let allowAfter429 = false
  const midSearchedTypes = []
  const midEmptyTypes = new Set(['典狱长', '背叛者'])
  const midQueryMap = new Map()
  const mid429Client = createMockTradeClient({
    search({ query, seq }) {
      const cardType = String(query?.query?.type || '')
      midSearchedTypes.push(cardType)
      if (!allowAfter429 && cardType === '绅士之风') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '官方市集请求限流', { retryAfter: 8 })
      }
      if (midEmptyTypes.has(cardType)) {
        return { id: `m_empty_${seq}`, total: 0, result: [] }
      }
      const id = `m_ok_${seq}`
      midQueryMap.set(id, cardType)
      return { id, total: 5, result: ['k1', 'k2', 'k3', 'k4', 'k5'] }
    },
    fetch({ queryId }) {
      const cardType = midQueryMap.get(queryId)
      const price = cardType === '绅士之风' ? 1 : 2
      return {
        result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`k${n}`, price, 'chaos', { hideoutToken: `ht_${queryId}_${n}` }))
      }
    }
  })
  const midService = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: mid429Client,
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: '' }) },
    cnPriceDbProvider: { getCachedCatalogSync: () => cnHighOnlyCatalog },
    waitImpl: async () => {}
  })
  const midProgress = []
  const midInterrupted = await midService.runMarketQuery({
    strategyId: 'ch19_25_corrupted_card',
    topK: 4,
    onProgress: (p) => midProgress.push(p)
  })
  assert.equal(midInterrupted.ok, false)
  assert.equal(midInterrupted.code, 'RATE_LIMITED')
  assert.ok(midInterrupted.partialResult, '已查 2 张后中断应保留 partialResult')
  assert.equal(midInterrupted.partialResult.probedCount, 2)
  assert.equal(midInterrupted.partialResult.skippedEmptyCount, 2)
  assert.equal(midInterrupted.partialResult.allEmpty, false, '中途 429 即使已查项全无货也绝不可置 allEmpty: true')
  assert.ok(midProgress.filter((p) => p.partialResult).every((p) => p.partialResult.allEmpty === false))
  assert.deepEqual(midSearchedTypes, ['典狱长', '背叛者', '绅士之风'])

  // 续查（forceRefresh: false）：前 2 张 0 挂单槽位直接复用 subQueryCache，零重复请求
  allowAfter429 = true
  const resumed = await midService.runMarketQuery({
    strategyId: 'ch19_25_corrupted_card',
    topK: 4,
    resume: true
  })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.reusedSubQueryCount, 2, '已核验的 2 张 0 挂单槽位续查必须命中缓存零重查')
  assert.equal(resumed.allEmpty, false)
  assert.equal(resumed.skippedEmptyCount, 2)
  assert.equal(resumed.items.length, 4)
  assert.deepEqual(
    midSearchedTypes,
    ['典狱长', '背叛者', '绅士之风', '绅士之风', '听天由命', '金刚狼', '盛宴']
  )

  // 4. P1-2：有 L1 估价但实查无货（noListings: true）不得被 L1 估价或 L1 15套/单价覆盖
  const cardWithL1ButNoListings = {
    nameCn: '典狱长',
    nameEn: 'The Warden',
    stackSize: 4,
    l1UnitChaos: 0.5,
    l1SetChaos: 2,
    l1X15Chaos: 30,
    verified: true,
    noListings: true,
    setChaos: null,
    x15Chaos: null
  }
  assert.equal(formatChallengePickItemPrice(cardWithL1ButNoListings, { isEn: false, resultTier: 'L2' }), '暂无挂单')
  assert.equal(formatChallengePickItemPrice(cardWithL1ButNoListings, { isEn: true, resultTier: 'L2' }), 'No listings')
  assert.equal(formatChallengePickItemMeta(cardWithL1ButNoListings, { strategyId: 'ch19_25_corrupted_card', isEn: false }), '4张/套')
  assert.equal(formatChallengePickItemMeta(cardWithL1ButNoListings, { strategyId: 'ch19_25_corrupted_card', isEn: true }), '4/set')

  const taintedWithL1ButNoListings = {
    nameCn: '污秽护甲片',
    quantity: 20,
    l1UnitChaos: 1.5,
    l1TotalChaos: 30,
    verified: true,
    noListings: true,
    unitChaos: null,
    totalChaos: null
  }
  assert.equal(formatChallengePickItemPrice(taintedWithL1ButNoListings, { isEn: false, resultTier: 'L2' }), '暂无挂单')
  assert.equal(formatChallengePickItemMeta(taintedWithL1ButNoListings, { strategyId: 'ch25_tainted_currency', isEn: false }), '×20')

  // 未核验项（verified: false）仍正常回退展示 L1 参考价
  const unverifiedMapWithL1 = {
    nameCn: '阿兹里的秘宝库',
    l1Chaos: 6,
    verified: false,
    robustChaos: null
  }
  assert.equal(formatChallengePickItemPrice(unverifiedMapWithL1, { isEn: false, resultTier: 'L2' }), '~6 C')

  // 摘要行防冲突校验：partial 或 probedCount === 0 绝不显示「均无在售挂单」
  const partialSummary = formatCorruptedCardSummaryLine({
    totalPoolCount: 109,
    probedCount: 2,
    skippedEmptyCount: 2,
    allEmpty: true,
    partial: true
  })
  assert.ok(!partialSummary.includes('均无在售挂单'))
  const zeroProbedSummary = formatCorruptedCardSummaryLine({
    totalPoolCount: 109,
    probedCount: 0,
    allEmpty: true,
    partial: false
  })
  assert.ok(!zeroProbedSummary.includes('均无在售挂单'))
  const fullEmptySummary = formatCorruptedCardSummaryLine({
    totalPoolCount: 109,
    probedCount: 8,
    allEmpty: true,
    partial: false
  })
  assert.ok(fullEmptySummary.includes('已核验 8 张常见腐化命运卡'))

  // 5. P2-1 + 国际服全量 L1 排序回归：低价卡严格按整套价升序，高价无张数卡（The Fiend 912C）垫底不在前排
  const intlCatalog = {
    provider: 'poe.ninja',
    chaosPerDivine: 150,
    indexes: {
      exactByName: {
        'the explorer': { chaosValue: 0.25 }, // 6张 -> 1.5C/套
        'the warden': { chaosValue: 0.5 },    // 4张 -> 2C/套
        'the gentleman': { chaosValue: 0.6 }, // 4张 -> 2.4C/套
        'the fiend': { chaosValue: 912.75 }   // 无张数但单张 > 40C -> 桶 3 垫底
      },
      uniques: {},
      uniqueMaps: {},
      maps: {},
      gems: {}
    }
  }
  const intlService = new ChallengeMarketQueryService({
    server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
    poeNinjaPriceProvider: { getCachedCatalogSync: () => intlCatalog },
    auth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: '' }) },
    waitImpl: async () => {}
  })
  const intlL1 = await intlService.getL1Overview({ strategyId: 'ch19_25_corrupted_card', lang: 'en' })
  assert.equal(intlL1.ok, true)
  assert.deepEqual(
    intlL1.items.slice(0, 3).map((c) => c.nameEn),
    ['The Explorer', 'The Warden', 'The Gentleman']
  )
  assert.ok(!intlL1.items.some((c) => c.nameEn === 'The Fiend'))
})

test('#28.8 法瑞尔与 #13.9 猎魔首领双服端到端查询：L0/L1/L2 均命中大地巨虎 / Farric Tiger Alpha（81+）', async () => {
  const makeBeastCatalog = (exactByName) => ({
    provider: 'test',
    chaosPerDivine: 150,
    indexes: {
      exactByName,
      uniques: {},
      uniqueMaps: {},
      maps: {},
      gems: {}
    }
  })
  const cnBeastCatalog = makeBeastCatalog({
    '大地巨虎': { chaosValue: 18 },
    '大地初子 法瑞尔': { chaosValue: 99 }
  })
  const intlBeastCatalog = makeBeastCatalog({
    'farric tiger alpha': { chaosValue: 22 },
    'farrul, first of the plains': { chaosValue: 99 }
  })
  const other28SubIds = CH28_LEAGUE_BOSSES.filter((b) => b.subId !== '28.8').map((b) => b.subId)

  for (const cfg of [
    {
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      league: 'S31赛季',
      catalog: cnBeastCatalog,
      expectedStatus: 'securable',
      expectedType: '大地巨虎',
      expectedL1Chaos: 18
    },
    {
      server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
      league: 'Covens',
      catalog: intlBeastCatalog,
      expectedStatus: 'available',
      expectedType: 'Farric Tiger Alpha',
      expectedL1Chaos: 22
    }
  ]) {
    const sentPayloads = []
    const tradeClient = createMockTradeClient({
      search({ query, seq }) {
        sentPayloads.push(query)
        return { id: `qfarrul_${cfg.server.id}_${seq}`, total: 5, result: ['b1', 'b2', 'b3', 'b4', 'b5'] }
      },
      fetch() {
        return {
          result: [1, 2, 3, 4, 5].map((n) => makeListingEntry(`b${n}`, 15 + n, 'chaos', {
            itemName: cfg.expectedType,
            hideoutToken: `ht_beast_${n}`
          }))
        }
      }
    })
    const svc = new ChallengeMarketQueryService({
      server: cfg.server,
      tradeClient,
      auth: { getStatus: () => ({ authenticated: true, league: cfg.league, accountName: '' }) },
      cnPriceDbProvider: cfg.server.id === 'cn' ? { getCachedCatalogSync: () => cfg.catalog } : null,
      poeNinjaPriceProvider: cfg.server.id === 'international' ? { getCachedCatalogSync: () => cfg.catalog } : null,
      waitImpl: async () => {}
    })

    // 1. #28.8 ch28_league_boss L1 + L2
    const l1Boss = await svc.getL1Overview({ strategyId: 'ch28_league_boss', completedSubItemIds: other28SubIds })
    assert.equal(l1Boss.ok, true)
    assert.equal(l1Boss.items.length, 1)
    assert.equal(l1Boss.items[0].subId, '28.8')
    assert.equal(l1Boss.items[0].l1TotalChaos, cfg.expectedL1Chaos)
    assert.equal(l1Boss.items[0].tickets[0].nameCn, '大地巨虎')
    assert.equal(l1Boss.items[0].tickets[0].nameEn, 'Farric Tiger Alpha')
    const decoded288Url = decodeURIComponent(l1Boss.items[0].tickets[0].tradeUrl)
    assert.ok(decoded288Url.includes(cfg.expectedType), `${cfg.server.id} #28.8 直达链接应包含 ${cfg.expectedType}`)
    assert.ok(!decoded288Url.includes('大地初子') && !decoded288Url.includes('First of the Plains'))

    const l2Boss = await svc.runMarketQuery({
      strategyId: 'ch28_league_boss',
      completedSubItemIds: other28SubIds,
      topK: 1,
      forceRefresh: true
    })
    assert.equal(l2Boss.ok, true)
    assert.equal(l2Boss.items[0].tickets[0].itemKey, 'beast:farric-tiger-alpha')

    // 2. #13.9 sub:13.9 L1 + L2
    const l1Sub = await svc.getL1Overview({ specId: 'sub:13.9' })
    assert.equal(l1Sub.ok, true)
    assert.equal(l1Sub.item.l1UnitChaos, cfg.expectedL1Chaos)
    const decoded139Url = decodeURIComponent(l1Sub.item.tradeUrl)
    assert.ok(decoded139Url.includes(cfg.expectedType), `${cfg.server.id} #13.9 直达链接应包含 ${cfg.expectedType}`)
    assert.ok(!decoded139Url.includes('大地初子') && !decoded139Url.includes('First of the Plains'))

    const l2Sub = await svc.runMarketQuery({ specId: 'sub:13.9', forceRefresh: true })
    assert.equal(l2Sub.ok, true)
    assert.equal(sentPayloads.length, 2)
    for (const payload of sentPayloads) {
      assert.equal(payload.query.status.option, cfg.expectedStatus)
      assert.equal(payload.query.name, undefined)
      assert.equal(payload.query.type, cfg.expectedType)
      assert.equal(payload.query.filters.type_filters.filters.category.option, 'monster.beast')
      assert.equal(payload.query.filters.misc_filters.filters.ilvl.min, 81)
    }
  }
})
