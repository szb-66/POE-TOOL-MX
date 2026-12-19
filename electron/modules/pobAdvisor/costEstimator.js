import { getServer } from '../../../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { resolveBaselinePrices } from '../../../shared/pobAdvisorPatchRules.js'

const STALE_REFRESH_MS = 24 * 60 * 60 * 1000
const LIVE_FRESH_MS = 2 * 60 * 60 * 1000
const CACHED_VALID_MS = 72 * 60 * 60 * 1000
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000

const DC_RATE_MIN = 10
const DC_RATE_MAX = 10000

export const OIL_META = Object.freeze({
  ClearOil: { en: 'Clear Oil', zh: '清澈圣油', shortZh: '清澈' },
  SepiaOil: { en: 'Sepia Oil', zh: '深褐圣油', shortZh: '深褐' },
  AmberOil: { en: 'Amber Oil', zh: '琥珀圣油', shortZh: '琥珀' },
  VerdantOil: { en: 'Verdant Oil', zh: '翠绿圣油', shortZh: '翠绿' },
  TealOil: { en: 'Teal Oil', zh: '青色圣油', shortZh: '青色' },
  AzureOil: { en: 'Azure Oil', zh: '蔚蓝圣油', shortZh: '蔚蓝' },
  IndigoOil: { en: 'Indigo Oil', zh: '靛蓝圣油', shortZh: '靛蓝' },
  VioletOil: { en: 'Violet Oil', zh: '紫色圣油', shortZh: '紫色' },
  CrimsonOil: { en: 'Crimson Oil', zh: '猩红圣油', shortZh: '猩红' },
  BlackOil: { en: 'Black Oil', zh: '漆黑圣油', shortZh: '漆黑' },
  OpalescentOil: { en: 'Opalescent Oil', zh: '乳白圣油', shortZh: '乳白' },
  SilverOil: { en: 'Silver Oil', zh: '白银圣油', shortZh: '白银' },
  GoldenOil: { en: 'Golden Oil', zh: '金色圣油', shortZh: '金色' },
  TaintedOil: { en: 'Tainted Oil', zh: '污秽圣油', shortZh: '污秽' },
  ReflectiveOil: { en: 'Reflective Oil', zh: '反射圣油', shortZh: '反射' }
})

const CURRENCY_LOOKUP_ALIASES = Object.freeze({
  chaos: { resourceIds: ['currency:chaos'], names: ['Chaos Orb', '混沌石'] },
  divine: { resourceIds: ['currency:divine'], names: ['Divine Orb', '神圣石'] },
  exalted: { resourceIds: ['currency:exalted'], names: ['Exalted Orb', '崇高石'] },
  vaal: { resourceIds: ['currency:vaal'], names: ['Vaal Orb', '瓦尔宝珠'] },
  gcp: { resourceIds: ['currency:gcp'], names: ["Gemcutter's Prism", '宝石匠的棱镜'] },
  regret: { resourceIds: ['currency:regret'], names: ['Orb of Regret', '后悔石'] },
  scouring: { resourceIds: ['currency:scouring'], names: ['Orb of Scouring', '重铸石'] },
  alchemy: { resourceIds: ['currency:alchemy'], names: ['Orb of Alchemy', '点金石'] },
  regal: { resourceIds: ['currency:regal'], names: ['Regal Orb', '富豪石'] },
  alteration: { resourceIds: ['currency:alteration'], names: ['Orb of Alteration', '改造石'] },
  augmentation: { resourceIds: ['currency:augmentation'], names: ['Orb of Augmentation', '增幅石'] },
  annulment: { resourceIds: ['currency:annulment'], names: ['Orb of Annulment', '无效石', '剥离石'] },
  lesserEmber: { resourceIds: [], names: ['Lesser Eldritch Ember', '次级古灵余烬', '低阶古灵余烬'] },
  greaterEmber: { resourceIds: [], names: ['Greater Eldritch Ember', '高级古灵余烬', '高阶古灵余烬'] },
  grandEmber: { resourceIds: [], names: ['Grand Eldritch Ember', '宏伟古灵余烬', '特级古灵余烬'] },
  lesserIchor: { resourceIds: [], names: ['Lesser Eldritch Ichor', '次级古灵溶液', '低阶古灵溶液'] },
  greaterIchor: { resourceIds: [], names: ['Greater Eldritch Ichor', '高级古灵溶液', '高阶古灵溶液'] },
  grandIchor: { resourceIds: [], names: ['Grand Eldritch Ichor', '宏伟古灵溶液', '特级古灵溶液'] }
})

const LIFEFORCE_NAMES = Object.freeze([
  'Vivid Crystallised Lifeforce',
  'Wild Crystallised Lifeforce',
  'Primal Crystallised Lifeforce',
  '黄晶命能',
  '紫晶命能',
  '青晶命能',
  '生机命能',
  '狂野命能',
  '原始命能'
])

const HARVEST_RES_SWAP_LIFEFORCE_COST = 500

