// 官方五军徽印（Timeless Emblem）与永恒珠宝（Timeless Jewel）词缀及说明行规则。
// 仅覆盖 PoE 官方英文 / 官繁 / 国服简中词条文本，绝不为第三方改字补丁做别名兜底。

const compact = (value) => {
  const str = String(value || '')
  if (!str) return ''
  const cleaned = /[\u200b-\u200d\ufeff]/.test(str) ? str.replace(/[\u200b-\u200d\ufeff]/gu, '') : str
  const trimmed = cleaned.trim()
  if (!trimmed) return ''
  return /[\r\n\t\v\f\u00a0\u3000]| {2,}/.test(trimmed) ? trimmed.replace(/\s+/g, ' ').trim() : trimmed
}

// PoE 3.29+ 运行时会在可于舆图定位的地图碎片/宝库钥匙使用说明末尾动态拼接该提示句，
// 且部分官繁 ClientStrings 残留 <<xbox_button_a>> 占位符而非“右鍵點擊”，
// 3.30 部分碎片（如 Cursed Poppet / Mercenary Warrant）还存在“查看輿圖時，右鍵點擊此物品即可定位其位置。”等官方措辞变体。
const ATLAS_PINPOINT_SUFFIX_RE = /\s*(?:While viewing your Atlas,\s*(?:Right-click|<<[^<>]+>>)\s*this item to pinpoint its location\.?|在[檢检][視视]你的[輿舆][圖图][時时][，,]\s*(?:右[鍵键][點点][擊击]|<<[^<>]+>>)此物品以定位其所在[。.]?|查看[輿舆][圖图][時时][，,]\s*(?:右[鍵键][點点][擊击]|<<[^<>]+>>)此物品(?:即可定位其位置|以[標标][記记]其位置)[。.]?|(?:在)?查看[異异]界[圖图][鑒鉴][時时][，,]\s*(?:右[鍵键][點点][擊击]|<<[^<>]+>>)[該该此]物品(?:可精[確确]定位其所在|可定位其位置)[。.]?)\s*$/iu

