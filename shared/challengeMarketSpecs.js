/**
 * PoE 3.30 赛季挑战全场景按需市集比价查询策略表与纯函数引擎（主进程与渲染进程共享）。
 *
 * 设计原则：
 * 1. 严禁自动发官方市集请求：本模块所有函数均为纯数据与纯构造器，零副作用；
 * 2. L0 零请求直达 URL（`?q=<DSL>` 或 `/trade/exchange/...`）覆盖全部可购挑战项、波次丝线与耗材；
 * 3. L2 按需查询严格区分国服 `securable` 与国际服 `available`，所有挂单汇总均防钓鱼离群并透出
 *    前 5 条可直飞卖家藏身处（`hideoutToken` / `whisperToken` / `canTeleport`）的挂单。
 */

import { PRICE_CHECK_CLASSIC_INFLUENCES } from './priceCheckMetadata.js'
import { findBossVariantById } from './bossProfitCatalog.js'
import { ATLAS_THREAD_SPECS, ATLAS_CONSUMABLE_SPECS } from './atlasTreeVariantPricing.js'

export const CHALLENGE_TRADE_ORIGINS = Object.freeze({
  cn: 'https://poe.game.qq.com',
  international: 'https://www.pathofexile.com'
})

export function resolveChallengeTradeOrigin(serverId = 'cn') {
  return serverId === 'international'
    ? CHALLENGE_TRADE_ORIGINS.international
    : CHALLENGE_TRADE_ORIGINS.cn
}

/**
 * 国服官方市集仅支持 `securable`（立即购买），国际服使用 `available`（即刻购买 + 在线面对面）。
 */
export function resolveChallengeTradeStatus(serverId = 'cn') {
  return serverId === 'cn' ? 'securable' : 'available'
}

const CLASSIC_INFLUENCE_LABELS = Object.freeze({
  shaper: { nameCn: '塑界者', nameEn: 'Shaper' },
  elder: { nameCn: '裂界者', nameEn: 'Elder' },
  crusader: { nameCn: '圣战者', nameEn: 'Crusader' },
  redeemer: { nameCn: '救赎者', nameEn: 'Redeemer' },
  hunter: { nameCn: '狩猎者', nameEn: 'Hunter' },
  warlord: { nameCn: '督军', nameEn: 'Warlord' }
})

/**
 * 6 种经典老势力（严格排除古灵焚界者/灭界者，用于 #20.3 与 #20.4）。
 */
export const CLASSIC_INFLUENCES = Object.freeze(
  PRICE_CHECK_CLASSIC_INFLUENCES.map((item) => Object.freeze({
    key: item.key,
    statId: item.statId,
    label: item.label,
    nameCn: CLASSIC_INFLUENCE_LABELS[item.key]?.nameCn || item.key,
    nameEn: CLASSIC_INFLUENCE_LABELS[item.key]?.nameEn || item.key
  }))
)

export const CLASSIC_INFLUENCE_BY_KEY = Object.freeze(
  Object.fromEntries(CLASSIC_INFLUENCES.map((inf) => [inf.key, inf]))
)

/**
 * #20.4 同势力稀有全套 9 槽位（8 次槽位查询：4 防具 + 项链 + 腰带 + 戒指×2 + 1 双手近战武器 `weapon.twomelee`，可选 2 单手武器 `weapon.one` 兜底）。
 * 注意：官方 Trade API 无 `weapon.two`，双手武器必须使用合法枚举 `weapon.twomelee`（涵双手剑/斧/锤/长杖/战杖）。
 */
export const INFLUENCED_SET_SLOTS = Object.freeze([
  Object.freeze({ id: 'amulet', category: 'accessory.amulet', quantity: 1, stage: 'bottleneck_a', labelCn: '项链', labelEn: 'Amulet' }),
  Object.freeze({ id: 'ring', category: 'accessory.ring', quantity: 2, stage: 'bottleneck_b', labelCn: '戒指 ×2', labelEn: 'Ring x2' }),
  Object.freeze({ id: 'belt', category: 'accessory.belt', quantity: 1, stage: 'bottleneck_b', labelCn: '腰带', labelEn: 'Belt' }),
  Object.freeze({ id: 'chest', category: 'armour.chest', quantity: 1, stage: 'remaining', labelCn: '胸甲', labelEn: 'Body Armour' }),
  Object.freeze({ id: 'helmet', category: 'armour.helmet', quantity: 1, stage: 'remaining', labelCn: '头盔', labelEn: 'Helmet' }),
  Object.freeze({ id: 'gloves', category: 'armour.gloves', quantity: 1, stage: 'remaining', labelCn: '手套', labelEn: 'Gloves' }),
  Object.freeze({ id: 'boots', category: 'armour.boots', quantity: 1, stage: 'remaining', labelCn: '鞋子', labelEn: 'Boots' }),
  Object.freeze({
    id: 'weapon',
    category: 'weapon.twomelee',
    fallbackCategory: 'weapon.one',
    fallbackQuantity: 2,
    quantity: 1,
    stage: 'remaining',
    labelCn: '双手武器（或 2 件单手）',
    labelEn: '2H Weapon (or 2x 1H)'
  })
])

/**
 * #20.2 3 合 1 未腐化非秽生低价传奇静态兜底清单（当本地 L1 价格库无数据时回退）。
 */
export const CH20_UNIQUE_THREE_FOR_ONE_FALLBACKS = Object.freeze([
  Object.freeze({ id: 'wanderlust', nameCn: '苦行之履', nameEn: 'Wanderlust', baseTypeCn: '羊毛之鞋', baseTypeEn: 'Wool Shoes', fallbackChaos: 1 }),
  Object.freeze({ id: 'goldrim', nameCn: '金缕帽', nameEn: 'Goldrim', baseTypeCn: '皮帽', baseTypeEn: 'Leather Cap', fallbackChaos: 1 }),
  Object.freeze({ id: 'lochtonial_caress', nameCn: '意识之缘', nameEn: 'Lochtonial Caress', baseTypeCn: '铁锻护手', baseTypeEn: 'Iron Gauntlets', fallbackChaos: 1 }),
  Object.freeze({ id: 'lifesprig', nameCn: '生机之记', nameEn: 'Lifesprig', baseTypeCn: '朽木法杖', baseTypeEn: 'Driftwood Wand', fallbackChaos: 1 }),
  Object.freeze({ id: 'karui_ward', nameCn: '卡鲁的战徽', nameEn: 'Karui Ward', baseTypeCn: '翠玉护身符', baseTypeEn: 'Jade Amulet', fallbackChaos: 1 })
])

/**
 * #20.2 固定传奇商人配方（PoE 1 3.30 一手核准，严格排除无配方/已禁用误区）。
 */
export const CH20_FIXED_UNIQUE_RECIPES = Object.freeze([
  Object.freeze({
    id: 'hyrris_bite',
    resultCn: '西里的嗜血之矢',
    resultEn: "Hyrri's Bite",
    formulaCn: '≥1% 品质「箭雨」+ 白色鲨齿箭袋 + 稀有黑曜护身符 + 1 机会石（其余材料 NPC/点金可得）',
    formulaEn: '>=1% Quality Rain of Arrows + Normal Sharktooth Arrow Quiver + Rare Onyx Amulet + Orb of Chance',
    extraVendorCostChaos: 0.5,
    alwaysIncludeInL2: true,
    parts: Object.freeze([
      Object.freeze({
        id: 'rain_of_arrows_q1',
        nameCn: '箭雨（≥1%品质）',
        nameEn: 'Rain of Arrows (>=1% Q)',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          typeCn: '箭雨',
          typeEn: 'Rain of Arrows',
          qualityMin: 1,
          l1FallbackChaos: 1
        })
      })
    ])
  }),
  Object.freeze({
    id: 'combat_focus',
    resultCn: '专注战斗',
    resultEn: 'Combat Focus',
    formulaCn: '20% 品质未腐化「元素打击」（或野性打击）+ 2 枚不同单抗戒指（红玉/蓝玉/黄玉，NPC 直购）',
    formulaEn: '20% Quality uncorrupted Elemental Hit (or Wild Strike) + 2 different resist rings from NPC',
    extraVendorCostChaos: 0.2,
    parts: Object.freeze([
      Object.freeze({
        id: 'elemental_hit_q20',
        nameCn: '元素打击（20%品质未腐化）',
        nameEn: 'Elemental Hit (20% Q)',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          typeCn: '元素打击',
          typeEn: 'Elemental Hit',
          qualityMin: 20,
          corrupted: 'false',
          l1FallbackChaos: 5
        })
      })
    ])
  }),
  Object.freeze({
    id: 'duskdawn',
    resultCn: '宵晓',
    resultEn: 'Duskdawn',
    formulaCn: '未腐化「日耀之影」+ 未腐化「月影之耀」+ 1 链结石（不可腐化）',
    formulaEn: 'Uncorrupted Shade of Solaris + Uncorrupted Light of Lunaris + Orb of Fusing',
    extraVendorCostChaos: 0.2,
    parts: Object.freeze([
      Object.freeze({
        id: 'shade_of_solaris',
        nameCn: '日耀之影',
        nameEn: 'Shade of Solaris',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '日耀之影',
          nameEn: 'Shade of Solaris',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      }),
      Object.freeze({
        id: 'light_of_lunaris',
        nameCn: '月影之耀',
        nameEn: 'Light of Lunaris',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '月影之耀',
          nameEn: 'Light of Lunaris',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      })
    ])
  }),
  Object.freeze({
    id: 'the_retch',
    resultCn: '呕吐',
    resultEn: 'The Retch',
    formulaCn: '未腐化「盛宴之结」+ 未腐化「饥荒之结」+ 1 链结石（不可腐化）',
    formulaEn: 'Uncorrupted Feastbind + Uncorrupted Faminebind + Orb of Fusing',
    extraVendorCostChaos: 0.2,
    parts: Object.freeze([
      Object.freeze({
        id: 'feastbind',
        nameCn: '盛宴之结',
        nameEn: 'Feastbind',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '盛宴之结',
          nameEn: 'Feastbind',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      }),
      Object.freeze({
        id: 'faminebind',
        nameCn: '饥荒之结',
        nameEn: 'Faminebind',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '饥荒之结',
          nameEn: 'Faminebind',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      })
    ])
  }),
  Object.freeze({
    id: 'magna_eclipsis',
    resultCn: '坚毅之食',
    resultEn: 'Magna Eclipsis',
    formulaCn: '「耀日」+「影月」+ 1 链结石',
    formulaEn: 'Invictus Solaris + Vix Lunaris + Orb of Fusing',
    extraVendorCostChaos: 0.2,
    parts: Object.freeze([
      Object.freeze({
        id: 'invictus_solaris',
        nameCn: '耀日',
        nameEn: 'Invictus Solaris',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '耀日',
          nameEn: 'Invictus Solaris',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      }),
      Object.freeze({
        id: 'vix_lunaris',
        nameCn: '影月',
        nameEn: 'Vix Lunaris',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '影月',
          nameEn: 'Vix Lunaris',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      })
    ])
  }),
  Object.freeze({
    id: 'arborix',
    resultCn: '阿伯瑞斯',
    resultEn: 'Arborix',
    formulaCn: '「韧木曲刃」+「芯木腰刀」+ 1 链结石',
    formulaEn: 'Grelwood Shank + Beltimber Blade + Orb of Fusing',
    extraVendorCostChaos: 0.2,
    parts: Object.freeze([
      Object.freeze({
        id: 'grelwood_shank',
        nameCn: '韧木曲刃',
        nameEn: 'Grelwood Shank',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '韧木曲刃',
          nameEn: 'Grelwood Shank',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      }),
      Object.freeze({
        id: 'beltimber_blade',
        nameCn: '芯木腰刀',
        nameEn: 'Beltimber Blade',
        quantity: 1,
        querySpec: Object.freeze({
          kind: 'single_item',
          nameCn: '芯木腰刀',
          nameEn: 'Beltimber Blade',
          rarity: 'unique',
          corrupted: 'false',
          mutated: 'false',
          l1LookupKind: 'unique'
        })
      })
    ])
  }),
  Object.freeze({
    id: 'the_taming',
    resultCn: '元素之章',
    resultEn: 'The Taming',
    formulaCn: '「贝雷克的冰与火之歌」+「贝雷克的冰与雷之曲」+「贝雷克的火与雷之乐」（成品可回血转卖）',
    formulaEn: "Berek's Pass + Berek's Grip + Berek's Respite",
    extraVendorCostChaos: 0,
    parts: Object.freeze([
      Object.freeze({
        id: 'bereks_pass',
        nameCn: '贝雷克的冰与火之歌',
        nameEn: "Berek's Pass",
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '贝雷克的冰与火之歌', nameEn: "Berek's Pass", rarity: 'unique', l1LookupKind: 'unique' })
      }),
      Object.freeze({
        id: 'bereks_grip',
        nameCn: '贝雷克的冰与雷之曲',
        nameEn: "Berek's Grip",
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '贝雷克的冰与雷之曲', nameEn: "Berek's Grip", rarity: 'unique', l1LookupKind: 'unique' })
      }),
      Object.freeze({
        id: 'bereks_respite',
        nameCn: '贝雷克的火与雷之乐',
        nameEn: "Berek's Respite",
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '贝雷克的火与雷之乐', nameEn: "Berek's Respite", rarity: 'unique', l1LookupKind: 'unique' })
      })
    ])
  }),
  Object.freeze({
    id: 'the_anima_stone',
    resultCn: '聚魂石',
    resultEn: 'The Anima Stone',
    formulaCn: '「起源力量」+「起源和谐」+「起源卓越」（成品可回血转卖）',
    formulaEn: 'Primordial Might + Primordial Harmony + Primordial Eminence',
    extraVendorCostChaos: 0,
    parts: Object.freeze([
      Object.freeze({
        id: 'primordial_might',
        nameCn: '起源力量',
        nameEn: 'Primordial Might',
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '起源力量', nameEn: 'Primordial Might', rarity: 'unique', l1LookupKind: 'unique' })
      }),
      Object.freeze({
        id: 'primordial_harmony',
        nameCn: '起源和谐',
        nameEn: 'Primordial Harmony',
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '起源和谐', nameEn: 'Primordial Harmony', rarity: 'unique', l1LookupKind: 'unique' })
      }),
      Object.freeze({
        id: 'primordial_eminence',
        nameCn: '起源卓越',
        nameEn: 'Primordial Eminence',
        quantity: 1,
        querySpec: Object.freeze({ kind: 'single_item', nameCn: '起源卓越', nameEn: 'Primordial Eminence', rarity: 'unique', l1LookupKind: 'unique' })
      })
    ])
  })
])

/**
 * #20.3 带有势力影响的物品：2 个经一手核准的低价 1 件保留势力配方（仅 2 次 search，排除古灵与 5 合 1 坑点）。
 */
