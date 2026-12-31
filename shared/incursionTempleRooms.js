// 阿佐亚特编年史（Chronicle of Atzoatl）全量官方房间规则表与解析工具。
// 纯数据 + 纯规则逻辑，无 Node 宿主依赖，100% 打包进 analysisRules 支持云端零重启热更。
// 房间数据基于 PoE 3.30 官方 GGPK IncursionRooms.dat（EN / CN / TW）与官方交易目录 pseudo_temple_* 精确对齐。

const compact = (value) => {
  const str = String(value || '')
  if (!str) return ''
  const cleaned = /[\u200b-\u200d\ufeff]/.test(str) ? str.replace(/[\u200b-\u200d\ufeff]/gu, '') : str
  const trimmed = cleaned.trim()
  if (!trimmed) return ''
  return /[\r\n\t\v\f\u00a0\u3000]| {2,}/.test(trimmed) ? trimmed.replace(/\s+/g, ' ').trim() : trimmed
}

const normalizeKey = (value) => compact(value).normalize('NFKC').toLocaleLowerCase('en-US')

const CHRONICLE_ITEM_NAMES = new Set([
  'chronicle of atzoatl',
  '阿佐亚特编年史',
  '阿兹瓦特编年史',
  '阿茲瓦特史記',
  '阿兹瓦特史记'
])

export function isChronicleOfAtzoatlName(value) {
  return CHRONICLE_ITEM_NAMES.has(normalizeKey(value))
}

const OPEN_ROOM_HEADER_RE = /^(?:Open\s+Rooms|开启的房间|开启房间|開啟的房間|開啟房間)\s*[:：]\s*$/iu
const OBSTRUCTED_ROOM_HEADER_RE = /^(?:Obstructed\s+Rooms|堵塞的房间|堵塞房间|阻挡的房间|阻挡房间|受阻的房間|受阻的房间|無法進入的房間|无法进入的房间)\s*[:：]\s*$/iu

