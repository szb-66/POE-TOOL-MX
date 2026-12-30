/**
 * Purpose: 浮士德商人商店（12×12 异步集市页）批量上架背包物品共享定价规则、默认过滤与防误卖纯函数。
 * 约定：商人商店价格输入框严格使用正整数（与 shared/faustusPricing.js 保持完全一致）。
 */
import { serverStorage as localStorage } from './serverStorage.js'
import { stripItemNameDecorations } from './itemNameDecoration.js'
import { FAUSTUS_CURRENCY, FAUSTUS_CURRENCY_LABELS } from './faustusPricing.js'

export const FAUSTUS_BATCH_LISTING_STORAGE_KEY = 'faustusBatchListingConfig'
export const FAUSTUS_BATCH_PRICING_MODES = Object.freeze(['auto', 'fixed'])

export const FAUSTUS_BATCH_LISTING_LIMITS = Object.freeze({
  minMultiplierPercent: 50,
  maxMultiplierPercent: 150,
  minListChaos: 0,
  maxListChaos: 100000,
  minDivineSwitchThreshold: 0.1,
  maxDivineSwitchThreshold: 1000,
  minHighValueWarnDivine: 0.1,
  maxHighValueWarnDivine: 10000,
  minFixedPriceAmount: 1,
  maxFixedPriceAmount: 999999
})

export const FAUSTUS_BATCH_ITEM_STATUS = Object.freeze({
  PENDING: 'pending',
  LISTING: 'listing',
  LISTED: 'listed',
  SKIPPED: 'skipped',
  REMAINING: 'remaining',
  FAILED: 'failed'
})

export const FAUSTUS_BATCH_REASON_LABELS = Object.freeze({
  item_listed: '已上架',
  shop_full: '商店页已满，保留待续',
  slot_empty: '背包格已空，已跳过',
  item_untradeable: '不可交易，已跳过',
  no_space_for_item: '当前页无合适空位，已跳过',
  price_window_anchor_missing: '未弹出价格窗口，已跳过',
  submit_warning: '游戏提示警告，未重试',
  submit_abnormal: '提交异常，未重试',
  currency_ocr_uncertain: '无法识别当前单位，已跳过',
  currency_option_uncertain: '无法切换目标单位，已跳过',
  currency_unsupported: '目标单位不受支持，已跳过',
  submit_anchor_missing: '未找到上架按钮，已跳过',
  game_not_foreground: '游戏窗口不在前台，已中止',
  page_anchor_missing: '未检测到浮士德商人商店页面',
  grid_structure_invalid: '未识别到 12×12 商人商店网格',
  input_privilege_mismatch: '游戏以管理员权限运行，无法发送输入',
  stopped: '操作已停止',
  user: '用户已停止',
  shortcut: '已通过急停快捷键停止',
  completed: '批量上架已完成',
  script_error: '批量上架脚本异常',
  process_error: '批量上架进程出错',
  process_exited: '批量上架进程异常退出'
})

export function formatFaustusBatchReasonCode(code) {
  return FAUSTUS_BATCH_REASON_LABELS[code] || (code ? `操作未完成（${code}）` : '')
}