export const CH20_INFLUENCE_PITFALL_NOTE = Object.freeze({
  zh: '避坑提示：5 件同底材同势力装备卖商店会剥离所有势力（变成无势力白板），无法完成 #20.3；焚界者/灭界者古灵影响也不算势力物品。用下方 1 件经典老势力装配方（约 1C）即可 100% 稳定完成！',
  en: 'Warning: Vendoring 5 same-base influenced items strips influence and will NOT complete #20.3; Eldritch (Exarch/Eater) implicits do not count. Use either 1-item classic influence recipe below (~1c).'
})

const CLASSIC_INFLUENCE_COUNT_GROUP = Object.freeze({
  type: 'count',
  value: Object.freeze({ min: 1 }),
  filters: Object.freeze(CLASSIC_INFLUENCES.map((inf) => Object.freeze({ id: inf.statId })))
})

export const CH20_INFLUENCE_RECIPES = Object.freeze([
  Object.freeze({
    id: 'influenced_onyx_amulet',
    titleCn: '势力黑曜护身符配方（推荐 · 已腐化也可用）',
    titleEn: 'Influenced Onyx Amulet Recipe (Recommended, Corrupted OK)',
    formulaCn: '1 件任意经典老势力项链（白/蓝/黄/已腐化均可）+ 1 红 + 1 绿 + 1 蓝技能石（第一章 NPC 直购）→ 同势力黑曜护身符',
    formulaEn: '1 classic-influenced Amulet (any non-unique, corrupted OK) + 1 Red + 1 Green + 1 Blue skill gem from Act 1 NPC -> Influenced Onyx Amulet',
    extraVendorCostChaos: 0,
    part: Object.freeze({
      id: 'any_classic_influenced_amulet',
      nameCn: '任意经典老势力项链（非传奇）',
      nameEn: 'Any Classic-Influenced Amulet (Non-Unique)',
      quantity: 1,
      querySpec: Object.freeze({
        kind: 'single_item',
        category: 'accessory.amulet',
        rarity: 'nonunique',
        statGroups: Object.freeze([CLASSIC_INFLUENCE_COUNT_GROUP])
      })
    })
  }),
  Object.freeze({
    id: 'influenced_phys_weapon',
    titleCn: '势力物理武器配方（备选 · 需未腐化未分裂）',
    titleEn: 'Influenced Physical Weapon Recipe (Uncorrupted & Unsplit)',
    formulaCn: '1 件未腐化未分裂经典老势力武器 + 1 磨刀石 + 1 魔法/稀有素布腰带 → 同势力物理武器',
    formulaEn: '1 uncorrupted unsplit classic-influenced Weapon + 1 Blacksmith\'s Whetstone + 1 Magic/Rare Rustic Sash -> Influenced Weapon',
    extraVendorCostChaos: 0,
    part: Object.freeze({
      id: 'any_classic_influenced_weapon',
      nameCn: '任意经典老势力武器（未腐化未分裂）',
      nameEn: 'Any Classic-Influenced Weapon (Uncorrupted, Unsplit)',
      quantity: 1,
      querySpec: Object.freeze({
        kind: 'single_item',
        category: 'weapon',
        rarity: 'nonunique',
        corrupted: 'false',
        split: 'false',
        statGroups: Object.freeze([CLASSIC_INFLUENCE_COUNT_GROUP])
      })
    })
  })
])

/**
 * 常见腐化奖励命运卡整套张数对照表（PoE 1 权威数值；未收录卡若本地行情库带 stackSize 则优先采用库内值）。
 */
export const CORRUPTED_CARD_STACK_SIZES = Object.freeze({
  'the throne': 2,
  'the unexpected prize': 2,
  'sambodhi\'s wisdom': 3,
  'turn the other cheek': 3,
  'atziri\'s arsenal': 4,
  'audacity': 4,
  'forbidden power': 4,
  'left to fate': 4,
  'the deceiver': 4,
  'the gentleman': 4,
  'the traitor': 4,
  'the warden': 4,
  'the wolverine': 4,
  'toxic tidings': 4,
  'a stone perfected': 5,
  'hope': 5,
  'the feast': 5,
  'the fletcher': 5,
  'the fox in the brambles': 5,
  'the mercenary': 5,
  'the old man': 5,
  'the rite of elements': 5,
  'unchained': 5,
  'a mother\'s parting gift': 6,
  'lysah\'s respite': 6,
  'the bones': 6,
  'the darkest dream': 6,
  'the explorer': 6,
  'the magma crab': 6,
  'the one with all': 6,
  'the skeleton': 6,
  'when currents blaze': 6,
  'blind venture': 7,
  'dialla\'s subjugation': 7,
  'the easy stroll': 7,
  'the ruthless ceinture': 7,
  'the siren': 7,
  'the trial': 7,
  'the wilted rose': 7,
  'treasure hunter': 7,
  'arrogance of the vaal': 8,
  'the encroaching darkness': 8,
  'the poet': 9,
  'vanity': 9,
  'volatile power': 9,
  'the eye of the dragon': 10,
  'the avenger': 12,
  'the lich': 12,
  'the cataclysm': 13,
  'lingering remnants': 16
})

/**
 * 当本地 L1 行情库缺失低价命运卡价格（如国服仅收录高价命运卡）时的高供给常见腐化奖励卡兜底优先序。
 * 优先选择异界多图高频掉落、低价易买的腐化奖励卡，避免纯按整套张数最少盲选到冷门单图/剧情限定卡
 * （如仅第三章图书馆掉落的「忍辱」或极少挂单的「王座」「意外收获」「萨博辛之智」）。
 */
export const CORRUPTED_CARD_COMMON_FALLBACK_ORDER = Object.freeze([
  'the warden',
  'the traitor',
  'the gentleman',
  'left to fate',
  'the wolverine',
  'the feast',
  'the fletcher',
  'the fox in the brambles',
  'the mercenary',
  'the explorer',
  'the easy stroll',
  'dialla\'s subjugation',
  'the ruthless ceinture',
  'the encroaching darkness',
  'arrogance of the vaal',
  'volatile power',
  'the trial',
  'the bones',
  'the skeleton',
  'vanity'
])

export const CORRUPTED_CARD_COMMON_FALLBACK_RANK = Object.freeze(
  Object.fromEntries(CORRUPTED_CARD_COMMON_FALLBACK_ORDER.map((key, idx) => [key, idx]))
)

/**
 * #23 无双传奇（18 选 15）全部 18 张传奇图映射表（内置国服/国际服 4 处官方市集真实译名纠偏）。
 */
export const CH23_UNIQUE_MAPS = Object.freeze([
  Object.freeze({ subId: '23.1', textCn: '阿兹里的秘宝库', textEn: 'Vaults of Atziri', tradeNameCn: '阿兹里的秘宝库', tradeNameEn: 'Vaults of Atziri' }),
  Object.freeze({ subId: '23.2', textCn: '混沌之渊', textEn: 'Maelström of Chaos', tradeNameCn: '混沌之渊', tradeNameEn: 'Maelström of Chaos', aliasesEn: ['Maelstrom of Chaos'] }),
  Object.freeze({ subId: '23.3', textCn: '懦者的试验', textEn: "The Coward's Trial", tradeNameCn: '懦者的试验', tradeNameEn: "The Coward's Trial" }),
  Object.freeze({ subId: '23.4', textCn: '轮回的梦魇', textEn: "Acton's Nightmare", tradeNameCn: '轮回的梦魇', tradeNameEn: "Acton's Nightmare" }),
  Object.freeze({ subId: '23.5', textCn: '沉沦之间', textEn: "Poorjoy's Asylum", tradeNameCn: '沉沦之间', tradeNameEn: "Poorjoy's Asylum" }),
  Object.freeze({ subId: '23.6', textCn: '贼窝', textEn: 'Mao Kun', tradeNameCn: '贼窝', tradeNameEn: 'Mao Kun' }),
  Object.freeze({ subId: '23.7', textCn: '欧霸的咒怨宝库', textEn: "Oba's Cursed Trove", tradeNameCn: '欧霸的咒怨宝库', tradeNameEn: "Oba's Cursed Trove" }),
  Object.freeze({ subId: '23.8', textCn: '远古之印', textEn: "Olmec's Sanctum", tradeNameCn: '远古之印', tradeNameEn: "Olmec's Sanctum" }),
  Object.freeze({ subId: '23.9', textCn: '亡者之财', textEn: 'Death and Taxes', tradeNameCn: '亡者之财', tradeNameEn: 'Death and Taxes' }),
  Object.freeze({ subId: '23.10', textCn: '禁闭祭坛', textEn: 'Whakawairua Tuahu', tradeNameCn: '禁闭祭坛', tradeNameEn: 'Whakawairua Tuahu' }),
  Object.freeze({ subId: '23.11', textCn: '维克塔广场', textEn: 'The Vinktar Square', tradeNameCn: '维克塔广场', tradeNameEn: 'The Vinktar Square' }),
  Object.freeze({ subId: '23.12', textCn: '塞尔·布雷德狼穴', textEn: "Caer Blaidd, Wolfpack's Den", tradeNameCn: '塞尔.布雷德狼穴', tradeNameEn: "Caer Blaidd, Wolfpack's Den", aliasesCn: ['塞尔·布雷德狼穴', '塞尔.布雷德狼穴'] }),
  Object.freeze({ subId: '23.13', textCn: '幽秘博物馆', textEn: 'The Putrid Cloister', tradeNameCn: '幽秘博物馆', tradeNameEn: 'The Putrid Cloister' }),
  Object.freeze({ subId: '23.14', textCn: '魔诅之域', textEn: 'Hallowed Ground', tradeNameCn: '魔诅之域', tradeNameEn: 'Hallowed Ground' }),
  Object.freeze({ subId: '23.15', textCn: '暮光古庙', textEn: 'The Twilight Temple', tradeNameCn: '暮光古庙', tradeNameEn: 'The Twilight Temple' }),
  Object.freeze({ subId: '23.16', textCn: '阿尔伦神柱', textEn: 'Pillars of Arun', tradeNameCn: '阿尔伦神柱', tradeNameEn: 'Pillars of Arun' }),
  Object.freeze({ subId: '23.17', textCn: '多里亚尼的迷城', textEn: "Doryani's Machinarium", tradeNameCn: '多利亚尼的迷城', tradeNameEn: "Doryani's Machinarium", aliasesCn: ['多里亚尼的迷城', '多利亚尼的迷城'] }),
  Object.freeze({ subId: '23.18', textCn: '宗师大厅', textEn: 'Hall of the Grandmasters', tradeNameCn: '元帅殿堂', tradeNameEn: 'Hall of Grandmasters', aliasesCn: ['宗师大厅', '元帅殿堂'], aliasesEn: ['Hall of the Grandmasters', 'Hall of Grandmasters'] })
])

/**
 * #25.3 污秽通货（×20）候选清单（排除无常瓦尔宝珠 `tainted-divine-orb`，那是 #25.2）。
 */
export const CH25_TAINTED_CURRENCIES = Object.freeze([
  Object.freeze({ id: 'tainted-armourers-scrap', exchangeSlug: 'tainted-armourers-scrap', nameCn: '污秽护甲片', nameEn: "Tainted Armourer's Scrap" }),
  Object.freeze({ id: 'tainted-blacksmiths-whetstone', exchangeSlug: 'tainted-blacksmiths-whetstone', nameCn: '污秽磨刀石', nameEn: "Tainted Blacksmith's Whetstone" }),
  Object.freeze({ id: 'tainted-chromatic-orb', exchangeSlug: 'tainted-chromatic-orb', nameCn: '污秽幻色石', nameEn: 'Tainted Chromatic Orb' }),
  Object.freeze({ id: 'tainted-jewellers-orb', exchangeSlug: 'tainted-jewellers-orb', nameCn: '污秽工匠石', nameEn: "Tainted Jeweller's Orb" }),
  Object.freeze({ id: 'tainted-orb-of-fusing', exchangeSlug: 'tainted-orb-of-fusing', nameCn: '污秽链结石', nameEn: 'Tainted Orb of Fusing' }),
  Object.freeze({ id: 'tainted-chaos-orb', exchangeSlug: 'tainted-chaos-orb', nameCn: '污秽混沌石', nameEn: 'Tainted Chaos Orb' }),
  Object.freeze({ id: 'tainted-exalted-orb', exchangeSlug: 'tainted-exalted-orb', nameCn: '污秽崇高石', nameEn: 'Tainted Exalted Orb' }),
  Object.freeze({ id: 'tainted-mythic-orb', exchangeSlug: 'tainted-mythic-orb', nameCn: '污秽神秘石', nameEn: 'Tainted Mythic Orb' }),
  Object.freeze({ id: 'tainted-catalyst', exchangeSlug: 'tainted-catalyst', nameCn: '污秽催化剂', nameEn: 'Tainted Catalyst' }),
  Object.freeze({ id: 'tainted-oil', exchangeSlug: 'tainted-oil', nameCn: '污秽圣油', nameEn: 'Tainted Oil' })
])

/**
 * #15 玩转通货（17 选 12）全量通货表。
 */
export const CH15_CURRENCIES = Object.freeze([
  Object.freeze({ subId: '15.1', exchangeSlug: 'chance', nameCn: '机会石', nameEn: 'Orb of Chance' }),
  Object.freeze({ subId: '15.2', exchangeSlug: 'scour', nameCn: '重铸石', nameEn: 'Orb of Scouring' }),
  Object.freeze({ subId: '15.3', exchangeSlug: 'fusing', nameCn: '链结石', nameEn: 'Orb of Fusing' }),
  Object.freeze({ subId: '15.4', exchangeSlug: 'jewellers', nameCn: '工匠石', nameEn: "Jeweller's Orb" }),
  Object.freeze({ subId: '15.5', exchangeSlug: 'chrome', nameCn: '幻色石', nameEn: 'Chromatic Orb' }),
  Object.freeze({ subId: '15.6', exchangeSlug: 'vaal', nameCn: '瓦尔宝珠', nameEn: 'Vaal Orb' }),
  Object.freeze({ subId: '15.7', exchangeSlug: 'annul', nameCn: '剥离石', nameEn: 'Orb of Annulment' }),
  Object.freeze({ subId: '15.8', exchangeSlug: 'regal', nameCn: '富豪石', nameEn: 'Regal Orb' }),
  Object.freeze({ subId: '15.9', exchangeSlug: 'chaos', nameCn: '混沌石', nameEn: 'Chaos Orb', fixedChaos: 1 }),
  Object.freeze({ subId: '15.10', exchangeSlug: 'exalted', nameCn: '崇高石', nameEn: 'Exalted Orb' }),
  Object.freeze({ subId: '15.11', exchangeSlug: 'blessed', nameCn: '祝福石', nameEn: 'Blessed Orb' }),
  Object.freeze({ subId: '15.12', exchangeSlug: 'ancient-orb', nameCn: '远古石', nameEn: 'Ancient Orb' }),
  Object.freeze({ subId: '15.13', exchangeSlug: 'divine', nameCn: '神圣石', nameEn: 'Divine Orb' }),
  Object.freeze({ subId: '15.14', exchangeSlug: 'fracturing-orb', nameCn: '破溃宝珠', nameEn: 'Fracturing Orb' }),
  Object.freeze({ subId: '15.15', exchangeSlug: 'sacred-orb', nameCn: '崇神石', nameEn: 'Sacred Orb' }),
  Object.freeze({ subId: '15.16', exchangeSlug: 'hinekoras-lock', nameCn: '辛格拉的发辫', nameEn: "Hinekora's Lock" }),
  Object.freeze({ subId: '15.17', exchangeSlug: 'mirror', nameCn: '卡兰德的魔镜', nameEn: 'Mirror of Kalandra' })
])