// PoE CurrencyItems.dat 中未导出进 clientstrings 的官方地图碎片（Map Fragments）底部使用说明原句（EN / 官繁 / 国服简中）。
// 仅收录官方原版完整说明句，供 usageDescriptions 与 parser 精确整句过滤，绝不做宽泛子串匹配以免误伤真实词缀。
export const KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTIONS = Object.freeze([
  // 通用地图碎片（含 CurrencyItems.dat 国服“可在私人地图装置中使用。”变体）
  'Can be used in a personal Map Device.',
  '可以透過個人的地圖裝置來使用此物品。',
  '可以在私人地图装置中使用。',
  '可在私人地图装置中使用。',

  // 五军徽印（Timeless * Emblem）
  'Place two or more different Emblems in a Map Device to access the Domain of Timeless Conflict. Can only be used once.',
  '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。',
  '放置两个以上不同的徽印在地图装置中，可以前往永恒争斗之域。仅可被使用一次。',
  '将两种或两种以上的不同印记放进地图装置，进入永战之域。只能使用一次。',

  // 幻像異界 / 梦魇拟像（Simulacrum）
  'Open a Delirium portal by using this item in a personal Map Device. Can only be used once.',
  '在個人地圖裝置使用此物品開啟譫妄異域時空之門。僅可被使用一次。',
  '在私人地图装置中使用，开启一个惊悸迷雾时空之门。只能使用一次。',

  // 釋界之令 / 贤主敕令（The Maven's Writ）
  'Open a portal to Absence of Mercy and Empathy by using this item in a personal Map Device. Can only be used once.',
  '在個人地圖裝置使用此物品開啟前往無悲憫與同情之地的時空之門。僅可被使用一次。',
  '在私人地图装置中使用，开启一个通向断情绝境的传送门。只能使用一次。',

  // 神聖之花 / 神圣之花（Sacred Blossom）
  'Open a portal to the Sacred Grove by using this item in a personal Map Device. Can only be used once.',
  '透過個人的地圖裝置來使用此道具前往聖殿密園。僅可被使用一次。',
  '在私人地图装置中使用，开启一个通向古灵庄园的时空之门。只能使用一次。',

  // 謁見國王 / 谒王之约（An Audience With The King）
  'Open a portal to the Crux of Nothingness by using this item in a personal Map Device. Can only be used once.',
  '透過個人的地圖裝置來使用此道具前往無量困境。僅可被使用一次。',
  '在私人地图装置中使用该物品，开启通向虚无症结的时空之门。只能使用一次。',

  // 密教獎章 / 辛迪加徽章（Syndicate Medallion）
  "Open a portal to the Mastermind's Lair by using this item in a personal Map Device. Can only be used once.",
  '在個人地圖裝置使用此物品可開啟策劃者藏身處的傳送門。僅可被使用一次。',
  '在私人地图装置中使用该物品，开启通向主脑之巢的时空之门。只能使用一次。',

  // 巢裔主腦腺體 / 虫脑腺体（Hivebrain Gland）
  'Open a portal to the Hive Colony by using this item in a personal Map Device. Can only be used once.',
  '在個人地圖裝置使用此物品以開啟前往巢裔群集的時空之門。僅可被使用一次。',
  '在私人地图装置中使用，开启一个通向裂隙巢穴群落的时空之门。只能使用一次。',

  // 漆黑巨靈之幣 / 漆黑巴雅（The Black Barya）
  'Open a portal into the Black Barya by using this item in a personal Map Device. Can only be used once.',
  '在個人地圖裝置使用此物品以開啟前往漆黑巨靈的時空之門。僅可被使用一次。',
  '在私人地图装置中使用，开启一个通向漆黑巴雅的时空之门。只能使用一次。',

  // 詛咒魔偶 / 诅咒宝宝（Cursed Poppet）
  'Open a portal to Tenebria by using this item in a personal Map Device. Can only be used once.',
  '在個人地圖裝置使用此物品以開啟通往特內布里亞的傳送門。只能使用一次。',
  '在私人地图装置中使用，开启一个通往漆黑之地的传送门。只能使用一次。',

  // T17 终极首领碎片（Uber Boss Fragments）
  "Use four of these in a personal Map Device to open Portals to The Shaper's Realm. Can only be used once.",
  '透過個人地圖裝置來使用四個此道具以開啟通往塑者之界的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往创世之境的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Eye of the Storm. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往暴風之眼的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往风暴之眼的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Cortex. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往深沉記憶的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往脑层的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Absence of Mercy and Empathy. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往無悲憫與同情之地的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往断情绝境的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Absence of Symmetry and Harmony. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往扭曲不諧之地的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往无和亦无谐的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Absence of Patience and Wisdom. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往躁動失智之地的傳送門。僅可被使用一次。',
  '在地图装置中使用 4 个碎片，可以打开通往无耐亦无智的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Moment of Trauma. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往創傷時刻的時空之門。僅可使用一次。',
  '在个人地图装置中使用 4 个碎片，可以打开通往创伤之时的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Moment of Reverence. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往敬畏時刻的時空之門。僅可使用一次。',
  '在个人地图装置中使用 4 个碎片，可以打开通往敬仰之时的时空之门。仅能使用一次。',
  'Use four of these in a personal Map Device to open Portals to The Moment of Loneliness. Can only be used once.',
  '透過個人地圖裝置來使用四個此道具以開啟通往孤獨時刻的時空之門。僅可使用一次。',
  '在个人地图装置中使用 4 个碎片，可以打开通往孤寂之时的时空之门。仅能使用一次。',

  // T17 终极首领碎片（Uber Boss Fragments）两行固定头目区域等级与全力解放说明（EN / 官繁 / 国服简中）
  // 严格按 PoE 3.30 官方原版文本收录（含官繁 Blazing「躁動失智之地之地」与 Lonely「在此敬畏時刻中」官方原文措辞）。
  "The Shaper's Realm is level 85",
  "The Shaper's full power is unleashed in The Shaper's Realm",
  "The Shaper's and The Elder's full power are unleashed in The Shaper's Realm",
  '塑者之界等級為 85',
  '塑界者的全力在塑者之域爆發',
  '塑界者和異界尊師的全力在塑者之域爆發',
  '创世之境为 85 级',
  '塑界者会在创世之境中释放全部实力',
  '塑界者和裂界者会在创世之境中释放全部实力',
  'The Absence of Mercy and Empathy is level 85',
  "The Maven's full power is unleashed in The Absence of Mercy and Empathy",
  '無悲憫與同情之地等級為 85',
  '釋界的全力在無悲憫與同情之地爆發',
  '断情绝境为 85 级',
  '贤主会在断情绝境中释放全部实力',
  'The Eye of the Storm is level 85',
  "Sirus' full power is unleashed in The Eye of the Storm",
  '暴風之眼等級為 85',
  '賽勒斯的全力在暴風之眼爆發',
  '风暴之眼为 85 级',
  '希鲁斯会在风暴之眼中释放全部实力',
  'The Absence of Symmetry and Harmony is level 85',
  "The Eater of Worlds' full power is unleashed in The Absence of Symmetry and Harmony",
  '扭曲不諧之地等級為 85',
  '吞噬天地的全力在扭曲不諧之地爆發',
  '无和亦无谐为 85 级',
  '灭界者会在无和亦无谐中释放全部实力',
  'The Absence of Patience and Wisdom is level 85',
  "The Searing Exarch's full power is unleashed in The Absence of Patience and Wisdom",
  '躁動失智之地等級為 85',
  '灼烙總督的全力在躁動失智之地之地爆發',
  '无耐亦无智为 85 级',
  '焚界者会在无耐亦无智中释放全部实力',
  'The Cortex is level 85',
  "Venarius' full power is unleashed in the Cortex",
  '深沉記憶等級為 85',
  '維那利斯的全力在深沉記憶爆發',
  '脑层为 85 级',
  '维纳留斯会在脑层中释放全部实力',
  'The Moment of Trauma is level 85',
  "The Incarnation of Fear's full power is unleashed in The Moment of Trauma",
  '創傷時刻的地圖等級為 85',
  '恐懼化身在此創傷時刻中解放其完整力量',
  '创伤之时为等级 85 区域',
  '畏惧化形会在创伤之时中释放全部实力',
  'The Moment of Reverence is level 85',
  "The Incarnation of Dread's full power is unleashed in The Moment of Reverence",
  '敬畏時刻的地圖等級為 85',
  '恐慌化身在此敬畏時刻中解放其完整力量',
  '敬仰之时为等级 85 区域',
  '惊怖化形会在敬仰之时中释放全部实力',
  'The Moment of Loneliness is level 85',
  "The Incarnation of Neglect's full power is unleashed in The Moment of Loneliness",
  '孤獨時刻的地圖等級為 85',
  '漠視化身在此敬畏時刻中解放其完整力量',
  '孤寂之时为等级 85 区域',
  '漠视化形会在孤寂之时中释放全部实力',

  // 3.30 机制丝线 / 綢帶（* Thread）底部说明与 10 种机制编入说明行（EN / 官繁 / 国服简中）
  'Can be used in a personal Map Device to add content to a Map.',
  '可在個人的地圖裝置中使用，為地圖增加內容。',
  '可在私人地图装置中使用，为地图添加内容。',
  'Threads Abysses into an Area',
  '綢帶將深淵編入區域內',
  '将深渊编织进一个区域',
  'Threads capturable Beasts into an Area',
  '綢帶將可捕捉的野獸編入區域內',
  '将可捕获的魔物编织进一个区域',
  'Threads the Immortal Syndicate into an Area',
  '綢帶將永生密教編入區域內',
  '将不朽辛迪加编织进一个区域',
  'Threads a Blight Encounter into an Area',
  '綢帶將一支凋落遭遇編入區域內',
  '将一场菌潮遭遇战编织进一个区域',
  'Threads Breaches into an Area',
  '綢帶將裂痕編入區域內',
  '将裂隙编织进一个区域',
  'Threads an Expedition Encounter into an Area',
  '綢帶將一支探險遭遇編入區域內',
  '将一场先祖秘藏遭遇战编织进一个区域',
  'Threads Temporal Incursions into an Area',
  '綢帶將短暫的穿越編入區域內',
  '将时空穿越编织进一个区域',
  'Threads Legion Encounters into an Area',
  '綢帶將戰亂遭遇編入區域內',
  '将军团遭遇战编织进一个区域',
  'Threads Ritual Altars into an Area',
  '綢帶將祭祀神壇編入區域內',
  '将驱灵祭坛编织进一个区域',
  'Threads an Ultimatum Encounter into an Area',
  '綢帶將一支通牒遭遇編入區域內',
  '将一场致命贪婪遭遇战编织进一个区域',

  // 浸血碑器 / 浸血法器（Blood-filled Vessel）
  'Can be used in a personal Map Device alongside a Map with Ritual Threads applied to add the monsters stored from a previous Ritual Altar to a Ritual Altar in that Map.',
  '可於個人地圖裝置中與已套用祭祀綢帶的地圖一同使用，將你之前祭祀神壇保存的怪物加入至該地圖的祭祀神壇中。',
  '可以在私人地图装置中同已编织仪式丝线的地图一起使用，将之前存放于驱灵祭坛中的怪物添加到该地图中的驱灵祭坛。',

  // 女神祭品 / 獻禮 / 之贈 / 奉獻（Offering / Tribute / Gift / Dedication to the Goddess）
  "Travel to the Aspirants' Plaza and spend this item to open the Eternal Labyrinth.",
  '前往試練者廣場使用此物品進入帝王迷宮。',
  '前往升华试炼广场使用该物品，打开终极帝王迷宫。',
  "Travel to the Aspirants' Plaza and spend this item to open the Eternal Labyrinth of Fortune.",
  '前往試練者廣場使用此物品進入命定之帝王迷宮。',
  '前往升华试炼广场使用该物品，打开命运终极帝王迷宫。',
  "Travel to the Aspirants' Plaza and spend this item to open the Eternal Labyrinth of Opportunity.",
  '前往試練者廣場使用此物品進入機運之帝王迷宮。',
  '前往升华试炼广场使用该物品，打开机遇终极帝王迷宫。',
  "Travel to the Aspirants' Plaza and spend this item to open the Eternal Labyrinth of Potential.",
  '前往試練者廣場使用此物品進入潛在之帝王迷宮。',
  '前往升华试炼广场使用该物品，打开潜能终极帝王迷宫。',

  // 3.30 旧裂痕石兑换说明（Breachstones）
  'Can be traded to a vendor for a Hivebrain Gland.',
  '可以被商人交易來獲得巢裔主腦腺體。',
  '可交易给商人以换取一个虫脑腺体。',

  // 旧瓦尔奉献碎片不可用说明（Sacrifice at *）
  'This item is no longer usable.',
  '此物品不再能夠使用。',
  '该物品已无法使用。',

  // 3.30 眾神聖器 / 禁灵之瓶（Divine Vessel，含折行空格与无空格紧凑态）
  'Right click this item then left click a non-Unique Map item to use.',
  '右鍵點擊此物品，再左鍵點擊 一件非傳奇的地圖物品來使用。',
  '右鍵點擊此物品，再左鍵點擊一件非傳奇的地圖物品來使用。',
  '右键点击该物品，然后左键点击 一张非传奇地图物品以使用。',
  '右键点击该物品，然后左键点击一张非传奇地图物品以使用。'
])

const KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTION_SET = new Set(
  KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTIONS.map(compact).filter(Boolean)
)

export function stripAtlasPinpointSuffix(value) {
  return compact(String(value || '').replace(ATLAS_PINPOINT_SUFFIX_RE, ''))
}

export function isKnownMapFragmentUsageDescription(value) {
  const text = compact(value)
  if (!text) return false
  if (KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTION_SET.has(text)) return true
  const stripped = stripAtlasPinpointSuffix(text)
  return Boolean(stripped && stripped !== text && KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTION_SET.has(stripped))
}

// PoE 3.29+ 将无尽五军徽印合并入常规五军徽印后，徽印卡片展示的是与 map_stat_descriptions 措辞不同的
// 官方固定展示文本（其中圣宗元素抗性穿透与瓦尔物理转混沌在英文与官繁中为两行折行）。
// 以下所有模式均针对繁转简后的规范化文本匹配，仅在五军徽印（Timeless * Emblem）上作为后置兜底启用。
const TIMELESS_EMBLEM_BASE_NAME_RE = /^(?:Unrelenting )?Timeless (?:Eternal|Karui|Maraketh|Templar|Vaal) Emblem$/i

export function isTimelessEmblemBaseName(name) {
  return TIMELESS_EMBLEM_BASE_NAME_RE.test(compact(name))
}