function normalizeLookupName(value) {
  const cleaned = stripItemNameDecorations(String(value || ''), { stripFullwidthBrackets: true })
  return cleaned
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

// 默认排除基础流通通货与日常消耗卷轴
export const FAUSTUS_BATCH_EXCLUDED_NAMES = Object.freeze(new Set([
  'chaos orb',
  '混沌石',
  'divine orb',
  '神圣石',
  '神聖石',
  'scroll of wisdom',
  '知识卷轴',
  '知識卷軸',
  'portal scroll',
  '传送卷轴',
  '傳送卷軸'
]))

// 高价值重宝防误卖警戒名单（命中默认不勾选并标黄色警示）
export const FAUSTUS_HIGH_VALUE_WARN_NAMES = Object.freeze(new Set([
  'mirror of kalandra',
  '卡兰德的魔镜',
  '卡蘭德的魔鏡',
  'mirror shard',
  '魔镜碎片',
  '魔鏡碎片',
  "hinekora's lock",
  '悉妮蔻拉的发丝',
  '悉妮蔻拉的髮絲',
  '辛格拉发丝',
  '辛格拉的发丝',
  '辛格拉的锁',
  'house of mirrors',
  '明镜殿',
  '明鏡殿',
  'the apothecary',
  '药剂师',
  '藥劑師',
  'unrequited love',
  '单相思',
  '單相思',
  "valdo's puzzle box",
  '瓦尔多的谜盒',
  '瓦爾多的謎盒',
  'mageblood',
  '魔血',
  '法血',
  'headhunter',
  '猎首',
  '獵首',
  'original sin',
  '原罪',
  'progenesis',
  '初生',
  'nimis',
  '尼米斯',
  'the adorned',
  '璀璨之珠'
]))

// 高方差已鉴定传奇名单（绝不套用地板价，归入待定价默认不勾选）
export const FAUSTUS_HIGH_VARIANCE_UNIQUE_NAMES = Object.freeze(new Set([
  "watcher's eye",
  '守望之眼',
  '看守之眼',
  'voices',
  '先祖之声',
  '先祖之聲',
  'megalomaniac',
  '妄想症',
  'forbidden flame',
  '禁忌之火',
  '禁忌火焰',
  'forbidden flesh',
  '禁忌血肉',
  '禁忌之肉',
  'glorious vanity',
  '光彩夺目',
  '光彩奪目',
  'lethal pride',
  '致命的骄傲',
  '致命的驕傲',
  'brutal restraint',
  '残酷的纪律',
  '殘酷的紀律',
  'militant faith',
  '激进的信仰',
  '激進的信仰',
  'elegant hubris',
  '优雅的狂妄',
  '優雅的狂妄',
  "ventor's gamble",
  '赌神芬多',
  '賭神芬多',
  'mageblood',
  '魔血',
  '法血',
  'headhunter',
  '猎首',
  '獵首',
  'original sin',
  '原罪',
  'progenesis',
  '初生',
  'nimis',
  '尼米斯',
  'that which was taken',
  '被夺之物',
  '被奪之物',
  'the adorned',
  '璀璨之珠',
  'the balance of terror',
  '恐怖平衡',
  'impresence',
  '无形之影',
  '無形之影',
  'impossible escape',
  '无路可逃',
  '無路可逃'
]))

const UNTRADEABLE_TEXT_RE = /(?:^|\n)\s*(?:账号绑定|帳號綁定|不可交易|无法交易|無法交易|不可转交|Account-bound|Cannot be traded|Untradeable)\s*(?:\r?$|\n)/im
const QUEST_CATEGORY_RE = /(?:任务物品|任務物品|quest(?:\s+items?)?)/i

function clampNumber(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, num))
}

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function normalizeCurrency(value, fallback = FAUSTUS_CURRENCY.chaos) {
  return value === FAUSTUS_CURRENCY.divine ? FAUSTUS_CURRENCY.divine : (value === FAUSTUS_CURRENCY.chaos ? FAUSTUS_CURRENCY.chaos : fallback)
}

export function createDefaultFaustusBatchListingConfig() {
  return {
    pricingMode: 'auto',
    priceMultiplierPercent: 95,
    minListChaos: 5,
    divineSwitchThreshold: 1,
    highValueWarnDivine: 5,
    fixedPriceAmount: 10,
    fixedPriceCurrency: FAUSTUS_CURRENCY.chaos
  }
}

export function normalizeFaustusBatchListingConfig(raw = {}) {
  const defaults = createDefaultFaustusBatchListingConfig()
  const input = raw && typeof raw === 'object' ? raw : {}
  const pricingMode = input.pricingMode === 'fixed' ? 'fixed' : 'auto'
  const priceMultiplierPercent = Math.round(clampNumber(
    input.priceMultiplierPercent,
    FAUSTUS_BATCH_LISTING_LIMITS.minMultiplierPercent,
    FAUSTUS_BATCH_LISTING_LIMITS.maxMultiplierPercent,
    defaults.priceMultiplierPercent
  ))
  const minListChaos = Number(clampNumber(
    input.minListChaos,
    FAUSTUS_BATCH_LISTING_LIMITS.minListChaos,
    FAUSTUS_BATCH_LISTING_LIMITS.maxListChaos,
    defaults.minListChaos
  ).toFixed(2))
  const divineSwitchThreshold = Number(clampNumber(
    input.divineSwitchThreshold,
    FAUSTUS_BATCH_LISTING_LIMITS.minDivineSwitchThreshold,
    FAUSTUS_BATCH_LISTING_LIMITS.maxDivineSwitchThreshold,
    defaults.divineSwitchThreshold
  ).toFixed(2))
  const highValueWarnDivine = Number(clampNumber(
    input.highValueWarnDivine,
    FAUSTUS_BATCH_LISTING_LIMITS.minHighValueWarnDivine,
    FAUSTUS_BATCH_LISTING_LIMITS.maxHighValueWarnDivine,
    defaults.highValueWarnDivine
  ).toFixed(2))
  const fixedPriceAmount = Math.max(
    FAUSTUS_BATCH_LISTING_LIMITS.minFixedPriceAmount,
    Math.floor(clampNumber(
      input.fixedPriceAmount,
      FAUSTUS_BATCH_LISTING_LIMITS.minFixedPriceAmount,
      FAUSTUS_BATCH_LISTING_LIMITS.maxFixedPriceAmount,
      defaults.fixedPriceAmount
    ))
  )
  const fixedPriceCurrency = normalizeCurrency(input.fixedPriceCurrency, defaults.fixedPriceCurrency)

  return {
    pricingMode,
    priceMultiplierPercent,
    minListChaos,
    divineSwitchThreshold,
    highValueWarnDivine,
    fixedPriceAmount,
    fixedPriceCurrency
  }
}