/**
 * #22 狼心狗肺（17 选 8 柳条人内脏）：自动修正国际服前 8 个守卫头颅缺少 `'s` 的差异。
 */
export const CH22_VISCERA_ITEMS = Object.freeze([
  Object.freeze({ subId: '22.1', textCn: '牛头人之首', textEn: 'Minotaur Head', tradeNameCn: '牛头人之首', tradeNameEn: "Minotaur's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.2', textCn: '九头蛇之首', textEn: 'Hydra Head', tradeNameCn: '九头蛇之首', tradeNameEn: "Hydra's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.3', textCn: '奇美拉之首', textEn: 'Chimera Head', tradeNameCn: '奇美拉之首', tradeNameEn: "Chimera's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.4', textCn: '凤凰之首', textEn: 'Phoenix Head', tradeNameCn: '凤凰之首', tradeNameEn: "Phoenix's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.5', textCn: '绞杀之首', textEn: 'Constrictor Head', tradeNameCn: '绞杀之首', tradeNameEn: "Constrictor's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.6', textCn: '净世之首', textEn: 'Purifier Head', tradeNameCn: '净世之首', tradeNameEn: "Purifier's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.7', textCn: '奴役之首', textEn: 'Enslaver Head', tradeNameCn: '奴役之首', tradeNameEn: "Enslaver's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.8', textCn: '寂灭之首', textEn: 'Eradicator Head', tradeNameCn: '寂灭之首', tradeNameEn: "Eradicator's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.9', textCn: '巴兰之首', textEn: "Baran's Head", tradeNameCn: '巴兰之首', tradeNameEn: "Baran's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.10', textCn: '维利塔妮娅之首', textEn: "Veritania's Head", tradeNameCn: '维利塔妮娅之首', tradeNameEn: "Veritania's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.11', textCn: '狄洛克斯之首', textEn: "Drox's Head", tradeNameCn: '狄洛克斯之首', tradeNameEn: "Drox's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.12', textCn: '阿尔赫兹敏之首', textEn: "Al-Hezmin's Head", tradeNameCn: '阿尔赫兹敏之首', tradeNameEn: "Al-Hezmin's Head", category: 'viscera' }),
  Object.freeze({ subId: '22.13', textCn: '堕落之梦魇大典', textEn: 'Nightmarish Book of Depravity', tradeNameCn: '堕落之梦魇大典', tradeNameEn: 'Nightmarish Book of Depravity', category: 'viscera' }),
  Object.freeze({ subId: '22.14', textCn: '乌崔德之梦魇头颅', textEn: 'Nightmarish Head of Uhtred', tradeNameCn: '乌崔德之梦魇头颅', tradeNameEn: 'Nightmarish Head of Uhtred', category: 'viscera' }),
  Object.freeze({ subId: '22.15', textCn: '牢不可破装置之梦魇核心', textEn: 'Nightmarish Core of the Unbreakable', tradeNameCn: '牢不可破装置之梦魇核心', tradeNameEn: 'Nightmarish Core of the Unbreakable', category: 'viscera' }),
  Object.freeze({ subId: '22.16', textCn: '莉西娅之梦魇羽翼', textEn: 'Nightmarish Wings of Lycia', tradeNameCn: '莉西娅之梦魇羽翼', tradeNameEn: 'Nightmarish Wings of Lycia', category: 'viscera' }),
  Object.freeze({ subId: '22.17', textCn: '卡塔莉娜之梦魇羽翼', textEn: 'Nightmarish Wings of Catarina', tradeNameCn: '卡塔莉娜之梦魇羽翼', tradeNameEn: 'Nightmarish Wings of Catarina', category: 'viscera' })
])

/**
 * 双服均经 catalog.json / catalog.international.json `currencyLabels` 核实的浮士德通货交易所 Boss 门票碎片映射。
 * 排除需要词缀/物等/传奇图筛选的非通货交易所门票（如 81+ 欧罗什先祖秘藏日志、禁域典籍、81+ 大地巨虎、脑层传奇图）。
 */
export const BOSS_TICKET_EXCHANGE_SLUGS = Object.freeze({
  // #28 赛季机制首领碎片/门票
  'exact:an-audience-with-the-king': 'an-audience-with-the-king',
  'exact:sacred-blossom': 'sacred-blossom',
  'map:syndicate-medallion': 'syndicate-medallion',
  'exact:simulacrum': 'simulacrum',
  'exact:hivebrain-gland': 'hivebrain-gland',
  'fragment:the-black-barya': 'the-black-barya',
  'exact:eye-of-zorath-inevitable': 'zoraths-eye-of-the-inevitable',
  'exact:eye-of-zorath-ominous': 'zoraths-eye-of-malevolence',
  'exact:eye-of-zorath-grasping': 'zoraths-eye-of-authority',
  'exact:eye-of-zorath-endless': 'zoraths-eye-of-the-endless',
  // #34 普通巅峰首领碎片/邀请
  'exact:al-hezmins-crest': 'al-hezmins-crest',
  'exact:barans-crest': 'barans-crest',
  'exact:droxs-crest': 'droxs-crest',
  'exact:veritanias-crest': 'veritanias-crest',
  'exact:fragment-of-constriction': 'fragment-of-constriction',
  'exact:fragment-of-enslavement': 'fragment-of-enslavement',
  'exact:fragment-of-eradication': 'fragment-of-eradication',
  'exact:fragment-of-purification': 'fragment-of-purification',
  'exact:the-mavens-writ': 'the-mavens-writ',
  'exact:incandescent-invitation': 'incandescent-invitation',
  'exact:screaming-invitation': 'screaming-invitation',
  'exact:fragment-of-the-phoenix': 'phoenix',
  'exact:fragment-of-the-hydra': 'hydra',
  'exact:fragment-of-the-minotaur': 'minot',
  'exact:fragment-of-the-chimera': 'chimer',
  'exact:echo-of-reverence': 'echo-of-reverence',
  'exact:echo-of-trauma': 'echo-of-trauma',
  'exact:echo-of-loneliness': 'echo-of-loneliness',
  // 终极裂界者普通碎片（#33 恐惧双吃）
  'exact:fragment-of-knowledge': 'fragment-of-knowledge',
  'exact:fragment-of-shape': 'fragment-of-shape',
  'exact:fragment-of-emptiness': 'fragment-of-emptiness',
  'exact:fragment-of-terror': 'fragment-of-terror',
  // #39 85 级终极巅峰碎片
  'exact:awakening-fragment': 'awakening-fragment',
  'exact:decaying-fragment': 'decaying-fragment',
  'exact:reality-fragment': 'reality-fragment',
  'exact:blazing-fragment': 'blazing-fragment',
  'exact:devouring-fragment': 'devouring-fragment',
  'exact:synthesising-fragment': 'synthesising-fragment',
  'exact:cosmic-fragment': 'cosmic-fragment',
  'exact:reverent-fragment': 'reverent-fragment',
  'exact:traumatic-fragment': 'traumatic-fragment',
  'exact:lonely-fragment': 'lonely-fragment'
})

export const OLROTH_LOGBOOK_BOSS_STAT_ID = 'implicit.stat_3159649981|4'

function ticketsFromBossVariant(variantId) {
  const v = findBossVariantById(variantId)
  if (!v || !Array.isArray(v.tickets)) return Object.freeze([])
  return Object.freeze(v.tickets.map((t) => {
    const exchangeSlug = BOSS_TICKET_EXCHANGE_SLUGS[t.itemKey] || ''
    return Object.freeze({
      itemKey: t.itemKey,
      nameCn: t.nameCn,
      nameEn: t.nameEn,
      quantity: Math.max(1, Number(t.amount) || 1),
      baseTypeCn: t.baseTypeCn || '',
      baseTypeEn: t.baseTypeEn || '',
      aliasesCn: t.aliasesCn || [],
      aliasesEn: t.aliasesEn || [],
      tradeFilter: t.tradeFilter || null,
      ...(exchangeSlug ? { exchangeSlug, isCurrencyExchange: true } : {})
    })
  }))
}

/**
 * #28 血脉传承（12 选 7）门票映射表（复用 bossProfitCatalog.js）。
 */
export const CH28_LEAGUE_BOSSES = Object.freeze([
  Object.freeze({
    subId: '28.1',
    nameCn: '试炼使者',
    nameEn: 'The Trialmaster',
    tradeable: false,
    noteCn: '地图 10 轮致命贪婪最后一轮出现（贪婪战书不出首领；用多根致命贪婪丝线 + 天赋「勇闯高塔 38764」提高出现几率）',
    noteEn: 'Spawns on round 10 of map Ultimatums (Inscribed Ultimatums do not spawn him; stack Ultimatum Threads + Brave The Tower 38764)',
    tickets: Object.freeze([])
  }),
  Object.freeze({
    subId: '28.2',
    nameCn: '迷雾之王',
    nameEn: 'The King in the Mists',
    bossVariantId: 'king-in-the-mists:normal',
    tradeable: true,
    tickets: ticketsFromBossVariant('king-in-the-mists:normal')
  }),
  Object.freeze({
    subId: '28.3',
    nameCn: '欧莱娜',
    nameEn: 'Oshabi',
    bossVariantId: 'oshabi:normal',
    tradeable: true,
    tickets: ticketsFromBossVariant('oshabi:normal')
  }),
  Object.freeze({
    subId: '28.4',
    nameCn: '卡塔莉娜',
    nameEn: 'Catarina',
    tradeable: true,
    tickets: Object.freeze([
      Object.freeze({
        itemKey: 'map:syndicate-medallion',
        nameCn: '辛迪加徽章',
        nameEn: 'Syndicate Medallion',
        quantity: 1,
        exchangeSlug: 'syndicate-medallion',
        isCurrencyExchange: true
      })
    ])
  }),
  Object.freeze({
    subId: '28.5',
    nameCn: '奥尔',
    nameEn: 'Aul',
    tradeable: false,
    noteCn: '地心矿坑专属首领，无市集门票（建议跳过或蹭车）',
    noteEn: 'Delve boss (no tradeable ticket; skip or buy carry)',
    tickets: Object.freeze([])
  }),
  Object.freeze({
    subId: '28.6',
    nameCn: '欧罗什',
    nameEn: 'Olroth',
    tradeable: true,
    noteCn: '需带 81+ 区域等级且含「区域内有堕落之源欧罗什」基底词缀的先祖秘藏日志',
    noteEn: 'Expedition Logbook (Area Lv 81+) with implicit "Area contains Olroth, Origin of the Fall"',
    tickets: Object.freeze([
      Object.freeze({
        itemKey: 'logbook:olroth',
        nameCn: '先祖秘藏日志',
        nameEn: 'Expedition Logbook',
        quantity: 1,
        areaLevelMin: 81,
        statGroups: Object.freeze([
          Object.freeze({
            type: 'and',
            filters: Object.freeze([
              Object.freeze({ id: OLROTH_LOGBOOK_BOSS_STAT_ID })
            ])
          })
        ])
      })
    ])
  }),
  Object.freeze({
    subId: '28.7',
    nameCn: '莉西娅',
    nameEn: 'Lycia',
    tradeable: true,
    tickets: Object.freeze([
      Object.freeze({ itemKey: 'sanctum:forbidden-tome', nameCn: '禁域典籍', nameEn: 'Forbidden Tome', quantity: 1 })
    ])
  }),
  Object.freeze({
    subId: '28.8',
    nameCn: '法瑞尔',
    nameEn: 'Farrul',
    tradeable: true,
    noteCn: '用 81+「大地巨虎」在鲜血祭坛开法瑞尔巢穴（同步推进 #13.9；勿买「大地初子 法瑞尔」本体）',
    noteEn: "Use ilvl 81+ Farric Tiger Alpha at Menagerie to open Farrul's Den (also credits #13.9; do not buy Farrul itself)",
    tickets: Object.freeze([
      Object.freeze({
        itemKey: 'beast:farric-tiger-alpha',
        nameCn: '大地巨虎',
        nameEn: 'Farric Tiger Alpha',
        quantity: 1,
        category: 'monster.beast',
        ilvlMin: 81
      })
    ])
  }),
  Object.freeze({
    subId: '28.9',
    nameCn: '梦魇拟像',
    nameEn: 'Simulacrum',
    tradeable: true,
    tickets: Object.freeze([
      Object.freeze({
        itemKey: 'exact:simulacrum',
        nameCn: '梦魇拟像',
        nameEn: 'Simulacrum',
        quantity: 1,
        exchangeSlug: 'simulacrum',
        isCurrencyExchange: true
      })
    ])
  }),
  Object.freeze({
    subId: '28.10',
    nameCn: '秽生托沃与秽生艾许',
    nameEn: 'It That Was Tul and It That Was Esh',
    bossVariantId: 'it-that-was-esh-tul:normal',
    tradeable: true,
    tickets: ticketsFromBossVariant('it-that-was-esh-tul:normal')
  }),
  Object.freeze({
    subId: '28.11',
    nameCn: '萨瑞斯',
    nameEn: 'Saresh',
    tradeable: true,
    noteCn: '可交易地图碎片「漆黑巴雅」直开（同步推进 #21.6）',
    noteEn: 'Opened with tradeable map fragment The Black Barya (also completes #21.6)',
    tickets: Object.freeze([
      Object.freeze({
        itemKey: 'fragment:the-black-barya',
        nameCn: '漆黑巴雅',
        nameEn: 'The Black Barya',
        quantity: 1,
        category: 'map',
        exchangeSlug: 'the-black-barya',
        isCurrencyExchange: true
      })
    ])
  }),
  Object.freeze({
    subId: '28.12',
    nameCn: '佐拉斯',
    nameEn: 'Zorath',
    bossVariantId: 'zorath:normal',
    tradeable: true,
    tickets: ticketsFromBossVariant('zorath:normal')
  })
])

/**
 * #34 卜可思议（普通巅峰 10 选 5）映射表，直接复用 `BOSS_PROFIT_CATALOG`。
 */
