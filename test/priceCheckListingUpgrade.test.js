import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  THAUMATURGIC_DUST_LABELS,
  computeThaumaturgicDustValue,
  computeUniqueDustForModel,
  computeUniqueDustForTradeItem,
  getThaumaturgicDustLabel
} from '../electron/modules/priceCheck/disenchantDust.js'
import { buildListingItemPreview } from '../electron/modules/priceCheck/listingPreview.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { PRICE_CHECK_OVERLAY_CLOSE_REASONS } from '../electron/modules/priceCheck/overlayFocus.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'

const source = (relativePath) => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

test('奇术之尘官方多语言译名严格对齐且不包含非官方译名', () => {
  assert.equal(THAUMATURGIC_DUST_LABELS.cn, '奇术之尘')
  assert.equal(THAUMATURGIC_DUST_LABELS.tw, '奇術魔塵')
  assert.equal(THAUMATURGIC_DUST_LABELS.en, 'Thaumaturgic Dust')
  assert.equal(getThaumaturgicDustLabel('cn'), '奇术之尘')
  assert.equal(getThaumaturgicDustLabel('tw'), '奇術魔塵')
  assert.equal(getThaumaturgicDustLabel('en'), 'Thaumaturgic Dust')

  const overlayVue = source('src/domains/priceCheck/PriceCheckOverlayView.vue')
  const cardVue = source('src/domains/priceCheck/ListingItemPreviewCard.vue')
  assert.doesNotMatch(overlayVue, /秘术奇珍/)
  assert.doesNotMatch(cardVue, /秘术奇珍/)
})

test('奇术之尘精确整数公式、物等夹紧、品质/影响/腐化基底与同名底材消歧验证', () => {
  // 赌神芬多 (Ventor's Gamble) val = 8.29，与 PoEDB Kingsmarch 表格逐位核对
  assert.equal(computeThaumaturgicDustValue({ baseVal: 8.29, itemLevel: 84, quality: 0 }), 20725)
  assert.equal(computeThaumaturgicDustValue({ baseVal: 8.29, itemLevel: 84, quality: 20 }), 29015)
  assert.equal(computeThaumaturgicDustValue({ baseVal: 8.29, itemLevel: 100, quality: 0 }), 20725)
  assert.equal(computeThaumaturgicDustValue({ baseVal: 8.29, itemLevel: 60, quality: 0 }), 1035)
  assert.equal(computeThaumaturgicDustValue({ baseVal: 8.29, itemLevel: 84, quality: 20, influencesCount: 1, corruptedImplicitsCount: 1 }), 49740)

  // 同名中文传奇「时空扭曲」按底材精确消歧
  const amulet = computeUniqueDustForTradeItem({
    frameType: 3,
    name: '时空扭曲',
    typeLine: '青玉护身符',
    baseType: '青玉护身符',
    ilvl: 84,
    extended: { category: 'accessories' }
  }, { priceAmount: 10, priceCurrency: 'chaos' })
  assert.equal(amulet?.currentDust, 13300)
  assert.equal(amulet?.q20Dust, 18620)
  assert.equal(amulet?.dustPerChaos, 1330)

  const ring = computeUniqueDustForTradeItem({
    frameType: 3,
    name: '时空扭曲',
    typeLine: '月光石戒指',
    baseType: '月光石戒指',
    ilvl: 84,
    extended: { category: 'accessories' }
  }, { priceAmount: 1, priceCurrency: 'divine', dcRate: { value: 150 } })
  assert.equal(ring?.currentDust, 5075)
  assert.equal(ring?.chaosEquivalent, 150)
  assert.equal(ring?.dustPerChaos, 34)

  // 不可打品质的传奇（卡兰德之触 / 已腐化装备）不显示 q20Dust
  const kalandra = computeUniqueDustForTradeItem({
    frameType: 3,
    name: "Kalandra's Touch",
    baseType: 'Ring',
    ilvl: 84,
    duplicated: true,
    extended: { category: 'accessories' }
  })
  assert.equal(kalandra?.currentDust, 1430000)
  assert.equal(kalandra?.q20Dust, undefined)
})

