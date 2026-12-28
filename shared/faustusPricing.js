import { normalizeHudRelativeMeta } from './poeHudGeometry.js'

export const FAUSTUS_CONFIG_VERSION = 2
export const FAUSTUS_CURRENCY = Object.freeze({ chaos: 'chaos', divine: 'divine' })
export const FAUSTUS_CURRENCY_LABELS = Object.freeze({ chaos: '混沌石', divine: '神圣石' })

export const FAUSTUS_WITHDRAW_ITEM_TYPES = Object.freeze([
  Object.freeze({
    id: 'weapon',
    label: '武器',
    hint: '单手/双手/弓/法杖等',
    aliases: Object.freeze([
      '武器', '单手剑', '细剑', '单手斧', '单手锤', '权杖', '短杖', '爪', '匕首', '符文匕首', '符纹匕首',
      '法杖', '弓', '长杖', '战杖', '征战长杖', '双手剑', '双手斧', '双手锤', '钓竿', '鱼竿',
      '單手劍', '細劍', '單手斧', '單手錘', '單手鎚', '權杖', '符紋匕首', '長杖', '戰杖', '征戰長杖',
      '雙手劍', '雙手斧', '雙手錘', '雙手鎚', '釣竿', '魚竿',
      'weapon', 'weapons', 'claw', 'claws', 'dagger', 'daggers', 'rune dagger', 'rune daggers',
      'wand', 'wands', 'one hand sword', 'one hand swords', 'thrusting one hand sword', 'thrusting one hand swords',
      'one hand axe', 'one hand axes', 'one hand mace', 'one hand maces', 'sceptre', 'sceptres',
      'bow', 'bows', 'staff', 'staves', 'warstaff', 'warstaves',
      'two hand sword', 'two hand swords', 'two hand axe', 'two hand axes', 'two hand mace', 'two hand maces',
      'fishing rod', 'fishing rods', 'fishingrod'
    ])
  }),
  Object.freeze({
    id: 'armour',
    label: '护甲',
    hint: '胸甲/头/手/鞋/盾/箭袋',
    aliases: Object.freeze([
      '护甲', '胸甲', '身体护甲', '头部', '头盔', '手套', '鞋子', '靴子', '长靴', '鞋', '盾', '盾牌', '箭袋',
      '護甲', '身體護甲', '頭部', '頭盔', '長靴',
      'armour', 'armours', 'body armour', 'body armours', 'helmet', 'helmets',
      'gloves', 'boots', 'shield', 'shields', 'quiver', 'quivers'
    ])
  }),
  Object.freeze({
    id: 'accessory',
    label: '首饰',
    hint: '戒指/项链/腰带',
    aliases: Object.freeze([
      '戒指', '项链', '护身符', '腰带',
      '項鍊', '項鏈', '護身符', '腰帶',
      'ring', 'rings', 'amulet', 'amulets', 'belt', 'belts'
    ])
  }),
  Object.freeze({
    id: 'jewel',
    label: '珠宝',
    hint: '普通/深渊/星团珠宝',
    aliases: Object.freeze([
      '珠宝', '深渊珠宝', '星团珠宝',
      '珠寶', '深淵珠寶', '星團珠寶',
      'jewel', 'jewels', 'abyss jewel', 'abyss jewels', 'abyssjewel', 'cluster jewel', 'cluster jewels'
    ])
  }),
  Object.freeze({
    id: 'flask',
    label: '药剂与酊剂',
    hint: '生命/魔力/功能药剂/酊剂',
    aliases: Object.freeze([
      '药剂', '生命药剂', '魔力药剂', '复合药剂', '混合药剂', '功能药剂', '暴击药剂', '酊剂', '萃取物',
      '藥劑', '生命藥劑', '魔力藥劑', '複合藥劑', '混合藥劑', '功能藥劑', '暴擊藥劑', '酊劑',
      'flask', 'flasks', 'life flask', 'life flasks', 'lifeflask',
      'mana flask', 'mana flasks', 'manaflask', 'hybrid flask', 'hybrid flasks', 'hybridflask',
      'utility flask', 'utility flasks', 'utilityflask',
      'critical utility flask', 'critical utility flasks', 'tincture', 'tinctures'
    ])
  }),
  Object.freeze({
    id: 'gem',
    label: '技能宝石',
    hint: '主动/辅助宝石',
    aliases: Object.freeze([
      '技能宝石', '辅助宝石', '主动技能宝石',
      '技能寶石', '輔助寶石', '主動技能寶石',
      'skill gem', 'skill gems', 'active skill gem', 'active skill gems',
      'support gem', 'support gems', 'support skill gem', 'support skill gems'
    ])
  }),
  Object.freeze({
    id: 'map',
    label: '异界地图',
    hint: '普通/异界地图',
    aliases: Object.freeze([
      '地图', '异界地图', '地圖', '異界地圖', 'map', 'maps', 'map key', 'mapkey'
    ])
  }),
  Object.freeze({
    id: 'map_fragment',
    label: '地图碎片',
    hint: '圣甲虫/裂隙石/邀请/宝库钥匙等',
    aliases: Object.freeze([
      '地图碎片', '裂隙石', '裂隙之石', '裂痕石', '迷宫地图', '异界迷宫物品', '一般地图物品', '宝库钥匙', '遗钥', '海图',
      '地圖碎片', '迷宮地圖', '異界迷宮物品', '一般地圖物品', '寶庫鑰匙', '遺鑰', '海圖',
      'map fragment', 'map fragments', 'breachstone', 'breachstones',
      'misc map item', 'misc map items', 'miscmapitem',
      'labyrinth map item', 'labyrinth map items', 'labyrinthmapitem',
      'vault key', 'vault keys', 'vaultkey', 'chart', 'charts', 'deepwater chart', 'deepwaterchart'
    ])
  }),
  Object.freeze({
    id: 'divination_card',
    label: '命运卡',
    hint: '命运卡',
    aliases: Object.freeze([
      '命运卡', '命運卡', 'divination card', 'divination cards', 'divinationcard'
    ])
  }),
  Object.freeze({
    id: 'currency',
    label: '通货',
    hint: '通货/化石/共振器/孕育石',
    aliases: Object.freeze([
      '通货', '可堆叠通货', '地心探索可堆叠可插入通货', '孕育石', '培育器',
      '通貨', '可堆疊通貨', '地心探索可堆疊可插入通貨',
      'currency', 'stackable currency', 'delve stackable socketable currency',
      'incubator', 'incubators', 'incubator stackable', 'incubatorstackable'
    ])
  }),
  Object.freeze({
    id: 'heist',
    label: '夺宝物品',
    hint: '契约/蓝图/饰品/劫盗装备',
    aliases: Object.freeze([
      '契约', '契约书', '蓝图', '宏图', '饰品', '赏金猎人装备', '赏金猎人工具', '赏金猎人披风', '赏金猎人胸针',
      '劫盗装备', '劫盗工具', '劫盗披风', '劫盗胸针',
      '契約', '契約書', '藍圖', '飾品', '賞金獵人裝備', '賞金獵人工具', '賞金獵人披風', '賞金獵人胸針',
      '劫盜裝備', '劫盜工具', '劫盜披風', '劫盜胸針',
      'contract', 'contracts', 'heist contract', 'heistcontract',
      'blueprint', 'blueprints', 'heist blueprint', 'heistblueprint',
      'trinket', 'trinkets', 'heist gear', 'heist tools', 'heist cloaks', 'heist brooches',
      'heist equipment weapon', 'heist equipment tool', 'heist equipment utility', 'heist equipment reward',
      'heistequipmentweapon', 'heistequipmenttool', 'heistequipmentutility', 'heistequipmentreward'
    ])
  }),
  Object.freeze({
    id: 'other',
    label: '其他',
    hint: '日志/禁域/遗物/雕像/灵柩等',
    aliases: Object.freeze([])
  })
])

