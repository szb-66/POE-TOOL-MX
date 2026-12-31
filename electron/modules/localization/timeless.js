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
// 且部分官繁 ClientStrings 残留 <<xbox_button_a>> 占位符而非“右鍵點擊”。
const ATLAS_PINPOINT_SUFFIX_RE = /\s*(?:While viewing your Atlas,\s*(?:Right-click|<<[^<>]+>>)\s*this item to pinpoint its location\.?|在[檢检][視视]你的[輿舆][圖图][時时][，,]\s*(?:右[鍵键][點点][擊击]|<<[^<>]+>>)此物品以定位其所在[。.]?|在查看[異异]界[圖图][鑒鉴][時时][，,]\s*(?:右[鍵键][點点][擊击]|<<[^<>]+>>)[該该此]物品可精[確确]定位其所在[。.]?)\s*$/iu

export const KNOWN_MAP_FRAGMENT_USAGE_DESCRIPTIONS = Object.freeze([
  'Place two or more different Emblems in a Map Device to access the Domain of Timeless Conflict. Can only be used once.',
  '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。',
  '放置两个以上不同的徽印在地图装置中，可以前往永恒争斗之域。仅可被使用一次。',
  '将两种或两种以上的不同印记放进地图装置，进入永战之域。只能使用一次。'
])

export function stripAtlasPinpointSuffix(value) {
  return compact(String(value || '').replace(ATLAS_PINPOINT_SUFFIX_RE, ''))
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
