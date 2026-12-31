import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { findBeastCatalogEntry } from '../../../shared/beastMarketCatalog.js'
import { normalizeNameKey } from '../stashValuation/priceProvider.js'

const STACK_SIZE_LINE_RE = /^(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)/im
const AREA_LEVEL_LINE_RE = /^(?:区域等级|區域等級|Area Level)\s*[:：]\s*(\d+)/im

const BEAST_SERVER_SLUG_OVERRIDES = Object.freeze({
  Craicic_Croaker: 'craicic-chimeral'
})

function slugifyCrowdsourcedKeyPart(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

function resolveBeastCrowdsourcedKeysFromEntry(beast, nameKeys = []) {
  const keys = []
  const add = (k) => {
    const clean = String(k || '').trim()
    if (clean && !keys.includes(clean)) keys.push(clean)
  }
  if (beast) {
    const overrideSlug = BEAST_SERVER_SLUG_OVERRIDES[beast.id]
    if (overrideSlug) add(`beast:${overrideSlug}`)
    const slugFromId = slugifyCrowdsourcedKeyPart(beast.id)
    if (slugFromId) add(`beast:${slugFromId}`)
    const slugFromEn = slugifyCrowdsourcedKeyPart(beast.enName)
    if (slugFromEn) add(`beast:${slugFromEn}`)
    add(`beast:${beast.id}`)
    add(`beast:${String(beast.id).toLowerCase()}`)
    add(`exact:beast:${beast.cnName}`)
    add(`exact:invitation:${beast.cnName}`)
  }
  for (const nk of nameKeys) {
    const slug = slugifyCrowdsourcedKeyPart(nk)
    if (slug) add(`beast:${slug}`)
    add(`exact:beast:${nk}`)
    add(`exact:invitation:${nk}`)
  }
  return keys
}

// 盲盒暗金名称 -> unid:<slug>（不含守望之眼，守望之眼严格按 ilvl 85 / 86+ 分桶）
const UNID_BLINDBOX_NAME_TO_KEY = Object.freeze({
  '崇高愿景': 'unid:sublime-vision',
  '崇高願景': 'unid:sublime-vision',
  'sublime vision': 'unid:sublime-vision',
  '无所遁形': 'unid:impossible-escape',
  '無所遁形': 'unid:impossible-escape',
  'impossible escape': 'unid:impossible-escape',
  '禁断之肉': 'unid:forbidden-flesh',
  '禁斷之肉': 'unid:forbidden-flesh',
  '禁忌血肉': 'unid:forbidden-flesh',
  'forbidden flesh': 'unid:forbidden-flesh',
  '禁断之火': 'unid:forbidden-flame',
  '禁斷之火': 'unid:forbidden-flame',
  '禁忌火焰': 'unid:forbidden-flame',
  'forbidden flame': 'unid:forbidden-flame',
  '命运的拘束': 'unid:bound-by-destiny',
  '命運的拘束': 'unid:bound-by-destiny',
  'bound by destiny': 'unid:bound-by-destiny',
  '再造恶意': 'unid:reclaimed-malevolence',
  '再造惡意': 'unid:reclaimed-malevolence',
  'reclaimed malevolence': 'unid:reclaimed-malevolence',
  '禁断的军帽': 'unid:forbidden-shako',
  '禁斷的軍帽': 'unid:forbidden-shako',
  'forbidden shako': 'unid:forbidden-shako',
  '意义的光辉': 'unid:the-light-of-meaning',
  '意義的光輝': 'unid:the-light-of-meaning',
  'the light of meaning': 'unid:the-light-of-meaning',
  '君主之肤': 'unid:skin-of-the-lords',
  '君主之膚': 'unid:skin-of-the-lords',
  'skin of the lords': 'unid:skin-of-the-lords',
  '天神之音': 'unid:voices',
  'voices': 'unid:voices',
  '妄想症': 'unid:megalomaniac',
  'megalomaniac': 'unid:megalomaniac',
  '浮华': 'unid:the-adorned',
  '浮華': 'unid:the-adorned',
  'the adorned': 'unid:the-adorned',
  '恐惧之平衡': 'unid:the-balance-of-terror',
  '恐懼之平衡': 'unid:the-balance-of-terror',
  'the balance of terror': 'unid:the-balance-of-terror',
  '悖论': 'unid:paradoxica',
  '悖論': 'unid:paradoxica',
  'paradoxica': 'unid:paradoxica',
  '奥尔之兴': 'unid:auls-uprising',
  '奧爾之興': 'unid:auls-uprising',
  "aul's uprising": 'unid:auls-uprising',
  '人格分裂': 'unid:split-personality',
  'split personality': 'unid:split-personality',
  '库勒马克藤杖': 'unid:cane-of-kulemak',
  '庫勒馬克藤杖': 'unid:cane-of-kulemak',
  'cane of kulemak': 'unid:cane-of-kulemak',
  '隐逝': 'unid:impresence',
  '隱逝': 'unid:impresence',
  'impresence': 'unid:impresence',
  '泯光寿衣': 'unid:shroud-of-the-lightless',
  '泯光壽衣': 'unid:shroud-of-the-lightless',
  'shroud of the lightless': 'unid:shroud-of-the-lightless',
  '光彩夺目': 'unid:glorious-vanity',
  '光彩奪目': 'unid:glorious-vanity',
  'glorious vanity': 'unid:glorious-vanity',
  '致命的骄傲': 'unid:lethal-pride',
  '致命的驕傲': 'unid:lethal-pride',
  'lethal pride': 'unid:lethal-pride',
  '残酷的约束': 'unid:brutal-restraint',
  '殘酷的約束': 'unid:brutal-restraint',
  'brutal restraint': 'unid:brutal-restraint',
  '好战的信仰': 'unid:militant-faith',
  '好戰的信仰': 'unid:militant-faith',
  'militant faith': 'unid:militant-faith',
  '优雅的狂妄': 'unid:elegant-hubris',
  '優雅的狂妄': 'unid:elegant-hubris',
  'elegant hubris': 'unid:elegant-hubris',
  '英勇悲剧': 'unid:heroic-tragedy',
  '英勇悲劇': 'unid:heroic-tragedy',
  'heroic tragedy': 'unid:heroic-tragedy'
})

const WATCHERS_EYE_NAMES = new Set(["watcher's eye", '守望之眼', '看守之眼'])
const CORRUPTED_UNID_BLINDBOX_KEYS = new Set(['unid:the-adorned', 'unid:skin-of-the-lords'])

// 100% 全游戏唯一暗金底材（无需名称即可确定未鉴定盲盒）
const UNIQUE_BASE_ONLY_UNID_KEY = Object.freeze({
  '大型星团珠宝': 'unid:voices',
  '大型星團珠寶': 'unid:voices',
  'large cluster jewel': 'unid:voices',
  '中型星团珠宝': 'unid:megalomaniac',
  '中型星團珠寶': 'unid:megalomaniac',
  'medium cluster jewel': 'unid:megalomaniac',
  '瓦尔细剑': 'unid:paradoxica',
  '瓦爾細劍': 'unid:paradoxica',
  'vaal rapier': 'unid:paradoxica'
})

const T17_MAP_NAME_TO_KEY = Object.freeze({
  '堡垒': 'map:fortress',
  '堡壘': 'map:fortress',
  'fortress': 'map:fortress',
  'fortress map': 'map:fortress',
  '灵祭塔庙': 'map:ziggurat',
  '靈祭塔廟': 'map:ziggurat',
  'ziggurat': 'map:ziggurat',
  'ziggurat map': 'map:ziggurat',
  '憎恶': 'map:abomination',
  '憎惡': 'map:abomination',
  'abomination': 'map:abomination',
  'abomination map': 'map:abomination',
  '城塞': 'map:citadel',
  'citadel': 'map:citadel',
  'citadel map': 'map:citadel',
  '圣殿': 'map:sanctuary',
  '聖殿': 'map:sanctuary',
  'sanctuary': 'map:sanctuary',
  'sanctuary map': 'map:sanctuary',
  '梦魇地图': 'map:nightmare',
  '夢魘地圖': 'map:nightmare',
  'nightmare map': 'map:nightmare'
})

const T17_SHARED_CROWDSOURCED_KEYS = Object.freeze([
  'map:fortress',
  'map:ziggurat',
  'map:abomination',
  'map:citadel',
  'map:sanctuary',
  'map:nightmare'
])

const LOGBOOK_FACTION_PATTERNS = Object.freeze([
  { id: 'mercenaries', statId: 'pseudo.pseudo_logbook_faction_mercenaries', pattern: /黑镰佣兵|黑鐮傭兵|black scythe mercenaries/i },
  { id: 'knights', statId: 'pseudo.pseudo_logbook_faction_knights', pattern: /烈日骑士|烈日騎士|knights of the sun/i },
  { id: 'druids', statId: 'pseudo.pseudo_logbook_faction_druids', pattern: /裂环祭司|裂環祭司|druids of the broken circle/i }
])

const GEM_VARIANT_KEY_RE = /^gem:([a-z0-9-]+):l(\d+):q(\d+):c([01])(?::d(alt_[xyz]))?$/i

const STANDARD_STACKABLE_CATEGORIES = new Set([
  'currency',
  'fragment',
  'scarab',
  'essence',
  'fossil',
  'oil',
  'delirium',
  'divination',
  'catalyst',
  'seasonal',
  'invitation'
])

const HIGH_VOLATILITY_STACKABLE_NAMES = new Set([
  'mirror of kalandra',
  '卡兰德的魔镜',
  '卡蘭德的魔鏡',
  '魔镜',
  '魔鏡',
  'mirror shard',
  '卡兰德的魔镜碎片',
  '卡蘭德的魔鏡碎片',
  '魔镜碎片',
  '魔鏡碎片',
  "hinekora's lock",
  '辛格拉的发辫',
  '辛格拉的髮辮',
  '悉妮蔻拉的发丝',
  '悉妮蔻拉的髮絲',
  '辛格拉发丝',
  '辛格拉的发丝',
  '辛格拉的锁',
  '辛格拉的鎖',
  'house of mirrors',
  '明镜',
  '明鏡',
  '明镜殿',
  '明鏡殿',
  'the apothecary',
  '药剂师',
  '藥劑師',
  'unrequited love',
  '一厢情愿',
  '一廂情願',
  '单相思',
  '單相思',
  "valdo's puzzle box",
  '瓦尔多的谜之匣',
  '瓦爾多的謎之匣',
  '瓦尔多的谜盒',
  '瓦爾多的謎盒',
  'the insane cat',
  '失智猫咪',
  '失智貓咪',
  '疯狂之猫',
  '瘋狂之貓',
  'the immortal',
  '永恒不朽',
  '永恆不朽',
  'the doctor',
  '疯医',
  '瘋醫',
  'the fiend',
  '劣魔',
  'the demon',
  '恶魔',
  '惡魔',
  'seven years bad luck',
  '七年厄运',
  '七年厄運',
  'the price of devotion',
  '虔诚的代价',
  '虔誠的代價',
  'reflecting mist',
  '倒映薄雾',
  '倒映薄霧',
  'fracturing orb',
  '破溃宝珠',
  '破潰寶珠'
])

const HIGH_VOLATILITY_UNIQUE_NAMES = new Set([
  "watcher's eye",
  '守望之眼',
  '看守之眼',
  'voices',
  '天神之音',
  '先祖回音',
  '先祖之声',
  '先祖之聲',
  'megalomaniac',
  '妄想症',
  'forbidden flame',
  '禁断之火',
  '禁斷之火',
  '禁忌之火',
  '禁忌火焰',
  'forbidden flesh',
  '禁断之肉',
  '禁斷之肉',
  '禁忌血肉',
  '禁忌之肉',
  'thread of hope',
  '希望之线',
  '希望之線',
  '希望之絃',
  'sublime vision',
  '崇高愿景',
  '崇高願景',
  'impossible escape',
  '无所遁形',
  '無所遁形',
  '无路可逃',
  '無路可逃',
  'bound by destiny',
  '命运的拘束',
  '命運的拘束',
  'the light of meaning',
  '意义的光辉',
  '意義的光輝',
  'reclaimed malevolence',
  '再造恶意',
  '再造惡意',
  'forbidden shako',
  '禁断的军帽',
  '禁斷的軍帽',
  '禁断军帽',
  '禁斷軍帽',
  'replica forbidden shako',
  '禁断的军帽【仿品】',
  '禁斷的軍帽【仿品】',
  'skin of the lords',
  '君主之肤',
  '君主之膚',
  'skin of the loyal',
  '忠诚之肤',
  '忠誠之膚',
  'timeless jewel',
  '永恒珠宝',
  '永恆珠寶',
  'glorious vanity',
  '光彩夺目',
  '光彩奪目',
  'lethal pride',
  '致命的骄傲',
  '致命的驕傲',
  'brutal restraint',
  '残酷的约束',
  '殘酷的約束',
  '残酷的纪律',
  '殘酷的紀律',
  'militant faith',
  '好战的信仰',
  '好戰的信仰',
  '激进的信仰',
  '激進的信仰',
  'elegant hubris',
  '优雅的狂妄',
  '優雅的狂妄',
  'heroic tragedy',
  '英勇悲剧',
  '英勇悲劇',
  'grand spectrum',
  '聚光之石',
  '巨光谱',
  '巨光譜',
  "ventor's gamble",
  '赌神芬多',
  '賭神芬多',
  'mageblood',
  '法师之血',
  '法師之血',
  '魔血',
  '法血',
  'headhunter',
  '猎首',
  '獵首',
  'replica headhunter',
  '猎首【仿品】',
  '獵首【仿品】',
  'original sin',
  '原初之罪',
  '原罪',
  'progenesis',
  '茁育助长',
  '茁育助長',
  '再生的罪恶',
  '再生的罪惡',
  '初生',
  'nimis',
  '尼米斯',
  "kalandra's touch",
  '卡兰德之触',
  '卡蘭德之觸',
  'that which was taken',
  '剥夺之念',
  '剝奪之念',
  '被夺之物',
  '被奪之物',
  'the adorned',
  '浮华',
  '浮華',
  '璀璨之珠',
  'the balance of terror',
  '恐惧之平衡',
  '恐懼之平衡',
  '恐怖平衡',
  'impresence',
  '隐逝',
  '隱逝',
  '无形之影',
  '無形之影',
  'split personality',
  '人格分裂',
  "precursor's emblem",
  '先驱的纹章',
  '先驅的紋章',
  'paradoxica',
  '悖论',
  '悖論',
  'shroud of the lightless',
  '泯光寿衣',
  '泯光壽衣',
  'the perandus pact',
  '普兰德斯契约',
  '普蘭德斯契約',
  'the utmost',
  '临峰',
  '臨峰',
  'stranglegasp',
  '绞杀之息',
  '絞殺之息'
])

const ANCHOR_CURRENCY_NAMES = new Set([
  'chaos orb',
  'divine orb',
  '混沌石',
  '神圣石',
  '神聖石'
])

const CACHE_AGED_MS = 6 * 60 * 60 * 1000
const HIGH_VALUE_STACKABLE_DIVINE_THRESHOLD = 50

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function finiteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function roundPrice(value) {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 100) return Number(value.toFixed(1))
  if (value >= 10) return Number(value.toFixed(2))
  if (value >= 1) return Number(value.toFixed(2))
  return Number(value.toFixed(4))
}