export function validateFaustusBatchListingConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const errors = []
  const mode = input.pricingMode === 'fixed' ? 'fixed' : (input.pricingMode === 'auto' || input.pricingMode === undefined ? 'auto' : '')
  if (!mode) errors.push({ field: 'pricingMode', code: 'invalid_pricing_mode', message: '定价模式无效' })

  const mult = Number(input.priceMultiplierPercent ?? 95)
  if (!Number.isFinite(mult) || mult < FAUSTUS_BATCH_LISTING_LIMITS.minMultiplierPercent || mult > FAUSTUS_BATCH_LISTING_LIMITS.maxMultiplierPercent) {
    errors.push({ field: 'priceMultiplierPercent', code: 'invalid_multiplier', message: '估价倍率需在 50% ~ 150% 之间' })
  }

  const minChaos = Number(input.minListChaos ?? 5)
  if (!Number.isFinite(minChaos) || minChaos < 0) {
    errors.push({ field: 'minListChaos', code: 'invalid_min_list_chaos', message: '最低默认勾选阈值不能小于 0' })
  }

  const divSwitch = Number(input.divineSwitchThreshold ?? 1)
  if (!Number.isFinite(divSwitch) || divSwitch <= 0) {
    errors.push({ field: 'divineSwitchThreshold', code: 'invalid_divine_switch', message: '自动切神圣石阈值必须大于 0' })
  }

  const highWarn = Number(input.highValueWarnDivine ?? 5)
  if (!Number.isFinite(highWarn) || highWarn <= 0) {
    errors.push({ field: 'highValueWarnDivine', code: 'invalid_high_value_warn', message: '高价值防误卖阈值必须大于 0' })
  }

  const fixedAmount = Number(input.fixedPriceAmount ?? 10)
  if (!Number.isSafeInteger(fixedAmount) || fixedAmount < 1) {
    errors.push({ field: 'fixedPriceAmount', code: 'invalid_fixed_amount', message: '统一固定价必须为大于 0 的整数' })
  }

  const fixedCurrency = input.fixedPriceCurrency ?? FAUSTUS_CURRENCY.chaos
  if (fixedCurrency !== FAUSTUS_CURRENCY.chaos && fixedCurrency !== FAUSTUS_CURRENCY.divine) {
    errors.push({ field: 'fixedPriceCurrency', code: 'invalid_fixed_currency', message: '统一固定价币种仅支持混沌石或神圣石' })
  }

  return {
    valid: errors.length === 0,
    errors,
    config: normalizeFaustusBatchListingConfig(input)
  }
}

export function createFaustusBatchListingConfigRepository(storage = localStorage) {
  return {
    load() {
      try {
        const raw = storage?.getItem?.(FAUSTUS_BATCH_LISTING_STORAGE_KEY)
        return raw ? normalizeFaustusBatchListingConfig(JSON.parse(raw)) : createDefaultFaustusBatchListingConfig()
      } catch {
        return createDefaultFaustusBatchListingConfig()
      }
    },
    save(value) {
      const normalized = normalizeFaustusBatchListingConfig(value)
      storage?.setItem?.(FAUSTUS_BATCH_LISTING_STORAGE_KEY, JSON.stringify(normalized))
      return normalized
    }
  }
}

