import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { normalizeNameKey } from '../stashValuation/priceProvider.js'

const STACK_SIZE_LINE_RE = /^(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)/im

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

function isExcludedNonStackableModel(model) {
  const officialCategory = String(model?.identity?.category || '').toLowerCase()
  if (
    officialCategory === 'monster.beast'
    || officialCategory === 'chart'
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
  approximateMatch = false,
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

  if (kind === 'unique' && (highVolatility || corrupted)) {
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

  if (source === 'cn-price-db:crowdsourced') {
    const sampleCount = samples ?? listingCount
    if (entry?.lowConfidence || approximateMatch || (sampleCount !== null && sampleCount < 3) || (reporters !== null && reporters < 2)) {
      return {
        level: 'low',
        label: '低置信',
        reason: approximateMatch ? '按相近档位估算，样本有限' : '众包观测样本较少，建议以实时挂单为准'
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
      reason: approximateMatch ? '按相近等级/品质档位估算' : '在售样本较少，价格波动可能较大'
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
  approximateMatch = false,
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
    approximateMatch,
    now
  })
  const providerId = catalog?.provider || (serverMode === 'international' ? 'poe.ninja' : 'cn-price-db')
  const sourceLabel = providerId === 'poe.ninja' ? 'poe.ninja' : '国服价格库'
  const volatilityHint = highVolatility
    ? (corrupted ? '已腐化且词缀波动大，以实时挂单为准' : '价格波动大，以实时挂单为准')
    : (corrupted && kind === 'unique' ? '已腐化传奇，以实时挂单为准' : '')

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
    autoSkippedOfficialQuery: Boolean(autoSkippedOfficialQuery)
  }
}

function matchModelUnique(model, catalog, nameKeys) {
  if (model?.facts?.identified === false || model?.item?.unidentified) return null
  const baseKeys = collectNameKeys([model?.identity?.type, model?.item?.baseType])
  const mapTier = Number(model?.item?.mapTier) || null

  if (isMapModel(model)) {
    for (const key of nameKeys) {
      const candidates = catalog.indexes.uniqueMaps?.[key] || []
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
    return null
  }

  let rawCandidates = []
  for (const nameKey of nameKeys) {
    for (const baseKey of baseKeys) {
      const hit = catalog.indexes.uniques?.[`${nameKey}::${baseKey}`]
      if (hit?.length) {
        rawCandidates = hit
        break
      }
    }
    if (rawCandidates.length) break
    const hitByName = catalog.indexes.uniques?.[nameKey]
    if (hitByName?.length) {
      rawCandidates = hitByName
      break
    }
  }
  if (!rawCandidates.length) return null

  const links = linkBucket(model?.item?.links)
  const linkMatched = rawCandidates.filter((entry) => linkBucket(entry.links) === links)
  const effectivePool = linkMatched.length > 0
    ? linkMatched
    : rawCandidates.filter((entry) => linkBucket(entry.links) === 0)
  const picked = pickConservativeCandidate(effectivePool.length > 0 ? effectivePool : rawCandidates)
  if (!picked) return null
  return {
    entry: picked,
    kind: 'unique',
    category: 'unique',
    approximateMatch: links >= 5 && linkMatched.length === 0
  }
}

function matchModelGem(model, catalog, nameKeys) {
  let candidates = []
  for (const key of nameKeys) {
    const hit = catalog.indexes.gems?.[key]
    if (hit?.length) {
      candidates = hit
      break
    }
  }
  if (!candidates.length) return null

  const level = Number(model?.item?.gemLevel) || 1
  const quality = Number(model?.item?.quality) || 0
  const corrupted = Boolean(model?.facts?.corrupted ?? model?.item?.corrupted)
  const reliable = candidates.filter((entry) => !entry.lowConfidence)
  const pool = reliable.length > 0 ? reliable : candidates
  const sameCorrupt = pool.filter((entry) => Boolean(entry.corrupted) === corrupted)
  const corruptPool = sameCorrupt.length > 0 ? sameCorrupt : pool.filter((entry) => !entry.corrupted)
  const searchPool = corruptPool.length > 0 ? corruptPool : pool

  const exact = searchPool.find((entry) => (entry.gemLevel || 1) === level && (entry.gemQuality || 0) === quality)
  if (exact) {
    return { entry: exact, kind: 'gem', category: 'gem', approximateMatch: false }
  }
  const eligible = searchPool.filter((entry) => (entry.gemLevel || 1) <= level && (entry.gemQuality || 0) <= quality)
  if (eligible.length > 0) {
    eligible.sort((a, b) => {
      const lvlDiff = (b.gemLevel || 1) - (a.gemLevel || 1)
      if (lvlDiff !== 0) return lvlDiff
      const qualDiff = (b.gemQuality || 0) - (a.gemQuality || 0)
      if (qualDiff !== 0) return qualDiff
      return (b.listingCount || 0) - (a.listingCount || 0)
    })
    return { entry: eligible[0], kind: 'gem', category: 'gem', approximateMatch: true }
  }
  const sorted = [...searchPool].sort((a, b) => {
    const distA = Math.abs((a.gemLevel || 1) - level) * 10 + Math.abs((a.gemQuality || 0) - quality)
    const distB = Math.abs((b.gemLevel || 1) - level) * 10 + Math.abs((b.gemQuality || 0) - quality)
    if (distA !== distB) return distA - distB
    return a.chaosValue - b.chaosValue
  })
  return sorted[0]
    ? { entry: sorted[0], kind: 'gem', category: 'gem', approximateMatch: true }
    : null
}

function matchModelMap(model, catalog, nameKeys) {
  const tier = Number(model?.item?.mapTier) || 0
  if (tier <= 0) return null
  const blightRaw = `${model?.item?.blightType || ''} ${model?.identity?.discriminator || ''} ${model?.item?.baseType || ''} ${model?.identity?.displayName || ''}`.toLowerCase()
  const isBlightRavaged = blightRaw.includes('blight-ravaged')
    || blightRaw.includes('uberblighted')
    || blightRaw.includes('菌潮毁灭')
    || blightRaw.includes('菌潮毀滅')
    || blightRaw.includes('菌潮灭绝')
    || blightRaw.includes('菌潮滅絕')
  const isBlighted = !isBlightRavaged && (blightRaw.includes('blighted') || blightRaw.includes('菌潮'))

  if (isBlightRavaged) {
    const entry = catalog.indexes.blightedRavagedMaps?.[String(tier)]
    if (entry) return { entry, kind: 'map', category: 'map', approximateMatch: false }
  }
  if (isBlighted) {
    const entry = catalog.indexes.blightedMaps?.[String(tier)]
    if (entry) return { entry, kind: 'map', category: 'map', approximateMatch: false }
  }
  for (const key of nameKeys) {
    const candidates = catalog.indexes.maps?.[key] || []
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
  if (!model?.item || !catalog?.indexes) return null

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

  // 1. 传奇装备 / 传奇地图：0ms 头部参考价，始终照常查官方挂单
  if (isUniqueRarity(rarity)) {
    const matched = matchModelUnique(model, catalog, nameKeys)
    if (!matched) return null
    const highVolatility = isHighVolatilityUnique({ entry: matched.entry, nameKeys })
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'unique',
      category: matched.category,
      displayName,
      stackSize: 1,
      catalog,
      serverMode,
      dcRate,
      highVolatility,
      corrupted,
      approximateMatch: matched.approximateMatch,
      autoSkippedOfficialQuery: false,
      now
    })
  }

  // 2. 技能宝石：0ms 头部参考价，照常查官方挂单
  if (isGemModel(model)) {
    const matched = matchModelGem(model, catalog, nameKeys)
    if (!matched) return null
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'gem',
      category: 'gem',
      displayName,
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

  // 3. 常规异界地图：0ms 头部参考价，照常查官方挂单
  if (isMapModel(model)) {
    const matched = matchModelMap(model, catalog, nameKeys)
    if (!matched) return null
    return buildQuoteResult({
      entry: matched.entry,
      kind: 'map',
      category: 'map',
      displayName,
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

  // 4. 魔法/稀有普通装备或非标准化品类不自动套用本地价格库
  if (isMagicOrRareRarity(rarity) || isExcludedNonStackableModel(model)) {
    return null
  }

  // 5. 标准化可堆叠物品（通货、3.30 丝线/圣甲虫、精华、化石、圣油、命运卡、催化剂、裂片等）
  const exactByName = catalog.indexes.exactByName || {}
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