const TIMELESS_EMBLEM_MOD_RULES = [
  {
    pattern: /^(?:增加\s*(\d+)%\s*经验获取|经验值获取提高\s*(\d+)%)$/u,
    render: (n) => `${n}% increased Experience gain`
  },
  {
    pattern: /^(?:增加\s*(\d+)%\s*来自击杀怪物获取的进度|怪物击杀提供的奖励进度提高\s*(\d+)%)$/u,
    render: (n) => `${n}% increased Reward progress from Monster Kills`
  },
  {
    pattern: /^(?:怪物增加\s*(\d+)%\s*造成的伤害|怪物造成的伤害提高\s*(\d+)%)$/u,
    render: (n) => `Monsters deal ${n}% increased Damage`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即增加\s*(\d+)%\s*坚韧|怪物每次复活[，,]\s*获得韧性提高\s*(\d+)%)$/u,
    render: (n) => `Monsters have ${n}% increased Toughness for each time they have been Revived`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即增加\s*(\d+)%\s*命中值|怪物每次复活[，,]\s*命中值提高\s*(\d+)%)$/u,
    render: (n) => `Monsters have ${n}% increased Accuracy Rating for each time they have been Revived`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即增加\s*(\d+)%\s*范围效果|怪物每次复活[，,]\s*效果区域扩大\s*(\d+)%)$/u,
    render: (n) => `Monsters have ${n}% increased Area of Effect for each time they have been Revived`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即增加\s*(\d+)%\s*暴击率|怪物每次复活[，,]\s*获得暴击几率提高\s*(\d+)%)$/u,
    render: (n) => `Monsters gain ${n}% increased Critical Strike Chance each time they are Revived`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即\s*\+(\d+)%\s*暴击伤害加成|怪物每次复活[，,]\s*获得暴击伤害加成提高\s*(\d+)%)$/u,
    render: (n) => `Monsters gain +${n}% to Critical Strike Multiplier each time they are Revived`
  },
  {
    pattern: /^(?:怪物每被复活一次[，,]\s*即增加\s*(\d+)%\s*攻击和施放速度|怪物每次复活[，,]\s*攻击和施法速度提高\s*(\d+)%)$/u,
    render: (n) => `Monsters have ${n}% increased Attack and Cast Speed for each time they have been Revived`
  },
  {
    // 圣宗徽印官方两行折行词缀：怪物每被復活一次，其攻擊\n穿透敵人 3% 的元素抗性
    pattern: /^(?:怪物每被复活一次[，,]\s*其攻击\s*穿透敌人\s*(\d+)%\s*的元素抗性|怪物每次复活[，,]\s*伤害穿透\s*(\d+)%\s*敌人的元素抗性)$/u,
    render: (n) => `Monsters Penetrate ${n}% of Enemy Elemental Resistances for each time they have been Revived`
  },
  {
    // 瓦尔徽印官方两行折行词缀：怪物每被復活一次，其獲得\n等同於 5% 物理傷害的額外混沌傷害
    pattern: /^(?:怪物每被复活一次[，,]\s*其获得\s*等同于\s*(\d+)%\s*物理伤害的额外混沌伤害|怪物每次复活[，,]\s*获得\s*(\d+)%\s*的物理伤害转化为额外混沌伤害)$/u,
    render: (n) => `Monsters gain ${n}% of Physical Damage as Extra Chaos Damage for each time they have been Revived`
  }
]