function linkBucket(links) {
  const count = Number(links) || 0
  if (count >= 6) return 6
  if (count === 5) return 5
  return 0
}

export function extractStackSizeFromItemText(rawText = '') {
  const text = String(rawText || '')
  if (!text) return 1
  const match = text.match(STACK_SIZE_LINE_RE)
  if (!match) return 1
  const numeric = Number(String(match[1] || '').replace(/,/g, ''))
  if (!Number.isFinite(numeric) || numeric < 1) return 1
  return Math.min(1_000_000, Math.floor(numeric))
}

function collectNameKeys(values = []) {
  const keys = []
  const seen = new Set()
  const add = (raw) => {
    const text = String(raw || '').trim()
    if (!text) return
    const key = normalizeNameKey(text)
    if (key && !seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
    const stripped = stripItemNameDecorations(text, { stripFullwidthBrackets: true })
    const strippedKey = normalizeNameKey(stripped)
    if (strippedKey && !seen.has(strippedKey)) {
      seen.add(strippedKey)
      keys.push(strippedKey)
    }
  }
  for (const value of values) add(value)
  return keys
}

function isUniqueRarity(rarity) {
  const text = String(rarity || '').replace(/\s/g, '').toLowerCase()
  return text === '传奇' || text === '傳奇' || text === 'unique' || text === 'uniquefoil'
}

function isMagicOrRareRarity(rarity) {
  const text = String(rarity || '').replace(/\s/g, '').toLowerCase()
  return text === '稀有' || text === '魔法' || text === 'rare' || text === 'magic'
}

function isGemModel(model) {
  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  if (officialCategory.startsWith('gem')) return true
  const rawCategory = String(model?.item?.category || '').toLowerCase()
  if (rawCategory.includes('宝石') || rawCategory.includes('寶石') || rawCategory.includes('gem')) return true
  const rarity = String(model?.item?.rarity || '').replace(/\s/g, '').toLowerCase()
  return rarity === '技能宝石' || rarity === '技能寶石' || rarity === 'gem'
}

function isMapModel(model) {
  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  if (officialCategory === 'map') return true
  if (Number(model?.item?.mapTier) > 0) return true
  const rawCategory = String(model?.item?.category || '').toLowerCase()
  return rawCategory === '异界地图' || rawCategory === '異界地圖' || rawCategory === '地图' || rawCategory === 'maps'
}

function isCapturedBeastModel(model, nameKeys = []) {
  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  if (officialCategory === 'monster.beast') return true
  const rawCategory = String(model?.item?.category || '').trim()
  if (rawCategory === '已捕获野兽' || rawCategory === '物品化魔物') return true
  const candidates = [
    model?.identity?.type,
    model?.identity?.name,
    model?.item?.baseType,
    model?.item?.name
  ].filter(Boolean)
  for (const cand of candidates) {
    if (findBeastCatalogEntry(cand)) return true
  }
  for (const key of nameKeys) {
    if (findBeastCatalogEntry(key)) return true
  }
  return false
}

function isExcludedNonStackableModel(model) {
  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  if (
    officialCategory === 'chart'
    || officialCategory === 'logbook'
    || officialCategory === 'viscera'
    || officialCategory === 'sanctum.relic'
    || officialCategory.startsWith('weapon.')
    || officialCategory.startsWith('armour.')
    || officialCategory.startsWith('accessory.')
    || officialCategory.startsWith('jewel')
    || officialCategory.startsWith('flask')
    || officialCategory.startsWith('heist')
    || officialCategory.startsWith('gem')
  ) {
    return true
  }
  if (model?.identity?.discriminator === 'mercenary_warrant') return true
  if (model?.mercenarySkillGroups?.length > 0) return true
  return false
}

function pickConservativeCandidate(candidates) {
  if (!candidates.length) return null
  const reliable = candidates.filter((entry) => !entry.lowConfidence)
  const pool = reliable.length > 0 ? reliable : candidates
  const plain = pool.filter((entry) => !entry.variant)
  if (plain.length > 0) {
    plain.sort((a, b) => (b.listingCount || 0) - (a.listingCount || 0))
    return plain[0]
  }
  const sorted = [...pool].sort((a, b) => a.chaosValue - b.chaosValue)
  return sorted[0]
}

function isHighVolatilityStackable({ entry, nameKeys, unitChaos, chaosPerDivine }) {
  for (const key of nameKeys) {
    if (HIGH_VOLATILITY_STACKABLE_NAMES.has(key)) return true
  }
  const entryNameKey = normalizeNameKey(entry?.name)
  const entryEnKey = normalizeNameKey(entry?.engname)
  if (HIGH_VOLATILITY_STACKABLE_NAMES.has(entryNameKey) || HIGH_VOLATILITY_STACKABLE_NAMES.has(entryEnKey)) {
    return true
  }
  if (chaosPerDivine > 0 && unitChaos >= chaosPerDivine * HIGH_VALUE_STACKABLE_DIVINE_THRESHOLD) {
    return true
  }
  return false
}

function isHighVolatilityUnique({ entry, nameKeys }) {
  for (const key of nameKeys) {
    if (HIGH_VOLATILITY_UNIQUE_NAMES.has(key)) return true
  }
  const entryNameKey = normalizeNameKey(entry?.name)
  return HIGH_VOLATILITY_UNIQUE_NAMES.has(entryNameKey)
}

export function resolveConfidenceForEntry(entry, {
  catalog = null,
  kind = 'stackable',
  highVolatility = false,
  corrupted = false,
  unidentifiedBlindbox = false,
  approximateMatch = false,
  approximateVariantLabel = '',
  now = Date.now()
} = {}) {
  const source = String(entry?.source || '')
  const depthScore = finiteNumber(entry?.depthScore, null)
  const bidChaos = positiveFinite(entry?.bidChaos)
  const askChaos = positiveFinite(entry?.askChaos)
  const listingCount = finiteNumber(entry?.listingCount, null)
  const samples = finiteNumber(entry?.samples, null)
  const reporters = finiteNumber(entry?.reporters, null)
  const fetchedAt = Number(catalog?.fetchedAt) || 0
  const cacheAgeMs = fetchedAt > 0 && now >= fetchedAt ? now - fetchedAt : 0
  const isAnchor = ANCHOR_CURRENCY_NAMES.has(normalizeNameKey(entry?.name))
    || ANCHOR_CURRENCY_NAMES.has(normalizeNameKey(entry?.engname))

  if (kind === 'unique' && !unidentifiedBlindbox && (highVolatility || corrupted)) {
    return {
      level: 'low',
      label: '低置信',
      reason: corrupted ? '已腐化传奇价格受基底词缀影响大，以实时挂单为准' : '该传奇词缀浮动极大，以实时挂单为准'
    }
  }

  if (source === 'cn-price-db:currency') {
    if (catalog?.currencyIsStale) {
      return { level: 'low', label: '低置信', reason: '国服通货行情源暂未刷新，当前为历史缓存快照' }
    }
    if (entry?.lowConfidence || (depthScore !== null && depthScore < 2)) {
      return { level: 'low', label: '低置信', reason: '盘口挂单深度偏薄，成交价可能波动较大' }
    }
    if (isAnchor) {
      return { level: 'high', label: '高置信', reason: '核心基准通货，行情深度稳定' }
    }
    if (depthScore !== null) {
      if (depthScore >= 5) {
        return { level: 'high', label: '高置信', reason: `盘口深度充足（深度 ${depthScore}）` }
      }
      return { level: 'medium', label: '中置信', reason: `盘口深度中等（深度 ${depthScore}）` }
    }
    if (bidChaos && askChaos && askChaos >= bidChaos) {
      const spreadRatio = (askChaos - bidChaos) / askChaos
      if (spreadRatio <= 0.2) {
        return { level: 'high', label: '高置信', reason: '买卖双边报价紧密' }
      }
      return { level: 'medium', label: '中置信', reason: '买卖价差中等，建议结合挂单参考' }
    }
    return { level: 'medium', label: '中置信', reason: '国服价格库常规行情快照' }
  }

  if (source === 'crowdsourced' || source === 'cn-price-db:crowdsourced') {
    const rawConf = String(entry?.crowdsourcedConfidence || entry?.confidence || '').trim().toLowerCase()
    const sampleCount = samples ?? listingCount
    if (
      rawConf === 'single_reporter'
      || rawConf === 'low'
      || entry?.lowConfidence
      || approximateMatch
      || (sampleCount !== null && sampleCount < 3)
      || (source === 'cn-price-db:crowdsourced' && reporters !== null && reporters < 2)
    ) {
      return {
        level: 'low',
        label: '低置信',
        reason: approximateMatch
          ? (approximateVariantLabel ? `按 ${approximateVariantLabel} 估算` : '按相近档位估算，样本有限')
          : '众包观测样本较少，建议以实时挂单为准'
      }
    }
    if (kind === 'stackable' && ((sampleCount !== null && sampleCount >= 10) || (reporters !== null && reporters >= 5))) {
      return { level: 'high', label: '高置信', reason: '多用户近期众包观测样本充足' }
    }
    return { level: 'medium', label: '中置信', reason: '基于近期众包挂单中位数估算' }
  }

  if (source === 'poe.ninja:exchange') {
    if (entry?.lowConfidence) {
      return { level: 'low', label: '低置信', reason: 'poe.ninja 成交量偏低，仅供参考' }
    }
    if (cacheAgeMs > CACHE_AGED_MS) {
      return { level: 'medium', label: '中置信', reason: '本地行情缓存时间较久，可结合实时挂单核对' }
    }
    return { level: 'high', label: '高置信', reason: 'poe.ninja 交易所高流动性实时报价' }
  }

  // poe.ninja:stash:* 或其他来源
  if (entry?.lowConfidence || approximateMatch || (listingCount !== null && listingCount < 3)) {
    return {
      level: 'low',
      label: '低置信',
      reason: approximateMatch
        ? (approximateVariantLabel ? `按 ${approximateVariantLabel} 估算` : '按相近等级/品质档位估算')
        : '在售样本较少，价格波动可能较大'
    }
  }
  if (kind === 'stackable' && (listingCount === null || listingCount >= 10)) {
    return { level: 'high', label: '高置信', reason: '标准化物品行情样本充足' }
  }
  if (listingCount !== null && listingCount >= 25 && cacheAgeMs <= CACHE_AGED_MS) {
    return { level: 'high', label: '高置信', reason: `在售样本充足（${listingCount} 条）` }
  }
  return { level: 'medium', label: '中置信', reason: '基于行情均价估算，具体请以词缀挂单为准' }
}

function resolveUpdatedAt(catalog, entry) {
  const candidates = [
    entry?.lastObservedAt,
    entry?.updatedAt,
    catalog?.currencyCleanedAt,
    catalog?.snapshotGeneratedAt,
    catalog?.updatedAt
  ]
  for (const raw of candidates) {
    const value = String(raw || '').trim()
    if (value && Number.isFinite(Date.parse(value))) return value
  }
  const fetchedAt = Number(catalog?.fetchedAt)
  if (Number.isFinite(fetchedAt) && fetchedAt > 0) return new Date(fetchedAt).toISOString()
  return ''
}

function adaptCrowdsourcedEntry(raw, fallbackCategory = 'other') {
  if (!raw || typeof raw !== 'object') return null
  const chaosValue = positiveFinite(raw.chaosValue ?? raw.chaos)
  if (!chaosValue) return null
  const rawConf = String(raw.confidence || 'crowdsourced').trim().toLowerCase()
  const sellerCount = finiteNumber(raw.sellerCount, null)
  const reporterCount = finiteNumber(raw.reporterCount, null)
  return {
    name: String(raw.nameZh || raw.nameEn || raw.itemKey || '').trim(),
    engname: String(raw.nameEn || '').trim(),
    category: String(raw.category || fallbackCategory || 'other').trim() || fallbackCategory,
    chaosValue,
    change7d: finiteNumber(raw.change7d, null),
    listingCount: sellerCount ?? reporterCount,
    samples: sellerCount,
    reporters: reporterCount,
    crowdsourcedConfidence: rawConf,
    lowConfidence: rawConf === 'single_reporter' || rawConf === 'low',
    lastObservedAt: String(raw.updatedAt || raw.lastObservedAt || '').trim(),
    source: 'crowdsourced'
  }
}

function parseEntryTimestampMs(entry) {
  const raw = String(entry?.lastObservedAt || entry?.updatedAt || '').trim()
  if (!raw) return 0
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

function getCrowdsourcedMap(catalog) {
  return catalog?.crowdsourcedByKey && typeof catalog.crowdsourcedByKey === 'object'
    ? catalog.crowdsourcedByKey
    : null
}

function buildQuoteResult({
  entry,
  kind,
  category,
  displayName,
  stackSize,
  catalog,
  serverMode,
  dcRate,
  highVolatility = false,
  corrupted = false,
  unidentifiedBlindbox = false,
  approximateMatch = false,
  approximateVariantLabel = '',
  autoSkippedOfficialQuery = false,
  now = Date.now()
}) {
  const unitChaos = positiveFinite(entry?.chaosValue)
  if (!unitChaos) return null
  const catalogRate = positiveFinite(catalog?.chaosPerDivine)
  const externalRate = positiveFinite(dcRate?.value ?? dcRate)
  const chaosPerDivine = catalogRate || externalRate || 0
  const safeStack = Math.max(1, Math.floor(Number(stackSize) || 1))
  const unitDivine = chaosPerDivine > 0 ? roundPrice(unitChaos / chaosPerDivine) : null
  const totalChaos = roundPrice(unitChaos * safeStack)
  const totalDivine = chaosPerDivine > 0 ? roundPrice(totalChaos / chaosPerDivine) : null
  const change7d = finiteNumber(entry?.change7d, null)
  const bidChaos = positiveFinite(entry?.bidChaos)
  const askChaos = positiveFinite(entry?.askChaos)
  const confidence = resolveConfidenceForEntry(entry, {
    catalog,
    kind,
    highVolatility,
    corrupted,
    unidentifiedBlindbox,
    approximateMatch,
    approximateVariantLabel,
    now
  })
  const providerId = entry?.source === 'crowdsourced'
    ? 'crowdsourced'
    : (catalog?.provider || (serverMode === 'international' ? 'poe.ninja' : 'cn-price-db'))
  const sourceLabel = providerId === 'crowdsourced'
    ? '众包行情'
    : (providerId === 'poe.ninja' ? 'poe.ninja' : '国服价格库')
  const volatilityHint = unidentifiedBlindbox
    ? '未鉴定盲盒参考价，以实时挂单为准'
    : (highVolatility
        ? (corrupted ? '已腐化且词缀波动大，以实时挂单为准' : '价格波动大，以实时挂单为准')
        : (corrupted && kind === 'unique' ? '已腐化传奇，以实时挂单为准' : ''))

  return {
    matched: true,
    kind,
    category: String(category || entry?.category || 'other'),
    name: String(displayName || entry?.name || ''),
    unitChaos: roundPrice(unitChaos),
    unitDivine,
    chaosPerDivine,
    stackSize: safeStack,
    totalChaos,
    totalDivine,
    change7d: change7d !== null ? Number(change7d.toFixed(1)) : null,
    bidChaos: bidChaos ? roundPrice(bidChaos) : null,
    askChaos: askChaos ? roundPrice(askChaos) : null,
    confidence,
    source: providerId,
    sourceLabel,
    updatedAt: resolveUpdatedAt(catalog, entry),
    isStale: Boolean(catalog?.currencyIsStale),
    highVolatility: Boolean(highVolatility),
    volatilityHint,
    approximateMatch: Boolean(approximateMatch),
    approximateVariantLabel: approximateMatch ? String(approximateVariantLabel || '').trim() : '',
    autoSkippedOfficialQuery: Boolean(autoSkippedOfficialQuery)
  }
}

function resolveModelItemLevel(model) {
  const direct = Number(
    model?.item?.itemLevel
    || model?.facts?.itemLevel
    || model?.item?.level
    || model?.item?.ilvl
    || 0
  )
  if (Number.isFinite(direct) && direct > 0) return direct
  const prop = Array.isArray(model?.properties)
    ? model.properties.find((p) => p?.id === 'ilvl' || p?.id === 'itemLevel')
    : null
  const propVal = Number(prop?.min ?? prop?.value ?? 0)
  return Number.isFinite(propVal) && propVal > 0 ? propVal : 0
}

function resolveUnidentifiedBlindboxKeyForModel(model, nameKeys = []) {
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const ilvl = resolveModelItemLevel(model)
  const explicitNames = collectNameKeys([
    model?.identity?.name,
    model?.identity?.displayName,
    model?.item?.name
  ])
  const baseKeys = collectNameKeys([model?.identity?.type, model?.item?.baseType])
  const candidateNames = explicitNames.length > 0 ? explicitNames : nameKeys

  // 1. 守望之眼严格按 ilvl === 85 vs ilvl >= 86 分桶
  for (const key of candidateNames) {
    if (WATCHERS_EYE_NAMES.has(key)) {
      if (corrupted) return null
      if (ilvl === 85) return 'unid:watchers-eye-ilvl85'
      if (ilvl >= 86) return 'unid:watchers-eye-ilvl86'
      return null
    }
  }

  // 2. 精确盲盒名映射
  for (const key of candidateNames) {
    const mapped = UNID_BLINDBOX_NAME_TO_KEY[key]
    if (!mapped) continue
    if (CORRUPTED_UNID_BLINDBOX_KEYS.has(mapped)) {
      return corrupted ? mapped : null
    }
    return corrupted ? null : mapped
  }

  // 3. 全游戏唯一暗金底材（如大型/中型星团珠宝、瓦尔细剑）
  const isReplica = candidateNames.some((k) => k.includes('replica') || k.includes('仿品'))
  if (!corrupted && !isReplica) {
    for (const bk of baseKeys) {
      const mapped = UNIQUE_BASE_ONLY_UNID_KEY[bk]
      if (mapped) return mapped
    }
  }

  return null
}

function matchCrowdsourcedUnidentifiedUnique(model, catalog, nameKeys) {
  const crowdMap = getCrowdsourcedMap(catalog)
  if (!crowdMap) return null
  const unidKey = resolveUnidentifiedBlindboxKeyForModel(model, nameKeys)
  if (unidKey) {
    const hit = adaptCrowdsourcedEntry(crowdMap[unidKey], 'unique')
    if (hit) {
      return {
        entry: hit,
        kind: 'unique',
        category: 'unique',
        unidentifiedBlindbox: true,
        approximateMatch: false
      }
    }
  }

  // 若模型已明确解析出具体传奇名（不等于底材），允许精确匹配众包中其他 unid:* 键（排除守望之眼防止绕过 ilvl 分桶）
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const baseKeySet = new Set(collectNameKeys([model?.identity?.type, model?.item?.baseType]))
  const explicitNameKeys = collectNameKeys([model?.identity?.name, model?.item?.name])
    .filter((key) => key && !baseKeySet.has(key) && !WATCHERS_EYE_NAMES.has(key))
  if (!explicitNameKeys.length) return null

  for (const [key, raw] of Object.entries(crowdMap)) {
    if (!key.startsWith('unid:') || key.startsWith('unid:watchers-eye')) continue
    const requiresCorrupted = CORRUPTED_UNID_BLINDBOX_KEYS.has(key)
    if (requiresCorrupted ? !corrupted : corrupted) continue
    const entryZh = normalizeNameKey(raw?.nameZh)
    const entryEn = normalizeNameKey(raw?.nameEn)
    if (explicitNameKeys.some((k) => k === entryZh || k === entryEn)) {
      const hit = adaptCrowdsourcedEntry(raw, 'unique')
      if (hit) {
        return {
          entry: hit,
          kind: 'unique',
          category: 'unique',
          unidentifiedBlindbox: true,
          approximateMatch: false
        }
      }
    }
  }
  return null
}

function matchCrowdsourcedUniqueEntry(crowdMap, { prefix = 'unique:', nameKeys = [], model = null } = {}) {
  if (!crowdMap) return null
  const slugCandidates = new Set()
  for (const raw of [model?.identity?.name, model?.item?.name, ...nameKeys]) {
    const slug = slugifyCrowdsourcedKeyPart(raw)
    if (slug) slugCandidates.add(`${prefix}${slug}`)
  }
  for (const key of slugCandidates) {
    const hit = adaptCrowdsourcedEntry(crowdMap[key], 'unique')
    if (hit) return hit
  }
  const nameKeySet = new Set(nameKeys)
  for (const [key, raw] of Object.entries(crowdMap)) {
    if (!key.startsWith(prefix)) continue
    const zh = normalizeNameKey(raw?.nameZh)
    const en = normalizeNameKey(raw?.nameEn)
    if ((zh && nameKeySet.has(zh)) || (en && nameKeySet.has(en))) {
      const hit = adaptCrowdsourcedEntry(raw, 'unique')
      if (hit) return hit
    }
  }
  return null
}

function matchModelUnique(model, catalog, nameKeys) {
  if (model?.facts?.identified === false || model?.item?.unidentified) {
    return matchCrowdsourcedUnidentifiedUnique(model, catalog, nameKeys)
  }
  const baseKeys = collectNameKeys([model?.identity?.type, model?.item?.baseType])
  const mapTier = Number(model?.item?.mapTier) || null
  const crowdMap = getCrowdsourcedMap(catalog)
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)

  if (isMapModel(model)) {
    for (const key of nameKeys) {
      const candidates = catalog.indexes?.uniqueMaps?.[key] || []
      if (!candidates.length) continue
      const tierFiltered = mapTier
        ? candidates.filter((entry) => entry.mapTier == null || entry.mapTier === mapTier)
        : candidates
      const picked = pickConservativeCandidate(tierFiltered.length > 0 ? tierFiltered : candidates)
      if (picked) {
        return {
          entry: picked,
          kind: 'unique',
          category: 'map',
          approximateMatch: Boolean(mapTier && tierFiltered.length === 0)
        }
      }
    }
    if (crowdMap && !corrupted) {
      const crowdMapHit = matchCrowdsourcedUniqueEntry(crowdMap, { prefix: 'unique_map:', nameKeys, model })
      if (crowdMapHit) {
        return {
          entry: crowdMapHit,
          kind: 'unique',
          category: 'map',
          approximateMatch: false
        }
      }
    }
    return null
  }

  const links = linkBucket(model?.item?.links)
  // 6L 未腐化暗金优先匹配 unique6l:<slug> 众包实价
  if (links >= 6 && !corrupted && crowdMap) {
    const hit6L = matchCrowdsourcedUniqueEntry(crowdMap, { prefix: 'unique6l:', nameKeys, model })
    if (hit6L) {
      return {
        entry: hit6L,
        kind: 'unique',
        category: 'unique',
        approximateMatch: false
      }
    }
  }

  let rawCandidates = []
  for (const nameKey of nameKeys) {
    for (const baseKey of baseKeys) {
      const hit = catalog.indexes?.uniques?.[`${nameKey}::${baseKey}`]
      if (hit?.length) {
        rawCandidates = hit
        break
      }
    }
    if (rawCandidates.length) break
    const hitByName = catalog.indexes?.uniques?.[nameKey]
    if (hitByName?.length) {
      rawCandidates = hitByName
      break
    }
  }

  const crowdUniqueHit = (!corrupted && links < 5 && crowdMap)
    ? matchCrowdsourcedUniqueEntry(crowdMap, { prefix: 'unique:', nameKeys, model })
    : null

  if (!rawCandidates.length) {
    if (crowdUniqueHit) {
      return {
        entry: crowdUniqueHit,
        kind: 'unique',
        category: 'unique',
        approximateMatch: false
      }
    }
    return null
  }

  const linkMatched = rawCandidates.filter((entry) => linkBucket(entry.links) === links)
  const effectivePool = linkMatched.length > 0
    ? linkMatched
    : rawCandidates.filter((entry) => linkBucket(entry.links) === 0)
  const picked = pickConservativeCandidate(effectivePool.length > 0 ? effectivePool : rawCandidates)
  if (!picked) {
    return crowdUniqueHit
      ? { entry: crowdUniqueHit, kind: 'unique', category: 'unique', approximateMatch: false }
      : null
  }
  if (crowdUniqueHit && parseEntryTimestampMs(crowdUniqueHit) > parseEntryTimestampMs(picked)) {
    return {
      entry: crowdUniqueHit,
      kind: 'unique',
      category: 'unique',
      approximateMatch: false
    }
  }
  return {
    entry: picked,
    kind: 'unique',
    category: 'unique',
    approximateMatch: links >= 5 && linkMatched.length === 0
  }
}

function stripGemDisplayQualifier(raw = '') {
  return String(raw || '')
    .replace(/[（(]\s*(?:Lv\s*\d+|\d+\s*级|\d+\s*級|\d+\/\d+[^）)]*)\s*[）)]/gi, '')
    .trim()
}

