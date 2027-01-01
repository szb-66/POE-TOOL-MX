import { sha256Hex } from '../../../shared/pureSha256.js'
import { ChaosRecipeError } from '../chaosRecipe/errors.js'
import { ATLAS_MAP_CLASS_ALIASES, canonicalAtlasMapClass } from '../../../shared/mapItemClasses.js'
import { isItemNoteLine, parseUnidentifiedTier } from '../../../shared/itemTextLanguage.js'
import { createItemStructureResolver } from './itemStructure.js'
import { OFFICIAL_DUPLICATE_CSD_STAT_GROUPS, normalizeStatTableBasename } from './duplicateCsdStats.js'
import { sameGuaranteedChanceFamily, sameStatPluralFamily, sameStatPresenceFamily, signedVariantMultiplier, statNumber, statVariantApplies } from './statVariants.js'
import {
  UNRESOLVED_MODIFIER_HEADER,
  createFixedValueAnnotationStripper,
  extractFixedValueAnnotationLabel,
  stripDetailedNumericAnnotation,
  stripFixedValueAnnotation
} from '../../../shared/itemModifierText.js'
import { createUniqueNameResolver } from './uniqueName.js'
import { createSupportGemResolver } from './supportGem.js'
import { splitVisceraName, visceraNameTemplates } from './viscera.js'
import { itemNamePrefixTemplates, resolvePrefixedItemName } from './itemNamePrefixes.js'
import { stripItemNameBasePrefixesWithMeta } from '../../../shared/itemNamePrefixes.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { findVaalGemBodySection, hasVaalSkillPrefix } from '../../../shared/vaalGemRules.js'
import { toSimplifiedChinese } from './opencc.js'
import { createApproximateStatIndexBuilder } from './approximateStat.js'
import { extractObservedBaseFeatures, selectBaseItemCandidate } from './baseDisambiguation.js'
import { CHART_BASE_TYPES, CHART_REGION_ALIASES, resolveChartShape } from '../priceCheck/chartRegions.js'
import { resolveChartRegion } from '../priceCheck/catalogCore.js'
import {
  KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTIONS,
  isTimelessEmblemBaseName,
  resolveTimelessEmblemModifier,
  resolveTimelessJewelModifier,
  stripAtlasPinpointSuffix
} from './timeless.js'
import {
  INCURSION_TEMPLE_USAGE_DESCRIPTIONS,
  formatCanonicalIncursionRoomLine,
  isChronicleOfAtzoatlName,
  isIncursionTempleUsageDescription,
  parseIncursionRoomSectionHeader,
  resolveIncursionRoom,
  splitIncursionRoomLine
} from '../../../shared/incursionTempleRooms.js'

const cjk = /[\u3400-\u9fff]/u
const simplify = value => toSimplifiedChinese(value, { from: 'tw', to: 'cn' })
const compact = value => {
  const str = String(value || '')
  if (!str) return ''
  const cleaned = /[\u200b-\u200d\ufeff]/.test(str) ? str.replace(/[\u200b-\u200d\ufeff]/gu, '') : str
  const trimmed = cleaned.trim()
  if (!trimmed) return ''
  return /[\r\n\t\v\f\u00a0\u3000]| {2,}/.test(trimmed) ? trimmed.replace(/\s+/g, ' ').trim() : trimmed
}
const normalizeIdentity = value => compact(value).normalize('NFKC').toLocaleLowerCase('en-US')
const hasCjkPunctuationVariant = value => /[（()）：:．・·]/.test(String(value || ''))
const normalizeCjkPunctuation = value => compact(value)
  .replaceAll('（', '(')
  .replaceAll('）', ')')
  .replace(/\s*\(\s*/g, '(')
  .replace(/\s*\)/g, ')')
  .replace(/\s*[：:]\s*/g, ':')
  .replace(/\s*[．・·]\s*/g, '·')