test('奇术之尘严格按装备大类白名单过滤：药剂/珠宝/星团/地图/稀有装备均返回 null', () => {
  const blockedItems = [
    { frameType: 3, name: '守望之眼', baseType: '三相珠宝', ilvl: 86, extended: { category: 'jewels' } },
    { frameType: 3, name: '妄想症', baseType: '中型星团珠宝', ilvl: 84, extended: { category: 'jewels' } },
    { frameType: 3, name: '瓶中信仰', baseType: '硫磺药剂', ilvl: 85, extended: { category: 'flasks' } },
    { frameType: 3, name: '脑层【仿品】', baseType: '地图', ilvl: 83, extended: { category: 'maps' } },
    { frameType: 2, name: '毁灭之握', baseType: '金光戒指', ilvl: 85, extended: { category: 'accessories' } },
    { frameType: 3, name: '赌神芬多', baseType: '金光戒指', ilvl: 85, identified: false, extended: { category: 'accessories' } }
  ]
  for (const item of blockedItems) {
    assert.equal(computeUniqueDustForTradeItem(item), null, `应过滤不可分解物品：${item.name}`)
  }

  // 当前查价模型（model）白名单验证
  const validModel = {
    item: { rarity: '传奇', name: '赌神芬多', baseType: '金光戒指', category: '戒指', itemLevel: 85, quality: 0, influences: ['shaper'], corrupted: false },
    identity: { name: '赌神芬多', type: '金光戒指', category: 'accessory.ring' },
    facts: { identified: true, corrupted: false, searing: false, tangled: false },
    stats: []
  }
  const modelDust = computeUniqueDustForModel(validModel)
  assert.equal(modelDust?.currentDust, 31085)
  assert.equal(modelDust?.q20Dust, 39375)

  const jewelModel = {
    item: { rarity: '传奇', name: '守望之眼', baseType: '三相珠宝', category: '珠宝', itemLevel: 86, quality: 0, influences: [] },
    identity: { name: '守望之眼', type: '三相珠宝', category: 'jewel' },
    facts: { identified: true },
    stats: []
  }
  assert.equal(computeUniqueDustForModel(jewelModel), null)
})

test('挂单装备属性预览提取：含分组词缀、Tier、Roll 区间、标记清洗、奇术之尘与国际服汉化回填', () => {
  const cnEntry = {
    id: 'listing-ventor',
    listing: {
      price: { amount: 12, currency: 'chaos' }
    },
    item: {
      frameType: 3,
      name: '<<set:MS>>赌神芬多',
      typeLine: '金光戒指',
      baseType: '金光戒指',
      ilvl: 85,
      corrupted: true,
      properties: [{ name: '品质（抗性词缀）', values: [['+20%', 1]], type: 6 }],
      implicitMods: ['物品稀有度提高 14%'],
      explicitMods: [
        '+48 最大生命',
        '物品数量提高 9%',
        '-12% 火焰抗性'
      ],
      extended: {
        category: 'accessories',
        mods: {
          implicit: [{ name: '', tier: '', magnitudes: [{ hash: 'implicit.stat_3917489142', min: '6', max: '15' }] }],
          explicit: [
            { name: '', tier: '', magnitudes: [{ hash: 'explicit.stat_3299347043', min: '0', max: '60' }] },
            { name: '', tier: '', magnitudes: [{ hash: 'explicit.stat_2923486259', min: '-10', max: '10' }] },
            { name: '', tier: '', magnitudes: [{ hash: 'explicit.stat_3372524247', min: '-25', max: '50' }] }
          ]
        },
        hashes: {
          implicit: [['implicit.stat_3917489142', [0]]],
          explicit: [
            ['explicit.stat_3299347043', [0]],
            ['explicit.stat_2923486259', [1]],
            ['explicit.stat_3372524247', [2]]
          ]
        }
      }
    }
  }

  const cnPreview = buildListingItemPreview(cnEntry, { serverMode: 'cn', language: 'cn' })
  assert.equal(cnPreview.name, '赌神芬多')
  assert.equal(cnPreview.rarity, 'unique')
  assert.equal(cnPreview.quality, 20)
  assert.equal(cnPreview.flags[0].key, 'corrupted')
  assert.equal(cnPreview.modGroups.length, 2)
  assert.deepEqual(cnPreview.modGroups[1].mods[1].ranges, ['-10–10'])
  assert.equal(cnPreview.modGroups[1].mods[1].statId, 'explicit.stat_2923486259')
  assert.equal(cnPreview.modGroups[1].mods[1].rollPercent, 95)
  assert.equal(cnPreview.dust?.currentDust, 29015)
  assert.equal(cnPreview.dust?.dustPerChaos, 2418)

  // 国际服英文挂单 + 简中汉化回填 + 稀有黄装 Tier 与武器 DPS
  const mockResolver = {
    localize(text, { locale } = {}) {
      if (locale !== 'cn') return text
      const map = {
        'Steel Ring': '合金戒指',
        '+78 to maximum Life': '+78 最大生命',
        '+44% to Cold Resistance': '+44% 冰霜抗性'
      }
      return map[text] || text
    }
  }
  const intlEntry = {
    id: 'listing-intl-rare',
    listing: { price: { amount: 2, currency: 'divine' } },
    item: {
      frameType: 2,
      name: 'Miracle Band',
      typeLine: 'Steel Ring',
      baseType: 'Steel Ring',
      ilvl: 86,
      explicitMods: ['+78 to maximum Life', '+44% to Cold Resistance', 'Unmapped Custom Line'],
      extended: {
        category: 'accessories',
        mods: {
          explicit: [
            { name: 'Virile', tier: 'P1', magnitudes: [{ hash: 'explicit.stat_3299347043', min: '70', max: '79' }] },
            { name: 'of the Polar Bear', tier: 'S2', magnitudes: [{ hash: 'explicit.stat_4220027924', min: '42', max: '45' }] },
            { name: '', tier: '', magnitudes: [] }
          ]
        },
        hashes: {
          explicit: [
            ['explicit.stat_3299347043', [0]],
            ['explicit.stat_4220027924', [1]],
            ['explicit.stat_unknown', [2]]
          ]
        }
      }
    }
  }

  const intlPreview = buildListingItemPreview(intlEntry, {
    serverMode: 'international',
    language: 'cn',
    localizationResolver: mockResolver
  })
  assert.equal(intlPreview.typeLine, '合金戒指')
  assert.equal(intlPreview.modGroups[0].mods[0].text, '+78 最大生命')
  assert.equal(intlPreview.modGroups[0].mods[0].tier, 'P1')
  assert.deepEqual(intlPreview.modGroups[0].mods[0].ranges, ['70–79'])
  assert.equal(intlPreview.modGroups[0].mods[1].text, '+44% 冰霜抗性')
  assert.equal(intlPreview.modGroups[0].mods[1].tier, 'S2')
  // 未命中汉化时安全回退英文
  assert.equal(intlPreview.modGroups[0].mods[2].text, 'Unmapped Custom Line')
  // 稀有装备不显示奇术之尘
  assert.equal(intlPreview.dust, undefined)
})