export function normalizeSlotCoords(slot) {
  if (!slot || typeof slot !== 'object') return null
  const column = Number(slot.column ?? slot.x)
  const row = Number(slot.row ?? slot.y)
  if (!Number.isInteger(column) || !Number.isInteger(row)) return null
  return { column, row }
}

export function isSlotExcludedByBagLayout(slot, excludedSlots = []) {
  const coords = normalizeSlotCoords(slot)
  if (!coords || !Array.isArray(excludedSlots) || excludedSlots.length === 0) return false
  return excludedSlots.some((entry) => {
    const excluded = normalizeSlotCoords(entry)
    return Boolean(excluded && excluded.column === coords.column && excluded.row === coords.row)
  })
}

function collectNormalizedItemNames(item = {}, quote = null) {
  const rawNames = [
    item.name,
    item.displayName,
    item.baseType,
    item.baseName,
    quote?.name
  ]
  const result = new Set()
  for (const raw of rawNames) {
    const key = normalizeLookupName(raw)
    if (key) result.add(key)
  }
  return result
}

export function isExcludedDailyConsumableOrBaseCurrency(item = {}, quote = null) {
  const names = collectNormalizedItemNames(item, quote)
  for (const key of names) {
    if (FAUSTUS_BATCH_EXCLUDED_NAMES.has(key)) return true
  }
  return false
}

export function isUntradeableItem(item = {}) {
  const rawText = String(item.rawText || '')
  const rarity = String(item.rarity || '')
  const category = String(item.categoryRaw || item.category || '')
  if (QUEST_CATEGORY_RE.test(rarity) || QUEST_CATEGORY_RE.test(category)) return true
  if (rawText && UNTRADEABLE_TEXT_RE.test(rawText)) return true
  return Boolean(item.untradeable || item.accountBound)
}

export function isUniqueItemRarity(rarity = '') {
  const normalized = String(rarity || '').replace(/\s+/g, '').toLowerCase()
  return normalized === '传奇' || normalized === '傳奇' || normalized === 'unique' || normalized === 'uniquefoil'
}

export function isHighVarianceIdentifiedUnique(item = {}, quote = null) {
  if (!isUniqueItemRarity(item.rarity)) return false
  if (item.isUnidentified || item.unidentified) return false
  if (quote?.highVolatility) return true
  if (item.isCorrupted || item.corrupted) return true
  const names = collectNormalizedItemNames(item, quote)
  for (const key of names) {
    if (FAUSTUS_HIGH_VARIANCE_UNIQUE_NAMES.has(key)) return true
  }
  return false
}

export function isHighValueWarningItem({ item = {}, quote = null, totalChaos = null, chaosPerDivine = 0, config = null } = {}) {
  const cfg = normalizeFaustusBatchListingConfig(config)
  const names = collectNormalizedItemNames(item, quote)
  for (const key of names) {
    if (FAUSTUS_HIGH_VALUE_WARN_NAMES.has(key)) {
      return { warning: true, reason: '命中高价值重宝防误卖保护名单，请核对后手动勾选' }
    }
  }
  if (quote?.highVolatility && !isUniqueItemRarity(item.rarity)) {
    return { warning: true, reason: '高波动重宝物品，请核对价格后手动勾选' }
  }
  const safeRate = positiveFinite(chaosPerDivine) || positiveFinite(quote?.chaosPerDivine)
  const safeTotal = positiveFinite(totalChaos)
  if (safeRate && safeTotal && safeTotal >= cfg.highValueWarnDivine * safeRate) {
    const divVal = Number((safeTotal / safeRate).toFixed(2))
    return {
      warning: true,
      reason: `估算总价约 ${divVal} ${FAUSTUS_CURRENCY_LABELS.divine}（≥ ${cfg.highValueWarnDivine} D 警戒线），默认不勾选以防误卖`
    }
  }
  return { warning: false, reason: '' }
}

/**
 * 根据估算整格总价（混沌石）和自动定价配置计算商人商店最终整数标价与币种。
 */