export function resolveTimelessEmblemModifier(rawText, simplify = (v) => v) {
  const normalized = compact(simplify(compact(rawText)))
  if (!normalized) return null
  for (const rule of TIMELESS_EMBLEM_MOD_RULES) {
    const match = normalized.match(rule.pattern)
    if (!match) continue
    const value = match[1] || match[2]
    if (value) return rule.render(value)
  }
  return null
}

// PoE 永恒珠宝（Timeless Jewel）的 stat_descriptions 模板含两个非数字查表占位符：
// {0} = AlternateTreeVersions.Name（文明名），{2} = AlternateTreeVersionKeystones.Conqueror（将领名）；
// 客户端 Ctrl+Alt+C 原生会在将领名后追加 (...) 并在种子数字后追加 (min-max)。
// 且本助手导出/构建规则未覆写 AlternateTreeVersionKeystones，故简体模板中将领名可能保持官繁字形。
const SEED_PART = '(\\d+(?:[（(]\\d+[-–—]\\d+[）)])?)'
const ELLIPSIS_ANNOTATION_RE = /\s*[（(](?:\.\.\.|…)[）)]\s*$/u

const normalizeSeed = (raw) => String(raw || '').replaceAll('（', '(').replaceAll('）', ')')
const stripEllipsisAnnotation = (raw) => compact(String(raw || '').replace(ELLIPSIS_ANNOTATION_RE, ''))