function formatGemTierLabel(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const lvl = finiteNumber(entry.gemLevel, null)
  const qual = finiteNumber(entry.gemQuality, null)
  if (lvl === null && qual === null) return ''
  const safeLvl = lvl !== null ? Math.max(1, Math.trunc(lvl)) : 1
  const safeQual = qual !== null ? Math.max(0, Math.trunc(qual)) : 0
  return `${safeLvl}/${safeQual}${entry.corrupted ? 'c' : ''}`
}

function selectGemIndexCandidate(candidates, { level, quality, corrupted }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null

  // 1. 严格腐化态隔离：未腐化同档通常显著贵于腐化档，绝不跨腐化回退
  const sameCorrupt = candidates.filter((entry) => Boolean(entry.corrupted) === corrupted)
  if (sameCorrupt.length === 0) return null

  // 2. 先匹配精确档位，再在同档位内优先 !lowConfidence，防止精确低置信条目被高阶条目反杀
  const exactMatches = sameCorrupt.filter(
    (entry) => (Number(entry.gemLevel) || 1) === level && (Number(entry.gemQuality) || 0) === quality
  )
  if (exactMatches.length > 0) {
    const reliableExact = exactMatches.filter((entry) => !entry.lowConfidence)
    const exactPool = reliableExact.length > 0 ? reliableExact : exactMatches
    exactPool.sort((a, b) => {
      const listDiff = (b.listingCount || 0) - (a.listingCount || 0)
      if (listDiff !== 0) return listDiff
      return (a.chaosValue || 0) - (b.chaosValue || 0)
    })
    return { entry: exactPool[0], approximateMatch: false }
  }

  // 3. 无精确档位时仅允许同腐化态内向下保守匹配（<= level && <= quality），彻底禁止向上跨级/跨品回退
  const eligible = sameCorrupt.filter(
    (entry) => (Number(entry.gemLevel) || 1) <= level && (Number(entry.gemQuality) || 0) <= quality
  )
  if (eligible.length === 0) return null

  const reliableEligible = eligible.filter((entry) => !entry.lowConfidence)
  const eligiblePool = reliableEligible.length > 0 ? reliableEligible : eligible
  eligiblePool.sort((a, b) => {
    const lvlDiff = (Number(b.gemLevel) || 1) - (Number(a.gemLevel) || 1)
    if (lvlDiff !== 0) return lvlDiff
    const qualDiff = (Number(b.gemQuality) || 0) - (Number(a.gemQuality) || 0)
    if (qualDiff !== 0) return qualDiff
    const listDiff = (b.listingCount || 0) - (a.listingCount || 0)
    if (listDiff !== 0) return listDiff
    return (a.chaosValue || 0) - (b.chaosValue || 0)
  })
  return { entry: eligiblePool[0], approximateMatch: true }
}