const displayText = value => {
  const str = String(value || '')
  if (!str) return ''
  if (!str.includes('\\') && !str.includes('[') && !str.includes('<')) return str
  let text = str.replace(/\\r\\n|\\n/g, '\n').replace(/\\r/g, '\n')
    .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2').replace(/\[([^\]]+)\]/g, '$1')
  for (let pass = 0; pass < 4 && text.includes('<') && text.includes('{'); pass++) {
    const next = text
      .replace(/<[^<>]+>[ \t]*\{\{([^{}]*)\}\}/g, '$1')
      .replace(/<[^<>]+>\{([^{}]*)\}/g, '$1')
      .replace(/<[^<>]+>[ \t]+\{(?!\d+(?::[^{}]+)?\})([^{}]*)\}/g, '$1')
    if (next === text) break
    text = next
  }
  return text
}
export const visibleText = value => {
  const rendered = displayText(value)
  if (!rendered) return ''
  if (!rendered.includes('\n') && !rendered.includes('\r')) return compact(rendered)
  return rendered.split(/\r?\n/).map(compact).join('\n').trim()
}
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const placeholders = /\{(\d*)(?::([^}]+))?\}|#/g
const numeric = '([+-]?\\d+(?:\\.\\d+)?(?:[（(][+-]?\\d+(?:\\.\\d+)?(?:[-–—][+-]?\\d+(?:\\.\\d+)?)?[）)])?)'
const patternKey = value => compact(value).replace(placeholders, '#')
  .replace(/[+-]?\d+(?:\.\d+)?(?:[（(][+-]?\d+(?:\.\d+)?(?:[-–—][+-]?\d+(?:\.\d+)?)?[）)])?/g, '#').replace(/[+-]#/g, '#')
const abstractTemplate = value => compact(value).replace(placeholders, '#').replace(/[+-]#/g, '#')
const NON_ITEM_STAT_TABLES = new Set([
  'monster_stat_descriptions',
  'skill_stat_descriptions',
  'active_skill_gem_stat_descriptions',
  'gem_stat_descriptions',
  'minion_skill_stat_descriptions',
  'offering_skill_stat_descriptions',
  'advanced_mod_stat_descriptions'
])
const isPrimaryItemStatEntry = entry => entry?.kind === 'stat' &&
  !NON_ITEM_STAT_TABLES.has(String(entry.table || '').replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase())
// One stat-description line may cover several game stat IDs that share this exact
// wording, so the sibling lookup compares the whole ID set instead of requiring one.
const hasStatIdentifiers = entry => Array.isArray(entry?.stats?.ids) && entry.stats.ids.length > 0
const sameStatIdentifiers = (left, right) => {
  const ids = left?.stats?.ids
  const other = right?.stats?.ids
  return hasStatIdentifiers(left) && Array.isArray(other) && other.length === ids.length &&
    other.every((id, index) => id === ids[index])
}
const itemRarityStats = new Set(['base_item_found_rarity_+%', 'item_found_rarity_+%', 'map_implicit_item_drop_rarity_+%'])
// PoE 3.25 怒火重做将旧版固定 1 点怒火的带冷却手套古灵基底替换为按击中获得 {0} 点怒火；
// 两者简/繁译文在数值为 1 时完全相同，仅当现行词条与旧版词条同时命中时优先保留现行词缀。
const SUPERSEDED_LEGACY_STAT_IDS = new Map([
  ['glove_implicit_gain_rage_on_attack_hit_cooldown_ms', 'gain_x_rage_on_attack_hit']
])
const MAP_ENDURANCE_ON_HIT_STAT_ID = 'map_monsters_add_endurance_charge_on_hit_%'
const MAP_ENDURANCE_WHEN_HIT_STAT_ID = 'map_monster_chance_to_gain_endurance_charge_when_hit_%'
const MAP_MAX_ENDURANCE_CHARGES_STAT_ID = 'map_monster_maximum_endurance_charges'
// 国际服官繁将 map_monster_chance_to_gain_endurance_charge_when_hit_% 漏译“被”字，
// 使其 100% 与 #% 概率两档均与 map_monsters_add_endurance_charge_on_hit_% 同译为「怪物擊中時(有 #% 機率)獲得 1 顆耐力球」。
// 仅在地图/海图/劫盗契约蓝图等区域物品上下文下消歧，绝不放宽普通装备与独立文本的严格歧义拦截：
// - PoE 仅 T17 灾厄复合词缀 MapUberModEnduranceCharges 生成 when_hit，且必然同词缀伴随 map_monster_maximum_endurance_charges；
// - 常规 T1-T16 地图、T17 条件词缀 MapUberWeakMonstersEnduranceChargeOnHit、契约、蓝图、海图、日志等均只生成 on_hit。
const MAP_ENDURANCE_CHARGE_ITEM_CLASSES = new Set([
  'Maps',
  'Charts',
  'Contracts',
  'Blueprints',
  'Expedition Logbooks',
  'Map Fragments',
  'Breachstones'
])
const ELDRITCH_PRESENCE_PREFIX_SPECS = [
  { id: 'InfluenceStatConditionPresenceUniqueMonster', en: 'While a Unique Enemy is in your Presence, {0}' },
  { id: 'InfluenceStatConditionPresenceCelestialBoss', en: 'While a Pinnacle Atlas Boss is in your Presence, {0}' }
]

// These are clipboard structure tokens, not item identities or translated stat names.
const labels = new Map(Object.entries({
  '物品类别': 'Item Class', '物品種類': 'Item Class', '物品种类': 'Item Class', '物品類別': 'Item Class', '物品类型': 'Item Class', '物品類型': 'Item Class',
  '稀有度': 'Rarity', '品质': 'Quality', '品質': 'Quality', '物品等级': 'Item Level', '物品等級': 'Item Level',
  '需求': 'Requirements', '需求條件': 'Requirements', '等级': 'Level', '等級': 'Level', '等级需求': 'Level', '等級需求': 'Level',
  '职业': 'Class', '職業': 'Class',
  '力量': 'Str', '敏捷': 'Dex', '智慧': 'Int', '护甲': 'Armour', '護甲': 'Armour',
  '闪避值': 'Evasion Rating', '閃避值': 'Evasion Rating', '能量护盾': 'Energy Shield', '能量護盾': 'Energy Shield',
  '结界': 'Ward', '結界': 'Ward', '保護': 'Ward', '插槽': 'Sockets', '物理伤害': 'Physical Damage', '物理傷害': 'Physical Damage',
  '元素伤害': 'Elemental Damage', '元素傷害': 'Elemental Damage', '火焰，冰霜，闪电伤害': 'Elemental Damage', '火焰,冰霜,闪电伤害': 'Elemental Damage',
  '混沌伤害': 'Chaos Damage', '混沌傷害': 'Chaos Damage',
  '攻击暴击率': 'Critical Strike Chance', '攻擊暴擊率': 'Critical Strike Chance', '暴擊率': 'Critical Strike Chance',
  '每秒攻击次数': 'Attacks per Second', '每秒攻擊次數': 'Attacks per Second',
  '格挡几率': 'Chance to Block', '格擋率': 'Chance to Block', '堆叠数量': 'Stack Size', '堆疊數量': 'Stack Size',
  '地图阶级': 'Map Tier', '地圖階級': 'Map Tier', '区域等级': 'Area Level', '區域等級': 'Area Level', '地區等級': 'Area Level',
  '怪物等级': 'Monster Level', '怪物等級': 'Monster Level',
  '物品数量': 'Item Quantity', '物品數量': 'Item Quantity', '物品稀有度': 'Item Rarity', '群怪数量': 'Monster Pack Size',
  '怪群大小': 'Monster Pack Size', '怪物群大小': 'Monster Pack Size', '怪群数量': 'Monster Pack Size', '怪群规模': 'Monster Pack Size'
}))
for (const [canonical, aliases] of Object.entries({
  'Item Tier': ['物品阶级', '物品階級'],
  'Atlas Drops': ['异界掉落', '異界掉落', '輿圖掉落物', '舆图掉落物'], 'More Threads': ['更多丝线', '更多絲線', '更多綢帶', '更多绸带'],
  'More Maps': ['更多地图', '更多地圖'], 'More Scarabs': ['更多圣甲虫', '更多聖甲蟲'],
  'More Currency': ['更多通货', '更多通貨'], 'More Divination Cards': ['更多命运卡', '更多命運卡'],
  'Gold Found': ['获得黄金', '已找到金幣'], 'Map Drop Chance': ['地图掉落几率', '地圖掉落機率'],
  'Corrupted Item Chance': ['腐化物品几率', '已汙染物品機率'],
  'Alert Level Reduction': ['警报等级衰减', '警報等級衰減', '警戒等级降低', '警戒等級降低'],
  'Time before Lockdown': ['封锁前的时间', '封鎖前的時間'],
  'Maximum Alive Reinforcements': ['最大存活援军', '最大存活援軍'],
  'Heist Target': ['抢劫目标', '搶劫目標'], 'Client': ['客户', '客戶'], 'Target Value': ['目标价值', '目標價值'],
  'Wings Revealed': ['已揭露的侧厅', '已揭露的側廳'],
  'Escape Routes Revealed': ['已揭露的逃生路线', '已揭露的逃生路線'],
  'Reward Rooms Revealed': ['已揭露的奖励房间', '已揭露的獎勵房間'],
  'Weapon Range': ['武器范围', '武器範圍', '武器距离', '武器距離', '攻击距离', '攻擊距離'],
  'Talisman Tier': ['魔符阶级', '魔符階級', '魔符等级'],
  'Limit': ['限制', '上限', '仅限'],
  'Radius': ['范围', '範圍'],
  'Map Area': ['地图区域', '地圖區域'],
  'Portal': ['传送门', '傳送門', '時空之門', '时空之门'],
  'Corpse Level': ['灵柩等级', '屍體等級'],
  'Monster Category': ['怪物类型', '怪物種類'],
  'Dead Man\'s Sulphur': ['亡者硫磺', '亡者硫酸'],
  'Chart Shape': ['海图形状', '海圖形狀'],
  'Adaptation Rating': ['适应率', '適應值'],
  'Genus': ['属类', '種類'],
  'Group': ['组别', '組別', '屬類'],
  'Family': ['科目', '科類'],
  'Original Unique': ['原初传奇物品', '原初傳奇物品', '原始傳奇', '原始传奇']
})) for (const alias of aliases) labels.set(alias, canonical)
const rarities = new Map(Object.entries({ 普通: 'Normal', 魔法: 'Magic', 稀有: 'Rare', 传奇: 'Unique', 傳奇: 'Unique', 通货: 'Currency', 通貨: 'Currency', 宝石: 'Gem', 寶石: 'Gem', 命运卡: 'Divination Card', 命運卡: 'Divination Card', 任务: 'Quest', 任務: 'Quest', 使命: 'Quest' }))
const CHARACTER_CLASSES = new Map(Object.entries({
  野蛮人: 'Marauder', 野蠻人: 'Marauder',
  游侠: 'Ranger', 遊俠: 'Ranger',
  女巫: 'Witch',
  决斗者: 'Duelist', 決鬥者: 'Duelist',
  圣堂武僧: 'Templar', 聖堂武僧: 'Templar',
  暗影: 'Shadow', 暗影刺客: 'Shadow',
  贵族: 'Scion', 貴族: 'Scion'
}))
const categories = new Map(Object.entries({
  戒指: 'Rings', 护身符: 'Amulets', 護身符: 'Amulets', 护符: 'Amulets', 護符: 'Amulets', 項鍊: 'Amulets', 项链: 'Amulets', 腰带: 'Belts', 腰帶: 'Belts',
  头部: 'Helmets', 頭部: 'Helmets', 头盔: 'Helmets', 頭盔: 'Helmets', 胸甲: 'Body Armours', 手套: 'Gloves', 鞋子: 'Boots', 鞋: 'Boots',
  盾牌: 'Shields', 盾: 'Shields', 箭袋: 'Quivers', 珠宝: 'Jewels', 珠寶: 'Jewels', 深渊珠宝: 'Abyss Jewels', 深淵珠寶: 'Abyss Jewels',
  爪: 'Claws', 匕首: 'Daggers', 符文匕首: 'Rune Daggers', 符紋匕首: 'Rune Daggers', 法杖: 'Wands', 权杖: 'Sceptres', 權杖: 'Sceptres', 短杖: 'Sceptres',
  单手剑: 'One Hand Swords', 單手劍: 'One Hand Swords', 细剑: 'Thrusting One Hand Swords', 細劍: 'Thrusting One Hand Swords', 单手细剑: 'Thrusting One Hand Swords', 單手細劍: 'Thrusting One Hand Swords', 单手斧: 'One Hand Axes', 單手斧: 'One Hand Axes',
  单手锤: 'One Hand Maces', 單手錘: 'One Hand Maces', 双手剑: 'Two Hand Swords', 雙手劍: 'Two Hand Swords',
  双手斧: 'Two Hand Axes', 雙手斧: 'Two Hand Axes', 双手锤: 'Two Hand Maces', 雙手錘: 'Two Hand Maces',
  弓: 'Bows', 长杖: 'Staves', 長杖: 'Staves', 战杖: 'Warstaves', 戰杖: 'Warstaves', 征戰長杖: 'Warstaves', 鱼竿: 'Fishing Rods', 魚竿: 'Fishing Rods', 钓鱼竿: 'Fishing Rods',
  异界地图: 'Maps', 異界地圖: 'Maps', 地图: 'Maps', 地圖: 'Maps', 地图碎片: 'Map Fragments', 地圖碎片: 'Map Fragments',
  通货: 'Stackable Currency', 通貨: 'Stackable Currency', 可堆疊通貨: 'Stackable Currency', 可堆叠通货: 'Stackable Currency',
  技能宝石: 'Skill Gems', 技能寶石: 'Skill Gems', 辅助宝石: 'Support Gems', 輔助寶石: 'Support Gems',
  命运卡: 'Divination Cards', 命運卡: 'Divination Cards', 生命药剂: 'Life Flasks', 生命藥劑: 'Life Flasks',
  魔力药剂: 'Mana Flasks', 魔力藥劑: 'Mana Flasks', 混合药剂: 'Hybrid Flasks', 混合藥劑: 'Hybrid Flasks', 复合药剂: 'Hybrid Flasks', 複合藥劑: 'Hybrid Flasks',
  功能药剂: 'Utility Flasks', 功能藥劑: 'Utility Flasks', 暴击药剂: 'Critical Utility Flasks', 暴擊藥劑: 'Critical Utility Flasks',
  裂隙之石: 'Breachstones', 裂隙石: 'Breachstones', 裂痕石: 'Breachstones', 远征日志: 'Expedition Logbooks', 先祖秘藏日志: 'Expedition Logbooks', 探險日誌: 'Expedition Logbooks'
}))
const states = new Map(Object.entries({
  改造: 'Transfigured', 變異: 'Transfigured', 已腐化: 'Corrupted', 已汙染: 'Corrupted', 已污染: 'Corrupted',
  二次腐化: 'Twice Corrupted', 二次汙染: 'Twice Corrupted', 二次污染: 'Twice Corrupted',
  未鉴定: 'Unidentified', 未鑑定: 'Unidentified', 已复制: 'Mirrored', 已複製: 'Mirrored',
  已分裂: 'Split', 分裂: 'Split', 分化: 'Split', 分裂物品: 'Split',
  不可改变: 'Unmodifiable', 無法改變: 'Unmodifiable', 不可調整的: 'Unmodifiable', 不可调整的: 'Unmodifiable',
  可通过限定通货调整: 'Modifiable with limited currency', 可透過限定通貨調整: 'Modifiable with limited currency',
  '仅能使用混沌石、瓦尔宝珠、谵妄玉和制图钉调整': 'Modifiable only with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels',
  '僅能使用混沌石、瓦爾寶珠、譫妄玉和圖釘調整': 'Modifiable only with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels',
  '仅能使用混沌石、瓦尔宝珠、谵妄玉和图钉调整': 'Modifiable only with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels',
  无法被交易或修改属性: 'Cannot be traded or modified', 無法被交易或修改屬性: 'Cannot be traded or modified',
  账号绑定: 'Account-bound', 帳號綁定: 'Account-bound',
  赏金宝藏: 'Contraband', 違禁品: 'Contraband', 违禁品: 'Contraband',
  打捞: 'Dredge', 打撈: 'Dredge',
  天灾: 'Scourged', 災魘: 'Scourged',
  辛格拉的锁: 'Hinekora\'s Lock', 悉妮蔻拉的髮絲: 'Hinekora\'s Lock', 悉妮蔻拉的发丝: 'Hinekora\'s Lock',
  已灌注: 'Imbued', 已注能: 'Imbued', 烫金传奇: 'Foil Unique', 貼模傳奇: 'Foil Unique'
}))
for (const [canonical, aliases] of Object.entries({
  Contracts: ['契约', '契約', '契約書'], Blueprints: ['蓝图', '藍圖'],
  'Heist Tools': ['赏金猎人工具', '劫盜工具'], 'Heist Cloaks': ['赏金猎人披风', '劫盜披風'],
  'Heist Brooches': ['赏金猎人胸针', '劫盜胸針'], 'Heist Gear': ['赏金猎人装备', '劫盜裝備'],
  Trinkets: ['饰品', '飾品'], Tinctures: ['酊剂', '萃取物'], Viscera: ['内脏', '臟器'],
  'Cluster Jewels': ['星团珠宝', '星團珠寶'], 'Warstaves': ['战杖', '戰杖', '征戰長杖'],
  Charts: ['海图', '海圖'], Relics: ['圣物', '聖物', '遗物'], 'Large Relics': ['大型圣物', '大型聖物'],
  'Enshrouded Items': ['雾隐物品', '壟罩物品'],
  'Misc Map Items': ['其它', '其他', '其它地图物品', '其他地图物品', '一般地图物品', '一般地圖物品', '杂项地图物品', '雜項地圖物品'],
  'Incursion Items': ['穿越物品']
})) for (const alias of aliases) categories.set(alias, canonical)
const ENSHROUDED_BASE_FALLBACKS = new Map(Object.entries({
  '雾隐胸甲': 'Enshrouded Body Armour', '壟罩的胸甲': 'Enshrouded Body Armour', '笼罩的胸甲': 'Enshrouded Body Armour',
  '雾隐皮靴': 'Enshrouded Boots', '壟罩的鞋子': 'Enshrouded Boots', '笼罩的鞋子': 'Enshrouded Boots',
  '雾隐手套': 'Enshrouded Gloves', '壟罩的手套': 'Enshrouded Gloves', '笼罩的手套': 'Enshrouded Gloves',
  '雾隐头盔': 'Enshrouded Helmet', '壟罩的頭盔': 'Enshrouded Helmet', '笼罩的头盔': 'Enshrouded Helmet',
  '雾隐箭袋': 'Enshrouded Quiver', '壟罩的箭袋': 'Enshrouded Quiver', '笼罩的箭袋': 'Enshrouded Quiver',
  '雾隐盾牌': 'Enshrouded Shield', '壟罩的盾牌': 'Enshrouded Shield', '笼罩的盾牌': 'Enshrouded Shield'
}))
const ENSHROUDED_INSTRUCTION_ALIASES = new Set([
  '雾隐物品可以在永战之域中进行转化。',
  '壟罩物品可於永恆鬥爭之域中轉化。',
  '笼罩物品可于永恒斗争之域中转化。'
])
for (const [alias, canonical] of Object.entries(ATLAS_MAP_CLASS_ALIASES)) categories.set(alias, canonical)
for (const [canonical, aliases] of Object.entries({
  'Synthesised Item': ['忆境物品', '憶境物品', '追憶之物'], 'Shaper Item': ['塑界者物品', '塑界之器', '塑者之物'],
  'Elder Item': ['裂界者物品', '裂界之器', '尊師之物'], 'Crusader Item': ['圣战者物品', '聖戰者物品', '圣战之器', '聖戰軍王物品'],
  'Redeemer Item': ['救赎者物品', '救贖者物品', '救赎之器'], 'Hunter Item': ['狩猎者物品', '狩獵者物品', '狩猎之器'],
  'Warlord Item': ['督军物品', '督軍物品', '督军之器', '總督軍物品'], 'Searing Exarch Item': ['焚界者物品', '灼烙總督物品', '卓烙總督物品'],
  'Eater of Worlds Item': ['灭界者物品', '滅界者物品', '吞噬天地物品'],
  'Fractured Item': ['分裂之物', '破裂之物', '破碎之物', '破裂物品']
})) for (const alias of aliases) states.set(alias, canonical)

function failure(code, message, lines = []) {
  return new ChaosRecipeError(code, message, { lines: lines.slice(0, 8).map(line => String(line).slice(0, 300)) })
}

function compileTemplateExpression(text) {
  const parts = []
  let cursor = 0
  placeholders.lastIndex = 0
  let match
  while ((match = placeholders.exec(text)) !== null) {
    parts.push(escape(text.slice(cursor, match.index)))
    parts.push(numeric)
    cursor = match.index + match[0].length
  }
  parts.push(escape(text.slice(cursor)))
  return new RegExp(`^${parts.join('')}$`, 'u')
}

function patternExpression(pattern) {
  if (!pattern._expression) {
    pattern._expression = compileTemplateExpression(pattern.text)
  }
  return pattern._expression
}

function templateTokenKeys(tokens) {
  if (tokens.length === 1) return String(tokens[0].key)
  if (tokens.length === 2) {
    const a = tokens[0].key
    const b = tokens[1].key
    if (a === b) return String(a)
    return String(a) < String(b) ? `${a},${b}` : `${b},${a}`
  }
  return [...new Set(tokens.map(({ key }) => key))].sort().join(',')
}

function template(value) {
  const text = compact(value)
  if (!text || (!text.includes('#') && !text.includes('{'))) return null
  const tokens = []
  let cursor = 0
  let sequential = 0
  placeholders.lastIndex = 0
  let match
  while ((match = placeholders.exec(text)) !== null) {
    const seg = text.slice(cursor, match.index)
    if (seg.includes('{') || seg.includes('}')) return null
    const indexed = match[0] !== '#' && match[1] !== ''
    const format = match[2] || ''
    const prevChar = match.index > 0 ? text[match.index - 1] : ''
    tokens.push({
      key: indexed ? Number(match[1]) : sequential++,
      format,
      requiresSign: format.includes('+'),
      hasLiteralSign: prevChar === '+' || prevChar === '-'
    })
    cursor = match.index + match[0].length
  }
  const tail = text.slice(cursor)
  if (!tokens.length || tail.includes('{') || tail.includes('}')) return null
  return { _expression: null, tokens, text }
}

function patternSignMatches(match, tokens) {
  for (let index = 0; index < tokens.length; index++) {
    const rawValue = match[index + 1]
    const token = tokens[index]
    if (token.requiresSign) {
      if (!/^[+-]/.test(rawValue)) return false
    } else if (token.hasLiteralSign) {
      if (/^[+-]/.test(rawValue)) return false
    } else if (/^\+/.test(rawValue)) {
      return false
    }
  }
  return true
}

function render(text, values) {
  let sequential = 0
  return text.replace(placeholders, (token, key, format) => {
    const indexed = token !== '#' && key !== '' && key !== undefined
    const value = values.get(indexed ? Number(key) : sequential++)
    if (value == null) throw failure('LOCALIZATION_TEMPLATE_INCOMPATIBLE', '翻译模板的参数无法对应，请更新汉化资源')
    return format?.includes('+') && !/^[+-]/.test(value) ? `+${value}` : value
  })
}

function numberValues(match, tokens) {
  const values = new Map()
  for (let index = 0; index < tokens.length; index++) {
    const value = match[index + 1].replaceAll('（', '(').replaceAll('）', ')')
    if (statNumber(value) === null) return null
    const previous = values.get(tokens[index].key)
    if (previous != null && previous !== value) return null
    values.set(tokens[index].key, value)
  }
  return values
}

const KNOWN_HEADER_BRACKET_RE = /[【\[]\s*((?:前[缀綴]|[后後][缀綴]|基底|[隐隱]式|固定|工[艺藝]|附魔|破碎|破裂|分裂|[传傳]奇|[隐隱]匿|影匿|加密|制[作]|製作)(?:[属屬]性|[词詞][缀綴])?|T\d+)\s*[】\]]/giu

const countBilingualNumbers = (value, stripFixed = stripFixedValueAnnotation) => {
  const cleaned = stripDetailedNumericAnnotation(stripFixed(String(value || '')))
    .replace(/[（(][+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?[）)]/g, '')
  return (cleaned.match(/[+-]?\d+(?:\.\d+)?/g) || []).length
}

function extractBilingualPairs(rawLine, { allowSpaceJuxtaposed = true } = {}) {
  const line = compact(displayText(rawLine))
  if (!line || !cjk.test(line) || !/[A-Za-z]/.test(line)) return []
  const pairs = []
  const seen = new Set()
  const push = (englishValue, chineseValue = '') => {
    const cleanedEn = compact(String(englishValue || '').replace(/^[\s\-–—/|｜:：,，;；()（）\[\]【】]+|[\s\-–—/|｜:：,，;；]+$/g, ''))
    const cleanedZh = compact(String(chineseValue || '').replace(/^[\s\-–—/|｜:：,，;；()（）\[\]【】]+|[\s\-–—/|｜:：,，;；]+$/g, ''))
    if (!cleanedEn || cjk.test(cleanedEn) || !/[A-Za-z]{2,}/.test(cleanedEn)) return
    if (cleanedZh && !cjk.test(cleanedZh)) return
    const key = `${cleanedEn}\0${cleanedZh}`
    if (!seen.has(key)) {
      seen.add(key)
      pairs.push({ english: cleanedEn, chinese: cleanedZh })
    }
  }
  // 1. 括号包裹型：Chaos Orb (混沌石) / 混沌石 (Chaos Orb) / 混沌石 [Chaos Orb]
  let match = line.match(/^([+-]?\d*(?:\.\d+)?%?\s*[A-Za-z][A-Za-z0-9'’.,+%:/\-() ]*?)\s*[（(\[【]([^（）()\[\]【】]*[\u3400-\u9fff][^（）()\[\]【】]*)[）)\]】]$/u)
  if (match) push(match[1], match[2])
  match = line.match(/^([^A-Za-z]*[\u3400-\u9fff].*?)[（(\[【]\s*([+-]?\d*(?:\.\d+)?%?\s*[A-Za-z][A-Za-z0-9'’.,+%:/\- ]+?)\s*[）)\]】]$/u)
  if (match) push(match[2], match[1])
  // 2. 显式分隔符型：+50 to maximum Life / +50 最大生命 | Headhunter | 猎首
  if (/[\/|｜—]|\s-\s/.test(line)) {
    const parts = line.split(/\s*(?:\/|\||｜|—|\s-\s)\s*/).map(compact).filter(Boolean)
    const zhParts = parts.filter(part => cjk.test(part))
    const enParts = parts.filter(part => !cjk.test(part) && /[A-Za-z]{2,}/.test(part))
    if (zhParts.length > 0 && enParts.length > 0) {
      const zhRemainder = zhParts.join(' ')
      for (const enPart of enParts) push(enPart, zhRemainder)
    }
  }
  // 3. 首尾空格并排型（仅限身份区，词缀区禁用防止半汉化词缀被无数字短英文词误截）
  if (allowSpaceJuxtaposed) {
    match = line.match(/^((?:[+-]?\d+(?:\.\d+)?%?\s+)?[A-Za-z][A-Za-z0-9'’.,+%()\- ]*?)\s+((?:[+-]?\d+(?:\.\d+)?%?\s*)?[\u3400-\u9fff].*)$/u)
    if (match) push(match[1], match[2])
    match = line.match(/^((?:[+-]?\d+(?:\.\d+)?%?\s*)?[\u3400-\u9fff][^\r\n]*?)\s+((?:[+-]?\d+(?:\.\d+)?%?\s+)?[A-Za-z][A-Za-z0-9'’.,+%()\- ]*)$/u)
    if (match) push(match[2], match[1])
  }
  return pairs
}

// 只消费游戏显示标签和独立阶级标记，保留未知括号内容、数值及详细头。
function cleanTradeFormatting(line) {
  const style = /<\/?(?:rgba?\([\d.,\s]+\)|size:\d+|#[\da-f]{3,8}|color=#[\da-f]{3,8}|color|size)>/gi
  let text = line
  for (let pass = 0; pass < 4 && text.includes('<'); pass++) {
    const next = text.replace(/<(?:rgba?\([\d.,\s]+\)|size:\d+|#[\da-f]{3,8})>\{([^{}]*)\}/gi,
      (whole, body) => whole === text.trim() && /["—]|\bModifier\b|[属屬]性|[词詞][缀綴]/.test(body) && !/[+%]/.test(body)
        ? '{' + body + '}' : body)
    if (next === text) break
    text = next
  }
  return text.replace(style, '').replace(/【\s*T\d{1,2}\s*】/gi, '').trim()
}

function normalizeHeader(line) {
  if (!line.startsWith('{') || !line.endsWith('}')) return null
  const quoted = []
  const protectedLine = line.replace(/"(?:\\.|[^"\\])*"/g, value => { quoted.push(value); return `__NAME${quoted.length - 1}__` })
  const [structure, ...tags] = protectedLine.split('—')
  // These are the stable ModDescriptionLine / EldritchCurrencyTier display fields;
  // quoted modifier names and descriptive tags are not structural metadata.
  let text = structure.replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/：/g, ':').replace(/，/g, ',')
    .replace(KNOWN_HEADER_BRACKET_RE, ' $1 ')
    .replace(/焚界者基底(?:[属屬]性|[词詞][缀綴])|[灼卓]烙總督固定(?:[属屬]性|[词詞][缀綴])/g, ' Searing Exarch Implicit Modifier ')
    .replace(/灭界者基底(?:[属屬]性|[词詞][缀綴])|吞噬天地固定(?:[属屬]性|[词詞][缀綴])/g, ' Eater of Worlds Implicit Modifier ')
    .replace(/(?:腐化|瓦[尔爾])基底(?:[属屬]性|[词詞][缀綴])|已[污汙]染固定(?:[属屬]性|[词詞][缀綴])/g, ' Corruption Implicit Modifier ')
    .replace(/退化基底(?:[属屬]性|[词詞][缀綴])|[残殘]存固定(?:[属屬]性|[词詞][缀綴])/g, ' Vestigial Implicit Modifier ')
    .replace(/[秽穢]生[传傳]奇(?:[属屬]性|[词詞][缀綴])/g, ' Foulborn Unique Modifier ')
    .replace(/附魔(?:基底|固定)(?:[属屬]性|[词詞][缀綴])/g, ' Enchantment Modifier ')
    .replace(/(?:异度天[灾災]|天[灾災]|[灾災][魇魘])(?:[属屬]性|[词詞][缀綴])/g, ' Scourge Modifier ')
    .replace(/怪物(?:[属屬]性|[词詞][缀綴])/g, ' Monster Modifier ')
    .replace(/分配熔[炉爐]天[赋賦]|配置熔火天[赋賦]/g, ' Allocated Crucible Passive Skill ')
    .replace(/[仅僅]限稀有|稀有限定|\bRare-only\b/gi, ' Rare-only ')
    .replace(/[亵褻][渎瀆]的|已[亵褻][渎瀆]/g, ' Desecrated ')
    .replace(/已大[师師]工[艺藝]|大[师師][级級]|大[师師]工[艺藝]|(?:工[艺藝]|制[作]|製作)(?:[属屬]性|[词詞][缀綴])?/g, ' Master Crafted ')
    .replace(/已破裂|(?:破碎|破裂|分裂)的?/g, ' Fractured ')
    .replace(/(?:[隐隱]匿|影匿|加密)(?:[属屬]性|[词詞][缀綴])?/g, ' Veiled ')
    .replace(/前[缀綴](?:[属屬]性|[词詞][缀綴])?/g, ' Prefix Modifier ')
    .replace(/[后後][缀綴](?:[属屬]性|[词詞][缀綴])?/g, ' Suffix Modifier ')
    .replace(/(?:[隐隱]式|固定)(?:[属屬]性|[词詞][缀綴])?/g, ' Implicit Modifier ')
    .replace(/基底(?:[属屬]性|[词詞][缀綴])?/g, ' Implicit Modifier ')
    .replace(/[传傳]奇(?:[属屬]性|[词詞][缀綴])/g, ' Unique Modifier ')
    .replace(/附魔(?:[属屬]性|[词詞][缀綴])?/g, ' Enchant ')
    .replace(/(?:[词詞][缀綴])?(?:等[阶階]|位[阶階]|[阶階][级級]|[阶階][层層]|层[级級]|層[級级]|[阶階]位)\s*:/g, 'Tier:')
    .replace(/等[级級]\s*:/g, 'Lvl:')
    .replace(/ {2,}/g, ' ')
  // 兼容第三方词缀头中的 (T1) / T1 阶级标记：若已有同阶 Tier 则去重，无 Tier 时规范为 (Tier: N)。
  const existingTierMatch = text.match(/\bTier\s*:\s*(\d+)/)
  text = text.replace(/\(\s*T(\d+)\s*\)|(?<![A-Za-z0-9_])T(\d+)(?![A-Za-z0-9_])/g, (_, p1, p2) => {
    const tierNum = p1 || p2
    if (existingTierMatch && existingTierMatch[1] === tierNum) return ' '
    return ` (Tier: ${tierNum}) `
  }).replace(/ {2,}/g, ' ')
  const grades = new Map([
    ['Lesser', 'Lesser'], ['次级', 'Lesser'], ['次級', 'Lesser'], ['低階', 'Lesser'], ['低阶', 'Lesser'],
    ['Greater', 'Greater'], ['高级', 'Greater'], ['高級', 'Greater'], ['高階', 'Greater'], ['高阶', 'Greater'],
    ['Grand', 'Grand'], ['顶级', 'Grand'], ['頂級', 'Grand'], ['宏偉', 'Grand'], ['宏伟', 'Grand'],
    ['Exceptional', 'Exceptional'], ['卓越', 'Exceptional'],
    ['Exquisite', 'Exquisite'], ['精美的', 'Exquisite'], ['精美', 'Exquisite'], ['精緻', 'Exquisite'], ['精致', 'Exquisite'],
    ['Perfect', 'Perfect'], ['完美的', 'Perfect'], ['完美', 'Perfect']
  ])
  text = text.replace(/\(([^()]*)\)/g, (match, value) => grades.has(value.trim()) ? `(${grades.get(value.trim())})` : match)
    .replace(/\s*\(/g, ' (')
    .replace(/ {2,}/g, ' ')
  if (!/\b(?:Prefix|Suffix|Implicit|Base|Unique|Crafted|Enchant(?:ment)?|Fractured|Rare-only|Desecrated|Scourge|Veiled|Monster|Allocated Crucible Passive Skill)\b/.test(text)) {
    throw failure('LOCALIZATION_HEADER_UNRESOLVED', '详细词缀类型无法识别，已阻止查询', [line])
  }
  const sources = [...text.matchAll(/\b(?:Searing Exarch|Eater of Worlds)\b/g)]
  const affixes = [...text.matchAll(/\b(?:Prefix|Suffix) Modifier\b/g)]
  if (sources.length > 1 || affixes.length > 1 || [...text.matchAll(/\bTier\s*:/g)].length > 1) {
    throw failure('LOCALIZATION_HEADER_UNRESOLVED', '详细词缀头的来源或阶级有歧义，已停止解析', [line])
  }
  const remaining = text.replace(/__NAME\d+__/g, '')
    .replace(/\((?:(?:Tier|Rank|Lvl):\s*\d+(?:,\s*(?:Tier|Rank|Lvl):\s*\d+)*|Lesser|Greater|Grand|Exceptional|Exquisite|Perfect)\)/g, '')
    .replace(/\b(?:Searing Exarch|Eater of Worlds|Master Crafted|Fractured|Crafted|Desecrated|Foulborn|Corruption|Corrupted|Vestigial|Scourge|Veiled|Imbued|Mercenary|Delve|Ultimatum|Sanctum|Crucible|Rare-only|Monster|Allocated|Passive|Skill|Prefix|Suffix|Implicit|Base|Unique|Enchant(?:ment)?|Modifier)\b/g, '')
    .replace(/[{}\s▲▽▼△★☆◆●■※•·|]/g, '')
  if (remaining) throw failure('LOCALIZATION_HEADER_UNRESOLVED', '详细词缀头包含未识别的结构信息，已停止解析', [line])
  return [text, ...tags].join('—').replace(/__NAME(\d+)__/g, (_, index) => quoted[Number(index)])
}

/** Translate only exact aliases and verified numeric templates, never fuzzy-match item identity. */
export function createLocalizationDictionaryBuilder(entries = []) {
  const sourceEntries = Array.isArray(entries) ? entries : []
  const aliases = new Map()
  const punctuationAliases = new Map()
  const bases = new Map()
  const baseEntriesByEn = new Map()
  const patterns = new Map()
  const english = new Map()
  const englishClient = new Map()
  const englishPatterns = new Map()
  const tradeMatcherCache = new WeakMap()
  const catalogIdentitiesCache = new WeakMap()
  const getCatalogIdentities = (catalog) => {
    if (!catalog || typeof catalog !== 'object') return null
    const items = Array.isArray(catalog.items) ? catalog.items : null
    if (!items) return new Set()
    const cached = catalogIdentitiesCache.get(catalog)
    if (cached && cached.items === items && cached.length === items.length) return cached.set
    const set = new Set()
    for (let i = 0; i < items.length; i++) {
      const entry = items[i]
      if (!entry) continue
      if (entry.name) set.add(entry.name)
      if (entry.baseType) set.add(entry.baseType)
      if (entry.type) set.add(entry.type)
      if (entry.text) set.add(entry.text)
    }
    catalogIdentitiesCache.set(catalog, { items, length: items.length, set })
    return set
  }
  const hashCache = new Map()
  const hashOf = (text) => {
    let digest = hashCache.get(text)
    if (digest === undefined) {
      digest = sha256Hex(text)
      hashCache.set(text, digest)
    }
    return digest
  }
  const simplifyCache = new Map()
  const fastSimplify = (value) => {
    const str = String(value || '')
    if (!str || !cjk.test(str)) return str
    let cached = simplifyCache.get(str)
    if (cached === undefined) {
      cached = simplify(str)
      simplifyCache.set(str, cached)
    }
    return cached
  }
  const withSimplifiedTw = (entry, ...extras) => {
    const out = []
    if (entry?.client) out.push(entry.client)
    out.push(...extras)
    if (entry?.client && entry.client !== entry.cn && cjk.test(entry.client)) {
      const simplifiedClient = fastSimplify(entry.client)
      if (simplifiedClient && simplifiedClient !== entry.client && simplifiedClient !== entry.cn) out.push(simplifiedClient)
    }
    if (entry?.tw && entry.tw !== entry.cn && cjk.test(entry.tw)) {
      const simplifiedTw = fastSimplify(entry.tw)
      if (simplifiedTw && simplifiedTw !== entry.tw && simplifiedTw !== entry.cn) out.push(simplifiedTw)
    }
    return [...new Set(out.filter(Boolean))]
  }

  const MODS_TABLE_RE = /(?:^|[/\\])mods(?:\.datc?64)?$/i
  const CLIENT_STRINGS_TABLE_RE = /^clientstrings(?:\.datc?64)?$/i
  const WORDS_TABLE_RE = /^words(?:\.datc?64)?$/i
  const ALT_QUALITY_TABLE_RE = /^alternatequalitytypes(?:\.datc?64)?$/i
  const ALT_TREE_VERSIONS_TABLE_RE = /(?:^|[/\\])alternatetreeversions(?:\.datc?64)?$/i
  const REMINDER_TEXT_TABLE_RE = /(?:^|[/\\])remindertext(?:\.datc?64)?$/i
  const FLAVOUR_TEXT_TABLE_RE = /(?:^|[/\\])flavourtext(?:\.datc?64)?$/i
  const FLAVOUR_DEFAULT_HINT_RE = /(?:\r?\n[ \t]*){2,}<default>[ \t]*\{([^{}\r\n]+)\}[ \t]*$/i
  // flavourtext 是纯叙事风味文本，其 `#`（如仿品传奇的 `Attempt #120:` / `測試 #120：` / `原型 #282`）
  // 属于字面编号而非数值占位符，严禁按 stat 模板编译或丢弃无 `#` 的简中对照。
  const isLiteralFlavourEntry = entry => entry?.kind === 'dat' && FLAVOUR_TEXT_TABLE_RE.test(String(entry.table || ''))
  const BASE_OR_MONSTER_TABLE_RE = /(?:^|[/\\])(?:baseitemtypes|monstervarieties)(?:\.[a-z0-9]+)?$/i
  const BASE_ITEM_TYPES_TABLE_RE = /(?:^|[/\\])baseitemtypes(?:\.[a-z0-9]+)?$/i
  const SUPPORT_GEM_DAT_TABLE_RE = /(?:^|[/\\])(?:grantedeffects|baseitemtypes|activeskills|passiveskills|atlasexiles|elderguardians|miniondoublingstattypes|clientstrings)(?:\.datc?64)?$/i
  const SUPPORT_GEM_STAT_TABLE_RE = /^metadata[/\\]statdescriptions[/\\]/i
  const DEPRECATED_NAMED_TABLE_RE = /(?:^|[/\\])(?:baseitemtypes|deepwaterrooms)(?:\.datc?64)?$/i
  const DEPRECATED_NAMED_EN_RE = /^\[(?:DO NOT USE|DNT|UNUSED)\]/i
  const DIVERGENT_HASH = hashOf('Vestigial {0}')
  const CLUSTER_SMALL_HASH = hashOf('Added Small Passive Skills grant: {0}')
  const HEIST_EQUIP_HASH = hashOf('This item can be equipped by:\n{0}')
  const ITEM_NOTE_HASH = hashOf('Note')
  const ELDRITCH_PRESENCE_BY_ID = new Map(ELDRITCH_PRESENCE_PREFIX_SPECS.map(spec => [
    spec.id,
    { ...spec, expectedHash: hashOf(spec.en), englishPrefix: spec.en.slice(0, -3) }
  ]))
  const extraUsageDescriptionClientStringIds = new Set([
    'ItemisedTempleDescriptionText',
    'UltimatumItemisedTrialDescriptionText',
    'ItemDisplayReliquaryMapDescriptionOverride',
    'MapSuperUpgradeDescriptionText',
    'MapUpgradeDescriptionText',
    'MemoryLinesDescription',
    'VeiledModItemInformation'
  ])
  const excludedUsageDescriptionClientStringIds = new Set([
    'ItemDescriptionGemQualityStatDivider',
    'ItemDescriptionIncursionAccessibleRooms',
    'ItemDescriptionIncursionInaccessibleRooms',
    'ItemDescriptionItemisedCapturedMonster'
  ])
  const popupStateIds = new Set([
    'ItemPopupUnmodifiable', 'ItemPopupUnmodifiableExceptChaosOrbs', 'ItemPopupCannotTradeOrModify',
    'ItemPopupLockedToAccount', 'ItemPopupStolen', 'ItemPopupDredged', 'ItemPopupHellscaped',
    'ItemPopupHinekorasLockItem', 'ItemPopupImbued', 'ItemPopupSplit', 'ItemPopupCorrupted',
    'ItemPopupDoubleCorrupted', 'ItemPopupMirrored', 'ItemPopupUnidentified', 'ItemPopupFoilUnique',
    'ItemPopupAlternateGemItem', 'ItemPopupFracturedItem', 'ItemPopupSynthesisedItem',
    'ItemPopupShaperItem', 'ItemPopupElderItem', 'ItemPopupCrusaderItem', 'ItemPopupRedeemerItem',
    'ItemPopupHunterItem', 'ItemPopupWarlordItem', 'ItemPopupSearingExarchItem', 'ItemPopupEaterofWorldsItem'
  ])
  const popupNoteIds = new Set([
    'ItemDisplayStackDescription',
    'ItemPopupDroppedInMaps', 'ItemPopupCannotUseItem', 'ItemPopupStolenAdvancedDescription',
    'ItemPopupDredgedAdvancedDescription', 'ItemPopupHinekorasLockFunctionText',
    'ItemPopupTradeMarketUnlistedDueToSocketedItems', 'ItemPopupViewCrucibleWeaponTreeInstruction',
    'ItemPopupItemExpired', 'ItemPopupEffectExpired', 'ItemPopupReportItemInstruction'
  ])

  const validated = []
  const displayed = []
  const seenStatTables = new Set()
  const seenStatGroupKeys = new Set()
  let supplementedDuplicateCsdStats = false
  const clientStringTextEntries = []
  const uniqueNameEntries = []
  const supportGemEntries = []
  const modifierNames = new Set()
  const fixedValueAnnotationLabelSet = new Set()
  const alternateQualityLabels = new Set()
  const divergentPrefixSet = new Set()
  const clusterSmallPassivePrefixSet = new Set()
  const eldritchPresencePrefixSeen = new Set()
  const eldritchPresencePrefixes = []
  const heistEquipmentUserHeaders = new Set()
  const usageDescriptions = new Set()
  const alternateTreeVersions = new Map()
  const itemNoteLabels = new Set()
  const dynamicStates = new Map()
  const clipboardNotes = new Set([
    'Shift click to unstack.',
    '按住 Shift 點擊以分開堆疊',
    '按住 Shift 点击以分开堆叠'
  ])
  const multilineClipboardNotes = new Map()

  const normalizeClipboardNote = value => compact(displayText(value)).replace(/^（/, '(').replace(/）$/, ')')
  const addMultilineNote = (rawLines) => {
    const lines = rawLines.map(normalizeClipboardNote).filter(Boolean)
    if (lines.length < 2) return
    const first = lines[0]
    if (!multilineClipboardNotes.has(first)) multilineClipboardNotes.set(first, [])
    const existing = multilineClipboardNotes.get(first)
    if (!existing.some(item => item.length === lines.length && item.every((line, index) => line === lines[index]))) {
      existing.push(lines)
    }
  }
  const addUsageDescription = (rawValue) => {
    const text = compact(displayText(rawValue))
    if (!text) return
    const register = (candidate) => {
      if (!candidate) return
      usageDescriptions.add(candidate)
      if (cjk.test(candidate)) {
        const simplified = compact(fastSimplify(candidate))
        if (simplified) usageDescriptions.add(simplified)
      }
    }
    register(text)
    const withoutPinpoint = stripAtlasPinpointSuffix(text)
    if (withoutPinpoint && withoutPinpoint !== text) register(withoutPinpoint)
  }
  for (const value of KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTIONS) addUsageDescription(value)
  for (const value of INCURSION_TEMPLE_USAGE_DESCRIPTIONS) addUsageDescription(value)

  const linePlaceholderKeys = text => [...String(text).matchAll(placeholders)]
    .map(match => (match[1] === '' || match[1] == null) ? '#' : match[1])
    .sort()
    .join(',')

  const processRawEntry = (entry) => {
    if (!entry?.table || !entry.id || !entry.field) return
    if (entry.kind !== 'dat' && entry.kind !== 'stat') return
    if (entry.sourceHash && entry.sourceHash !== hashOf(String(entry.en))) return
    validated.push(entry)

    const isDat = entry.kind === 'dat'
    let isDeprecated = false
    let isFixedValueEntry = false

    if (isDat) {
      const table = entry.table
      const field = entry.field
      const isClientStrings = CLIENT_STRINGS_TABLE_RE.test(table)
      if (isClientStrings || WORDS_TABLE_RE.test(table)) {
        uniqueNameEntries.push(entry)
      }
      if (SUPPORT_GEM_DAT_TABLE_RE.test(table)) {
        supportGemEntries.push(entry)
      }
      if (isClientStrings && field === 'Text') {
        clientStringTextEntries.push(entry)
        if (entry.id === 'DescriptionLabelFixedValueStat') {
          isFixedValueEntry = true
          if (entry.sourceHash && extractFixedValueAnnotationLabel(visibleText(entry.en)).toLowerCase() === 'unscalable value') {
            for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
              const label = extractFixedValueAnnotationLabel(visibleText(value))
              if (label) fixedValueAnnotationLabelSet.add(label)
            }
          }
        } else if (entry.id === 'DivergentItem' && entry.en === 'Vestigial {0}' && entry.sourceHash === DIVERGENT_HASH) {
          for (const rawValue of withSimplifiedTw(entry, entry.cn, entry.tw)) {
            const val = visibleText(rawValue)
            if (val.endsWith('{0}')) {
              const trimmed = val.slice(0, -3).trim()
              if (trimmed) divergentPrefixSet.add(trimmed)
            }
          }
        } else if (entry.id === 'StatDescripotionTreeExpansionJewelGrantedSmallStat' &&
          entry.en === 'Added Small Passive Skills grant: {0}' && entry.sourceHash === CLUSTER_SMALL_HASH) {
          for (const rawValue of withSimplifiedTw(entry, entry.cn, entry.tw, '附加的小型天賦給予：{0}', '附加的小天賦給予：{0}', '附加的小型天赋给予：{0}', '附加的小天赋给予：{0}')) {
            const val = visibleText(rawValue)
            if (val.endsWith('{0}')) {
              const trimmed = val.slice(0, -3).trim()
              if (trimmed) clusterSmallPassivePrefixSet.add(trimmed)
            }
          }
        } else if (entry.id === 'ItemDisplayHeistEquipmentUsers' && entry.en === 'This item can be equipped by:\n{0}' && entry.sourceHash === HEIST_EQUIP_HASH) {
          for (const rawValue of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
            const firstLine = visibleText(rawValue).split('\n')[0]
            if (firstLine) heistEquipmentUserHeaders.add(firstLine)
          }
        } else if (entry.id === 'ItemDisplayStringNote' && entry.en === 'Note' && entry.sourceHash === ITEM_NOTE_HASH) {
          for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
            const label = visibleText(value).replace(/\s+/g, '').toLocaleLowerCase('en-US')
            if (label) itemNoteLabels.add(label)
          }
        }
        const eldritchSpec = ELDRITCH_PRESENCE_BY_ID.get(entry.id)
        if (eldritchSpec && entry.en === eldritchSpec.en && entry.sourceHash === eldritchSpec.expectedHash) {
          for (const rawValue of withSimplifiedTw(entry, entry.cn, entry.tw)) {
            const vis = visibleText(rawValue)
            if (!vis.endsWith('{0}')) continue
            const basePrefix = vis.slice(0, -3).trim()
            if (!basePrefix) continue
            const variants = new Set([basePrefix])
            if (basePrefix.endsWith('：')) variants.add(`${basePrefix.slice(0, -1)}:`)
            else if (basePrefix.endsWith(':')) variants.add(`${basePrefix.slice(0, -1)}：`)
            if (basePrefix.endsWith('，')) variants.add(`${basePrefix.slice(0, -1)},`)
            else if (basePrefix.endsWith(',')) variants.add(`${basePrefix.slice(0, -1)}，`)
            for (const prefix of variants) {
              const key = `${prefix}\0${eldritchSpec.englishPrefix}`
              if (eldritchPresencePrefixSeen.has(key)) continue
              eldritchPresencePrefixSeen.add(key)
              eldritchPresencePrefixes.push({ prefix, englishPrefix: eldritchSpec.englishPrefix })
            }
          }
        }
        if (entry.sourceHash) {
          if (popupStateIds.has(entry.id)) {
            const canonicalState = visibleText(entry.en)
            if (canonicalState && !canonicalState.includes('\n')) {
              for (const value of withSimplifiedTw(entry, entry.cn, entry.tw)) {
                const alias = visibleText(value)
                if (alias && alias !== canonicalState && !alias.includes('\n') && !dynamicStates.has(alias)) {
                  dynamicStates.set(alias, canonicalState)
                }
              }
            }
          } else if (popupNoteIds.has(entry.id)) {
            for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
              const visible = visibleText(value)
              if (!visible) continue
              const lines = visible.split('\n')
              if (lines.length > 1) addMultilineNote(lines)
              else {
                const text = normalizeClipboardNote(visible)
                if (text) clipboardNotes.add(text)
              }
            }
          }
        }
      } else if (field === 'Text' && entry.sourceHash && REMINDER_TEXT_TABLE_RE.test(table)) {
        const verifiedReminder = /^\(.+\)$/su.test(visibleText(entry.en).replace(/^（/, '(').replace(/）$/, ')'))
        for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
          const visible = visibleText(value)
          if (!visible) continue
          const lines = visible.split('\n')
          if (lines.length > 1) {
            if (verifiedReminder) addMultilineNote(lines)
          } else {
            const text = normalizeClipboardNote(visible)
            if (text && (verifiedReminder || /^\(.+\)$/u.test(text))) clipboardNotes.add(text)
          }
        }
      } else if (field === 'Name') {
        if (MODS_TABLE_RE.test(table)) {
          for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
            modifierNames.add(compact(displayText(value)))
          }
        } else if (ALT_TREE_VERSIONS_TABLE_RE.test(table)) {
          const canonicalName = visibleText(entry.en)
          if (canonicalName && !cjk.test(canonicalName)) {
            for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
              const key = compact(fastSimplify(visibleText(value))).toLowerCase()
              if (key && !alternateTreeVersions.has(key)) alternateTreeVersions.set(key, canonicalName)
            }
          }
        }
        if (DEPRECATED_NAMED_TABLE_RE.test(table) && DEPRECATED_NAMED_EN_RE.test(String(entry.en || '').trim())) {
          isDeprecated = true
        }
      } else if (field === 'Description' && entry.sourceHash && ALT_QUALITY_TABLE_RE.test(table)) {
        const val = visibleText(entry.en)
        if (/^Quality \(.+\)$/.test(val)) alternateQualityLabels.add(val)
      }

      if (table.toLowerCase() === 'clientstrings' &&
        (/^Item(?:Description|Function)/.test(entry.id) || extraUsageDescriptionClientStringIds.has(entry.id)) &&
        !excludedUsageDescriptionClientStringIds.has(entry.id)) {
        for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) addUsageDescription(value)
      }
    } else if (SUPPORT_GEM_STAT_TABLE_RE.test(entry.table)) {
      supportGemEntries.push(entry)
    }
    if (!isDat) {
      const tableBasename = normalizeStatTableBasename(entry.table)
      if (tableBasename) {
        seenStatTables.add(tableBasename)
        seenStatGroupKeys.add(`${tableBasename}\0${entry.id}`)
      }
    }

    if (isDeprecated || isFixedValueEntry) return

    const visEn = visibleText(entry.en)
    const visCn = visibleText(entry.cn)
    const visTw = visibleText(entry.tw)
    const visClient = entry.client ? visibleText(entry.client) : undefined
    const unchanged = visEn === entry.en && visCn === entry.cn && visTw === entry.tw &&
      (!entry.client || visClient === entry.client)
    const normalized = unchanged
      ? entry
      : {
          ...entry,
          en: visEn,
          cn: visCn,
          tw: visTw,
          ...(entry.client ? { client: visClient } : {})
        }
    displayed.push(normalized)
    const pushSplitFragments = (parent, isLiteralEntry) => {
      if (!parent.en.includes('\n')) return
      const sourceLines = parent.en.split('\n')
      const locales = parent.client ? ['cn', 'tw', 'client'] : ['cn', 'tw']
      const splitLocales = locales.map(locale => [locale, String(parent[locale] || '').split('\n')])
      for (let index = 0; index < sourceLines.length; index += 1) {
        const enLine = sourceLines[index]
        const enKey = isLiteralEntry ? '' : linePlaceholderKeys(enLine)
        const fragment = { ...entry, en: enLine, fragmentOf: parent, fragmentIndex: index }
        for (let l = 0; l < splitLocales.length; l += 1) {
          const [locale, values] = splitLocales[l]
          fragment[locale] = values.length === sourceLines.length && (isLiteralEntry || linePlaceholderKeys(values[index]) === enKey)
            ? values[index]
            : ''
        }
        displayed.push(fragment)
      }
    }
    const isLiteralEntry = isLiteralFlavourEntry(normalized)
    pushSplitFragments(normalized, isLiteralEntry)
    if (isLiteralEntry) {
      // flavourtext 尾部可能附带 `<default>{...}` 物品改造/涂油/合成提示（如裂隙传奇官繁仍保留
      // `<default>{此物品能夠透過艾許的祝福改造}`，而官英/官简已移除；以及凋落传奇涂膏/商人合成戒指）。
      // 拆分为独立风味正文与提示行：有英文对照的提示行按字面翻译，仅非英文端残留的孤儿提示行归入
      // clipboardNotes 精准剥离，确保正文与提示行在空行、分隔线或独立出现时均零未匹配。
      const locales = entry.client ? ['en', 'cn', 'tw', 'client'] : ['en', 'cn', 'tw']
      const extracted = {}
      let hasTrailingHint = false
      for (const locale of locales) {
        const rawValue = typeof entry[locale] === 'string' ? entry[locale] : ''
        const match = rawValue.match(FLAVOUR_DEFAULT_HINT_RE)
        if (match) {
          hasTrailingHint = true
          extracted[locale] = {
            poem: visibleText(rawValue.slice(0, match.index)),
            hint: visibleText(match[1])
          }
        } else {
          extracted[locale] = {
            poem: locale === 'en' ? visEn : locale === 'cn' ? visCn : locale === 'tw' ? visTw : visClient,
            hint: ''
          }
        }
      }
      if (hasTrailingHint) {
        if (extracted.en.poem) {
          const poemEntry = {
            ...entry,
            en: extracted.en.poem,
            cn: extracted.cn.poem,
            tw: extracted.tw.poem,
            ...(entry.client ? { client: extracted.client.poem } : {})
          }
          displayed.push(poemEntry)
          pushSplitFragments(poemEntry, true)
        }
        // `<default>{...}` 尾部提示（祝福改造/涂膏/商人合成）全部属于非词缀说明行，
        // 统一归入 clipboardNotes 剥离（同时规避官简 9 枚商人合成戒指文案复用引发的多英文候选歧义）。
        for (const locale of locales) {
          if (!extracted[locale].hint) continue
          const note = normalizeClipboardNote(extracted[locale].hint)
          if (!note) continue
          clipboardNotes.add(note)
          if (cjk.test(note)) {
            const simplified = normalizeClipboardNote(fastSimplify(note))
            if (simplified) clipboardNotes.add(simplified)
          }
        }
      }
    }
  }

  let stripFixedValue = null
  let structure = null
  let uniqueName = null
  let supportGem = null
  let visceraNames = null
  let itemNamePrefixes = null
  let divergentPrefixes = null
  let clusterSmallPassivePrefixes = null

  const statGroups = new Map()
  const abstractRows = new Map()
  const primaryItemStatEntries = []
  const mapMaxEndurancePatternKeys = new Set()

  const processDisplayedEntry = (entry) => {
    if (entry.kind === 'stat') {
      const group = `${entry.table}\0${entry.id}`
      let statBucket = statGroups.get(group)
      if (!statBucket) {
        statBucket = []
        statGroups.set(group, statBucket)
      }
      statBucket.push(entry)
      if (!entry.fragmentOf && entry.sourceHash && isPrimaryItemStatEntry(entry)) {
        primaryItemStatEntries.push(entry)
      }
      if (!entry.fragmentOf && entry.id === MAP_MAX_ENDURANCE_CHARGES_STAT_ID) {
        for (const value of withSimplifiedTw(entry, entry.en, entry.cn, entry.tw)) {
          const key = patternKey(value)
          if (key) mapMaxEndurancePatternKeys.add(key)
        }
      }
    }
    const shape = abstractTemplate(entry.en)
    if (shape) {
      let shapeBucket = abstractRows.get(shape)
      if (!shapeBucket) {
        shapeBucket = []
        abstractRows.set(shape, shapeBucket)
      }
      shapeBucket.push(entry)
    }

    const en = entry.en
    if (!en || en.length > 8192) return
    const isLiteralEntry = isLiteralFlavourEntry(entry)
    const target = isLiteralEntry ? null : template(en)
    const values = []
    if (entry.client) values.push(entry.client)
    if (en && !values.includes(en)) values.push(en)
    if (entry.cn && !values.includes(entry.cn)) values.push(entry.cn)
    if (entry.tw && !values.includes(entry.tw)) values.push(entry.tw)

    const englishKey = compact(en)
    let engSet = english.get(englishKey)
    if (!engSet) {
      engSet = new Set()
      english.set(englishKey, engSet)
    }
    for (let i = 0; i < values.length; i += 1) engSet.add(values[i])
    if (entry.client) {
      let clientSet = englishClient.get(englishKey)
      if (!clientSet) {
        clientSet = new Set()
        englishClient.set(englishKey, clientSet)
      }
      clientSet.add(entry.client)
    }
    if (target) {
      const key = patternKey(en)
      let engPats = englishPatterns.get(key)
      if (!engPats) {
        engPats = []
        englishPatterns.set(key, engPats)
      }
      engPats.push({ _expression: null, tokens: target.tokens, text: target.text, values, clientValue: entry.client || '', entry })
    }
    const simplifiedClient = entry.client && entry.client !== entry.cn && cjk.test(entry.client) ? fastSimplify(entry.client) : ''
    const hasDistinctSimplifiedClient = Boolean(simplifiedClient && simplifiedClient !== entry.client && simplifiedClient !== entry.cn && simplifiedClient !== entry.tw)
    const simplifiedTw = entry.tw && entry.tw !== entry.cn && cjk.test(entry.tw) ? fastSimplify(entry.tw) : ''
    const hasDistinctSimplifiedTw = Boolean(simplifiedTw && simplifiedTw !== entry.tw && simplifiedTw !== entry.cn && simplifiedTw !== entry.client)
    if (!target && entry.kind === 'dat' && entry.field === 'Name' && BASE_OR_MONSTER_TABLE_RE.test(entry.table)) {
      let byEn = baseEntriesByEn.get(en)
      if (!byEn) {
        byEn = []
        baseEntriesByEn.set(en, byEn)
      }
      byEn.push(entry)
      if (BASE_ITEM_TYPES_TABLE_RE.test(entry.table)) {
        const baseValues = [...values]
        if (hasDistinctSimplifiedClient) baseValues.push(simplifiedClient)
        if (hasDistinctSimplifiedTw) baseValues.push(simplifiedTw)
        for (let i = 0; i < baseValues.length; i += 1) {
          const value = compact(baseValues[i])
          let bSet = bases.get(value)
          if (!bSet) {
            bSet = new Set()
            bases.set(value, bSet)
          }
          bSet.add(en)
        }
      }
    }
    const localizedSources = []
    const pushLocalized = (value, tier) => {
      if (!value) return
      for (let i = 0; i < localizedSources.length; i += 1) {
        if (localizedSources[i].value === value) return
      }
      localizedSources.push({ value, tier })
    }
    if (entry.client) pushLocalized(entry.client, 'client')
    if (entry.tw) pushLocalized(entry.tw, 'direct')
    if (entry.cn) pushLocalized(entry.cn, 'direct')
    if (hasDistinctSimplifiedClient) pushLocalized(simplifiedClient, 'derived')
    if (hasDistinctSimplifiedTw) pushLocalized(simplifiedTw, 'derived')
    const targetTokenKey = target ? templateTokenKeys(target.tokens) : ''
    for (let s = 0; s < localizedSources.length; s += 1) {
      const { value, tier } = localizedSources[s]
      const alias = compact(value)
      if (!alias || alias === en || alias.length > 8192 || !cjk.test(alias)) continue
      const isClient = tier === 'client'
      const isDirect = tier !== 'derived'
      const localized = isLiteralEntry ? null : template(alias)
      if (target || localized) {
        if (!target || !localized) continue
        if (targetTokenKey !== templateTokenKeys(localized.tokens)) continue
        const key = patternKey(alias)
        let patMap = patterns.get(key)
        if (!patMap) {
          patMap = new Map()
          patterns.set(key, patMap)
        }
        const identity = `${alias}\0${en}`
        const current = patMap.get(identity)
        if (current) {
          current.entries.push(entry)
          if (isClient) current.hasClient = true
          if (isDirect) current.hasDirect = true
        } else {
          patMap.set(identity, { _expression: null, tokens: localized.tokens, text: localized.text, en, entries: [entry], hasClient: isClient, hasDirect: isDirect })
        }
      } else {
        let aliasMap = aliases.get(alias)
        if (!aliasMap) {
          aliasMap = new Map()
          aliases.set(alias, aliasMap)
        }
        const bucket = aliasMap.get(en)
        if (bucket) {
          bucket.entries.push(entry)
          if (isClient) bucket.hasClient = true
          if (isDirect) bucket.hasDirect = true
        } else {
          aliasMap.set(en, { entries: [entry], hasClient: isClient, hasDirect: isDirect })
        }
        if (hasCjkPunctuationVariant(alias)) {
          const puncKey = normalizeCjkPunctuation(alias)
          if (puncKey) {
            let puncMap = punctuationAliases.get(puncKey)
            if (!puncMap) {
              puncMap = new Map()
              punctuationAliases.set(puncKey, puncMap)
            }
            const puncBucket = puncMap.get(en)
            if (puncBucket) {
              puncBucket.entries.push(entry)
              if (isClient) puncBucket.hasClient = true
              if (isDirect) puncBucket.hasDirect = true
            } else {
              puncMap.set(en, { entries: [entry], hasClient: isClient, hasDirect: isDirect })
            }
          }
        }
      }
    }
  }

  let baseMatchers = null
  let approximateIndex = null
  let approxBuilder = null
  let builtDictionary = null

  function resolveMagicBaseName(value, headers = [], extraBases = [], selectCandidate = null, allowedIdentities = null) {
    let name = normalizeIdentity(value)
    const word = value => /[\p{Script=Latin}\p{N}_]/u.test(value || '')
    let headerItemClass = ''
    for (const rawHeader of headers) {
      const trimmed = String(rawHeader || '').trim()
      if (/^-{3,}$/.test(trimmed)) break
      const field = trimmed.match(/^([^:：]+)[:：]\s*(.*)$/u)
      if (!field) continue
      const key = field[1].replace(/\s+/g, '')
      const canonicalField = labels.get(key) || (cjk.test(key) ? labels.get(fastSimplify(key)) : null) || field[1].trim()
      if (canonicalField === 'Item Class') {
        const rawClass = field[2].trim()
        headerItemClass = canonicalAtlasMapClass(rawClass) || categories.get(rawClass) ||
          (cjk.test(rawClass) ? categories.get(fastSimplify(rawClass)) : null) || rawClass
        break
      }
    }
    const isMapClass = headerItemClass === 'Maps'
    const tierSuffixMatch = (!headerItemClass || isMapClass)
      ? name.match(/\s*\(\s*(?:tier\s+(\d+)|(?:阶级|階級)\s*(\d+)|(\d+)\s*(?:阶|階))\s*\)$/u)
      : null
    const hasUnifiedMapBaseToken = Boolean(
      tierSuffixMatch &&
      /(?:(?<![\p{Script=Latin}\p{N}_])map(?![\p{Script=Latin}\p{N}_])|地图|地圖)/u.test(name.slice(0, tierSuffixMatch.index))
    )
    if (hasUnifiedMapBaseToken) {
      name = name.slice(0, tierSuffixMatch.index).trim()
    }
    const affixes = headers.map(line => line.trim())
      .filter(line => line.startsWith('{') && /\b(?:Prefix|Suffix) Modifier\b/.test(line))
      .map(line => line.match(/"([^"]+)"/)?.[1]).filter(value => modifierNames.has(compact(value)))
      .map(normalizeIdentity).sort((a, b) => b.length - a.length)
    while (affixes.length) {
      const index = affixes.findIndex(affix =>
        (name.startsWith(affix) && (!word(affix.at(-1)) || !word(name[affix.length]))) ||
        (name.endsWith(affix) && (!word(affix[0]) || !word(name[name.length - affix.length - 1]))))
      if (index < 0) break
      const [affix] = affixes.splice(index, 1)
      const atStart = name.startsWith(affix) && (!word(affix.at(-1)) || !word(name[affix.length]))
      name = (atStart ? name.slice(affix.length) : name.slice(0, -affix.length)).trim()
    }
    const matches = []
    const matchers = [
      ...baseMatchers,
      ...extraBases.filter(Boolean).map(base => ({ needle: normalizeIdentity(base), values: new Set([base]) })),
      ...(hasUnifiedMapBaseToken ? [
        { needle: 'map', values: new Set(['Map']) },
        { needle: '地图', values: new Set(['Map']) },
        { needle: '地圖', values: new Set(['Map']) }
      ] : [])
    ]
    for (const { needle, values } of matchers) {
      if (!needle) continue
      for (let start = name.indexOf(needle); start >= 0; start = name.indexOf(needle, start + 1)) {
        const end = start + needle.length
        if ((word(needle[0]) && word(name[start - 1])) || (word(needle.at(-1)) && word(name[end]))) continue
        matches.push({ start, end, values })
      }
    }
    const maximal = matches.filter(match => !matches.some(other => other.start <= match.start && other.end >= match.end && other.end - other.start > match.end - match.start))
    const candidates = new Map()
    for (const candidate of maximal.flatMap(({ values }) => [...values])) {
      const key = normalizeIdentity(candidate)
      if (!candidates.has(key)) candidates.set(key, candidate)
    }
    if (candidates.size > 1 && (isMapClass || hasUnifiedMapBaseToken)) {
      const isMapBaseCandidate = (candidate) => {
        const normalizedCandidate = normalizeIdentity(candidate)
        if (normalizedCandidate === 'map' || normalizedCandidate.endsWith(' map')) return true
        const entries = baseEntriesByEn.get(candidate) || []
        return entries.some(entry => entry?.sourceHash && /^Metadata\/Items\/Maps\//.test(String(entry.id || '')))
      }
      const mapCandidates = [...candidates.entries()].filter(([, candidate]) => isMapBaseCandidate(candidate))
      if (mapCandidates.length > 0 && mapCandidates.length < candidates.size) {
        candidates.clear()
        for (const [key, candidate] of mapCandidates) candidates.set(key, candidate)
      }
    }
    if (candidates.size > 1 && allowedIdentities?.size) {
      const allowed = [...candidates.entries()].filter(([, candidate]) => allowedIdentities.has(candidate))
      if (allowed.length > 0 && allowed.length < candidates.size) {
        candidates.clear()
        for (const [key, candidate] of allowed) candidates.set(key, candidate)
      }
    }
    if (candidates.size > 1 && selectCandidate) {
      const selected = selectCandidate([...candidates.values()])
      if (selected && candidates.has(normalizeIdentity(selected))) return selected
    }
    if (candidates.size > 1) throw failure('LOCALIZATION_AMBIGUOUS', '魔法物品名称含多个底材候选，已停止解析', [value])
    return candidates.values().next().value || (hasUnifiedMapBaseToken ? 'Map' : value)
  }
  function matchFragmentContext(entry, context) {
    const parent = entry.fragmentOf
    const isLiteralParent = isLiteralFlavourEntry(parent)
    const count = parent.en.split('\n').length
    const start = context.index - entry.fragmentIndex
    if (start < 0 || start + count > context.lines.length) return null
    const alternatives = withSimplifiedTw(parent, parent.en, parent.cn, parent.tw).map(value => value.split('\n')).filter(lines => lines.length === count)
    const captured = new Map()
    for (let offset = 0; offset < count; offset++) {
      const raw = compact(displayText(context.lines[start + offset]))
        .replace(/\s*[（(](?:implicit|crafted|enchant|fractured|固定|隐式|隱式|工艺|工藝|附魔|破碎|破裂)[）)]$/i, '')
      let matched = false
      for (const lines of alternatives) {
        const pattern = isLiteralParent ? null : template(lines[offset])
        const match = pattern && raw.match(patternExpression(pattern))
        const values = match && numberValues(match, pattern.tokens)
        if (!(pattern ? values : raw === compact(lines[offset]))) continue
        if (values && [...values].some(([key, value]) => captured.has(key) && statNumber(captured.get(key)) !== statNumber(value))) continue
        if (values) for (const [key, value] of values) captured.set(key, value)
        matched = true
        break
      }
      if (!matched) return null
    }
    return statVariantApplies(parent, captured) !== false ? captured : null
  }
  const APPROXIMATE_RESOLVE_BUDGET_MS = 80
  const approximateMatches = new Set()
  const approximateStats = () => approximateIndex
  function translate(value, tables = null, identities = null, selectCandidate = null, allowEntry = () => true, context = null, { preferItemStats = false, approximate = false, approximateBudget = null, allowFragmentWithoutContext = false } = {}) {
    const text = compact(displayText(value))
    const applicable = entry => (entry.fragmentOf ? (context ? matchFragmentContext(entry, context) : allowFragmentWithoutContext) : true) && allowEntry(entry) && (!tables || tables.includes(String(entry.table).replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase())) && statVariantApplies(entry) !== false
    const collect = (query) => {
      const contextual = new Set()
      const candidates = new Set()
      const clientCandidates = new Set()
      const directCandidates = new Set()
      const exactSignCandidates = new Set()
      const candidateEntries = new Map()
      const record = (en, entries, hasDirect = true, hasClient = false, hasExactSign = true) => {
        candidates.add(en)
        if (hasClient) clientCandidates.add(en)
        if (hasDirect) directCandidates.add(en)
        if (hasExactSign) exactSignCandidates.add(en)
        if (!candidateEntries.has(en)) candidateEntries.set(en, [])
        candidateEntries.get(en).push(...entries)
        if (context && entries.some(entry => entry.fragmentOf)) contextual.add(en)
      }
      for (const [en, bucket] of aliases.get(query) || []) {
        const matching = bucket.entries.filter(applicable)
        if (matching.length) record(en, matching, bucket.hasDirect, bucket.hasClient, true)
      }
      for (const pattern of patterns.get(patternKey(query))?.values() || []) {
        const match = query.match(patternExpression(pattern))
        if (!match) continue
        const values = numberValues(match, pattern.tokens)
        const matching = values && pattern.entries.filter(entry => applicable(entry) && statVariantApplies(entry, values) !== false)
        if (matching?.length) {
          record(render(pattern.en, values), matching, pattern.hasDirect, pattern.hasClient, patternSignMatches(match, pattern.tokens))
        }
      }
      return { contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries }
    }
    const collectPunctuation = (query) => {
      const contextual = new Set()
      const candidates = new Set()
      const clientCandidates = new Set()
      const directCandidates = new Set()
      const exactSignCandidates = new Set()
      const candidateEntries = new Map()
      const puncKey = normalizeCjkPunctuation(query)
      for (const [en, bucket] of punctuationAliases.get(puncKey) || []) {
        const matching = bucket.entries.filter(applicable)
        if (!matching.length) continue
        candidates.add(en)
        if (bucket.hasClient) clientCandidates.add(en)
        if (bucket.hasDirect) directCandidates.add(en)
        exactSignCandidates.add(en)
        if (!candidateEntries.has(en)) candidateEntries.set(en, [])
        candidateEntries.get(en).push(...matching)
        if (context && matching.some(entry => entry.fragmentOf)) contextual.add(en)
      }
      return { contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries }
    }
    let { contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries } = collect(text)
    let simplified = ''
    if (!candidates.size && cjk.test(text)) {
      simplified = compact(fastSimplify(text))
      if (simplified && simplified !== text) ({ contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries } = collect(simplified))
    }
    if (!candidates.size && cjk.test(text) && hasCjkPunctuationVariant(text)) {
      ({ contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries } = collectPunctuation(text))
      if (!candidates.size && simplified && simplified !== text) {
        ({ contextual, candidates, clientCandidates, directCandidates, exactSignCandidates, candidateEntries } = collectPunctuation(simplified))
      }
    }
    if (!candidates.size && approximate && cjk.test(text)) {
      const remainingBudget = approximateBudget ? approximateBudget.remainingMs : APPROXIMATE_RESOLVE_BUDGET_MS
      if (remainingBudget > 0) {
        // 精确与繁简转换均未命中时，按词缀骨架近似匹配唯一词缀组（客户端文本与资源轻微漂移）。
        const startedAt = Date.now()
        const deadline = startedAt + remainingBudget
        const approxIndex = approximateStats()
        const matched = approxIndex.match(text, { deadline })
        if (approximateBudget) {
          const spent = Math.max(0, Date.now() - startedAt)
          approximateBudget.remainingMs = matched.timedOut ? 0 : Math.max(0, approximateBudget.remainingMs - spent)
        }
        for (const candidate of matched.candidates) {
          if (!allowEntry(candidate.entry) || statVariantApplies(candidate.entry) === false ||
            statVariantApplies(candidate.entry, candidate.values) === false) continue
          let rendered
          try { rendered = render(candidate.en, candidate.values) } catch { continue }
          candidates.add(rendered)
          if (!candidateEntries.has(rendered)) candidateEntries.set(rendered, [])
          candidateEntries.get(rendered).push(candidate.entry)
        }
        if (candidates.size) approximateMatches.add(text)
      }
    }
    if (contextual.size) candidates = contextual
    if (candidates.size > 1 && exactSignCandidates.size > 0) {
      const exactSignRemaining = [...candidates].filter(candidate => exactSignCandidates.has(candidate))
      if (exactSignRemaining.length > 0 && exactSignRemaining.length < candidates.size) {
        candidates = new Set(exactSignRemaining)
      }
    }
    if (preferItemStats && candidates.size > 1) {
      const primary = new Set([...candidates].filter(candidate =>
        (candidateEntries.get(candidate) || []).some(isPrimaryItemStatEntry)))
      if (primary.size > 0 && primary.size < candidates.size) candidates = primary
    }
    if (candidates.size > 1) {
      const presentStatIds = new Set()
      for (const candidate of candidates) {
        for (const entry of candidateEntries.get(candidate) || []) {
          if (entry?.kind === 'stat' && entry.id) presentStatIds.add(entry.id)
        }
      }
      const active = new Set([...candidates].filter(candidate => {
        const entriesForCandidate = candidateEntries.get(candidate) || []
        if (!entriesForCandidate.length || !entriesForCandidate.every(entry => entry?.kind === 'stat')) return true
        return !entriesForCandidate.every(entry => {
          const replacement = SUPERSEDED_LEGACY_STAT_IDS.get(entry.id)
          return Boolean(replacement && presentStatIds.has(replacement))
        })
      }))
      if (active.size > 0 && active.size < candidates.size) candidates = active
    }
    if (candidates.size > 1 && context?.itemClass && MAP_ENDURANCE_CHARGE_ITEM_CLASSES.has(context.itemClass)) {
      const presentStatIds = new Set()
      for (const candidate of candidates) {
        for (const entry of candidateEntries.get(candidate) || []) {
          if (entry?.kind === 'stat' && entry.id) presentStatIds.add(entry.id)
        }
      }
      if (presentStatIds.has(MAP_ENDURANCE_ON_HIT_STAT_ID) && presentStatIds.has(MAP_ENDURANCE_WHEN_HIT_STAT_ID)) {
        const preferWhenHit = context.itemClass === 'Maps' && Boolean(context.hasMonsterMaxEnduranceCharges?.())
        const suppressedStatId = preferWhenHit ? MAP_ENDURANCE_ON_HIT_STAT_ID : MAP_ENDURANCE_WHEN_HIT_STAT_ID
        const scoped = new Set([...candidates].filter(candidate => {
          const entriesForCandidate = candidateEntries.get(candidate) || []
          if (!entriesForCandidate.length || !entriesForCandidate.every(entry => entry?.kind === 'stat')) return true
          return !entriesForCandidate.every(entry => entry.id === suppressedStatId)
        }))
        if (scoped.size > 0 && scoped.size < candidates.size) candidates = scoped
      }
    }
    if (candidates.size > 1 && identities) {
      const known = [...candidates].filter(candidate => identities.has(candidate))
      if (known.length === 1) return known[0]
      if (known.length > 1) candidates = new Set(known)
    }
    if (candidates.size > 1 && clientCandidates.size > 0) {
      const clientRemaining = [...candidates].filter(candidate => clientCandidates.has(candidate))
      if (clientRemaining.length > 0 && clientRemaining.length < candidates.size) {
        candidates = new Set(clientRemaining)
      }
    }
    if (candidates.size > 1 && directCandidates.size > 0) {
      const directRemaining = [...candidates].filter(candidate => directCandidates.has(candidate))
      if (directRemaining.length > 0 && directRemaining.length < candidates.size) {
        candidates = new Set(directRemaining)
      }
    }
    if (candidates.size > 1 && selectCandidate) {
      // 混排时整块不能直接命中单一语种模板。只有上下文逐行验证过的完整父词缀
      // 才能参与目录消歧，避免把不同来源的相同首行当成独立词缀。
      if (context && contextual.size) {
        const blocks = new Map()
        for (const candidate of candidates) {
          for (const entry of candidateEntries.get(candidate) || []) {
            if (!entry.fragmentOf) continue
            const values = matchFragmentContext(entry, context)
            if (!values) continue
            let rendered
            try {
              rendered = render(entry.fragmentOf.en, values)
            } catch (error) {
              if (error?.code === 'LOCALIZATION_TEMPLATE_INCOMPATIBLE') continue
              throw error
            }
            if (compact(rendered.split('\n')[entry.fragmentIndex]) !== compact(candidate)) continue
            const block = compact(rendered)
            if (!blocks.has(block)) blocks.set(block, new Set())
            blocks.get(block).add(candidate)
          }
        }
        const selected = blocks.size > 1 && blocks.get(selectCandidate([...blocks.keys()]))
        if (selected?.size === 1) return selected.values().next().value
      }
      const selected = selectCandidate([...candidates])
      if (candidates.has(selected)) return selected
    }
    if (candidates.size > 1) {
      const error = failure('LOCALIZATION_AMBIGUOUS', `翻译文本存在多个国际服候选，已阻止查询：${text.slice(0, 100)}`, [text])
      error.candidates = [...candidates].slice(0, 8)
      throw error
    }
    return candidates.values().next().value || text
  }
  function tradeStatText(value, catalog = null, type = 'explicit') {
    // Keep the signed value when the official filter exposes only the opposite wording.
    if (catalog && !tradeMatcherCache.has(catalog)) tradeMatcherCache.set(catalog, new Map())
    const convertUnit = (unit, lineType) => {
      const suffix = unit.match(/\s*\((implicit|crafted|enchant|fractured)\)$/i)
      const body = suffix ? unit.slice(0, suffix.index) : unit
      const bodyText = compact(body)
      if (!bodyText || /^-{3,}$/.test(bodyText) || (bodyText.startsWith('{') && bodyText.endsWith('}')) || cjk.test(bodyText)) {
        return null
      }
      const effectiveType = suffix?.[1]?.toLowerCase() || lineType
      const cached = catalog && tradeMatcherCache.get(catalog)
      if (cached && !cached.has(effectiveType)) cached.set(effectiveType, new Set((catalog.stats || []).filter(entry => entry.ids?.[effectiveType]).flatMap(entry => entry.matchers || []).map(abstractTemplate)))
      const matchers = cached && cached.get(effectiveType)
      const candidates = new Set()
      const presenceCandidates = new Set()
      if (matchers && !matchers.has(bodyText)) {
        for (const literal of abstractRows.get(bodyText) || []) {
          if (literal.fragmentOf || !literal.sourceHash || literal.kind !== 'stat') continue
          for (const sibling of statGroups.get(`${literal.table}\0${literal.id}`) || []) {
            if (sibling.sourceHash && matchers.has(abstractTemplate(sibling.en)) && sameGuaranteedChanceFamily(literal, sibling)) {
              candidates.add(compact(render(sibling.en, new Map([[0, '100']]))))
            }
          }
        }
      }
      for (const pattern of englishPatterns.get(patternKey(bodyText)) || []) {
        const entry = pattern.entry
        if (entry.kind !== 'stat' || !entry.sourceHash || (matchers && matchers.has(abstractTemplate(entry.en)))) continue
        const match = bodyText.match(patternExpression(pattern))
        const values = match && numberValues(match, pattern.tokens)
        if (!values || statVariantApplies(entry, values) !== true) continue
        if (matchers) for (const sibling of statGroups.get(`${entry.table}\0${entry.id}`) || []) {
          if (!sibling.sourceHash || !matchers.has(abstractTemplate(sibling.en))) continue
          if (sameStatPluralFamily(entry, sibling)) candidates.add(render(sibling.en, values))
          if (!matchers.has(bodyText) && sameStatPresenceFamily(entry, sibling, statNumber(values.get(0)))) {
            presenceCandidates.add(compact(sibling.en))
          }
        }
        if (!hasStatIdentifiers(entry) || pattern.tokens.length !== 1 || pattern.tokens[0].key !== 0) continue
        for (const sibling of statGroups.get(`${entry.table}\0${entry.id}`) || []) {
          if (sibling === entry || sibling.kind !== 'stat' || !sibling.sourceHash || !sameStatIdentifiers(entry, sibling)) continue
          const target = template(sibling.en)
          const multiplier = signedVariantMultiplier(entry, sibling, {
            allowSameSign: Boolean(matchers),
            requireNegatedSource: !matchers
          })
          if (multiplier == null ||
              (matchers && !matchers.has(abstractTemplate(sibling.en))) ||
              !target || target.tokens.length !== 1 || target.tokens[0].key !== 0) continue
          const converted = statNumber(values.get(0)) * multiplier
          candidates.add(compact(render(sibling.en, new Map([[0, String(converted || 0)]]))))
        }
      }
      const resolved = candidates.size ? candidates : presenceCandidates
      return resolved.size === 1 ? resolved.values().next().value + (suffix?.[0] || '') : null
    }
    if (value.includes('\n')) {
      const whole = convertUnit(value, type)
      if (whole) return whole
    }
    return value.split('\n').map(line => {
      if (line.startsWith('{')) type = /Fractured/.test(line) ? 'fractured' : /Crafted/.test(line) ? 'crafted' : /Enchant/.test(line) ? 'enchant' : /Implicit|Base|Corruption/.test(line) ? 'implicit' : 'explicit'
      return convertUnit(line, type) ?? line
    }).join('\n')
  }
  function computeAliasesFor(value, resolveStatAmbiguity = null, { preferClientOnly = false } = {}) {
    const text = compact(displayText(value))
    const result = new Set([visibleText(value)])
    if (structure.isCanonical(text)) return [...new Set([...result,...structure.aliasesFor(text),...[...labels].filter(([,canonical])=>canonical===text).map(([alias])=>alias)])]
    const field = text.match(/^([^:]+):\s*(.*)$/)
    if (field) {
      const labelAliases = [...aliasesFor(field[1], { preferClientOnly }), ...[...labels].filter(([, en]) => en === field[1]).map(([alias]) => alias)]
      const values = field[1] === 'Rarity' ? rarities : field[1] === 'Item Class' ? categories : null
      const valueAliases = values ? [...aliasesFor(field[2], { preferClientOnly }), ...[...values].filter(([, en]) => en === field[2]).map(([alias]) => alias)] : [field[2]]
      for (const label of labelAliases) for (const value of valueAliases) result.add(label + ':' + (value ? ' ' + value : ''))
    }
    let hasClientState = false
    for (const [alias, en] of dynamicStates) {
      if (en === text) {
        result.add(alias)
        if (englishClient.get(text)?.has(alias)) hasClientState = true
      }
    }
    if (!preferClientOnly || !hasClientState) {
      for (const [alias, en] of states) if (en === text) result.add(alias)
    }
    const abstract = abstractTemplate
    const clientDirect = preferClientOnly ? englishClient.get(text) : null
    if (clientDirect?.size) {
      for (const alias of clientDirect) result.add(alias)
    } else {
      for (const alias of english.get(text) || []) result.add(alias)
    }
    for (const pattern of englishPatterns.get(patternKey(text)) || []) {
      const patternValues = preferClientOnly && pattern.clientValue ? [pattern.clientValue] : pattern.values
      if (abstract(text) === abstract(pattern.text)) {
        for (const alias of patternValues) result.add(abstract(alias))
        continue
      }
      const match = text.match(patternExpression(pattern))
      if (!match) continue
      const values = numberValues(match, pattern.tokens)
      if (values && statVariantApplies(pattern.entry, values) !== false) {
        for (const alias of patternValues) {
          try { result.add(render(alias, values)) } catch { /* incompatible alias */ }
        }
        for (const sibling of statGroups.get(`${pattern.entry.table}\0${pattern.entry.id}`) || []) if (sameStatPluralFamily(pattern.entry, sibling)) result.add(abstract(sibling.en))
      }
    }
    const filtered = [...result].filter(alias => {
      if (!cjk.test(alias) || field || states.get(alias) === text || dynamicStates.get(alias) === text) return true
      const normalizedAlias = compact(displayText(alias))
      if ((alias.includes('#') || /\{\d/.test(alias)) && !aliases.has(normalizedAlias)) {
        const candidates = new Set([...(patterns.get(patternKey(alias))?.values() || [])]
          .filter(pattern => abstract(pattern.text) === abstract(alias)).map(pattern => abstract(pattern.en)))
        const target = abstract(text)
        const family = abstractRows.get(target) || []
        return candidates.has(target) && [...candidates].every(candidate => candidate === target || (abstractRows.get(candidate) || []).some(entry => family.some(other => sameStatPluralFamily(entry, other))))
      }
      try {
        const translated = compact(translate(alias, null, null, resolveStatAmbiguity))
        if (translated === text) return true
        // 仅在非 fragment 主翻译未命中时，对多行 stat 拆出的 fragmentOf 单行条目做别名反查，
        // 绝不放宽主翻译链路 translate() 的上下文防歧义约束。
        if (translated === normalizedAlias) {
          return compact(translate(
            alias,
            null,
            null,
            resolveStatAmbiguity,
            entry => Boolean(entry.fragmentOf),
            null,
            { allowFragmentWithoutContext: true }
          )) === text
        }
        return false
      } catch {
        return false
      }
    })
    if (preferClientOnly && !filtered.some(alias => cjk.test(alias))) {
      return computeAliasesFor(value, resolveStatAmbiguity, { preferClientOnly: false })
    }
    return filtered
  }
  const aliasCache = new Map()
  function aliasesFor(value, { resolveStatAmbiguity = null, preferClientOnly = false } = {}) {
    const key = visibleText(value)
    if (resolveStatAmbiguity) return computeAliasesFor(key, resolveStatAmbiguity, { preferClientOnly })
    const cacheKey = preferClientOnly ? `client\0${key}` : key
    if (!aliasCache.has(cacheKey)) {
      const result = Object.freeze(computeAliasesFor(key, null, { preferClientOnly }))
      if (aliasCache.size >= 10000) aliasCache.delete(aliasCache.keys().next().value)
      aliasCache.set(cacheKey, result)
    }
    return [...aliasCache.get(cacheKey)]
  }
  function aliasesForBatch(values = [], options = {}) {
    if (!Array.isArray(values)) return []
    const out = new Array(values.length)
    for (let index = 0; index < values.length; index += 1) {
      out[index] = aliasesFor(values[index], options)
    }
    return out
  }
  function localize(value, { locale, tables, ids } = {}) {
    if (!locale) return aliasesFor(value).find(alias => cjk.test(alias)) || String(value || '')
    if (locale === 'en') return String(value || '')
    if (!['client', 'cn', 'tw'].includes(locale)) return String(value || '')
    const text = compact(displayText(value))
    const allowed = entry => (!ids?.length || ids.includes(entry.id)) && (!tables?.length || tables.some(table =>
      new RegExp(`(?:^|[/\\\\])${escape(table)}(?:\\.datc?64)?$`, 'i').test(entry.table)))
    const clientCandidates = new Set()
    const localeCandidates = new Set()
    const addCandidate = (bucket, rawText, values = null, abstract = false, enText = '') => {
      if (!rawText || rawText === enText) return
      let localized
      try { localized = abstract ? abstractTemplate(rawText) : values ? render(rawText, values) : rawText }
      catch { return }
      if (localized) bucket.add(localized)
    }
    const add = (entry, values = null, abstract = false) => {
      if (!allowed(entry)) return
      if (entry.client) addCandidate(clientCandidates, entry.client, values, abstract, entry.en)
      if (locale !== 'client' && entry[locale]) addCandidate(localeCandidates, entry[locale], values, abstract, entry.en)
    }
    for (const entry of abstractRows.get(abstractTemplate(text)) || []) {
      if (compact(entry.en) === text) add(entry)
      else if (text.includes('#') && !isLiteralFlavourEntry(entry)) add(entry, null, true)
    }
    for (const pattern of englishPatterns.get(patternKey(text)) || []) {
      const match = text.match(patternExpression(pattern))
      if (!match || !allowed(pattern.entry)) continue
      const values = numberValues(match, pattern.tokens)
      if (values && statVariantApplies(pattern.entry, values) !== false) add(pattern.entry, values)
    }
    if (clientCandidates.size === 1) return clientCandidates.values().next().value
    if (localeCandidates.size === 1) return localeCandidates.values().next().value
    return String(value || '')
  }
  function localizeBatch(values = [], options = {}) {
    if (!Array.isArray(values)) return []
    const out = new Array(values.length)
    for (let index = 0; index < values.length; index += 1) {
      out[index] = localize(values[index], options)
    }
    return out
  }
  const buildDictionaryObject = () => ({
    resolveMagicBaseName,
    toEnglish(value, { strict = false } = {}) {
      const translated = translate(value)
      if (strict && cjk.test(translated)) throw failure('LOCALIZATION_UNRESOLVED', '文本未匹配当前汉化资源', [value])
      return translated
    },
    aliasesFor,
    aliasesForBatch,
    searchTemplates() {
      return displayed.filter(entry => entry.kind === 'stat').map(entry => ({
        en: entry.en,
        aliases: entry.client ? [entry.client] : [entry.cn, entry.tw].filter(Boolean)
      }))
    },
    searchEquipmentNotes() {
      return displayed.filter(entry => entry.kind === 'dat' && /^(?:remindertext|baseitemtypes|words)(?:\.datc?64)?$/i.test(entry.table))
        .map(entry => ({
          en: entry.en,
          aliases: entry.client ? [entry.client] : [entry.cn, entry.tw].filter(Boolean)
        }))
    },
    templatesFor(fragment) {
      const needle = compact(fragment).toLocaleLowerCase('en-US')
      return [...english.keys()].filter(text => text.toLocaleLowerCase('en-US').includes(needle))
        .map(en => ({ en, aliases: aliasesFor(en) }))
    },
    localize,
    localizeBatch,
    resolve(source, { normalizeStatSigns = false, catalog = null, resolveStatAmbiguity = null, allowUnresolvedModifiers = false, approximateBudgetMs = APPROXIMATE_RESOLVE_BUDGET_MS } = {}) {
      approximateMatches.clear()
      const approximateBudget = { remainingMs: Number.isFinite(approximateBudgetMs) && approximateBudgetMs >= 0 ? approximateBudgetMs : APPROXIMATE_RESOLVE_BUDGET_MS }
      const lookupState = value => {
        if (!value) return undefined
        const direct = states.get(value) || dynamicStates.get(value)
        if (direct) return direct
        if (!cjk.test(value)) return undefined
        const simplified = fastSimplify(value)
        return simplified !== value ? (states.get(simplified) || dynamicStates.get(simplified)) : undefined
      }
      const lookupLabel = value => {
        const key = String(value || '').replace(/\s+/g, '')
        if (!key) return undefined
        const direct = labels.get(key)
        if (direct) return direct
        if (!cjk.test(key)) return undefined
        const simplified = fastSimplify(key)
        return simplified !== key ? labels.get(simplified) : undefined
      }
      const lookupRarity = value => {
        if (!value) return undefined
        const direct = rarities.get(value)
        if (direct) return direct
        if (!cjk.test(value)) return undefined
        const simplified = fastSimplify(value)
        return simplified !== value ? rarities.get(simplified) : undefined
      }
      const lookupCategory = value => {
        if (!value) return undefined
        const direct = categories.get(value)
        if (direct) return direct
        if (!cjk.test(value)) return undefined
        const simplified = fastSimplify(value)
        return simplified !== value ? categories.get(simplified) : undefined
      }
      const hasClipboardNote = rawNote => {
        const normalized = normalizeClipboardNote(rawNote)
        if (clipboardNotes.has(normalized)) return true
        if (!cjk.test(normalized)) return false
        const simplified = normalizeClipboardNote(fastSimplify(normalized))
        return simplified !== normalized && clipboardNotes.has(simplified)
      }
      const original = String(source || '')
      let statType = 'explicit'
      const projected = original.split(/\r?\n/)
      if (allowUnresolvedModifiers) {
        for (let i = 0; i < projected.length; i++) projected[i] = cleanTradeFormatting(projected[i])
      }
      {
        let start = 0
        for (let index = 0; index <= projected.length; index++) {
          if (index < projected.length && !/^-{3,}$/.test(projected[index].trim())) continue
          if (start > 0) {
            const rawLines = projected.slice(start, index).map(line => compact(displayText(line.trim().replace(/^##\s+/, ''))))
            const normalizedLines = rawLines.map(normalizeClipboardNote)
            for (let offset = 0; offset < rawLines.length; offset++) {
              const first = normalizedLines[offset]
              if (!first) continue
              const sequences = multilineClipboardNotes.get(first) || (cjk.test(first) ? multilineClipboardNotes.get(normalizeClipboardNote(simplify(first))) : null)
              if (sequences) {
                let matchedLength = 0
                for (const seq of sequences) {
                  if (seq.length > matchedLength && offset + seq.length <= normalizedLines.length) {
                    let allMatch = true
                    for (let step = 0; step < seq.length; step++) {
                      const actual = normalizedLines[offset + step]
                      if (actual !== seq[step] && (!cjk.test(actual) || normalizeClipboardNote(simplify(actual)) !== seq[step])) {
                        allMatch = false
                        break
                      }
                    }
                    if (allMatch) matchedLength = seq.length
                  }
                }
                if (matchedLength > 0) {
                  for (let step = 0; step < matchedLength; step++) {
                    projected[start + offset + step] = ''
                    rawLines[offset + step] = ''
                    normalizedLines[offset + step] = ''
                  }
                  offset += matchedLength - 1
                  continue
                }
              }
              if (hasClipboardNote(rawLines[offset])) {
                projected[start + offset] = ''
                rawLines[offset] = ''
                normalizedLines[offset] = ''
              }
            }
            const nonEmpty = rawLines.filter(Boolean)
            const blockText = compact(rawLines.join('\n'))
            const isKnownUsageText = (candidate) => {
              if (!candidate) return false
              if (usageDescriptions.has(candidate)) return true
              const stripped = stripAtlasPinpointSuffix(candidate)
              if (stripped && usageDescriptions.has(stripped)) return true
              if (cjk.test(candidate)) {
                const simplified = compact(fastSimplify(candidate))
                if (usageDescriptions.has(simplified)) return true
                if (stripped && usageDescriptions.has(compact(fastSimplify(stripped)))) return true
              }
              return false
            }
            const isUsageBlock = Boolean(catalog) && (
              isKnownUsageText(blockText) ||
              (nonEmpty.length > 0 && nonEmpty.every(isKnownUsageText))
            )
            if ((nonEmpty.length === 1 && isItemNoteLine(nonEmpty[0], itemNoteLabels)) || isUsageBlock) {
              projected.fill('', start, index)
            }
          }
          start = index + 1
        }
      }
      const canonical = value => normalizeStatSigns ? tradeStatText(stripFixedValue(value), catalog, statType) : value
      const localized = cjk.test(projected.join('\n'))
      const resolveItemClassName = (rawClass, headerLines = []) => {
        const direct = canonicalAtlasMapClass(rawClass) || lookupCategory(rawClass)
        if (direct) return direct
        const selectItemClass = candidates => {
          const set = new Set(candidates)
          if (set.size === 2 && set.has('Pieces') && set.has('Shards')) {
            const candidateNames = headerLines
              .map(line => line.trim())
              .filter(line => line && !/^([^:：]+)[:：]/.test(line))
            let hasPiecesEvidence = false
            let hasShardsEvidence = false
            for (const rawName of candidateNames) {
              const aliasBucket = aliases.get(compact(rawName)) ||
                (hasCjkPunctuationVariant(rawName) ? punctuationAliases.get(normalizeCjkPunctuation(rawName)) : null)
              const matchedEns = aliasBucket ? [...aliasBucket.keys()] : []
              const matchedEntries = aliasBucket ? [...aliasBucket.values()].flatMap(bucket => bucket.entries) : []
              const namesToCheck = [rawName, ...matchedEns]
              const isPiece = matchedEntries.some(entry => /^Metadata\/Items\/UniqueFragments\//.test(String(entry.id || ''))) ||
                namesToCheck.some(name => /\bPiece$/i.test(String(name || '')))
              const isShard = matchedEntries.some(entry => /^Metadata\/Items\/Currency\/.*Shard$/i.test(String(entry.id || ''))) ||
                (!isPiece && namesToCheck.some(name => /\bShard$/i.test(String(name || ''))))
              if (isPiece) hasPiecesEvidence = true
              if (isShard) hasShardsEvidence = true
            }
            if (hasPiecesEvidence && !hasShardsEvidence) return 'Pieces'
            if (hasShardsEvidence && !hasPiecesEvidence) return 'Shards'
            return null
          }
          return null
        }
        return translate(rawClass, ['itemclasses'], null, selectItemClass)
      }
      const rawLinesForClass = original.split(/\r?\n/)
      const rawHeaderEnd = rawLinesForClass.findIndex(line => /^-{3,}$/.test(line.trim()))
      const rawHeaderLines = rawHeaderEnd >= 0 ? rawLinesForClass.slice(0, rawHeaderEnd) : rawLinesForClass
      const heistClasses = ['Contracts', 'Blueprints', 'Heist Tools', 'Heist Cloaks', 'Heist Brooches', 'Heist Gear']
      const heistMetadata=rawLinesForClass.some(line=>{
        const field=line.match(/^([^:：]+)[:：]\s*(.*)$/)
        return field && (lookupLabel(field[1]) || field[1])==='Item Class'
          && heistClasses.includes(resolveItemClassName(field[2], rawHeaderLines))
      })
      if (!localized) {
        const englishLines = [...projected]
        const englishSep = englishLines.findIndex(line => /^-{3,}$/.test(line.trim()))
        for (let idx = 0; idx < englishLines.length; idx++) {
          const line = englishLines[idx].trim()
          if (!line.startsWith('{')) continue
          let headerOk = false
          try {
            headerOk = Boolean(normalizeHeader(line))
          } catch (error) {
            if (!(allowUnresolvedModifiers && englishSep >= 0 && idx > englishSep && error?.code === 'LOCALIZATION_HEADER_UNRESOLVED')) throw error
            projected[idx] = UNRESOLVED_MODIFIER_HEADER
            continue
          }
          if (!headerOk) {
            if (allowUnresolvedModifiers && englishSep >= 0 && idx > englishSep) {
              projected[idx] = UNRESOLVED_MODIFIER_HEADER
              continue
            }
            throw failure('LOCALIZATION_HEADER_UNRESOLVED', '详细词缀头不完整，已停止解析', [line])
          }
        }
        if (!heistMetadata) {
          const lineMappings = englishLines.map((line, index) => {
            const metadata = projected[index].trim()
            if (metadata === UNRESOLVED_MODIFIER_HEADER) statType = 'unresolved'
            else if (metadata.startsWith('{')) statType = /Fractured/.test(metadata) ? 'fractured' : /Crafted/.test(metadata) ? 'crafted' : /Enchant/.test(metadata) ? 'enchant' : /Implicit|Base|Corruption/.test(metadata) ? 'implicit' : 'explicit'
            return { original: line, canonical: canonical(projected[index]) }
          })
          return { text: lineMappings.map(line => line.canonical).join('\n'), localized: false,
            ...(normalizeStatSigns ? { lineMappings } : {}) }
        }
      }
      const input = projected
      const headerEnd = input.findIndex(line => /^-{3,}$/.test(line.trim()))
      const propertiesEnd = input.findIndex((line, index) => index > headerEnd && /^-{3,}$/.test(line.trim()))
      const classField = input.slice(0, headerEnd).map(line => line.match(/^([^:：]+)[:：]\s*(.*)$/))
        .find(field => field && (lookupLabel(field[1]) || field[1]) === 'Item Class')
      const itemClass = classField && resolveItemClassName(classField[2], input.slice(0, headerEnd))
      const chart = itemClass === 'Charts'
      const hasVisceraSlot = itemClass === 'Viscera' && propertiesEnd > headerEnd &&
        input.slice(headerEnd + 1, propertiesEnd).filter(line => line.trim()).length === 1
      const hasAbyssProperty = itemClass === 'Abyss Jewels' && propertiesEnd > headerEnd &&
        input.slice(headerEnd + 1, propertiesEnd).filter(line => line.trim()).length === 1
      const gem = ['Skill Gems', 'Active Skill Gems', 'Support Gems'].includes(itemClass)
      const vaalGemBody = gem && headerEnd >= 0 ? findVaalGemBodySection(input, headerEnd) : null
      const stackableItem = ['Stackable Currency', 'Divination Cards'].includes(itemClass)
      const flask = ['Life Flasks', 'Mana Flasks', 'Hybrid Flasks', 'Utility Flasks', 'Critical Utility Flasks'].includes(itemClass)
      const tincture = itemClass === 'Tinctures'
      const heistEquipment = ['Heist Tools', 'Heist Cloaks', 'Heist Brooches', 'Heist Gear'].includes(itemClass)
      const logbook = itemClass === 'Expedition Logbooks'
      const identities = getCatalogIdentities(catalog)
      const rawIdentityLines = headerEnd > 0 ? input.slice(0, headerEnd) : []
      for (let index = 0; index < headerEnd; index++) {
        const field = input[index].match(/^([^:：]+)[:：]/)
        const fieldKey = field?.[1]?.replace(/\s+/g, '')
        if (!field || ![...labels.values()].includes(lookupLabel(fieldKey) || fieldKey)) {
          input[index] = stripItemNameDecorations(input[index], { stripFullwidthBrackets: itemClass === 'Stackable Currency' })
        }
      }
      const knownLabels = new Set([...labels.values(),...structure.canonicalFields])
      const originalLines = [...input]
      if (vaalGemBody) input[vaalGemBody.nameIndex] = stripItemNameDecorations(input[vaalGemBody.nameIndex])
      for (let index = headerEnd + 1; index < input.length; index++) {
        if (index !== vaalGemBody?.nameIndex) input[index] = stripFixedValue(input[index])
      }
      const rarityField = input.slice(0, headerEnd).map(line => line.match(/^([^:：]+)[:：]\s*(.*)$/))
        .find(field => field && (lookupLabel(field[1]) || field[1]) === 'Rarity')
      const unique = rarityField && (lookupRarity(rarityField[2]) || rarityField[2]) === 'Unique'
      const rarityValue = rarityField && (lookupRarity(rarityField[2]) || rarityField[2])
      const identityIndexes = input.map((line,index) => ({line,index})).filter(({line,index}) => index < headerEnd && line.trim() &&
        !knownLabels.has(lookupLabel(line.match(/^([^:：]+)[:：]/)?.[1]) || line.match(/^([^:：]+)[:：]/)?.[1])).map(({index}) => index)
      const uniqueNameIndex = unique ? input.findIndex((line, index) => index < headerEnd && line.trim() &&
        !knownLabels.has(lookupLabel(line.match(/^([^:：]+)[:：]/)?.[1]) || line.match(/^([^:：]+)[:：]/)?.[1])) : -1
      const matchBilingualIdentity = (candidateLine, { tables = null, scopedIdentities = null, namedUnique = false } = {}) => {
        const pairs = extractBilingualPairs(candidateLine, { allowSpaceJuxtaposed: true })
        if (!pairs.length) return null
        const targetIdentitySet = scopedIdentities?.size ? scopedIdentities : identities
        const hits = []
        for (const { english: candidate } of pairs) {
          if (hits.includes(candidate)) continue
          if (targetIdentitySet?.size) {
            if (targetIdentitySet.has(candidate)) hits.push(candidate)
            continue
          }
          // 无 catalog 时，仅允许精确命中已校验的官方英文词条表（限定 tables 或底材表）。
          if (!namedUnique && bases.has(candidate)) {
            hits.push(candidate)
            continue
          }
          if (english.has(candidate)) {
            const rows = abstractRows.get(abstractTemplate(candidate)) || []
            const matchedRow = rows.some(entry => compact(entry.en) === candidate &&
              (!tables || tables.includes(String(entry.table).replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase())))
            if (matchedRow) hits.push(candidate)
          }
        }
        return hits.length === 1 ? hits[0] : null
      }
      const matchBilingualStat = (bodyLine, lineType) => {
        // 词缀区严禁使用无分隔符的空格并排规则，仅接受显式分隔符或括号包裹双语，且要求英中两侧数值个数一致。
        const pairs = extractBilingualPairs(bodyLine, { allowSpaceJuxtaposed: false })
        if (!pairs.length) return null
        const hits = []
        for (const { english: candidate, chinese } of pairs) {
          if (!chinese || hits.includes(candidate)) continue
          if (countBilingualNumbers(candidate, stripFixedValue) !== countBilingualNumbers(chinese, stripFixedValue)) continue
          const cleanCandidate = stripFixedValue(candidate)
          let verified = false
          const literalRows = abstractRows.get(abstractTemplate(cleanCandidate)) || []
          if (literalRows.some(entry => entry.kind === 'stat' && compact(entry.en) === cleanCandidate)) {
            verified = true
          }
          if (!verified) {
            for (const pattern of englishPatterns.get(patternKey(cleanCandidate)) || []) {
              if (pattern.entry.kind !== 'stat') continue
              const m = cleanCandidate.match(patternExpression(pattern))
              if (!m) continue
              const values = numberValues(m, pattern.tokens)
              if (values && statVariantApplies(pattern.entry, values) !== false) {
                verified = true
                break
              }
            }
          }
          if (!verified && catalog) {
            if (!tradeMatcherCache.has(catalog)) tradeMatcherCache.set(catalog, new Map())
            const cached = tradeMatcherCache.get(catalog)
            if (!cached.has(lineType)) {
              cached.set(lineType, new Set((catalog.stats || []).filter(entry => entry.ids?.[lineType]).flatMap(entry => entry.matchers || []).map(abstractTemplate)))
            }
            const matcherSet = cached.get(lineType)
            if (matcherSet?.has(abstractTemplate(cleanCandidate))) {
              verified = true
            }
          }
          if (verified) hits.push(candidate)
        }
        return hits.length === 1 ? hits[0] : null
      }
      const chooseStat = candidates => resolveStatAmbiguity?.(candidates, { type: statType })
      // Equipment and map implicit rarity have identical Chinese text but distinct game stats.
      const statScope = type => entry => type !== 'implicit' || !itemClass || !itemRarityStats.has(entry.id) ||
        (entry.id === 'map_implicit_item_drop_rarity_+%') === (itemClass === 'Maps')
      let monsterMaxEnduranceChargesPresent = null
      const hasMonsterMaxEnduranceCharges = () => {
        if (monsterMaxEnduranceChargesPresent !== null) return monsterMaxEnduranceChargesPresent
        monsterMaxEnduranceChargesPresent = false
        if (itemClass !== 'Maps' || !mapMaxEndurancePatternKeys.size || headerEnd < 0) return false
        for (let lineIndex = headerEnd + 1; lineIndex < input.length; lineIndex++) {
          const trimmed = compact(displayText(input[lineIndex])).replace(/^##\s+/, '')
          if (!trimmed || /^-{3,}$|^\{.*\}$/.test(trimmed)) continue
          const stripped = trimmed.replace(/\s*[（(](?:implicit|crafted|enchant|fractured|augmented|unmet|gem|jewel|固定|隐式|隱式|工艺|工藝|附魔|破碎|破裂|增幅|未满足|未滿足|宝石|寶石|珠宝|珠寶)[）)]$/i, '')
          const key = patternKey(stripped)
          if (mapMaxEndurancePatternKeys.has(key) ||
              (cjk.test(stripped) && mapMaxEndurancePatternKeys.has(patternKey(fastSimplify(stripped))))) {
            monsterMaxEnduranceChargesPresent = true
            break
          }
        }
        return monsterMaxEnduranceChargesPresent
      }
      const lineContext = index => ({ lines: input, index, itemClass, hasMonsterMaxEnduranceCharges })
      let observedBaseFeatures = null
      const getObservedBaseFeatures = () => (observedBaseFeatures ||= extractObservedBaseFeatures(originalLines, {
        headerEnd,
        propertiesEnd,
        itemClass,
        rarity: rarityValue,
        labels,
        lookupState,
        stripFixedValue
      }))
      const translateImplicitCandidates = line => {
        try {
          const translatedLine = translate(
            line,
            null,
            null,
            candidates => resolveStatAmbiguity?.(candidates, { type: 'implicit' }),
            statScope('implicit'),
            null,
            { preferItemStats: true }
          )
          return translatedLine ? [translatedLine] : []
        } catch (error) {
          if (error?.code === 'LOCALIZATION_AMBIGUOUS' && Array.isArray(error.candidates)) {
            return error.candidates
          }
          return []
        }
      }
      const selectDisambiguatedBase = candidates => selectBaseItemCandidate(candidates, {
        features: getObservedBaseFeatures(),
        baseEntriesByEn,
        translateImplicitCandidates
      })
      const translateLine = (raw, index) => {
        let line = raw.trim()
        const marked = line.replace(/^##\s+/, '')
        if (gem && (states.has(marked) || [...states.values()].includes(marked) || /^(?:Transfigured|改造|變異)$/.test(marked))) line = marked
        if (identityIndexes.includes(index)) {
          if (['Rare', 'Magic'].includes(rarityValue) && identityIndexes.length > 1 && index === identityIndexes[0]) return line
          if (itemClass === 'Viscera') {
            const graded = splitVisceraName(line, visceraNames)
            if (graded) {
              const base = translate(graded.baseName, ['baseitemtypes'], identities, null,
                entry => entry.sourceHash && /^Metadata\/Items\/Viscera\//.test(entry.id))
              return visceraNames.find(template => template.grade === graded.grade).en.replace('{0}', () => base)
            }
          }
          if (itemClass === 'Enshrouded Items') {
            let direct = null
            try { direct = translate(line, ['baseitemtypes'], identities, selectDisambiguatedBase) } catch { direct = null }
            if (direct && (direct !== line || !cjk.test(direct))) return direct
            const fallback = ENSHROUDED_BASE_FALLBACKS.get(line) || ENSHROUDED_BASE_FALLBACKS.get(simplify(line))
            if (fallback) return fallback
          }
          const resolveTieredMap = value => {
            if (itemClass !== 'Maps') return null
            const tieredMap = value.match(/^(?:(菌潮灭绝|菌潮滅絕|菌潮|凋落蔓延的|凋落的)\s*)?(?:地图|地圖)\s*[（(]\s*(?:(?:阶级|階級)\s*(\d+)|(\d+)\s*(?:阶|階))\s*[）)]$/u)
            if (!tieredMap) return null
            const prefix = tieredMap[1] ? (/灭绝|滅絕|蔓延/.test(tieredMap[1]) ? 'Blight-ravaged ' : 'Blighted ') : ''
            return `${prefix}Map (Tier ${tieredMap[2] || tieredMap[3]})`
          }
          const directTieredMap = resolveTieredMap(line)
          if (directTieredMap) return directTieredMap
          const tryTranslate = (...args) => { try { return translate(...args) } catch { return null } }
          const tryUniqueName = value => {
            const direct = tryTranslate(value, ['words'], identities)
            if (direct && (direct !== value || !cjk.test(direct))) return direct
            try {
              const splitUnique = uniqueName(value, part => translate(part, ['words'], identities))
              if (splitUnique) return splitUnique
            } catch { /* fall through to bilingual identity */ }
            return matchBilingualIdentity(value, { tables: ['words'], namedUnique: true })
          }
          const namedUnique = unique && identityIndexes.length > 1 && index === uniqueNameIndex
          const tables = namedUnique ? ['words'] : gem ? ['baseitemtypes', 'activeskills', 'gemeffects'] : ['baseitemtypes', 'monstervarieties']
          const scopeBase = (value, rawValue = '') => {
            const direct = tryTranslate(value, ['baseitemtypes'], identities, selectDisambiguatedBase)
            if (direct && direct !== value && !cjk.test(direct)) return direct
            // 底材带显示前缀（如“忆境 军团手套”或“忆境 Heavy Belt”）时，优先用内层底材限定传奇名候选。
            let inner = null
            resolvePrefixedItemName(value, itemNamePrefixes, part => {
              if (!cjk.test(part)) {
                const cleanPart = compact(part)
                if (bases.has(cleanPart)) { inner ||= cleanPart; return cleanPart }
                return null
              }
              const translatedPart = tryTranslate(part, ['baseitemtypes'], identities, selectDisambiguatedBase)
              if (translatedPart && translatedPart !== part && !cjk.test(translatedPart)) { inner ||= translatedPart; return translatedPart }
              return null
            })
            if (inner) return inner
            const bilingualBase = matchBilingualIdentity(value, { tables: ['baseitemtypes'] })
              || (rawValue && rawValue !== value ? matchBilingualIdentity(rawValue, { tables: ['baseitemtypes'] }) : null)
            return bilingualBase || direct
          }
          const baseIdx = identityIndexes.at(-1)
          const uniqueBase = namedUnique && catalog ? scopeBase(input[baseIdx], rawIdentityLines[baseIdx]) : null
          const resolvedUnique = unique && !namedUnique && identityIndexes.length > 1 && catalog ? tryUniqueName(input[uniqueNameIndex]) : null
          const canonicalUnique = resolvedUnique ? resolvedUnique.replace(/^Foulborn\s+/, '') : null
          const uniqueBases = canonicalUnique ? new Set(catalog.items
            .filter(entry => [resolvedUnique, canonicalUnique].includes(entry.name))
            .map(entry => entry.baseType).filter(Boolean)) : null
          const scopedIdentities = uniqueBase
            ? new Set(catalog.items.filter(entry => entry.baseType === uniqueBase).map(entry => entry.name).filter(Boolean))
            : (uniqueBases?.size ? uniqueBases : identities)
          const selectBase = namedUnique ? null : selectDisambiguatedBase
          const resolved = translate(line, tables, scopedIdentities, selectBase)
          if (!namedUnique && resolved === line && cjk.test(line)) {
            let prefixAmbiguousError = null
            const tryTranslatePreserveAmbiguous = (...args) => {
              try { return translate(...args) } catch (error) {
                if (error?.code === 'LOCALIZATION_AMBIGUOUS') prefixAmbiguousError ||= error
                return null
              }
            }
            const prefixed = resolvePrefixedItemName(line, itemNamePrefixes, inner => {
              const mapName = resolveTieredMap(inner)
              if (mapName) return mapName
              if (itemClass === 'Maps' && /^(?:(?:Blighted|Blight-ravaged)\s+)?Map \(Tier \d+\)$/.test(inner)) return inner
              if (cjk.test(inner)) {
                const translatedInner = tryTranslatePreserveAmbiguous(inner, tables, scopedIdentities, selectBase)
                return translatedInner && translatedInner !== inner && !cjk.test(translatedInner) ? translatedInner : null
              }
              return bases.has(compact(inner)) ? compact(inner) : null
            })
            if (prefixed) return prefixed
            for (const prefix of divergentPrefixes) {
              if (!line.startsWith(prefix)) continue
              const baseName = line.slice(prefix.length).trim()
              const translatedBase = baseName && (cjk.test(baseName)
                ? tryTranslatePreserveAmbiguous(baseName, ['baseitemtypes'], scopedIdentities, selectBase)
                : (bases.has(compact(baseName)) ? compact(baseName) : null))
              if (translatedBase && (!cjk.test(baseName) || translatedBase !== baseName) && !cjk.test(translatedBase)) return `Vestigial ${translatedBase}`
            }
            if (prefixAmbiguousError) throw prefixAmbiguousError
          }
          const translateGemIdentity = (candidate) => {
            const direct = translate(candidate, tables, identities)
            if (direct !== candidate || !cjk.test(candidate) || !hasVaalSkillPrefix(candidate)) return direct
            for (const prefix of ['瓦尔：', '瓦爾．']) {
              const normalized = candidate.replace(/^(?:瓦尔|瓦爾)\s*[:：．・·]?\s*/u, prefix)
              if (normalized === candidate) continue
              const hit = translate(normalized, tables, identities)
              if (hit !== normalized && !cjk.test(hit)) return hit
            }
            return direct
          }
          if (gem && resolved === line && cjk.test(line) && hasVaalSkillPrefix(line)) {
            const vaalResolved = translateGemIdentity(line)
            if (vaalResolved !== line) return vaalResolved
          }
          const combination = gem && resolved === line && line.match(/^(.+?)\s*[（(](.+)[）)]$/u)
          if (combination) {
            const name = `${translateGemIdentity(combination[1])} (${translateGemIdentity(combination[2])})`
            if (catalog?.items?.some(entry => entry.category === 'gem' && entry.text === name)) return name
          }
          if (namedUnique && resolved === line) {
            const splitUnique = uniqueName(line, value => translate(value, ['words'], scopedIdentities))
            if (splitUnique) return splitUnique
          }
          if (resolved === line && cjk.test(line) && isChronicleOfAtzoatlName(line)) {
            return 'Chronicle of Atzoatl'
          }
          // 仅在常规翻译与前缀剥离（如“忆境 Heavy Belt”/“残存 ...”）均未命中时，才启用双语并排快通道，严禁吞掉前缀。
          if (resolved === line && cjk.test(line)) {
            const bilingualIdentity = matchBilingualIdentity(line, { tables, scopedIdentities, namedUnique })
              || (rawIdentityLines[index] && rawIdentityLines[index] !== line
                ? matchBilingualIdentity(rawIdentityLines[index], { tables, scopedIdentities, namedUnique })
                : null)
            if (bilingualIdentity) return bilingualIdentity
          }
          return resolved
        }
        if (vaalGemBody && index === vaalGemBody.nameIndex) {
          const gemTables = ['baseitemtypes', 'activeskills', 'gemeffects']
          let resolved = translate(line, gemTables, identities)
          if (resolved === line && cjk.test(line) && hasVaalSkillPrefix(line)) {
            for (const prefix of ['瓦尔：', '瓦爾．']) {
              const normalized = line.replace(/^(?:瓦尔|瓦爾)\s*[:：．・·]?\s*/u, prefix)
              if (normalized === line) continue
              const hit = translate(normalized, gemTables, identities)
              if (hit !== normalized && !cjk.test(hit)) {
                resolved = hit
                break
              }
            }
          }
          if (resolved === line && cjk.test(line)) {
            const bilingualIdentity = matchBilingualIdentity(line, { tables: gemTables, scopedIdentities: identities })
              || (originalLines[index] && originalLines[index] !== line
                ? matchBilingualIdentity(originalLines[index], { tables: gemTables, scopedIdentities: identities })
                : null)
            if (bilingualIdentity) return bilingualIdentity
          }
          return resolved
        }
        if (vaalGemBody && vaalGemBody.soulLineIndex >= 0 && index === vaalGemBody.soulLineIndex) {
          const count = line.match(/\d+/)?.[0]
          return count ? `Souls Per Use: ${count}` : 'Souls Per Use: 1'
        }
        if (vaalGemBody && vaalGemBody.soulLineIndex < 0 && vaalGemBody.tagLineIndex >= 0 && index === vaalGemBody.tagLineIndex) {
          return 'Vaal'
        }
        // Gem descriptions and granted skill effects are not trade stat filters.
        if (gem && index > headerEnd && !/^-{3,}$/.test(line) && !states.has(line) && ![...states.values()].includes(line) &&
            !/^(?:##\s*)?(?:Level|Quality|Requirements|等级|等級|品质|品質|需求|需求條件)\s*[:：]/.test(line) && !/^(?:Transfigured|改造|變異)$/.test(line)) return ''
        // Currency and divination card descriptions/instructions are not trade stat filters.
        // Preserve the captured-beast instruction so downstream parsing recognizes Itemised Beasts
        // instead of treating Rare beasts as modless Stackable Currency.
        if (stackableItem && index > headerEnd && !/^-{3,}$/.test(line) && !states.has(line) && ![...states.values()].includes(line) &&
            !/^(?:##\s*)?(?:Stack Size|Item Level|Quality|Requirements|Level|Limit|堆叠数量|堆疊數量|物品等级|物品等級|品质|品質|需求|需求條件|等级|等級|限制|上限|仅限)\s*[:：]/.test(line)) {
          if (/(?:右键点击后加入你的猎魔笔记|右鍵點擊後加入你的獵魔筆記|點擊右鍵以將此加入你的狩獵誌|點擊右鍵將此加入你的獸獵寓言|点击右键将此加入你的兽猎寓言|Right-click to add this to your bestiary)/i.test(line)) {
            return 'Right-click to add this to your bestiary.'
          }
          return ''
        }
        if (itemClass === 'Enshrouded Items' && index > headerEnd && (ENSHROUDED_INSTRUCTION_ALIASES.has(line) || ENSHROUDED_INSTRUCTION_ALIASES.has(simplify(line)))) {
          return 'Enshrouded items can be transformed within the Domain of Timeless Conflict.'
        }
        if (index > headerEnd && isChronicleOfAtzoatl()) {
          if (/^-{3,}$/.test(line)) {
            chronicleRoomSection = ''
            return line
          }
          const sectionHeader = parseIncursionRoomSectionHeader(marked)
          if (sectionHeader) {
            chronicleRoomSection = sectionHeader
            return sectionHeader === 'open' ? 'Open Rooms:' : 'Obstructed Rooms:'
          }
          if (isIncursionTempleUsageDescription(marked) || isIncursionTempleUsageDescription(stripAtlasPinpointSuffix(marked))) {
            return ''
          }
          if (chronicleRoomSection) {
            const splitRoom = splitIncursionRoomLine(marked)
            if (splitRoom?.rawName) {
              let translatedRoomName = ''
              if (!cjk.test(splitRoom.rawName)) {
                const knownEn = resolveIncursionRoom(splitRoom.rawName, splitRoom.tier)
                if (knownEn) translatedRoomName = knownEn.en
              } else {
                try {
                  const fromDict = translate(
                    splitRoom.rawName,
                    ['incursionrooms'],
                    null,
                    null,
                    entry => entry.sourceHash && entry.field === 'Name'
                  )
                  if (fromDict && fromDict !== splitRoom.rawName && !cjk.test(fromDict)) {
                    translatedRoomName = fromDict
                  }
                } catch { /* fall through to static 87-room table */ }
                if (!translatedRoomName) {
                  const staticRoom = resolveIncursionRoom(splitRoom.rawName, splitRoom.tier, { simplify: fastSimplify })
                  if (staticRoom) translatedRoomName = staticRoom.en
                }
              }
              if (translatedRoomName) {
                return formatCanonicalIncursionRoomLine(translatedRoomName, splitRoom.tier)
              }
              // 含第三方备注装饰或未收录房间行保持原文，交由后续未知词缀与补丁检测准确识别。
              return line
            }
          }
        }
        // The repeated class in the properties block is metadata, not an item identity.
        if (itemClass && index > headerEnd && index < propertiesEnd && (lookupCategory(line) === itemClass || line === classField?.[2])) return itemClass
        // 武器的属性区首行是武器大类显示名（如细剑显示“单手剑”、符文匕首显示“匕首”），属于同族元数据。
        if (itemClass && index === headerEnd + 1 && index < propertiesEnd) {
          const displayed = lookupCategory(line)
          if (displayed && itemClass.toLowerCase().endsWith(displayed.toLowerCase())) return itemClass
        }
        if ((flask || tincture) && index > headerEnd && index < propertiesEnd) {
          const metadata = structure.resolveLine(line, { family: tincture ? 'tincture' : 'flask' })
          if (metadata) return metadata
        }
        if (hasVisceraSlot && index > headerEnd && index < propertiesEnd && !/[{}:：]/u.test(line)) {
          return translate(line, ['clientstrings'], null, null,
            entry => entry.sourceHash && /^VisceraItem(?:Head|Torso|Arm|Leg)$/.test(entry.id))
        }
        if (hasAbyssProperty && index > headerEnd && index < propertiesEnd && !/[{}:：]/u.test(line)) {
          return translate(line, ['clientstrings'], null, null,
            entry => entry.sourceHash && entry.id === 'ItemDisplayAbyssalJewel')
        }
        if (heistEquipment && index > headerEnd && index < propertiesEnd) {
          if (heistEquipmentUserHeaders.has(marked)) return 'This item can be equipped by:'
          const allUsers = translate(marked, ['clientstrings'], null, null,
            entry => entry.sourceHash && entry.id === 'ItemDisplayHeistEquipmentUsersAll')
          if (allUsers !== marked) return allUsers
          if (!/[{}:：]/u.test(marked)) {
            const npc = translate(marked, ['npcs'], null, null,
              entry => entry.sourceHash && /League\/Heist\//.test(entry.id))
            if (npc !== marked) return npc
          }
        }
        const annotatedLabel = line.match(/^##\s+([^:：]+)[:：]/u)
        if (annotatedLabel && (lookupLabel(annotatedLabel[1]) || structure.label(annotatedLabel[1]))) line = line.replace(/^##\s+/, '')
        const structured=heistMetadata ? structure.resolveLine(line) : null
        if (structured) return structured
        const suffixAliases = { '固定': 'implicit', '隐式': 'implicit', '隱式': 'implicit', '工艺': 'crafted', '工藝': 'crafted', '附魔': 'enchant', '破碎': 'fractured', '破裂': 'fractured', '增幅': 'augmented', '未满足': 'unmet', '未滿足': 'unmet', '宝石': 'gem', '寶石': 'gem', '珠宝': 'jewel', '珠寶': 'jewel', 'gem': 'gem', 'jewel': 'jewel' }
        const suffix = line.match(/\s*([（(](implicit|crafted|enchant|fractured|augmented|unmet|gem|jewel|固定|隐式|隱式|工艺|工藝|附魔|破碎|破裂|增幅|未满足|未滿足|宝石|寶石|珠宝|珠寶)[）)])$/i)
        const body = suffix ? stripFixedValue(line.slice(0, suffix.index)) : line
        const tail = suffix ? ` (${suffixAliases[suffix[2]] || suffix[2].toLowerCase()})` : ''
        const label = body.match(/^([^:：]+?)\s*[:：](?:\s*[:：])?\s*(.*)$/u)
        if (label) {
          const staticName = lookupLabel(label[1])
          const structureName = structure.label(label[1])
          const alternateQualityName = !staticName && !structureName && alternateQualityLabels.size
            ? (() => {
                try {
                  const candidate = translate(label[1], ['alternatequalitytypes'], null, null, entry => entry.sourceHash)
                  return alternateQualityLabels.has(candidate) ? candidate : null
                } catch { return null }
              })()
            : null
          let name = staticName || structureName || alternateQualityName
          if (!name) {
            try { name = translate(label[1]) } catch { name = label[1] }
          }
          if (structure.isCanonical(name) && !staticName && !structureName) throw failure('LOCALIZATION_UNRESOLVED','物品结构标签未匹配当前有效ClientStrings',[line])
          const isKnownLabel = knownLabels.has(name) || Boolean(alternateQualityName)
          if (isKnownLabel || ['Rarity', 'Item Class'].includes(name)) {
            const normalizedValue = isKnownLabel
              ? label[2].replace(/\s*[（(](augmented|unmet|gem|jewel|增幅|未满足|未滿足|宝石|寶石|珠宝|珠寶)[）)]/gi,
                  (_, token) => ` (${suffixAliases[token] || token.toLowerCase()})`)
              : label[2]
            const range = name === 'Weapon Range' &&
              normalizedValue.match(/^(\d+(?:\.\d+)?)((?:\s*\((?:augmented|unmet|gem|jewel)\))*)\s*(?:米|公尺|metres?|meters?)$/iu)
            const value = name === 'Rarity' ? lookupRarity(normalizedValue) || normalizedValue
              : name === 'Item Class' ? resolveItemClassName(normalizedValue, input.slice(0, headerEnd))
                : name === 'Class' ? (() => {
                    if (!cjk.test(normalizedValue)) return normalizedValue
                    try {
                      const fromDict = translate(normalizedValue, ['characters', 'ascendancy'], null, null,
                        entry => entry.sourceHash && entry.field === 'Name')
                      if (fromDict && !cjk.test(fromDict)) return fromDict
                    } catch { /* fall through to static character class table */ }
                    const key = compact(normalizedValue)
                    return CHARACTER_CLASSES.get(key) || CHARACTER_CLASSES.get(fastSimplify(key)) || normalizedValue
                  })()
                : name === 'Original Unique' ? (() => {
                    try {
                      const direct = translate(normalizedValue, ['words'])
                      if (direct && (direct !== normalizedValue || !cjk.test(direct))) return direct
                    } catch { /* fall through */ }
                    try {
                      const resolvedUnique = uniqueName(normalizedValue, part => translate(part, ['words']))
                      if (resolvedUnique && !cjk.test(resolvedUnique)) return resolvedUnique
                    } catch { /* fall through */ }
                    return normalizedValue
                  })()
                : name === 'Chart Shape' ? (() => {
                    const fromDict = translate(normalizedValue, ['clientstrings'], null, null,
                      entry => entry.sourceHash && /^ItemDisplayChartShape(?:End|Corner|Straight|Junction|Crossing)$/.test(entry.id))
                    if (fromDict && !cjk.test(fromDict)) return fromDict
                    return resolveChartShape(normalizedValue)?.englishLabel || fromDict
                  })()
                : name === 'Radius' ? translate(normalizedValue, ['clientstrings'], null, null,
                    entry => entry.sourceHash && /^JewelRadius(?:Small|Medium|Large|VeryLarge|Massive|Variable)$/.test(entry.id))
                  : name === 'Map Area' ? translate(normalizedValue, ['worldareas'], null, null,
                      entry => entry.sourceHash && /^Map/.test(entry.id))
                    : range ? `${range[1]}${range[2]} ${Number(range[1]) === 1 ? 'metre' : 'metres'}` : translate(normalizedValue)
            return `${name}: ${value}${tail}`
          }
        }
        const header = normalizeHeader(line)
        if (header) {
          statType = /Fractured/.test(header) ? 'fractured' : /Crafted/.test(header) ? 'crafted' : /Enchant/.test(header) ? 'enchant' : /Implicit|Base|Corruption/.test(header) ? 'implicit' : 'explicit'
          return header
        }
        if (line.startsWith('{')) throw failure('LOCALIZATION_HEADER_UNRESOLVED', '详细词缀头不完整，已停止解析', [line])
        if (logbook && index > headerEnd && !/[{}:：]/u.test(body) && !suffix) {
          try {
            const logbookMeta = translate(body, ['expeditionfactions', 'worldareas'], null, null,
              entry => entry.sourceHash && (String(entry.table).toLowerCase() === 'expeditionfactions' || /^Expedition/.test(entry.id)))
            if (logbookMeta !== body && !cjk.test(logbookMeta)) return logbookMeta
          } catch { /* fall through to stat resolution */ }
        }
        if (chart && index > headerEnd && !/[{}:：]/u.test(body) && !suffix) {
          try {
            const chartRoom = translate(body, ['deepwaterrooms'], null, null,
              entry => entry.sourceHash && entry.field === 'Name')
            if (chartRoom !== body && !cjk.test(chartRoom)) return chartRoom
          } catch { /* fall through to static chart region aliases */ }
          const normalizedRoom = compact(body).replace(/\s+/g, '').toLowerCase()
          const staticRegion = CHART_REGION_ALIASES.find(region =>
            region.aliases.some(alias => compact(alias).replace(/\s+/g, '').toLowerCase() === normalizedRoom))
          if (staticRegion?.englishName) return staticRegion.englishName
        }
        if (unique && index > headerEnd && /^(?:烫金传奇|貼模傳奇|烫金|貼模)\s*[（(].+[）)]$/u.test(marked)) return 'Foil Unique'
        const unidentifiedTier = index > headerEnd && !suffix ? parseUnidentifiedTier(marked) : null
        if (unidentifiedTier) return `Unidentified (Tier ${unidentifiedTier})`
        const suffixType = suffix && (suffixAliases[suffix[2]] || suffix[2].toLowerCase())
        const lineType = ['implicit', 'crafted', 'enchant', 'fractured'].includes(suffixType) ? suffixType : statType
        if (lineType === 'enchant' && index > headerEnd) {
          for (const prefix of clusterSmallPassivePrefixes) {
            if (!body.startsWith(prefix)) continue
            const inner = body.slice(prefix.length).trim()
            if (!inner) continue
            const clusterPrefix = 'Added Small Passive Skills grant: '
            const selectClusterInner = resolveStatAmbiguity
              ? candidates => {
                  const selected = resolveStatAmbiguity(
                    candidates.map(candidate => `${clusterPrefix}${candidate}`),
                    { type: lineType }
                  )
                  if (selected?.startsWith(clusterPrefix)) return selected.slice(clusterPrefix.length)
                  return resolveStatAmbiguity(candidates, { type: 'explicit' })
                }
              : null
            const translatedInner = translate(inner, null, null, selectClusterInner, statScope(lineType), lineContext(index), { preferItemStats: true })
            if (translatedInner && translatedInner !== inner && !cjk.test(translatedInner)) {
              return `${clusterPrefix}${translatedInner}${tail}`
            }
          }
        }
        if (lineType === 'implicit' && index > headerEnd && eldritchPresencePrefixes.length) {
          for (const { prefix, englishPrefix } of eldritchPresencePrefixes) {
            if (!body.startsWith(prefix)) continue
            const inner = body.slice(prefix.length).trim()
            if (!inner) continue
            const selectPresenceInner = resolveStatAmbiguity
              ? candidates => {
                  const selected = resolveStatAmbiguity(
                    candidates.map(candidate => `${englishPrefix}${candidate}`),
                    { type: lineType }
                  )
                  return selected?.startsWith(englishPrefix) ? selected.slice(englishPrefix.length) : null
                }
              : null
            let translatedInner
            try {
              translatedInner = translate(inner, null, null, selectPresenceInner, statScope(lineType), lineContext(index), { preferItemStats: true, approximate: true, approximateBudget })
            } catch (error) {
              if (error?.code === 'LOCALIZATION_AMBIGUOUS' && Array.isArray(error.candidates)) {
                error.candidates = error.candidates.map(candidate => `${englishPrefix}${candidate}`)
              }
              throw error
            }
            if (translatedInner && translatedInner !== inner && !cjk.test(translatedInner)) {
              return `${englishPrefix}${translatedInner}${tail}`
            }
          }
        }
        if (index > headerEnd) {
          const bilingualStat = matchBilingualStat(body, lineType)
          if (bilingualStat) return bilingualStat + tail
        }
        const baseTranslated = lookupState(body) || (!suffix && index > headerEnd && lookupState(marked)) ||
          supportGem.resolve(body, { catalog, type: lineType }) ||
          (index > headerEnd && itemClass === 'Jewels' ? resolveTimelessJewelModifier(body, { simplify: fastSimplify, alternateTreeVersions }) : null) ||
          translate(body, null, null, index > headerEnd ? candidates => resolveStatAmbiguity?.(candidates, { type: lineType }) : null, statScope(lineType), lineContext(index), { preferItemStats: index > headerEnd, approximate: index > headerEnd, approximateBudget })
        const translatedLine = (index > headerEnd && cjk.test(baseTranslated) && isTimelessEmblem())
          ? (resolveTimelessEmblemModifier(body, fastSimplify) || baseTranslated)
          : baseTranslated
        return (index === uniqueNameIndex && translatedLine === body ? uniqueName(body, translate) || translatedLine : translatedLine) + tail
      }
      const translated = []
      let chronicleRoomSection = ''
      const isChronicleOfAtzoatl = () => identityIndexes.some(idx =>
        isChronicleOfAtzoatlName(translated[idx]) || isChronicleOfAtzoatlName(input[idx])
      )
      const isTimelessEmblem = () => itemClass === 'Map Fragments' &&
        identityIndexes.some(idx => isTimelessEmblemBaseName(translated[idx]))
      const ambiguousLines = []
      const lineMappings = []
      const boundary = value => {
        const trimmed = value.trim()
        if (!trimmed || /^-{3,}$|^\{.*\}$/.test(trimmed)) return true
        const field = trimmed.match(/^([^:：]+)[:：]\s*(.*)$/u)
        if (!field) return false
        const key = field[1].replace(/\s+/g, '')
        return Boolean(lookupLabel(key) || structure.label(field[1]) || knownLabels.has(field[1].trim()))
      }
      for (let index = 0; index < input.length; index++) {
        let end = index + 1
        if (!gem && !stackableItem && !isChronicleOfAtzoatl() && index > headerEnd && !boundary(input[index])) while (end < input.length && end - index < 32 && !boundary(input[end])) end++
        let consumed = false
        for (let stop = end; stop > index + 1; stop--) {
          const block = input.slice(index, stop).join('\n')
          if (!cjk.test(block)) continue
          let resolvedBlock
          try {
            const joined = block.replace(/(?<=[\u3400-\u9fff])[ \t]*\n[ \t]*(?=[\u3400-\u9fff])/gu, '')
            resolvedBlock = supportGem.resolve(block, { catalog, type: statType }) ||
              (itemClass === 'Jewels' ? resolveTimelessJewelModifier(block, { simplify: fastSimplify, alternateTreeVersions }) : null) ||
              translate(block, null, null, chooseStat, statScope(statType), lineContext(index), { preferItemStats: true })
            if (joined !== block && resolvedBlock === compact(block)) {
              const unwrapped = translate(joined, null, null, chooseStat, statScope(statType), lineContext(index), { preferItemStats: true })
              if (unwrapped !== compact(joined) && !cjk.test(unwrapped)) resolvedBlock = unwrapped
            }
            if (resolvedBlock === compact(block) && isTimelessEmblem()) {
              resolvedBlock = resolveTimelessEmblemModifier(block, fastSimplify) || resolvedBlock
            }
          } catch (error) {
            // 多行合并尝试出现歧义时退回更短的块/单行解析，而不是让整件物品失败。
            if (allowUnresolvedModifiers && error?.code === 'LOCALIZATION_AMBIGUOUS') continue
            throw error
          }
          const result = canonical(resolvedBlock)
          if (result !== compact(block)) {
            translated.push(...result.split('\n'))
            lineMappings.push({ original: originalLines.slice(index, stop).join('\n'), canonical: result })
            index = stop - 1
            consumed = true
            break
          }
        }
        if (!consumed && !gem && !stackableItem && !isChronicleOfAtzoatl() && index > headerEnd && !boundary(input[index]) && end < input.length && !input[end].trim()) {
          let sectionEnd = end
          while (sectionEnd < input.length && sectionEnd - index < 32 && (!input[sectionEnd].trim() || !boundary(input[sectionEnd]))) sectionEnd++
          while (sectionEnd > end && !input[sectionEnd - 1].trim()) sectionEnd--
          if (sectionEnd > end) {
            const sectionBlock = input.slice(index, sectionEnd).join('\n')
            if (cjk.test(sectionBlock)) {
              try {
                const resolvedFlavour = translate(sectionBlock, ['flavourtext'], null, null, isLiteralFlavourEntry)
                const result = canonical(resolvedFlavour)
                if (result !== compact(sectionBlock) && !cjk.test(result)) {
                  translated.push(...result.split('\n'))
                  lineMappings.push({ original: originalLines.slice(index, sectionEnd).join('\n'), canonical: result })
                  index = sectionEnd - 1
                  consumed = true
                }
              } catch { /* 非唯一风味文本块继续按常规单段/单行解析 */ }
            }
          }
        }
        if (!consumed) {
          let resolved
          try {
            resolved = canonical(translateLine(input[index], index))
          } catch (error) {
            // 身份区之后的单条歧义或未识别词缀头只影响该行：
            // 未识别头也要划分词缀块，防止正文沿用上一条来源或降级成显式词缀。
            if (allowUnresolvedModifiers && index > headerEnd && headerEnd >= 0 && error?.code === 'LOCALIZATION_HEADER_UNRESOLVED') {
              statType = 'unresolved'
              resolved = UNRESOLVED_MODIFIER_HEADER
            } else if (allowUnresolvedModifiers && index > headerEnd && headerEnd >= 0 && error?.code === 'LOCALIZATION_AMBIGUOUS') {
              resolved = compact(input[index])
              if (error.candidates?.length) ambiguousLines.push({ text: resolved, candidates: error.candidates })
            } else {
              throw error
            }
          }
          translated.push(resolved)
          lineMappings.push({ original: originalLines[index], canonical: resolved })
        }
      }
      const separator = translated.findIndex(line => /^-{3,}$/.test(line))
      const rarity = translated.find(line => /^Rarity:/.test(line))?.slice(7).trim()
      const nameIndexes = translated.map((line, index) => ({ line, index }))
        .filter(({ line, index }) => index < separator && line && !knownLabels.has(line.match(/^([^:]+):/)?.[1]))
      let magicBaseName = null
      if (rarity === 'Magic' && nameIndexes.length === 1 && cjk.test(nameIndexes[0].line)) {
        const rawMagicLine = nameIndexes[0].line
        const resolved = resolveMagicBaseName(rawMagicLine, translated, [], selectDisambiguatedBase, identities)
        if (resolved !== rawMagicLine) {
          const hasVestigialPrefix = stripItemNameBasePrefixesWithMeta(rawMagicLine).matchedIds.includes('DivergentItem')
          let canonicalMagicLine = hasVestigialPrefix ? `Vestigial ${resolved}` : resolved
          if (itemClass === 'Maps' && resolved === 'Map') {
            const magicTierMatch = rawMagicLine.match(/[（(]\s*(?:(?:阶级|階級)\s*(\d+)|(\d+)\s*(?:阶|階)|Tier\s+(\d+))\s*[）)]\s*$/iu)
            const tierNum = magicTierMatch && (magicTierMatch[1] || magicTierMatch[2] || magicTierMatch[3])
            if (tierNum) {
              const magicBlightPrefix = /(?:菌潮灭绝|菌潮滅絕|凋落蔓延的|\bBlight-ravaged\b)/iu.test(rawMagicLine)
                ? 'Blight-ravaged '
                : (/(?:菌潮|凋落的|\bBlighted\b)/iu.test(rawMagicLine) ? 'Blighted ' : '')
              canonicalMagicLine = `${magicBlightPrefix}Map (Tier ${tierNum})`
            }
          }
          translated[nameIndexes[0].index] = canonicalMagicLine
          magicBaseName = resolved
        }
      }
      if (chart && catalog && localized && separator > 0 && nameIndexes.length > 0) {
        const chartBaseIndex = nameIndexes.at(-1).index
        const translatedChartBase = translated[chartBaseIndex]
        const isKnownChartBase = CHART_BASE_TYPES.some(base => compact(base).toLowerCase() === compact(translatedChartBase).toLowerCase())
        if (isKnownChartBase) {
          const itemLevelIndex = translated.findIndex((line, index) => index > separator && /^Item Level\s*:/i.test(line))
          const regionEnd = itemLevelIndex > separator ? itemLevelIndex : translated.length
          let matchedChartEntry = null
          for (let index = separator + 1; index < regionEnd; index++) {
            const candidate = translated[index].trim()
            if (!candidate || /^-{3,}$/.test(candidate) || candidate.includes(':')) continue
            const region = resolveChartRegion(catalog, candidate)
            if (!region) continue
            const catalogEntry = (catalog.items || []).find(entry =>
              entry?.category === 'chart' && entry?.discriminator === 'chart' &&
              compact(entry.baseType || entry.type) === region.type && compact(entry.text)
            )
            if (catalogEntry) {
              matchedChartEntry = catalogEntry
              break
            }
          }
          if (matchedChartEntry) {
            translated[chartBaseIndex] = matchedChartEntry.text
            const mappingIndex = lineMappings.findIndex(mapping => mapping.canonical === translatedChartBase)
            if (mappingIndex >= 0) {
              lineMappings[mappingIndex] = { ...lineMappings[mappingIndex], canonical: matchedChartEntry.text }
            }
          }
        }
      }
      const randomName = ['Rare', 'Magic'].includes(rarity) && nameIndexes.length > 1 ? nameIndexes[0].index : -1
      const unresolvedIndexes = translated.map((line, index) => index)
        .filter(index => cjk.test(translated[index]) && index !== randomName &&
          !(translated[index].startsWith('{') && translated[index].endsWith('}')) &&
          !/^Original Unique:\s*/.test(translated[index]))
      // 物品身份区（首个分隔线之前：类别、稀有度、名称、底材）未识别时严格阻止，避免查错物品。
      // 分隔线之后的属性区、需求区、词缀区的未识别行只影响对应条件：保留原文交给模型标记为未识别，
      // 由查价层显式提示“未加入本次查询”，而不是让整件物品无法查价（需调用方显式开启）。
      const modifierBlockLines = new Set()
      if (allowUnresolvedModifiers && separator >= 0) {
        translated.forEach((line, index) => {
          if (index > separator && index !== vaalGemBody?.nameIndex) modifierBlockLines.add(index)
        })
      }
      const unresolved = unresolvedIndexes.filter(index => !modifierBlockLines.has(index)).map(index => translated[index])
      if (unresolved.length) throw failure('LOCALIZATION_UNRESOLVED', `有 ${unresolved.length} 行中文未匹配当前汉化资源，已阻止省略条件查询：${unresolved[0].slice(0, 120)}`, unresolved)
      const unresolvedModifierLines = unresolvedIndexes.filter(index => modifierBlockLines.has(index)).map(index => translated[index])
      return {
        text: translated.join('\n'), localized, lineMappings,
        ...(magicBaseName ? { magicBaseName } : {}),
        ...(unresolvedModifierLines.length ? { unresolvedModifierLines } : {}),
        ...(ambiguousLines.length ? { ambiguousLines } : {}),
        ...(approximateMatches.size ? { approximateLines: [...approximateMatches] } : {})
      }
    }
  })

  // 五阶段可中断增量构建：
  // 0: 校验 entries + 单遍收集元信息 + 构造 displayed
  // 1: 构建小型子解析器（ClientStrings/Words/SupportGem）
  // 2: 索引 displayed 到精确/模板/英文反向表
  // 3: 分块构建近似匹配索引
  // 4: 分块构建 baseMatchers 并返回最终词典对象
  let phase = 0
  let rawCursor = 0
  let displayedCursor = 0
  let baseIterator = null
  let baseMatchersCursor = 0

  const supplementMissingDuplicateCsdStats = () => {
    if (supplementedDuplicateCsdStats) return
    supplementedDuplicateCsdStats = true
    if (!seenStatTables.size) return
    for (const group of OFFICIAL_DUPLICATE_CSD_STAT_GROUPS) {
      if (!seenStatTables.has(group.tableBasename) || seenStatGroupKeys.has(group.key)) continue
      for (const entry of group.entries) processRawEntry(entry)
    }
  }

  const finalizeMetadata = () => {
    stripFixedValue = createFixedValueAnnotationStripper([...fixedValueAnnotationLabelSet])
    structure = createItemStructureResolver(clientStringTextEntries, {
      visibleText,
      translate: (...args) => translate(...args),
      failure,
      simplify: fastSimplify
    })
    uniqueName = createUniqueNameResolver(uniqueNameEntries)
    supportGem = createSupportGemResolver(supportGemEntries, { stripFixedValue })
    visceraNames = visceraNameTemplates(clientStringTextEntries)
    itemNamePrefixes = itemNamePrefixTemplates(clientStringTextEntries)
    divergentPrefixes = [...divergentPrefixSet]
    clusterSmallPassivePrefixes = [...clusterSmallPassivePrefixSet]
    eldritchPresencePrefixes.sort((left, right) => right.prefix.length - left.prefix.length)
  }

  const finalizeDictionary = () => {
    if (builtDictionary) return builtDictionary
    if (!baseMatchers) {
      baseMatchers = []
      for (const [alias, values] of bases) {
        baseMatchers.push({ needle: normalizeIdentity(alias), values })
      }
    }
    builtDictionary = buildDictionaryObject()
    return builtDictionary
  }

  const step = (maxItems = 2500) => {
    if (builtDictionary) return { done: true, dictionary: builtDictionary }
    const limit = Number.isFinite(maxItems) && maxItems > 0 ? Math.trunc(maxItems) : 2500

    if (phase === 0) {
      const end = Math.min(sourceEntries.length, rawCursor + limit)
      for (; rawCursor < end; rawCursor += 1) {
        processRawEntry(sourceEntries[rawCursor])
      }
      if (rawCursor >= sourceEntries.length) {
        supplementMissingDuplicateCsdStats()
        phase = 1
      }
      return { done: false, phase: 'validate', processed: rawCursor, total: sourceEntries.length }
    }

    if (phase === 1) {
      finalizeMetadata()
      phase = 2
      return { done: false, phase: 'metadata', processed: 1, total: 1 }
    }

    if (phase === 2) {
      const end = Math.min(displayed.length, displayedCursor + limit)
      for (; displayedCursor < end; displayedCursor += 1) {
        processDisplayedEntry(displayed[displayedCursor])
      }
      if (displayedCursor >= displayed.length) {
        approxBuilder = createApproximateStatIndexBuilder({
          entries: primaryItemStatEntries,
          simplify: fastSimplify,
          template,
          isItemStat: isPrimaryItemStatEntry
        })
        phase = 3
      }
      return { done: false, phase: 'index', processed: displayedCursor, total: displayed.length }
    }

    if (phase === 3) {
      const res = approxBuilder.step(limit)
      if (res.done) {
        approximateIndex = res.index
        baseMatchers = []
        baseIterator = bases.entries()
        baseMatchersCursor = 0
        phase = 4
      }
      return { done: false, phase: 'approximate', processed: res.processed ?? primaryItemStatEntries.length, total: primaryItemStatEntries.length }
    }

    if (phase === 4) {
      let processedInStep = 0
      while (processedInStep < limit) {
        const next = baseIterator.next()
        if (next.done) {
          phase = 5
          return { done: true, dictionary: finalizeDictionary() }
        }
        const [alias, values] = next.value
        baseMatchers.push({ needle: normalizeIdentity(alias), values })
        baseMatchersCursor += 1
        processedInStep += 1
      }
      return { done: false, phase: 'baseMatchers', processed: baseMatchersCursor, total: bases.size }
    }

    return { done: true, dictionary: finalizeDictionary() }
  }

  const finish = () => {
    if (builtDictionary) return builtDictionary
    if (phase === 0) {
      for (; rawCursor < sourceEntries.length; rawCursor += 1) {
        processRawEntry(sourceEntries[rawCursor])
      }
      supplementMissingDuplicateCsdStats()
      phase = 1
    }
    if (phase === 1) {
      finalizeMetadata()
      phase = 2
    }
    if (phase === 2) {
      for (; displayedCursor < displayed.length; displayedCursor += 1) {
        processDisplayedEntry(displayed[displayedCursor])
      }
      approxBuilder = createApproximateStatIndexBuilder({
        entries: primaryItemStatEntries,
        simplify: fastSimplify,
        template,
        isItemStat: isPrimaryItemStatEntry
      })
      phase = 3
    }
    if (phase === 3) {
      approximateIndex = approxBuilder.finish()
      phase = 4
    }
    if (phase === 4) {
      if (!baseMatchers) {
        baseMatchers = []
        baseIterator = bases.entries()
      }
      if (baseIterator) {
        let next
        while (!(next = baseIterator.next()).done) {
          const [alias, values] = next.value
          baseMatchers.push({ needle: normalizeIdentity(alias), values })
        }
      }
      phase = 5
    }
    return finalizeDictionary()
  }

  return { step, finish }
}

export function createLocalizationDictionary(entries = []) {
  return createLocalizationDictionaryBuilder(entries).finish()
}

export const createLocalizationTextResolver = createLocalizationDictionary

export function localizationStructureAliases(dictionary = null) {
  const aliases = new Map([...labels, ...rarities, ...categories, ...states])
  if (dictionary) for (const canonical of new Set(aliases.values())) {
    for (const alias of dictionary.aliasesFor(canonical)) aliases.set(alias, canonical)
  }
  return Object.fromEntries(aliases)
}
