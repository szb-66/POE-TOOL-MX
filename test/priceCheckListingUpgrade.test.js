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
  assert.deepEqual(cnPreview.modGroups[1].mods[1].ranges, ['-10~10'])
  assert.equal(cnPreview.modGroups[1].mods[1].inlineText, '物品数量提高 9(-10~10)%')
  assert.equal(cnPreview.modGroups[1].mods[1].statId, 'explicit.stat_2923486259')
  assert.equal(cnPreview.modGroups[1].mods[1].rollPercent, 95)
  assert.equal(cnPreview.modGroups[1].mods[2].inlineText, '-12(-25~50)% 火焰抗性')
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
  assert.equal(intlPreview.modGroups[0].mods[0].inlineText, '+78(70-79) 最大生命')
  assert.equal(intlPreview.modGroups[0].mods[0].tier, 'P1')
  assert.equal(intlPreview.modGroups[0].mods[0].tierLabel, '前缀 T1')
  assert.equal(intlPreview.modGroups[0].mods[0].tierRank, 1)
  assert.deepEqual(intlPreview.modGroups[0].mods[0].ranges, ['70-79'])
  assert.equal(intlPreview.modGroups[0].mods[1].text, '+44% 冰霜抗性')
  assert.equal(intlPreview.modGroups[0].mods[1].inlineText, '+44(42-45)% 冰霜抗性')
  assert.equal(intlPreview.modGroups[0].mods[1].tier, 'S2')
  assert.equal(intlPreview.modGroups[0].mods[1].tierLabel, '后缀 T2')
  assert.equal(intlPreview.modGroups[0].mods[1].tierRank, 2)
  // 未命中汉化时安全回退英文
  assert.equal(intlPreview.modGroups[0].mods[2].text, 'Unmapped Custom Line')
  // 稀有装备不显示奇术之尘
  assert.equal(intlPreview.dust, undefined)
})