const BENCH_COST_BY_ID = Object.freeze({
  res_fire: { currency: 'chaos', amount: 3, label: '单元素抗性工艺台' },
  res_cold: { currency: 'chaos', amount: 3, label: '单元素抗性工艺台' },
  res_lightning: { currency: 'chaos', amount: 3, label: '单元素抗性工艺台' },
  res_fire_cold: { currency: 'chaos', amount: 3, label: '双元素抗性工艺台' },
  res_fire_lightning: { currency: 'chaos', amount: 3, label: '双元素抗性工艺台' },
  res_cold_lightning: { currency: 'chaos', amount: 3, label: '双元素抗性工艺台' },
  res_fire_chaos: { currency: 'chaos', amount: 4, label: '元素+混沌抗性工艺台' },
  res_cold_chaos: { currency: 'chaos', amount: 4, label: '元素+混沌抗性工艺台' },
  res_lightning_chaos: { currency: 'chaos', amount: 4, label: '元素+混沌抗性工艺台' },
  res_all_ele: { currency: 'chaos', amount: 4, label: '全元素抗性工艺台' },
  attr_str: { currency: 'chaos', amount: 3, label: '属性工艺台' },
  attr_dex: { currency: 'chaos', amount: 3, label: '属性工艺台' },
  attr_int: { currency: 'chaos', amount: 3, label: '属性工艺台' },
  attr_str_dex: { currency: 'chaos', amount: 3, label: '双属性工艺台' },
  attr_str_int: { currency: 'chaos', amount: 3, label: '双属性工艺台' },
  attr_dex_int: { currency: 'chaos', amount: 3, label: '双属性工艺台' },
  accuracy: { currency: 'chaos', amount: 3, label: '命中值工艺台' },
  attack_speed_gloves: { currency: 'chaos', amount: 4, label: '攻击速度工艺台' },
  attack_speed_weapon: { currency: 'chaos', amount: 4, label: '武器攻速工艺台' },
  cast_speed_weapon: { currency: 'chaos', amount: 4, label: '武器施法速度工艺台' },
  cast_speed_jewellery: { currency: 'chaos', amount: 4, label: '饰品施法速度工艺台' },
  minion_speed_weapon: { currency: 'chaos', amount: 4, label: '召唤攻速工艺台' },
  crit_chance_weapon: { currency: 'chaos', amount: 4, label: '暴击率工艺台' },
  crit_multi_amulet: { currency: 'chaos', amount: 4, label: '暴击伤害工艺台' },
  dot_multi_weapon: { currency: 'chaos', amount: 4, label: '持续伤害加成工艺台' },
  mana_cost_minus: { currency: 'chaos', amount: 3, label: '非引导减蓝耗工艺台' },
  life_body: { currency: 'chaos', amount: 4, label: '胸甲最大生命工艺台' },
  life_general: { currency: 'chaos', amount: 4, label: '最大生命工艺台' },
  es_body: { currency: 'chaos', amount: 4, label: '胸甲能量护盾工艺台' },
  es_general: { currency: 'chaos', amount: 4, label: '能量护盾工艺台' },
  phys_taken_as_body: { currency: 'chaos', amount: 4, label: '物理转元素承受工艺台' },
  phys_taken_as_helm: { currency: 'chaos', amount: 4, label: '物理转元素承受工艺台' },
  ms_boots: { currency: 'chaos', amount: 4, label: '移动速度工艺台' },
  minion_dmg_gloves: { currency: 'chaos', amount: 4, label: '召唤物伤害工艺台' },
  minion_dmg_weapon: { currency: 'chaos', amount: 4, label: '武器召唤伤害工艺台' },
  spell_dmg_weapon: { currency: 'chaos', amount: 4, label: '法术伤害工艺台' },
  phys_pct_weapon: { currency: 'chaos', amount: 4, label: '武器物理伤害工艺台' },
  edwa_jewellery: { currency: 'chaos', amount: 4, label: '攻击元素伤害工艺台' },
  inc_dmg_gloves_jewellery: { currency: 'chaos', amount: 4, label: '全局伤害工艺台' }
})

let activeBaselinePatchFingerprint = ''
let activeBaselinePrices = resolveBaselinePrices(null)

export function applyAdvisorBaselinePricePatches(baselinePricesPatch = null, fingerprint = '') {
  if (fingerprint && fingerprint === activeBaselinePatchFingerprint) return false
  activeBaselinePatchFingerprint = String(fingerprint || '')
  activeBaselinePrices = resolveBaselinePrices(baselinePricesPatch)
  return true
}

export function resetAdvisorBaselinePricePatches() {
  activeBaselinePatchFingerprint = ''
  activeBaselinePrices = resolveBaselinePrices(null)
}

export function getActiveBaselinePrices() {
  return {
    dcRate: activeBaselinePrices.dcRate,
    oils: { ...activeBaselinePrices.oils },
    currencies: { ...activeBaselinePrices.currencies }
  }
}

function normalizeLookupName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function parseValidDcRate(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number' || typeof raw === 'string') {
    const num = Number(raw)
    return Number.isFinite(num) && num >= DC_RATE_MIN && num <= DC_RATE_MAX
      ? Number(num.toFixed(2))
      : null
  }
  if (typeof raw === 'object') {
    const candidates = [raw.value, raw.chaosPerDivine, raw.rawChaosPerDivine, raw.rate]
    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined || candidate === '') continue
      const num = Number(candidate)
      if (Number.isFinite(num) && num >= DC_RATE_MIN && num <= DC_RATE_MAX) {
        return Number(num.toFixed(2))
      }
    }
  }
  return null
}

/**
 * Safely extract a valid positive D:C exchange rate from either a plain number
 * or an object returned by PriceCheckService.getStatus().dcRate ({ value, source, updatedAt, ... }).
 */