test('PriceCheckService：剔除 overlay IPC 冗余 rawEntries、透传 hasHideoutToken，并验证一键进藏身处与过期令牌刷新重试', async () => {
  const closedReasons = []
  let overlayState = null
  const travelCalls = []
  const fetchCalls = []

  const overlay = {
    create(snapshot) { overlayState = structuredClone(snapshot) },
    update(snapshot) { overlayState = { ...(overlayState || {}), ...structuredClone(snapshot) } },
    getState() { return overlayState ? structuredClone(overlayState) : null },
    close(reason) { closedReasons.push(reason) }
  }

  let failFirstExpired = true
  const client = {
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    clearCache() {},
    async fetch(queryId, ids) {
      fetchCalls.push({ queryId, ids })
      if (ids[0] === 'listing-expired') {
        return { result: [{ id: 'listing-expired', listing: { hideout_token: 'tok_refreshed_ok' } }] }
      }
      if (ids[0] === 'listing-sold') {
        return { result: [] }
      }
      return { result: [] }
    },
    async travelToHideout(token) {
      travelCalls.push(token)
      if (token === 'tok_expired' && failFirstExpired) {
        failFirstExpired = false
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '国服交易接口返回 HTTP 400', { status: 400 })
      }
      if (token === 'tok_rate_limit') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '国服交易接口已限制请求频率，请在 5 秒后重试', { retryAfter: 5 })
      }
      return { success: true }
    }
  }

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'MyAccount' }) },
    client,
    catalog: { items: [], stats: [], currencyLabels: { chaos: '混沌石', divine: '神圣石' } },
    catalogStatus: { provider: 'official', gameVersion: '3.30.0', counts: { stats: 0 } },
    overlay
  })
  service.updateRuntime({ enabled: true, league: 'S30' })

  const sampleModel = {
    item: { rarity: '传奇', name: '赌神芬多', baseType: '金光戒指', category: '戒指', itemLevel: 85, quality: 0, influences: [] },
    identity: { name: '赌神芬多', type: '金光戒指', category: 'accessory.ring' },
    facts: { identified: true, corrupted: false },
    stats: []
  }
  const rawEntries = [
    {
      id: 'listing-ok',
      item: { frameType: 3, name: '赌神芬多', typeLine: '金光戒指', ilvl: 85, explicitMods: ['+45 最大生命'], extended: { category: 'accessories' } },
      listing: {
        indexed: new Date().toISOString(),
        method: 'securable',
        hideout_token: 'tok_direct_1',
        whisper: '@Seller1 hi',
        price: { amount: 10, currency: 'chaos' },
        account: { name: 'Seller1', online: {} }
      }
    },
    {
      id: 'listing-expired',
      item: { frameType: 3, name: '赌神芬多', typeLine: '金光戒指', ilvl: 84, explicitMods: ['+30 最大生命'], extended: { category: 'accessories' } },
      listing: {
        indexed: new Date().toISOString(),
        method: 'psapi',
        hideout_token: 'tok_expired',
        whisper: '@Seller2 hi',
        price: { amount: 15, currency: 'chaos' },
        account: { name: 'Seller2', online: {} }
      }
    },
    {
      id: 'listing-no-token',
      item: { frameType: 3, name: '赌神芬多', typeLine: '金光戒指', ilvl: 84, explicitMods: ['+20 最大生命'], extended: { category: 'accessories' } },
      listing: {
        indexed: new Date().toISOString(),
        whisper: '@Seller3 hi',
        price: { amount: 20, currency: 'chaos' },
        account: { name: 'Seller3', online: {} }
      }
    },
    {
      id: 'listing-rl',
      item: { frameType: 3, name: '赌神芬多', typeLine: '金光戒指', ilvl: 84, extended: { category: 'accessories' } },
      listing: {
        hideout_token: 'tok_rate_limit',
        price: { amount: 25, currency: 'chaos' },
        account: { name: 'Seller4', online: {} }
      }
    }
  ]

  const result = service.createResult('q_test_123', 4, rawEntries, 'S30', sampleModel)
  service.latest = {
    league: 'S30',
    model: sampleModel,
    result,
    rawEntries,
    remainingResultIds: []
  }
  service.updateOverlay({ status: 'ready', ...service.latest })

  // 1. 验证 overlaySnapshot 剔除了 rawEntries，但包含 itemDust、itemPreview 与 hasHideoutToken
  const snap = overlay.getState()
  assert.equal(snap.rawEntries, undefined, '发往浮窗的快照不应包含冗余 rawEntries')
  assert.equal(snap.itemDust?.currentDust, 20725)
  assert.equal(snap.itemDust?.q20Dust, 29015)
  assert.equal(snap.result.listings[0].hasHideoutToken, true)
  assert.equal(snap.result.listings[0].itemPreview?.dust?.currentDust, 20725)
  assert.equal(snap.result.listings[2].hasHideoutToken, false)

  // 2. 直接携带有效 hideout_token 前往藏身处：成功后关闭浮窗并归还焦点
  const r1 = await service.travelToHideout({ listingId: 'listing-ok', queryId: 'q_test_123' })
  assert.deepEqual(r1, { travelled: true, refreshedToken: false })
  assert.equal(travelCalls[0], 'tok_direct_1')
  assert.equal(closedReasons.at(-1), PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)

  // 3. 令牌 400 过期时自动 fetch 刷新令牌并重试成功
  const r2 = await service.travelToHideout({ listingId: 'listing-expired', queryId: 'q_test_123' })
  assert.deepEqual(r2, { travelled: true, refreshedToken: true })
  assert.deepEqual(fetchCalls[0], { queryId: 'q_test_123', ids: ['listing-expired'] })
  assert.equal(travelCalls.at(-1), 'tok_refreshed_ok')
  assert.equal(closedReasons.length, 2)

  // 4. 挂单已售出/无令牌：不关闭浮窗并抛出清晰中文错误
  await assert.rejects(
    () => service.travelToHideout({ listingId: 'listing-sold', queryId: 'q_test_123' }),
    /已售出或暂不支持直接前往藏身处/
  )
  assert.equal(closedReasons.length, 2)

  // 5. 触发 429 频控：不关闭浮窗并透传频控错误
  await assert.rejects(
    () => service.travelToHideout({ listingId: 'listing-rl', queryId: 'q_test_123' }),
    /限制请求频率/
  )
  assert.equal(closedReasons.length, 2)
})

