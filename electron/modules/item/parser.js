import { isItemNoteLine, isUnidentifiedStateLine, normalizeItemTextLanguage } from '../../../shared/itemTextLanguage.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { stripItemNameBasePrefixesWithMeta } from '../../../shared/itemNamePrefixes.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { findVaalGemBodySection, hasVaalSkillPrefix, isTrarthusGemName } from '../../../shared/vaalGemRules.js'
import { stripDetailedNumericAnnotation, stripFixedValueAnnotation, UNRESOLVED_MODIFIER_HEADER } from '../../../shared/itemModifierText.js'
import { enrichMapItemModTextAliases } from '../../../shared/mapAffixCnAliases.js'
import { parseHeistMetadata } from './heist.js'
import { parseLogbookMetadata } from './logbook.js'
import { parseChronicleMetadata } from './chronicle.js'
import { isKnownMapFragmentUsageDescription } from '../localization/timeless.js'
import { isIncursionTempleUsageDescription } from '../../../shared/incursionTempleRooms.js'
import { PRICE_CHECK_CLASSIC_INFLUENCES } from '../../../shared/priceCheckMetadata.js'

const CLASSIC_INFLUENCE_LABELS = Object.freeze(Object.fromEntries(
  PRICE_CHECK_CLASSIC_INFLUENCES.flatMap(({ key, aliases }) => aliases.map((alias) => [alias, key]))
))
const VISCERA_SLOTS = new Set(['Head', 'Upper Limb', 'Torso', 'Lower Limb', '头部', '頭', '上肢', '躯干', '軀幹', '下肢'])
const VISCERA_INSTRUCTIONS = new Set([
  'Take this to the Wickerman in a town or hideout to attach it.',
  '将此物带到城镇或藏身处的柳条人处进行附着。',
  '將此物帶給城鎮或藏身處中的柳條人以將其附上。'
])
const ENSHROUDED_CATEGORIES = new Set(['雾隐物品', '壟罩物品', 'Enshrouded Items'])
const ENSHROUDED_INSTRUCTIONS = new Set([
  'Enshrouded items can be transformed within the Domain of Timeless Conflict.',
  '雾隐物品可以在永战之域中进行转化。',
  '壟罩物品可於永恆鬥爭之域中轉化。'
])
const ORIGINAL_UNIQUE_RE = /^(?:原初传奇物品|原初傳奇物品|原始傳奇|原始传奇|Original Unique)\s*[:：]\s*(.+)$/i

const stripInjectedNameTags = (value, options) => stripItemNameDecorations(value, options)
const stripMercenaryDecorations = (value) => stripInjectedNameTags(value, { stripFullwidthBrackets: true })