const CONQUEROR_TABLES = Object.freeze({
  eternal: {
    Caspiro: ['Caspiro', '卡斯皮罗'],
    Victario: ['Victario', '维多里奥'],
    Cadiro: ['Cadiro', '卡迪罗'],
    Chitus: ['Chitus', '切特斯', '奇塔斯']
  },
  vaal: {
    Xibaqua: ['Xibaqua', '夏巴夸亚', '赛巴昆'],
    Doryani: ['Doryani', '多里亚尼'],
    // PoE 3.22+ 将 Ahuana 更名为 Mazcotl（官繁：瑪茲科特爾、国服：马兹科特），国际服交易目录 matcher 为 Mazcotl
    Mazcotl: ['Mazcotl', 'Ahuana', '玛兹科特尔', '马兹科特', '阿华纳', '阿呼阿娜'],
    Zerphi: ['Zerphi', '泽佛伊', '泽佛依']
  },
  karui: {
    Kaom: ['Kaom', '冈姆'],
    Rakiata: ['Rakiata', '拉凯尔塔', '拉其塔', '莱基亚塔'],
    Akoya: ['Akoya', '阿寇亚', '阿克雅', '艾古亚'],
    Kiloava: ['Kiloava', '克洛瓦', '基洛瓦', '基洛阿瓦']
  },
  maraketh: {
    Asenath: ['Asenath', '安赛娜丝'],
    Balbala: ['Balbala', '芭芭拉', '巴巴拉', '贝尔巴拉', '巴尔巴拉'],
    Nasima: ['Nasima', '娜斯玛', '纳西玛'],
    Deshret: ['Deshret', '迪虚瑞特']
  },
  templar: {
    'High Templar Dominus': ['High Templar Dominus', 'Dominus', '神主多米纳斯', '高阶圣宗多米纳斯', '神主', '多米纳斯'],
    'High Templar Avarius': ['High Templar Avarius', 'Avarius', '神主阿瓦留斯', '神主阿瓦里奥斯', '圣宗伊尔莉斯', '伊尔莉斯', '阿瓦留斯'],
    'High Templar Maxarius': ['High Templar Maxarius', 'Maxarius', '神主玛萨留斯', '圣宗玛萨里欧斯', '玛萨里欧斯', '玛萨留斯'],
    'High Templar Venarius': ['High Templar Venarius', 'Venarius', '神主维纳瑞斯', '神主维纳留斯', '圣宗维那利斯', '维纳瑞斯', '维纳留斯', '维那利斯']
  },
  kalguur: {
    Vorana: ['Vorana', '沃拉娜'],
    Uhtred: ['Uhtred', '欧罗什', '乌特雷', '乌特雷德', '乌崔德'],
    Medved: ['Medved', '梅德维德', '梅德伟']
  },
  abyssal: {
    Amanamu: ['Amanamu', '阿曼娜姆', '阿姆那姆'],
    Kurgal: ['Kurgal', '古加尔', '柯戈'],
    Ulaman: ['Ulaman', '乌拉曼'],
    Tecrod: ['Tecrod', '特克罗', '特克罗德'],
    Zorath: ['Zorath', '佐拉斯', '泽洛斯']
  }
})