export function extractDcRateValue(raw) {
  return parseValidDcRate(raw)
}

function confidenceRank(confidence) {
  if (confidence === 'live') return 2
  if (confidence === 'cached') return 1
  return 0
}

function mergeConfidence(list = []) {
  if (!list.length) return 'baseline'
  let minRank = 2
  for (const c of list) {
    minRank = Math.min(minRank, confidenceRank(c))
  }
  if (minRank >= 2) return 'live'
  if (minRank === 1) return 'cached'
  return 'baseline'
}

export function formatChaosAmount(chaos) {
  const num = Number(chaos) || 0
  if (num <= 0) return '0C'
  if (num < 1) return `${Number(num.toFixed(1))}C`
  if (num < 10) return `${Number(num.toFixed(1)).toString().replace(/\.0$/, '')}C`
  return `${Math.round(num)}C`
}

export function formatDivineAmount(divine) {
  const num = Number(divine) || 0
  if (num <= 0) return '0D'
  if (num < 0.1) return `${Number(num.toFixed(2))}D`
  if (num < 10) return `${Number(num.toFixed(1)).toString().replace(/\.0$/, '')}D`
  return `${Math.round(num)}D`
}

export function formatCostDisplay(chaos, divine, dcRate = 150, { allowFree = false, includeBothAboveChaos = 30 } = {}) {
  const c = Number(chaos) || 0
  const d = Number(divine) || 0
  if (c <= 0.001) {
    return allowFree ? '免费' : '近乎零成本'
  }
  if (c >= dcRate * 0.75) {
    return `约 ${formatDivineAmount(d)}`
  }
  if (c >= includeBothAboveChaos && d >= 0.15) {
    return `约 ${formatChaosAmount(c)} (${formatDivineAmount(d)})`
  }
  return `约 ${formatChaosAmount(c)}`
}

function resolveFreshnessConfidence(timestampMs, nowMs) {
  const ts = Number(timestampMs)
  if (!Number.isFinite(ts) || ts <= 0) return 'cached'
  const age = nowMs - ts
  if (age < 0) return 'live'
  if (age <= LIVE_FRESH_MS) return 'live'
  if (age <= CACHED_VALID_MS) return 'cached'
  return 'cached'
}

export function formatOilRecipeZh(recipe = [], { short = false } = {}) {
  if (!Array.isArray(recipe) || !recipe.length) return ''
  return recipe
    .map(oil => {
      const meta = OIL_META[oil]
      if (!meta) return oil
      return short ? meta.shortZh : meta.zh
    })
    .join(' + ')
}

export class CostEstimator {
  constructor({
    server = getServer(),
    priceCheckService = null,
    craftingService = null,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    internationalDcRateService = null,
    stashValuationService = null,
    getLeague = null,
    now = () => Date.now()
  } = {}) {
    this.server = server && typeof server === 'object' ? server : (server ? getServer(server) : getServer())
    this.priceCheckService = priceCheckService
    this.craftingService = craftingService
    this.cnPriceDbProvider = cnPriceDbProvider || (this.server?.id === 'cn' ? stashValuationService?.priceProvider || null : null)
    this.poeNinjaPriceProvider = poeNinjaPriceProvider || (this.server?.id === 'international' ? stashValuationService?.priceProvider || null : null)
    this.internationalDcRateService = internationalDcRateService
    this.stashValuationService = stashValuationService
    this.getLeague = getLeague
    this.now = now
    this._lastBackgroundRefreshAt = 0
    this._backgroundRefreshPromise = null
  }

  get serverId() {
    return this.server?.id === 'international' ? 'international' : 'cn'
  }

  resolveLeague(explicitLeague = '') {
    const direct = String(explicitLeague || '').trim()
    if (direct) return direct
    if (typeof this.getLeague === 'function') {
      const fromFn = String(this.getLeague() || '').trim()
      if (fromFn) return fromFn
    }
    const status = this.priceCheckService?.getStatus?.()
    if (status?.league) return String(status.league).trim()
    return ''
  }

