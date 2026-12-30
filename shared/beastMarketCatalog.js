/**
 * Purpose: 3.30（S31）行情页「野兽行情」与野兽正则共享的 51 只红兽权威目录。
 * 全部 id / enName / cnName 与 src/domains/regex/beastData.js（BEAST_CROSS_SERVER_ENTRIES）、
 * catalog.json、poe.ninja type=Beast 保持 51/51 严格一致。
 */

export const BEAST_FAMILIES = Object.freeze([
  Object.freeze({ id: 'wild', label: '荒野' }),
  Object.freeze({ id: 'vivid', label: '活性' }),
  Object.freeze({ id: 'primal', label: '原始' }),
  Object.freeze({ id: 'craicic', label: '深海' }),
  Object.freeze({ id: 'fenumal', label: '暗夜' }),
  Object.freeze({ id: 'farric', label: '大地' }),
  Object.freeze({ id: 'saqawine', label: '苍空' })
])

export const BEAST_FAMILY_LABELS = Object.freeze(
  Object.fromEntries(BEAST_FAMILIES.map((item) => [item.id, item.label]))
)

/**
 * 3.30 热门高价值红兽 Top 16（用于国服「补齐热门缺价」默认目标集，不携带任何国际服价格）。
 */
export const HOT_BEAST_IDS = Object.freeze([
  'Black_Mórrigan',
  'Wild_Bristle_Matron',
  'Craicic_Croaker',
  'Fenumal_Plagued_Arachnid',
  'Vivid_Vulture',
  'Wild_Hellion_Alpha',
  'Craicic_Vassal',
  'Wild_Brambleback',
  'Primal_Cystcaller',
  'Vivid_Watcher',
  'Farrul,_First_of_the_Plains',
  'Saqawal,_First_of_the_Sky',
  'Fenumus,_First_of_the_Night',
  'Craiceann,_First_of_the_Deep',
  'Farric_Tiger_Alpha',
  'Farric_Wolf_Alpha'
])

const HOT_BEAST_RANK_MAP = new Map(HOT_BEAST_IDS.map((id, index) => [id, index + 1]))