export const FAUSTUS_WITHDRAW_ITEM_TYPE_IDS = Object.freeze(FAUSTUS_WITHDRAW_ITEM_TYPES.map(item => item.id))
export const FAUSTUS_WITHDRAW_ITEM_TYPE_LABELS = Object.freeze(
  Object.fromEntries(FAUSTUS_WITHDRAW_ITEM_TYPES.map(item => [item.id, item.label]))
)

const SUPPORTED_WITHDRAW_ITEM_TYPES = new Set(FAUSTUS_WITHDRAW_ITEM_TYPE_IDS)
const normalizeCategoryKey = value => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
const WITHDRAW_CATEGORY_ALIAS_MAP = new Map(
  FAUSTUS_WITHDRAW_ITEM_TYPES.flatMap(entry => entry.aliases.map(alias => [normalizeCategoryKey(alias), entry.id]))
)
const ATLAS_MAP_CATEGORY_PATTERN = /^(?:maps?|地图|异界地图|地圖|異界地圖)(?:\s*[（(][^）)]+[）)]|\s+(?:low|mid|top|uber))?$/i

export function classifyFaustusItemCategory(rawCategory) {
  const key = normalizeCategoryKey(rawCategory)
  if (!key) return ''
  const matched = WITHDRAW_CATEGORY_ALIAS_MAP.get(key)
  if (matched) return matched
  if (ATLAS_MAP_CATEGORY_PATTERN.test(key)) return 'map'
  return 'other'
}