  /**
   * Read the best available D:C exchange rate with zero blocking.
   * Priority:
   * 1. priceCheckService.getStatus().dcRate (object { value } or number)
   * 2. Server-specific local cache (CN craftingService.prices / Intl internationalDcRateService & PoeNinjaPriceProvider)
   * 3. Hot-updatable baseline dcRate
   */
  resolveDcRateInfo(explicitLeague = '') {
    const nowMs = this.now()
    const resolvedLeague = this.resolveLeague(explicitLeague)
    const isolatedLeague = this.serverId !== 'international' && isChallengeCurrencyIsolatedLeague(resolvedLeague)

    const directRate = resolvedLeague && typeof this.priceCheckService?.currentDcRate === 'function'
      ? this.priceCheckService.currentDcRate(resolvedLeague)
      : null
    const status = directRate ? { dcRate: directRate } : this.priceCheckService?.getStatus?.()
    const statusSource = String(status?.dcRate?.source || '')
    const isBlockedChallengeAutoRate = isolatedLeague && (statusSource === 'cn-price-db' || statusSource === 'poecurrency.top')
    const fromPriceCheck = isBlockedChallengeAutoRate
      ? null
      : (extractDcRateValue(status?.dcRate) ?? extractDcRateValue(status?.exchangeRate?.chaosPerDivine))
    if (fromPriceCheck) {
      const stale = Boolean(status?.dcRate?.stale)
      const updatedAt = status?.dcRate?.updatedAt ? Date.parse(status.dcRate.updatedAt) : 0
      const confidence = stale ? 'cached' : (updatedAt ? resolveFreshnessConfidence(updatedAt, nowMs) : 'live')
      return { value: fromPriceCheck, confidence, source: 'priceCheck' }
    }

    if (this.serverId === 'international') {
      const intlRate = this._readInternationalDcRateCache(resolvedLeague)
      if (intlRate) return intlRate
    } else {
      const cnDbCatalog = this._readCnPriceDbCatalogSync(resolvedLeague)
      const cnDbDc = cnDbCatalog?.isolatedLeague ? null : extractDcRateValue(cnDbCatalog?.chaosPerDivine)
      if (cnDbDc) {
        return {
          value: cnDbDc,
          confidence: resolveFreshnessConfidence(cnDbCatalog?.fetchedAt, nowMs),
          source: 'cnPriceDb'
        }
      }
      const cnRate = this._readCnCraftingUnitPrice('divine', [], [], resolvedLeague)
      if (cnRate && cnRate.chaos >= DC_RATE_MIN && cnRate.chaos <= DC_RATE_MAX) {
        return { value: Number(cnRate.chaos.toFixed(2)), confidence: cnRate.confidence, source: cnRate.source }
      }
    }

    const baseline = getActiveBaselinePrices()
    return { value: baseline.dcRate, confidence: 'baseline', source: 'baseline' }
  }

  resolveDcRate(explicitLeague = '') {
    return this.resolveDcRateInfo(explicitLeague).value
  }

  _readInternationalDcRateCache(explicitLeague = '') {
    const nowMs = this.now()
    const league = this.resolveLeague(explicitLeague)

    // 1. InternationalDcRateService memory cache
    const ratesCache = this.internationalDcRateService?.ratesCache
    if (ratesCache instanceof Map && ratesCache.size > 0) {
      const entry = (league && ratesCache.get(league)) || [...ratesCache.values()][0]
      const val = extractDcRateValue(entry)
      if (val) {
        return {
          value: val,
          confidence: resolveFreshnessConfidence(entry?.fetchedAt, nowMs),
          source: 'internationalDcRate'
        }
      }
    }

    // 2. PoeNinjaPriceProvider memory cache
    const catalog = this._readPoeNinjaCatalogSync(league)
    const ninjaDc = extractDcRateValue(catalog?.chaosPerDivine)
    if (ninjaDc) {
      return {
        value: ninjaDc,
        confidence: resolveFreshnessConfidence(catalog?.fetchedAt, nowMs),
        source: 'poeNinja'
      }
    }
    return null
  }

  _readPoeNinjaCatalogSync(league = '') {
    const provider = this.poeNinjaPriceProvider || this.stashValuationService?.priceProvider || null
    if (!provider) return null
    const mem = provider.memoryCache
    if (mem instanceof Map && mem.size > 0) {
      if (league && mem.has(league)) return mem.get(league)
      return [...mem.values()][0] || null
    }
    if (typeof provider.getCachedCatalogSync === 'function') {
      return provider.getCachedCatalogSync(league) || null
    }
    return null
  }

  _readPoeNinjaItemPrice(names = [], league = '') {
    const catalog = this._readPoeNinjaCatalogSync(league)
    if (!catalog) return null
    const exactByName = catalog.indexes?.exactByName
    if (!exactByName || typeof exactByName !== 'object') return null
    const nowMs = this.now()
    const confidence = resolveFreshnessConfidence(catalog.fetchedAt, nowMs)

    for (const rawName of names) {
      const key = normalizeLookupName(rawName)
      if (!key) continue
      const entry = exactByName[key]
      const val = Number(entry?.chaosValue)
      if (Number.isFinite(val) && val > 0) {
        return { chaos: Number(val.toFixed(4)), confidence, source: 'poeNinja' }
      }
    }
    return null
  }

  _readCnCraftingPriceRecords() {
    const prices = this.craftingService?.prices
    if (!prices) return { records: [], overrides: {}, fetchedAt: 0 }
    if (typeof prices.getSnapshot === 'function') {
      try {
        const snap = prices.getSnapshot()
        if (snap && Array.isArray(snap.records)) {
          return {
            records: snap.records,
            overrides: snap.overrides || {},
            fetchedAt: Number(snap.fetchedAt) || 0
          }
        }
      } catch { /* fallback to raw fields */ }
    }
    return {
      records: Array.isArray(prices.records) ? prices.records : [],
      overrides: prices.overrides && typeof prices.overrides === 'object' ? prices.overrides : {},
      fetchedAt: Number(prices.fetchedAt) || 0
    }
  }

  _readCnRecordChaosValue(record, divineChaosFallback) {
    if (!record || typeof record !== 'object') return null
    const directChaos = Number(record.chaosValue)
    if (Number.isFinite(directChaos) && directChaos > 0) return directChaos
    const avg = Number(record.sellAverage ?? record.sell_avg)
    if (!Number.isFinite(avg) || avg <= 0) return null
    const unit = String(record.currencyUnit ?? record.currency_unit ?? 'c').toLowerCase()
    if (unit === 'c') return avg
    if (unit === 'd' && divineChaosFallback > 0) return avg * divineChaosFallback
    return null
  }