function matchCrowdsourcedGem(model, catalog, nameKeys) {
  const crowdMap = getCrowdsourcedMap(catalog)
  if (!crowdMap) return null

  const level = Number(model?.item?.gemLevel) || 1
  const quality = Number(model?.item?.quality) || 0
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const discriminator = String(model?.identity?.discriminator || '').trim().toLowerCase()
  const isTransfigured = discriminator === 'alt_x' || discriminator === 'alt_y' || discriminator === 'alt_z'
  const baseSlugCandidates = new Set()
  for (const raw of [model?.identity?.type, model?.item?.baseType, model?.identity?.name, model?.item?.name, ...nameKeys]) {
    const slug = slugifyCrowdsourcedKeyPart(raw)
    if (slug) baseSlugCandidates.add(slug)
  }
  const nameKeySet = new Set(nameKeys)

  let bestExact = null
  let bestApprox = null

  for (const [key, raw] of Object.entries(crowdMap)) {
    if (!raw || typeof raw !== 'object') continue
    if (key.startsWith('gem1:')) {
      if (level !== 1 || corrupted || isTransfigured) continue
      const slug = key.slice(5).toLowerCase()
      const zh = normalizeNameKey(raw.nameZh)
      const zhStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameZh))
      const en = normalizeNameKey(raw.nameEn)
      const enStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
      if (
        baseSlugCandidates.has(slug)
        || (zh && nameKeySet.has(zh))
        || (zhStripped && nameKeySet.has(zhStripped))
        || (en && nameKeySet.has(en))
        || (enStripped && nameKeySet.has(enStripped))
      ) {
        const adapted = adaptCrowdsourcedEntry(raw, 'gem')
        if (adapted) {
          adapted.gemLevel = 1
          adapted.gemQuality = 0
          adapted.corrupted = false
          bestExact = adapted
          break
        }
      }
      continue
    }

    const m = key.match(GEM_VARIANT_KEY_RE)
    if (!m) continue
    const [, entrySlug, lvStr, qStr, cStr, entryDiscRaw] = m
    const entryLevel = Number(lvStr)
    const entryQuality = Number(qStr)
    const entryCorrupted = cStr === '1'
    const entryDisc = String(entryDiscRaw || '').toLowerCase()

    // 转质宝石严格按 discriminator 隔离，严禁与原版混价
    if (isTransfigured) {
      if (entryDisc !== discriminator) continue
    } else if (entryDisc) {
      continue
    }
    if (entryCorrupted !== corrupted || entryLevel !== level) continue

    const zh = normalizeNameKey(raw.nameZh)
    const zhStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameZh))
    const en = normalizeNameKey(raw.nameEn)
    const enStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
    const nameMatched = baseSlugCandidates.has(entrySlug.toLowerCase())
      || (zh && nameKeySet.has(zh))
      || (zhStripped && nameKeySet.has(zhStripped))
      || (en && nameKeySet.has(en))
      || (enStripped && nameKeySet.has(enStripped))
    if (!nameMatched) continue

    const adapted = adaptCrowdsourcedEntry(raw, 'gem')
    if (!adapted) continue
    adapted.gemLevel = entryLevel
    adapted.gemQuality = entryQuality
    adapted.corrupted = entryCorrupted

    if (entryQuality === quality || (entryQuality === 0 && quality === 0)) {
      bestExact = adapted
      break
    }
    if (entryQuality === 0 && entryLevel <= 5) {
      // 赋予/启蒙/增幅等无品质差价满级档
      bestExact = adapted
      break
    }
    if (entryQuality === 20 && quality >= 20 && quality < 23) {
      bestExact = adapted
      break
    }
    if (entryQuality > 0 && quality >= entryQuality) {
      bestApprox = adapted
    }
  }

  if (bestExact) {
    return { entry: bestExact, kind: 'gem', category: 'gem', approximateMatch: false }
  }
  if (bestApprox) {
    return { entry: bestApprox, kind: 'gem', category: 'gem', approximateMatch: true }
  }
  return null
}

