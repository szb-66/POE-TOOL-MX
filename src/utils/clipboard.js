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
    deadmanSulphur: 0,
    atlasDrops: 0,
    moreThreads: 0,
    moreMaps: 0,
    moreScarabs: 0,
    moreCurrency: 0,
    moreDivinationCards: 0,
    isCorrupted: false,     // 是否已腐化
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
    '在私人地图装置',
    '放入一个物品',
    '出售获得通货',
    '航行词缀将在完成测绘后揭示',
    'Voyage Modifier will be revealed once Charted',
    '将此物品带给瓦莱丽',
    '海图形状：',
    '海图形状:',
    '已腐化',
    '裂界者物品',
    '塑界者物品',
    '圣战者物品',
    '救赎者物品',
    '狩猎者物品',
    '督军物品',
    '只能使用',
    '无法使用',
    '无法拥有',
    '地图阶级:',
    '物品数量:',
    '物品稀有度:',
    '怪物群大小:',
    '区域等级:',
    '亡者硫磺:',
    '更多地图:',
    '更多圣甲虫:',
    '更多丝线:',
    '异界掉落:',
    '更多通货:',
    '更多命运卡:',
    '获得黄金:',
    '地图掉落几率:',
    '腐化物品几率:',
    '怪物等级:',
    '品质:',
    '护甲:',
    '闪避值:',
    '能量护盾:',
    '结界:',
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
    '回忆束丝:',
    '需求:',
    '等级:',
    '力量:',
    '敏捷:',
    '智慧:',
    '--------'
  ]
  const isMapCategory = (category) => category === '异界地图' || category === '地图' || category === '異界地圖' || category === '地圖'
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
    if (/^物品阶级[：:]/.test(line)) {
      const match = line.match(/^物品阶级[：:]\s*([0-9]+)\s*$/)
      const itemTier = match ? Number(match[1]) : 0
      if (Number.isSafeInteger(itemTier) && itemTier > 0) itemInfo.itemTier = itemTier
      continue
    }
    
    // 物品类别
    if (line.startsWith('物品类别:')) {
      itemInfo.category = line.replace('物品类别:', '').trim()
    }
    // 稀有度
    else if (line.startsWith('稀 有 度:') || line.startsWith('稀有度:')) {
      const rarity = line.replace(/稀\s*有\s*度:/, '').trim()
      // 标准化稀有度：普通、魔法、稀有、传奇
      if (rarity === '普通' || rarity === 'Normal') {
        itemInfo.rarity = '普通'
      } else if (rarity === '魔法' || rarity === 'Magic') {
        itemInfo.rarity = '魔法'
      } else if (rarity === '稀有' || rarity === 'Rare') {
        itemInfo.rarity = '稀有'
      } else if (rarity === '传奇' || rarity === 'Unique') {
        itemInfo.rarity = '传奇'
      } else {
        itemInfo.rarity = rarity
      }
    }
    else if (line === '已腐化' || line.includes('已腐化')) {
      itemInfo.isCorrupted = true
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
    else if (itemInfo.category === '海图' && /(?:海图|Chart)$/.test(line) && !line.includes(':')) {
      itemInfo.baseName = line
      itemInfo.name ||= line
      nameFound = true
      baseNameFound = true
    }
    else if (itemInfo.rarity && !nameFound && line && 
             !line.includes('--------') && 
             !line.includes(':') &&
             !isIgnoredTextLine(line) &&
             !line.match(/^需求:|^等级:|^力量:|^敏捷:|^智慧:|^护甲:|^物理伤害:|^攻击暴击率:|^每秒攻击次数:|^品质:|^物品等级:|^插槽:/)) {
      itemInfo.name = line
      nameFound = true
    }
    // 基底名称（在物品名称下方，且不是分隔线，不是属性行）
    else if (nameFound && !baseNameFound && line && 
             !line.includes('--------') && 
             !line.includes(':') &&
             !isIgnoredTextLine(line) &&
             !line.match(/^需求:|^等级:|^力量:|^敏捷:|^智慧:|^护甲:|^物理伤害:|^攻击暴击率:|^每秒攻击次数:|^品质:|^物品等级:|^插槽:/)) {
      itemInfo.baseName = line
      baseNameFound = true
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
    else if (line.includes('品质:')) {
      const qualityMatch = line.match(/品质:\s*\+?(\d+)%/)
      if (qualityMatch) {
        itemInfo.quality = parseInt(qualityMatch[1])
      }
    }
    // 物品等级
    else if (line.includes('物品等级:')) {
      const levelMatch = line.match(/物品等级:\s*(\d+)/)
      if (levelMatch) {
        itemInfo.level = parseInt(levelMatch[1])
      }
      seenItemLevel = true
    }
    else if (line.includes('区域等级:')) {
      const match = line.match(/区域等级:\s*(\d+)/)
      if (match) itemInfo.areaLevel = parseInt(match[1])
    }
    else if (line.includes('物品数量:')) {
      const match = line.match(/物品数量:\s*\+?(\d+)%/)
      if (match) itemInfo.itemQuantity = parseInt(match[1])
    }
    else if (line.includes('物品稀有度:')) {
      const match = line.match(/物品稀有度:\s*\+?(\d+)%/)
      if (match) itemInfo.itemRarity = parseInt(match[1])
    }
    else if (line.includes('怪物群大小:')) {
      const match = line.match(/怪物群大小:\s*\+?(\d+)%/)
      if (match) itemInfo.monsterPackSize = parseInt(match[1])
    }
    else if (line.includes('亡者硫磺:')) {
      const match = line.match(/亡者硫磺:\s*\+?(\d+)%/)
      if (match) itemInfo.deadmanSulphur = parseInt(match[1])
    }
    else if (/^(?:异界掉落|更多丝线|更多地图|更多圣甲虫|更多通货|更多命运卡):/.test(line)) {
      const keys = { '异界掉落': 'atlasDrops', '更多丝线': 'moreThreads', '更多地图': 'moreMaps', '更多圣甲虫': 'moreScarabs', '更多通货': 'moreCurrency', '更多命运卡': 'moreDivinationCards' }
      const match = line.match(/^([^:]+):\s*\+?(\d+)%/)
      if (match) itemInfo[keys[match[1]]] = parseInt(match[2])
    }
    // 插槽信息
    else if (line.startsWith('插槽:')) {
      socketLine = line.replace('插槽:', '').trim()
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
    else if (itemInfo.category === '海图' && !seenItemLevel && !itemInfo.areaName && line && !line.includes(':')) {
      itemInfo.areaName = line
    }
    else if (line && !line.includes('--------') && 
             !line.includes('(implicit)') && 
             !line.includes('(crafted)') &&
             !line.includes('(enchant)') &&
             !line.includes(':') &&
             line.length > 5) {
      // 排除一些明显不是词缀的行
      if ((itemInfo.category !== '海图' || seenItemLevel) && !isIgnoredTextLine(line) && !line.match(/^需求:|^等级:|^力量:|^敏捷:|^智慧:|^护甲:|^物理伤害:|^攻击暴击率:|^每秒攻击次数:/)) {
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