export function matchesFaustusWithdrawItemTypes(itemCategory, allowedItemTypes = []) {
  const allowed = Array.isArray(allowedItemTypes) ? allowedItemTypes.filter(Boolean) : []
  if (allowed.length === 0) return true
  const classified = classifyFaustusItemCategory(itemCategory)
  return Boolean(classified && allowed.includes(classified))
}

export const FAUSTUS_LOG_FILTER_OPTIONS = Object.freeze([
  Object.freeze({ value: 'all', label: '全部' }),
  Object.freeze({ value: 'failed', label: '改价失败' }),
  Object.freeze({ value: 'skipped', label: '已跳过' }),
  Object.freeze({ value: 'withdrawn', label: '已取出' }),
  Object.freeze({ value: 'repriced', label: '改价成功' })
])

const FAUSTUS_SKIPPED_REASON_CODES = new Set([
  'no_matching_band',
  'result_below_one',
  'not_lower',
  'withdraw_type_unmatched'
])

export function classifyFaustusLogResult(entryOrReasonCode) {
  const code = typeof entryOrReasonCode === 'string'
    ? entryOrReasonCode
    : String(entryOrReasonCode?.reasonCode || '')
  if (code === 'repriced') return 'repriced'
  if (code === 'withdrawn') return 'withdrawn'
  if (FAUSTUS_SKIPPED_REASON_CODES.has(code)) return 'skipped'
  return 'failed'
}

export function filterFaustusLogs(logs = [], filter = 'all') {
  const items = Array.isArray(logs) ? logs : []
  if (!filter || filter === 'all') return items
  return items.filter(item => classifyFaustusLogResult(item) === filter)
}

export function summarizeFaustusLogs(logs = []) {
  const summary = { all: 0, failed: 0, skipped: 0, withdrawn: 0, repriced: 0 }
  for (const item of Array.isArray(logs) ? logs : []) {
    summary.all += 1
    summary[classifyFaustusLogResult(item)] += 1
  }
  return summary
}

export const FAUSTUS_REASON_LABELS = Object.freeze({
  repriced: '改价成功',
  withdrawn: '低价已取出到背包',
  withdraw_inventory_full: '背包空间不足，未取出',
  withdraw_type_unmatched: '物品类型不在低价取出范围内，已跳过',
  completed: '处理完成',
  aborted: '操作已中止',
  user: '用户已停止',
  shortcut: '已通过紧急停止快捷键结束',
  stopped: '操作已停止',
  start_failed: '启动浮士德改价失败',
  process_error: '改价进程启动或通信出错',
  process_exited: '改价进程异常退出',
  script_error: '改价脚本执行出错',
  game_not_foreground: '游戏窗口不在前台',
  game_activation_failed: '无法将游戏窗口切换到前台',
  input_privilege_mismatch: '游戏以管理员权限运行，无法发送输入，请批准管理员授权后重试',
  page_anchor_missing: '未检测到浮士德市集页面，请确认游戏已打开商人商店页并重新校准网格',
  grid_invalid: '市集网格校准区域无效，请重新选择网格区域',
  grid_aspect_invalid: '市集网格宽高比例异常，请重新框选完整的 12×12 网格',
  grid_structure_invalid: '未识别到完整的 12×12 市集网格线，请确认页面无遮挡并重新校准网格',
  occupancy_model_unavailable: '格子识别模型不可用，请检查应用安装完整性',
  occupancy_model_validation_failed: '格子识别模型加载失败，请检查应用运行环境',
  occupancy_grid_capture_failed: '截取市集网格画面失败，请重试',
  occupancy_model_inference_failed: '格子识别模型推理失败，请重试',
  item_footprint_unknown: '无法确定物品占位，已安全跳过',
  item_footprint_ambiguous: '物品占位与视觉格子不一致，已安全跳过',
  price_window_unknown: '价格窗口状态异常，操作已中止',
  price_window_anchor_missing: '价格窗口未打开，物品可能处于锁定期，已跳过',
  price_window_close_failed: '无法安全关闭价格窗口，操作已中止',
  item_clipboard_invalid: '无法读取物品信息',
  price_clipboard_invalid: '无法读取完整价格数字',
  currency_ocr_uncertain: '无法确定当前价格单位',
  currency_option_uncertain: '无法在单位列表中确定目标单位',
  currency_unsupported: '当前价格单位不受支持',
  submit_anchor_missing: '未找到上架提交按钮，已跳过',
  no_matching_band: '当前价格没有匹配的价格分段',
  result_below_one: '改价结果小于 1，已跳过',
  not_lower: '计算结果没有真正降低价格',
  submit_warning: '游戏提示警告，本物品未重试',
  submit_abnormal: '游戏提交结果异常，本物品未重试'
})

const SUPPORTED_CURRENCIES = new Set(Object.values(FAUSTUS_CURRENCY))
const POWERS_OF_TEN = [1n]

