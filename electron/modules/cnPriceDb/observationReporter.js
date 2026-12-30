import { FEEDBACK_CONFIG, feedbackApiUrl, isDailyUsageConfigured } from '../feedback/config.js'
import { isPermanentLeagueName } from '../../../shared/priceCheckMetadata.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000
const DEFAULT_DEBOUNCE_MS = 30 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15 * 1000
const DEFAULT_RETRY_BASE_DELAY_MS = 60 * 1000
const DEFAULT_RETRY_MAX_DELAY_MS = 30 * 60 * 1000
const MAX_BATCH_SIZE = 30
const MAX_QUEUE_SIZE = 200
const MAX_BODY_BYTES = 32 * 1024
const MIN_DISTINCT_SELLERS = 3

const ALLOWED_KINDS = new Set(['unique', 'unique_map', 'divination_card', 'map', 'gem', 'exact'])
export const ALLOWED_CATEGORIES = new Set([
  'currency',
  'fragment',
  'invitation',
  'scarab',
  'divination',
  'essence',
  'fossil',
  'oil',
  'catalyst',
  'delirium',
  'seasonal',
  'unique',
  'gem',
  'map',
  'beast',
  'other'
])

// 高方差随机词缀暗金（已鉴定形态词缀组合价差可达百倍，严格禁止通过被动查价上报污染榜单；未鉴定盲盒仍走主动派单 unid:* / special:*）
export const HIGH_VARIANCE_UNIQUE_NAMES = new Set([
  '守望之眼',
  '守望者之眼',
  '看守之眼',
  'watcher\'s eye',
  '禁断之火',
  '禁忌烈焰',
  '禁忌火焰',
  '禁忌之火',
  'forbidden flame',
  '禁断之肉',
  '禁忌血肉',
  '禁忌之肉',
  'forbidden flesh',
  '无所遁形',
  '不可能的逃脱',
  '逃脱不能',
  '无路可逃',
  'impossible escape',
  '崇高愿景',
  'sublime vision',
  '命运的拘束',
  'bound by destiny',
  '意义的光辉',
  'the light of meaning',
  '再造恶意',
  'reclaimed malevolence',
  '禁断的军帽',
  '禁断的军帽【仿品】',
  'forbidden shako',
  'replica forbidden shako',
  '君主之肤',
  'skin of the lords',
  '巨光谱',
  '聚光之石',
  'grand spectrum',
  '先祖之声',
  '天神之音',
  'voices',
  '妄想症',
  'megalomaniac',
  '分裂个性',
  '人格分裂',
  'split personality',
  '永恒珠宝',
  'timeless jewel',
  '光彩夺目',
  'glorious vanity',
  '残酷的纪律',
  '残酷的约束',
  'brutal restraint',
  '致命的骄傲',
  'lethal pride',
  '优雅的狂妄',
  'elegant hubris',
  '好战的信仰',
  '激进的信仰',
  'militant faith',
  '英勇悲剧',
  'heroic tragedy',
  '帝王的纯熟',
  'emperor\'s mastery',
  '那便是答案',
  '被夺之物',
  '剥夺之念',
  'that which was taken',
  '希望之线',
  'thread of hope',
  '恐惧之平衡',
  '恐怖平衡',
  'the balance of terror',
  '先驱的纹章',
  '先驱者徽记',
  'precursor\'s emblem',
  '浮华',
  '璀璨之珠',
  'the adorned',
  '普兰德斯契约',
  'the perandus pact',
  '赌神芬多',
  'ventor\'s gamble',
  '悖论',
  '悖论【仿品】',
  'paradoxica',
  'replica paradoxica'
])

const FORBIDDEN_OFFICIAL_CATEGORIES = new Set([
  'chart',
  'logbook',
  'viscera',
  'jewel.cluster',
  'sanctum.relic',
  'sanctum.research',
  'idol',
  'graft',
  'enshrouded',
  'leaguestone',
  'currency.heistobjective'
])

const ALLOWED_EXACT_OFFICIAL_CATEGORIES = new Set([
  'map.fragment',
  'map.breachstone',
  'map.invitation',
  'map.scarab',
  'monster.beast',
  'currency',
  'currency.incubator',
  'currency.resonator',
  'currency.piece',
  'currency.fossil',
  'currency.essence',
  'currency.oil',
  'currency.catalyst',
  'currency.delirium',
  'currency.omen',
  'currency.tattoo',
  'essence',
  'fossil',
  'oil',
  'catalyst',
  'delirium',
  'memoryline',
  'corpse',
  'wombgift'
])

