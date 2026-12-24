import { stableCraftingId } from './model.js'

export const CRAFTING_RESOURCE_CATEGORIES = Object.freeze([
  'currency',
  'eldritch',
  'influence',
  'essence',
  'fossil',
  'resonator',
  'lifeforce',
  'beast',
  'catalyst',
  'tainted'
])

function normalizeResourceLookupKey(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+x\s*\d+(?:\.\d+)?\s*$/i, '')
    .replace(/[\s·'’`]+/g, ' ')
    .trim()
    .toLowerCase()
}

function normalizeCompactCjkKey(value) {
  const raw = String(value ?? '').trim()
  if (!/[\u3400-\u9fff]/u.test(raw)) return ''
  return raw
    .replace(/\s+x\s*\d+(?:\.\d+)?\s*$/i, '')
    .replace(/[\s·•・]+/g, '')
    .toLowerCase()
}

function makeResourceEntry({
  resourceId,
  nameCn,
  nameEn,
  category,
  aliasesCn = [],
  aliasesEn = [],
  legacyIds = []
}) {
  const allCn = [...new Set([nameCn, ...aliasesCn].map((s) => String(s || '').trim()).filter(Boolean))]
  const allEn = [...new Set([nameEn, ...aliasesEn].map((s) => String(s || '').trim()).filter(Boolean))]
  const computedLegacyHashes = [
    ...allCn.map((s) => stableCraftingId('resource', s)),
    ...allEn.map((s) => stableCraftingId('resource', s))
  ]
  const allLegacyIds = [...new Set([...legacyIds, ...computedLegacyHashes].filter((id) => id && id !== resourceId))]
  return Object.freeze({
    resourceId,
    nameCn,
    nameEn,
    category,
    aliasesCn: Object.freeze(allCn),
    aliasesEn: Object.freeze(allEn),
    legacyIds: Object.freeze(allLegacyIds)
  })
}

const ESSENCE_TYPE_MATRIX = Object.freeze([
  ['Greed', '贪婪', 1],
  ['Contempt', '轻视', 1],
  ['Hatred', '憎恨', 1],
  ['Woe', '悲痛', 1],
  ['Fear', '恐惧', 2],
  ['Anger', '愤怒', 2],
  ['Torment', '折磨', 2],
  ['Sorrow', '哀惜', 2],
  ['Rage', '肆虐', 3],
  ['Suffering', '苦难', 3],
  ['Wrath', '雷霆', 3],
  ['Doubt', '疑惑', 3],
  ['Loathing', '厌恶', 4],
  ['Zeal', '热情', 4],
  ['Anguish', '煎熬', 4],
  ['Spite', '刻毒', 4],
  ['Scorn', '傲视', 5],
  ['Envy', '忌妒', 5],
  ['Misery', '凄惨', 5],
  ['Dread', '忌惮', 5]
])

// Note: Weeping (tier 3) includes Doubt, Rage, Suffering, Wrath + tier 1..2 except Anger/Fear/Greed...
// Wait: in dataset.json, Weeping has 13 types (excludes Torment? Let's include all standard 7 tiers x 20 types where valid in PoE1 so every dataset essence ID maps 1:1!)
const ESSENCE_TIERS = Object.freeze([
  [1, 'Whispering', '低语'],
  [2, 'Muttering', '呢喃'],
  [3, 'Weeping', '啼泣'],
  [4, 'Wailing', '哀嚎'],
  [5, 'Screaming', '咆哮'],
  [6, 'Shrieking', '尖啸'],
  [7, 'Deafening', '破空']
])

const SPECIAL_TIER8_ESSENCES = Object.freeze([
  ['Horror', '极恐'],
  ['Delirium', '谵妄'],
  ['Hysteria', '浮夸'],
  ['Insanity', '错乱'],
  ['Desolation', '哀恸'],
  ['Trickery', '诡计']
])

function buildEssenceEntries() {
  const entries = []
  for (const [tierNum, tierEn, tierCn] of ESSENCE_TIERS) {
    for (const [typeEn, typeCn, minTier] of ESSENCE_TYPE_MATRIX) {
      if (tierNum < minTier) continue
      const sourceId = `${tierEn}_Essence_of_${typeEn}`
      const slug = `${tierEn.toLowerCase()}-essence-of-${typeEn.toLowerCase()}`
      const nameCn = `${typeCn}之${tierCn}精华`
      const nameEn = `${tierEn} Essence of ${typeEn}`
      entries.push(makeResourceEntry({
        resourceId: `essence:${sourceId}`,
        nameCn,
        nameEn,
        category: 'essence',
        aliasesCn: [`${tierCn}之${typeCn}精华`],
        legacyIds: [`essence:${slug}`]
      }))
    }
  }
  for (const [typeEn, typeCn] of SPECIAL_TIER8_ESSENCES) {
    const sourceId = `Essence_of_${typeEn}`
    const slug = `essence-of-${typeEn.toLowerCase()}`
    entries.push(makeResourceEntry({
      resourceId: `essence:${sourceId}`,
      nameCn: `${typeCn}精华`,
      nameEn: `Essence of ${typeEn}`,
      category: 'essence',
      aliasesCn: [`腐化之${typeCn}精华`],
      legacyIds: [`essence:${slug}`]
    }))
  }
  return entries
}

const CORE_CURRENCY_ENTRIES = [
  {
    resourceId: 'currency:chaos',
    nameCn: '混沌石',
    nameEn: 'Chaos Orb',
    category: 'currency',
    legacyIds: ['currency:chaos-orb']
  },
  {
    resourceId: 'currency:divine',
    nameCn: '神圣石',
    nameEn: 'Divine Orb',
    category: 'currency',
    legacyIds: ['currency:divine-orb']
  },
  {
    resourceId: 'currency:exalted',
    nameCn: '崇高石',
    nameEn: 'Exalted Orb',
    category: 'currency',
    legacyIds: ['currency:exalted-orb']
  },
  {
    resourceId: 'currency:annulment',
    nameCn: '剥离石',
    nameEn: 'Orb of Annulment',
    category: 'currency',
    aliasesCn: ['无效石'],
    legacyIds: ['currency:annul', 'currency:orb-of-annulment']
  },
  {
    resourceId: 'currency:scouring',
    nameCn: '重铸石',
    nameEn: 'Orb of Scouring',
    category: 'currency',
    legacyIds: ['currency:scour', 'currency:orb-of-scouring']
  },
  {
    resourceId: 'currency:regal',
    nameCn: '富豪石',
    nameEn: 'Regal Orb',
    category: 'currency',
    legacyIds: ['currency:regal-orb']
  },
  {
    resourceId: 'currency:alchemy',
    nameCn: '点金石',
    nameEn: 'Orb of Alchemy',
    category: 'currency',
    legacyIds: ['currency:alch', 'currency:orb-of-alchemy']
  },
  {
    resourceId: 'currency:alteration',
    nameCn: '改造石',
    nameEn: 'Orb of Alteration',
    category: 'currency',
    legacyIds: ['currency:alt', 'currency:orb-of-alteration']
  },
  {
    resourceId: 'currency:augmentation',
    nameCn: '增幅石',
    nameEn: 'Orb of Augmentation',
    category: 'currency',
    legacyIds: ['currency:aug', 'currency:orb-of-augmentation']
  },
  {
    resourceId: 'currency:transmutation',
    nameCn: '蜕变石',
    nameEn: 'Orb of Transmutation',
    category: 'currency',
    legacyIds: ['currency:transmute', 'currency:orb-of-transmutation']
  },
  {
    resourceId: 'currency:sacred',
    nameCn: '圣玉',
    nameEn: 'Sacred Orb',
    category: 'currency',
    aliasesCn: ['崇神石'],
    legacyIds: ['currency:sacred-orb']
  },
  {
    resourceId: 'currency:blessed',
    nameCn: '祝福石',
    nameEn: 'Blessed Orb',
    category: 'currency',
    legacyIds: ['currency:blessed-orb']
  },
  {
    resourceId: 'currency:fracturing',
    nameCn: '破溃宝珠',
    nameEn: 'Fracturing Orb',
    category: 'currency',
    aliasesCn: ['破裂宝珠'],
    legacyIds: ['currency:fracturing-orb']
  },
  {
    resourceId: 'currency:foulborn-augmentation',
    nameCn: '秽生增幅石',
    nameEn: 'Foulborn Orb of Augmentation',
    category: 'currency',
    legacyIds: ['currency:foulborn-orb-of-augmentation']
  },
  {
    resourceId: 'currency:foulborn-regal',
    nameCn: '秽生富豪石',
    nameEn: 'Foulborn Regal Orb',
    category: 'currency',
    legacyIds: ['currency:foulborn-regal-orb']
  },
  {
    resourceId: 'currency:foulborn-exalted',
    nameCn: '秽生崇高石',
    nameEn: 'Foulborn Exalted Orb',
    category: 'currency',
    legacyIds: ['currency:foulborn-exalted-orb']
  },
  {
    resourceId: 'currency:veiled-chaos-orb',
    nameCn: '加密混沌石',
    nameEn: 'Veiled Chaos Orb',
    category: 'currency',
    aliasesCn: ['隐匿混沌石', '影匿混沌石'],
    legacyIds: ['currency:veiled-chaos']
  },
  {
    resourceId: 'currency:veiled-exalted-orb',
    nameCn: '加密崇高石',
    nameEn: 'Veiled Exalted Orb',
    category: 'currency',
    aliasesCn: ['隐匿崇高石', '影匿崇高石', '加密宝珠'],
    aliasesEn: ['Veiled Orb'],
    legacyIds: ['currency:veiled-exalted', 'currency:veiled-orb']
  },
  {
    resourceId: 'currency:vaal',
    nameCn: '瓦尔宝珠',
    nameEn: 'Vaal Orb',
    category: 'currency',
    legacyIds: ['currency:vaal-orb']
  },
  {
    resourceId: 'currency:chance',
    nameCn: '机会石',
    nameEn: 'Orb of Chance',
    category: 'currency',
    legacyIds: ['currency:orb-of-chance']
  },
  {
    resourceId: 'currency:jewellers',
    nameCn: '工匠石',
    nameEn: "Jeweller's Orb",
    category: 'currency',
    aliasesCn: ['珠宝匠石'],
    legacyIds: ['currency:jewellers-orb']
  },
  {
    resourceId: 'currency:fusing',
    nameCn: '链接石',
    nameEn: 'Orb of Fusing',
    category: 'currency',
    aliasesCn: ['链结石'],
    legacyIds: ['currency:orb-of-fusing']
  },
  {
    resourceId: 'currency:chromatic',
    nameCn: '幻色石',
    nameEn: 'Chromatic Orb',
    category: 'currency',
    legacyIds: ['currency:chrome', 'currency:chromatic-orb']
  },
  {
    resourceId: 'currency:armourers-scrap',
    nameCn: '护甲片',
    nameEn: "Armourer's Scrap",
    category: 'currency',
    legacyIds: ['currency:scrap']
  },
  {
    resourceId: 'currency:blacksmiths-whetstone',
    nameCn: '磨刀石',
    nameEn: "Blacksmith's Whetstone",
    category: 'currency',
    legacyIds: ['currency:whetstone']
  },
  {
    resourceId: 'currency:glassblowers-bauble',
    nameCn: '玻璃弹珠',
    nameEn: "Glassblower's Bauble",
    category: 'currency',
    legacyIds: ['currency:bauble']
  },
  {
    resourceId: 'currency:gcp',
    nameCn: '宝石匠的棱镜',
    nameEn: "Gemcutter's Prism",
    category: 'currency',
    legacyIds: ['currency:gemcutters-prism']
  }
].map(makeResourceEntry)

const ELDRITCH_ENTRIES = [
  {
    resourceId: 'currency:lesser-eldritch-ember',
    nameCn: '次级古灵余烬',
    nameEn: 'Lesser Eldritch Ember',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:greater-eldritch-ember',
    nameCn: '高级古灵余烬',
    nameEn: 'Greater Eldritch Ember',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:grand-eldritch-ember',
    nameCn: '上级古灵余烬',
    nameEn: 'Grand Eldritch Ember',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:exceptional-eldritch-ember',
    nameCn: '卓越古灵余烬',
    nameEn: 'Exceptional Eldritch Ember',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:lesser-eldritch-ichor',
    nameCn: '次级古灵溶液',
    nameEn: 'Lesser Eldritch Ichor',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:greater-eldritch-ichor',
    nameCn: '高级古灵溶液',
    nameEn: 'Greater Eldritch Ichor',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:grand-eldritch-ichor',
    nameCn: '上级古灵溶液',
    nameEn: 'Grand Eldritch Ichor',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:exceptional-eldritch-ichor',
    nameCn: '卓越古灵溶液',
    nameEn: 'Exceptional Eldritch Ichor',
    category: 'eldritch'
  },
  {
    resourceId: 'currency:eldritch-chaos',
    nameCn: '古灵混沌石',
    nameEn: 'Eldritch Chaos Orb',
    category: 'eldritch',
    legacyIds: ['currency:eldritch-chaos-orb']
  },
  {
    resourceId: 'currency:eldritch-exalted',
    nameCn: '古灵崇高石',
    nameEn: 'Eldritch Exalted Orb',
    category: 'eldritch',
    legacyIds: ['currency:eldritch-exalted-orb']
  },
  {
    resourceId: 'currency:eldritch-annulment',
    nameCn: '古灵无效石',
    nameEn: 'Eldritch Orb of Annulment',
    category: 'eldritch',
    aliasesCn: ['古灵剥离石'],
    legacyIds: ['currency:eldritch-orb-of-annulment']
  },
  {
    resourceId: 'currency:orb-of-conflict',
    nameCn: '冲突石',
    nameEn: 'Orb of Conflict',
    category: 'eldritch',
    aliasesCn: ['冲突宝珠']
  }
].map(makeResourceEntry)

const INFLUENCE_ENTRIES = [
  {
    resourceId: 'currency:crusader-exalted',
    nameCn: '圣战者的崇高石',
    nameEn: "Crusader's Exalted Orb",
    category: 'influence',
    legacyIds: ['currency:crusaders-exalted-orb']
  },
  {
    resourceId: 'currency:redeemer-exalted',
    nameCn: '救赎者的崇高石',
    nameEn: "Redeemer's Exalted Orb",
    category: 'influence',
    legacyIds: ['currency:redeemers-exalted-orb']
  },
  {
    resourceId: 'currency:hunter-exalted',
    nameCn: '狩猎者的崇高石',
    nameEn: "Hunter's Exalted Orb",
    category: 'influence',
    aliasesCn: ['猎人的崇高石'],
    legacyIds: ['currency:hunters-exalted-orb']
  },
  {
    resourceId: 'currency:warlord-exalted',
    nameCn: '督军的崇高石',
    nameEn: "Warlord's Exalted Orb",
    category: 'influence',
    legacyIds: ['currency:warlords-exalted-orb']
  },
  {
    resourceId: 'currency:orb-of-dominance',
    nameCn: '统御宝珠',
    nameEn: 'Orb of Dominance',
    category: 'influence',
    aliasesEn: ["Maven's Orb"],
    legacyIds: ['currency:mavens-orb']
  },
  {
    resourceId: 'currency:awakeners-orb',
    nameCn: '觉醒者之石',
    nameEn: "Awakener's Orb",
    category: 'influence'
  }
].map(makeResourceEntry)

const FOSSIL_ENTRIES = [
  ['scorched', '炽炎化石', 'Scorched Fossil'],
  ['frigid', '冰冽化石', 'Frigid Fossil'],
  ['metallic', '金属化石', 'Metallic Fossil'],
  ['jagged', '锯齿化石', 'Jagged Fossil'],
  ['aberrant', '畸变化石', 'Aberrant Fossil'],
  ['pristine', '原始化石', 'Pristine Fossil'],
  ['dense', '致密化石', 'Dense Fossil'],
  ['corroded', '腐蚀化石', 'Corroded Fossil'],
  ['prismatic', '五彩化石', 'Prismatic Fossil'],
  ['aetheric', '以太化石', 'Aetheric Fossil'],
  ['serrated', '狼牙化石', 'Serrated Fossil'],
  ['lucent', '透光化石', 'Lucent Fossil'],
  ['shuddering', '震颤化石', 'Shuddering Fossil'],
  ['bound', '绑缚化石', 'Bound Fossil'],
  ['opulent', '丰裕化石', 'Opulent Fossil'],
  ['deft', '机巧化石', 'Deft Fossil'],
  ['fundamental', '根基化石', 'Fundamental Fossil'],
  ['faceted', '棱面化石', 'Faceted Fossil'],
  ['bloodstained', '溅血化石', 'Bloodstained Fossil'],
  ['hollow', '镂空化石', 'Hollow Fossil'],
  ['fractured', '分裂化石', 'Fractured Fossil'],
  ['glyphic', '雕刻化石', 'Glyphic Fossil'],
  ['tangled', '纠缠化石', 'Tangled Fossil'],
  ['sanctified', '圣洁化石', 'Sanctified Fossil'],
  ['gilded', '镶金化石', 'Gilded Fossil']
].map(([id, nameCn, nameEn]) => makeResourceEntry({
  resourceId: `fossil:${id}`,
  nameCn,
  nameEn,
  category: 'fossil',
  legacyIds: [`fossil:${id}-fossil`]
}))

const RESONATOR_ENTRIES = [
  ['primitive', '原始混乱共振器', 'Primitive Chaotic Resonator'],
  ['potent', '强能混乱共振器', 'Potent Chaotic Resonator'],
  ['powerful', '巨能混乱共振器', 'Powerful Chaotic Resonator'],
  ['prime', '威能混乱共振器', 'Prime Chaotic Resonator']
].map(([id, nameCn, nameEn]) => makeResourceEntry({
  resourceId: `resonator:${id}`,
  nameCn,
  nameEn,
  category: 'resonator',
  legacyIds: [`resonator:${id}-chaotic-resonator`]
}))

const LIFEFORCE_ENTRIES = [
  {
    resourceId: 'resource:harvest:wild-crystallised-lifeforce',
    nameCn: '狂野紫晶命能',
    nameEn: 'Wild Crystallised Lifeforce',
    category: 'lifeforce',
    aliasesCn: ['荒野结晶命能', '紫晶命能'],
    legacyIds: ['lifeforce:wild', 'lifeforce:wild-crystallised-lifeforce', 'currency:wild-lifeforce']
  },
  {
    resourceId: 'resource:harvest:vivid-crystallised-lifeforce',
    nameCn: '活性黄晶命能',
    nameEn: 'Vivid Crystallised Lifeforce',
    category: 'lifeforce',
    aliasesCn: ['生机结晶命能', '黄晶命能'],
    legacyIds: ['lifeforce:vivid', 'lifeforce:vivid-crystallised-lifeforce', 'currency:vivid-lifeforce']
  },
  {
    resourceId: 'resource:harvest:primal-crystallised-lifeforce',
    nameCn: '原始蓝晶命能',
    nameEn: 'Primal Crystallised Lifeforce',
    category: 'lifeforce',
    aliasesCn: ['原始结晶命能', '蓝晶命能'],
    legacyIds: ['lifeforce:primal', 'lifeforce:primal-crystallised-lifeforce', 'currency:primal-lifeforce']
  },
  {
    resourceId: 'resource:harvest:sacred-crystallised-lifeforce',
    nameCn: '神圣白晶命能',
    nameEn: 'Sacred Crystallised Lifeforce',
    category: 'lifeforce',
    aliasesCn: ['神圣结晶命能', '白晶命能'],
    legacyIds: ['lifeforce:sacred', 'lifeforce:sacred-crystallised-lifeforce', 'currency:sacred-lifeforce']
  },
  {
    resourceId: 'resource:harvest:crystallised-rancour',
    nameCn: '憎恨结晶',
    nameEn: 'Crystallised Rancour',
    category: 'lifeforce',
    aliasesCn: ['结晶怨恨'],
    legacyIds: ['lifeforce:rancour', 'lifeforce:crystallised-rancour', 'currency:sandswept-lifeforce']
  }
].map(makeResourceEntry)

const BEAST_ENTRIES = [
  {
    resourceId: 'beast:wild-bristle-matron',
    nameCn: '荒野鬃毛母兽',
    nameEn: 'Wild Bristle Matron',
    category: 'beast',
    aliasesCn: ['荒野母兽']
  },
  {
    resourceId: 'beast:craicic-chimeral',
    nameCn: '深海奇美拉',
    nameEn: 'Craicic Chimeral',
    category: 'beast',
    aliasesCn: ['深海鸣蛙'],
    aliasesEn: ['Craicic Croaker'],
    legacyIds: ['beast:craicic-croaker']
  },
  {
    resourceId: 'beast:farric-wolf-alpha',
    nameCn: '大地狼首领',
    nameEn: 'Farric Wolf Alpha',
    category: 'beast',
    aliasesCn: ['大地巨狼']
  },
  {
    resourceId: 'beast:farric-lynx-alpha',
    nameCn: '大地山猫首领',
    nameEn: 'Farric Lynx Alpha',
    category: 'beast',
    aliasesCn: ['大地巨型猞猁']
  },
  {
    resourceId: 'beast:the-black-morrigan',
    nameCn: '黑羽莫尔根',
    nameEn: 'The Black Mórrígan',
    category: 'beast',
    aliasesCn: ['黑羽之莫丽根'],
    aliasesEn: ['Black Mórrígan', 'The Black Morrigan', 'Black Morrigan'],
    legacyIds: ['beast:black-morrigan']
  },
  {
    resourceId: 'beast:craicic-maw',
    nameCn: '深海巨口',
    nameEn: 'Craicic Maw',
    category: 'beast',
    aliasesCn: ['深海裂齿兽']
  },
  {
    resourceId: 'beast:fenumal-devourer',
    nameCn: '暗夜吞噬者',
    nameEn: 'Fenumal Devourer',
    category: 'beast'
  },
  {
    resourceId: 'beast:saqawine-blood-viper',
    nameCn: '天空血毒蛇',
    nameEn: 'Saqawine Blood Viper',
    category: 'beast',
    aliasesCn: ['苍空毒血蛇']
  },
  {
    resourceId: 'beast:farric-goliath',
    nameCn: '大地巨兽',
    nameEn: 'Farric Goliath',
    category: 'beast',
    aliasesCn: ['大地野兽', '大地针背兽']
  },
  {
    resourceId: 'beast:fenumal-queen',
    nameCn: '暗夜女皇',
    nameEn: 'Fenumal Queen',
    category: 'beast',
    aliasesCn: ['暗夜女王']
  },
  {
    resourceId: 'beast:craicic-watcher',
    nameCn: '深海守望者',
    nameEn: 'Craicic Watcher',
    category: 'beast'
  },
  {
    resourceId: 'beast:fenumal-scrabbler',
    nameCn: '暗夜掘地虫',
    nameEn: 'Fenumal Scrabbler',
    category: 'beast',
    aliasesCn: ['暗夜毒蝎', '暗夜收割者']
  },
  {
    resourceId: 'beast:farrul-first-of-the-plains',
    nameCn: '大地之初·法瑞尔',
    nameEn: 'Farrul, First of the Plains',
    category: 'beast',
    aliasesCn: ['大地初子 法瑞尔', '大地初子法瑞尔']
  },
  {
    resourceId: 'beast:saqawal-first-of-the-sky',
    nameCn: '天空之初·萨奇沃',
    nameEn: 'Saqawal, First of the Sky',
    category: 'beast',
    aliasesCn: ['苍空初子 萨奇沃', '苍空初子萨奇沃']
  },
  {
    resourceId: 'beast:craiceann-first-of-the-deep',
    nameCn: '深海之初·克莱森',
    nameEn: 'Craiceann, First of the Deep',
    category: 'beast',
    aliasesCn: ['深海初子 克林斯昂', '深海初子克林斯昂']
  },
  {
    resourceId: 'beast:fenumus-first-of-the-night',
    nameCn: '暗夜之初·菲努姆斯',
    nameEn: 'Fenumus, First of the Night',
    category: 'beast',
    aliasesCn: ['暗夜初子 费努姆斯', '暗夜初子费努姆斯']
  },
  {
    resourceId: 'beast:craicic-shield-crab',
    nameCn: '深海盾蟹',
    nameEn: 'Craicic Shield Crab',
    category: 'beast',
    aliasesCn: ['深海附壳巨蟹']
  },
  {
    resourceId: 'beast:craicic-sand-spitter',
    nameCn: '深海吐沙蟹',
    nameEn: 'Craicic Sand Spitter',
    category: 'beast',
    aliasesCn: ['深海喷砂爪蟹']
  }
].map(makeResourceEntry)

const CATALYST_ENTRIES = [
  ['abrasive', '研磨催化剂', 'Abrasive Catalyst'],
  ['accelerating', '加速催化剂', 'Accelerating Catalyst'],
  ['fertile', '丰沃催化剂', 'Fertile Catalyst'],
  ['imbued', '灌注催化剂', 'Imbued Catalyst'],
  ['intrinsic', '内在催化剂', 'Intrinsic Catalyst'],
  ['noxious', '有害催化剂', 'Noxious Catalyst'],
  ['prismatic', '棱光催化剂', 'Prismatic Catalyst'],
  ['tempering', '回火催化剂', 'Tempering Catalyst'],
  ['turbulent', '猛烈催化剂', 'Turbulent Catalyst'],
  ['unstable', '不稳定的催化剂', 'Unstable Catalyst'],
  ['sinistral', '左旋催化剂', 'Sinistral Catalyst'],
  ['dextral', '右旋催化剂', 'Dextral Catalyst']
].map(([id, nameCn, nameEn]) => makeResourceEntry({
  resourceId: `currency:catalyst-${id}`,
  nameCn,
  nameEn,
  category: 'catalyst',
  legacyIds: [`catalyst:${id}`]
}))

const TAINTED_ENTRIES = [
  ['tainted-chromatic', '污秽幻色石', 'Tainted Chromatic Orb'],
  ['tainted-jewellers', '污秽工匠石', "Tainted Jeweller's Orb"],
  ['tainted-fusing', '污秽链结石', 'Tainted Orb of Fusing'],
  ['tainted-armourers-scrap', '污秽护甲片', "Tainted Armourer's Scrap"],
  ['tainted-blacksmith-whetstone', '污秽磨刀石', "Tainted Blacksmith's Whetstone"],
  ['tainted-exalted', '污秽崇高石', 'Tainted Exalted Orb'],
  ['tainted-chaos', '污秽混沌石', 'Tainted Chaos Orb'],
  ['tainted-divine-teardrop', '污染神泪', 'Tainted Divine Teardrop']
].map(([id, nameCn, nameEn]) => makeResourceEntry({
  resourceId: `currency:${id}`,
  nameCn,
  nameEn,
  category: 'tainted'
}))

export const CRAFTING_RESOURCE_CATALOG = Object.freeze([
  ...CORE_CURRENCY_ENTRIES,
  ...ELDRITCH_ENTRIES,
  ...INFLUENCE_ENTRIES,
  ...LIFEFORCE_ENTRIES,
  ...buildEssenceEntries(),
  ...FOSSIL_ENTRIES,
  ...RESONATOR_ENTRIES,
  ...BEAST_ENTRIES,
  ...CATALYST_ENTRIES,
  ...TAINTED_ENTRIES
])

const BY_ID = new Map()
const BY_LOOKUP_KEY = new Map()

for (const entry of CRAFTING_RESOURCE_CATALOG) {
  BY_ID.set(entry.resourceId, entry)
  BY_ID.set(entry.resourceId.toLowerCase(), entry)
  for (const legacyId of entry.legacyIds) {
    if (!BY_ID.has(legacyId)) BY_ID.set(legacyId, entry)
    if (!BY_ID.has(legacyId.toLowerCase())) BY_ID.set(legacyId.toLowerCase(), entry)
  }
  for (const alias of [...entry.aliasesCn, ...entry.aliasesEn]) {
    const key = normalizeResourceLookupKey(alias)
    if (key && !BY_LOOKUP_KEY.has(key)) BY_LOOKUP_KEY.set(key, entry)
    const compact = normalizeCompactCjkKey(alias)
    if (compact && !BY_LOOKUP_KEY.has(compact)) BY_LOOKUP_KEY.set(compact, entry)
  }
}

export function getCraftingResourceById(resourceId) {
  const key = String(resourceId ?? '').trim()
  if (!key) return null
  return BY_ID.get(key) || BY_ID.get(key.toLowerCase()) || null
}

export function resolveCraftingResource(input) {
  if (!input) return null
  if (typeof input === 'string') {
    const byId = getCraftingResourceById(input)
    if (byId) return byId
    const key = normalizeResourceLookupKey(input)
    const compact = normalizeCompactCjkKey(input)
    return (key && BY_LOOKUP_KEY.get(key)) || (compact && BY_LOOKUP_KEY.get(compact)) || null
  }
  if (typeof input === 'object') {
    if (input.resourceId) {
      const byId = getCraftingResourceById(input.resourceId)
      if (byId) return byId
    }
    const candidates = [
      input.engname,
      input.englishName,
      input.nameEn,
      input.item_name,
      input.itemName,
      input.resourceName,
      input.name,
      input.nameCn
    ]
    for (const candidate of candidates) {
      if (!candidate) continue
      const byId = getCraftingResourceById(candidate)
      if (byId) return byId
      const key = normalizeResourceLookupKey(candidate)
      if (key && BY_LOOKUP_KEY.has(key)) return BY_LOOKUP_KEY.get(key)
      const compact = normalizeCompactCjkKey(candidate)
      if (compact && BY_LOOKUP_KEY.has(compact)) return BY_LOOKUP_KEY.get(compact)
    }
  }
  return null
}

export function resolveCraftingResourceId(input) {
  return resolveCraftingResource(input)?.resourceId || ''
}

export function listRequiredCraftingResources({ locale = 'zh-CN', categories = null } = {}) {
  const allowedCategories = Array.isArray(categories) && categories.length
    ? new Set(categories)
    : null
  const useEn = String(locale || '').toLowerCase().startsWith('en')
  return CRAFTING_RESOURCE_CATALOG
    .filter((entry) => !allowedCategories || allowedCategories.has(entry.category))
    .map((entry) => ({
      resourceId: entry.resourceId,
      resourceName: useEn ? entry.nameEn : entry.nameCn,
      nameCn: entry.nameCn,
      nameEn: entry.nameEn,
      category: entry.category
    }))
}

/**
 * 将 canonical resourceId 的混沌单价同步镜像到所有历史 hash / 别名 resourceId（例如 dataset.json 工艺台
 * `resource:5ddaf6a3dcaa559d` -> `currency:chaos`、`lifeforce:wild` <-> `resource:harvest:wild-crystallised-lifeforce`），
 * 确保任意模块按任一合法 ID 读取 priceMap 均不会漏价。
 */
export function expandPriceMapAliases(priceMap = {}) {
  const expanded = { ...(priceMap || {}) }
  for (const [rawId, rawVal] of Object.entries(priceMap || {})) {
    const num = Number(rawVal)
    if (!(Number.isFinite(num) && num > 0)) continue
    const entry = getCraftingResourceById(rawId)
    if (!entry) continue
    if (!(Number(expanded[entry.resourceId]) > 0)) {
      expanded[entry.resourceId] = num
    }
    const canonicalVal = Number(expanded[entry.resourceId]) || num
    for (const legacyId of entry.legacyIds) {
      if (!(Number(expanded[legacyId]) > 0)) {
        expanded[legacyId] = canonicalVal
      }
    }
  }
  return expanded
}

/**
 * 将 canonical resourceId 的价格来源标签（如 'override' / 'cn-price-db' / 'poe.ninja:exchange'）
 * 同步镜像到所有历史 hash / 别名 resourceId，且手动覆盖 'override' 始终具有最高优先级。
 */
export function expandPriceSourceAliases(priceSources = {}) {
  const expanded = { ...(priceSources || {}) }
  for (const [rawId, rawSource] of Object.entries(priceSources || {})) {
    const src = String(rawSource || '').trim()
    if (!src) continue
    const entry = getCraftingResourceById(rawId)
    if (!entry) continue
    if (src === 'override' || !expanded[entry.resourceId]) {
      expanded[entry.resourceId] = src
    }
    const canonicalSrc = expanded[entry.resourceId] || src
    for (const legacyId of entry.legacyIds) {
      if (canonicalSrc === 'override' || !expanded[legacyId]) {
        expanded[legacyId] = canonicalSrc
      }
    }
  }
  return expanded
}