export const CH34_PINNACLE_BOSSES = Object.freeze([
  Object.freeze({ subId: '34.1', nameCn: '希鲁斯，诸界觉者', nameEn: 'Sirus, Awakener of Worlds', bossVariantId: 'sirus:normal', tradeable: true, tickets: ticketsFromBossVariant('sirus:normal') }),
  Object.freeze({ subId: '34.2', nameCn: '裂界者', nameEn: 'The Elder', bossVariantId: 'elder:normal', tradeable: true, tickets: ticketsFromBossVariant('elder:normal') }),
  Object.freeze({ subId: '34.3', nameCn: '贤主', nameEn: 'The Maven', bossVariantId: 'maven:normal', tradeable: true, tickets: ticketsFromBossVariant('maven:normal') }),
  Object.freeze({ subId: '34.4', nameCn: '焚界者', nameEn: 'The Searing Exarch', bossVariantId: 'exarch:normal', tradeable: true, tickets: ticketsFromBossVariant('exarch:normal') }),
  Object.freeze({ subId: '34.5', nameCn: '灭界者', nameEn: 'The Eater of Worlds', bossVariantId: 'eater:normal', tradeable: true, tickets: ticketsFromBossVariant('eater:normal') }),
  Object.freeze({ subId: '34.6', nameCn: '神主维纳留斯', nameEn: 'High Templar Venarius', bossVariantId: 'venarius:normal', tradeable: true, tickets: ticketsFromBossVariant('venarius:normal') }),
  Object.freeze({ subId: '34.7', nameCn: '塑界者', nameEn: 'The Shaper', bossVariantId: 'shaper:normal', tradeable: true, tickets: ticketsFromBossVariant('shaper:normal') }),
  Object.freeze({ subId: '34.8', nameCn: '惊怖化形', nameEn: 'Incarnation of Dread', bossVariantId: 'incarnation-dread:normal', tradeable: true, tickets: ticketsFromBossVariant('incarnation-dread:normal') }),
  Object.freeze({ subId: '34.9', nameCn: '畏惧化形', nameEn: 'Incarnation of Fear', bossVariantId: 'incarnation-fear:normal', tradeable: true, tickets: ticketsFromBossVariant('incarnation-fear:normal') }),
  Object.freeze({ subId: '34.10', nameCn: '漠视化形', nameEn: 'Incarnation of Neglect', bossVariantId: 'incarnation-neglect:normal', tradeable: true, tickets: ticketsFromBossVariant('incarnation-neglect:normal') })
])

/**
 * #39 终极使命（85 级终极巅峰 10 选 3）映射表，直接复用 `BOSS_PROFIT_CATALOG`。
 */
export const CH39_UBER_BOSSES = Object.freeze([
  Object.freeze({ subId: '39.1', pairedSubId34: '34.1', nameCn: '希鲁斯，诸界觉者（85 级）', nameEn: 'Uber Sirus (Lv85)', bossVariantId: 'sirus:uber', tradeable: true, tickets: ticketsFromBossVariant('sirus:uber') }),
  Object.freeze({ subId: '39.2', pairedSubId34: '34.2', nameCn: '裂界者（85 级）', nameEn: 'Uber Elder (Lv85)', bossVariantId: 'uber-elder:uber', tradeable: true, tickets: ticketsFromBossVariant('uber-elder:uber') }),
  Object.freeze({ subId: '39.3', pairedSubId34: '34.3', nameCn: '贤主（85 级）', nameEn: 'Uber Maven (Lv85)', bossVariantId: 'maven:uber', tradeable: true, tickets: ticketsFromBossVariant('maven:uber') }),
  Object.freeze({ subId: '39.4', pairedSubId34: '34.4', nameCn: '焚界者（85 级）', nameEn: 'Uber Searing Exarch (Lv85)', bossVariantId: 'exarch:uber', tradeable: true, tickets: ticketsFromBossVariant('exarch:uber') }),
  Object.freeze({ subId: '39.5', pairedSubId34: '34.5', nameCn: '灭界者（85 级）', nameEn: 'Uber Eater of Worlds (Lv85)', bossVariantId: 'eater:uber', tradeable: true, tickets: ticketsFromBossVariant('eater:uber') }),
  Object.freeze({ subId: '39.6', pairedSubId34: '34.6', nameCn: '神主维纳留斯（85 级）', nameEn: 'Uber Venarius (Lv85)', bossVariantId: 'venarius:uber', tradeable: true, tickets: ticketsFromBossVariant('venarius:uber') }),
  Object.freeze({ subId: '39.7', pairedSubId34: '34.7', nameCn: '塑界者（85 级）', nameEn: 'Uber Shaper (Lv85)', bossVariantId: 'shaper:uber', tradeable: true, tickets: ticketsFromBossVariant('shaper:uber') }),
  Object.freeze({ subId: '39.8', pairedSubId34: '34.8', nameCn: '惊怖化形（85 级）', nameEn: 'Uber Incarnation of Dread (Lv85)', bossVariantId: 'incarnation-dread:uber', tradeable: true, tickets: ticketsFromBossVariant('incarnation-dread:uber') }),
  Object.freeze({ subId: '39.9', pairedSubId34: '34.9', nameCn: '畏惧化形（85 级）', nameEn: 'Uber Incarnation of Fear (Lv85)', bossVariantId: 'incarnation-fear:uber', tradeable: true, tickets: ticketsFromBossVariant('incarnation-fear:uber') }),
  Object.freeze({ subId: '39.10', pairedSubId34: '34.10', nameCn: '漠视化形（85 级）', nameEn: 'Uber Incarnation of Neglect (Lv85)', bossVariantId: 'incarnation-neglect:uber', tradeable: true, tickets: ticketsFromBossVariant('incarnation-neglect:uber') })
])

/**
 * A 类组合比价策略注册表。
 */
export const CHALLENGE_STRATEGY_SPECS = Object.freeze({
  ch20_unique: Object.freeze({
    id: 'ch20_unique',
    kind: 'vendor_recipe_compare',
    challengeIndex: 20,
    subId: '20.2',
    buttonLabelCn: '查最便宜传奇配方',
    buttonLabelEn: 'Find Cheapest Unique Recipe',
    titleCn: '#20.2 传奇物品 · 最便宜商人配方比价',
    titleEn: '#20.2 Unique Item · Cheapest Vendor Recipe',
    descriptionCn: '横向对比「3 合 1 未腐化非秽生廉价传奇」与 8 种固定传奇配方，L1 预筛后 L2 核验前 3 名并支持直飞藏身处买货。',
    descriptionEn: 'Compares 3-for-1 uncorrupted non-Foulborn uniques vs 8 fixed recipes, verifying top 3 live with direct hideout teleport.'
  }),
  ch20_influence: Object.freeze({
    id: 'ch20_influence',
    kind: 'vendor_recipe_compare',
    challengeIndex: 20,
    subId: '20.3',
    buttonLabelCn: '查最便宜势力物品配方',
    buttonLabelEn: 'Find Cheapest Influence Recipe',
    titleCn: '#20.3 带有势力影响的物品 · 1 件老势力低价配方',
    titleEn: '#20.3 Influenced Item · 1-Item Classic Influence Recipe',
    descriptionCn: '对比「1 件经典老势力项链 + 红绿蓝技能石」与「1 件老势力武器 + 磨刀石 + 素布腰带」（仅 2 次搜索，避开 5 合 1 无效坑点）。',
    descriptionEn: 'Compares classic-influenced amulet + RGB gems vs weapon + whetstone + rustic sash (2 searches only; avoids broken 5-to-1).'
  }),
  ch20_influenced_set: Object.freeze({
    id: 'ch20_influenced_set',
    kind: 'influenced_set_compare',
    challengeIndex: 20,
    subId: '20.4',
    buttonLabelCn: '查最便宜同势力稀有套装',
    buttonLabelEn: 'Find Cheapest Influenced Rare Set',
    titleCn: '#20.4 崇高石 · 6 老势力稀有全套比价',
    titleEn: '#20.4 Exalted Orb · Classic Influenced Rare Set',
    descriptionCn: '两阶段瓶颈饰品剪枝筛选 Top 2 便宜经典老势力全套 9 槽位（也支持单点任意 1 个势力约 8 次搜索独查）。',
    descriptionEn: 'Two-stage accessory bottleneck pruning for top 2 classic influences across 9 slots (or single-influence lookup in ~8 searches).'
  }),
  ch19_25_corrupted_card: Object.freeze({
    id: 'ch19_25_corrupted_card',
    kind: 'pick_cheapest_k',
    challengeIndex: 25,
    linkedChallengeIndexes: Object.freeze([19, 25]),
    subId: '25.5',
    buttonLabelCn: '查最便宜腐化命运卡',
    buttonLabelEn: 'Find Cheapest Corrupted Cards',
    titleCn: '#19.2 / #25.5 最便宜腐化奖励命运卡',
    titleEn: '#19.2 / #25.5 Cheapest Corrupted-Reward Div Cards',
    descriptionCn: '从腐化奖励命运卡池按「单张价 × 整套张数」L1 初筛并 L2 实时核验 Top 4（同时推进 #25.5 ×15 与 #19.2 ×50）。',
    descriptionEn: 'Ranks corrupted-reward divination cards by price x stack size and verifies top 4 live (progresses #25.5 & #19.2).'
  }),
  ch23_unique_maps: Object.freeze({
    id: 'ch23_unique_maps',
    kind: 'pick_cheapest_k',
    challengeIndex: 23,
    requiredCount: 15,
    buttonLabelCn: '查最便宜 15 张传奇图',
    buttonLabelEn: 'Find Cheapest 15 Unique Maps',
    titleCn: '#23 无双传奇 · 18 选 15 最便宜清单',
    titleEn: '#23 Unequaled Uniques · Cheapest 15 Maps',
    descriptionCn: '自动过滤已完成图与纠正双服译名，L1 秒排最便宜需补清单并标出推荐跳过的最贵 3 张，支持 L2 核验。',
    descriptionEn: 'Filters completed maps, fixes CN/EN trade names, ranks remaining maps by price, and highlights top 3 expensive maps to skip.'
  }),
  ch25_tainted_currency: Object.freeze({
    id: 'ch25_tainted_currency',
    kind: 'pick_cheapest_k',
    challengeIndex: 25,
    subId: '25.3',
    quantity: 20,
    buttonLabelCn: '查最便宜污秽通货 ×20',
    buttonLabelEn: 'Find Cheapest Tainted Currency x20',
    titleCn: '#25.3 最便宜污秽通货 ×20 比价',
    titleEn: '#25.3 Cheapest Tainted Currency x20',
    descriptionCn: '横向对比 10 种污秽通货 ×20 总价，L1 预筛后 L2 实查前 3 名。',
    descriptionEn: 'Compares 10 Tainted Currencies x20 total cost with L1 ranking and live L2 verification for top 3.'
  }),
  ch28_league_boss: Object.freeze({
    id: 'ch28_league_boss',
    kind: 'pick_cheapest_k',
    challengeIndex: 28,
    requiredCount: 7,
    buttonLabelCn: '查最便宜 7 位首领门票',
    buttonLabelEn: 'Find Cheapest 7 League Boss Tickets',
    titleCn: '#28 血脉传承 · 12 选 7 最便宜首领门票',
    titleEn: '#28 Legacied Lineage · Cheapest 7 Boss Tickets',
    descriptionCn: '过滤已击杀首领，复用门票目录算单次成本并支持按需 L2 实价核验。',
    descriptionEn: 'Filters defeated bosses, ranks tradeable boss tickets by cost, and verifies top picks live.'
  }),
  ch34_pinnacle_boss: Object.freeze({
    id: 'ch34_pinnacle_boss',
    kind: 'pick_cheapest_k',
    challengeIndex: 34,
    requiredCount: 5,
    buttonLabelCn: '查最便宜巅峰门票',
    buttonLabelEn: 'Find Cheapest Pinnacle Tickets',
    titleCn: '#34 卜可思议 · 10 选 5 普通巅峰门票比价',
    titleEn: '#34 Astounding Augury · Cheapest 5 Pinnacle Tickets',
    descriptionCn: '复用 Boss 门票目录排序全部未完成巅峰首领单套门票总价，支持 L2 核验。',
    descriptionEn: 'Ranks uncompleted Pinnacle boss ticket sets using Boss Profit catalog with on-demand L2 verification.'
  }),
  ch39_uber_boss: Object.freeze({
    id: 'ch39_uber_boss',
    kind: 'pick_cheapest_k',
    challengeIndex: 39,
    requiredCount: 3,
    buttonLabelCn: '查最便宜 85 级门票',
    buttonLabelEn: 'Find Cheapest Lv85 Uber Tickets',
    titleCn: '#39 终极使命 · 10 选 3 85 级巅峰门票比价',
    titleEn: '#39 Ultimate Undertaking · Cheapest 3 Uber Tickets',
    descriptionCn: '计算 4×终极碎片整套成本并排序（先打 85 级可同步点亮 #34 对应普通巅峰）。',
    descriptionEn: 'Calculates 4x Uber fragment set cost and ranks cheapest picks (also satisfies matching #34 normal pinnacles).'
  }),
  ch15_currency: Object.freeze({
    id: 'ch15_currency',
    kind: 'pick_cheapest_k',
    challengeIndex: 15,
    requiredCount: 12,
    l1Only: true,
    buttonLabelCn: '查最便宜剩余通货',
    buttonLabelEn: 'Cheapest Remaining Currencies',
    titleCn: '#15 玩转通货 · 17 选 12 最便宜补齐清单',
    titleEn: '#15 Creative Currencies · Cheapest 12 Picks',
    descriptionCn: '本地行情 0 请求秒出剩余通货升序清单，逐项提供官方市集直达链接。',
    descriptionEn: 'Instant local-price ranking of remaining currencies with 0-request official trade links.'
  }),
  ch22_viscera: Object.freeze({
    id: 'ch22_viscera',
    kind: 'pick_cheapest_k',
    challengeIndex: 22,
    requiredCount: 8,
    buttonLabelCn: '查最便宜 8 种内脏',
    buttonLabelEn: 'Find Cheapest 8 Viscera',
    titleCn: '#22 狼心狗肺 · 17 选 8 柳条人内脏比价',
    titleEn: '#22 Vulgar Viscera · Cheapest 8 Viscera',
    descriptionCn: '过滤已完成内脏并自动修正国际服英文名称，支持 L2 实时查价与直飞藏身处。',
    descriptionEn: 'Filters completed Viscera with corrected English trade names, supporting live L2 checks and hideout teleport.'
  }),
  maven_invitation_missing: Object.freeze({
    id: 'maven_invitation_missing',
    kind: 'maven_invitation_missing',
    challengeIndex: 33,
    hiddenFromHeaderActions: true,
    buttonLabelCn: '查缺图实价',
    buttonLabelEn: 'Price Missing Maps',
    titleCn: '#33 贤主之邀 · 缺图实时查价',
    titleEn: '#33 Maven Invitations · Missing Maps Price Check',
    descriptionCn: '仅对未见证目标发起按需实时查价（塑界守卫缺口自动合并为单次查询，恐惧同时缺塑界/裂界附终极裂界双吃对比），支持直飞卖家藏身处。',
    descriptionEn: 'Checks live prices only for unwitnessed Maven targets (merges Shaper Guardians into one query and compares Uber Elder 2-in-1 for The Feared) with hideout teleport.'
  })
})

/**
 * 构造 B 类全量单品 / 丝线 / 耗材 / 守卫图 / 梦魇图 / 侧区门票注册表。
 */