export function parseIncursionRoomSectionHeader(line) {
  const text = compact(line).replace(/^##\s+/, '')
  if (!text) return null
  if (OPEN_ROOM_HEADER_RE.test(text)) return 'open'
  if (OBSTRUCTED_ROOM_HEADER_RE.test(text)) return 'obstructed'
  return null
}

// PoE 官方阿佐亚特编年史底部使用说明（EN / CN / TW 及两行完整块），仅收录官方完整原句。
export const INCURSION_TEMPLE_USAGE_DESCRIPTIONS = Object.freeze([
  'Right click this item to view the Temple of Atzoatl.',
  'Right-click this item to view the Temple of Atzoatl.',
  'Can be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.',
  'Right click this item to view the Temple of Atzoatl.\nCan be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.',
  'Right-click this item to view the Temple of Atzoatl.\nCan be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.',
  '右键单击此项可查看阿佐亚特神庙。',
  '右键点击该物品可以查看阿佐亚特神庙。',
  '右键点击此物品可以查看阿佐亚特神庙。',
  '可以在私人地图装置中使用，在当天开启一扇通向阿佐亚特神庙的传送门。',
  '可在私人地图装置中使用，以开启前往现今阿佐亚特神庙的传送门。',
  '右键单击此项可查看阿佐亚特神庙。\n可以在私人地图装置中使用，在当天开启一扇通向阿佐亚特神庙的传送门。',
  '右键点击该物品可以查看阿佐亚特神庙。\n可在私人地图装置中使用，以开启前往现今阿佐亚特神庙的传送门。',
  '右鍵點擊此物品來檢視阿茲瓦特神廟。',
  '右键点击此物品来检视阿兹瓦特神庙。',
  '可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。',
  '可以使用于个人地图装置以开启前往现今阿兹瓦特神庙的传送门。',
  '右鍵點擊此物品來檢視阿茲瓦特神廟。\n可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。',
  '右键点击此物品来检视阿兹瓦特神庙。\n可以使用于个人地图装置以开启前往现今阿兹瓦特神庙的传送门。',
  '在您的藏身处里把它交给丹宁，开启传送门前往阿佐亚特神庙。'
])

const INCURSION_TEMPLE_USAGE_SET = new Set(INCURSION_TEMPLE_USAGE_DESCRIPTIONS.map(compact))

export function isIncursionTempleUsageDescription(value) {
  const text = compact(value)
  return Boolean(text && INCURSION_TEMPLE_USAGE_SET.has(text))
}

// 查价自动预选的高价值 3 阶神庙房间（双瓦装备/双瓦宝石/传奇升级/地图双瓦/女王房）。
export const HIGH_VALUE_TEMPLE_ROOM_STAT_IDS = Object.freeze(new Set([
  'pseudo.pseudo_temple_corruption_room_3',
  'pseudo.pseudo_temple_gem_room_3',
  'pseudo.pseudo_temple_sacrifice_room_3',
  'pseudo.pseudo_temple_cartography_room_3',
  'pseudo.pseudo_temple_queens_chambers_3'
]))

// 全量 87 间阿佐亚特神庙房间（86 间可交易 pseudo_temple_* 房间 + 1 间 Entrance 入口房）。
// 同步覆盖 3.30 改名房间与官方交易目录历史/双服译名差异（如异象/分裂研究实验室、皇家/妖塔熔炉、
// 宏伟/妖塔反应堆、创世/创生摇篮/皇家会议厅/领主大厅/阿兹里的王座、强能神殿/神龛、多里亚尼学会等）。
export const INCURSION_TEMPLE_ROOMS = Object.freeze([
  // 0 阶（顶峰、入口、10 间基础空白房）
  { id: 'pseudo.pseudo_temple_apex', tier: 0, en: 'Apex of Atzoatl', cn: '阿佐亚特之巅', tw: '阿茲瓦特之巔' },
  { id: null, tier: 0, en: 'Entrance', cn: '入口', tw: '入室' },
  { id: 'pseudo.pseudo_temple_antechamber', tier: 0, en: 'Antechamber', cn: '接待厅', tw: '神殿前院' },
  { id: 'pseudo.pseudo_temple_banquet_hall', tier: 0, en: 'Banquet Hall', cn: '宴会厅', tw: '神殿宴會場' },
  { id: 'pseudo.pseudo_temple_cellar', tier: 0, en: 'Cellar', cn: '地窖', tw: '神殿地窖' },
  { id: 'pseudo.pseudo_temple_chasm_room', tier: 0, en: 'Chasm', cn: '裂口', tw: '神殿裂口' },
  { id: 'pseudo.pseudo_temple_cloister', tier: 0, en: 'Cloister', cn: '隐居回廊', tw: '神殿廟' },
  { id: 'pseudo.pseudo_temple_halls', tier: 0, en: 'Halls', cn: '大厅', tw: '神殿殿堂' },
  { id: 'pseudo.pseudo_temple_passageways', tier: 0, en: 'Passageways', cn: '通路', tw: '神殿通道' },
  { id: 'pseudo.pseudo_temple_the_pits', tier: 0, en: 'Pits', cn: '深坑', tw: '神殿舊窖' },
  { id: 'pseudo.pseudo_temple_tombs', tier: 0, en: 'Tombs', cn: '墓穴', tw: '神殿陵寢' },
  { id: 'pseudo.pseudo_temple_tunnels', tier: 0, en: 'Tunnels', cn: '隧道', tw: '神殿地道' },

  // 25 条可升级房间链 × 3 阶 = 75 间
  // 1. Armour Room（护甲）
  { id: 'pseudo.pseudo_temple_armour_room_1', tier: 1, en: "Armourer's Workshop", cn: '护甲锻造师的工坊', tw: '裝甲磨坊', cnAliases: ['铸甲师工坊'] },
  { id: 'pseudo.pseudo_temple_armour_room_2', tier: 2, en: 'Armoury', cn: '装备库', tw: '軍械庫' },
  { id: 'pseudo.pseudo_temple_armour_room_3', tier: 3, en: 'Chamber of Iron', cn: '钢铁之殿', tw: '鋼鍛之室' },

  // 2. Boss Fire（火焰）
  { id: 'pseudo.pseudo_temple_boss_fire_1', tier: 1, en: 'Flame Workshop', cn: '火焰工坊', tw: '獄炎磨坊' },
  { id: 'pseudo.pseudo_temple_boss_fire_2', tier: 2, en: 'Royal Forge', cn: '皇家熔炉', tw: '皇家熔爐', enAliases: ['Omnitect Forge'], cnAliases: ['妖塔熔炉'] },
  { id: 'pseudo.pseudo_temple_boss_fire_3', tier: 3, en: 'Crucible of Flame', cn: '烈焰坩埚', tw: '烈焰熔爐' },

  // 3. Boss Lightning（闪电）
  { id: 'pseudo.pseudo_temple_boss_lightning_1', tier: 1, en: 'Lightning Workshop', cn: '雷霆工坊', tw: '風雷磨坊', cnAliases: ['闪电工坊'] },
  { id: 'pseudo.pseudo_temple_boss_lightning_2', tier: 2, en: 'Grand Reactor', cn: '宏伟反应堆', tw: '宏偉反應爐', enAliases: ['Omnitect Reactor Plant'], cnAliases: ['妖塔反应堆'] },
  { id: 'pseudo.pseudo_temple_boss_lightning_3', tier: 3, en: 'Conduit of Lightning', cn: '闪电通道', tw: '雷霆導管', cnAliases: ['闪电环廊'] },

  // 4. Boss Minions（召唤生物）
  { id: 'pseudo.pseudo_temple_boss_minions_1', tier: 1, en: 'Hatchery', cn: '孵化场', tw: '孵化室' },
  { id: 'pseudo.pseudo_temple_boss_minions_2', tier: 2, en: 'Automaton Lab', cn: '神兵实验室', tw: '自運研究所' },
  { id: 'pseudo.pseudo_temple_boss_minions_3', tier: 3, en: 'Hybridisation Chamber', cn: '混化之间', tw: '異種之域' },

  // 5. Breach Room（裂隙）
  { id: 'pseudo.pseudo_temple_breach_room_1', tier: 1, en: 'Anomaly Research Lab', cn: '异象研究实验室', tw: '異常研究所', enAliases: ['Splinter Research Lab'], cnAliases: ['分裂研究实验室'] },
  { id: 'pseudo.pseudo_temple_breach_room_2', tier: 2, en: 'Breach Containment Chamber', cn: '裂隙之间', tw: '裂痕異域室' },
  { id: 'pseudo.pseudo_temple_breach_room_3', tier: 3, en: 'House of the Others', cn: '旁者之屋', tw: '異者居所' },

  // 6. Breeding Room（怪群）
  { id: 'pseudo.pseudo_temple_breeding_room_1', tier: 1, en: 'Guardhouse', cn: '护卫间', tw: '衛兵房' },
  { id: 'pseudo.pseudo_temple_breeding_room_2', tier: 2, en: 'Barracks', cn: '军营', tw: '軍隊憩所' },
  { id: 'pseudo.pseudo_temple_breeding_room_3', tier: 3, en: 'Hall of War', cn: '战争大厅', tw: '戰爭聖殿' },

  // 7. Cartography Room（地图）
  { id: 'pseudo.pseudo_temple_cartography_room_1', tier: 1, en: "Surveyor's Study", cn: '勘查员的学习室', tw: '研究書房' },
  { id: 'pseudo.pseudo_temple_cartography_room_2', tier: 2, en: 'Office of Cartography', cn: '绘图室', tw: '製圖研製室' },
  { id: 'pseudo.pseudo_temple_cartography_room_3', tier: 3, en: 'Atlas of Worlds', cn: '异界图鉴', tw: '異界輿圖' },

  // 8. Chests（储藏）
  { id: 'pseudo.pseudo_temple_chests_1', tier: 1, en: 'Storage Room', cn: '储藏屋', tw: '儲物室' },
  { id: 'pseudo.pseudo_temple_chests_2', tier: 2, en: 'Warehouses', cn: '仓库', tw: '倉庫間' },
  { id: 'pseudo.pseudo_temple_chests_3', tier: 3, en: 'Museum of Artefacts', cn: '神器博物馆', tw: '文物展館' },

  // 9. Corruption Room（腐化）
  { id: 'pseudo.pseudo_temple_corruption_room_1', tier: 1, en: 'Corruption Chamber', cn: '腐化之间', tw: '腐敗之室' },
  { id: 'pseudo.pseudo_temple_corruption_room_2', tier: 2, en: 'Catalyst of Corruption', cn: '腐化演变室', tw: '腐敗孳生室' },
  { id: 'pseudo.pseudo_temple_corruption_room_3', tier: 3, en: 'Locus of Corruption', cn: '腐化蝗群', tw: '腐敗之地' },

  // 10. Currency Vault（通货）
  { id: 'pseudo.pseudo_temple_currency_vault_1', tier: 1, en: 'Vault', cn: '宝库', tw: '藏寶庫' },
  { id: 'pseudo.pseudo_temple_currency_vault_2', tier: 2, en: 'Treasury', cn: '藏宝室', tw: '祕寶庫' },
  { id: 'pseudo.pseudo_temple_currency_vault_3', tier: 3, en: 'Wealth of the Vaal', cn: '瓦尔之宝', tw: '瓦爾聚寶庫' },

  // 11. Empowering Room（强能）
  { id: 'pseudo.pseudo_temple_empowering_room_1', tier: 1, en: 'Shrine of Empowerment', cn: '强能神殿', tw: '恩賜神殿', cnAliases: ['强能神龛'] },
  { id: 'pseudo.pseudo_temple_empowering_room_2', tier: 2, en: 'Sanctum of Unity', cn: '团结圣殿', tw: '統領聖殿' },
  { id: 'pseudo.pseudo_temple_empowering_room_3', tier: 3, en: 'Temple Nexus', cn: '神庙枢纽', tw: '死神靈殿' },

  // 12. Explosives Room（爆炸）
  { id: 'pseudo.pseudo_temple_explosives_room_1', tier: 1, en: 'Explosives Room', cn: '爆炸物制造间', tw: '彈藥庫' },
  { id: 'pseudo.pseudo_temple_explosives_room_2', tier: 2, en: 'Demolition Lab', cn: '毁灭实验室', tw: '拆除庫' },
  { id: 'pseudo.pseudo_temple_explosives_room_3', tier: 3, en: 'Shrine of Unmaking', cn: '解构神殿', tw: '毀滅神殿' },

  // 13. Gem Room（宝石）
  { id: 'pseudo.pseudo_temple_gem_room_1', tier: 1, en: "Gemcutter's Workshop", cn: '宝石匠的工坊', tw: '刻石磨坊' },
  { id: 'pseudo.pseudo_temple_gem_room_2', tier: 2, en: 'Department of Thaumaturgy', cn: '奇术科', tw: '魔法部' },
  { id: 'pseudo.pseudo_temple_gem_room_3', tier: 3, en: "Doryani's Institute", cn: '多里亚尼学会', tw: '多里亞尼之院', cnAliases: ['多里亚尼多里亚尼学会'] },

  // 14. Healing Room（生命/再生）
  { id: 'pseudo.pseudo_temple_healing_room_1', tier: 1, en: 'Pools of Restoration', cn: '恢复之池', tw: '治癒之泉' },
  { id: 'pseudo.pseudo_temple_healing_room_2', tier: 2, en: 'Sanctum of Vitality', cn: '活力圣殿', tw: '活力聖殿' },
  { id: 'pseudo.pseudo_temple_healing_room_3', tier: 3, en: 'Sanctum of Immortality', cn: '不朽圣殿', tw: '不朽聖殿' },

  // 15. Legion（军团）
  { id: 'pseudo.pseudo_temple_legion_1', tier: 1, en: 'Hall of Mettle', cn: '勇毅大厅', tw: '勇氣之殿' },
  { id: 'pseudo.pseudo_temple_legion_2', tier: 2, en: 'Hall of Heroes', cn: '英雄大厅', tw: '英雄之殿' },
  { id: 'pseudo.pseudo_temple_legion_3', tier: 3, en: 'Hall of Legends', cn: '传奇大厅', tw: '神話之殿' },

  // 16. Poison Room（毒素）
  { id: 'pseudo.pseudo_temple_poison_room_1', tier: 1, en: 'Poison Garden', cn: '烈毒花园', tw: '監獄花園' },
  { id: 'pseudo.pseudo_temple_poison_room_2', tier: 2, en: 'Cultivar Chamber', cn: '变种植园', tw: '培育秘室' },
  { id: 'pseudo.pseudo_temple_poison_room_3', tier: 3, en: 'Toxic Grove', cn: '毒林', tw: '劇毒果園' },

  // 17. Queens Chambers（创世摇篮 / 阿兹里女王房）
  { id: 'pseudo.pseudo_temple_queens_chambers_1', tier: 1, en: 'Cradle of Creation', cn: '创世摇篮', tw: '創造之搖籃', enAliases: ['Royal Meeting Room'], cnAliases: ['创生摇篮', '皇家会议厅'], twAliases: ['皇家會議廳'] },
  { id: 'pseudo.pseudo_temple_queens_chambers_2', tier: 2, en: 'Cradle of Creation', cn: '创世摇篮', tw: '創造之搖籃', enAliases: ['Hall of Lords'], cnAliases: ['创生摇篮', '领主大厅'], twAliases: ['領主大廳'] },
  { id: 'pseudo.pseudo_temple_queens_chambers_3', tier: 3, en: 'Cradle of Creation', cn: '创世摇篮', tw: '創造之搖籃', enAliases: ['Throne of Atziri'], cnAliases: ['创生摇篮', '阿兹里的王座'], twAliases: ['阿茲里王座', '阿茲里的王座'] },

  // 18. Sacrifice Room（献祭）
  { id: 'pseudo.pseudo_temple_sacrifice_room_1', tier: 1, en: 'Sacrificial Chamber', cn: '祭仪之厅', tw: '獻祭之室' },
  { id: 'pseudo.pseudo_temple_sacrifice_room_2', tier: 2, en: 'Hall of Offerings', cn: '祭品大厅', tw: '獻祭殿堂' },
  { id: 'pseudo.pseudo_temple_sacrifice_room_3', tier: 3, en: 'Apex of Ascension', cn: '晋升之巅', tw: '祭祀之巔' },

  // 19. Storm Room（风暴）
  { id: 'pseudo.pseudo_temple_storm_room_1', tier: 1, en: 'Tempest Generator', cn: '风雷之间', tw: '暴雷發電室' },
  { id: 'pseudo.pseudo_temple_storm_room_2', tier: 2, en: 'Hurricane Engine', cn: '飓风引擎', tw: '颶風引擎室' },
  { id: 'pseudo.pseudo_temple_storm_room_3', tier: 3, en: 'Storm of Corruption', cn: '腐化风暴', tw: '腐敗風暴' },

  // 20. Strongbox（保险箱）
  { id: 'pseudo.pseudo_temple_strongbox_1', tier: 1, en: 'Strongbox Chamber', cn: '密箱储藏室', tw: '保險箱之殿' },
  { id: 'pseudo.pseudo_temple_strongbox_2', tier: 2, en: 'Hall of Locks', cn: '沉锁大厅', tw: '千鎖殿堂' },
  { id: 'pseudo.pseudo_temple_strongbox_3', tier: 3, en: 'Court of Sealed Death', cn: '封印死亡之廷', tw: '封亡院庭' },

  // 21. Torment（苦痛）
  { id: 'pseudo.pseudo_temple_torment_1', tier: 1, en: 'Torment Cells', cn: '折磨牢狱', tw: '磨難牢房' },
  { id: 'pseudo.pseudo_temple_torment_2', tier: 2, en: 'Torture Cages', cn: '酷刑牢笼', tw: '拷刑大牢' },
  { id: 'pseudo.pseudo_temple_torment_3', tier: 3, en: "Sadist's Den", cn: '残虐者之穴', tw: '虐狂之巢' },

  // 22. Trap Room（陷阱）
  { id: 'pseudo.pseudo_temple_trap_room_1', tier: 1, en: 'Trap Workshop', cn: '陷阱工坊', tw: '陷阱磨坊' },
  { id: 'pseudo.pseudo_temple_trap_room_2', tier: 2, en: 'Temple Defense Workshop', cn: '神庙防御工坊', tw: '神殿禦防室' },
  { id: 'pseudo.pseudo_temple_trap_room_3', tier: 3, en: 'Defense Research Lab', cn: '防御研究实验室', tw: '禦防研究所' },

  // 23. Trinket Room（饰品/珠宝）
  { id: 'pseudo.pseudo_temple_trinket_room_1', tier: 1, en: "Jeweller's Workshop", cn: '珠宝匠的工坊', tw: '寶匠磨坊' },
  { id: 'pseudo.pseudo_temple_trinket_room_2', tier: 2, en: 'Jewellery Forge', cn: '珠宝熔炉', tw: '珠寶冶煉室' },
  { id: 'pseudo.pseudo_temple_trinket_room_3', tier: 3, en: 'Glittering Halls', cn: '闪光大厅', tw: '閃耀聖殿' },

  // 24. Weapon Room（武器）
  { id: 'pseudo.pseudo_temple_weapon_room_1', tier: 1, en: 'Sparring Room', cn: '练兵房', tw: '格鬥場' },
  { id: 'pseudo.pseudo_temple_weapon_room_2', tier: 2, en: 'Arena of Valour', cn: '勇猛角斗场', tw: '傳說對決' },
  { id: 'pseudo.pseudo_temple_weapon_room_3', tier: 3, en: 'Hall of Champions', cn: '勇士大厅', tw: '冠軍聖殿' },

  // 25. Workshop（工坊/物品数量）
  { id: 'pseudo.pseudo_temple_workshop_1', tier: 1, en: 'Workshop', cn: '工坊', tw: '工作坊' },
  { id: 'pseudo.pseudo_temple_workshop_2', tier: 2, en: 'Engineering Department', cn: '工程科', tw: '工程部' },
  { id: 'pseudo.pseudo_temple_workshop_3', tier: 3, en: 'Factory', cn: '工厂', tw: '瓦爾工廠' }
].map((entry) => Object.freeze({
  ...entry,
  enAliases: Object.freeze(entry.enAliases || []),
  cnAliases: Object.freeze(entry.cnAliases || []),
  twAliases: Object.freeze(entry.twAliases || [])
})))

const ROOM_BY_NAME_AND_TIER = new Map()
const ROOMS_BY_NAME = new Map()

for (const room of INCURSION_TEMPLE_ROOMS) {
  const names = [room.en, room.cn, room.tw, ...room.enAliases, ...room.cnAliases, ...room.twAliases]
  for (const name of names) {
    const key = normalizeKey(name)
    if (!key) continue
    ROOM_BY_NAME_AND_TIER.set(`${key}\0${room.tier}`, room)
    if (!ROOMS_BY_NAME.has(key)) ROOMS_BY_NAME.set(key, [])
    const bucket = ROOMS_BY_NAME.get(key)
    if (!bucket.includes(room)) bucket.push(room)
  }
}

// 匹配官方房间行尾部的等阶标注：
// EN: (Tier 3) / (Tier: 3)
// CN: (等阶:3) / (等阶：3) / （3 阶）
// TW: (階級 3) / (階級：3) / （階級 3）
const ROOM_TIER_SUFFIX_RE = /\s*[（(]\s*(?:(?:Tier|等[阶階]|[阶階][级級]|[阶階][层層])\s*[:：]?\s*([123])|([123])\s*[阶階])\s*[）)]\s*$/iu

export function splitIncursionRoomLine(rawLine) {
  const text = compact(rawLine).replace(/^##\s+/, '')
  if (!text) return null
  const tierMatch = text.match(ROOM_TIER_SUFFIX_RE)
  if (tierMatch) {
    const rawName = compact(text.slice(0, tierMatch.index))
    const tier = Number(tierMatch[1] || tierMatch[2])
    if (!rawName || ![1, 2, 3].includes(tier)) return null
    return { text, rawName, tier }
  }
  return { text, rawName: text, tier: 0 }
}

export function resolveIncursionRoom(rawName, tier = 0, { simplify = null } = {}) {
  const name = compact(rawName)
  if (!name) return null
  const effectiveTier = [0, 1, 2, 3].includes(Number(tier)) ? Number(tier) : 0
  const candidates = [normalizeKey(name)]
  if (typeof simplify === 'function' && /[\u3400-\u9fff]/u.test(name)) {
    const simplified = normalizeKey(simplify(name))
    if (simplified && !candidates.includes(simplified)) candidates.push(simplified)
  }
  for (const key of candidates) {
    const exact = ROOM_BY_NAME_AND_TIER.get(`${key}\0${effectiveTier}`)
    if (exact) return exact
  }
  return null
}

export function formatCanonicalIncursionRoomLine(roomNameEn, tier = 0) {
  const name = compact(roomNameEn)
  if (!name) return ''
  return [1, 2, 3].includes(Number(tier)) ? `${name} (Tier ${Number(tier)})` : name
}

export function parseIncursionRoomLine(rawLine, { simplify = null } = {}) {
  const split = splitIncursionRoomLine(rawLine)
  if (!split) return null
  const room = resolveIncursionRoom(split.rawName, split.tier, { simplify })
  return {
    ...split,
    room,
    canonicalEn: room ? formatCanonicalIncursionRoomLine(room.en, room.tier) : ''
  }
}