  _readCnPriceDbCatalogSync(league = '') {
    const provider = this.cnPriceDbProvider
    if (!provider || typeof provider.getCachedCatalogSync !== 'function') return null
    return provider.getCachedCatalogSync(this.resolveLeague(league)) || null
  }

  _readCnCraftingUnitPrice(key, explicitNames = [], explicitResourceIds = [], explicitLeague = '') {
    const alias = CURRENCY_LOOKUP_ALIASES[key] || { resourceIds: [], names: [] }
    const resourceIds = explicitResourceIds.length ? explicitResourceIds : alias.resourceIds
    const names = explicitNames.length ? explicitNames : alias.names
    const nowMs = this.now()
    const resolvedLeague = this.resolveLeague(explicitLeague)
    const isolatedLeague = isChallengeCurrencyIsolatedLeague(resolvedLeague)

    const { records, overrides, fetchedAt } = this._readCnCraftingPriceRecords()
    for (const rid of resourceIds) {
      const ov = Number(overrides?.[rid])
      if (Number.isFinite(ov) && ov > 0) {
        return { chaos: Number(ov.toFixed(4)), confidence: 'live', source: 'craftingOverride' }
      }
    }

    const cnCatalog = this._readCnPriceDbCatalogSync(resolvedLeague)
    const exactByName = cnCatalog?.indexes?.exactByName
    if (exactByName && typeof exactByName === 'object') {
      for (const rawName of names) {
        const lookup = normalizeLookupName(rawName)
        if (!lookup) continue
        const entry = exactByName[lookup]
        const val = Number(entry?.chaosValue)
        if (Number.isFinite(val) && val > 0) {
          return {
            chaos: Number(val.toFixed(4)),
            confidence: resolveFreshnessConfidence(cnCatalog.fetchedAt, nowMs),
            source: 'cnPriceDb'
          }
        }
      }
    }

    if (isolatedLeague || cnCatalog?.isolatedLeague) return null
    if (!records.length) return null
    const divineRec = records.find(r =>
      r?.resourceId === 'currency:divine' ||
      ['神圣石', 'divine orb'].includes(normalizeLookupName(r?.itemName || r?.item_name || r?.engname))
    )
    const divineChaosFallback = Number(divineRec?.chaosValue) ||
      (String(divineRec?.currencyUnit || 'c').toLowerCase() === 'c' ? Number(divineRec?.sellAverage) : 0) ||
      getActiveBaselinePrices().dcRate

    const nameSet = new Set(names.map(normalizeLookupName).filter(Boolean))
    const idSet = new Set(resourceIds.filter(Boolean))

    for (const record of records) {
      if (!record || typeof record !== 'object') continue
      const matchById = idSet.size > 0 && idSet.has(record.resourceId)
      const recNames = [record.itemName, record.item_name, record.engname].map(normalizeLookupName).filter(Boolean)
      const matchByName = recNames.some(n => nameSet.has(n))
      if (!matchById && !matchByName) continue
      const chaos = this._readCnRecordChaosValue(record, divineChaosFallback)
      if (chaos && chaos > 0) {
        const confidence = record.valid === false ? 'cached' : resolveFreshnessConfidence(fetchedAt, nowMs)
        return { chaos: Number(chaos.toFixed(4)), confidence, source: 'craftingCache' }
      }
    }
    return null
  }

  lookupCurrencyPrice(currencyKey, explicitLeague = '') {
    if (currencyKey === 'chaos') {
      return { chaos: 1, confidence: 'live', source: 'anchor' }
    }
    if (currencyKey === 'divine') {
      const dc = this.resolveDcRateInfo(explicitLeague)
      return { chaos: dc.value, confidence: dc.confidence, source: dc.source }
    }

    const league = this.resolveLeague(explicitLeague)
    if (currencyKey === 'harvestResSwap') {
      const lifeforce = this.serverId === 'international'
        ? this._readPoeNinjaItemPrice(LIFEFORCE_NAMES, league)
        : this._readCnCraftingUnitPrice('harvestResSwap', LIFEFORCE_NAMES, [], league)
      if (lifeforce && lifeforce.chaos > 0) {
        // poe.ninja / CN records typically quote per 1 lifeforce (around 0.01~0.03C); guard if already quoted per stack
        const swapChaos = lifeforce.chaos < 0.5
          ? lifeforce.chaos * HARVEST_RES_SWAP_LIFEFORCE_COST
          : lifeforce.chaos
        return {
          chaos: Number(Math.max(0.5, swapChaos).toFixed(2)),
          confidence: lifeforce.confidence,
          source: lifeforce.source
        }
      }
      const baseline = getActiveBaselinePrices()
      return { chaos: baseline.currencies.harvestResSwap, confidence: 'baseline', source: 'baseline' }
    }

    const alias = CURRENCY_LOOKUP_ALIASES[currencyKey]
    if (alias) {
      const hit = this.serverId === 'international'
        ? this._readPoeNinjaItemPrice(alias.names, league)
        : this._readCnCraftingUnitPrice(currencyKey, alias.names, alias.resourceIds, league)
      if (hit) return hit
    }

    const baseline = getActiveBaselinePrices()
    const fallback = Number(baseline.currencies[currencyKey])
    return {
      chaos: Number.isFinite(fallback) && fallback > 0 ? fallback : 1,
      confidence: 'baseline',
      source: 'baseline'
    }
  }