function buildChallengeItemSpecs() {
  const specs = {}
  const register = (spec) => {
    const frozen = Object.freeze(spec)
    specs[frozen.id] = frozen
    return frozen
  }

  // 1. 全部 10 种 3.30 丝线
  const threadSlugs = {
    ritual: 'ritual-thread',
    ultimatum: 'ultimatum-thread',
    incursion: 'incursion-thread',
    expedition: 'expedition-thread',
    breach: 'breach-thread',
    legion: 'legion-thread',
    betrayal: 'betrayal-thread',
    blight: 'blight-thread',
    bestiary: 'bestiary-thread',
    abyss: 'abyss-thread'
  }
  for (const thread of ATLAS_THREAD_SPECS) {
    register({
      id: `thread:${thread.id}`,
      group: 'thread',
      threadId: thread.id,
      kind: 'single_item',
      nameCn: thread.canonicalName,
      nameEn: thread.canonicalNameEn,
      typeCn: thread.canonicalName,
      typeEn: thread.canonicalNameEn,
      exchangeSlug: threadSlugs[thread.id] || `${thread.id}-thread`,
      preferExchangeUrl: true,
      quantity: 8
    })
  }

  // 2. 常用刷图耗材（不灭余烬、贤主钉、丝线雾玉）
  const consumableSlugs = {
    allflame_cloister: 'allflame-ember-of-the-cloister',
    chisel_avarice: 'mavens-chisel-of-avarice',
    chisel_threads: 'mavens-chisel-of-threads',
    chisel_divination: 'mavens-chisel-of-divination',
    chisel_proliferation: 'mavens-chisel-of-proliferation',
    chisel_procurement: 'mavens-chisel-of-procurement',
    threaded_delirium_orb: 'threaded-delirium-orb'
  }
  for (const cons of ATLAS_CONSUMABLE_SPECS) {
    register({
      id: `consumable:${cons.id}`,
      group: 'consumable',
      consumableId: cons.id,
      kind: 'single_item',
      nameCn: cons.canonicalName,
      nameEn: cons.canonicalNameEn,
      typeCn: cons.canonicalName,
      typeEn: cons.canonicalNameEn,
      exchangeSlug: consumableSlugs[cons.id] || '',
      preferExchangeUrl: Boolean(consumableSlugs[cons.id]),
      quantity: 1
    })
  }

  // 3. #12.2 欧霸的咒怨宝库（每张固定 3 个传奇保险箱，刷 2 张直通）& #12.6 遗忘的腐化器皿
  register({
    id: 'sub:12.2',
    challengeIndex: 12,
    subId: '12.2',
    kind: 'single_item',
    nameCn: '欧霸的咒怨宝库',
    displayNameCn: '欧霸的咒怨宝库（固定 3 传奇箱 ×2）',
    nameEn: "Oba's Cursed Trove",
    displayNameEn: "Oba's Cursed Trove (3 Guaranteed Unique Strongboxes x2)",
    rarity: 'unique',
    category: 'map',
    exchangeSlug: 'obas-cursed-trove',
    preferExchangeUrl: true,
    quantity: 2
  })
  register({
    id: 'sub:12.6',
    challengeIndex: 12,
    subId: '12.6',
    kind: 'single_item',
    nameCn: '遗忘的腐化器皿',
    displayNameCn: '遗忘的腐化器皿（腐化遗珍）',
    nameEn: 'Remnant of Corruption',
    typeCn: '遗忘的腐化器皿',
    typeEn: 'Remnant of Corruption',
    quantity: 1
  })

  // 4. #13.1/.3/.4/.6/.8/.9 侧区与遭遇门票
  register({
    id: 'sub:13.1',
    challengeIndex: 13,
    subId: '13.1',
    kind: 'single_item',
    nameCn: '浸血法器',
    nameEn: 'Blood-filled Vessel',
    typeCn: '浸血法器',
    typeEn: 'Blood-filled Vessel',
    quantity: 1
  })
  register({
    id: 'sub:13.3',
    challengeIndex: 13,
    subId: '13.3',
    kind: 'single_item',
    nameCn: '81+ 阿兹里神庙编年史（3阶创生摇篮/皇室会议厅）',
    nameEn: 'ilvl 81+ Chronicle of Atzoatl (Tier 3 Queen/Cradle Room)',
    typeCn: '阿佐亚特编年史',
    typeEn: 'Chronicle of Atzoatl',
    areaLevelMin: 81,
    statGroups: Object.freeze([
      Object.freeze({ type: 'and', filters: Object.freeze([Object.freeze({ id: 'pseudo.pseudo_temple_queens_chambers_3' })]) })
    ]),
    quantity: 1
  })
  register({
    id: 'sub:13.4',
    challengeIndex: 13,
    subId: '13.4',
    kind: 'single_item',
    nameCn: '81+ 先祖秘藏日志',
    nameEn: 'ilvl 81+ Expedition Logbook',
    typeCn: '先祖秘藏日志',
    typeEn: 'Expedition Logbook',
    areaLevelMin: 81,
    quantity: 1
  })
  register({
    id: 'sub:13.6',
    challengeIndex: 13,
    subId: '13.6',
    kind: 'exchange_bundle',
    nameCn: '永恒印记（五军门票）',
    nameEn: 'Timeless Emblems (Domain of Timeless Conflict)',
    typeCn: '永恒卡鲁印记',
    typeEn: 'Timeless Karui Emblem',
    exchangeSlug: 'timeless-karui-emblem',
    preferExchangeUrl: true,
    bundleSlugs: Object.freeze([
      { slug: 'timeless-karui-emblem', nameCn: '永恒卡鲁印记', nameEn: 'Timeless Karui Emblem' },
      { slug: 'timeless-vaal-emblem', nameCn: '永恒瓦尔印记', nameEn: 'Timeless Vaal Emblem' },
      { slug: 'timeless-eternal-emblem', nameCn: '永恒帝国印记', nameEn: 'Timeless Eternal Emblem' },
      { slug: 'timeless-templar-emblem', nameCn: '永恒圣堂印记', nameEn: 'Timeless Templar Emblem' },
      { slug: 'timeless-maraketh-emblem', nameCn: '永恒马拉克斯印记', nameEn: 'Timeless Maraketh Emblem' }
    ]),
    quantity: 1
  })
  register({
    id: 'sub:13.8',
    challengeIndex: 13,
    subId: '13.8',
    kind: 'single_item',
    nameCn: 'T14+ 菌潮地图（配套琥珀圣油）',
    nameEn: 'T14+ Blighted Map',
    category: 'map',
    omitType: true,
    mapTierMin: 14,
    mapBlighted: 'true',
    quantity: 1
  })
  register({
    id: 'consumable:amber_oil',
    group: 'consumable',
    challengeIndex: 13,
    subId: '13.8',
    kind: 'single_item',
    nameCn: '琥珀圣油',
    nameEn: 'Amber Oil',
    typeCn: '琥珀圣油',
    typeEn: 'Amber Oil',
    exchangeSlug: 'amber-oil',
    preferExchangeUrl: true,
    quantity: 3
  })
  register({
    id: 'sub:13.9',
    challengeIndex: 13,
    subId: '13.9',
    kind: 'single_item',
    nameCn: '大地巨虎',
    displayNameCn: '81+ 大地巨虎（开法瑞尔 · 猎魔首领）',
    nameEn: 'Farric Tiger Alpha',
    displayNameEn: 'ilvl 81+ Farric Tiger Alpha (Farrul Portal)',
    typeCn: '大地巨虎',
    typeEn: 'Farric Tiger Alpha',
    category: 'monster.beast',
    ilvlMin: 81,
    quantity: 1
  })

  // 5. #15 17 种通货单品
  for (const curr of CH15_CURRENCIES) {
    register({
      id: `sub:${curr.subId}`,
      challengeIndex: 15,
      subId: curr.subId,
      kind: 'single_item',
      nameCn: curr.nameCn,
      nameEn: curr.nameEn,
      typeCn: curr.nameCn,
      typeEn: curr.nameEn,
      exchangeSlug: curr.exchangeSlug,
      preferExchangeUrl: true,
      quantity: 1
    })
  }

  // 6. #19.1 未知命运卡
  register({
    id: 'sub:19.1',
    challengeIndex: 19,
    subId: '19.1',
    kind: 'single_item',
    nameCn: '未知命运卡',
    nameEn: 'Stacked Deck',
    typeCn: '未知命运卡',
    typeEn: 'Stacked Deck',
    exchangeSlug: 'stacked-deck',
    preferExchangeUrl: true,
    quantity: 100
  })

  // 7. #20.1 T15 地图 ×3（3.30 双服普通地图使用 discriminator: 'map' + category: 'map'）
  register({
    id: 'sub:20.1',
    challengeIndex: 20,
    subId: '20.1',
    kind: 'single_item',
    nameCn: 'T15 地图（3 张同图换 T16）',
    nameEn: 'Tier 15 Map (3 identical for T16)',
    typeObjectCn: Object.freeze({ discriminator: 'map', option: '地图' }),
    typeObjectEn: Object.freeze({ discriminator: 'map', option: 'Map' }),
    category: 'map',
    mapTierMin: 15,
    mapTierMax: 15,
    quantity: 3
  })

  // 7.5 #21 沙海幻境地图（区域内有一个沙海幻境）& #21.6 漆黑巴雅（萨瑞斯门票）
  register({
    id: 'challenge:21',
    challengeIndex: 21,
    kind: 'single_item',
    nameCn: '带「区域内有一个沙海幻境」地图',
    nameEn: 'Map with "Area contains a Mirage"',
    typeObjectCn: Object.freeze({ discriminator: 'map', option: '地图' }),
    typeObjectEn: Object.freeze({ discriminator: 'map', option: 'Map' }),
    category: 'map',
    statGroups: Object.freeze([
      Object.freeze({
        type: 'and',
        filters: Object.freeze([Object.freeze({ id: 'explicit.stat_2436559047' })])
      })
    ]),
    quantity: 1
  })
  register({
    id: 'sub:21.6',
    challengeIndex: 21,
    subId: '21.6',
    kind: 'single_item',
    nameCn: '漆黑巴雅',
    displayNameCn: '漆黑巴雅（萨瑞斯门票 · 同步 #28.11）',
    nameEn: 'The Black Barya',
    displayNameEn: 'The Black Barya (Saresh Ticket · also #28.11)',
    typeCn: '漆黑巴雅',
    typeEn: 'The Black Barya',
    category: 'map',
    exchangeSlug: 'the-black-barya',
    preferExchangeUrl: true,
    quantity: 1
  })

  // 8. #22 17 种内脏
  for (const v of CH22_VISCERA_ITEMS) {
    register({
      id: `sub:${v.subId}`,
      challengeIndex: 22,
      subId: v.subId,
      kind: 'single_item',
      nameCn: v.textCn,
      nameEn: v.tradeNameEn,
      typeCn: v.tradeNameCn,
      typeEn: v.tradeNameEn,
      category: 'viscera',
      quantity: 1
    })
  }

  // 9. #23 18 张传奇图单品
  for (const m of CH23_UNIQUE_MAPS) {
    register({
      id: `sub:${m.subId}`,
      challengeIndex: 23,
      subId: m.subId,
      kind: 'single_item',
      nameCn: m.tradeNameCn,
      nameEn: m.tradeNameEn,
      displayNameCn: m.textCn,
      displayNameEn: m.textEn,
      rarity: 'unique',
      category: 'map',
      quantity: 1
    })
  }

  // 10. #25.1 / #25.2 / #25.4
  register({
    id: 'sub:25.1',
    challengeIndex: 25,
    subId: '25.1',
    kind: 'single_item',
    nameCn: '瓦尔宝珠',
    nameEn: 'Vaal Orb',
    typeCn: '瓦尔宝珠',
    typeEn: 'Vaal Orb',
    exchangeSlug: 'vaal',
    preferExchangeUrl: true,
    quantity: 20
  })
  register({
    id: 'sub:25.2',
    challengeIndex: 25,
    subId: '25.2',
    kind: 'single_item',
    nameCn: '无常瓦尔宝珠',
    nameEn: 'Volatile Vaal Orb',
    typeCn: '无常瓦尔宝珠',
    typeEn: 'Volatile Vaal Orb',
    exchangeSlug: 'tainted-divine-orb',
    preferExchangeUrl: true,
    quantity: 3
  })
  register({
    id: 'sub:25.4',
    challengeIndex: 25,
    subId: '25.4',
    kind: 'single_item',
    nameCn: '异界图鉴（1 趟双瓦 5 图）/ 双瓦房神庙编年史',
    nameEn: 'Atlas of Worlds (5x Map Double-Corrupt) / Double-Corrupt Temple',
    typeCn: '阿佐亚特编年史',
    typeEn: 'Chronicle of Atzoatl',
    statGroups: Object.freeze([
      Object.freeze({
        type: 'count',
        value: Object.freeze({ min: 1 }),
        filters: Object.freeze([
          Object.freeze({ id: 'pseudo.pseudo_temple_cartography_room_3' }),
          Object.freeze({ id: 'pseudo.pseudo_temple_corruption_room_3' }),
          Object.freeze({ id: 'pseudo.pseudo_temple_gem_room_3' })
        ])
      })
    ]),
    quantity: 1
  })

  // 11. #27.5 雾魇宝珠 & #27.10 佣兵凭证（魂井牧师）
  register({
    id: 'sub:27.5',
    challengeIndex: 27,
    subId: '27.5',
    kind: 'single_item',
    nameCn: '良好的雾魇宝珠（便宜雾魇宝珠）',
    nameEn: 'Fine Delirium Orb',
    typeCn: '良好的雾魇宝珠',
    typeEn: 'Fine Delirium Orb',
    exchangeSlug: 'fine-delirium-orb',
    preferExchangeUrl: true,
    quantity: 1
  })
  register({
    id: 'sub:27.10',
    challengeIndex: 27,
    subId: '27.10',
    kind: 'single_item',
    nameCn: '佣兵凭证（魂井牧师）',
    nameEn: 'Mercenary Warrant (Chaplain of the Well)',
    typeObjectCn: Object.freeze({ discriminator: 'mercenary_warrant', option: 'AbyssalTemplar' }),
    typeObjectEn: Object.freeze({ discriminator: 'mercenary_warrant', option: 'AbyssalTemplar' }),
    category: 'map',
    quantity: 1
  })

  // 12. #30 & #40.3 12 种守卫图（4 塑界 + 4 裂界 + 4 征服者）
  const shaperGuardianSubs = [
    { subId: '30.1', nameCn: '塑界守卫地图（牛头人迷宫）', nameEn: 'Shaper Guardian Map (Minotaur)' },
    { subId: '30.2', nameCn: '塑界守卫地图（九头蛇巢穴）', nameEn: 'Shaper Guardian Map (Hydra)' },
    { subId: '30.3', nameCn: '塑界守卫地图（奇美拉领域）', nameEn: 'Shaper Guardian Map (Chimera)' },
    { subId: '30.4', nameCn: '塑界守卫地图（不死鸟锻台）', nameEn: 'Shaper Guardian Map (Phoenix)' }
  ]
  for (const g of shaperGuardianSubs) {
    register({
      id: `sub:${g.subId}`,
      challengeIndex: 30,
      subId: g.subId,
      kind: 'single_item',
      nameCn: g.nameCn,
      nameEn: g.nameEn,
      typeCn: '塑界守卫地图',
      typeEn: 'Shaper Guardian Map',
      quantity: 1
    })
  }
  const elderGuardianSubs = [
    { subId: '30.5', nameCn: '裂界守卫图：绞杀', nameEn: 'Elder Guardian Map: The Constrictor', statId: 'implicit.stat_3624393862|3' },
    { subId: '30.6', nameCn: '裂界守卫图：净世', nameEn: 'Elder Guardian Map: The Purifier', statId: 'implicit.stat_3624393862|4' },
    { subId: '30.7', nameCn: '裂界守卫图：奴役', nameEn: 'Elder Guardian Map: The Enslaver', statId: 'implicit.stat_3624393862|1' },
    { subId: '30.8', nameCn: '裂界守卫图：寂灭', nameEn: 'Elder Guardian Map: The Eradicator', statId: 'implicit.stat_3624393862|2' }
  ]
  for (const g of elderGuardianSubs) {
    register({
      id: `sub:${g.subId}`,
      challengeIndex: 30,
      subId: g.subId,
      kind: 'single_item',
      nameCn: g.nameCn,
      nameEn: g.nameEn,
      typeObjectCn: Object.freeze({ discriminator: 'map', option: '地图' }),
      typeObjectEn: Object.freeze({ discriminator: 'map', option: 'Map' }),
      category: 'map',
      statGroups: Object.freeze([
        Object.freeze({ type: 'and', filters: Object.freeze([Object.freeze({ id: g.statId })]) })
      ]),
      quantity: 1
    })
  }
  const conquerorSubs = [
    { subId: '30.9', nameCn: '征服者地图：巴兰要塞', nameEn: "Conqueror Map: Baran's Citadel", statId: 'implicit.stat_2563183002|1' },
    { subId: '30.10', nameCn: '征服者地图：维利塔妮娅要塞', nameEn: "Conqueror Map: Veritania's Citadel", statId: 'implicit.stat_2563183002|2' },
    { subId: '30.11', nameCn: '征服者地图：狄洛克斯要塞', nameEn: "Conqueror Map: Drox's Citadel", statId: 'implicit.stat_2563183002|4' },
    { subId: '30.12', nameCn: '征服者地图：阿尔赫兹敏要塞', nameEn: "Conqueror Map: Al-Hezmin's Citadel", statId: 'implicit.stat_2563183002|3' }
  ]
  for (const g of conquerorSubs) {
    register({
      id: `sub:${g.subId}`,
      challengeIndex: 30,
      subId: g.subId,
      kind: 'single_item',
      nameCn: g.nameCn,
      nameEn: g.nameEn,
      typeObjectCn: Object.freeze({ discriminator: 'map', option: '地图' }),
      typeObjectEn: Object.freeze({ discriminator: 'map', option: 'Map' }),
      category: 'map',
      statGroups: Object.freeze([
        Object.freeze({ type: 'and', filters: Object.freeze([Object.freeze({ id: g.statId })]) })
      ]),
      quantity: 1
    })
  }

  // 13. #35 起源者影响 8 词地图
  register({
    id: 'challenge:35',
    challengeIndex: 35,
    kind: 'single_item',
    nameCn: '起源者影响已腐化 8 词地图',
    nameEn: 'Originator Influenced Corrupted 8-Mod Map',
    typeObjectCn: Object.freeze({ discriminator: 'map', option: '地图' }),
    typeObjectEn: Object.freeze({ discriminator: 'map', option: 'Map' }),
    category: 'map',
    corrupted: 'true',
    statGroups: Object.freeze([
      Object.freeze({ type: 'and', filters: Object.freeze([Object.freeze({ id: 'implicit.stat_2696470877' })]) })
    ]),
    quantity: 1
  })

  // 14. #37 & #30.13..17 5 张 T17 梦魇地图（3.30 统一底材 梦魇地图 / Nightmare Map，严禁传 map_tier: 17）
  const nightmareMaps = [
    { subId37: '37.1', subId30: '30.13', bossVariantId: 't17-abomination:normal', nameCn: '憎恨之地（梦魇地图）', nameEn: 'Abomination (Nightmare Map)' },
    { subId37: '37.2', subId30: '30.14', bossVariantId: 't17-citadel:normal', nameCn: '幽闭城塞（梦魇地图）', nameEn: 'Citadel (Nightmare Map)' },
    { subId37: '37.3', subId30: '30.15', bossVariantId: 't17-fortress:normal', nameCn: '上古堡垒（梦魇地图）', nameEn: 'Fortress (Nightmare Map)' },
    { subId37: '37.4', subId30: '30.16', bossVariantId: 't17-sanctuary:normal', nameCn: '没落圣所（梦魇地图）', nameEn: 'Sanctuary (Nightmare Map)' },
    { subId37: '37.5', subId30: '30.17', bossVariantId: 't17-ziggurat:normal', nameCn: '灵祭塔庙（梦魇地图）', nameEn: 'Ziggurat (Nightmare Map)' }
  ]
  for (const nm of nightmareMaps) {
    const baseSpec = {
      kind: 'single_item',
      nameCn: nm.nameCn,
      nameEn: nm.nameEn,
      typeCn: '梦魇地图',
      typeEn: 'Nightmare Map',
      category: 'map',
      corrupted: 'false',
      isNightmareMap: true,
      bossVariantId: nm.bossVariantId,
      quantity: 1
    }
    register({ id: `sub:${nm.subId37}`, challengeIndex: 37, subId: nm.subId37, ...baseSpec })
    register({ id: `sub:${nm.subId30}`, challengeIndex: 30, subId: nm.subId30, ...baseSpec })
  }

  // 14.5 #38 诅咒宝宝（巫会女王门票）
  register({
    id: 'challenge:38',
    challengeIndex: 38,
    kind: 'single_item',
    nameCn: '诅咒宝宝',
    displayNameCn: '诅咒宝宝（巫会女王门票）',
    nameEn: 'Cursed Poppet',
    displayNameEn: 'Cursed Poppet (Coven Queen Ticket)',
    typeCn: '诅咒宝宝',
    typeEn: 'Cursed Poppet',
    category: 'map',
    exchangeSlug: 'cursed-poppet',
    preferExchangeUrl: true,
    quantity: 1
  })

  // 15. #40.2 女神之礼（单趟 8 次神圣之泉）& #40.3 守卫图总入口
  register({
    id: 'sub:40.2',
    challengeIndex: 40,
    subId: '40.2',
    kind: 'single_item',
    nameCn: '女神之礼',
    displayNameCn: '女神之礼（单趟 8 次泉 · 约 7 趟满 50）',
    nameEn: 'Gift to the Goddess',
    displayNameEn: 'Gift to the Goddess (8 Font uses/run · ~7 runs for 50)',
    typeCn: '女神之礼',
    typeEn: 'Gift to the Goddess',
    category: 'map',
    exchangeSlug: 'offer-gift',
    preferExchangeUrl: true,
    quantity: 7
  })
  register({
    id: 'sub:40.3',
    challengeIndex: 40,
    subId: '40.3',
    kind: 'single_item',
    nameCn: '塑界守卫地图（#40.3 守卫图）',
    nameEn: 'Shaper Guardian Map (#40.3)',
    typeCn: '塑界守卫地图',
    typeEn: 'Shaper Guardian Map',
    quantity: 1
  })

  // 16. #33 贤主之邀新增 7 项：虚空忆境 4 张遥远回忆传奇图 + 回忆 3 种回忆通货
  const distantMemoryMaps = [
    { id: 'maven:distant_rewritten', nameCn: '重著的遥远回忆', nameEn: 'Rewritten Distant Memory', exchangeSlug: 'rewritten-distant-memory' },
    { id: 'maven:distant_augmented', nameCn: '增强的遥远回忆', nameEn: 'Augmented Distant Memory', exchangeSlug: 'augmented-distant-memory' },
    { id: 'maven:distant_altered', nameCn: '改变的遥远回忆', nameEn: 'Altered Distant Memory', exchangeSlug: 'altered-distant-memory' },
    { id: 'maven:distant_twisted', nameCn: '扭曲的遥远回忆', nameEn: 'Twisted Distant Memory', exchangeSlug: 'twisted-distant-memory' }
  ]
  for (const dm of distantMemoryMaps) {
    register({
      id: dm.id,
      challengeIndex: 33,
      group: 'maven_invitation',
      kind: 'single_item',
      nameCn: dm.nameCn,
      nameEn: dm.nameEn,
      rarity: 'unique',
      category: 'map',
      exchangeSlug: dm.exchangeSlug,
      quantity: 1
    })
  }

  const memoryTraceItems = [
    { id: 'maven:memory_loneliness', nameCn: '孤寂之回忆', displayNameCn: '孤寂之回忆（开链→荒废之庭）', nameEn: 'Memory of Loneliness', displayNameEn: 'Memory of Loneliness (-> Courtyard of Wasting)', exchangeSlug: 'memory-of-loneliness' },
    { id: 'maven:memory_trauma', nameCn: '创伤之回忆', displayNameCn: '创伤之回忆（开链→不净之殿）', nameEn: 'Memory of Trauma', displayNameEn: 'Memory of Trauma (-> Chambers of Impurity)', exchangeSlug: 'memory-of-trauma' },
    { id: 'maven:memory_reverence', nameCn: '敬仰之回忆', displayNameCn: '敬仰之回忆（开链→谎言剧院）', nameEn: 'Memory of Reverence', displayNameEn: 'Memory of Reverence (-> Theatre of Lies)', exchangeSlug: 'memory-of-reverence' }
  ]
  for (const mem of memoryTraceItems) {
    register({
      id: mem.id,
      challengeIndex: 33,
      group: 'maven_invitation',
      kind: 'single_item',
      nameCn: mem.nameCn,
      displayNameCn: mem.displayNameCn,
      nameEn: mem.nameEn,
      displayNameEn: mem.displayNameEn,
      typeCn: mem.nameCn,
      typeEn: mem.nameEn,
      category: 'currency',
      exchangeSlug: mem.exchangeSlug,
      preferExchangeUrl: true,
      quantity: 1
    })
  }

  return Object.freeze(specs)
}