function matchModelGem(model, catalog, nameKeys) {
  const crowdMatch = matchCrowdsourcedGem(model, catalog, nameKeys)

  const discriminator = String(model?.identity?.discriminator || '').trim().toLowerCase()
  const isTransfigured = discriminator === 'alt_x' || discriminator === 'alt_y' || discriminator === 'alt_z'
  const transfiguredDisplayKeys = isTransfigured
    ? collectNameKeys([model?.identity?.displayName, model?.identity?.name, model?.item?.name])
    : []
  const indexLookupKeys = isTransfigured && transfiguredDisplayKeys.length > 0
    ? transfiguredDisplayKeys
    : nameKeys

  let candidates = []
  for (const key of indexLookupKeys) {
    const hit = catalog.indexes?.gems?.[key]
    if (hit?.length) {
      candidates = hit
      break
    }
  }
  if (!candidates.length) return crowdMatch

  const level = Number(model?.item?.gemLevel) || 1
  const quality = Number(model?.item?.quality) || 0
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const selected = selectGemIndexCandidate(candidates, { level, quality, corrupted })
  const indexMatch = selected
    ? { entry: selected.entry, kind: 'gem', category: 'gem', approximateMatch: selected.approximateMatch }
    : null

  if (crowdMatch && (!indexMatch || (!crowdMatch.approximateMatch && (indexMatch.approximateMatch || parseEntryTimestampMs(crowdMatch.entry) >= parseEntryTimestampMs(indexMatch.entry))))) {
    return crowdMatch
  }
  return indexMatch || crowdMatch
}