const FORBIDDEN_TRUE_STATE_KEYS = [
  'mirrored', 'split', 'fractured', 'mutated', 'vestigial', 'synthesised', 'searing', 'tangled', 'crafted', 'veiled'
]

const FALLBACK_STACKABLE_CURRENCY_LABELS = new Set([
  '可堆叠通货',
  '可堆疊通貨',
  '通货',
  '通貨',
  'stackable currency',
  'currency'
])

const FALLBACK_RESONATOR_LABELS = new Set([
  '地心探索可堆叠可插入通货',
  '掘獄可堆疊有插槽通貨',
  '共振器',
  '鑄新儀',
  'delve stackable socketable currency'
])

function resolveObservationOfficialCategory({
  officialCategory = '',
  itemCategory = '',
  categoryLabel = '',
  identityName = '',
  rarity = ''
} = {}) {
  const direct = String(officialCategory || '').trim()
  if (direct) return direct
  const isNonUniqueStandardRarity = !identityName && rarity !== '传奇' && rarity !== '稀有' && rarity !== '魔法'
  if (!isNonUniqueStandardRarity) return ''
  for (const rawLabel of [itemCategory, categoryLabel]) {
    const labelKey = normKey(rawLabel)
    if (!labelKey) continue
    if (FALLBACK_RESONATOR_LABELS.has(labelKey)) return 'currency.resonator'
    if (FALLBACK_STACKABLE_CURRENCY_LABELS.has(labelKey)) return 'currency'
  }
  return ''
}

function normKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function linkBucket(links) {
  const count = Number(links) || 0
  if (count >= 6) return 6
  if (count === 5) return 5
  return 0
}

export function isHighVarianceUnique(name = '', baseType = '') {
  const nameKey = normKey(name)
  const baseKey = normKey(baseType)
  if (nameKey && HIGH_VARIANCE_UNIQUE_NAMES.has(nameKey)) return true
  if (nameKey.includes('永恒珠宝') || nameKey.includes('timeless jewel')) return true
  if (baseKey.includes('星团珠宝') || baseKey.includes('cluster jewel')) return true
  if (baseKey.includes('永恒珠宝') || baseKey.includes('timeless jewel')) return true
  return false
}

export function normalizeBlightType(raw = '') {
  const text = normKey(raw)
  if (!text || text === 'normal' || text === 'none') return 'normal'
  if (
    text.includes('ravaged') || text.includes('uber') ||
    text.includes('毁灭') || text.includes('毀滅') ||
    text.includes('灭绝') || text.includes('滅絕')
  ) return 'blight-ravaged'
  if (text.includes('blight') || text.includes('菌潮') || text.includes('凋落')) return 'blighted'
  return 'normal'
}

/**
 * 冻结跨仓库契约 v1 的标准 item_key 生成函数。
 */
export function buildStandardItemKey({
  kind,
  category = 'other',
  name = '',
  baseType = '',
  links = 0,
  gemLevel = null,
  gemQuality = null,
  corrupted = false,
  mapTier = null,
  blightType = null
} = {}) {
  const nName = normKey(name)
  const nBase = normKey(baseType || name)
  if (kind === 'unique') {
    return `unique:${nName}::${nBase}:${linkBucket(links)}l`
  }
  if (kind === 'unique_map') {
    return `unique_map:${nName}::t${Number(mapTier) || 0}`
  }
  if (kind === 'divination_card') {
    return `divination_card:${nName}`
  }
  if (kind === 'map') {
    const bt = normalizeBlightType(blightType)
    return `map:${bt}:${nBase}:t${Number(mapTier) || 0}`
  }
  if (kind === 'gem') {
    return `gem:${nName}:lv${Number(gemLevel) || 1}:q${Number(gemQuality) || 0}:c${corrupted ? 1 : 0}`
  }
  const safeCat = ALLOWED_CATEGORIES.has(category) ? category : 'other'
  return `exact:${safeCat}:${nName}`
}