export const CHALLENGE_ITEM_SPECS = buildChallengeItemSpecs()

/**
 * 3.30 全部 6 组特殊贤主之邀 × 24 目标结构化注册表（每组 +2 点，共 12 点；邀约本体在藏身处找奇拉克免费领取）。
 * 严格复用现有 `CHALLENGE_ITEM_SPECS`（#30 守卫/征服者）与 `BOSS_PROFIT_CATALOG`（#34 恐惧 5 巅峰 + 终极裂界双吃）。
 */
export const MAVEN_INVITATION_GROUPS = Object.freeze([
  Object.freeze({
    id: 'formed',
    nameCn: '贤主之邀：塑界守卫',
    shortNameCn: '塑界守卫',
    nameEn: "Maven's Invitation: The Formed",
    shortNameEn: 'The Formed',
    points: 2,
    mergeSpecId: 'sub:30.1',
    tipCn: '3.30 四守卫共享单一「塑界守卫地图」，放进地图仪后直接在图鉴点选对应守卫节点开图（缺几张买几张，合并查 1 次）。',
    tipEn: 'In 3.30 all 4 guardians use generic Shaper Guardian Map; pick each node on the Atlas (merged into 1 query).',
    targets: Object.freeze([
      Object.freeze({ id: 'formed:hydra', nameCn: '九头蛇巢穴', nameEn: 'Lair of the Hydra', marketSpecId: 'sub:30.2' }),
      Object.freeze({ id: 'formed:minotaur', nameCn: '牛头人迷宫', nameEn: 'Maze of the Minotaur', marketSpecId: 'sub:30.1' }),
      Object.freeze({ id: 'formed:phoenix', nameCn: '不死鸟锻台', nameEn: 'Forge of the Phoenix', marketSpecId: 'sub:30.4' }),
      Object.freeze({ id: 'formed:chimera', nameCn: '奇美拉领域', nameEn: 'Pit of the Chimera', marketSpecId: 'sub:30.3' })
    ])
  }),
  Object.freeze({
    id: 'twisted',
    nameCn: '贤主之邀：裂界守卫',
    shortNameCn: '裂界守卫',
    nameEn: "Maven's Invitation: The Twisted",
    shortNameEn: 'The Twisted',
    points: 2,
    tipCn: '按对应裂界守卫占领词缀筛选 T14+ 地图，开启贤主见证击杀后找奇拉克免费领邀约。',
    tipEn: 'Filter maps by each Elder Guardian implicit; witness all 4 then claim invitation from Kirac.',
    targets: Object.freeze([
      Object.freeze({ id: 'twisted:purifier', nameCn: '裂界守卫：净世', nameEn: 'The Purifier', marketSpecId: 'sub:30.6' }),
      Object.freeze({ id: 'twisted:constrictor', nameCn: '裂界守卫：绞杀', nameEn: 'The Constrictor', marketSpecId: 'sub:30.5' }),
      Object.freeze({ id: 'twisted:enslaver', nameCn: '裂界守卫：奴役', nameEn: 'The Enslaver', marketSpecId: 'sub:30.7' }),
      Object.freeze({ id: 'twisted:eradicator', nameCn: '裂界守卫：寂灭', nameEn: 'The Eradicator', marketSpecId: 'sub:30.8' })
    ])
  }),
  Object.freeze({
    id: 'forgotten',
    nameCn: '贤主之邀：虚空忆境',
    shortNameCn: '虚空忆境',
    nameEn: "Maven's Invitation: The Forgotten",
    shortNameEn: 'The Forgotten',
    points: 2,
    tipCn: '4 张独立遥远回忆传奇地图，勾选贤主见证通图后找奇拉克领取邀约。',
    tipEn: '4 distinct Synthesis Distant Memory unique maps; witness all 4 then claim from Kirac.',
    targets: Object.freeze([
      Object.freeze({ id: 'forgotten:rewritten', nameCn: '重著的遥远回忆', nameEn: 'Rewritten Distant Memory', marketSpecId: 'maven:distant_rewritten' }),
      Object.freeze({ id: 'forgotten:augmented', nameCn: '增强的遥远回忆', nameEn: 'Augmented Distant Memory', marketSpecId: 'maven:distant_augmented' }),
      Object.freeze({ id: 'forgotten:altered', nameCn: '改变的遥远回忆', nameEn: 'Altered Distant Memory', marketSpecId: 'maven:distant_altered' }),
      Object.freeze({ id: 'forgotten:twisted', nameCn: '扭曲的遥远回忆', nameEn: 'Twisted Distant Memory', marketSpecId: 'maven:distant_twisted' })
    ])
  }),
  Object.freeze({
    id: 'remembered',
    nameCn: '贤主之邀：回忆',
    shortNameCn: '回忆',
    nameEn: "Maven's Invitation: The Remembered",
    shortNameEn: 'The Remembered',
    points: 2,
    tipCn: '避坑：这 3 张图无法直接买卖地图物品，需买对应「回忆」通货（右键点异界图鉴开回忆链，终点图务必勾选贤主见证）；切勿错买成「回响」门票！',
    tipEn: 'Warning: Buy the Memory currency (apply to Atlas to spawn trace chain and witness the final map), NOT Echo boss fragments.',
    targets: Object.freeze([
      Object.freeze({ id: 'remembered:courtyard', nameCn: '荒废之庭', nameEn: 'Courtyard of Wasting', hintCn: '用「孤寂之回忆」开链', hintEn: 'via Memory of Loneliness', marketSpecId: 'maven:memory_loneliness' }),
      Object.freeze({ id: 'remembered:chambers', nameCn: '不净之殿', nameEn: 'Chambers of Impurity', hintCn: '用「创伤之回忆」开链', hintEn: 'via Memory of Trauma', marketSpecId: 'maven:memory_trauma' }),
      Object.freeze({ id: 'remembered:theatre', nameCn: '谎言剧院', nameEn: 'Theatre of Lies', hintCn: '用「敬仰之回忆」开链', hintEn: 'via Memory of Reverence', marketSpecId: 'maven:memory_reverence' })
    ])
  }),
  Object.freeze({
    id: 'feared',
    nameCn: '贤主之邀：恐惧',
    shortNameCn: '恐惧',
    nameEn: "Maven's Invitation: The Feared",
    shortNameEn: 'The Feared',
    points: 2,
    uberElderComboVariantId: 'uber-elder:normal',
    tipCn: '若「创世之境」与「缥缈幻境」同时未见证，打一趟「终极裂界者」开贤主见证可一趟双吃两者；先刷守卫/征服者/回忆图顺路还能省门票。',
    tipEn: 'Witnessing Uber Elder counts for both Shaper and Elder at once.',
    targets: Object.freeze([
      Object.freeze({ id: 'feared:cortex', nameCn: '脑层', nameEn: 'Cortex', hintCn: '维纳留斯', hintEn: 'Venarius', bossVariantId: 'venarius:normal', tickets: ticketsFromBossVariant('venarius:normal') }),
      Object.freeze({ id: 'feared:sirus', nameCn: '风暴之眼', nameEn: 'Eye of the Storm', hintCn: '希鲁斯 · 4 征服者之冠', hintEn: 'Sirus · 4 Crests', bossVariantId: 'sirus:normal', tickets: ticketsFromBossVariant('sirus:normal') }),
      Object.freeze({ id: 'feared:dread', nameCn: '敬仰之时', nameEn: 'Moment of Reverence', hintCn: '惊怖化形 · 敬仰之回响', hintEn: 'Incarnation of Dread', bossVariantId: 'incarnation-dread:normal', tickets: ticketsFromBossVariant('incarnation-dread:normal') }),
      Object.freeze({ id: 'feared:shaper', nameCn: '创世之境', nameEn: "The Shaper's Realm", hintCn: '塑界者 · 4 记忆碎片', hintEn: 'The Shaper · 4 Fragments', bossVariantId: 'shaper:normal', tickets: ticketsFromBossVariant('shaper:normal') }),
      Object.freeze({ id: 'feared:elder', nameCn: '缥缈幻境', nameEn: 'Absence of Value and Meaning', hintCn: '裂界者 · 4 裂界碎片', hintEn: 'The Elder · 4 Fragments', bossVariantId: 'elder:normal', tickets: ticketsFromBossVariant('elder:normal') })
    ])
  }),
  Object.freeze({
    id: 'elderslayers',
    nameCn: '贤主之邀：裂界屠杀者',
    shortNameCn: '裂界屠杀者',
    nameEn: "Maven's Invitation: The Elderslayers",
    shortNameEn: 'The Elderslayers',
    points: 2,
    tipCn: '按 4 位征服者要塞基底词缀筛选地图，开启贤主见证通图后找奇拉克免费领邀约。',
    tipEn: 'Filter maps by each Conqueror Citadel implicit; witness all 4 then claim from Kirac.',
    targets: Object.freeze([
      Object.freeze({ id: 'elderslayers:baran', nameCn: '圣战者巴兰', nameEn: 'Baran, The Crusader', marketSpecId: 'sub:30.9' }),
      Object.freeze({ id: 'elderslayers:veritania', nameCn: '救赎者维利塔妮娅', nameEn: 'Veritania, The Redeemer', marketSpecId: 'sub:30.10' }),
      Object.freeze({ id: 'elderslayers:al_hezmin', nameCn: '猎人阿尔赫兹敏', nameEn: 'Al-Hezmin, The Hunter', marketSpecId: 'sub:30.12' }),
      Object.freeze({ id: 'elderslayers:drox', nameCn: '督军狄洛克斯', nameEn: 'Drox, The Warlord', marketSpecId: 'sub:30.11' })
    ])
  })
])