function powerOfTen(size) {
  while (POWERS_OF_TEN.length <= size) POWERS_OF_TEN.push(POWERS_OF_TEN.at(-1) * 10n)
  return POWERS_OF_TEN[size]
}

function gcd(left, right) {
  let a = left < 0n ? -left : left
  let b = right < 0n ? -right : right
  while (b) [a, b] = [b, a % b]
  return a || 1n
}

function fraction(numerator, denominator = 1n) {
  if (denominator === 0n) return null
  const sign = denominator < 0n ? -1n : 1n
  const divisor = gcd(numerator, denominator)
  return { numerator: numerator / divisor * sign, denominator: denominator / divisor * sign }
}

function parseDecimal(value) {
  const text = String(value ?? '').trim()
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null
  const [whole, decimal = ''] = text.split('.')
  return fraction(BigInt(`${whole}${decimal}`), powerOfTen(decimal.length))
}

function formatScaledBigInt(value, decimals) {
  if (decimals <= 0) return value.toString()
  const raw = value.toString().padStart(decimals + 1, '0')
  const whole = raw.slice(0, -decimals)
  const frac = raw.slice(-decimals).replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

function migrateDiscountToRetainPercent(value) {
  const text = decimalText(value)
  if (!text) return ''
  if (!/^\d+(?:\.\d+)?$/.test(text)) return text
  const [whole, decimal = ''] = text.split('.')
  const scale = powerOfTen(decimal.length)
  const scaledValue = BigInt(`${whole}${decimal}`)
  const retained = 100n * scale - scaledValue
  if (retained <= 0n) return '0'
  return formatScaledBigInt(retained, decimal.length)
}

function multiply(left, right) {
  return fraction(left.numerator * right.numerator, left.denominator * right.denominator)
}

function divide(left, right) {
  if (right.numerator === 0n) return null
  return fraction(left.numerator * right.denominator, left.denominator * right.numerator)
}

function compare(left, right) {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}

function floorFraction(value) {
  return value.numerator / value.denominator
}

function isPositive(value) {
  return Boolean(value && value.numerator > 0n)
}

function decimalText(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function normalizeCurrencyField(value, fallback = FAUSTUS_CURRENCY.chaos) {
  if (value === undefined || value === null || value === '') return fallback
  const text = String(value).trim()
  return SUPPORTED_CURRENCIES.has(text) ? text : text
}

function normalizeGridCalibration(value) {
  const [left, top, right, bottom] = ['left', 'top', 'right', 'bottom'].map(key => Number(value?.[key]))
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null
  const scaleFactor = Number(value?.scaleFactor)
  const relative = normalizeHudRelativeMeta(value?.relative, { requireSize: true })
  return {
    left, top, right, bottom,
    displayId: String(value?.displayId || ''),
    scaleFactor: Number.isFinite(scaleFactor) ? scaleFactor : 0,
    capturedAt: String(value?.capturedAt || ''),
    ...(relative ? { relative } : {})
  }
}

function normalizeWithdrawItemTypes(value) {
  if (!Array.isArray(value)) return []
  const result = []
  const seen = new Set()
  for (const item of value) {
    const id = String(item ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

function normalizeWithdrawRule(value = {}, index = 0) {
  const raw = value && typeof value === 'object' ? value : {}
  return {
    id: String(raw.id || `withdraw-${index + 1}`),
    threshold: decimalText(raw.threshold),
    currency: normalizeCurrencyField(raw.currency, FAUSTUS_CURRENCY.chaos),
    itemTypes: normalizeWithdrawItemTypes(raw.itemTypes)
  }
}

export function createFaustusWithdrawRule(overrides = {}) {
  const id = String(
    overrides?.id
    || globalThis.crypto?.randomUUID?.()
    || `withdraw-${Date.now()}-${Math.random().toString(16).slice(2)}`
  )
  return normalizeWithdrawRule({ ...overrides, id }, 0)
}

function normalizeAutoWithdraw(value = {}) {
  const raw = value && typeof value === 'object' ? value : {}
  const enabled = Boolean(raw.enabled)
  let rules = []
  if (Array.isArray(raw.rules)) {
    rules = raw.rules.map((item, index) => normalizeWithdrawRule(item, index))
  } else {
    const legacyThreshold = decimalText(raw.threshold)
    const legacyItemTypes = normalizeWithdrawItemTypes(raw.itemTypes)
    const legacyCurrency = normalizeCurrencyField(raw.currency, FAUSTUS_CURRENCY.chaos)
    const hasLegacyRule = enabled || legacyThreshold !== '' || legacyItemTypes.length > 0
      || (raw.currency !== undefined && raw.currency !== '' && legacyCurrency !== FAUSTUS_CURRENCY.chaos)
    if (hasLegacyRule) {
      rules = [normalizeWithdrawRule({
        id: raw.id || 'withdraw-1',
        threshold: legacyThreshold,
        currency: legacyCurrency,
        itemTypes: legacyItemTypes
      }, 0)]
    }
  }
  return { enabled, rules }
}

function normalizeMaxPrice(value, fallbackEnd = '', fallbackCurrency = FAUSTUS_CURRENCY.divine) {
  if (value && typeof value === 'object') {
    return {
      value: decimalText(value.value),
      currency: normalizeCurrencyField(value.currency, fallbackCurrency)
    }
  }
  return {
    value: decimalText(fallbackEnd),
    currency: normalizeCurrencyField(fallbackCurrency, FAUSTUS_CURRENCY.divine)
  }
}

function toChaos(value, currency, ratio) {
  return currency === FAUSTUS_CURRENCY.divine ? multiply(value, ratio) : value
}

export function sortFaustusBands(bands = [], chaosPerDivine = '') {
  if (!Array.isArray(bands) || bands.length <= 1) return Array.isArray(bands) ? bands.map(item => ({ ...item })) : []
  const ratio = parseDecimal(chaosPerDivine)
  const hasRatio = isPositive(ratio)
  const decorated = bands.map((band, index) => {
    const start = parseDecimal(band?.start)
    const canRank = Boolean(
      isPositive(start)
      && SUPPORTED_CURRENCIES.has(band?.rangeCurrency)
      && (band.rangeCurrency === FAUSTUS_CURRENCY.chaos || hasRatio)
    )
    return {
      band: { ...band },
      index,
      canRank,
      startChaos: canRank ? toChaos(start, band.rangeCurrency, hasRatio ? ratio : fraction(1n)) : null
    }
  })
  decorated.sort((left, right) => {
    if (left.canRank !== right.canRank) return left.canRank ? -1 : 1
    if (left.canRank && right.canRank) {
      const diff = compare(left.startChaos, right.startChaos)
      if (diff !== 0) return diff
    }
    return left.index - right.index
  })
  return decorated.map(item => item.band)
}

export function createDefaultFaustusConfig() {
  return {
    version: FAUSTUS_CONFIG_VERSION,
    chaosPerDivine: '',
    chaosPerDivineSource: 'auto',
    dcRateLeague: '',
    autoWithdraw: {
      enabled: false,
      rules: []
    },
    maxPrice: {
      value: '',
      currency: FAUSTUS_CURRENCY.divine
    },
    bands: [],
    gridCalibration: null
  }
}

export function normalizeFaustusConfig(value = {}, { sortBands = false } = {}) {
  const rawBands = Array.isArray(value?.bands) ? value.bands : []
  const chaosPerDivine = decimalText(value?.chaosPerDivine)
  const rawSource = String(value?.chaosPerDivineSource || '').trim()
  const chaosPerDivineSource = rawSource === 'auto' || rawSource === 'manual'
    ? rawSource
    : (chaosPerDivine ? 'manual' : 'auto')

  const legacyLastBand = rawBands.length > 0 ? rawBands[rawBands.length - 1] : null
  const legacyMaxEnd = legacyLastBand ? decimalText(legacyLastBand?.end) : ''
  const legacyMaxCurrency = legacyLastBand
    ? normalizeCurrencyField(legacyLastBand?.endCurrency || legacyLastBand?.rangeCurrency, FAUSTUS_CURRENCY.divine)
    : FAUSTUS_CURRENCY.divine

  const mappedBands = rawBands.map((item, index) => {
    const hasRetain = item && Object.hasOwn(item, 'retainPercent') && item.retainPercent !== undefined
    const retainPercent = hasRetain
      ? decimalText(item.retainPercent)
      : migrateDiscountToRetainPercent(item?.discountPercent)
    return {
      id: String(item?.id || `band-${index + 1}`),
      start: decimalText(item?.start),
      rangeCurrency: normalizeCurrencyField(item?.rangeCurrency, ''),
      retainPercent,
      outputCurrency: normalizeCurrencyField(item?.outputCurrency, '')
    }
  })

  const bands = sortBands ? sortFaustusBands(mappedBands, chaosPerDivine) : mappedBands
  const maxPrice = normalizeMaxPrice(value?.maxPrice, legacyMaxEnd, legacyMaxCurrency)

  return {
    version: FAUSTUS_CONFIG_VERSION,
    chaosPerDivine,
    chaosPerDivineSource,
    dcRateLeague: String(value?.dcRateLeague || '').trim().slice(0, 80),
    autoWithdraw: normalizeAutoWithdraw(value?.autoWithdraw),
    maxPrice,
    bands,
    gridCalibration: normalizeGridCalibration(value?.gridCalibration)
  }
}

export function formatFaustusRetainHint(retainPercent) {
  const text = decimalText(retainPercent)
  const parsed = parseDecimal(text)
  const hundred = fraction(100n)
  if (!isPositive(parsed) || compare(parsed, hundred) >= 0) return ''
  const [whole, decimal = ''] = text.split('.')
  const scaled = BigInt(`${whole}${decimal}`)
  const foldText = formatScaledBigInt(scaled, decimal.length + 1)
  const sampleOut = floorFraction(multiply(fraction(100n), divide(parsed, hundred)))
  return `打 ${foldText} 折，例：100 → ${sampleOut.toString()}`
}

export function getFaustusWithdrawOverlapHint(input) {
  const config = normalizeFaustusConfig(input, { sortBands: true })
  if (!config.autoWithdraw.enabled || config.autoWithdraw.rules.length === 0 || config.bands.length === 0) return ''
  const ratio = parseDecimal(config.chaosPerDivine)
  if (!isPositive(ratio)) return ''
  const firstBand = config.bands.find(band => isPositive(parseDecimal(band.start)) && SUPPORTED_CURRENCIES.has(band.rangeCurrency))
  if (!firstBand) return ''
  const firstStartChaos = toChaos(parseDecimal(firstBand.start), firstBand.rangeCurrency, ratio)

  const overlapping = config.autoWithdraw.rules.filter(rule => {
    const threshold = parseDecimal(rule.threshold)
    if (!isPositive(threshold) || !SUPPORTED_CURRENCIES.has(rule.currency)) return false
    return compare(toChaos(threshold, rule.currency, ratio), firstStartChaos) >= 0
  })
  if (overlapping.length === 0) return ''

  if (overlapping.length === 1) {
    const rule = overlapping[0]
    const unitLabel = FAUSTUS_CURRENCY_LABELS[rule.currency] || rule.currency
    const selectedLabels = rule.itemTypes.map(id => FAUSTUS_WITHDRAW_ITEM_TYPE_LABELS[id]).filter(Boolean)
    if (selectedLabels.length > 0) {
      return `低价自动取出（≤ ${rule.threshold} ${unitLabel}，仅限：${selectedLabels.join('、')}）优先于价格分段生效，满足条件的物品将直接取出到背包，其余类型仍按价格分段改价`
    }
    return `低价自动取出（≤ ${rule.threshold} ${unitLabel}）优先于价格分段生效，≤ ${rule.threshold} ${unitLabel} 的物品将直接取出到背包`
  }

  const summaries = overlapping.map(rule => {
    const unitLabel = FAUSTUS_CURRENCY_LABELS[rule.currency] || rule.currency
    const selectedLabels = rule.itemTypes.map(id => FAUSTUS_WITHDRAW_ITEM_TYPE_LABELS[id]).filter(Boolean)
    const scope = selectedLabels.length > 0 ? selectedLabels.join('、') : '全部类型'
    return `${scope} ≤ ${rule.threshold} ${unitLabel}`
  })
  return `低价自动取出（${summaries.join('；')}）优先于价格分段生效，满足任一策略的物品将直接取出到背包，其余物品仍按价格分段改价`
}

function error(code, field, bandId = '') {
  return { code, field, bandId }
}

function bandNumber(config, bandId) {
  const index = config?.bands?.findIndex(item => item.id === bandId) ?? -1
  return index >= 0 ? `第 ${index + 1} 段` : '价格分段'
}

function withdrawRuleLabel(config, ruleId) {
  const rules = config?.autoWithdraw?.rules || []
  const index = rules.findIndex(item => item.id === ruleId)
  if (rules.length <= 1) return '“低价自动取出”'
  return index >= 0 ? `低价取出策略 ${index + 1} ` : '“低价自动取出”'
}

export function formatFaustusValidationError(item, input) {
  const config = normalizeFaustusConfig(input, { sortBands: true })
  const band = bandNumber(config, item?.bandId)
  const withdrawRule = withdrawRuleLabel(config, item?.bandId)
  const labels = {
    invalid_ratio: '“神圣石兑混沌石”必须填写大于 0 的数字',
    missing_rules: '请至少添加一个价格分段，或开启“低价自动取出”',
    missing_withdraw_rules: '开启“低价自动取出”后，请至少添加一条取出策略',
    invalid_withdraw_threshold: `${withdrawRule}阈值必须填写大于 0 的数字`,
    unsupported_withdraw_currency: `${withdrawRule}使用了不支持的通货单位`,
    unsupported_withdraw_item_type: `${withdrawRule}包含不支持的物品类型`,
    unsupported_currency: `${band}使用了不支持的通货单位`,
    invalid_band_start: `${band}的起始价必须大于 0`,
    invalid_retain_percent: `${band}的按原价保留百分比必须大于 0 且小于 100`,
    unsupported_max_price_currency: '最高封顶价使用了不支持的通货单位',
    invalid_max_price: '最高封顶价必须填写大于 0 的数字，或留空表示无上限',
    invalid_max_price_range: '最高封顶价必须大于最后一段的起始价'
  }
  if (item?.code === 'duplicate_band_start') {
    const numbers = String(item.bandId || '').split(',').map(id => bandNumber(config, id))
    return numbers.length === 2
      ? `${numbers[0]}与${numbers[1]}换算后的起始价相同，请调整其中一个起始价`
      : '存在换算后起始价相同的价格分段，请调整起始价'
  }
  return labels[item?.code] || `配置无效（${item?.code || '未知原因'}）`
}

export function formatFaustusReasonCode(code) {
  return FAUSTUS_REASON_LABELS[code] || `操作未完成（${code || '未知原因'}）`
}

export function validateFaustusConfig(input) {
  const config = normalizeFaustusConfig(input, { sortBands: true })
  const errors = []
  const ratio = parseDecimal(config.chaosPerDivine)
  const hundred = fraction(100n)
  if (!isPositive(ratio)) errors.push(error('invalid_ratio', 'chaosPerDivine'))

  const withdrawEnabled = Boolean(config.autoWithdraw.enabled)
  const normalizedWithdrawRules = config.autoWithdraw.rules.map((rule, index) => {
    const threshold = parseDecimal(rule.threshold)
    const currencyValid = SUPPORTED_CURRENCIES.has(rule.currency)
    const itemTypesValid = rule.itemTypes.every(id => SUPPORTED_WITHDRAW_ITEM_TYPES.has(id))
    if (withdrawEnabled) {
      if (!currencyValid) {
        errors.push(error('unsupported_withdraw_currency', `autoWithdraw.rules.${index}.currency`, rule.id))
      }
      if (!itemTypesValid) {
        errors.push(error('unsupported_withdraw_item_type', `autoWithdraw.rules.${index}.itemTypes`, rule.id))
      }
      if (!isPositive(threshold)) {
        errors.push(error('invalid_withdraw_threshold', `autoWithdraw.rules.${index}.threshold`, rule.id))
      }
    }
    return {
      ...rule,
      thresholdChaos: isPositive(threshold) && isPositive(ratio) && currencyValid
        ? toChaos(threshold, rule.currency, ratio)
        : null
    }
  })
  if (withdrawEnabled && normalizedWithdrawRules.length === 0) {
    errors.push(error('missing_withdraw_rules', 'autoWithdraw.rules'))
  }

  if (!withdrawEnabled && config.bands.length === 0) {
    errors.push(error('missing_rules', 'bands'))
  }

  const normalizedBands = config.bands.map((band, index) => {
    const start = parseDecimal(band.start)
    const retain = parseDecimal(band.retainPercent)
    if (!SUPPORTED_CURRENCIES.has(band.rangeCurrency) || !SUPPORTED_CURRENCIES.has(band.outputCurrency)) {
      errors.push(error('unsupported_currency', `bands.${index}.currency`, band.id))
    }
    if (!isPositive(start)) errors.push(error('invalid_band_start', `bands.${index}.start`, band.id))
    if (!isPositive(retain) || compare(retain, hundred) >= 0) {
      errors.push(error('invalid_retain_percent', `bands.${index}.retainPercent`, band.id))
    }
    return {
      ...band,
      startChaos: start && isPositive(ratio) && SUPPORTED_CURRENCIES.has(band.rangeCurrency)
        ? toChaos(start, band.rangeCurrency, ratio)
        : null,
      endChaos: null,
      retainPercentFraction: retain
    }
  })

  if (isPositive(ratio)) {
    for (let leftIndex = 0; leftIndex < normalizedBands.length; leftIndex += 1) {
      const left = normalizedBands[leftIndex]
      if (!left.startChaos) continue
      for (let rightIndex = leftIndex + 1; rightIndex < normalizedBands.length; rightIndex += 1) {
        const right = normalizedBands[rightIndex]
        if (!right.startChaos) continue
        if (compare(left.startChaos, right.startChaos) === 0) {
          errors.push(error('duplicate_band_start', 'bands', `${left.id},${right.id}`))
        }
      }
    }
  }

  let maxPriceChaos = null
  if (config.bands.length > 0 && config.maxPrice.value !== '') {
    const maxValue = parseDecimal(config.maxPrice.value)
    if (!SUPPORTED_CURRENCIES.has(config.maxPrice.currency)) {
      errors.push(error('unsupported_max_price_currency', 'maxPrice.currency'))
    }
    if (!isPositive(maxValue)) {
      errors.push(error('invalid_max_price', 'maxPrice.value'))
    } else if (isPositive(ratio) && SUPPORTED_CURRENCIES.has(config.maxPrice.currency)) {
      maxPriceChaos = toChaos(maxValue, config.maxPrice.currency, ratio)
      const lastBand = normalizedBands[normalizedBands.length - 1]
      if (lastBand?.startChaos && compare(maxPriceChaos, lastBand.startChaos) <= 0) {
        errors.push(error('invalid_max_price_range', 'maxPrice.value', lastBand.id))
      }
    }
  }

  for (let index = 0; index < normalizedBands.length; index += 1) {
    if (index < normalizedBands.length - 1) {
      normalizedBands[index].endChaos = normalizedBands[index + 1].startChaos
    } else {
      normalizedBands[index].endChaos = maxPriceChaos
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    config,
    ratio,
    autoWithdraw: {
      enabled: withdrawEnabled,
      rules: normalizedWithdrawRules
    },
    maxPrice: {
      ...config.maxPrice,
      maxPriceChaos
    },
    bands: normalizedBands
  }
}

export function isFaustusPriceLower({ oldPrice, oldCurrency, newPrice, newCurrency, chaosPerDivine }) {
  const ratio = parseDecimal(chaosPerDivine)
  const oldValue = parseDecimal(oldPrice)
  const newValue = parseDecimal(newPrice)
  if (!isPositive(ratio) || !isPositive(oldValue) || !isPositive(newValue) ||
      !SUPPORTED_CURRENCIES.has(oldCurrency) || !SUPPORTED_CURRENCIES.has(newCurrency)) return false
  return compare(toChaos(newValue, newCurrency, ratio), toChaos(oldValue, oldCurrency, ratio)) < 0
}

function skipped(reasonCode, extra = {}) {
  return { success: false, skipped: true, reasonCode, ...extra }
}

export function planFaustusReprice({ oldPrice, oldCurrency, itemCategory = '', config: input }) {
  if (!Number.isSafeInteger(Number(oldPrice)) || Number(oldPrice) <= 0 || !SUPPORTED_CURRENCIES.has(oldCurrency)) {
    return skipped('invalid_old_price')
  }
  const validation = validateFaustusConfig(input)
  if (!validation.valid) return skipped('invalid_configuration', { errors: validation.errors })
  const oldValue = fraction(BigInt(Number(oldPrice)))
  const oldChaos = toChaos(oldValue, oldCurrency, validation.ratio)

  const withdrawRules = validation.autoWithdraw.enabled ? validation.autoWithdraw.rules : []
  const withdrawTypeCovered = withdrawRules.some(rule => matchesFaustusWithdrawItemTypes(itemCategory, rule.itemTypes))
  const matchedWithdrawRule = withdrawRules.find(rule => (
    rule.thresholdChaos
    && compare(oldChaos, rule.thresholdChaos) <= 0
    && matchesFaustusWithdrawItemTypes(itemCategory, rule.itemTypes)
  ))
  if (matchedWithdrawRule) {
    return {
      success: true,
      skipped: false,
      action: 'withdraw',
      reasonCode: 'withdrawn',
      withdrawRuleId: matchedWithdrawRule.id,
      oldPrice: Number(oldPrice),
      oldCurrency,
      newPrice: null,
      newCurrency: ''
    }
  }
  if (validation.autoWithdraw.enabled && validation.bands.length === 0 && !withdrawTypeCovered) {
    return skipped('withdraw_type_unmatched')
  }

  const matched = validation.bands.find(item => (
    item.startChaos && compare(oldChaos, item.startChaos) >= 0 && (!item.endChaos || compare(oldChaos, item.endChaos) < 0)
  ))
  if (!matched) {
    return skipped('no_matching_band')
  }

  const retainRatio = divide(matched.retainPercentFraction, fraction(100n))
  const discountedChaos = multiply(oldChaos, retainRatio)
  const outputValue = matched.outputCurrency === FAUSTUS_CURRENCY.divine
    ? divide(discountedChaos, validation.ratio)
    : discountedChaos
  const newPriceBigInt = floorFraction(outputValue)
  if (newPriceBigInt < 1n) return skipped('result_below_one', { bandId: matched.id })
  if (newPriceBigInt > BigInt(Number.MAX_SAFE_INTEGER)) return skipped('result_unrepresentable', { bandId: matched.id })

  if (!isFaustusPriceLower({
    oldPrice, oldCurrency, newPrice: newPriceBigInt.toString(), newCurrency: matched.outputCurrency,
    chaosPerDivine: validation.config.chaosPerDivine
  })) return skipped('not_lower', { bandId: matched.id })
  return {
    success: true,
    skipped: false,
    action: 'reprice',
    reasonCode: 'repriced',
    bandId: matched.id,
    oldPrice: Number(oldPrice),
    oldCurrency,
    newPrice: Number(newPriceBigInt),
    newCurrency: matched.outputCurrency
  }
}