export function computeAutoListingPrice({ totalChaos, chaosPerDivine = 0, config = null } = {}) {
  const safeTotalChaos = positiveFinite(totalChaos)
  if (!safeTotalChaos) return null
  const cfg = normalizeFaustusBatchListingConfig(config)
  const adjustedChaos = safeTotalChaos * (cfg.priceMultiplierPercent / 100)
  const safeRate = positiveFinite(chaosPerDivine)

  if (safeRate && adjustedChaos >= cfg.divineSwitchThreshold * safeRate) {
    const divineAmount = Math.max(1, Math.floor(adjustedChaos / safeRate))
    return {
      price: divineAmount,
      currency: FAUSTUS_CURRENCY.divine,
      adjustedChaos: Number(adjustedChaos.toFixed(2))
    }
  }

  const chaosAmount = Math.max(1, Math.floor(adjustedChaos))
  return {
    price: chaosAmount,
    currency: FAUSTUS_CURRENCY.chaos,
    adjustedChaos: Number(adjustedChaos.toFixed(2))
  }
}

/**
 * 将扫描出的单格背包物品与本地价格库报价合并为批量上架预览条目。
 * 返回 null 表示该物品命中硬排除（保护格、基础流通通货/卷轴、不可交易/任务物品）。
 */
export function buildBatchListingPreviewItem({
  scannedItem,
  quote = null,
  config = null,
  chaosPerDivine = 0,
  excludedSlots = []
} = {}) {
  if (!scannedItem || typeof scannedItem !== 'object') return null
  const coords = normalizeSlotCoords(scannedItem.slot || scannedItem)
  if (!coords) return null

  if (scannedItem.protected || isSlotExcludedByBagLayout(coords, excludedSlots)) {
    return null
  }
  if (isUntradeableItem(scannedItem)) {
    return null
  }
  if (isExcludedDailyConsumableOrBaseCurrency(scannedItem, quote)) {
    return null
  }

  const cfg = normalizeFaustusBatchListingConfig(config)
  const stackSize = Math.max(1, Math.floor(Number(scannedItem.stackSize) || Number(quote?.stackSize) || 1))
  const effectiveRate = positiveFinite(chaosPerDivine) || positiveFinite(quote?.chaosPerDivine) || 0
  const itemName = String(scannedItem.displayName || scannedItem.name || scannedItem.baseType || '未知物品').trim()
  const footprint = {
    width: Math.max(1, Math.floor(Number(scannedItem.footprint?.width ?? scannedItem.width) || 1)),
    height: Math.max(1, Math.floor(Number(scannedItem.footprint?.height ?? scannedItem.height) || 1))
  }
  const screenCenter = scannedItem.screenCenter && Number.isFinite(Number(scannedItem.screenCenter.x)) && Number.isFinite(Number(scannedItem.screenCenter.y))
    ? { x: Math.round(Number(scannedItem.screenCenter.x)), y: Math.round(Number(scannedItem.screenCenter.y)) }
    : null

  const highVarianceUnique = isHighVarianceIdentifiedUnique(scannedItem, quote)
  const usableQuote = (!highVarianceUnique && quote && quote.matched !== false && positiveFinite(quote.unitChaos))
    ? quote
    : null

  const unitChaos = usableQuote ? positiveFinite(usableQuote.unitChaos) : null
  const totalChaos = unitChaos ? Number((unitChaos * stackSize).toFixed(2)) : null
  const totalDivine = totalChaos && effectiveRate ? Number((totalChaos / effectiveRate).toFixed(2)) : null

  const warnCheck = isHighValueWarningItem({
    item: scannedItem,
    quote: quote,
    totalChaos: totalChaos ?? positiveFinite(quote?.totalChaos) ?? (positiveFinite(quote?.unitChaos) ? positiveFinite(quote.unitChaos) * stackSize : null),
    chaosPerDivine: effectiveRate,
    config: cfg
  })

  let pricingStatus = 'pending'
  let price = null
  let currency = FAUSTUS_CURRENCY.chaos
  let selected = false
  let belowMinThreshold = false
  let pricingNote = ''
  let priceSource = ''
  let priceSourceLabel = '待定价'

  if (cfg.pricingMode === 'fixed') {
    pricingStatus = 'fixed'
    price = cfg.fixedPriceAmount
    currency = cfg.fixedPriceCurrency
    selected = !warnCheck.warning
    priceSource = 'fixed'
    priceSourceLabel = '统一固定价'
    if (usableQuote) {
      pricingNote = `参考约 ${totalChaos} C`
    } else if (highVarianceUnique) {
      pricingNote = '高方差传奇，建议先单件查价'
    }
  } else if (highVarianceUnique) {
    pricingStatus = 'pending'
    selected = false
    priceSource = 'high_variance_unique'
    priceSourceLabel = '待定价'
    pricingNote = '高方差已鉴定传奇，不套用地板价，请点单件查价或手填'
  } else if (usableQuote && totalChaos) {
    const computed = computeAutoListingPrice({
      totalChaos,
      chaosPerDivine: effectiveRate,
      config: cfg
    })
    pricingStatus = 'priced'
    price = computed?.price ?? null
    currency = computed?.currency || FAUSTUS_CURRENCY.chaos
    priceSource = String(usableQuote.source || 'local')
    priceSourceLabel = String(usableQuote.sourceLabel || (priceSource === 'poe.ninja' ? 'poe.ninja' : '本地价格库'))
    belowMinThreshold = totalChaos < cfg.minListChaos
    selected = Boolean(price && !belowMinThreshold && !warnCheck.warning)
    if (belowMinThreshold) {
      pricingNote = `低于阈值 ${cfg.minListChaos} C，默认不勾选`
    }
  } else {
    pricingStatus = 'pending'
    selected = false
    priceSource = ''
    priceSourceLabel = '待定价'
    pricingNote = '未命中本地价格库，可点单件查价或手填'
  }

  return {
    id: String(scannedItem.id || `slot-${coords.column}-${coords.row}`),
    slot: {
      column: coords.column,
      row: coords.row,
      ...(screenCenter ? { x: screenCenter.x, y: screenCenter.y } : {})
    },
    footprint,
    itemName,
    baseType: String(scannedItem.baseType || scannedItem.baseName || ''),
    rarity: String(scannedItem.rarity || ''),
    categoryRaw: String(scannedItem.categoryRaw || scannedItem.category || ''),
    stackSize,
    isCorrupted: Boolean(scannedItem.isCorrupted || scannedItem.corrupted),
    isUnidentified: Boolean(scannedItem.isUnidentified || scannedItem.unidentified),
    rawText: String(scannedItem.rawText || ''),
    unitChaos,
    totalChaos,
    totalDivine,
    suggestedPrice: price,
    suggestedCurrency: currency,
    price,
    currency,
    pricingStatus,
    priceSource,
    priceSourceLabel,
    pricingNote,
    belowMinThreshold,
    highVarianceUnique,
    isHighValueWarning: warnCheck.warning,
    highValueWarningReason: warnCheck.reason,
    selected,
    manualEdited: false,
    checkingPrice: false,
    priceCheckError: '',
    status: FAUSTUS_BATCH_ITEM_STATUS.PENDING,
    reasonCode: ''
  }
}