function matchModelMap(model, catalog, nameKeys) {
  const tier = Number(model?.item?.mapTier) || 0
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const crowdMap = getCrowdsourcedMap(catalog)

  // 3.30 无阶级 T17 梦魇地图（tier <= 0）
  if (tier <= 0) {
    if (corrupted || !crowdMap) return null
    let specificKey = ''
    let isT17 = false
    for (const key of nameKeys) {
      const mapped = T17_MAP_NAME_TO_KEY[key]
      if (mapped) {
        isT17 = true
        if (mapped !== 'map:nightmare' && !specificKey) {
          specificKey = mapped
        }
      }
    }
    if (!isT17) return null
    const probeOrder = specificKey
      ? [specificKey, ...T17_SHARED_CROWDSOURCED_KEYS.filter((k) => k !== specificKey)]
      : T17_SHARED_CROWDSOURCED_KEYS
    for (const candidateKey of probeOrder) {
      const hit = adaptCrowdsourcedEntry(crowdMap[candidateKey], 'map')
      if (hit) {
        return { entry: hit, kind: 'map', category: 'map', approximateMatch: false }
      }
    }
    return null
  }

  const blightRaw = `${model?.item?.blightType || ''} ${model?.identity?.discriminator || ''} ${model?.item?.baseType || ''} ${model?.identity?.displayName || ''}`.toLowerCase()
  const isBlightRavaged = blightRaw.includes('blight-ravaged')
    || blightRaw.includes('uberblighted')
    || blightRaw.includes('菌潮毁灭')
    || blightRaw.includes('菌潮毀滅')
    || blightRaw.includes('菌潮灭绝')
    || blightRaw.includes('菌潮滅絕')
  const isBlighted = !isBlightRavaged && (blightRaw.includes('blighted') || blightRaw.includes('菌潮'))

  if (isBlightRavaged) {
    const crowdHit = (!corrupted && crowdMap)
      ? adaptCrowdsourcedEntry(crowdMap[`map:blight-ravaged:t${tier}`], 'map')
      : null
    const indexHit = catalog.indexes?.blightedRavagedMaps?.[String(tier)] || null
    const chosen = crowdHit && (!indexHit || parseEntryTimestampMs(crowdHit) >= parseEntryTimestampMs(indexHit))
      ? crowdHit
      : indexHit
    if (chosen) return { entry: chosen, kind: 'map', category: 'map', approximateMatch: false }
  }
  if (isBlighted) {
    const crowdHit = (!corrupted && crowdMap)
      ? adaptCrowdsourcedEntry(crowdMap[`map:blighted:t${tier}`], 'map')
      : null
    const indexHit = catalog.indexes?.blightedMaps?.[String(tier)] || null
    const chosen = crowdHit && (!indexHit || parseEntryTimestampMs(crowdHit) >= parseEntryTimestampMs(indexHit))
      ? crowdHit
      : indexHit
    if (chosen) return { entry: chosen, kind: 'map', category: 'map', approximateMatch: false }
  }
  for (const key of nameKeys) {
    const candidates = catalog.indexes?.maps?.[key] || []
    if (!candidates.length) continue
    const tierFiltered = candidates.filter((entry) => entry.mapTier == null || entry.mapTier === tier)
    const picked = pickConservativeCandidate(tierFiltered.length > 0 ? tierFiltered : candidates)
    if (picked) {
      return {
        entry: picked,
        kind: 'map',
        category: 'map',
        approximateMatch: tierFiltered.length === 0
      }
    }
  }
  return null
}