function medianSorted(values) {
  if (!values.length) return null
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

/**
 * 从官方市集挂单列表中提取脱敏统计价（本地剔除自身账号并按卖家去重，绝不输出任何账号/角色名）。
 */
export function computeObservationPriceStats(rawEntries = [], {
  accountName = '',
  dcRate = null,
  league = ''
} = {}) {
  const entries = Array.isArray(rawEntries) ? rawEntries : []
  const selfAccountLower = String(accountName || '').trim().toLowerCase()
  const isolatedLeague = isChallengeCurrencyIsolatedLeague(league)

  const rateVal = positiveFinite(typeof dcRate === 'object' ? dcRate?.value : dcRate)
  const rateSource = typeof dcRate === 'object' ? String(dcRate?.source || '') : ''
  const canConvertDivine = Boolean(rateVal) && (
    !isolatedLeague || rateSource === 'trade-sample' || rateSource === 'manual'
  )

  const perSeller = new Map()
  const seenSellers = new Set()
  let skippedDivineBecauseNoRate = 0

  for (const entry of entries) {
    const price = entry?.listing?.price
    const amount = positiveFinite(price?.amount)
    const currency = normKey(price?.currency)
    if (!amount || (currency !== 'chaos' && currency !== 'divine')) continue

    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '').trim()
    if (selfAccountLower && sellerAccount && sellerAccount.toLowerCase() === selfAccountLower) continue
    const rawSeller = sellerAccount || String(account.lastCharacterName || '').trim() || String(entry?.id || '')
    const sellerKey = rawSeller.toLowerCase()
    if (!sellerKey || seenSellers.has(sellerKey)) continue
    seenSellers.add(sellerKey)

    if (currency === 'divine') {
      if (!canConvertDivine) {
        skippedDivineBecauseNoRate += 1
        continue
      }
      perSeller.set(sellerKey, amount * rateVal)
    } else {
      perSeller.set(sellerKey, amount)
    }
  }

  // 如果无可用汇率导致神圣石标价挂单占比 >= 20% 被跳过，不能拿残余混沌价误导
  const totalObservedSellers = perSeller.size + skippedDivineBecauseNoRate
  if (skippedDivineBecauseNoRate > 0 && totalObservedSellers > 0 && (skippedDivineBecauseNoRate / totalObservedSellers) >= 0.2) {
    return null
  }

  const sorted = [...perSeller.values()].sort((a, b) => a - b)
  const listingCount = sorted.length
  if (listingCount < MIN_DISTINCT_SELLERS) return null

  // 去钓鱼低价与顶部极端离群值
  const dropLow = listingCount >= 10
    ? Math.min(3, Math.floor(listingCount * 0.2))
    : (listingCount >= 5 ? 1 : 0)
  const dropHigh = listingCount >= 10 ? Math.floor(listingCount * 0.1) : 0
  const trimmed = sorted.slice(dropLow, Math.max(dropLow + 1, sorted.length - dropHigh))
  const pool = trimmed.length >= 2 ? trimmed : sorted

  const median = medianSorted(pool)
  if (!positiveFinite(median)) return null

  const chaosValue = median >= 1 ? Number(median.toFixed(2)) : Number(median.toFixed(4))
  const spread = pool.length >= 2 && pool[0] > 0
    ? Number((pool[pool.length - 1] / pool[0]).toFixed(3))
    : 1

  return {
    chaosValue,
    listingCount,
    sampleSpread: Math.max(1, spread)
  }
}

function mapCurrencySubtypeByName(identityType = '') {
  const name = normKey(identityType)
  if (!name) return 'currency'
  if (name.includes('催化剂') || name.endsWith('catalyst')) return 'catalyst'
  if (name.includes('精华') || name.includes('精髓') || name.includes('essence of')) return 'essence'
  if (name.includes('化石') || name.includes('共振器') || name.includes('fossil') || name.includes('resonator')) return 'fossil'
  if (name.includes('圣油') || name.endsWith(' oil') || name.includes('oil extractor')) return 'oil'
  if (name.includes('雾魇宝珠') || name.includes('delirium orb')) return 'delirium'
  if (
    name.includes('孕育石') || name.includes('培育器') || name.includes('incubator') ||
    name.includes('丝线') || name.includes('星盘') || name.includes('纹身') || name.includes('文身') ||
    name.includes('符文嵌板') || name.includes('符文之结') || name.includes('预兆') ||
    name.includes('余烬') || name.includes('命能') ||
    name.includes('thread') || name.includes('astrolabe') || name.includes('tattoo') ||
    name.includes('omen') || name.includes('runegraft') || name.includes('allflame') || name.includes('lifeforce')
  ) {
    return 'seasonal'
  }
  return 'currency'
}