const HEADER_PROPERTY_KEY_RE = /^(?:##\s*)?(?:物品类别|物品种类|物品種類|物品類別|Item Class|稀\s*有\s*度|Rarity|物品阶级|物品階級|Item Tier|海图形状|海圖形狀|Chart Shape|地图区域|地圖區域|Map Region|Map Area|地图阶级|地圖階級|Map Tier|传送门|傳送門|時空之門|时空之门|Portal|品质|品質|Quality(?:\s*[（(][^（）()]+[）)])?|物品等级|Item Level|区域等级|區域等級|地區等級|Area Level|怪物等级|Monster Level|等级|Level|需求|Requirements|职业|職業|Class|插槽|Sockets|堆叠数量|堆疊數量|Stack Size|回忆束丝|Memory Strands|异界掉落|異界掉落|輿圖掉落物|輿圖掉落|Atlas Drops|物品数量|Item Quantity|物品稀有度|Item Rarity|怪物群大小|Monster Pack Size|亡者硫磺|Dead Man's Sulphur|更多地图|更多圣甲虫|更多丝线|更多通货|更多命运卡|出售获得通货|奖励|限制|上限|仅限|僅限|Limit|Limited to|范围|魔符阶级|魔符等级|灵柩等级|怪物类型|BD构建|流派|Build|佣兵等级|傭兵等級|Mercenary Level|原初传奇物品|原初傳奇物品|原始傳奇|原始传奇|Original Unique)\s*[:：]/iu

const mercenaryClass = /^(?:(?:物品类别|物品种类|物品種類|物品類別)\s*[:：]\s*(?:地图碎片|地圖碎片)|Item Class\s*:\s*Map Fragments)$/
const mercenaryName = /^(?:佣兵凭证|傭兵契約書|Mercenary Warrant)$/
const capturedBeastClass = /^(?:(?:物品类别|物品种类|物品種類|物品類別)\s*[:：]\s*(?:可堆叠通货|通货|可堆疊通貨|通貨|物品化魔物|已捕获野兽)|Item Class\s*:\s*(?:Stackable Currency|Currency|Itemised Monsters))$/i
const capturedBeastGenus = /^(?:属类|種類|Genus)\s*[:：]/i
const capturedBeastGroupOrFamily = /^(?:组别|組別|屬類|Group|科目|科類|Family)\s*[:：]/i
const capturedBeastInstruction = /(?:右键点击后加入你的猎魔笔记|右鍵點擊後加入你的獵魔筆記|點擊右鍵以將此加入你的狩獵誌|點擊右鍵將此加入你的獸獵寓言|点击右键将此加入你的兽猎寓言|Right-click to add this to your bestiary)/i

function isCapturedBeastLines(lines) {
  const headerEnd = lines.indexOf('--------')
  if (headerEnd < 0) return false
  const header = lines.slice(0, headerEnd)
  if (!header.some((line) => capturedBeastClass.test(line))) return false
  const body = lines.slice(headerEnd + 1)
  return (body.some((line) => capturedBeastGenus.test(line)) &&
    body.some((line) => capturedBeastGroupOrFamily.test(line))) ||
    body.some((line) => capturedBeastInstruction.test(line))
}

function mercenaryVoucherName(header) {
  if (!header.some(line => mercenaryClass.test(line))) return ''
  return header.map(stripMercenaryDecorations).find(line => mercenaryName.test(line)) || ''
}

export function isMercenaryWarrantText(text) {
  const lines = recoverGbkSignedCharMojibake(String(text || '')).split(/\r?\n/).map(line => line.trim())
  const separator = lines.findIndex(line => /^-{3,}$/.test(line))
  return separator > 0 && Boolean(mercenaryVoucherName(lines.slice(0, separator)))
}

function parseMercenaryVoucher(lines) {
  const firstSeparator = lines.indexOf('--------')
  if (firstSeparator < 0) return null
  const header = lines.slice(0, firstSeparator)
  const name = mercenaryVoucherName(header)
  if (!name) return null

  const sections = []
  let current = []
  for (let index = firstSeparator + 1; index <= lines.length; index += 1) {
    const text = lines[index]
    if (index === lines.length || text === '--------') {
      if (current.length) sections.push(current)
      current = []
    } else {
      current.push({ index, text })
    }
  }
  const buildLabel = /^(?:BD构建|流派|Build)\s*[:：]\s*/
  const buildAt = sections.findIndex(section => section.some(({ text }) => buildLabel.test(text)))
  const buildLine = sections[buildAt]?.find(({ text }) => buildLabel.test(text))?.text || ''
  const levelLine = sections[buildAt]?.find(({ text }) => /^(?:佣兵等级|傭兵等級|Mercenary Level)\s*[:：]/.test(text))?.text || ''
  const build = stripMercenaryDecorations(buildLine.replace(buildLabel, '').trim())
  const levelMatch = levelLine.match(/^(?:佣兵等级|傭兵等級|Mercenary Level)\s*[:：]\s*(\d+)$/)

  const consumedIndexes = new Set()
  for (const section of sections.slice(Math.max(0, buildAt - 1))) {
    for (const { index } of section) consumedIndexes.add(index)
  }
  const skills = []
  for (const section of sections.slice(buildAt + 1)) {
    const texts = section.map(({ text }) => text)
    if (texts.some(text => isItemNoteLine(text) || /^(?:右键点击[此该]物品查看佣兵详情|右鍵點擊[此該]物品以查看傭兵細節|Right[- ]click (?:this (?:item|warrant)|to view))|个人地图装置|個人的地圖裝置|personal Map Device/i.test(text))) break
    const [rawSkillName, ...supportLines] = texts
    const name = stripMercenaryDecorations(rawSkillName)
    if (!name) continue
    const supports = supportLines.map((text) => {
      const cleanedLine = stripMercenaryDecorations(text)
      const match = cleanedLine.match(/^(.*?)\s*([（(]\s*(?:等阶|等階|階層|Tier)\s*[：:]?\s*(\d+)\s*[）)])$/i)
      if (!match) {
        return {
          text: cleanedLine,
          name: cleanedLine,
          tier: null
        }
      }
      const rawName = match[1].trim()
      const cleanName = stripMercenaryDecorations(rawName)
      const cleanText = cleanName === rawName
        ? cleanedLine
        : `${cleanName}${cleanedLine.slice(match[1].length)}`
      return {
        text: cleanText,
        name: cleanName,
        tier: Number(match[3])
      }
    })
    skills.push({ name, supports })
  }
  return {
    name,
    consumedIndexes,
    value: {
      build,
      level: levelMatch ? Number(levelMatch[1]) : 0,
      skills
    }
  }
}

/**
 * Purpose: 解析剪切板中的物品信息，提取物品属性、词缀、插槽等信息
 * Inputs: clipboardText (string) - 从游戏剪切板复制的物品文本
 * Outputs: itemInfo (object) - 解析后的物品信息对象，解析失败返回 null
 * Preconditions: clipboardText 必须是有效的游戏物品文本格式
 * Edge cases: 空文本返回 null；传奇物品特殊处理；未识别物品跳过词缀解析
 * Errors: 解析失败返回 null，不抛出异常
 */

export function parseItemInfo(clipboardText) {
  const recoveredText = recoverGbkSignedCharMojibake(String(clipboardText || ''))
  const itemTextLanguage = /^Item Class:/m.test(recoveredText) ? 'en' : 'zh-CN'
  clipboardText = normalizeItemTextLanguage(recoveredText)
  if (!clipboardText) {
    return null
  }

  const lines = clipboardText.split('\n').map(line => line.trim()).filter(line => line)
    .map(line => /^-{3,}$/.test(line) ? '--------' : line)
  const headerEnd = lines.indexOf('--------')
  const firstSectionEnd = lines.indexOf('--------', headerEnd + 1)
  const slotLineIndex = headerEnd >= 0 && firstSectionEnd === headerEnd + 2 ? headerEnd + 1 : -1
  const mercenaryVoucher = parseMercenaryVoucher(lines)
  const isCapturedBeast = isCapturedBeastLines(lines)
  const heist = parseHeistMetadata(lines)
  const logbook = parseLogbookMetadata(lines)
  const chronicle = parseChronicleMetadata(lines)
  
  const itemInfo = {
    itemTextLanguage,
    category: '',
    rarity: '',
    name: '',
    baseName: '',
    quality: 0,
    alternateQuality: null,
    level: 0,
    gemLevel: 0,
    gemVariant: false,
    blightType: '',
    logbookRegions: logbook?.regions || [],
    chronicleRooms: chronicle ? { open: chronicle.openRooms, obstructed: chronicle.obstructedRooms } : null,
    sockets: '',
    socketsCount: 0,
    socketsColors: {
      red: 0,
      green: 0,
      blue: 0
    },
    itemQuantity: 0,
    itemRarity: 0,
    monsterPackSize: 0,
    areaLevel: 0,
    areaName: '',
    deadmanSulphur: 0,
    chartShape: '',
    mapTier: 0,
    armour: 0,
    evasion: 0,
    energyShield: 0,
    baseDefencePercentile: 0,
    baseDefencePercentileTrusted: false,
    ward: 0,
    block: 0,
    physicalDamage: null,
    elementalDamages: [],
    chaosDamages: [],
    criticalStrikeChance: 0,
    attacksPerSecond: 0,
    moreMaps: 0,
    moreScarabs: 0,
    moreThreads: 0,
    atlasDrops: 0,
    moreCurrency: 0,
    moreDivinationCards: 0,
    memoryLevel: null,
    originalUnique: '',
    mercenary: mercenaryVoucher?.value || null,
    isCorrupted: false,
    isUnidentified: false,
    isMirrored: false,
    isSplit: false,
    isFractured: false,
    isMutated: false,
    isVestigial: false,
    links: 0,
    implicitMods: [],
    explicitMods: [],
    craftedMods: [],
    detailedMods: [],
    modifiers: [],
    uniqueModifiers: [],
    influences: [],
    isUnmodifiable: false,
    isLegendary: false
  }

  let socketLine = ''
  const isMapCategory = (category) => category === '异界地图' || category === '地图' || category === '異界地圖' || category === '地圖'
  const extractMapTier = (text, { inHeader = false } = {}) => {
    if (!text) return 0

    const tierPatterns = [
      /(?:地图阶级|地圖階級)\s*[:：]\s*(\d+)/,
      /Map \(Tier\s+(\d+)\)/i,
      ...(inHeader ? [/\bMap\b[^()\r\n]*\(\s*Tier\s+(\d+)\s*\)\s*$/i] : []),
      /(?:地图|地圖)\s*[（(]\s*(?:(?:阶级|階級)\s*(\d+)|(\d+)\s*(?:阶|階))\s*[）)]/
    ]

    for (const pattern of tierPatterns) {
      const match = text.match(pattern)
      if (match) {
        return parseInt(match[1] || match[2])
      }
    }

    return 0
  }
  
  // 物品解析状态标记
  let hasItemLevel = false;
  let seenItemLevel = false;
  let sawAffixHeader = false;
  let activeModifier = null;
  let identityHeaderOpen = true;

  const cleanModifierLine = (text) => stripDetailedNumericAnnotation(
    text
      .replace(/^[▲▽]\s*/, '')
      .replace(/(?:\s*(?:\[[^\]]*\]|\([^()\]]*★[^()\]]*\)))+\s*$/g, '')
  )
    .replace(/[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '')
    .replace(/[（(](?:\.\.\.|…)[）)]/g, '')
    .trim()

  const flushModifier = () => {
    if (!activeModifier || activeModifier.lines.length === 0) {
      activeModifier = null
      return
    }
    const modifier = {
      type: activeModifier.type,
      affixType: activeModifier.affixType || null,
      name: activeModifier.name,
      tier: activeModifier.tier,
      tags: activeModifier.tags,
      sourceSubtype: activeModifier.sourceSubtype || null,
      lines: [...activeModifier.lines],
      text: activeModifier.lines.join('\n'),
      originalLines: [...activeModifier.originalLines]
    }
    itemInfo.modifiers.push(modifier)
    if (modifier.type === 'prefix' || modifier.type === 'suffix' || modifier.type === 'explicit') {
      itemInfo.detailedMods.push(modifier)
      itemInfo.explicitMods.push(...modifier.lines)
    } else if (modifier.type === 'base' || modifier.type === 'implicit') {
      itemInfo.implicitMods.push(...modifier.lines)
    } else if (modifier.type === 'crafted') {
      itemInfo.craftedMods.push(...modifier.lines)
    }
    activeModifier = null
  }
  
  // 当前游戏 Ctrl+C 已直接提供详细属性；仍通过物品等级划定装备词缀区域。
  for (const line of lines) {
    if (line.includes('物品等级:') || line.includes('物品等級:')) {
      hasItemLevel = true;
      break;
    }
  }

  // 需要被过滤的常见描述性文本（出现在底部）
  const ignorePatterns = [
    '点击右键',
    '只能给赏金猎人同伴装备',
    '在您的藏身处里把它交给丹宁',
    '在私人地图装置',
    'Voyage Modifier will be revealed once Charted',
    '航程詞綴：',
    '航海探险词缀：',
    'Voyage Modifier:',
    '放入一个物品',
    '出售获得通货',
    '将此物品带给瓦莱丽',
    '將此物品帶給君王號上的薇洛里',
    'Take this item to Valerie',
    '奖励:',
    '掉落的地图有几率转换为',
    '产生的区域不受你的异界天赋树影响',
    '只能被使用一次',
    '只能使用',
    '僅可被使用一次',
    '仅可被使用一次',
    'Can only be used once',
    'Place two or more different Emblems',
    'Portal:',
    '传送门:',
    '傳送門:',
    '時空之門:',
    '时空之门:',
    '无法使用',
    '无法拥有',
    '地图阶级:', // 地图阶级不是词缀
    '物品数量:', // 地图属性（已专门解析，但保留在ignorePatterns中作为备用过滤）
    '物品稀有度:', // 地图属性（已专门解析，但保留在ignorePatterns中作为备用过滤）
    '怪物群大小:', // 地图属性（已专门解析，但保留在ignorePatterns中作为备用过滤）
    '区域等级:',
    '區域等級:',
    '地區等級:',
    '亡者硫磺:',
    '亡者硫酸:',
    '更多地图:', // 地图额外收益属性（已专门解析，保留过滤以免解析失败时误作词缀）
    '更多圣甲虫:', // 地图额外收益属性（已专门解析，保留过滤以免解析失败时误作词缀）
    '更多丝线:',
    '异界掉落:',
    '異界掉落:',
    '輿圖掉落物:',
    '輿圖掉落:',
    '更多通货:', // 地图额外收益属性（已专门解析，保留过滤以免解析失败时误作词缀）
    '更多命运卡:',
    '获得黄金:',
    '地图掉落几率:',
    '腐化物品几率:',
    '怪物等级:', // 地图属性
    '品质:',
    '护甲:',
    '闪避值:',
    '能量护盾:',
    '结界:',
    '保護:',
    '格挡几率:',
    '攻击暴击率:',
    '每秒攻击次数:',
    '武器范围:',
    '物理伤害:',
    '元素伤害:',
    '火焰伤害:',
    '冰霜伤害:',
    '闪电伤害:',
    '混沌伤害:',
    '回忆束丝',
    '限制:',
    '上限:',
    '仅限:',
    '范围:',
    '魔符阶级:',
    '魔符等级:',
    '灵柩等级:',
    '怪物类型:',
    '该物品可以装备给',
    'This item can be equipped by',
    'Any Heist member can equip',
    '烫金传奇',
    '貼模傳奇',
    'Foil Unique',
    '需求:',
    '等级:',
    '力量:',
    '敏捷:',
    '智慧:',
    '堆叠数量:',
    '堆疊數量:',
    'Stack Size:',
    '你近期为此物品指派过价格',
    '暂时无法变更或移除该物品',
    '你最近剛為此物品設定過價格',
    '暫時無法修改或移除該物品',
    'You assigned a price to this item recently',
    'and cannot modify or remove the item yet',
    '按住 Shift 點擊以分開堆疊',
    '按住 Shift 点击以分开堆叠',
    '--------'
  ];
  const isClusterJewel = () => /^(?:(?:大型|中型|小型)星[团團]珠[宝寶]|(?:Large|Medium|Small) Cluster Jewel)$/.test(itemInfo.baseName || itemInfo.name)
  const isClusterJewelDescriptionLine = (text) => isClusterJewel() &&
    (/^(?:放入天赋树上配置好的|放置到天赋树上一个已配置的).+珠宝槽。增加的天赋跟珠宝范围无关。/.test(text) ||
      /^放置於天賦樹已配置的.+珠寶插槽中。附加的天賦點不與珠寶範圍互動。/.test(text) ||
      /^Place into an allocated .+ jewel socket on the Passive Skill Tree\./i.test(text))
  const isIgnoredTextLine = (text) => {
    const body = stripFixedValueAnnotation(text)
    return ignorePatterns.some(pattern => body.includes(pattern)) ||
      isKnownMapFragmentUsageDescription(body) ||
      isIncursionTempleUsageDescription(body) ||
      isItemNoteLine(body) ||
      isClusterJewelDescriptionLine(body) ||
      /^(?:Quality|品质|品質)\s*[（(][^（）()]+[）)]\s*[:：]/u.test(body) ||
      /^(?:Weapon Range|武器范围|武器範圍|武器距离|武器距離|攻击距离|攻擊距離)\s*[:：]/i.test(body) ||
      /^(?:需求|需求條件|Requirements|等级|等級|等级需求|等級需求|Level|力量|Str|Strength|敏捷|Dex|Dexterity|智慧|Int|Intelligence|职业|職業|Class|限制|上限|仅限|僅限|Limit|Limited to)\s*[:：]/iu.test(body) ||
      /^(?:仅能使用|僅能使用|可通过限定通货调整|可透過限定通貨調整|无法被交易或修改属性|無法被交易或修改屬性)/.test(body) ||
      /^(?:(?:此物品能夠透過|此物品能够透过|此物品能够通过|该物品可通过|該物品可透過).+的祝福改造|此物品可被卡西亞抹油|此物品可被卡西亚抹油|卡西娅修女可以为该物品涂膏|该物品可以被卡西娅涂膏|(?:此物品可以在商人那與|此物品可以在商人那与|这个物品能够在商贩处用).+(?:戒指合成|戒指融铸)[。.]?)$/.test(body) ||
      /^(?:Right click (?:to|this)|Shift click to|Place (?:this|into)|Travel to this Map|Can only (?:be used|be modified|hold)|Modifiable (?:with limited currency|only with )|Cannot be traded or modified|You can only have|This item can be (?:used|anointed by Cassia|combined with a .+ at a Vendor\.|transformed with a Blessing of ))/.test(body)
  }
  const isExplanationLine = (text) => /^[（(].*[）)]$/.test(text)
  const itemStateLines = new Set(['已腐化', '二次腐化', '二次汙染', '二次污染', 'Twice Corrupted', '未鉴定', '不可改变', '不可調整的', '已复制', '镜像复制', '已分裂', '分裂', '分化', '分裂物品',
    '分裂之物', '破裂之物', '破碎之物', '破裂物品', 'Fractured Item', '烫金传奇', '貼模傳奇', 'Foil Unique',
    '账号绑定', '帳號綁定', 'Account-bound', '赏金宝藏', '違禁品', 'Contraband', '打捞', '打撈', 'Dredge',
    '天灾', '災魘', 'Scourged', '辛格拉的锁', '悉妮蔻拉的髮絲', "Hinekora's Lock"])
  const influenceLabels = {
    ...CLASSIC_INFLUENCE_LABELS,
    '塑者之物': 'shaper',
    '尊師之物': 'elder',
    '聖戰者物品': 'crusader',
    '聖戰軍王物品': 'crusader',
    '救贖者物品': 'redeemer',
    '狩獵者物品': 'hunter',
    '督軍物品': 'warlord',
    '總督軍物品': 'warlord',
    '忆境物品': 'synthesised',
    '憶境物品': 'synthesised',
    '追忆之物': 'synthesised',
    '追憶之物': 'synthesised',
    '焚界者物品': 'searing-exarch',
    '灼烙总督物品': 'searing-exarch',
    '灼烙總督物品': 'searing-exarch',
    '卓烙總督物品': 'searing-exarch',
    '灭界者物品': 'eater-of-worlds',
    '滅界者物品': 'eater-of-worlds',
    '吞噬天地物品': 'eater-of-worlds'
  }
  const parseNumber = (value) => Number(String(value || '').replace(/[+,％%]/g, ''))
  const parseRange = (line) => {
    const match = line.match(/(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)/)
    return match ? { min: Number(match[1]), max: Number(match[2]) } : null
  }

  const isCurrencyHeader = () => ['通货', '可堆叠通货', '通貨', '可堆疊通貨'].includes(itemInfo.category) ||
    ['通货', '通貨'].includes(itemInfo.rarity.replace(/\s/g, ''))

  for (let i = 0; i < lines.length; i++) {
    // Normalize only identity-header candidates, before interpreting injected punctuation or state words.
    const rawLine = lines[i]
    const line = identityHeaderOpen && itemInfo.category && (itemInfo.rarity || itemInfo.category === '内脏' || ENSHROUDED_CATEGORIES.has(itemInfo.category)) &&
        !itemInfo.baseName && rawLine !== '--------' &&
        !HEADER_PROPERTY_KEY_RE.test(rawLine) && !isItemNoteLine(rawLine)
      ? stripInjectedNameTags(rawLine, { stripFullwidthBrackets: isCurrencyHeader() })
      : rawLine

    if (mercenaryVoucher?.consumedIndexes.has(i)) continue
    if (heist?.consumedIndexes.has(i)) { flushModifier(); continue }
    if (logbook?.consumedIndexes.has(i)) { flushModifier(); continue }
    if (chronicle?.consumedIndexes.has(i)) { flushModifier(); continue }
    if (itemInfo.category === '内脏' && !identityHeaderOpen &&
        ((i === slotLineIndex && VISCERA_SLOTS.has(line)) || VISCERA_INSTRUCTIONS.has(line))) continue
    if (ENSHROUDED_CATEGORIES.has(itemInfo.category) && !identityHeaderOpen) {
      const originalUniqueMatch = line.match(ORIGINAL_UNIQUE_RE)
      if (originalUniqueMatch) {
        itemInfo.originalUnique = originalUniqueMatch[1].trim()
        continue
      }
      if (ENSHROUDED_INSTRUCTIONS.has(line)) continue
    }

    if (/^物品阶级[：:]/.test(line)) {
      flushModifier()
      const tierMatch = line.match(/^物品阶级[：:]\s*([0-9]+)\s*$/)
      const itemTier = tierMatch ? Number(tierMatch[1]) : 0
      if (Number.isSafeInteger(itemTier) && itemTier > 0) itemInfo.itemTier = itemTier
      continue
    }

    // Gem body lines describe the skill, not equipment modifiers. Requirements
    // have their own level and must never overwrite the gem's level.
    if (/(?:宝石|寶石)/.test(itemInfo.category) && !identityHeaderOpen) {
      const previousSeparator = lines.lastIndexOf('--------', i - 1)
      const section = lines.slice(previousSeparator + 1, i)
      if (/^(?:##\s*)?(?:等级|等級|Level):\s*\d+/.test(line) && !section.some((text) => /^(?:需求|Requirements):/.test(text))) {
        itemInfo.gemLevel ||= Number(line.match(/\d+/)[0])
      }
      if (/^(?:##\s*)?(?:品质|品質|Quality):/.test(line)) itemInfo.quality = Number(line.match(/\d+/)?.[0]) || 0
      if (/^(?:##\s*)?(?:改造|變異|Transfigured)$/.test(line)) itemInfo.gemVariant = true
      if (line === '已腐化' || line === '已汙染' || line === '已污染' || line === '二次腐化' || line === '二次汙染' || line === '二次污染' || line === 'Twice Corrupted') itemInfo.isCorrupted = true
      if (!/^(?:物品类别|物品种类|物品種類|物品類別):|^稀\s*有\s*度:/.test(line)) continue
    }

    // Stackable currency and divination card body lines are descriptions/instructions, not equipment modifiers.
    if ((isCapturedBeast || ['通货', '可堆叠通货', '通貨', '可堆疊通貨', '命运卡', '命運卡'].includes(itemInfo.category)) && !identityHeaderOpen) {
      if (/^物品等级[：:]/.test(line)) itemInfo.level = Number(line.match(/\d+/)?.[0]) || 0
      if (/^(?:##\s*)?品质[：:]/.test(line)) itemInfo.quality = Number(line.match(/\d+/)?.[0]) || 0
      if (line === '已腐化' || line === '二次腐化' || line === '二次汙染' || line === '二次污染' || line === 'Twice Corrupted') itemInfo.isCorrupted = true
      if (!/^物品类别:|^稀\s*有\s*度:/.test(line)) continue
    }

    if (isMapCategory(itemInfo.category)) {
      const region = line.match(/^(?:##\s*)?地图区域[：:]\s*(.+)$/)
      if (region) { itemInfo.areaName = region[1].trim(); continue }
      if (identityHeaderOpen && !/[:：]/.test(line)) {
        if (/(?:(?:菌潮灭绝|菌潮滅絕|凋落蔓延的).*(?:地图|地圖)|\bBlight-ravaged\s+Map\b)/i.test(line)) itemInfo.blightType = 'uberblighted'
        else if (/(?:(?:菌潮|凋落的).*(?:地图|地圖)|\bBlighted\s+Map\b)/i.test(line)) itemInfo.blightType = 'blighted'
      }
    }

    const chartShapeMatch = line.match(/^(?:海图形状|海圖形狀|Chart Shape)[：:]\s*(.+)$/)
    if (chartShapeMatch) {
      flushModifier()
      itemInfo.chartShape = chartShapeMatch[1].trim()
      continue
    }
    
    // 详细词缀头信息解析 (Ctrl+C)
    // 示例: { 前缀属性 "韧炼的" (等阶：4) — 伤害, 物理, 攻击 }
    // 示例: { ▲ 前缀词缀 "运动员的" (等阶：3)— 生命 }（词缀补丁格式）
    // 示例: { 基底属性 — 伤害, 召唤生物 }
    if (line.startsWith('{') && line.endsWith('}')) {
      sawAffixHeader = true
      flushModifier()
      const headerModifierName = line.match(/"([^"]*)"/)?.[1] || ''
      const semanticHeader = line.replace(/"[^"]*"/g, '""').split('—')[0]
      const affixType = /(?:^|[\s{▲▽])前[缀綴](?:[属屬]性|[词詞][缀綴])?(?=[\s"}(（]|$)|\bPrefix Modifier\b/i.test(semanticHeader)
        ? 'prefix'
        : (/(?:^|[\s{▲▽])[后後][缀綴](?:[属屬]性|[词詞][缀綴])?(?=[\s"}(（]|$)|\bSuffix Modifier\b/i.test(semanticHeader) ? 'suffix' : null)
      if (/[秽穢]生|\bFoulborn\b/i.test(semanticHeader)) itemInfo.isMutated = true
      if (/退化基底(?:[属屬]性|[词詞][缀綴])|[残殘]存固定(?:[属屬]性|[词詞][缀綴])|\bVestigial Implicit\b/i.test(semanticHeader)) itemInfo.isVestigial = true
      // 当前游戏的详细复制会输出类似“破碎的 后缀属性”。语义来源必须先于
      // 前/后缀位置判断，否则破碎词缀会被错误归为 explicit。
      const semanticType = [
        [/已破裂|(?:破碎|破裂|分裂)的?|\bFractured\b/i, 'fractured'],
        [/已大[师師]工[艺藝]|大[师師][级級]|工[艺藝](?:[属屬]性|[词詞][缀綴])?|\b(?:Master Crafted|Crafted)\b/i, 'crafted'],
        [/附魔(?:(?:基底|固定)?(?:[属屬]性|[词詞][缀綴]))?|\bEnchant(?:ment)?\b/i, 'enchant'],
        [/焚界者基底(?:[属屬]性|[词詞][缀綴])|灭界者基底(?:[属屬]性|[词詞][缀綴])|灼烙總督固定(?:[属屬]性|[词詞][缀綴])|吞噬天地固定(?:[属屬]性|[词詞][缀綴])|\b(?:Searing Exarch|Eater of Worlds) Implicit Modifier\b/i, 'implicit'],
        [/(?:腐化|瓦[尔爾])基底|已[污汙]染固定(?:[属屬]性|[词詞][缀綴])|\bCorrupt(?:ed|ion) Implicit\b/i, 'implicit'],
        [/退化基底(?:[属屬]性|[词詞][缀綴])|[残殘]存固定(?:[属屬]性|[词詞][缀綴])|\bVestigial Implicit\b/i, 'implicit'],
        [/(?:[隐隱]式|固定)(?:[属屬]性|[词詞][缀綴])?|\bImplicit\b/i, 'implicit'],
        [/基底(?:[属屬]性|[词詞][缀綴])|\bBase Modifier\b/i, 'base'],
        [/[传傳]奇(?:[属屬]性|[词詞][缀綴])|\bUnique Modifier\b/i, 'unique'],
        [/影匿|解密|加密|[隐隱]匿(?:[属屬]性|[词詞][缀綴])?|\bVeiled\b/i, 'veiled'],
        [/灌注|注能|\bImbued\b/i, 'imbued'],
        [/(?:异度天[灾災]|天[灾災]|[灾災][魇魘])(?:[属屬]性|[词詞][缀綴])?|\bScourge\b/i, 'scourge'],
        [/[佣傭]兵|雇[佣傭]兵|\bMercenary\b/i, 'mercenary'],
        [/怪物(?:[属屬]性|[词詞][缀綴])|\bMonster Modifier\b/i, 'monster'],
        [/地心|掘[狱獄]|\bDelve\b/i, 'delve'],
        [/致命[贪貪]婪|最[后後]通牒|\bUltimatum\b/i, 'ultimatum'],
        [/禁域|[圣聖]域|\bSanctum\b/i, 'sanctum'],
        [/古神熔[炉爐]|分配熔[炉爐]天[赋賦]|配置熔火天[赋賦]|\bCrucible\b/i, 'crucible']
      ].find(([pattern]) => pattern.test(semanticHeader))?.[1] ||
        (/影匿|\bof .*Veil\b/i.test(headerModifierName) ? 'veiled' : null)
      // Rare-only / Desecrated 是包在前/后缀外层的修饰语：带前/后缀时保留 prefix/suffix，
      // 仅在独立出现（无前/后缀标记）时归入 explicit。
      const fallbackExplicitType = /[仅僅]限稀有|稀有限定|\bRare-only\b|[亵褻][渎瀆]的|已[亵褻][渎瀆]|\bDesecrated\b/i.test(semanticHeader)
        ? 'explicit'
        : null
      const type = line === UNRESOLVED_MODIFIER_HEADER ? 'unresolved' : semanticType || affixType || fallbackExplicitType
      if (type) {
        try {
          const nameMatch = line.match(/"([^"]+)"/);
          const name = nameMatch ? nameMatch[1] : '';
          
          const tierMatch = semanticHeader.match(/(?:等[阶階]|位[阶階]|[阶階][级級]|[阶階][层層])[：:]\s*(\d+)|\b(?:Tier|Rank)\s*[：:]\s*(\d+)/i) ||
            (type === 'crafted' ? semanticHeader.match(/(?:等[级級]|\bLvl)\s*[：:]\s*(\d+)/i) : null);
          const tier = tierMatch ? parseInt(tierMatch[1] || tierMatch[2]) : 0;
          
          const tagsPart = line.split('—')[1];
          const tags = tagsPart ? tagsPart.replace('}', '').trim().split(',').map(t => t.trim()) : [];
          
          activeModifier = {
            type,
            affixType,
            name,
            tier,
            tags,
            sourceSubtype: /[秽穢]生|\bFoulborn\b/i.test(semanticHeader)
              ? 'foulborn'
              : /焚界者|灼烙總督|\bSearing Exarch\b/i.test(semanticHeader)
                ? 'searing-exarch'
                : /灭界者|吞噬天地|\bEater of Worlds\b/i.test(semanticHeader)
                  ? 'eater-of-worlds'
                  : /腐化|瓦[尔爾]|已[污汙]染|\bCorrupt(?:ed|ion)\b/i.test(semanticHeader)
                    ? 'corrupted'
                    : type === 'enchant'
                      ? 'enchant'
                      : null,
            lineIndex: i,
            lines: [],
            originalLines: []
          };
        } catch (e) {
          // 解析词缀头信息失败
        }
      }
      // 所有的 {...} 行都跳过，避免被误识别为词缀
      continue;
    }

    if (activeModifier) {
      if (line === '--------') {
        flushModifier()
        continue
      }
      if (isExplanationLine(line)) continue
      const boundary = isIgnoredTextLine(line) || itemStateLines.has(line) ||
        isUnidentifiedStateLine(line) ||
        /^(?:[秽穢]生(?:物品)?|Foulborn(?: Item)?)$/i.test(line) ||
        line.includes('(implicit)') || line.includes('(fractured)') || line.includes('(crafted)') || line.includes('(enchant)') || influenceLabels[line]
      if (!boundary) {
        activeModifier.originalLines.push(line)
        activeModifier.lines.push(cleanModifierLine(line))
        continue
      }
      flushModifier()
    }

    if (line === '--------') {
      if (itemInfo.name || itemInfo.baseName) identityHeaderOpen = false
      continue
    }

    const scalarProperties = [
      [/^护甲:\s*\+?([\d.]+)/, 'armour'],
      [/^闪避(?:值)?:\s*\+?([\d.]+)/, 'evasion'],
      [/^能量护盾:\s*\+?([\d.]+)/, 'energyShield'],
      [/^虚化:\s*\+?([\d.]+)%?/, 'baseDefencePercentile'],
      [/^(?:结界|保護):\s*\+?([\d.]+)/, 'ward'],
      [/^格挡(?:几率)?:\s*\+?([\d.]+)%?/, 'block'],
      [/^(?:攻击)?暴击率:\s*\+?([\d.]+)%?/, 'criticalStrikeChance'],
      [/^每秒攻击次数:\s*\+?([\d.]+)/, 'attacksPerSecond']
    ]
    const scalar = scalarProperties.find(([pattern]) => pattern.test(line))
    if (scalar) {
      itemInfo[scalar[1]] = parseNumber(line.match(scalar[0])[1])
      if (scalar[1] === 'baseDefencePercentile') itemInfo.baseDefencePercentileTrusted = true
      continue
    }
    if (/^物理伤害:/.test(line)) {
      itemInfo.physicalDamage = parseRange(line)
      continue
    }
    if (/^(?:元素|(?:火焰|冰霜|闪电|混沌)(?:[，,]\s*(?:火焰|冰霜|闪电|混沌))*)伤害:/.test(line)) {
      const ranges = [...line.matchAll(/(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)/g)]
      const target = /^混沌伤害:/.test(line) ? itemInfo.chaosDamages : itemInfo.elementalDamages
      target.push(...ranges.map((match) => ({ min: Number(match[1]), max: Number(match[2]) })))
      continue
    }

    if (/^(?:物品类别|物品种类|物品種類|物品類別)[：:]/.test(line)) {
      itemInfo.category = line.replace(/^(?:物品类别|物品种类|物品種類|物品類別)[：:]/, '').trim()
    }
    else if (line.startsWith('稀 有 度:') || line.startsWith('稀有度:')) {
      itemInfo.rarity = line.replace(/稀\s*有\s*度:/, '').trim()
    }
    else if (line === '已腐化' || line === '二次腐化' || line === '二次汙染' || line === '二次污染' || line === 'Twice Corrupted') {
      itemInfo.isCorrupted = true
    }
    else if (line === '不可改变' || line === '不可調整的') {
      itemInfo.isUnmodifiable = true
    }
    else if (isUnidentifiedStateLine(line)) {
      itemInfo.isUnidentified = true
    }
    else if (line === '已复制' || line === '镜像复制') {
      itemInfo.isMirrored = true
    }
    else if (line === '已分裂' || line === '分裂' || line === '分化' || line === '分裂物品') {
      itemInfo.isSplit = true
    }
    else if (line === '分裂之物' || line === '破裂之物' || line === '破碎之物' || line === '破裂物品' || line === 'Fractured Item') {
      itemInfo.isFractured = true
    }
    else if (/^回忆束丝[：:]\s*\d+$/.test(line)) {
      itemInfo.memoryLevel = Number(line.match(/\d+$/)[0])
    }
    else if (/^(?:[秽穢]生(?:物品)?|Foulborn(?: Item)?)$/i.test(line)) {
      itemInfo.isMutated = true
    }
    else if (influenceLabels[line]) {
      if (!itemInfo.influences.includes(influenceLabels[line])) itemInfo.influences.push(influenceLabels[line])
    }
    else if (isMapCategory(itemInfo.category) && extractMapTier(line, { inHeader: identityHeaderOpen }) > 0) {
      itemInfo.mapTier = extractMapTier(line, { inHeader: identityHeaderOpen })
      if (identityHeaderOpen && !itemInfo.name) itemInfo.name = line
      itemInfo.baseName = '地图'
      continue
    }
    else if (identityHeaderOpen && itemInfo.category === '海图' && /(?:海图|海圖|Chart(?:\s*\([^)]+\))?)$/.test(line) && !line.includes(':')) {
      itemInfo.baseName = line
      if (!itemInfo.name) itemInfo.name = itemInfo.baseName
    }
    else if (identityHeaderOpen && !itemInfo.name && line && !isIgnoredTextLine(line)) {
      itemInfo.name = line
      if (itemInfo.rarity.replace(/\s/g, '') === '传奇' && /^(?:[秽穢]生|Foulborn\s+)/.test(line)) itemInfo.isMutated = true
    }
    else if (identityHeaderOpen && itemInfo.name && !itemInfo.baseName && line && !isIgnoredTextLine(line)) {
      itemInfo.baseName = line
    }
    else if (/^(?:Quality|品质|品質)\s*[（(][^（）()]+[）)]\s*[:：]/u.test(line)) {
      const match = line.match(/^((?:Quality|品质|品質)\s*[（(]([^（）()]+)[）)])\s*[:：]\s*\+?(\d+)%/u)
      if (match) {
        itemInfo.alternateQuality = {
          label: match[1].trim(),
          qualifier: match[2].trim(),
          value: parseInt(match[3], 10)
        }
      }
      continue
    }
    else if (line.includes('品质:')) {
      const qualityMatch = line.match(/品质:\s*\+?(\d+)%/)
      if (qualityMatch) {
        itemInfo.quality = parseInt(qualityMatch[1])
      }
    }
    else if (itemInfo.category.includes('宝石') && line.startsWith('等级:')) {
      const gemLevelMatch = line.match(/等级:\s*(\d+)/)
      if (gemLevelMatch) {
        itemInfo.gemLevel = parseInt(gemLevelMatch[1])
      }
    }
    else if (/(?:区域等级|區域等級|地區等級)\s*[:：]/.test(line)) {
      const areaLevelMatch = line.match(/(?:区域等级|區域等級|地區等級)\s*[:：]\s*(\d+)/)
      if (areaLevelMatch) itemInfo.areaLevel = parseInt(areaLevelMatch[1])
    }
    else if (line.includes('物品等级:') || line.includes('物品等級:')) {
      const levelMatch = line.match(/(?:物品等级|物品等級):\s*(\d+)/)
      if (levelMatch) {
        itemInfo.level = parseInt(levelMatch[1])
      }
      seenItemLevel = true;
      continue; // 物品等级行本身不是词缀
    }
    else if (line.startsWith('插槽:')) {
      socketLine = line.replace('插槽:', '').trim()
      itemInfo.sockets = socketLine
      parseSockets(socketLine, itemInfo)
    }
    else if (line.includes('物品数量:')) {
      const match = line.match(/物品数量:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.itemQuantity = parseInt(match[1])
      }
    }
    else if (line.includes('物品稀有度:')) {
      const match = line.match(/物品稀有度:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.itemRarity = parseInt(match[1])
      }
    }
    else if (line.includes('怪物群大小:')) {
      const match = line.match(/怪物群大小:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.monsterPackSize = parseInt(match[1])
      }
    }
    else if (line.includes('亡者硫磺:') || line.includes('亡者硫酸:')) {
      const match = line.match(/(?:亡者硫磺|亡者硫酸):\s*\+?(\d+)%/)
      if (match) itemInfo.deadmanSulphur = parseInt(match[1])
    }
    else if (line.includes('更多地图:')) {
      const match = line.match(/更多地图:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.moreMaps = parseInt(match[1])
      }
      continue // 解析后跳过，避免被其他逻辑处理
    }
    else if (line.includes('更多圣甲虫:')) {
      const match = line.match(/更多圣甲虫:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.moreScarabs = parseInt(match[1])
      }
      continue // 解析后跳过，避免被其他逻辑处理
    }
    else if (line.startsWith('更多丝线:')) {
      const match = line.match(/更多丝线:\s*\+?(\d+)%/)
      if (match) itemInfo.moreThreads = parseInt(match[1])
    }
    else if (/^(?:异界掉落|異界掉落|輿圖掉落物|輿圖掉落)\s*[:：]/.test(line)) {
      const match = line.match(/(?:异界掉落|異界掉落|輿圖掉落物|輿圖掉落)\s*[:：]\s*\+?(\d+)%/)
      if (match) itemInfo.atlasDrops = parseInt(match[1])
    }
    else if (line.includes('更多通货:')) {
      const match = line.match(/更多通货:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.moreCurrency = parseInt(match[1])
      }
      continue // 解析后跳过，避免被其他逻辑处理
    }
    else if (line.includes('更多命运卡:')) {
      const match = line.match(/更多命运卡:\s*\+?(\d+)%/)
      if (match) {
        itemInfo.moreDivinationCards = parseInt(match[1])
      }
      continue // 解析后跳过，避免被其他逻辑处理
    }
    else if (extractMapTier(line) > 0) {
      itemInfo.mapTier = extractMapTier(line)
    }
    else if (line.includes('(implicit)')) {
      const mod = cleanModifierLine(line.replace(/\s*\(implicit\)\s*$/, ''))
      if (mod) {
        itemInfo.implicitMods.push(mod)
        if (logbook) {
          itemInfo.modifiers.push({ type: 'implicit', text: mod, lines: [mod], originalLines: [line],
            sourceContext: logbook.modifierContexts.get(i) || '' })
        }
      }
    }
    else if (line.includes('(crafted)')) {
      const mod = line.replace(/\s*\(crafted\)\s*$/, '').trim()
      if (mod) {
        itemInfo.craftedMods.push(mod)
      }
    }
    else if (line.includes('(enchant)')) {
      const original = line.replace(/\s*\(enchant\)\s*$/i, '').trim()
      if (original && !isExplanationLine(original)) {
        const text = cleanModifierLine(original)
        itemInfo.modifiers.push({
          type: 'enchant',
          affixType: null,
          name: '',
          tier: 0,
          tags: [],
          lines: [text],
          text,
          originalLines: [original]
        })
      }
      continue
    }
    else if (itemInfo.category === '海图' && !seenItemLevel && !itemInfo.areaName && line && !line.includes(':')) {
      itemInfo.areaName = line
    }
    else if (line.includes('(fractured)')) {
      const mod = line.replace(/\s*\(fractured\)\s*$/, '').trim()
      if (mod) {
        itemInfo.modifiers.push({
          type: 'fractured',
          affixType: null,
          name: '',
          tier: 0,
          tags: [],
          lines: [cleanModifierLine(mod)],
          text: cleanModifierLine(mod),
          originalLines: [mod]
        })
      }
    }
    else if (line && line.length > 2) { // 稍微放宽长度限制，有些词缀可能很短
      if (sawAffixHeader && /^##\s/.test(line)) continue
      // 详细邀请文本的词缀由属性头明确界定；段落外文字是背景描述。
      if (itemInfo.category === '裂隙之石' && sawAffixHeader) continue
      // 传奇详细文本的正文已由 activeModifier 收集；块外引文与署名不属于词缀。
      // 状态行和带显式标记的词缀在上方处理，普通复制仍使用下面的兜底逻辑。
      if (sawAffixHeader && itemInfo.rarity.replace(/\s/g, '') === '传奇') continue
      
      // 检查是否包含在忽略列表中
      let shouldIgnore = false;
      shouldIgnore = isIgnoredTextLine(line) || itemStateLines.has(line)
      if (shouldIgnore) continue;

      // 如果检测到有物品等级行，则严格执行：显式词缀必须出现在物品等级之后
      // 这可以有效过滤掉药剂的基础属性（通常在物品等级之前）
      // 以及地图的固有属性（也在物品等级之前）
      // 注意：隐式词缀(implicit)已经通过上面的分支处理了，这里只处理没标记的行
      if (hasItemLevel && !seenItemLevel) {
        continue;
      }
      
      // 额外的正则过滤（作为最后一道防线）
      if (!line.match(/^需求:|^等级:|^力量:|^敏捷:|^智慧:|^护甲:|^物理伤害:|^攻击暴击率:|^每秒攻击次数:/)) {
        if (!isExplanationLine(line)) {
          itemInfo.explicitMods.push(line)
        }
      }
    }
  }

  flushModifier()
  const applyMatchedPrefixFlags = (matchedIds) => {
    if (matchedIds.includes('SynthesisedItem') && !itemInfo.influences.includes('synthesised')) {
      itemInfo.influences.push('synthesised')
    }
    if (matchedIds.includes('DivergentItem')) {
      itemInfo.isVestigial = true
    }
  }
  if (/(?:宝石|寶石)/.test(itemInfo.category) && headerEnd >= 0 && itemInfo.name && !hasVaalSkillPrefix(itemInfo.name)) {
    const vaalSection = findVaalGemBodySection(lines, headerEnd)
    if (vaalSection?.name && vaalSection.name !== itemInfo.name) {
      const primarySkillName = itemInfo.name
      itemInfo.vaalBaseSkillName = primarySkillName
      itemInfo.name = (itemInfo.gemVariant || isTrarthusGemName(primarySkillName))
        ? `${vaalSection.name} (${primarySkillName})`
        : vaalSection.name
    }
  }
  const normalizedRarity = itemInfo.rarity.replace(/\s/g, '')
  if (!itemInfo.baseName && itemInfo.name && (normalizedRarity === '普通' || itemInfo.isUnidentified)) {
    const stripped = stripItemNameBasePrefixesWithMeta(itemInfo.name, { isMap: isMapCategory(itemInfo.category) })
    if (stripped.baseName) {
      applyMatchedPrefixFlags(stripped.matchedIds)
      itemInfo.baseName = stripped.baseName
    }
  } else if (!itemInfo.baseName && itemInfo.name && normalizedRarity === '魔法' && !isMapCategory(itemInfo.category)) {
    // 已鉴定魔法物品为单行“显示前缀 + 词缀 + 底材 + 后缀”，仅剥离外层显示前缀并保留 baseName 为空交给底材提取。
    const stripped = stripItemNameBasePrefixesWithMeta(itemInfo.name)
    if (stripped.baseName) {
      applyMatchedPrefixFlags(stripped.matchedIds)
      itemInfo.name = stripped.baseName
    }
  } else if (itemInfo.baseName && !isMapCategory(itemInfo.category)) {
    // 稀有/传奇的第二行底材同样可能带显示前缀（如“忆境 三相戒指”、“退化星芒战铠”），官方交易底材不含该前缀。
    const stripped = stripItemNameBasePrefixesWithMeta(itemInfo.baseName)
    if (stripped.baseName) {
      applyMatchedPrefixFlags(stripped.matchedIds)
      itemInfo.baseName = stripped.baseName
    }
  }
  itemInfo.isLegendary = itemInfo.rarity.replace(/\s/g, '') === '传奇'
  if (itemInfo.isLegendary) {
    itemInfo.uniqueModifiers = itemInfo.explicitMods.map((original) => ({
      type: 'unique',
      affixType: null,
      name: '',
      tier: 0,
      tags: [],
      sourceSubtype: 'unique',
      lines: [cleanModifierLine(original)],
      text: cleanModifierLine(original),
      originalLines: [original]
    }))
  }
  if (isClusterJewel()) {
    if (!itemInfo.baseName) itemInfo.baseName = itemInfo.name
    const clusterLines = itemInfo.modifiers.flatMap((modifier) => modifier.originalLines || [])
    const passiveLine = clusterLines.find((text) => /增加\s*\d+\s*个天赋技能/.test(text)) || ''
    itemInfo.cluster = {
      size: /大型/.test(itemInfo.baseName) ? 'large' : /中型/.test(itemInfo.baseName) ? 'medium' : 'small',
      addedPassives: Number(passiveLine.match(/增加\s*(\d+)\s*个天赋技能/)?.[1]) || null
    }
  } else {
    itemInfo.cluster = null
  }
  itemInfo.isFractured ||= itemInfo.modifiers.some((modifier) => modifier.type === 'fractured')
  // 词缀补丁未适配检测：有词缀头但零结构化词缀（头部措辞未识别），或魔法/稀有物品未识别出任何词缀
  // 主动跳过正文词缀解析的类别（已捕获野兽/通货/命运卡/宝石）按设计不采集词缀，豁免该判定。
  const isBodySkippedCategory = isCapturedBeast ||
    ['通货', '可堆叠通货', '通貨', '可堆疊通貨', '命运卡', '命運卡'].includes(itemInfo.category) ||
    itemInfo.category.includes('宝石')
  const affixBearingRarity = ['魔法', '稀有'].includes(itemInfo.rarity.replace(/\s/g, ''))
  const hasStructuredMods = itemInfo.modifiers.length > 0 || itemInfo.detailedMods.length > 0
  const hasAnyMods = hasStructuredMods || itemInfo.explicitMods.length > 0
  itemInfo.affixFormatUnsupported = !isBodySkippedCategory && (
    (sawAffixHeader && !hasStructuredMods) ||
    (affixBearingRarity && !itemInfo.isUnidentified && !hasAnyMods)
  )
  const average = (range) => range ? (Number(range.min) + Number(range.max)) / 2 : 0
  itemInfo.physicalDps = itemInfo.attacksPerSecond
    ? Math.round(average(itemInfo.physicalDamage) * itemInfo.attacksPerSecond * 100) / 100
    : 0
  itemInfo.elementalDps = itemInfo.attacksPerSecond
    ? Math.round(itemInfo.elementalDamages.reduce((sum, range) => sum + average(range), 0) * itemInfo.attacksPerSecond * 100) / 100
    : 0
  itemInfo.chaosDps = itemInfo.attacksPerSecond
    ? Math.round(itemInfo.chaosDamages.reduce((sum, range) => sum + average(range), 0) * itemInfo.attacksPerSecond * 100) / 100
    : 0
  itemInfo.totalDps = Math.round((itemInfo.physicalDps + itemInfo.elementalDps + itemInfo.chaosDps) * 100) / 100

  if (mercenaryVoucher) {
    itemInfo.category = '地图碎片'
    itemInfo.name = mercenaryVoucher.name
  }
  if (isCapturedBeast) {
    itemInfo.category = '已捕获野兽'
  }
  if (heist) {
    itemInfo.category = heist.category
    itemInfo.heistStats = heist.heistStats
    itemInfo.isQuestItem = heist.isQuestItem
    itemInfo.areaLevel = heist.areaLevel
    itemInfo.itemQuantity = heist.heistStats.quantity ?? 0
    itemInfo.itemRarity = heist.heistStats.rarity ?? 0
  }
  enrichMapItemModTextAliases(itemInfo)
  return itemInfo
}

export function parseSockets(socketText, itemInfo) {
  if (!socketText) return

  const colors = socketText.split(/\s+/)
  let totalSockets = 0
  let maxLinks = 1

  colors.forEach(group => {
    const sockets = group.split('-')
    const groupLength = sockets.length
    totalSockets += groupLength
    
    if (groupLength > maxLinks) {
      maxLinks = groupLength
    }

    sockets.forEach(socket => {
      if (socket === 'R') itemInfo.socketsColors.red++
      else if (socket === 'G') itemInfo.socketsColors.green++
      else if (socket === 'B') itemInfo.socketsColors.blue++
    })
  })

  itemInfo.socketsCount = totalSockets
  itemInfo.links = maxLinks
}