export const MAVEN_INVITATION_GROUP_BY_ID = Object.freeze(
  Object.fromEntries(MAVEN_INVITATION_GROUPS.map((g) => [g.id, g]))
)

export function findMavenInvitationGroup(groupId) {
  const key = String(groupId || '').trim().toLowerCase()
  return key ? (MAVEN_INVITATION_GROUP_BY_ID[key] || null) : null
}

export function findMavenInvitationTarget(targetId) {
  const key = String(targetId || '').trim().toLowerCase()
  if (!key) return null
  for (const group of MAVEN_INVITATION_GROUPS) {
    const found = group.targets.find((t) => t.id === key)
    if (found) return { group, target: found }
  }
  return null
}

export function getMavenUberElderComboTickets() {
  return ticketsFromBossVariant('uber-elder:normal')
}

export function findChallengeItemSpec(specId) {
  const key = String(specId || '').trim()
  return key ? (CHALLENGE_ITEM_SPECS[key] || null) : null
}

export function getMarketSpecForSubItem(subId) {
  const key = String(subId || '').trim()
  return key ? (CHALLENGE_ITEM_SPECS[`sub:${key}`] || null) : null
}

export function getMarketSpecForThread(threadId) {
  const key = String(threadId || '').trim()
  return key ? (CHALLENGE_ITEM_SPECS[`thread:${key}`] || null) : null
}

export function getMarketSpecForConsumable(consumableId) {
  const key = String(consumableId || '').trim()
  return key ? (CHALLENGE_ITEM_SPECS[`consumable:${key}`] || null) : null
}

export function getMarketActionsForChallenge(challengeIndex) {
  const idx = Number(challengeIndex)
  if (!Number.isFinite(idx)) return []
  const actions = []
  for (const strategy of Object.values(CHALLENGE_STRATEGY_SPECS)) {
    if (strategy.hiddenFromHeaderActions) continue
    if (strategy.challengeIndex === idx || (strategy.linkedChallengeIndexes || []).includes(idx)) {
      actions.push({
        type: 'strategy',
        strategyId: strategy.id,
        subId: strategy.subId || null,
        buttonLabelCn: strategy.buttonLabelCn,
        buttonLabelEn: strategy.buttonLabelEn,
        l1Only: Boolean(strategy.l1Only)
      })
    }
  }
  const direct = CHALLENGE_ITEM_SPECS[`challenge:${idx}`]
  if (direct) {
    actions.push({
      type: 'single_item',
      specId: direct.id,
      subId: direct.subId || null,
      buttonLabelCn: `查 ${direct.nameCn}`,
      buttonLabelEn: `Check ${direct.nameEn}`
    })
  }
  return actions
}

/**
 * 构造双服官方 PoE Trade search 查询 payload（纯函数）。
 * 严格遵循：国服 `securable` / 国际服 `available`，`collapse: "true"` + `price: "chaos_divine"`，
 * 且对 3.30 梦魇 T17 地图绝不附带 `map_tier: 17`。
 */
export function buildTradeQueryPayload({ serverId = 'cn', spec = {}, overrides = {} } = {}) {
  const merged = { ...(spec || {}), ...(overrides || {}) }
  const isCn = serverId !== 'international'
  const query = {
    status: { option: resolveChallengeTradeStatus(serverId) }
  }

  // name（传奇名 / 传奇图名）
  const rawName = isCn
    ? (merged.tradeNameCn || (merged.rarity === 'unique' ? merged.nameCn : ''))
    : (merged.tradeNameEn || (merged.rarity === 'unique' ? merged.nameEn : ''))
  if (merged.explicitName !== undefined) {
    if (merged.explicitName) query.name = String(merged.explicitName)
  } else if (rawName && (merged.rarity === 'unique' || merged.useNameField)) {
    query.name = String(rawName)
  }

  // type（普通物品 / 通货 / 地图 / 宝石 / 内脏 / 命运卡 / 菌潮图 discriminator）
  const typeObj = isCn ? merged.typeObjectCn : merged.typeObjectEn
  const rawType = isCn
    ? (merged.typeCn || (!query.name ? (merged.tradeNameCn || merged.nameCn) : ''))
    : (merged.typeEn || (!query.name ? (merged.tradeNameEn || merged.nameEn) : ''))
  if (typeObj && typeof typeObj === 'object') {
    query.type = { ...typeObj }
  } else if (rawType && !merged.omitType) {
    query.type = String(rawType)
  }

  // stats 词缀过滤组
  if (Array.isArray(merged.statGroups) && merged.statGroups.length > 0) {
    query.stats = merged.statGroups.map((g) => ({
      type: g.type || 'and',
      ...(g.value ? { value: { ...g.value } } : {}),
      filters: Array.isArray(g.filters) ? g.filters.map((f) => ({ ...f })) : []
    }))
  } else {
    query.stats = [{ type: 'and', filters: [] }]
  }

  const filters = {}
  const typeFilters = {}
  if (merged.category) typeFilters.category = { option: String(merged.category) }
  if (merged.rarity) typeFilters.rarity = { option: String(merged.rarity) }
  if (Object.keys(typeFilters).length > 0) {
    filters.type_filters = { filters: typeFilters }
  }

  const miscFilters = {}
  if (merged.corrupted === 'true' || merged.corrupted === 'false') {
    miscFilters.corrupted = { option: merged.corrupted }
  }
  if (merged.mutated === 'true' || merged.mutated === 'false') {
    miscFilters.mutated = { option: merged.mutated }
  }
  if (merged.split === 'true' || merged.split === 'false') {
    miscFilters.split = { option: merged.split }
  }
  if (merged.identified === 'true' || merged.identified === 'false') {
    miscFilters.identified = { option: merged.identified }
  }
  if (Number(merged.qualityMin) > 0) {
    miscFilters.quality = { min: Math.trunc(Number(merged.qualityMin)) }
  }
  if (Number(merged.ilvlMin) > 0 || Number(merged.ilvlMax) > 0) {
    miscFilters.ilvl = {
      ...(Number(merged.ilvlMin) > 0 ? { min: Math.trunc(Number(merged.ilvlMin)) } : {}),
      ...(Number(merged.ilvlMax) > 0 ? { max: Math.trunc(Number(merged.ilvlMax)) } : {})
    }
  }
  if (Object.keys(miscFilters).length > 0) {
    filters.misc_filters = { filters: miscFilters }
  }

  // 3.30 梦魇 T17 地图绝不传 map_tier: 17（否则双服官方市集返回 0 挂单）
  const mapFilters = {}
  if (!merged.isNightmareMap && (Number(merged.mapTierMin) > 0 || Number(merged.mapTierMax) > 0)) {
    mapFilters.map_tier = {
      ...(Number(merged.mapTierMin) > 0 ? { min: Math.trunc(Number(merged.mapTierMin)) } : {}),
      ...(Number(merged.mapTierMax) > 0 ? { max: Math.trunc(Number(merged.mapTierMax)) } : {})
    }
  }
  if (Number(merged.areaLevelMin) > 0 || Number(merged.areaLevelMax) > 0) {
    mapFilters.area_level = {
      ...(Number(merged.areaLevelMin) > 0 ? { min: Math.trunc(Number(merged.areaLevelMin)) } : {}),
      ...(Number(merged.areaLevelMax) > 0 ? { max: Math.trunc(Number(merged.areaLevelMax)) } : {})
    }
  }
  if (merged.mapBlighted === 'true' || merged.mapBlighted === 'false') {
    mapFilters.map_blighted = { option: merged.mapBlighted }
  }
  if (Object.keys(mapFilters).length > 0) {
    filters.map_filters = { filters: mapFilters }
  }

  filters.trade_filters = {
    filters: {
      collapse: { option: merged.collapse === 'false' ? 'false' : 'true' },
      price: { option: merged.priceOption || 'chaos_divine' }
    }
  }

  query.filters = filters

  return {
    query,
    sort: { price: 'asc' }
  }
}

/**
 * 统一构造 #28 / #34 / #39 / 恐惧首领门票的官方 Trade search 查询 payload（含唯一图、区域等级、物等与基底词缀过滤）。
 */
export function buildBossTicketQueryPayload({ serverId = 'cn', ticket = {} } = {}) {
  const isUniqueMap = ticket?.tradeFilter?.kind === 'unique_map'
  return buildTradeQueryPayload({
    serverId,
    spec: {
      nameCn: isUniqueMap ? ticket.nameCn : undefined,
      nameEn: isUniqueMap ? ticket.nameEn : undefined,
      typeCn: isUniqueMap ? undefined : (ticket.baseTypeCn || ticket.nameCn),
      typeEn: isUniqueMap ? undefined : (ticket.baseTypeEn || ticket.nameEn),
      rarity: isUniqueMap ? 'unique' : undefined,
      category: ticket.category || undefined,
      ilvlMin: ticket.ilvlMin || undefined,
      areaLevelMin: ticket.areaLevelMin || undefined,
      statGroups: Array.isArray(ticket.statGroups) && ticket.statGroups.length > 0 ? ticket.statGroups : undefined
    }
  })
}

/**
 * 构造双服官方 PoE Trade exchange 查询 payload（纯函数）。
 */
export function buildExchangeQueryPayload({
  serverId = 'cn',
  wantSlug = '',
  haveSlugs = ['chaos', 'divine'],
  minimum = 1
} = {}) {
  const safeWant = String(wantSlug || '').trim()
  const safeMin = Math.max(1, Math.trunc(Number(minimum) || 1))
  return {
    query: {
      status: { option: resolveChallengeTradeStatus(serverId) },
      have: Array.isArray(haveSlugs) && haveSlugs.length ? haveSlugs : ['chaos'],
      want: safeWant ? [safeWant] : [],
      ...(safeMin > 1 ? { minimum: safeMin } : {})
    },
    sort: { have: 'asc' }
  }
}

/**
 * 构造 0 API 请求直达官方市集的浏览器 URL（或已执行 search 后的短 queryId URL）。
 */