  lookupOilPrice(oilKey, explicitLeague = '') {
    const meta = OIL_META[oilKey]
    const league = this.resolveLeague(explicitLeague)
    if (meta) {
      const names = [meta.en, meta.zh]
      const hit = this.serverId === 'international'
        ? this._readPoeNinjaItemPrice(names, league)
        : this._readCnCraftingUnitPrice(`oil:${oilKey}`, names, [], league)
      if (hit) return hit
    }

    const baseline = getActiveBaselinePrices()
    const fallback = Number(baseline.oils[oilKey])
    return {
      chaos: Number.isFinite(fallback) && fallback > 0 ? fallback : 1,
      confidence: 'baseline',
      source: 'baseline'
    }
  }

  /**
   * Non-blocking cache warm-up: loads disk cache if empty, and triggers silent
   * background network refresh ONLY when cache is missing or older than 24h.
   * Never throws and never blocks PoB analysis.
   */
  warmCacheIfStale(explicitLeague = '') {
    const nowMs = this.now()
    if (this._backgroundRefreshPromise) return this._backgroundRefreshPromise
    if (this._lastBackgroundRefreshAt > 0 && nowMs - this._lastBackgroundRefreshAt < REFRESH_COOLDOWN_MS) {
      return Promise.resolve({ triggered: false, reason: 'cooldown' })
    }

    const league = this.resolveLeague(explicitLeague)
    const task = (async () => {
      try {
        if (this.serverId === 'international') {
          let refreshed = false
          if (typeof this.internationalDcRateService?.ensureLoaded === 'function') {
            await this.internationalDcRateService.ensureLoaded().catch(() => {})
          }
          const dcEntry = league && this.internationalDcRateService?.ratesCache instanceof Map
            ? this.internationalDcRateService.ratesCache.get(league)
            : null
          const dcStale = !dcEntry || (nowMs - Number(dcEntry.fetchedAt || 0) > STALE_REFRESH_MS)
          if (dcStale && league && typeof this.internationalDcRateService?.getDcRate === 'function') {
            this._lastBackgroundRefreshAt = nowMs
            refreshed = true
            await this.internationalDcRateService.getDcRate({ league }).catch(() => {})
          }

          const provider = this.poeNinjaPriceProvider || this.stashValuationService?.priceProvider || null
          if (provider && league) {
            let cached = null
            if (typeof provider.loadCachedCatalog === 'function') {
              cached = await provider.loadCachedCatalog(league).catch(() => null)
            }
            const catStale = !cached || (nowMs - Number(cached.fetchedAt || 0) > STALE_REFRESH_MS)
            if (catStale && typeof provider.fetchLeaguePrices === 'function') {
              this._lastBackgroundRefreshAt = nowMs
              refreshed = true
              await provider.fetchLeaguePrices({ league }).catch(() => {})
            }
          }
          return { triggered: refreshed, serverId: 'international' }
        }

        // CN server: load disk cache via craftingService.initializePrices() first; only refresh if missing or > 24h stale
        let refreshed = false
        if (this.craftingService) {
          if (typeof this.craftingService.initializePrices === 'function') {
            await this.craftingService.initializePrices().catch(() => {})
          }
          const fetchedAt = Number(this.craftingService.prices?.fetchedAt) || 0
          const records = Array.isArray(this.craftingService.prices?.records) ? this.craftingService.prices.records : []
          const isStale = records.length === 0 || fetchedAt <= 0 || (nowMs - fetchedAt > STALE_REFRESH_MS)
          if (isStale && typeof this.craftingService.prices?.refresh === 'function') {
            this._lastBackgroundRefreshAt = nowMs
            refreshed = true
            await this.craftingService.prices.refresh().catch(() => {})
          }
        }
        return { triggered: refreshed, serverId: 'cn' }
      } catch {
        return { triggered: false, reason: 'error' }
      } finally {
        this._backgroundRefreshPromise = null
      }
    })()

    this._backgroundRefreshPromise = task
    return task
  }

  _buildEstimateResult({ breakdown = [], dcRateInfo, allowFree = false, extra = {} }) {
    const dcRate = dcRateInfo.value
    const totalChaos = Number(breakdown.reduce((sum, item) => sum + (Number(item.chaos) || 0), 0).toFixed(2))
    const divine = totalChaos > 0 ? Number((totalChaos / dcRate).toFixed(4)) : 0
    const confidences = breakdown.map(item => item.confidence).filter(Boolean)
    if (totalChaos > 0) confidences.push(dcRateInfo.confidence)
    const confidence = breakdown.length ? mergeConfidence(confidences) : dcRateInfo.confidence

    return {
      chaos: totalChaos,
      divine,
      dcRate,
      displayText: formatCostDisplay(totalChaos, divine, dcRate, { allowFree }),
      confidence,
      breakdown,
      ...extra
    }
  }