export function mapExactOfficialCategory(officialCategory, identityType = '') {
  const cat = normKey(officialCategory)
  if (cat === 'map.fragment' || cat === 'map.breachstone') return 'fragment'
  if (cat === 'map.scarab') return 'scarab'
  if (cat === 'map.invitation') return 'invitation'
  if (cat === 'monster.beast') return 'beast'
  if (cat === 'currency.resonator' || cat === 'currency.fossil' || cat === 'fossil') return 'fossil'
  if (cat === 'currency.essence' || cat === 'essence') return 'essence'
  if (cat === 'currency.oil' || cat === 'oil') return 'oil'
  if (cat === 'currency.catalyst' || cat === 'catalyst') return 'catalyst'
  if (cat === 'currency.delirium' || cat === 'delirium') return 'delirium'
  if (
    cat === 'currency.incubator' ||
    cat === 'currency.omen' ||
    cat === 'currency.tattoo' ||
    cat === 'memoryline' ||
    cat === 'corpse' ||
    cat === 'wombgift'
  ) {
    return 'seasonal'
  }
  if (cat === 'currency.piece') return 'currency'
  if (cat === 'currency') return mapCurrencySubtypeByName(identityType)
  return 'other'
}

/**
 * 三层纯净度门禁：判断一次国服悬停查价是否属于「可作为标准品匿名上报」的纯净查询。
 */