const CONQUEROR_BY_FAMILY = Object.fromEntries(
  Object.entries(CONQUEROR_TABLES).map(([family, entries]) => {
    const map = new Map()
    for (const [canonical, aliases] of Object.entries(entries)) {
      for (const alias of aliases) map.set(compact(alias).toLowerCase(), canonical)
    }
    return [family, map]
  })
)

const DEFAULT_CIVILIZATION_ALIASES = new Map([
  ['eternal empire', 'Eternal Empire'],
  ['永恒帝国', 'Eternal Empire'],
  ['不朽帝国', 'Eternal Empire'],
  ['vaal', 'Vaal'],
  ['瓦尔', 'Vaal'],
  ['karui', 'Karui'],
  ['卡鲁', 'Karui'],
  ['maraketh', 'Maraketh'],
  ['马拉克斯', 'Maraketh'],
  ['templars', 'Templars'],
  ['圣堂教团', 'Templars'],
  ['圣堂武僧', 'Templars'],
  ['圣宗', 'Templars'],
  ['kalguur', 'Kalguur'],
  ['卡古兰', 'Kalguur'],
  ['卡尔葛', 'Kalguur'],
  ['卡葛尔', 'Kalguur'],
  ['abyssal', 'Abyssal'],
  ['abyssals', 'Abyssal'],
  ['深渊', 'Abyssal'],
  ['深渊族', 'Abyssal']
])

const TIMELESS_JEWEL_LEAD_RULES = [
  {
    family: 'eternal',
    pattern: new RegExp(`^(?:用\\s*${SEED_PART}\\s*枚金币纪念\\s*(.+?)|授衔\\s*${SEED_PART}\\s*个硬币以纪念\\s*(.+?))$`, 'u'),
    extract: (m) => ({ seed: m[1] || m[3], conqueror: m[2] || m[4] }),
    render: (seed, conqueror) => `Commissioned ${seed} coins to commemorate ${conqueror}`
  },
  {
    family: 'vaal',
    pattern: new RegExp(`^(?:以\\s*(.+?)\\s*的名义用\\s*${SEED_PART}\\s*名祭品之血浸染|浸泡在以\\s*(.+?)\\s*之名献祭的\\s*${SEED_PART}\\s*条生命中)$`, 'u'),
    extract: (m) => ({ seed: m[2] || m[4], conqueror: m[1] || m[3] }),
    render: (seed, conqueror) => `Bathed in the blood of ${seed} sacrificed in the name of ${conqueror}`
  },
  {
    family: 'karui',
    pattern: new RegExp(`^(?:获得\\s*(.+?)\\s*麾下\\s*${SEED_PART}\\s*名武士的领导权|(.+?)\\s*指挥领导超过\\s*${SEED_PART}\\s*名?战士)$`, 'u'),
    extract: (m) => ({ seed: m[2] || m[4], conqueror: m[1] || m[3] }),
    render: (seed, conqueror) => `Commanded leadership over ${seed} warriors under ${conqueror}`
  },
  {
    family: 'maraketh',
    pattern: new RegExp(`^(?:在\\s*(.+?)\\s*的阿卡拉中指派\\s*${SEED_PART}\\s*名德卡拉的服务|${SEED_PART}\\s*位部属宣誓服从于\\s*(.+?)\\s*的血脉)$`, 'u'),
    extract: (m) => ({ seed: m[2] || m[3], conqueror: m[1] || m[4] }),
    render: (seed, conqueror) => `Denoted service of ${seed} dekhara in the akhara of ${conqueror}`
  },
  {
    family: 'templar',
    pattern: new RegExp(`^(?:赞美\\s*${SEED_PART}\\s*名被\\s*(.+?)\\s*转化的新信徒|为了(?:礼赞|赞美)\\s*${SEED_PART}\\s*名受到\\s*(.+?)\\s*(?:感化的信众所雕刻|转化的人们所雕刻))$`, 'u'),
    extract: (m) => ({ seed: m[1] || m[3], conqueror: m[2] || m[4] }),
    render: (seed, conqueror) => `Carved to glorify ${seed} new faithful converted by ${conqueror}`
  },
  {
    family: 'kalguur',
    pattern: new RegExp(`^(?:纪念\\s*${SEED_PART}\\s*件\\s*(.+?)\\s*世系值得传唱的事迹|缅怀由\\s*${SEED_PART}\\s*位\\s*(.+?)\\s*血脉所传诵的壮举)$`, 'u'),
    extract: (m) => ({ seed: m[1] || m[3], conqueror: m[2] || m[4] }),
    render: (seed, conqueror) => `Remembrancing ${seed} songworthy deeds by the line of ${conqueror}`
  },
  {
    family: 'abyssal',
    pattern: new RegExp(`^(?:征服\\s*${SEED_PART}\\s*个受\\s*(.+?)\\s*奴役的灵魂|在\\s*(.+?)\\s*的奴役下征服\\s*${SEED_PART}\\s*位灵魂)$`, 'u'),
    extract: (m) => ({ seed: m[1] || m[4], conqueror: m[2] || m[3] }),
    render: (seed, conqueror) => `Subjugating ${seed} souls in the thrall of ${conqueror}`
  },
  {
    family: 'abyssal',
    pattern: new RegExp(`^将\\s*${SEED_PART}\\s*[个位]灵魂(?:绑定于护符匣以供养|缚于命匣以维持)\\s*(.+?)$`, 'u'),
    extract: (m) => ({ seed: m[1], conqueror: m[2] }),
    render: (seed, conqueror) => `Binding ${seed} souls to phylacteries to sustain ${conqueror}`
  }
]