/**
 * 在前端切换定价模式或调整参数时，重算未手动改价、未完成上架的预览条目。
 */
export function recalculateBatchListingItems(items = [], config = null, { chaosPerDivine = 0, preserveManual = true } = {}) {
  const cfg = normalizeFaustusBatchListingConfig(config)
  const effectiveRate = positiveFinite(chaosPerDivine) || 0

  return (Array.isArray(items) ? items : []).map((item) => {
    if (!item || typeof item !== 'object') return item
    if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) return item

    const warnCheck = isHighValueWarningItem({
      item,
      totalChaos: item.totalChaos,
      chaosPerDivine: effectiveRate,
      config: cfg
    })

    if (preserveManual && item.manualEdited) {
      return {
        ...item,
        isHighValueWarning: warnCheck.warning,
        highValueWarningReason: warnCheck.reason
      }
    }

    if (cfg.pricingMode === 'fixed') {
      return {
        ...item,
        price: cfg.fixedPriceAmount,
        currency: cfg.fixedPriceCurrency,
        suggestedPrice: cfg.fixedPriceAmount,
        suggestedCurrency: cfg.fixedPriceCurrency,
        pricingStatus: 'fixed',
        priceSource: item.priceSource === 'live_trade' ? 'live_trade' : 'fixed',
        priceSourceLabel: item.priceSource === 'live_trade' ? item.priceSourceLabel : '统一固定价',
        belowMinThreshold: false,
        isHighValueWarning: warnCheck.warning,
        highValueWarningReason: warnCheck.reason,
        selected: !warnCheck.warning
      }
    }

    if (item.highVarianceUnique && item.priceSource !== 'live_trade') {
      return {
        ...item,
        price: null,
        currency: FAUSTUS_CURRENCY.chaos,
        suggestedPrice: null,
        suggestedCurrency: FAUSTUS_CURRENCY.chaos,
        pricingStatus: 'pending',
        priceSourceLabel: '待定价',
        pricingNote: '高方差已鉴定传奇，不套用地板价，请点单件查价或手填',
        belowMinThreshold: false,
        isHighValueWarning: warnCheck.warning,
        highValueWarningReason: warnCheck.reason,
        selected: false
      }
    }

    if (positiveFinite(item.totalChaos)) {
      const computed = computeAutoListingPrice({
        totalChaos: item.totalChaos,
        chaosPerDivine: effectiveRate,
        config: cfg
      })
      const belowMinThreshold = item.totalChaos < cfg.minListChaos
      return {
        ...item,
        price: computed?.price ?? null,
        currency: computed?.currency || FAUSTUS_CURRENCY.chaos,
        suggestedPrice: computed?.price ?? null,
        suggestedCurrency: computed?.currency || FAUSTUS_CURRENCY.chaos,
        pricingStatus: 'priced',
        priceSourceLabel: item.priceSource === 'live_trade'
          ? '官方实价'
          : (item.priceSource === 'poe.ninja' ? 'poe.ninja' : (item.priceSource ? '国服价格库' : '本地价格库')),
        pricingNote: belowMinThreshold ? `低于阈值 ${cfg.minListChaos} C，默认不勾选` : '',
        belowMinThreshold,
        isHighValueWarning: warnCheck.warning,
        highValueWarningReason: warnCheck.reason,
        selected: Boolean(computed?.price && !belowMinThreshold && !warnCheck.warning)
      }
    }

    return {
      ...item,
      price: null,
      currency: FAUSTUS_CURRENCY.chaos,
      suggestedPrice: null,
      suggestedCurrency: FAUSTUS_CURRENCY.chaos,
      pricingStatus: 'pending',
      priceSource: '',
      priceSourceLabel: '待定价',
      pricingNote: '未命中本地价格库，可点单件查价或手填',
      belowMinThreshold: false,
      isHighValueWarning: warnCheck.warning,
      highValueWarningReason: warnCheck.reason,
      selected: false
    }
  })
}