export function buildDirectTradeUrl({
  serverId = 'cn',
  league = '',
  spec = null,
  queryPayload = null,
  queryId = '',
  exchangeSlug = '',
  exchangeMinimum = 1,
  isExchangeQueryId = false
} = {}) {
  const origin = resolveChallengeTradeOrigin(serverId)
  const safeLeague = String(league || '').trim()
  if (!safeLeague) return ''
  const encodedLeague = encodeURIComponent(safeLeague)

  const cleanQueryId = String(queryId || '').trim()
  if (cleanQueryId) {
    const mode = isExchangeQueryId ? 'exchange' : 'search'
    return `${origin}/trade/${mode}/${encodedLeague}/${encodeURIComponent(cleanQueryId)}`
  }

  const slug = String(exchangeSlug || (spec?.preferExchangeUrl ? spec?.exchangeSlug : '') || '').trim()
  if (slug && !queryPayload) {
    const safeMin = Math.max(1, Math.trunc(Number(exchangeMinimum || spec?.quantity || 1)))
    const exchangePayload = {
      exchange: {
        status: { option: resolveChallengeTradeStatus(serverId) },
        have: ['chaos'],
        want: [slug],
        ...(safeMin > 1 ? { minimum: safeMin } : {})
      }
    }
    return `${origin}/trade/exchange/${encodedLeague}?q=${encodeURIComponent(JSON.stringify(exchangePayload))}`
  }

  const payload = queryPayload || (spec ? buildTradeQueryPayload({ serverId, spec }) : null)
  if (!payload) return ''
  return `${origin}/trade/search/${encodedLeague}?q=${encodeURIComponent(JSON.stringify(payload))}`
}

/**
 * 构造 #20.4 指定老势力 + 槽位的稀有装备 Trade 查询 payload。
 */
export function buildInfluencedSlotQueryPayload({
  serverId = 'cn',
  influenceKey = 'shaper',
  category = 'accessory.amulet'
} = {}) {
  const inf = CLASSIC_INFLUENCE_BY_KEY[String(influenceKey || '').toLowerCase()]
  if (!inf) {
    throw new Error(`无效的经典老势力标识：${influenceKey}`)
  }
  return buildTradeQueryPayload({
    serverId,
    spec: {
      category,
      rarity: 'rare',
      omitType: true,
      statGroups: [
        {
          type: 'and',
          filters: [{ id: inf.statId }]
        }
      ]
    }
  })
}

/**
 * 构造 #20.2 3 合 1 未腐化非秽生传奇 Trade 查询 payload。
 */
export function buildThreeForOneUniqueQueryPayload({ serverId = 'cn', nameCn = '', nameEn = '' } = {}) {
  return buildTradeQueryPayload({
    serverId,
    spec: {
      nameCn,
      nameEn,
      rarity: 'unique',
      corrupted: 'false',
      mutated: 'false',
      omitType: true
    }
  })
}

function convertCurrencyToChaos(amount, currency, chaosPerDivine = 0) {
  const num = Number(amount)
  if (!Number.isFinite(num) || num <= 0) return null
  const key = String(currency || '').trim().toLowerCase()
  if (key === 'chaos') return num
  if (key === 'divine' && Number(chaosPerDivine) > 0) return num * Number(chaosPerDivine)
  if (key === 'alch' || key === 'alchemy') return num * 0.15
  if (key === 'alt' || key === 'alteration') return num * 0.1
  if (key === 'chis' || key === 'chisel') return num * 0.25
  if (key === 'fuse' || key === 'fusing') return num * 0.2
  if (key === 'vaal') return num * 0.5
  return null
}

function medianSorted(values = []) {
  if (!values.length) return null
  const mid = Math.floor(values.length / 2)
  return values.length % 2 === 1
    ? values[mid]
    : (values[mid - 1] + values[mid]) / 2
}

/**
 * 采购比价挂单稳健定价与「去藏身处」挂单提取纯函数：
 * - 剔除自身挂单与同卖家重复刷屏，按 chaosPerDivine 折算混沌石升序；
 * - 防钓鱼离群：
 *   - quantity === 1：样本 >= 5 跳过第 1 条取索引 1~3 中位数；样本 2~4 取索引 1；仅 1 条标记 lowSupply；
 *   - quantity > 1（如 3 合 1 传奇、2 枚戒指）：样本 >= quantity + 1 跳过第 1 条取索引 1..quantity 之和；
 *   - 若第 1 条 < 第 3 条 × 0.45，标记 `suspectedPriceFix: true`；
 * - 提取前 5 条可供玩家点击「去藏身处」的真实挂单列表 `listings`（含 hideoutToken/whisperToken/canTeleport）。
 */
export function summarizePurchaseListings(
  entries = [],
  {
    quantity = 1,
    accountName = '',
    chaosPerDivine = 0,
    total = 0,
    tradeUrl = '',
    queryId = ''
  } = {}
) {
  const safeQty = Math.max(1, Math.trunc(Number(quantity) || 1))
  const seenSellers = new Set()
  const samples = []

  for (const entry of Array.isArray(entries) ? entries : []) {
    const listing = entry?.listing || {}
    const price = listing.price || {}
    const amount = Number(price.amount)
    const currency = String(price.currency || '').trim().toLowerCase()
    const account = listing.account || {}
    const seller = String(account.name || account.lastCharacterName || entry?.id || '').trim()

    if (!Number.isFinite(amount) || amount <= 0 || !currency) continue
    if (accountName && account.name && account.name === accountName) continue
    if (seller && seenSellers.has(seller)) continue
    if (seller) seenSellers.add(seller)

    const chaosPrice = convertCurrencyToChaos(amount, currency, chaosPerDivine)
    if (chaosPrice === null) continue

    const item = entry?.item || {}
    const itemName = [item.name, item.typeLine]
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .join(' ') || String(item.baseType || '').trim()

    const hideoutToken = String(listing.hideout_token || '').trim()
    const whisperToken = String(listing.whisper_token || '').trim()
    const whisper = String(listing.whisper || '').trim()
    const listingId = String(entry?.id || '').trim()
    const safeQueryId = String(queryId || '').trim()

    samples.push({
      listingId,
      queryId: safeQueryId,
      itemName,
      amount,
      currency,
      priceText: `${amount} ${currency}`,
      chaosPrice: Number(chaosPrice.toFixed(2)),
      sellerName: seller,
      hideoutToken,
      whisperToken,
      whisper,
      indexed: String(listing.indexed || ''),
      instantBuyout: Boolean(hideoutToken) || ['psapi', 'securable'].includes(String(listing.method || '')),
      canTeleport: Boolean(hideoutToken || whisperToken || (safeQueryId && listingId))
    })
  }

  samples.sort((a, b) => a.chaosPrice - b.chaosPrice)

  const sampleCount = samples.length
  const suspectedPriceFix = sampleCount >= 3 && samples[0].chaosPrice < samples[2].chaosPrice * 0.45
  let robustChaos = null
  let unitChaos = null
  let lowSupply = false
  let insufficientListings = false

  if (safeQty === 1) {
    if (sampleCount >= 5) {
      const med = medianSorted(samples.slice(1, 4).map((s) => s.chaosPrice))
      unitChaos = med
      robustChaos = med
    } else if (sampleCount >= 2) {
      unitChaos = samples[1].chaosPrice
      robustChaos = samples[1].chaosPrice
      if (sampleCount === 2) lowSupply = true
    } else if (sampleCount === 1) {
      unitChaos = samples[0].chaosPrice
      robustChaos = samples[0].chaosPrice
      lowSupply = true
    }
  } else if (sampleCount >= safeQty + 1) {
    const picked = samples.slice(1, safeQty + 1)
    robustChaos = picked.reduce((acc, s) => acc + s.chaosPrice, 0)
    unitChaos = robustChaos / safeQty
  } else if (sampleCount >= safeQty) {
    const picked = samples.slice(0, safeQty)
    robustChaos = picked.reduce((acc, s) => acc + s.chaosPrice, 0)
    unitChaos = robustChaos / safeQty
    lowSupply = true
  } else if (sampleCount > 0) {
    const sum = samples.reduce((acc, s) => acc + s.chaosPrice, 0)
    const missing = safeQty - sampleCount
    const tailPrice = samples[sampleCount - 1].chaosPrice
    robustChaos = sum + missing * tailPrice
    unitChaos = robustChaos / safeQty
    lowSupply = true
    insufficientListings = true
  }

  const minChaos = sampleCount > 0 ? samples[0].chaosPrice : null
  const topListings = samples.slice(0, 5).map((item, idx) => ({
    ...item,
    isSuspectedPriceFix: idx === 0 && suspectedPriceFix
  }))

  return {
    quantity: safeQty,
    totalListings: Math.max(Number(total) || 0, sampleCount),
    sampleCount,
    unitChaos: unitChaos !== null ? Number(unitChaos.toFixed(2)) : null,
    robustChaos: robustChaos !== null ? Number(robustChaos.toFixed(2)) : null,
    minChaos: minChaos !== null ? Number(minChaos.toFixed(2)) : null,
    suspectedPriceFix,
    lowSupply,
    insufficientListings,
    tradeUrl: String(tradeUrl || ''),
    queryId: String(queryId || ''),
    listings: topListings
  }
}

function formatChaosBrief(val) {
  const n = Number(val)
  if (!Number.isFinite(n)) return '-'
  if (n >= 100) return String(Math.round(n))
  return n.toFixed(1).replace(/\.0$/, '')
}

/**
 * 浮士德通货交易所参考价说明提示文本（悬停 tooltip）。
 */
export function getCurrencyExchangeFallbackTooltip({ isEn = false } = {}) {
  return isEn
    ? 'Primarily traded via in-game Currency Exchange; no web instant-buyout listings found.'
    : '主要在游戏内通货交易所交易，网页直购暂无挂单'
}

/**
 * 挑战比价 N 选 K 列表单行价格标签纯函数：
 * 实查价 > 不可交易(无门票) > 浮士德通货市集参考价 > 实查无货(noListings/已核验空) > L1 参考估价 > 待查。
 * 严禁 L1 估价覆盖已实查确认无货（noListings: true）的条目。
 */
export function formatChallengePickItemPrice(item, { isEn = false, resultTier = '' } = {}) {
  if (!item || typeof item !== 'object') return isEn ? 'N/A' : '待查'
  if (item.setChaos != null) return `${formatChaosBrief(item.setChaos)} C/套`
  if (item.totalChaos != null) return `${formatChaosBrief(item.totalChaos)} C`
  if (item.robustChaos != null) return `${formatChaosBrief(item.robustChaos)} C`
  if (item.tradeable === false) return isEn ? 'Self-farm' : '无门票'
  if (item.currencyExchangeFallback === true && item.currencyExchangeChaos != null) {
    return isEn
      ? `Currency Exch ~${formatChaosBrief(item.currencyExchangeChaos)} C`
      : `通货市集 ~${formatChaosBrief(item.currencyExchangeChaos)} C`
  }
  if (item.noListings === true || item.verified === true) {
    return isEn ? 'No listings' : '暂无挂单'
  }
  if (item.l1SetChaos != null) return `~${formatChaosBrief(item.l1SetChaos)} C/套`
  if (item.l1TotalChaos != null) return `~${formatChaosBrief(item.l1TotalChaos)} C`
  if (item.l1Chaos != null) return `~${formatChaosBrief(item.l1Chaos)} C`
  if (resultTier === 'L2' && item.verified !== false) {
    return isEn ? 'No listings' : '暂无挂单'
  }
  return isEn ? 'N/A' : '待查'
}

/**
 * Boss 多门票子行价格标签纯函数（与父行 formatChallengePickItemPrice 保持 100% 口径一致）：
 * 实查价 > 浮士德通货市集参考价 > 已实查无货(noListings / parentVerified) > 未核验 L1 估价。
 */
export function formatChallengeBossTicketPrice(ticket, { parentVerified = false, isEn = false } = {}) {
  if (!ticket || typeof ticket !== 'object') return ''
  if (ticket.totalChaos != null) {
    return `${formatChaosBrief(ticket.totalChaos)} C`
  }
  if (ticket.currencyExchangeFallback === true && ticket.l1TotalChaos != null) {
    return isEn
      ? `Currency Exch ~${formatChaosBrief(ticket.l1TotalChaos)} C`
      : `通货市集 ~${formatChaosBrief(ticket.l1TotalChaos)} C`
  }
  if (ticket.noListings === true || parentVerified === true) {
    return isEn ? 'No listings' : '暂无挂单'
  }
  if (ticket.l1TotalChaos != null) {
    return `~${formatChaosBrief(ticket.l1TotalChaos)} C`
  }
  return ''
}

/**
 * 挑战比价 N 选 K 列表单行补充元信息纯函数：
 * 实查无货（noListings: true 或已核验无实价）绝不回退展示过期的 L1 15套/单价估算。
 */
export function formatChallengePickItemMeta(item, { strategyId = '', isEn = false } = {}) {
  if (!item || typeof item !== 'object') return ''
  const isVerifiedEmpty = item.noListings === true || (item.verified === true && item.setChaos == null && item.totalChaos == null && item.robustChaos == null)
  if (item.stackSize) {
    const x15 = isVerifiedEmpty ? null : (item.x15Chaos ?? item.l1X15Chaos)
    if (x15 != null) {
      return isEn
        ? `${item.stackSize}/set · 15 sets ~${formatChaosBrief(x15)}C`
        : `${item.stackSize}张/套 · 15套 ~${formatChaosBrief(x15)}C`
    }
    if (strategyId === 'ch19_25_corrupted_card') {
      return isEn ? `${item.stackSize}/set` : `${item.stackSize}张/套`
    }
  }
  if (item.quantity > 1 && (strategyId === 'ch25_tainted_currency' || strategyId === 'maven_invitation_missing')) {
    const unit = isVerifiedEmpty ? null : (item.unitChaos ?? item.l1UnitChaos)
    return unit != null ? `×${item.quantity}（单价 ${formatChaosBrief(unit)}C）` : `×${item.quantity}`
  }
  if (item.noteCn || item.noteEn) {
    return isEn ? (item.noteEn || item.noteCn) : (item.noteCn || item.noteEn)
  }
  return ''
}

/**
 * #19.2/#25.5 腐化命运卡结果摘要纯函数：
 * 仅在整轮完整探测结束（!res.partial）、probed > 0 且 allEmpty === true 时渲染「均无在售挂单」提示。
 */
export function formatCorruptedCardSummaryLine(res, { isEn = false } = {}) {
  if (!res || typeof res !== 'object') return ''
  const probed = Number(res.probedCount) || 0
  if (res.allEmpty === true && !res.partial && probed > 0) {
    return isEn
      ? `Checked ${probed} common corrupted div cards — no active listings right now. Open Trade ↗ to relax filters or buy via Faustus Currency Exchange.`
      : `已核验 ${probed} 张常见腐化命运卡，当前市集均无在售挂单（可点「市集 ↗」调整条件，或直接在游戏内浮士德通货交易所收购）`
  }
  const skipped = Number(res.skippedEmptyCount) || 0
  if (skipped > 0) {
    return isEn
      ? `Ranked from ${res.totalPoolCount || 109} corrupted-reward div cards (skipped ${skipped} out-of-stock · progresses #25.5 x15 & #19.2 x50).`
      : `从 ${res.totalPoolCount || 109} 张腐化奖励命运卡中优选（已自动跳过 ${skipped} 张市集无货卡 · 同时推进 #25.5 ×15 与 #19.2 ×50）`
  }
  return isEn
    ? `Ranked from ${res.totalPoolCount || 109} corrupted-reward div cards (progresses #25.5 x15 & #19.2 x50).`
    : `从 ${res.totalPoolCount || 109} 张腐化奖励命运卡中优选（同时推进 #25.5 ×15 与 #19.2 ×50）`
}