function matchCapturedBeastModel(model, catalog, nameKeys) {
  const crowdMap = getCrowdsourcedMap(catalog)
  let beastEntry = null
  for (const raw of [model?.identity?.type, model?.identity?.name, model?.item?.baseType, model?.item?.name, ...nameKeys]) {
    if (!raw) continue
    const found = findBeastCatalogEntry(raw)
    if (found) {
      beastEntry = found
      break
    }
  }

  if (crowdMap) {
    const candidateKeys = resolveBeastCrowdsourcedKeysFromEntry(beastEntry, nameKeys)
    for (const key of candidateKeys) {
      const hit = adaptCrowdsourcedEntry(crowdMap[key] || crowdMap[key.toLowerCase()], 'beast')
      if (hit) {
        return { entry: hit, kind: 'beast', category: 'beast', approximateMatch: false }
      }
    }
    const nameKeySet = new Set(nameKeys)
    if (beastEntry) {
      nameKeySet.add(normalizeNameKey(beastEntry.cnName))
      nameKeySet.add(normalizeNameKey(beastEntry.enName))
    }
    for (const [key, raw] of Object.entries(crowdMap)) {
      const keyLower = key.toLowerCase()
      const kind = String(raw?.kind || '').toLowerCase()
      const cat = String(raw?.category || '').toLowerCase()
      if (!keyLower.startsWith('beast:') && kind !== 'beast' && cat !== 'beast') continue
      const zh = normalizeNameKey(raw?.nameZh)
      const en = normalizeNameKey(raw?.nameEn)
      if ((zh && nameKeySet.has(zh)) || (en && nameKeySet.has(en))) {
        const hit = adaptCrowdsourcedEntry(raw, 'beast')
        if (hit) return { entry: hit, kind: 'beast', category: 'beast', approximateMatch: false }
      }
    }
  }

  const exactByName = catalog.indexes?.exactByName || {}
  const exactKeys = [...nameKeys]
  if (beastEntry) {
    exactKeys.push(normalizeNameKey(beastEntry.cnName), normalizeNameKey(beastEntry.enName))
  }
  for (const key of exactKeys) {
    if (!key) continue
    const candidate = exactByName[key]
    if (candidate && candidate.source !== 'cn-price-db:currency' && positiveFinite(candidate.chaosValue)) {
      return { entry: candidate, kind: 'beast', category: 'beast', approximateMatch: false }
    }
  }
  return null
}