/**
 * 校验并归一化提交给主进程与 Python 执行引擎的最终待上架清单。
 */
export function normalizeBatchListingExecutionItems(items = []) {
  if (!Array.isArray(items)) {
    throw Object.assign(new Error('批量上架物品清单格式无效'), { code: 'INVALID_BATCH_LISTING_ITEMS' })
  }
  const normalized = []
  const seenSlots = new Set()
  for (const entry of items) {
    const coords = normalizeSlotCoords(entry?.slot)
    if (!coords || coords.column < 0 || coords.column >= 12 || coords.row < 0 || coords.row >= 5) {
      throw Object.assign(new Error('存在无效的背包格子坐标'), { code: 'INVALID_BATCH_LISTING_SLOT' })
    }
    const slotKey = `${coords.column}:${coords.row}`
    if (seenSlots.has(slotKey)) continue
    seenSlots.add(slotKey)

    const price = Number(entry?.price)
    if (!Number.isSafeInteger(price) || price < 1 || price > 999999) {
      throw Object.assign(
        new Error(`物品「${String(entry?.itemName || slotKey)}」价格必须为正整数`),
        { code: 'INVALID_BATCH_LISTING_PRICE' }
      )
    }
    const currency = entry?.currency
    if (currency !== FAUSTUS_CURRENCY.chaos && currency !== FAUSTUS_CURRENCY.divine) {
      throw Object.assign(
        new Error(`物品「${String(entry?.itemName || slotKey)}」币种仅支持混沌石或神圣石`),
        { code: 'INVALID_BATCH_LISTING_CURRENCY' }
      )
    }

    const screenX = Number(entry?.slot?.x)
    const screenY = Number(entry?.slot?.y)
    normalized.push({
      id: String(entry?.id || `slot-${coords.column}-${coords.row}`),
      slot: {
        column: coords.column,
        row: coords.row,
        ...(Number.isFinite(screenX) && Number.isFinite(screenY) && screenX >= 0 && screenY >= 0
          ? { x: Math.round(screenX), y: Math.round(screenY) }
          : {})
      },
      price,
      currency,
      itemName: String(entry?.itemName || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || '背包物品',
      stackSize: Math.max(1, Math.floor(Number(entry?.stackSize) || 1))
    })
  }
  if (normalized.length === 0) {
    throw Object.assign(new Error('请至少勾选一件已定价的物品再开始上架'), { code: 'EMPTY_BATCH_LISTING_ITEMS' })
  }
  return normalized
}
