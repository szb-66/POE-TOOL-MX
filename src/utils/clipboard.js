import { isUnidentifiedStateLine, normalizeItemTextLanguage } from '../../shared/itemTextLanguage.js'
import { stripItemNameBasePrefixes } from '../../shared/itemNamePrefixes.js'
/**
 * Purpose: 解析剪切板中的物品信息（前端版本，用于浏览器环境）
 * Inputs: clipboardText (string) - 剪切板文本内容
 * Outputs: 解析后的物品信息对象，解析失败返回 null
 * Preconditions: clipboardText 必须是有效的游戏物品文本格式
 * Edge cases: 空文本返回 null；传奇物品特殊处理
 * Errors: 解析失败返回 null，不抛出异常
 */

export function parseItemInfo(clipboardText) {
  clipboardText = normalizeItemTextLanguage(clipboardText)
  if (!clipboardText) {
    return null
  }

  const lines = clipboardText.split('\n').map(line => line.trim()).filter(line => line)
  
  const itemInfo = {
    category: '',           // 物品类别
    rarity: '',             // 稀有度
    name: '',               // 物品名称
    baseName: '',           // 基底名称
    quality: 0,             // 品质
    alternateQuality: null,
    level: 0,               // 物品等级
    sockets: '',            // 插槽信息
    socketsCount: 0,        // 插槽数量
    socketsColors: {        // 插槽颜色统计
      red: 0,
      green: 0,
      blue: 0
    },
    links: 0,               // 最大连接数
    mapTier: 0,             // 地图阶级
    itemQuantity: 0,
    itemRarity: 0,
    monsterPackSize: 0,
    areaLevel: 0,
    areaName: '',
    chartShape: '',
    ward: 0,
    deadmanSulphur: 0,
    atlasDrops: 0,
    moreThreads: 0,
    moreMaps: 0,
    moreScarabs: 0,
    moreCurrency: 0,
    moreDivinationCards: 0,
    isCorrupted: false,     // 是否已腐化
    isUnmodifiable: false,  // 是否不可调整/不可改变
    isUnidentified: false,  // 是否未鉴定
    implicitMods: [],      // 固有词缀
    explicitMods: [],      // 显性词缀
    craftedMods: []         // 工艺词缀
  }

  let currentSection = ''
  let socketLine = ''
  let nameFound = false
  let baseNameFound = false
  let seenItemLevel = false
  const ignorePatterns = [
    '点击右键',
    '點擊右鍵',
    '右鍵點擊',
    '在私人地图装置',
    '個人地圖裝置',
    '個人的地圖裝置',
    '放入一个物品',
    '放入一個物品',
    '出售获得通货',
    '出售獲得通貨',
    '航行词缀将在完成测绘后揭示',
    '航程詞綴將在完成測繪後揭露',
    '航程詞綴將在繪製後顯現',
    '航程詞綴:',
    '航程詞綴：',
    'Voyage Modifier will be revealed once Charted',
    '将此物品带给瓦莱丽',
    '將此物品帶給君王號上的薇洛里',
    '將此物品帶給薇洛里',
    '海图形状：',
    '海图形状:',
    '海圖形狀：',
    '海圖形狀:',
    '已腐化',
    '已汙染',
    '已污染',
    '二次腐化',
    '二次汙染',
    '二次污染',
    '不可調整的',
    '不可调整的',
    '不可改变',
    '不可改變',
    '無法改變',
    '不可修改',
    '已复制',
    '已複製',
    '已分裂',
    '分化',
    '分裂之物',
    '破裂之物',
    '破碎之物',
    '破裂物品',
    '忆境物品',
    '憶境物品',
    '追憶之物',
    '烫金传奇',
    '貼模傳奇',
    '账号绑定',
    '帳號綁定',
    '无法被交易或修改属性',
    '無法被交易或修改屬性',
    '裂界者物品',
    '尊師之物',
    '裂界之器',
    '塑界者物品',
    '塑者之物',
    '塑界之器',
    '圣战者物品',
    '聖戰者物品',
    '聖戰軍王物品',
    '圣战之器',
    '救赎者物品',
    '救贖者物品',
    '救赎之器',
    '狩猎者物品',
    '狩獵者物品',
    '狩猎之器',
    '督军物品',
    '督軍物品',
    '總督軍物品',
    '督军之器',
    '焚界者物品',
    '灼烙總督物品',
    '卓烙總督物品',
    '灭界者物品',
    '滅界者物品',
    '吞噬天地物品',
    '只能使用',
    '无法使用',
    '無法使用',
    '无法拥有',
    '無法擁有',
    '地图阶级:',
    '地圖階級:',
    '地圖階級：',
    '物品阶级:',
    '物品階級:',
    '物品階級：',
    '物品数量:',
    '物品數量:',
    '物品數量：',
    '物品稀有度:',
    '物品稀有度：',
    '怪物群大小:',
    '怪物群大小：',
    '怪群大小:',
    '群怪数量:',
    '群怪數量:',
    '区域等级:',
    '區域等級:',
    '地區等級:',
    '地區等級：',
    '亡者硫磺:',
    '亡者硫酸:',
    '亡者硫酸：',
    '更多地图:',
    '更多地圖:',
    '更多地圖：',
    '更多圣甲虫:',
    '更多聖甲蟲:',
    '更多聖甲蟲：',
    '更多丝线:',
    '更多絲線:',
    '更多綢帶:',
    '更多綢帶：',
    '异界掉落:',
    '異界掉落:',
    '輿圖掉落物:',
    '輿圖掉落物：',
    '輿圖掉落:',
    '更多通货:',
    '更多通貨:',
    '更多通貨：',
    '更多命运卡:',
    '更多命運卡:',
    '更多命運卡：',
    '获得黄金:',
    '獲得黃金:',
    '已找到金幣:',
    '地图掉落几率:',
    '地圖掉落機率:',
    '腐化物品几率:',
    '已汙染物品機率:',
    '已污染物品機率:',
    '怪物等级:',
    '怪物等級:',
    '品质:',
    '品質:',
    '品質：',
    '护甲:',
    '護甲:',
    '闪避值:',
    '閃避值:',
    '能量护盾:',
    '能量護盾:',
    '结界:',
    '結界:',
    '保護:',
    '保護：',
    '格挡几率:',
    '格擋機率:',
    '格擋率:',
    '攻击暴击率:',
    '攻擊暴擊率:',
    '暴擊率:',
    '每秒攻击次数:',
    '每秒攻擊次數:',
    '武器范围:',
    '武器範圍:',
    '武器距離:',
    '物理伤害:',
    '物理傷害:',
    '元素伤害:',
    '元素傷害:',
    '火焰伤害:',
    '火焰傷害:',
    '冰霜伤害:',
    '冰霜傷害:',
    '闪电伤害:',
    '閃電傷害:',
    '混沌伤害:',
    '混沌傷害:',
    '回忆束丝:',
    '回憶束絲:',
    '記憶束絲:',
    '需求:',
    '需求：',
    '需求條件:',
    '等级:',
    '等級:',
    '等級：',
    '力量:',
    '敏捷:',
    '智慧:',
    '--------'
  ]
  const isMapCategory = (category) => category === '异界地图' || category === '地图' || category === '異界地圖' || category === '地圖'
  const isChartCategory = (category) => category === '海图' || category === '海圖'
  const CORRUPTED_STATE_RE = /^(?:##\s+)?(?:已腐化|已汙染|已污染|二次腐化|二次汙染|二次污染|Corrupted|Twice Corrupted)$/i
  const UNMODIFIABLE_STATE_RE = /^(?:##\s+)?(?:不可改变|不可改變|無法改變|不可修改|不可調整的|不可调整的|Unmodifiable|Cannot be modified)$/i
  const NON_NAME_PROPERTY_RE = /^(?:需求|需求條件|等级|等級|力量|敏捷|智慧|护甲|護甲|闪避值|閃避值|能量护盾|能量護盾|结界|結界|保護|物理伤害|物理傷害|元素伤害|元素傷害|混沌伤害|混沌傷害|攻击暴击率|攻擊暴擊率|暴擊率|每秒攻击次数|每秒攻擊次數|品质|品質|物品等级|物品等級|物品阶级|物品階級|区域等级|區域等級|地區等級|海图形状|海圖形狀|亡者硫磺|亡者硫酸|异界掉落|異界掉落|輿圖掉落物|輿圖掉落|更多丝线|更多絲線|更多綢帶|插槽)\s*[:：]/
  const isIgnoredTextLine = (text) => ignorePatterns.some(pattern => text.includes(pattern)) || /^(?:Right click (?:to|this)|Shift click to|Place (?:this|into)|Travel to this Map)/.test(text)
  const extractMapTier = (text) => {
    if (!text) return 0

    const tierPatterns = [
      /(?:地图阶级|地圖階級)\s*[:：]\s*(\d+)/,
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

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^-{3,}$/.test(line)) {
      if (nameFound) baseNameFound = true
      continue
    }
    if (/^(?:物品阶级|物品階級)[：:]/.test(line)) {
      const match = line.match(/^(?:物品阶级|物品階級)[：:]\s*([0-9]+)\s*$/)
      const itemTier = match ? Number(match[1]) : 0
      if (Number.isSafeInteger(itemTier) && itemTier > 0) itemInfo.itemTier = itemTier
      continue
    }
    
    // 物品类别
    if (/^(?:物品类别|物品种类|物品種類|物品類別)\s*[:：]/.test(line)) {
      itemInfo.category = line.replace(/^(?:物品类别|物品种类|物品種類|物品類別)\s*[:：]/, '').trim()
    }
    // 稀有度
    else if (/^稀\s*有\s*度\s*[:：]/.test(line)) {
      const rarity = line.replace(/^稀\s*有\s*度\s*[:：]/, '').trim()
      // 标准化稀有度：普通、魔法、稀有、传奇
      if (rarity === '普通' || rarity === 'Normal') {
        itemInfo.rarity = '普通'
      } else if (rarity === '魔法' || rarity === 'Magic') {
        itemInfo.rarity = '魔法'
      } else if (rarity === '稀有' || rarity === 'Rare') {
        itemInfo.rarity = '稀有'
      } else if (rarity === '传奇' || rarity === '傳奇' || rarity === 'Unique') {
        itemInfo.rarity = '传奇'
      } else {
        itemInfo.rarity = rarity
      }
    }
    else if (CORRUPTED_STATE_RE.test(line)) {
      itemInfo.isCorrupted = true
    }
    else if (UNMODIFIABLE_STATE_RE.test(line)) {
      itemInfo.isUnmodifiable = true
    }
    else if (isUnidentifiedStateLine(line)) {
      itemInfo.isUnidentified = true
    }
    else if (isMapCategory(itemInfo.category) && extractMapTier(line) > 0) {
      if (!itemInfo.mapTier) {
        itemInfo.mapTier = extractMapTier(line)
      }
      if (!baseNameFound) {
        itemInfo.baseName = line
        baseNameFound = true
      }
    }
    // 物品名称（在稀有度之后的第一行非空行，且不是分隔线，不是属性行）
    else if (isChartCategory(itemInfo.category) && /(?:海图|海圖|Chart)$/.test(line) && !line.includes(':')) {
      itemInfo.baseName = line
      itemInfo.name ||= line
      nameFound = true
      baseNameFound = true
    }
    else if (itemInfo.rarity && !nameFound && line && 
             !line.includes('--------') && 
             !line.includes(':') &&
             !isIgnoredTextLine(line) &&
             !NON_NAME_PROPERTY_RE.test(line)) {
      itemInfo.name = line
      nameFound = true
    }
    // 基底名称（在物品名称下方，且不是分隔线，不是属性行）
    else if (nameFound && !baseNameFound && line && 
             !line.includes('--------') && 
             !line.includes(':') &&
             !isIgnoredTextLine(line) &&
             !NON_NAME_PROPERTY_RE.test(line)) {
      itemInfo.baseName = line
      baseNameFound = true
    }
    // 海图形状
    else if (/^(?:海图形状|海圖形狀|Chart Shape)\s*[:：]/i.test(line)) {
      const match = line.match(/^(?:海图形状|海圖形狀|Chart Shape)\s*[:：]\s*(.+)$/i)
      if (match) itemInfo.chartShape = match[1].trim()
    }
    // 特殊品质
    else if (/^(?:Quality|品质|品質)\s*[（(][^（）()]+[）)]\s*[:：]/u.test(line)) {
      const match = line.match(/^((?:Quality|品质|品質)\s*[（(]([^（）()]+)[）)])\s*[:：]\s*\+?(\d+)%/u)
      if (match) {
        itemInfo.alternateQuality = {
          label: match[1].trim(),
          qualifier: match[2].trim(),
          value: parseInt(match[3], 10)
        }
      }
    }
    // 品质
    else if (/^(?:品质|品質)\s*[:：]/.test(line)) {
      const qualityMatch = line.match(/^(?:品质|品質)\s*[:：]\s*\+?(\d+)%/)
      if (qualityMatch) {
        itemInfo.quality = parseInt(qualityMatch[1])
      }
    }
    // 结界 / 保護 (Ward)
    else if (/^(?:结界|結界|保護|Ward)\s*[:：]/i.test(line)) {
      const wardMatch = line.match(/^(?:结界|結界|保護|Ward)\s*[:：]\s*(\d+)/i)
      if (wardMatch) {
        itemInfo.ward = parseInt(wardMatch[1])
      }
    }
    // 物品等级
    else if (/^(?:物品等级|物品等級)\s*[:：]/.test(line)) {
      const levelMatch = line.match(/^(?:物品等级|物品等級)\s*[:：]\s*(\d+)/)
      if (levelMatch) {
        itemInfo.level = parseInt(levelMatch[1])
      }
      seenItemLevel = true
    }
    else if (/^(?:区域等级|區域等級|地區等級)\s*[:：]/.test(line)) {
      const match = line.match(/^(?:区域等级|區域等級|地區等級)\s*[:：]\s*(\d+)/)
      if (match) itemInfo.areaLevel = parseInt(match[1])
    }
    else if (/^(?:物品数量|物品數量)\s*[:：]/.test(line)) {
      const match = line.match(/^(?:物品数量|物品數量)\s*[:：]\s*\+?(\d+)%/)
      if (match) itemInfo.itemQuantity = parseInt(match[1])
    }
    else if (/^物品稀有度\s*[:：]/.test(line)) {
      const match = line.match(/^物品稀有度\s*[:：]\s*\+?(\d+)%/)
      if (match) itemInfo.itemRarity = parseInt(match[1])
    }
    else if (/^(?:怪物群大小|怪群大小|群怪数量|群怪數量)\s*[:：]/.test(line)) {
      const match = line.match(/^(?:怪物群大小|怪群大小|群怪数量|群怪數量)\s*[:：]\s*\+?(\d+)%/)
      if (match) itemInfo.monsterPackSize = parseInt(match[1])
    }
    else if (/^(?:亡者硫磺|亡者硫酸)\s*[:：]/.test(line)) {
      const match = line.match(/^(?:亡者硫磺|亡者硫酸)\s*[:：]\s*\+?(\d+)%/)
      if (match) itemInfo.deadmanSulphur = parseInt(match[1])
    }
    else if (/^(?:异界掉落|異界掉落|輿圖掉落物|舆图掉落物|輿圖掉落|更多丝线|更多絲線|更多綢帶|更多绸带|更多地图|更多地圖|更多圣甲虫|更多聖甲蟲|更多通货|更多通貨|更多命运卡|更多命運卡)\s*[:：]/.test(line)) {
      const keys = {
        '异界掉落': 'atlasDrops',
        '異界掉落': 'atlasDrops',
        '輿圖掉落物': 'atlasDrops',
        '舆图掉落物': 'atlasDrops',
        '輿圖掉落': 'atlasDrops',
        '更多丝线': 'moreThreads',
        '更多絲線': 'moreThreads',
        '更多綢帶': 'moreThreads',
        '更多绸带': 'moreThreads',
        '更多地图': 'moreMaps',
        '更多地圖': 'moreMaps',
        '更多圣甲虫': 'moreScarabs',
        '更多聖甲蟲': 'moreScarabs',
        '更多通货': 'moreCurrency',
        '更多通貨': 'moreCurrency',
        '更多命运卡': 'moreDivinationCards',
        '更多命運卡': 'moreDivinationCards'
      }
      const match = line.match(/^([^:：]+)\s*[:：]\s*\+?(\d+)%/)
      if (match && keys[match[1].trim()]) itemInfo[keys[match[1].trim()]] = parseInt(match[2])
    }
    // 插槽信息
    else if (/^插槽\s*[:：]/.test(line)) {
      socketLine = line.replace(/^插槽\s*[:：]/, '').trim()
      itemInfo.sockets = socketLine
      // 解析插槽数量和颜色
      parseSockets(socketLine, itemInfo)
    }
    // 固有词缀 (implicit)
    else if (line.includes('(implicit)')) {
      const mod = line.replace(/\s*\(implicit\)\s*$/, '').trim()
      if (mod) {
        itemInfo.implicitMods.push(mod)
      }
    }
    // 工艺词缀 (crafted)
    else if (line.includes('(crafted)')) {
      const mod = line.replace(/\s*\(crafted\)\s*$/, '').trim()
      if (mod) {
        itemInfo.craftedMods.push(mod)
      }
    }
    // 显性词缀（普通词缀，不包含特殊标记）
    else if (isChartCategory(itemInfo.category) && !seenItemLevel && !itemInfo.areaName && line && !line.includes(':') && !isIgnoredTextLine(line) && !NON_NAME_PROPERTY_RE.test(line)) {
      itemInfo.areaName = line
    }
    else if (line && !line.includes('--------') && 
             !line.includes('(implicit)') && 
             !line.includes('(crafted)') &&
             !line.includes('(enchant)') &&
             !/^\{.*\}$/.test(line) &&
             !line.includes(':') &&
             line.length > 5) {
      // 排除一些明显不是词缀的行
      if ((!isChartCategory(itemInfo.category) || seenItemLevel) && !isIgnoredTextLine(line) && !NON_NAME_PROPERTY_RE.test(line)) {
        itemInfo.explicitMods.push(line)
      }
    }
  }

  if (!itemInfo.baseName && itemInfo.name && (itemInfo.rarity.replace(/\s/g, '') === '普通' || itemInfo.isUnidentified)) {
    const strippedBase = stripItemNameBasePrefixes(itemInfo.name, { isMap: isMapCategory(itemInfo.category) })
    if (strippedBase) itemInfo.baseName = strippedBase
  }

  return itemInfo
}

/**
 * 解析插槽信息
 * @param {string} socketText - 插槽文本，如 "R-R-R-R" 或 "R-B G"
 */
function parseSockets(socketText, itemInfo) {
  if (!socketText) return

  // 统计颜色
  const colors = socketText.split(/\s+/)
  let totalSockets = 0
  let maxLinks = 1

  colors.forEach(group => {
    const sockets = group.split('-')
    const groupLength = sockets.length
    totalSockets += groupLength
    
    // 计算最大连接数
    if (groupLength > maxLinks) {
      maxLinks = groupLength
    }

    // 统计颜色
    sockets.forEach(socket => {
      if (socket === 'R') itemInfo.socketsColors.red++
      else if (socket === 'G') itemInfo.socketsColors.green++
      else if (socket === 'B') itemInfo.socketsColors.blue++
    })
  })

  itemInfo.socketsCount = totalSockets
  itemInfo.links = maxLinks
}

/**
 * 检查物品是否匹配词缀要求
 * @param {Object} itemInfo - 物品信息
 * @param {Array} requiredAffixes - 必选词缀列表
 * @param {Array} selectedAffixes - 挑选词缀列表
 * @param {number} selectedCount - 需要匹配的挑选词缀数量
 * @returns {boolean} 是否匹配
 */
export function matchAffixes(itemInfo, requiredAffixes, selectedAffixes, selectedCount) {
  if (!itemInfo) return false

  const allMods = [
    ...itemInfo.implicitMods,
    ...itemInfo.explicitMods,
    ...itemInfo.craftedMods
  ]

  // 检查必选词缀
  if (requiredAffixes && requiredAffixes.length > 0) {
    const required = requiredAffixes.filter(affix => affix && affix.trim())
    if (required.length > 0) {
      const matchedRequired = required.filter(req => 
        allMods.some(mod => mod.includes(req))
      )
      if (matchedRequired.length !== required.length) {
        return false
      }
    }
  }

  // 检查挑选词缀
  if (selectedAffixes && selectedAffixes.length > 0 && selectedCount > 0) {
    const selected = selectedAffixes.filter(affix => affix && affix.trim())
    if (selected.length > 0) {
      const matchedSelected = selected.filter(sel => 
        allMods.some(mod => mod.includes(sel))
      )
      if (matchedSelected.length < selectedCount) {
        return false
      }
    }
  }

  return true
}

/**
 * 检查插槽是否匹配要求
 * @param {Object} itemInfo - 物品信息
 * @param {Object} socketConfig - 插槽配置
 * @param {Object} linkConfig - 连接配置
 * @param {Object} colorConfig - 颜色配置
 * @returns {boolean} 是否匹配
 */
export function matchSockets(itemInfo, socketConfig, linkConfig, colorConfig) {
  if (!itemInfo) return false

  // 检查插槽数量
  if (socketConfig && socketConfig.enabled) {
    if (itemInfo.socketsCount < socketConfig.count) {
      return false
    }
  }

  // 检查连接数
  if (linkConfig && linkConfig.enabled) {
    if (itemInfo.links < linkConfig.count) {
      return false
    }
  }

  // 检查颜色
  if (colorConfig && colorConfig.enabled) {
    if (itemInfo.socketsColors.red < colorConfig.red ||
        itemInfo.socketsColors.green < colorConfig.green ||
        itemInfo.socketsColors.blue < colorConfig.blue) {
      return false
    }
  }

  return true
}