test('serverIpcPolicy 双服均放行 price-check-travel-to-hideout 且前端布局符合规范', () => {
  assert.equal(serverChannelFailure({ id: 'cn', capabilities: {} }, 'price-check-travel-to-hideout', false, []), null)
  assert.equal(serverChannelFailure({ id: 'international', capabilities: {} }, 'price-check-travel-to-hideout', false, []), null)

  const overlayVue = source('src/domains/priceCheck/PriceCheckOverlayView.vue')
  // 挂单列表仅保留 6 列：价格 | 物等 | 状态 | 时间 | 卖家 | 藏身处（移除最右侧复制私聊列）
  assert.match(overlayVue, /<div class="listing-head">\s*<span>价格<\/span><span[^>]*>物等<\/span><span[^>]*>状态<\/span><span[^>]*>时间<\/span><span>卖家<\/span><span[^>]*>藏身处<\/span>\s*<\/div>/)
  assert.match(overlayVue, /进藏身处/)
  assert.match(overlayVue, /travel-unavailable/)
  assert.match(overlayVue, /普通在线挂单暂不支持直传藏身处/)
  assert.doesNotMatch(overlayVue, /复制私聊|handleCopyWhisper|copyWhisper|copiedListingId|copy-placeholder/)
  // 严禁在查价浮窗中使用 forward 穿透
  assert.doesNotMatch(overlayVue, /setIgnoreMouseEvents/)
})