export function evaluateStandardObservationCandidate({
  serverMode = '',
  league = '',
  model = null,
  effectiveQuery = null,
  options = {},
  degradedWithoutBaseType = false
} = {}) {
  if (serverMode !== 'cn') return null
  const targetLeague = String(league || '').trim()
  if (!targetLeague || !model?.item || !model?.identity || degradedWithoutBaseType) return null

  // 第 1 层：查询选项与身份完整度门禁
  const currencyOpt = String(options?.currency || 'any')
  if (currencyOpt !== 'any' && currencyOpt !== 'chaos_divine') return null
  if (String(options?.status || 'available') === 'any') return null
  const effectiveStatus = String(effectiveQuery?.query?.status?.option || '').trim().toLowerCase()
  if (effectiveStatus === 'any') return null

  if (model.identity.nameEnabled === false) return null
  if (model.identityResolution?.required === true) return null
  if (model.identityPrecision?.requiresConsent === true) return null
  if (model.facts?.identified === false || model.item.unidentified === true) return null

  // 零词缀勾选硬门禁
  if (Array.isArray(model.stats) && model.stats.some((stat) => stat?.enabled === true)) return null
  if (Array.isArray(model.mercenarySkillGroups) && model.mercenarySkillGroups.length > 0) return null

  const qFilters = effectiveQuery?.query?.filters || {}

  // 异常状态与烫金硬门禁
  const effectiveRarity = String(qFilters.type_filters?.filters?.rarity?.option || '').trim().toLowerCase()
  if (model.rarityFilter === 'uniquefoil' || effectiveRarity === 'uniquefoil') return null
  const facts = model.facts || {}
  if (
    facts.mirrored || facts.split || facts.fractured || facts.mutated || facts.vestigial ||
    facts.synthesised || facts.searing || facts.tangled || facts.crafted || facts.veiled
  ) {
    return null
  }
  const stateFilters = model.stateFilters || {}
  for (const key of FORBIDDEN_TRUE_STATE_KEYS) {
    if (stateFilters[key] === 'true') return null
  }

  const enabledProps = (Array.isArray(model.properties) ? model.properties : []).filter((p) => p?.enabled === true)
  const enabledPropIds = new Set(enabledProps.map((p) => String(p.id || '')))
  const rarity = String(model.item.rarity || '').replace(/\s/g, '')
  const identityName = String(model.identity.name || '').trim()
  const identityType = String(model.identity.type || '').trim()
  const officialCategory = resolveObservationOfficialCategory({
    officialCategory: model.identity.category,
    itemCategory: model.item.category,
    categoryLabel: model.identity.categoryLabel,
    identityName,
    rarity
  })
  const officialCategoryLower = officialCategory.toLowerCase()
  const discriminator = String(model.identity.discriminator || '').trim()

  if (
    discriminator === 'mercenary_warrant' ||
    FORBIDDEN_OFFICIAL_CATEGORIES.has(officialCategoryLower) ||
    officialCategoryLower.startsWith('heistequipment.') ||
    officialCategoryLower.startsWith('heistmission.')
  ) {
    return null
  }

  // 第 2 层：标准品类白名单与属性白名单
  // 1) 唯一暗金（非地图；仅跳过无 identityName 的单行类型传奇，如传奇已捕获野兽 monster.beast；带 identityName 的 currency.piece 与双行传奇通货走 unique 防撞键）
  const isTypeOnlyExactUnique = !identityName && ALLOWED_EXACT_OFFICIAL_CATEGORIES.has(officialCategoryLower)
  if (rarity === '传奇' && officialCategory !== 'map' && !isTypeOnlyExactUnique) {
    if (!identityName || !identityType) return null
    // 已鉴定高方差随机词缀暗金（守望之眼、禁断火/肉、无所遁形、希望之线等）严格拦截，禁止被动查价上报污染标准物价榜
    if (isHighVarianceUnique(identityName, identityType)) return null
    if (facts.corrupted === true || stateFilters.corrupted === 'true') return null
    for (const id of enabledPropIds) {
      if (id !== 'socket.links') return null
    }
    const linksEnabled = enabledPropIds.has('socket.links')
    const queriedLinks = Number(qFilters.socket_filters?.filters?.links?.min)
    if (linksEnabled && queriedLinks !== 5 && queriedLinks !== 6) return null
    const bucket = linksEnabled ? linkBucket(queriedLinks) : 0
    const meta = {
      kind: 'unique',
      category: 'unique',
      name: identityName,
      baseType: identityType,
      links: bucket,
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: null,
      blightType: null,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  // 2) 传奇地图（支持 3.30 无阶级传奇图如脑层 Cortex，也保留带阶传奇图未勾选 map.tier 的防串阶拦截）
  if (rarity === '传奇' && officialCategory === 'map') {
    if (!identityName) return null
    if (facts.corrupted === true || stateFilters.corrupted === 'true') return null
    for (const id of enabledPropIds) {
      if (id !== 'map.tier') return null
    }
    const tierFilter = qFilters.map_filters?.filters?.map_tier
    const queriedTier = positiveFinite(tierFilter?.min)
    const queriedMaxTier = positiveFinite(tierFilter?.max)
    if (queriedMaxTier !== null && queriedMaxTier !== queriedTier) return null
    const itemMapTier = positiveFinite(model.item.mapTier)
    let resolvedMapTier = null
    if (enabledPropIds.has('map.tier')) {
      if (!queriedTier) return null
      resolvedMapTier = queriedTier
    } else if (itemMapTier !== null) {
      // 带阶级传奇图被手动取消 map.tier 勾选时，不回退 model.item.mapTier，避免跨阶污染
      return null
    } else {
      resolvedMapTier = queriedTier || null
    }
    const meta = {
      kind: 'unique_map',
      category: 'map',
      name: identityName,
      baseType: identityType || identityName,
      links: 0,
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: resolvedMapTier,
      blightType: null,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  // 3) 命运卡
  if (officialCategory === 'card') {
    if (!identityType || enabledPropIds.size > 0) return null
    const meta = {
      kind: 'divination_card',
      category: 'divination',
      name: identityType,
      baseType: identityType,
      links: 0,
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: null,
      blightType: null,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  // 4) 常规 / 菌潮 / 3.30 无阶级梦魇地图（T17）
  if (officialCategory === 'map' && rarity !== '传奇') {
    if (!identityType || identityType === '地图' || identityType === 'Map') return null
    if (facts.corrupted === true || stateFilters.corrupted === 'true') return null
    for (const id of enabledPropIds) {
      if (id !== 'map.tier') return null
    }
    const tierFilter = qFilters.map_filters?.filters?.map_tier
    const queriedTier = positiveFinite(tierFilter?.min)
    const queriedMaxTier = positiveFinite(tierFilter?.max)
    if (queriedMaxTier !== null && queriedMaxTier !== queriedTier) return null
    const isNightmareMap = identityType === '梦魇地图' || identityType.toLowerCase() === 'nightmare map'
    const itemMapTier = positiveFinite(model.item.mapTier)
    let resolvedMapTier = null
    if (enabledPropIds.has('map.tier')) {
      if (!queriedTier) return null
      resolvedMapTier = queriedTier
    } else if (itemMapTier !== null && !isNightmareMap) {
      // 普通带阶地图被手动取消 map.tier 勾选时，严禁回退 model.item.mapTier
      return null
    } else {
      // 3.30 无阶级梦魇地图（梦魇地图 / Nightmare Map）或其他无阶级地图合法上报为 mapTier=null (t0)
      resolvedMapTier = isNightmareMap ? null : (queriedTier || null)
    }
    const blightType = normalizeBlightType(model.item.blightType || identityType)
    const meta = {
      kind: 'map',
      category: 'map',
      name: identityType,
      baseType: identityType,
      links: 0,
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: resolvedMapTier,
      blightType,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  // 5) 技能 / 辅助宝石
  if (officialCategory.startsWith('gem.')) {
    if (!identityType) return null
    for (const id of enabledPropIds) {
      if (id !== 'misc.gemLevel' && id !== 'misc.quality') return null
    }
    const misc = qFilters.misc_filters?.filters || {}
    const queriedLevel = positiveFinite(misc.gem_level?.min)
    const itemLevel = positiveFinite(model.item.gemLevel) || 1
    // 高等级宝石若未启用等级筛选，市集返回的是 1 级价，直接跳过避免污染高档位
    if (!queriedLevel && itemLevel >= 20) return null
    const effectiveLevel = queriedLevel || 1

    const rawMinQuality = misc.quality?.min
    const hasMinQuality = rawMinQuality !== null && rawMinQuality !== undefined && rawMinQuality !== ''
    const parsedQuality = hasMinQuality ? Number(rawMinQuality) : NaN
    const queriedQuality = Number.isFinite(parsedQuality) ? Math.max(0, Math.trunc(parsedQuality)) : null
    const itemQuality = Math.max(0, Math.trunc(Number(model.item.quality) || 0))
    if (queriedQuality === null && itemQuality >= 15) return null
    const effectiveQuality = queriedQuality !== null ? queriedQuality : 0

    // 宝石必须显式过滤腐化态（true 或 false），严禁在 corrupted='any' 时把瓦废低价腐化宝石混报为未腐化 c0
    const corruptedFilter = stateFilters.corrupted
    if (corruptedFilter !== 'true' && corruptedFilter !== 'false') return null
    const queryCorrupted = misc.corrupted?.option
    if (queryCorrupted !== undefined && String(queryCorrupted) !== corruptedFilter) return null
    const corrupted = corruptedFilter === 'true'

    const meta = {
      kind: 'gem',
      category: 'gem',
      name: identityType,
      baseType: identityType,
      links: 0,
      gemLevel: effectiveLevel,
      gemQuality: effectiveQuality,
      corrupted,
      mapTier: null,
      blightType: null,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  // 6) 固定门票 / 碎片 / 邀请 / 圣甲虫 / 通货与细分耗材 / 封印野兽 / 赛季标准品（孕育石、共振器、传奇碎片、回忆、灵柩、孕育赠礼）
  if (ALLOWED_EXACT_OFFICIAL_CATEGORIES.has(officialCategoryLower)) {
    if (!identityType || enabledPropIds.size > 0) return null
    if (facts.corrupted === true || stateFilters.corrupted === 'true') return null
    // 防御：带独立 identityName 的双行物品不得静默丢弃名称碰撞到共享 baseType
    if (identityName && normKey(identityName) !== normKey(identityType)) return null
    const category = mapExactOfficialCategory(officialCategoryLower, identityType)
    const meta = {
      kind: 'exact',
      category,
      name: identityType,
      baseType: identityType,
      links: 0,
      gemLevel: null,
      gemQuality: null,
      corrupted: false,
      mapTier: null,
      blightType: null,
      lowConfidence: false
    }
    return { ...meta, league: targetLeague, itemKey: buildStandardItemKey(meta) }
  }

  return null
}

function toWireObservation(candidate, stats, observedAt) {
  if (!ALLOWED_KINDS.has(candidate.kind)) return null
  const category = ALLOWED_CATEGORIES.has(candidate.category) ? candidate.category : 'other'
  return {
    league: String(candidate.league || '').trim(),
    item_key: String(candidate.itemKey || '').trim(),
    kind: candidate.kind,
    category,
    name: String(candidate.name || '').trim(),
    base_type: candidate.baseType ? String(candidate.baseType).trim() : null,
    links: Number(candidate.links) || 0,
    gem_level: candidate.gemLevel != null ? Number(candidate.gemLevel) : null,
    gem_quality: candidate.gemQuality != null ? Number(candidate.gemQuality) : null,
    corrupted: Boolean(candidate.corrupted),
    map_tier: candidate.mapTier != null ? Number(candidate.mapTier) : null,
    blight_type: candidate.blightType ? String(candidate.blightType) : null,
    low_confidence: Boolean(candidate.lowConfidence),
    chaos_value: Number(stats.chaosValue),
    listing_count: Number(stats.listingCount),
    sample_spread: Number(stats.sampleSpread),
    observed_at: observedAt
  }
}

export class CnPriceObservationReporter {
  constructor({
    cloudClient = null,
    config = FEEDBACK_CONFIG,
    auth = null,
    fetchImpl = globalThis.fetch,
    appVersion = '',
    runtimeMode = 'development',
    enabledOverride = null,
    now = () => Date.now(),
    scheduler = globalThis,
    cooldownMs = DEFAULT_COOLDOWN_MS,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
    maxBatchSize = MAX_BATCH_SIZE,
    maxQueueSize = MAX_QUEUE_SIZE
  } = {}) {
    this.cloudClient = cloudClient
    this.config = config
    this.auth = auth
    this.fetch = fetchImpl
    this.appVersion = String(appVersion || '')
    this.runtimeMode = runtimeMode
    this.enabledOverride = enabledOverride
    this.now = now
    this.scheduler = scheduler
    this.cooldownMs = cooldownMs
    this.debounceMs = debounceMs
    this.requestTimeoutMs = requestTimeoutMs
    this.retryBaseDelayMs = retryBaseDelayMs
    this.retryMaxDelayMs = retryMaxDelayMs
    this.maxBatchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, maxBatchSize))
    this.maxQueueSize = Math.max(1, maxQueueSize)

    this.pendingByCooldownKey = new Map()
    this.queryIdToCooldownKey = new Map()
    this.cooldownUntil = new Map()
    this.debounceTimer = null
    this.retryTimer = null
    this.retryAttempt = 0
    this.inFlight = null
    this.stopped = false
  }

  isEnabled() {
    if (this.stopped) return false
    if (this.enabledOverride === false) return false
    const allowedRuntime = this.enabledOverride === true || this.runtimeMode === 'packaged'
    return allowedRuntime && isDailyUsageConfigured(this.config)
  }

  enqueueObservation(candidate, stats, { queryId = '' } = {}) {
    if (!this.isEnabled() || !candidate || !stats) return false
    const cooldownKey = `${candidate.league}|${candidate.itemKey}`
    const nowMs = this.now()
    const cleanQueryId = String(queryId || '').trim()

    // 同一 queryId 在防抖期内完成分布拉取，原地升级替换（避免重复上报）
    const isDistributionUpgrade = Boolean(
      cleanQueryId &&
      this.queryIdToCooldownKey.get(cleanQueryId) === cooldownKey &&
      this.pendingByCooldownKey.has(cooldownKey)
    )

    if (!isDistributionUpgrade) {
      const blockedUntil = this.cooldownUntil.get(cooldownKey) || 0
      if (nowMs < blockedUntil) return false
      if (this.pendingByCooldownKey.has(cooldownKey)) return false
      if (this.pendingByCooldownKey.size >= this.maxQueueSize) {
        const oldestKey = this.pendingByCooldownKey.keys().next().value
        if (oldestKey) this.pendingByCooldownKey.delete(oldestKey)
      }
    }

    const wire = toWireObservation(candidate, stats, new Date(nowMs).toISOString())
    if (!wire) return false

    this.pendingByCooldownKey.set(cooldownKey, {
      cooldownKey,
      queryId: cleanQueryId,
      observation: wire
    })
    if (cleanQueryId) {
      this.queryIdToCooldownKey.set(cleanQueryId, cooldownKey)
    }

    this.scheduleDebounceFlush()
    return true
  }

  recordPriceCheck({
    serverMode = '',
    league = '',
    queryId = '',
    model = null,
    effectiveQuery = null,
    options = {},
    rawEntries = [],
    total = 0,
    accountName = '',
    dcRate = null,
    degradedWithoutBaseType = false
  } = {}) {
    if (!this.isEnabled()) return false
    if (Number(total) > 0 && Number(total) < MIN_DISTINCT_SELLERS) return false
    const candidate = evaluateStandardObservationCandidate({
      serverMode,
      league,
      model,
      effectiveQuery,
      options,
      degradedWithoutBaseType
    })
    if (!candidate) return false
    const stats = computeObservationPriceStats(rawEntries, { accountName, dcRate, league })
    if (!stats) return false
    return this.enqueueObservation(candidate, stats, { queryId })
  }

  recordDirectObservation({
    serverMode = '',
    league = '',
    queryId = '',
    candidate = null,
    rawEntries = [],
    total = 0,
    accountName = '',
    dcRate = null
  } = {}) {
    if (!this.isEnabled() || serverMode !== 'cn' || !candidate) return false
    if (candidate.kind === 'unique' && isHighVarianceUnique(candidate.name, candidate.baseType)) return false
    if (Number(total) > 0 && Number(total) < MIN_DISTINCT_SELLERS) return false
    const targetLeague = String(league || candidate.league || '').trim()
    if (!targetLeague) return false
    const normalized = {
      ...candidate,
      league: targetLeague,
      itemKey: candidate.itemKey || buildStandardItemKey(candidate)
    }
    const stats = computeObservationPriceStats(rawEntries, { accountName, dcRate, league: targetLeague })
    if (!stats) return false
    return this.enqueueObservation(normalized, stats, { queryId })
  }

  scheduleDebounceFlush() {
    if (this.stopped || this.debounceTimer !== null) return
    this.debounceTimer = this.scheduler.setTimeout(() => {
      this.debounceTimer = null
      if (!this.stopped) void this.flush()
    }, this.debounceMs)
    this.debounceTimer?.unref?.()
  }

  scheduleRetry() {
    if (this.stopped || this.retryTimer !== null) return
    const delay = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * (2 ** this.retryAttempt))
    this.retryAttempt = Math.min(10, this.retryAttempt + 1)
    this.retryTimer = this.scheduler.setTimeout(() => {
      this.retryTimer = null
      if (!this.stopped) void this.flush()
    }, delay)
    this.retryTimer?.unref?.()
  }

  async sendBatch(observations) {
    const body = {
      runtime_mode: 'packaged',
      app_version: this.appVersion,
      observations
    }
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') >= MAX_BODY_BYTES) {
      return false
    }
    if (this.cloudClient && typeof this.cloudClient.request === 'function') {
      await this.cloudClient.request('/cn-prices/observations', {
        method: 'POST',
        body,
        timeoutMs: this.requestTimeoutMs
      })
      return true
    }
    if (!this.auth || typeof this.auth.getSession !== 'function') return false
    let session = await this.auth.getSession()
    const doPost = (token) => this.fetch(feedbackApiUrl(this.config, '/cn-prices/observations'), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    let response = await doPost(session.accessToken)
    if (response.status === 401) {
      this.auth.invalidate?.()
      session = await this.auth.getSession({ force: true })
      response = await doPost(session.accessToken)
    }
    return Boolean(response?.ok)
  }

  flush() {
    if (!this.isEnabled()) return Promise.resolve(false)
    if (this.inFlight) return this.inFlight
    const op = this.performFlush()
      .catch(() => false)
      .finally(() => {
        if (this.inFlight === op) this.inFlight = null
      })
    this.inFlight = op
    return op
  }

  async performFlush() {
    if (this.pendingByCooldownKey.size === 0) return false
    const selected = []
    const baseBytes = Buffer.byteLength(JSON.stringify({
      runtime_mode: 'packaged',
      app_version: this.appVersion,
      observations: []
    }))
    let totalBytes = baseBytes

    for (const item of this.pendingByCooldownKey.values()) {
      const itemBytes = Buffer.byteLength(JSON.stringify(item.observation)) + (selected.length ? 1 : 0)
      if (selected.length >= this.maxBatchSize || totalBytes + itemBytes >= MAX_BODY_BYTES) break
      selected.push(item)
      totalBytes += itemBytes
    }

    if (!selected.length) return false

    // 取出待发快照（如果发送期间有同 queryId 更新，只删除相同引用的条目）
    try {
      const ok = await this.sendBatch(selected.map((entry) => entry.observation))
      if (!ok) {
        this.scheduleRetry()
        return false
      }
      this.retryAttempt = 0
      const until = this.now() + this.cooldownMs
      for (const sent of selected) {
        const current = this.pendingByCooldownKey.get(sent.cooldownKey)
        if (current === sent) {
          this.pendingByCooldownKey.delete(sent.cooldownKey)
        }
        if (sent.queryId && this.queryIdToCooldownKey.get(sent.queryId) === sent.cooldownKey) {
          this.queryIdToCooldownKey.delete(sent.queryId)
        }
        this.cooldownUntil.set(sent.cooldownKey, until)
      }
      // 如果队列中还有剩余批次，继续下一批
      if (this.pendingByCooldownKey.size > 0 && !this.stopped) {
        this.scheduleDebounceFlush()
      }
      return true
    } catch {
      this.scheduleRetry()
      return false
    }
  }

  stop() {
    this.stopped = true
    if (this.debounceTimer !== null) {
      this.scheduler.clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer !== null) {
      this.scheduler.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}

export { isPermanentLeagueName }