function extractAreaLevelForModel(model, rawItemText = '') {
  const fromModel = Number(model?.item?.areaLevel) || 0
  if (fromModel > 0) return fromModel
  const prop = Array.isArray(model?.properties)
    ? model.properties.find((p) => p?.id === 'areaLevel')
    : null
  const propVal = Number(prop?.min ?? prop?.value ?? 0)
  if (Number.isFinite(propVal) && propVal > 0) return propVal
  const match = String(rawItemText || '').match(AREA_LEVEL_LINE_RE)
  if (match) {
    const parsed = Number(match[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return resolveModelItemLevel(model)
}

function matchCrowdsourcedSpecialCategory(model, rawItemText, catalog, nameKeys) {
  const crowdMap = getCrowdsourcedMap(catalog)
  if (!crowdMap) return null
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  if (corrupted) return null

  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  const isSanctumTome = officialCategory === 'sanctum.research'
    || nameKeys.some((k) => k === '禁域典籍' || k === 'forbidden tome')
  if (isSanctumTome) {
    const areaLevel = extractAreaLevelForModel(model, rawItemText)
    if (areaLevel < 83) return null
    const hit = adaptCrowdsourcedEntry(crowdMap['sanctum:forbidden-tome:83'], 'seasonal')
    if (hit) {
      return { entry: hit, kind: 'exact', category: 'seasonal', approximateMatch: false }
    }
    return null
  }

  const isLogbook = officialCategory === 'logbook'
    || nameKeys.some((k) => k === '先祖秘藏日志' || k === '探险日志' || k === 'expedition logbook')
  if (isLogbook) {
    const areaLevel = extractAreaLevelForModel(model, rawItemText)
    if (areaLevel < 83) return null
    const detectedFactions = new Set()
    for (const stat of Array.isArray(model?.stats) ? model.stats : []) {
      const id = String(stat?.id || '')
      for (const def of LOGBOOK_FACTION_PATTERNS) {
        if (id === def.statId || def.pattern.test(String(stat?.label || stat?.text || ''))) {
          detectedFactions.add(def.id)
        }
      }
    }
    for (const region of Array.isArray(model?.item?.logbookRegions) ? model.item.logbookRegions : []) {
      const factionText = String(region?.faction || '')
      for (const def of LOGBOOK_FACTION_PATTERNS) {
        if (def.pattern.test(factionText)) detectedFactions.add(def.id)
      }
    }
    if (rawItemText) {
      for (const def of LOGBOOK_FACTION_PATTERNS) {
        if (def.pattern.test(rawItemText)) detectedFactions.add(def.id)
      }
    }

    let bestHit = null
    for (const factionId of detectedFactions) {
      const hit = adaptCrowdsourcedEntry(crowdMap[`logbook:83:${factionId}`], 'seasonal')
      if (hit && (!bestHit || hit.chaosValue > bestHit.chaosValue)) {
        bestHit = hit
      }
    }
    if (bestHit) {
      return { entry: bestHit, kind: 'exact', category: 'seasonal', approximateMatch: false }
    }
    return null
  }

  return null
}

/**
 * 0ms 同步查询本地价格库内存缓存，返回物品参考价、堆叠总价、7日涨跌与诚实置信度标签。
 * 绝不发起任何网络请求或阻塞 I/O；缓存未就绪或非估价品类时返回 null。
 */
export function resolveLocalPriceQuote({
  model,
  rawItemText = '',
  catalog = null,
  serverMode = 'cn',
  dcRate = null,
  now = Date.now()
} = {}) {
  if (!model?.item || (!catalog?.indexes && !catalog?.crowdsourcedByKey)) return null

  const rarity = model.item.rarity
  const stackSize = Math.max(
    1,
    Number(model.item.stackSize) || extractStackSizeFromItemText(rawItemText)
  )
  const corrupted = Boolean(model.facts?.corrupted ?? model.item?.corrupted)
  const displayName = model.identity?.displayName || model.identity?.name || model.identity?.type || model.item?.name || model.item?.baseType || ''
  const nameKeys = collectNameKeys([
    model.identity?.type,
    model.identity?.name,
    model.identity?.displayName,
    model.item?.baseType,
    model.item?.name
  ])
  if (!nameKeys.length) return null

  // 0. 已捕获红兽（可能是传奇也可能是稀有，优先于普通暗金/非标拦截）
  if (isCapturedBeastModel(model, nameKeys)) {
    const matched = matchCapturedBeastModel(model, catalog, nameKeys)
    if (!matched) return null
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'beast',
      category: 'beast',
      displayName: displayName || matched.entry.name,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      corrupted: false,
      approximateMatch: false,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 1. 传奇装备 / 未鉴定盲盒 / 传奇地图 / 圣域传奇圣物：0ms 头部参考价，始终照常查官方挂单
  if (isUniqueRarity(rarity)) {
    const matched = matchModelUnique(model, catalog, nameKeys)
    if (!matched) return null
    const highVolatility = Boolean(matched.unidentifiedBlindbox) || isHighVolatilityUnique({ entry: matched.entry, nameKeys })
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'unique',
      category: matched.category,
      displayName: displayName || matched.entry.name,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      highVolatility,
      corrupted,
      unidentifiedBlindbox: Boolean(matched.unidentifiedBlindbox),
      approximateMatch: matched.approximateMatch,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 2. 技能宝石（含转质/瓦尔/满级满品变体）：0ms 头部参考价，照常查官方挂单
  if (isGemModel(model)) {
    const matched = matchModelGem(model, catalog, nameKeys)
    if (!matched) return null
    const approximateVariantLabel = matched.approximateMatch
      ? formatGemTierLabel(matched.entry)
      : ''
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'gem',
      category: 'gem',
      displayName: displayName || matched.entry.name,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      corrupted,
      approximateMatch: matched.approximateMatch,
      approximateVariantLabel,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 3. 异界地图（含 3.30 无阶级 T17 梦魇地图与菌潮/毁灭地图）：0ms 头部参考价，照常查官方挂单
  if (isMapModel(model)) {
    const matched = matchModelMap(model, catalog, nameKeys)
    if (!matched) return null
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'map',
      category: 'map',
      displayName: displayName || matched.entry.name,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      corrupted,
      approximateMatch: matched.approximateMatch,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 3.5. 83+ 禁域典籍 & 83+ 先祖秘藏日志：0ms 众包参考价，照常查官方挂单
  const specialMatched = matchCrowdsourcedSpecialCategory(model, rawItemText, catalog, nameKeys)
  if (specialMatched) {
    return buildQuoteResult({
      entry: specialMatched.entry,
      kind: specialMatched.kind,
      category: specialMatched.category,
      displayName: displayName || specialMatched.entry.name,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      corrupted: false,
      approximateMatch: false,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 4. 魔法/稀有普通装备或非标准化品类不自动套用本地价格库
  if (isMagicOrRareRarity(rarity) || isExcludedNonStackableModel(model)) {
    return null
  }

  // 5. 标准化可堆叠物品（通货、3.30 丝线/圣甲虫、精华、化石、圣油、命运卡、催化剂、裂片等）
  const exactByName = catalog.indexes?.exactByName || {}
  let matchedExact = null
  for (const key of nameKeys) {
    const candidate = exactByName[key]
    if (candidate && positiveFinite(candidate.chaosValue)) {
      matchedExact = candidate
      break
    }
  }
  if (!matchedExact) return null
  if (!STANDARD_STACKABLE_CATEGORIES.has(String(matchedExact.category || '').toLowerCase())) {
    return null
  }

  const chaosPerDivine = positiveFinite(catalog?.chaosPerDivine) || positiveFinite(dcRate?.value ?? dcRate) || 0
  const highVolatility = isHighVolatilityStackable({
    entry: matchedExact,
    nameKeys,
    unitChaos: Number(matchedExact.chaosValue) || 0,
    chaosPerDivine
  })
  const autoSkippedOfficialQuery = !highVolatility

  return buildQuoteResult({
    entry: matchedExact,
    kind: 'stackable',
    category: matchedExact.category,
    displayName: displayName || matchedExact.name,
    stackSize,
    catalog,
    serverMode,
    dcRate,
    highVolatility,
    corrupted: false,
    approximateMatch: false,
    autoSkippedOfficialQuery,
    now
  })
}