test('真实官方 /api/trade/fetch 对象化词缀结构：无 extended.mods 时精准提取前/后缀 T 级、内联数值区间与 Two-Toned Boots 汉化消歧', () => {
  const mockResolver = {
    localize(text, { locale, tables, ids } = {}) {
      if (locale !== 'cn') return text
      // 模拟真实 baseitemtypes 中 Two-Toned Boots 因 3 变体同名导致不传 ids 时返回原文
      if (text === 'Two-Toned Boots') {
        if (ids?.includes('Metadata/Items/Armours/Boots/BootsAtlas1')) return '异色鞋(冰闪)'
        if (ids?.includes('Metadata/Items/Armours/Boots/BootsAtlas2')) return '异色鞋 (火冰)'
        if (ids?.includes('Metadata/Items/Armours/Boots/BootsAtlas3')) return '异色鞋 (火闪)'
        if (tables?.includes('achievementitems')) return '异色鞋'
        return text
      }
      const map = {
        'Omen Wand': '预兆法杖',
        'Citadel Bow': '城塞弓',
        'Gold Ring': '金光戒指',
        "Ventor's Gamble": '赌神芬多',
        '+16% to Cold and Lightning Resistances': '+16% 冰霜与闪电抗性',
        '+14% chance to Suppress Spell Damage': '法术伤害压制率 +14%',
        '94% increased Evasion and Energy Shield': '该装备的闪避与能量护盾提高 94%',
        '+123 to maximum Life': '+123 最大生命',
        'Regenerate 74.3 Life per second': '每秒再生 74.3 生命',
        '+13% to Item Rarity': '物品稀有度 +13%',
        '14% increased Movement Speed': '移动速度加快 14%',
        '41% increased Armour and Evasion': '该装备的护甲与闪避提高 41%',
        '+1 to Level of all Spell Skill Gems': '所有法术主动技能石等级 +1',
        'Adds 29 to 48 Fire Damage to Spells': '给法术附加 29 到 48 点火焰伤害',
        'Adds 2 to 11 Lightning Damage': '附加 2 到 11 点闪电伤害',
        '203% increased Physical Damage': '物理伤害提高 203%',
        '13% increased Cast Speed': '施法速度加快 13%',
        '+15% to Item Rarity': '物品稀有度 +15%',
        '+21 to maximum Life': '+21 最大生命',
        '+26% to Item Rarity': '物品稀有度 +26%',
        '+4% to Fire Resistance': '+4% 火焰抗性',
        '-9% to Cold Resistance': '-9% 冰霜抗性',
        '14% reduced Mana Reservation Efficiency of Skills': '技能的魔力保留效能降低 14%'
      }
      return map[text] || text
    },
    aliasesFor(text) {
      if (text === 'Two-Toned Boots') {
        return ['Two-Toned Boots', '异色鞋', '異色鞋', '异色鞋 (火闪)', '异色鞋 (火冰)', '异色鞋(冰闪)']
      }
      return [text]
    }
  }

  // 1. 复刻真机国际服稀有鞋 Corpse Spur / Two-Toned Boots（完整真实对象化结构，无 extended.mods）
  const realBootsEntry = {
    id: 'real-intl-two-toned-boots',
    listing: { price: { amount: 2, currency: 'divine' } },
    item: {
      frameType: 2,
      name: 'Corpse Spur',
      typeLine: 'Two-Toned Boots',
      baseType: 'Two-Toned Boots',
      ilvl: 85,
      sockets: [
        { group: 0, attr: 'D', sColour: 'G' },
        { group: 0, attr: 'D', sColour: 'G' },
        { group: 0, attr: 'I', sColour: 'B' },
        { group: 0, attr: 'I', sColour: 'B' }
      ],
      implicitMods: [
        {
          description: '+16% to Cold and Lightning Resistances',
          domain: 'implicit',
          hash: 'stat.implicit.stat_4277795662',
          mods: [{ level: 78, magnitudes: [{ min: '16', max: '20' }] }]
        }
      ],
      explicitMods: [
        {
          description: '41% increased Armour and Evasion',
          flags: { fractured: true },
          domain: 'fractured',
          hash: 'stat.fractured.stat_2451402625',
          mods: [{ name: "Mammoth's", tier: 'P1', level: 78, magnitudes: [{ min: '39', max: '42' }] }]
        },
        {
          description: '+14% chance to Suppress Spell Damage',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3680664274',
          mods: [{ name: 'of Snuffing', tier: 'S1', level: 85, magnitudes: [{ min: '13', max: '14' }] }]
        },
        {
          description: '94% increased Evasion and Energy Shield',
          domain: 'explicit',
          hash: 'stat.explicit.stat_1999113824',
          mods: [{ name: 'Illusory', tier: 'P1', level: 84, magnitudes: [{ min: '92', max: '100' }] }]
        },
        {
          description: '+123 to maximum Life',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3299347043',
          mods: [{ name: 'Rapturous', tier: 'P1', level: 86, magnitudes: [{ min: '120', max: '129' }] }]
        },
        {
          description: 'Regenerate 74.3 Life per second',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3325883026',
          mods: [{ name: 'of the Phoenix', tier: 'S1', level: 74, magnitudes: [{ min: '64.1', max: '96' }] }]
        },
        {
          description: '+13% to [PlayerItemRarity|Item Rarity]',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3917489142',
          mods: [{ name: 'of Excavation', tier: 'S5', level: 30, magnitudes: [{ min: '11', max: '15' }] }]
        },
        {
          description: '14% increased Movement Speed',
          flags: { crafted: true },
          domain: 'crafted',
          hash: 'stat.crafted.stat_2250533757',
          mods: [{ name: 'Upgraded', tier: 'R2', level: 40, magnitudes: [{ min: '13', max: '15' }] }]
        }
      ],
      extended: {
        ev: 314,
        es: 65,
        base_defence_percentile: 49,
        hashes: {
          implicit: [['implicit.stat_4277795662', [0]]],
          explicit: [['explicit.stat_3680664274', [0]]]
        }
      }
    }
  }

  const bootsPreview = buildListingItemPreview(realBootsEntry, {
    serverMode: 'international',
    language: 'cn',
    localizationResolver: mockResolver
  })
  assert.equal(bootsPreview.typeLine, '异色鞋（冰闪）')
  const implicitGroup = bootsPreview.modGroups.find((g) => g.type === 'implicit')
  const nonBaseMods = bootsPreview.modGroups
    .filter((g) => g.type !== 'implicit' && g.type !== 'enchant')
    .flatMap((g) => g.mods.map((mod) => ({ groupType: g.type, ...mod })))

  assert.equal(implicitGroup.mods[0].inlineText, '+16(16-20)% 冰霜与闪电抗性')
  assert.equal(implicitGroup.mods[0].statId, 'implicit.stat_4277795662')

  // 显式词缀区块严格「前缀在前（破裂前 -> 自然前 -> 工艺前）、后缀在后」且同组内顺序稳定
  assert.equal(nonBaseMods.length, 7)
  assert.equal(nonBaseMods[0].groupType, 'fractured')
  assert.equal(nonBaseMods[0].tierLabel, '前缀 T1')
  assert.equal(nonBaseMods[0].inlineText, '该装备的护甲与闪避提高 41(39-42)%')

  assert.equal(nonBaseMods[1].groupType, 'explicit')
  assert.equal(nonBaseMods[1].tierLabel, '前缀 T1')
  assert.equal(nonBaseMods[1].inlineText, '该装备的闪避与能量护盾提高 94(92-100)%')

  assert.equal(nonBaseMods[2].groupType, 'explicit')
  assert.equal(nonBaseMods[2].tierLabel, '前缀 T1')
  assert.equal(nonBaseMods[2].inlineText, '+123(120-129) 最大生命')

  assert.equal(nonBaseMods[3].groupType, 'crafted')
  assert.equal(nonBaseMods[3].craftedBadgeLabel, '前缀·工艺')
  assert.equal(nonBaseMods[3].inlineText, '移动速度加快 14(13-15)%')

  assert.equal(nonBaseMods[4].groupType, 'explicit')
  assert.equal(nonBaseMods[4].tierLabel, '后缀 T1')
  assert.equal(nonBaseMods[4].tierRank, 1)
  assert.equal(nonBaseMods[4].statId, 'explicit.stat_3680664274')
  assert.equal(nonBaseMods[4].inlineText, '法术伤害压制率 +14(13-14)%')

  assert.equal(nonBaseMods[5].groupType, 'explicit')
  assert.equal(nonBaseMods[5].tierLabel, '后缀 T1')
  assert.equal(nonBaseMods[5].inlineText, '每秒再生 74.3(64.1-96) 生命')

  assert.equal(nonBaseMods[6].groupType, 'explicit')
  assert.equal(nonBaseMods[6].tierLabel, '后缀 T5')
  assert.equal(nonBaseMods[6].tierRank, 5)
  assert.equal(nonBaseMods[6].inlineText, '物品稀有度 +13(11-15)%')

  // 无防御/基底提示的未鉴定 Two-Toned Boots 也能安全回退为“异色鞋”
  const unidBoots = buildListingItemPreview({
    id: 'unid-two-toned',
    item: { frameType: 2, typeLine: 'Two-Toned Boots', baseType: 'Two-Toned Boots', identified: false, ilvl: 84 }
  }, { serverMode: 'international', language: 'cn', localizationResolver: mockResolver })
  assert.equal(unidBoots.typeLine, '异色鞋')

  // 2. 真实固定单值 +1 技能石等级 T1 + 双数值点伤（含首槽固定/次槽浮动）+ 双前缀叠加 + 后缀工艺
  const realWeaponEntry = {
    id: 'real-intl-weapon',
    listing: { price: { amount: 5, currency: 'divine' } },
    item: {
      frameType: 2,
      name: 'Blood Chant',
      typeLine: 'Omen Wand',
      baseType: 'Omen Wand',
      ilvl: 84,
      explicitMods: [
        {
          description: '+1 to Level of all Spell Skill Gems',
          domain: 'explicit',
          hash: 'stat.explicit.stat_124131830',
          mods: [{ name: "Magister's", tier: 'P1', level: 55, magnitudes: [{ min: '1', max: '1' }] }]
        },
        {
          description: 'Adds 29 to 48 Fire Damage to Spells',
          domain: 'explicit',
          hash: 'stat.explicit.stat_1133016593',
          mods: [{
            name: 'Flaming',
            tier: 'P5',
            level: 33,
            magnitudes: [{ min: '22', max: '29' }, { min: '43', max: '51' }]
          }]
        },
        {
          description: 'Adds 2 to 11 Lightning Damage',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3336890334',
          mods: [{
            name: 'Humming',
            tier: 'P10',
            level: 3,
            magnitudes: [{ min: '2', max: '2' }, { min: '10', max: '11' }]
          }]
        },
        {
          description: '203% increased Physical Damage',
          domain: 'explicit',
          hash: 'stat.explicit.stat_1509134228',
          mods: [
            { name: "Emperor's", tier: 'P2', level: 73, magnitudes: [{ min: '65', max: '74' }] },
            { name: 'Cruel', tier: 'P3', level: 60, magnitudes: [{ min: '135', max: '154' }] }
          ]
        },
        {
          description: '13% increased Cast Speed',
          flags: { crafted: true },
          domain: 'crafted',
          hash: 'stat.crafted.stat_2891184298',
          mods: [{ name: 'of Craft', tier: 'R1', level: 30, magnitudes: [{ min: '10', max: '13' }] }]
        }
      ],
      extended: { dps: 128.4, pdps: 84.2, edps: 44.2 }
    }
  }

  const weaponPreview = buildListingItemPreview(realWeaponEntry, {
    serverMode: 'international',
    language: 'cn',
    localizationResolver: mockResolver
  })
  const wExplicit = weaponPreview.modGroups.find((g) => g.type === 'explicit').mods
  const wCrafted = weaponPreview.modGroups.find((g) => g.type === 'crafted').mods

  // 固定值 +1 技能石等级：显示 前缀 T1，不显示 (1-1)
  assert.equal(wExplicit[0].tierLabel, '前缀 T1')
  assert.equal(wExplicit[0].inlineText, '所有法术主动技能石等级 +1')
  assert.equal(wExplicit[0].ranges, undefined)

  // 双数值点伤：两个数值各自紧跟括号区间
  assert.equal(wExplicit[1].tierLabel, '前缀 T5')
  assert.equal(wExplicit[1].inlineText, '给法术附加 29(22-29) 到 48(43-51) 点火焰伤害')

  // 首槽固定 2-2 + 次槽浮动 10-11：绝不错位贴到 2 后面
  assert.equal(wExplicit[2].inlineText, '附加 2 到 11(10-11) 点闪电伤害')

  // 双前缀叠加：显示 前缀 T2+T3，上下界累加为 200-228
  assert.equal(wExplicit[3].tier, 'P2+P3')
  assert.equal(wExplicit[3].tierLabel, '前缀 T2+T3')
  assert.equal(wExplicit[3].tierRank, 2)
  assert.equal(wExplicit[3].inlineText, '物理伤害提高 203(200-228)%')

  // 后缀大师工艺
  assert.equal(wCrafted[0].craftedBadgeLabel, '后缀·工艺')
  assert.equal(wCrafted[0].inlineText, '施法速度加快 13(10-13)%')

  // 3. 真实 Ventor's Gamble 赌神芬多传奇戒指（正负区间 + reduced 反向 roll + 无空白 T 级 + 奇术之尘）
  const realVentorEntry = {
    id: 'real-intl-ventor',
    listing: { price: { amount: 15, currency: 'chaos' } },
    item: {
      frameType: 3,
      name: "Ventor's Gamble",
      typeLine: 'Gold Ring',
      baseType: 'Gold Ring',
      ilvl: 85,
      implicitMods: [
        {
          description: '+15% to [PlayerItemRarity|Item Rarity]',
          domain: 'implicit',
          hash: 'stat.implicit.stat_3917489142',
          mods: [{ level: 25, magnitudes: [{ min: '6', max: '15' }] }]
        }
      ],
      explicitMods: [
        {
          description: '+21 to maximum Life',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3299347043',
          mods: [{ level: 82, magnitudes: [{ min: '0', max: '60' }] }]
        },
        {
          description: '+26% to [PlayerItemRarity|Item Rarity]',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3917489142',
          mods: [{ magnitudes: [{ min: '-40', max: '40' }] }]
        },
        {
          description: '+4% to Fire Resistance',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3372524247',
          mods: [{ magnitudes: [{ min: '-25', max: '50' }] }]
        },
        {
          description: '-9% to Cold Resistance',
          domain: 'explicit',
          hash: 'stat.explicit.stat_4220027924',
          mods: [{ magnitudes: [{ min: '-25', max: '50' }] }]
        },
        {
          description: '14% reduced Mana Reservation Efficiency of Skills',
          domain: 'explicit',
          hash: 'stat.explicit.stat_4237190083',
          mods: [{ magnitudes: [{ min: '-15', max: '15' }] }]
        }
      ],
      extended: { category: 'accessories' }
    }
  }

  const ventorPreview = buildListingItemPreview(realVentorEntry, {
    serverMode: 'international',
    language: 'cn',
    localizationResolver: mockResolver
  })
  assert.equal(ventorPreview.name, '赌神芬多')
  assert.equal(ventorPreview.typeLine, '金光戒指')
  assert.equal(ventorPreview.dust?.currentDust, 20725)
  assert.equal(ventorPreview.dust?.dustPerChaos, 1382)
  const vExplicit = ventorPreview.modGroups.find((g) => g.type === 'explicit').mods
  assert.equal(vExplicit[0].tierLabel, undefined)
  assert.equal(vExplicit[0].inlineText, '+21(0-60) 最大生命')
  assert.equal(vExplicit[1].inlineText, '物品稀有度 +26(-40~40)%')
  assert.equal(vExplicit[2].inlineText, '+4(-25~50)% 火焰抗性')
  assert.equal(vExplicit[3].inlineText, '-9(-25~50)% 冰霜抗性')
  assert.equal(vExplicit[4].inlineText, '技能的魔力保留效能降低 14(-15~15)%')
  assert.equal(vExplicit[4].rollPercent, 3)

  // 4. 验证前端预览卡片已彻底移除右侧独立区间胶囊并采用内联区间 + 分级 T 级徽标
  const cardVue = source('src/domains/priceCheck/ListingItemPreviewCard.vue')
  assert.doesNotMatch(cardVue, /lpc-mod-range/)
  assert.match(cardVue, /lpc-inline-range/)
  assert.match(cardVue, /tier-t1/)
  assert.match(cardVue, /tier-t23/)
  assert.match(cardVue, /tier-low/)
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

test('显式词缀严格前后缀稳定分组排序：覆盖混排、破裂前后缀、工艺前后缀、无槽位词条、独立基底与复合词缀成组', () => {
  // 1. 复现图 1 混排输入：后缀 T1 智慧 -> 前缀×3 -> 后缀×2
  const mixedRobe = {
    id: 'mixed-robe-cn',
    item: {
      frameType: 2,
      name: '宿敌 夜幕',
      typeLine: '夜纹之袍',
      baseType: '夜纹之袍',
      ilvl: 85,
      properties: [
        { name: '品质', values: [['+24%', 1]], type: 6 },
        { name: '能量护盾', values: [['699', 1]], type: 18 },
        { name: '护甲', values: [['120', 0]], type: 16 }
      ],
      requirements: [
        { name: '等级', values: [['78', 0]] },
        { name: '智慧', values: [['254', 0]] }
      ],
      enchantMods: ['最大魔力提高 8%'],
      implicitMods: ['+12% 所有元素抗性'],
      explicitMods: [
        {
          description: '+53 智慧',
          domain: 'explicit',
          hash: 'stat.explicit.stat_int',
          mods: [{ name: '天才之', tier: 'S1', level: 82, tags: ['attribute'], magnitudes: [{ min: '51', max: '55' }] }]
        },
        {
          description: '+62 最大能量护盾',
          domain: 'explicit',
          hash: 'stat.explicit.stat_es_flat',
          mods: [{ name: '夺目的', tier: 'P3', level: 68, tags: ['defences', 'energy_shield'], magnitudes: [{ min: '62', max: '76' }] }]
        },
        {
          description: '该装备的能量护盾提高 98%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_es_pct',
          mods: [{ name: '坚不可摧的', tier: 'P2', level: 72, tags: ['defences', 'energy_shield'], magnitudes: [{ min: '92', max: '100' }] }]
        },
        {
          description: '+152 最大生命',
          domain: 'explicit',
          hash: 'stat.explicit.stat_life',
          mods: [{ name: '蓬勃的', tier: 'P3', level: 74, tags: ['life'], magnitudes: [{ min: '145', max: '159' }] }]
        },
        {
          description: '+47% 火焰抗性',
          domain: 'explicit',
          hash: 'stat.explicit.stat_fire_res',
          mods: [{ name: '提耶须之', tier: 'S1', level: 84, tags: ['elemental', 'fire', 'resistance'], magnitudes: [{ min: '46', max: '48' }] }]
        },
        {
          description: '+46% 冰霜抗性',
          domain: 'explicit',
          hash: 'stat.explicit.stat_cold_res',
          mods: [{ name: '哈斯特之', tier: 'S1', level: 84, tags: ['elemental', 'cold', 'resistance'], magnitudes: [{ min: '46', max: '48' }] }]
        }
      ],
      extended: { es: 699, ar: 120, base_defence_percentile: 15 }
    }
  }

  const robePreview = buildListingItemPreview(mixedRobe, { serverMode: 'cn', language: 'cn' })
  // 附魔与基底保持独立在前，不与显式混排
  assert.equal(robePreview.modGroups[0].type, 'enchant')
  assert.equal(robePreview.modGroups[1].type, 'implicit')
  const robeExplicit = robePreview.modGroups.filter((g) => g.type === 'explicit').flatMap((g) => g.mods)
  assert.deepEqual(
    robeExplicit.map((m) => [m.affixType, m.tier, m.text]),
    [
      ['prefix', 'P3', '+62 最大能量护盾'],
      ['prefix', 'P2', '该装备的能量护盾提高 98%'],
      ['prefix', 'P3', '+152 最大生命'],
      ['suffix', 'S1', '+53 智慧'],
      ['suffix', 'S1', '+47% 火焰抗性'],
      ['suffix', 'S1', '+46% 冰霜抗性']
    ]
  )
  // augmented 标志精确透传：品质(+24%)与护盾(699)为 augmented，护甲(120)与基底防御(15%)为普通白值
  assert.equal(robePreview.quality, 24)
  assert.equal(robePreview.qualityAugmented, true)
  const arStat = robePreview.statsSummary.find((s) => s.key === 'ar')
  const esStat = robePreview.statsSummary.find((s) => s.key === 'es')
  const pctStat = robePreview.statsSummary.find((s) => s.key === 'percentile')
  assert.equal(arStat?.augmented, undefined)
  assert.equal(esStat?.augmented, true)
  assert.equal(esStat?.label, '能量护盾')
  assert.equal(pctStat?.augmented, undefined)

  // 2. 跨类型混排：破裂后缀 + 工艺前缀 + 普通前缀 + 破裂前缀 + 复合前缀两行被隔开 + 无槽位特殊词条 + 工艺后缀
  const complexEntry = {
    id: 'complex-affix-order',
    item: {
      frameType: 2,
      name: '混沌 圣甲',
      typeLine: '夜纹之袍',
      ilvl: 86,
      explicitMods: [
        {
          description: '+45% 火焰抗性',
          flags: { fractured: true },
          domain: 'fractured',
          hash: 'stat.fractured.stat_fire',
          mods: [{ name: '岩浆之', tier: 'S2', level: 72, tags: ['elemental', 'fire', 'resistance'], magnitudes: [{ min: '42', max: '45' }] }]
        },
        {
          description: '+70 最大生命',
          flags: { crafted: true },
          domain: 'crafted',
          hash: 'stat.crafted.stat_life',
          mods: [{ name: '升级的', tier: 'P1', level: 40, tags: ['life'], magnitudes: [{ min: '55', max: '70' }] }]
        },
        {
          description: '该装备的能量护盾提高 38%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_hybrid_es',
          mods: [{ name: 'Seraphim', tier: 'P2', level: 60, tags: ['defences', 'energy_shield'], magnitudes: [{ min: '33', max: '42' }] }]
        },
        {
          description: '无槽位特殊传奇词条 A',
          domain: 'explicit',
          hash: 'stat.explicit.stat_special_a',
          mods: []
        },
        {
          description: '+131 最大生命',
          flags: { fractured: true },
          domain: 'fractured',
          hash: 'stat.fractured.stat_life_frac',
          mods: [{ name: '丰饶的', tier: 'P4', level: 64, tags: ['life'], magnitudes: [{ min: '130', max: '144' }] }]
        },
        {
          description: '晕眩和格挡回复提高 16%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_hybrid_stun',
          mods: [{ name: 'Seraphim', tier: 'P2', level: 60, tags: [], magnitudes: [{ min: '14', max: '17' }] }]
        },
        {
          description: '攻击速度加快 12%',
          flags: { crafted: true },
          domain: 'crafted',
          hash: 'stat.crafted.stat_as',
          mods: [{ name: '工艺之', tier: 'S1', level: 40, tags: ['attack', 'speed'], magnitudes: [{ min: '10', max: '12' }] }]
        },
        {
          description: '+35% 闪电抗性',
          domain: 'explicit',
          hash: 'stat.explicit.stat_light',
          mods: [{ name: '闪电之', tier: 'S3', level: 60, tags: ['elemental', 'lightning', 'resistance'], magnitudes: [{ min: '30', max: '35' }] }]
        },
        {
          description: '无槽位特殊传奇词条 B',
          domain: 'explicit',
          hash: 'stat.explicit.stat_special_b',
          mods: []
        }
      ]
    }
  }

  const complexPreview = buildListingItemPreview(complexEntry, { serverMode: 'cn', language: 'cn' })
  const orderedMods = complexPreview.modGroups.flatMap((g) => g.mods.map((m) => ({
    groupType: g.type,
    modType: m.modType,
    side: m.affixType || m.craftedAffix || 'none',
    text: m.text
  })))

  assert.deepEqual(orderedMods, [
    // 前缀区块：破裂前缀 -> 复合前缀两行紧邻成组 -> 工艺前缀
    { groupType: 'fractured', modType: 'fractured', side: 'prefix', text: '+131 最大生命' },
    { groupType: 'explicit', modType: 'explicit', side: 'prefix', text: '该装备的能量护盾提高 38%' },
    { groupType: 'explicit', modType: 'explicit', side: 'prefix', text: '晕眩和格挡回复提高 16%' },
    { groupType: 'crafted', modType: 'crafted', side: 'prefix', text: '+70 最大生命' },
    // 后缀区块：破裂后缀 -> 自然后缀 -> 工艺后缀
    { groupType: 'fractured', modType: 'fractured', side: 'suffix', text: '+45% 火焰抗性' },
    { groupType: 'explicit', modType: 'explicit', side: 'suffix', text: '+35% 闪电抗性' },
    { groupType: 'crafted', modType: 'crafted', side: 'suffix', text: '攻击速度加快 12%' },
    // 无槽位区块：保持原相对顺序
    { groupType: 'explicit', modType: 'explicit', side: 'none', text: '无槽位特殊传奇词条 A' },
    { groupType: 'explicit', modType: 'explicit', side: 'none', text: '无槽位特殊传奇词条 B' }
  ])
})

test('原生 Alt 词缀元信息行三语格式（cn/tw/en）：词缀名、等阶、标签本地化与缺失优雅降级', () => {
  const sampleItem = {
    frameType: 2,
    name: 'Bane Carapace',
    typeLine: 'Twilight Regalia',
    baseType: 'Twilight Regalia',
    ilvl: 85,
    explicitMods: [
      {
        description: '96% increased Energy Shield',
        domain: 'explicit',
        hash: 'stat.explicit.stat_es',
        mods: [{ name: 'Unassailable', tier: 'P2', tags: ['defences', 'energy_shield'], magnitudes: [{ min: '92', max: '100' }] }]
      },
      {
        description: '+45% to Fire Resistance',
        domain: 'explicit',
        hash: 'stat.explicit.stat_fire',
        mods: [{ name: 'of the Magma', tier: 'S2', tags: ['elemental', 'fire', 'resistance'], magnitudes: [{ min: '42', max: '45' }] }]
      },
      {
        description: '26% increased Stun and Block Recovery',
        domain: 'explicit',
        hash: 'stat.explicit.stat_stun',
        mods: [{ name: 'of the Lizard', tier: 'S1', tags: [], magnitudes: [{ min: '26', max: '28' }] }]
      },
      {
        description: '+65 to maximum Life',
        flags: { crafted: true },
        domain: 'crafted',
        hash: 'stat.crafted.stat_life',
        mods: [{ name: 'Upgraded', tier: 'R2', tags: ['life'], magnitudes: [{ min: '55', max: '70' }] }]
      },
      {
        description: '+131 to maximum Life',
        flags: { fractured: true },
        domain: 'fractured',
        hash: 'stat.fractured.stat_life',
        mods: [{ name: 'Vigorous', tier: 'P4', tags: ['life'], magnitudes: [{ min: '130', max: '144' }] }]
      }
    ]
  }

  const mockLocalizer = {
    localizeMod: (t, { locale }) => ({
      cn: {
        '96% increased Energy Shield': '该装备的能量护盾提高 96%',
        '+45% to Fire Resistance': '+45% 火焰抗性',
        '26% increased Stun and Block Recovery': '晕眩回复和格挡回复提高 26%',
        '+65 to maximum Life': '+65 最大生命',
        '+131 to maximum Life': '+131 最大生命'
      },
      tw: {
        '96% increased Energy Shield': '該裝備的能量護盾提高 96%',
        '+45% to Fire Resistance': '+45% 火焰抗性',
        '26% increased Stun and Block Recovery': '暈眩和格擋回復提高 26%',
        '+65 to maximum Life': '+65 最大生命',
        '+131 to maximum Life': '+131 最大生命'
      }
    }[locale]?.[t] || t),
    localizeBaseType: (t, { locale }) => (locale === 'tw' ? '暮光法衣' : '夜纹之袍'),
    localizeName: (t, { locale }) => (locale === 'tw' ? '禍害 防身甲' : '祸害 防身甲'),
    localizeModName: (t, { locale }) => ({
      cn: { Unassailable: '坚不可摧的', 'of the Magma': '岩浆之', 'of the Lizard': '玉皮之', Upgraded: '升级的', Vigorous: '丰饶的' },
      tw: { Unassailable: '堅不可摧的', 'of the Magma': '岩漿之', 'of the Lizard': '玉皮之', Upgraded: '升級的', Vigorous: '豐饒的' }
    }[locale]?.[t] || t)
  }

  const cnPreview = buildListingItemPreview({ item: sampleItem }, { serverMode: 'international', language: 'cn', listingLocalizer: mockLocalizer })
  const cnHeaders = cnPreview.modGroups.flatMap((g) => g.mods.map((m) => m.metaHeader))
  assert.deepEqual(cnHeaders, [
    '破碎的 前缀属性 "丰饶的" (等阶: 4) — 生命',
    '前缀属性 "坚不可摧的" (等阶: 2) — 防御, 能量护盾',
    '大师级 前缀属性 "升级的" — 生命',
    '后缀属性 "岩浆之" (等阶: 2) — 元素, 火焰, 抗性',
    '后缀属性 "玉皮之" (等阶: 1)'
  ])

  const twPreview = buildListingItemPreview({ item: sampleItem }, { serverMode: 'international', language: 'tw', listingLocalizer: mockLocalizer })
  const twHeaders = twPreview.modGroups.flatMap((g) => g.mods.map((m) => m.metaHeader))
  assert.deepEqual(twHeaders, [
    '已破裂 前綴屬性 "豐饒的" (階級: 4) — 生命',
    '前綴屬性 "堅不可摧的" (階級: 2) — 防禦, 能量護盾',
    '已大師工藝 前綴屬性 "升級的" — 生命',
    '後綴屬性 "岩漿之" (階級: 2) — 元素, 火焰, 抗性',
    '後綴屬性 "玉皮之" (階級: 1)'
  ])

  const enPreview = buildListingItemPreview({ item: sampleItem }, { serverMode: 'international', language: 'en', listingLocalizer: mockLocalizer })
  const enHeaders = enPreview.modGroups.flatMap((g) => g.mods.map((m) => m.metaHeader))
  assert.deepEqual(enHeaders, [
    'Fractured Prefix Modifier "Vigorous" (Tier: 4) — Life',
    'Prefix Modifier "Unassailable" (Tier: 2) — Defences, Energy Shield',
    'Master Crafted Prefix Modifier "Upgraded" — Life',
    'Suffix Modifier "of the Magma" (Tier: 2) — Elemental, Fire, Resistance',
    'Suffix Modifier "of the Lizard" (Tier: 1)'
  ])
  assert.doesNotMatch(enHeaders.join('\n'), /[\u3400-\u9fff]/u)
})

test('复合多行词缀合并唯一词缀头：覆盖地图前后缀复合词缀、跨行标签并集、旧版 extended.hashes 共享索引且保持前缀在前后缀在后', () => {
  // 1. 复现截图中的 16 阶稀有地图「凶险的轴承」：
  //    前缀 "坚定不移的" (T1) 含 2 行，后缀 "生锈之" (T1) 含 2 行，且故意打乱输入顺序验证前后缀排序 + 合并头
  const mapEntry = {
    id: 'map-compound-affix-cn',
    item: {
      frameType: 2,
      name: '凶险的轴承',
      typeLine: '地图 (16阶)',
      baseType: '地图',
      ilvl: 85,
      corrupted: true,
      implicitMods: [
        {
          description: '该区域内的传奇怪物掉落腐化物品',
          domain: 'implicit',
          hash: 'stat.implicit.stat_map_boss_corrupt',
          mods: [{ level: 1, magnitudes: [] }]
        }
      ],
      explicitMods: [
        {
          description: '玩家的护甲总降 30%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_less_armour',
          mods: [{ name: '生锈之', tier: 'S1', level: 1, magnitudes: [{ min: '30', max: '30' }] }]
        },
        {
          description: '怪物生命总增 26%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_monster_life',
          mods: [{ name: '坚定不移的', tier: 'P1', level: 1, magnitudes: [{ min: '25', max: '30' }] }]
        },
        {
          description: '玩家的格挡几率降低 40%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_less_block',
          mods: [{ name: '生锈之', tier: 'S1', level: 1, magnitudes: [{ min: '40', max: '40' }] }]
        },
        {
          description: '怪物免疫晕眩',
          domain: 'explicit',
          hash: 'stat.explicit.stat_monster_stun_immune',
          mods: [{ name: '坚定不移的', tier: 'P1', level: 1, magnitudes: [{ min: '1', max: '1' }] }]
        },
        {
          description: '怪物造成的 102% 额外物理伤害视为火焰伤害',
          domain: 'explicit',
          hash: 'stat.explicit.stat_phys_as_fire',
          mods: [{ name: '燃烧的', tier: 'P1', level: 1, magnitudes: [{ min: '90', max: '110' }] }]
        },
        {
          description: '玩家受到元素要害诅咒',
          domain: 'explicit',
          hash: 'stat.explicit.stat_ele_weakness',
          mods: [{ name: '元素要害之', tier: 'S1', level: 1, magnitudes: [] }]
        }
      ]
    }
  }

  const mapPreview = buildListingItemPreview(mapEntry, { serverMode: 'cn', language: 'cn' })
  const explicitMods = mapPreview.modGroups.find((g) => g.type === 'explicit').mods
  assert.deepEqual(
    explicitMods.map((m) => ({
      text: m.text,
      affixType: m.affixType,
      metaHeader: m.metaHeader ?? null,
      cont: Boolean(m.compoundContinuation),
      compoundKey: m.compoundKey
    })),
    [
      {
        text: '怪物生命总增 26%',
        affixType: 'prefix',
        metaHeader: '前缀属性 "坚定不移的" (等阶: 1)',
        cont: false,
        compoundKey: 'sig:explicit:坚定不移的|P1|1'
      },
      {
        text: '怪物免疫晕眩',
        affixType: 'prefix',
        metaHeader: null,
        cont: true,
        compoundKey: 'sig:explicit:坚定不移的|P1|1'
      },
      {
        text: '怪物造成的 102% 额外物理伤害视为火焰伤害',
        affixType: 'prefix',
        metaHeader: '前缀属性 "燃烧的" (等阶: 1)',
        cont: false,
        compoundKey: 'sig:explicit:燃烧的|P1|1'
      },
      {
        text: '玩家的护甲总降 30%',
        affixType: 'suffix',
        metaHeader: '后缀属性 "生锈之" (等阶: 1)',
        cont: false,
        compoundKey: 'sig:explicit:生锈之|S1|1'
      },
      {
        text: '玩家的格挡几率降低 40%',
        affixType: 'suffix',
        metaHeader: null,
        cont: true,
        compoundKey: 'sig:explicit:生锈之|S1|1'
      },
      {
        text: '玩家受到元素要害诅咒',
        affixType: 'suffix',
        metaHeader: '后缀属性 "元素要害之" (等阶: 1)',
        cont: false,
        compoundKey: 'sig:explicit:元素要害之|S1|1'
      }
    ]
  )

  // 2. 复合词缀首行无标签、次行带标签时，合并后的唯一词缀头应并集包含全部标签
  const hybridTagsEntry = {
    id: 'hybrid-tags-union',
    item: {
      frameType: 2,
      name: '混沌 圣甲',
      typeLine: '夜纹之袍',
      ilvl: 86,
      explicitMods: [
        {
          description: '晕眩和格挡回复提高 16%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_hybrid_stun',
          mods: [{ name: '炽天使的', tier: 'P2', level: 60, tags: [], magnitudes: [{ min: '14', max: '17' }] }]
        },
        {
          description: '该装备的能量护盾提高 38%',
          domain: 'explicit',
          hash: 'stat.explicit.stat_hybrid_es',
          mods: [{ name: '炽天使的', tier: 'P2', level: 60, tags: ['defences', 'energy_shield'], magnitudes: [{ min: '33', max: '42' }] }]
        }
      ]
    }
  }
  const hybridPreview = buildListingItemPreview(hybridTagsEntry, { serverMode: 'cn', language: 'cn' })
  const hybridMods = hybridPreview.modGroups[0].mods
  assert.equal(hybridMods[0].metaHeader, '前缀属性 "炽天使的" (等阶: 2) — 防御, 能量护盾')
  assert.equal(hybridMods[1].metaHeader, undefined)
  assert.equal(hybridMods[1].compoundContinuation, true)

  // 3. 旧版 extended.mods + extended.hashes 共享同一 mod 索引（包括非显式基底/传奇复合词缀）也只保留一次词缀头
  const legacyCompound = {
    id: 'legacy-shared-index',
    item: {
      frameType: 2,
      name: '旧式 地图',
      typeLine: '地图',
      ilvl: 84,
      explicitMods: ['怪物生命总增 28%', '怪物免疫晕眩', '玩家受到元素要害诅咒'],
      extended: {
        mods: {
          explicit: [
            { name: '坚定不移的', tier: 'P1', magnitudes: [{ hash: 'explicit.stat_life', min: '25', max: '30' }] },
            { name: '元素要害之', tier: 'S1', magnitudes: [] }
          ]
        },
        hashes: {
          explicit: [
            ['explicit.stat_life', [0]],
            ['explicit.stat_stun', [0]],
            ['explicit.stat_ew', [1]]
          ]
        }
      }
    }
  }
  const legacyPreview = buildListingItemPreview(legacyCompound, { serverMode: 'cn', language: 'cn' })
  const legacyMods = legacyPreview.modGroups[0].mods
  assert.equal(legacyMods[0].metaHeader, '前缀属性 "坚定不移的" (等阶: 1)')
  assert.equal(legacyMods[1].metaHeader, undefined)
  assert.equal(legacyMods[1].compoundContinuation, true)
  assert.equal(legacyMods[2].metaHeader, '后缀属性 "元素要害之" (等阶: 1)')
})