  /**
   * 1. Amulet Anoint cost (3 oils summed precisely with Chinese recipe summary).
   */
  estimateAnointCost(recipe = [], { league = '' } = {}) {
    const oils = Array.isArray(recipe) ? recipe.filter(Boolean) : []
    const dcRateInfo = this.resolveDcRateInfo(league)
    if (!oils.length) {
      return this._buildEstimateResult({ breakdown: [], dcRateInfo, allowFree: true, extra: { recipeSummary: '' } })
    }

    const counts = new Map()
    for (const oil of oils) {
      counts.set(oil, (counts.get(oil) || 0) + 1)
    }

    const breakdown = []
    for (const [oilKey, count] of counts.entries()) {
      const unit = this.lookupOilPrice(oilKey, league)
      const meta = OIL_META[oilKey]
      const chaos = Number((unit.chaos * count).toFixed(2))
      breakdown.push({
        key: oilKey,
        label: meta ? meta.zh : oilKey,
        count,
        unitChaos: unit.chaos,
        chaos,
        confidence: unit.confidence
      })
    }

    const res = this._buildEstimateResult({ breakdown, dcRateInfo })
    const shortRecipe = formatOilRecipeZh(oils, { short: true })
    const divinePart = res.divine >= 0.15 ? ` (${formatDivineAmount(res.divine)})` : ''
    const recipeSummary = `${shortRecipe}圣油 ≈ ${formatChaosAmount(res.chaos)}${divinePart}`
    return {
      ...res,
      recipeSummary
    }
  }

  /**
   * 2. Crafting steps cost (Crafting Bench, Harvest Res Swap, Eldritch Implicit Ember/Ichor).
   */
  estimateCraftingStepsCost(steps = [], { league = '' } = {}) {
    const list = Array.isArray(steps) ? steps.filter(Boolean) : []
    const dcRateInfo = this.resolveDcRateInfo(league)
    if (!list.length) {
      return this._buildEstimateResult({ breakdown: [], dcRateInfo, allowFree: true })
    }

    const breakdown = []
    for (const step of list) {
      if (step.type === 'bench') {
        if (step.replacedExisting) {
          const scour = this.lookupCurrencyPrice('scouring', league)
          breakdown.push({
            key: 'scouring',
            label: '重铸石（洗除旧工艺）',
            count: 1,
            unitChaos: scour.chaos,
            chaos: Number(scour.chaos.toFixed(2)),
            confidence: scour.confidence
          })
        }
        const spec = (step.craftId && BENCH_COST_BY_ID[step.craftId]) || { currency: 'chaos', amount: 4, label: '工艺台附魔' }
        const unit = this.lookupCurrencyPrice(spec.currency, league)
        const chaos = Number((unit.chaos * spec.amount).toFixed(2))
        breakdown.push({
          key: `bench:${step.craftId || 'generic'}`,
          label: spec.label,
          count: spec.amount,
          unitChaos: unit.chaos,
          chaos,
          confidence: unit.confidence
        })
      } else if (step.type === 'harvest') {
        const swap = this.lookupCurrencyPrice('harvestResSwap', league)
        breakdown.push({
          key: 'harvestResSwap',
          label: '庄园换抗（500 命能）',
          count: 1,
          unitChaos: swap.chaos,
          chaos: Number(swap.chaos.toFixed(2)),
          confidence: swap.confidence
        })
      } else if (step.type === 'eldritch') {
        const tier = step.tier || 'lesser'
        const rolls = Number(step.expectedRolls) || (Array.isArray(step.implicits) && step.implicits.length >= 2 ? 5 : 4)
        const sources = Array.isArray(step.sources) && step.sources.length
          ? step.sources
          : (step.source ? [step.source] : (Array.isArray(step.implicits) && step.implicits.length >= 2 ? ['exarch', 'eater'] : ['exarch']))
        for (const src of sources) {
          const isEater = src === 'eater'
          const curKey = tier === 'grand'
            ? (isEater ? 'grandIchor' : 'grandEmber')
            : tier === 'greater'
              ? (isEater ? 'greaterIchor' : 'greaterEmber')
              : (isEater ? 'lesserIchor' : 'lesserEmber')
          const unit = this.lookupCurrencyPrice(curKey, league)
          const chaos = Number((unit.chaos * rolls).toFixed(2))
          breakdown.push({
            key: curKey,
            label: isEater ? `次级古灵溶液 ×${rolls}（期望）` : `次级古灵余烬 ×${rolls}（期望）`,
            count: rolls,
            unitChaos: unit.chaos,
            chaos,
            confidence: unit.confidence
          })
        }
      }
    }

    return this._buildEstimateResult({ breakdown, dcRateInfo })
  }