const TIMELESS_JEWEL_CONQUERED_RULES = [
  {
    pattern: /^(?:范围[内中]的天赋被\s*(.+?)\s*(?:抑制|所?征服)|范围[内中]的天赋臣服于\s*(.+?))$/u,
    render: (civ) => `Passives in radius are Conquered by the ${civ}`
  },
  {
    pattern: /^受影响的天赋被\s*(.+?)\s*(?:抑制|所?征服)$/u,
    render: (civ) => `Passives affected are Conquered by the ${civ}`
  }
]

function resolveTimelessJewelLeadLine(normalizedLine, simplify) {
  for (const rule of TIMELESS_JEWEL_LEAD_RULES) {
    const match = normalizedLine.match(rule.pattern)
    if (!match) continue
    const { seed, conqueror } = rule.extract(match)
    if (!seed || !conqueror) continue
    const cleanName = compact(simplify(stripEllipsisAnnotation(conqueror))).toLowerCase()
    const canonicalConqueror = CONQUEROR_BY_FAMILY[rule.family]?.get(cleanName)
    if (!canonicalConqueror) continue
    return rule.render(normalizeSeed(seed), canonicalConqueror)
  }
  return null
}

function resolveTimelessJewelConqueredLine(normalizedLine, simplify, alternateTreeVersions) {
  for (const rule of TIMELESS_JEWEL_CONQUERED_RULES) {
    const match = normalizedLine.match(rule.pattern)
    if (!match) continue
    const rawCiv = match[1] || match[2]
    if (!rawCiv) continue
    const key = compact(simplify(stripEllipsisAnnotation(rawCiv))).toLowerCase()
    const canonicalCiv = alternateTreeVersions?.get(key) || DEFAULT_CIVILIZATION_ALIASES.get(key)
    if (!canonicalCiv) continue
    return rule.render(canonicalCiv)
  }
  return null
}

export function resolveTimelessJewelModifier(rawText, { simplify = (v) => v, alternateTreeVersions = null } = {}) {
  const raw = String(rawText || '').trim()
  if (!raw) return null
  if (raw.includes('\n')) {
    const lines = raw.split(/\r?\n/).map(compact).filter(Boolean)
    if (lines.length !== 2) return null
    const first = resolveTimelessJewelLeadLine(compact(simplify(lines[0])), simplify)
    if (!first) return null
    const second = resolveTimelessJewelConqueredLine(compact(simplify(lines[1])), simplify, alternateTreeVersions)
    if (!second) return null
    return `${first}\n${second}`
  }
  const normalized = compact(simplify(compact(raw)))
  if (!normalized) return null
  return resolveTimelessJewelLeadLine(normalized, simplify) ||
    resolveTimelessJewelConqueredLine(normalized, simplify, alternateTreeVersions)
}