const RAW_BEAST_ENTRIES = [
  // 荒野（Wild & Black Mórrigan）
  { id: 'Black_Mórrigan', enName: 'Black Mórrigan', cnName: '黑羽之莫丽根', family: 'wild' },
  { id: 'Wild_Bristle_Matron', enName: 'Wild Bristle Matron', cnName: '荒野母兽', family: 'wild' },
  { id: 'Wild_Hellion_Alpha', enName: 'Wild Hellion Alpha', cnName: '荒野头狼', family: 'wild' },
  { id: 'Wild_Brambleback', enName: 'Wild Brambleback', cnName: '荒野荆背', family: 'wild' },
  // 活性（Vivid）
  { id: 'Vivid_Vulture', enName: 'Vivid Vulture', cnName: '活性匿者', family: 'vivid' },
  { id: 'Vivid_Watcher', enName: 'Vivid Watcher', cnName: '活性哨兵', family: 'vivid' },
  { id: 'Vivid_Abberarach', enName: 'Vivid Abberarach', cnName: '活性纺纱', family: 'vivid' },
  // 原始（Primal）
  { id: 'Primal_Cystcaller', enName: 'Primal Cystcaller', cnName: '原始囊行', family: 'primal' },
  { id: 'Primal_Crushclaw', enName: 'Primal Crushclaw', cnName: '原始利爪', family: 'primal' },
  { id: 'Primal_Rhex_Matriarch', enName: 'Primal Rhex Matriarch', cnName: '原始鸟母', family: 'primal' },
  // 深海（Craicic & Craiceann）
  { id: 'Craicic_Croaker', enName: 'Craicic Croaker', cnName: '深海鸣蛙', family: 'craicic' },
  { id: 'Craicic_Vassal', enName: 'Craicic Vassal', cnName: '深海寄生者', family: 'craicic' },
  { id: 'Craiceann,_First_of_the_Deep', enName: 'Craiceann, First of the Deep', cnName: '深海初子 克林斯昂', family: 'craicic' },
  { id: 'Craicic_Maw', enName: 'Craicic Maw', cnName: '深海裂齿兽', family: 'craicic' },
  { id: 'Craicic_Squid', enName: 'Craicic Squid', cnName: '深海墨鱼', family: 'craicic' },
  { id: 'Craicic_Watcher', enName: 'Craicic Watcher', cnName: '深海守望者', family: 'craicic' },
  { id: 'Craicic_Sand_Spitter', enName: 'Craicic Sand Spitter', cnName: '深海喷砂爪蟹', family: 'craicic' },
  { id: 'Craicic_Shield_Crab', enName: 'Craicic Shield Crab', cnName: '深海附壳巨蟹', family: 'craicic' },
  { id: 'Craicic_Savage_Crab', enName: 'Craicic Savage Crab', cnName: '深海野蛮巨蟹', family: 'craicic' },
  { id: 'Craicic_Spider_Crab', enName: 'Craicic Spider Crab', cnName: '深海蜘蛛蟹', family: 'craicic' },
  // 暗夜（Fenumal & Fenumus）
  { id: 'Fenumal_Plagued_Arachnid', enName: 'Fenumal Plagued Arachnid', cnName: '暗夜异蛛', family: 'fenumal' },
  { id: 'Fenumus,_First_of_the_Night', enName: 'Fenumus, First of the Night', cnName: '暗夜初子 费努姆斯', family: 'fenumal' },
  { id: 'Fenumal_Queen', enName: 'Fenumal Queen', cnName: '暗夜女王', family: 'fenumal' },
  { id: 'Fenumal_Scrabbler', enName: 'Fenumal Scrabbler', cnName: '暗夜收割者', family: 'fenumal' },
  { id: 'Fenumal_Devourer', enName: 'Fenumal Devourer', cnName: '暗夜吞噬者', family: 'fenumal' },
  { id: 'Fenumal_Hybrid_Arachnid', enName: 'Fenumal Hybrid Arachnid', cnName: '暗夜混毒魔蛛', family: 'fenumal' },
  { id: 'Fenumal_Widow', enName: 'Fenumal Widow', cnName: '暗夜黑寡妇', family: 'fenumal' },
  { id: 'Fenumal_Scorpion', enName: 'Fenumal Scorpion', cnName: '暗夜毒蝎', family: 'fenumal' },
  // 大地（Farric & Farrul）
  { id: 'Farrul,_First_of_the_Plains', enName: 'Farrul, First of the Plains', cnName: '大地初子 法瑞尔', family: 'farric' },
  { id: 'Farric_Tiger_Alpha', enName: 'Farric Tiger Alpha', cnName: '大地巨虎', family: 'farric' },
  { id: 'Farric_Wolf_Alpha', enName: 'Farric Wolf Alpha', cnName: '大地巨狼', family: 'farric' },
  { id: 'Farric_Lynx_Alpha', enName: 'Farric Lynx Alpha', cnName: '大地巨型猞猁', family: 'farric' },
  { id: 'Farric_Flame_Hellion_Alpha', enName: 'Farric Flame Hellion Alpha', cnName: '大地烈炎地狱巨犬', family: 'farric' },
  { id: 'Farric_Frost_Hellion_Alpha', enName: 'Farric Frost Hellion Alpha', cnName: '大地冰霜地狱巨犬', family: 'farric' },
  { id: 'Farric_Chieftain', enName: 'Farric Chieftain', cnName: '大地酋长', family: 'farric' },
  { id: 'Farric_Ape', enName: 'Farric Ape', cnName: '大地巨猿', family: 'farric' },
  { id: 'Farric_Goatman', enName: 'Farric Goatman', cnName: '大地羊人', family: 'farric' },
  { id: 'Farric_Magma_Hound', enName: 'Farric Magma Hound', cnName: '大地熔岩猎犬', family: 'farric' },
  { id: 'Farric_Pit_Hound', enName: 'Farric Pit Hound', cnName: '大地深邃猎犬', family: 'farric' },
  { id: 'Farric_Gargantuan', enName: 'Farric Gargantuan', cnName: '大地野兽', family: 'farric' },
  { id: 'Farric_Ursa', enName: 'Farric Ursa', cnName: '大地巨熊', family: 'farric' },
  { id: 'Farric_Taurus', enName: 'Farric Taurus', cnName: '大地石肌牛', family: 'farric' },
  { id: 'Farric_Goliath', enName: 'Farric Goliath', cnName: '大地针背兽', family: 'farric' },
  // 苍空（Saqawine & Saqawal）
  { id: 'Saqawal,_First_of_the_Sky', enName: 'Saqawal, First of the Sky', cnName: '苍空初子 萨奇沃', family: 'saqawine' },
  { id: 'Saqawine_Chimeral', enName: 'Saqawine Chimeral', cnName: '苍空奇美拉', family: 'saqawine' },
  { id: 'Saqawine_Retch', enName: 'Saqawine Retch', cnName: '苍空反刍鸟', family: 'saqawine' },
  { id: 'Saqawine_Vulture', enName: 'Saqawine Vulture', cnName: '苍空秃鹰', family: 'saqawine' },
  { id: 'Saqawine_Rhoa', enName: 'Saqawine Rhoa', cnName: '苍空恐喙鸟', family: 'saqawine' },
  { id: 'Saqawine_Rhex', enName: 'Saqawine Rhex', cnName: '苍空凶鸟', family: 'saqawine' },
  { id: 'Saqawine_Cobra', enName: 'Saqawine Cobra', cnName: '苍空眼镜蛇', family: 'saqawine' },
  { id: 'Saqawine_Blood_Viper', enName: 'Saqawine Blood Viper', cnName: '苍空毒血蛇', family: 'saqawine' }
]

export const BEAST_MARKET_CATALOG = Object.freeze(
  RAW_BEAST_ENTRIES.map((entry, index) => {
    const hotRank = HOT_BEAST_RANK_MAP.get(entry.id) || null
    return Object.freeze({
      ...entry,
      familyLabel: BEAST_FAMILY_LABELS[entry.family] || '其他',
      isHot: hotRank !== null,
      hotRank,
      catalogIndex: index
    })
  })
)

const BEAST_BY_ID = new Map(BEAST_MARKET_CATALOG.map((item) => [item.id, item]))
const BEAST_BY_CN = new Map(BEAST_MARKET_CATALOG.map((item) => [item.cnName, item]))
const BEAST_BY_EN = new Map(BEAST_MARKET_CATALOG.map((item) => [item.enName.toLowerCase(), item]))

export function findBeastCatalogEntry(idOrName = '') {
  const key = String(idOrName || '').trim()
  if (!key) return null
  return BEAST_BY_ID.get(key)
    || BEAST_BY_CN.get(key)
    || BEAST_BY_EN.get(key.toLowerCase())
    || null
}