  /**
   * 3. Gem quality / level / support swap cost estimation.
   */
  estimateGemUpgradeCost(gemItem = {}, { league = '' } = {}) {
    const dcRateInfo = this.resolveDcRateInfo(league)
    const kind = String(gemItem?.kind || gemItem?.subType || '')
    const gcp = this.lookupCurrencyPrice('gcp', league)
    const chaosUnit = { chaos: 1, confidence: 'live' }
    const breakdown = []

    if (kind === 'quality20') {
      const fromQ = Math.max(0, Math.min(20, Number(gemItem.fromQuality) || 0))
      const toQ = Math.max(fromQ, Math.min(20, Number(gemItem.toQuality) || 20))
      const missingQ = Math.max(1, toQ - fromQ)
      const directGcpChaos = Number((missingQ * gcp.chaos).toFixed(2))
      // Buying a regular 20/20 gem or using the Lv20 + 1 GCP flip recipe caps practical cost
      const cappedChaos = Number(Math.min(directGcpChaos, Math.max(12, gcp.chaos * 6)).toFixed(2))
      const usedFlipCap = cappedChaos < directGcpChaos
      breakdown.push({
        key: 'gcp',
        label: usedFlipCap ? `常规 20/20 购买或翻面打磨（缺 ${missingQ}% 品质）` : `宝石匠的棱镜 ×${missingQ}`,
        count: usedFlipCap ? 1 : missingQ,
        unitChaos: usedFlipCap ? cappedChaos : gcp.chaos,
        chaos: cappedChaos,
        confidence: gcp.confidence
      })
    } else if (kind === 'levelMax') {
      const estChaos = Number(Math.max(10, Math.min(20, gcp.chaos * 5)).toFixed(2))
      breakdown.push({
        key: 'gem_20_20',
        label: '常规满级 20/20 宝石参考价',
        count: 1,
        unitChaos: estChaos,
        chaos: estChaos,
        confidence: gcp.confidence
      })
    } else if (kind === 'level21') {
      const estChaos = Number(Math.max(35, Math.min(dcRateInfo.value * 0.5, 45)).toFixed(2))
      breakdown.push({
        key: 'gem_21_20',
        label: '瓦尔 21/20 宝石参考价',
        count: 1,
        unitChaos: estChaos,
        chaos: estChaos,
        confidence: 'baseline'
      })
    } else if (kind === 'quality23') {
      const estChaos = Number(Math.max(20, gcp.chaos * 10).toFixed(2))
      breakdown.push({
        key: 'gem_20_23',
        label: '20/23 品质宝石参考价',
        count: 1,
        unitChaos: estChaos,
        chaos: estChaos,
        confidence: gcp.confidence
      })
    } else if (kind === 'replaceSupport') {
      const estChaos = Number(Math.max(8, Math.min(15, gcp.chaos * 4)).toFixed(2))
      breakdown.push({
        key: 'gem_support_20_20',
        label: '常规 20/20 辅助宝石参考价',
        count: 1,
        unitChaos: estChaos,
        chaos: estChaos,
        confidence: gcp.confidence
      })
    } else {
      breakdown.push({
        key: 'gem_misc',
        label: '宝石调整参考价',
        count: 5,
        unitChaos: chaosUnit.chaos,
        chaos: 5,
        confidence: 'baseline'
      })
    }

    return this._buildEstimateResult({ breakdown, dcRateInfo })
  }

  /**
   * 4. Passive tree tweak / mastery swap / respec cost estimation.
   */
  estimatePassiveCost(passiveItem = {}, { league = '' } = {}) {
    const dcRateInfo = this.resolveDcRateInfo(league)
    const subType = String(passiveItem?.subType || '')
    const regret = this.lookupCurrencyPrice('regret', league)

    if (subType === 'next' || subType === 'multiNext') {
      return this._buildEstimateResult({
        breakdown: [],
        dcRateInfo,
        allowFree: true,
        extra: { displayText: '升级免费' }
      })
    }

    if (subType === 'mastery') {
      const chaos = Number(regret.chaos.toFixed(2))
      return this._buildEstimateResult({
        breakdown: [{
          key: 'regret',
          label: '后悔石（切换专精）',
          count: 1,
          unitChaos: regret.chaos,
          chaos,
          confidence: regret.confidence
        }],
        dcRateInfo,
        extra: { displayText: `约 ${formatChaosAmount(chaos)}（1 后悔石）` }
      })
    }

    const count = Math.max(1, Number(passiveItem?.pointsFreed) || passiveItem?.patch?.removeNodeIds?.length || 1)
    const chaos = Number((regret.chaos * count).toFixed(2))
    return this._buildEstimateResult({
      breakdown: [{
        key: 'regret',
        label: `后悔石 ×${count}`,
        count,
        unitChaos: regret.chaos,
        chaos,
        confidence: regret.confidence
      }],
      dcRateInfo,
      extra: { displayText: `约 ${formatChaosAmount(chaos)}（${count} 后悔石）` }
    })
  }

  /**
   * 5. Combined trade listing cost = listing price + crafting steps cost.
   */
  estimateListingTotalCost({ priceDivine = null, listingPriceText = '', craftingSteps = [], league = '' } = {}) {
    const dcRateInfo = this.resolveDcRateInfo(league)
    const safeListingDivine = Number.isFinite(Number(priceDivine)) && Number(priceDivine) > 0
      ? Number(priceDivine)
      : null
    const craftCost = this.estimateCraftingStepsCost(craftingSteps, { league })
    const craftCostDivine = craftCost.divine
    const craftCostChaos = craftCost.chaos

    const totalCostDivine = safeListingDivine != null
      ? Number((safeListingDivine + craftCostDivine).toFixed(4))
      : (craftCostDivine > 0 ? craftCostDivine : null)
    const totalCostChaos = totalCostDivine != null
      ? Number((totalCostDivine * dcRateInfo.value).toFixed(2))
      : null

    let costDisplayText = listingPriceText || ''
    if (safeListingDivine != null && craftCostChaos > 0) {
      const baseText = listingPriceText || formatDivineAmount(safeListingDivine)
      costDisplayText = `${baseText}（含 ${formatChaosAmount(craftCostChaos)} 工艺改造）`
    } else if (!costDisplayText && totalCostChaos != null) {
      costDisplayText = formatCostDisplay(totalCostChaos, totalCostDivine, dcRateInfo.value)
    }

    return {
      listingPriceDivine: safeListingDivine,
      craftCostDivine,
      craftCostChaos,
      craftCost,
      totalCostDivine,
      totalCostChaos,
      dcRate: dcRateInfo.value,
      costDisplayText
    }
  }
}
