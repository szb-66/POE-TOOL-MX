export const FAUSTUS_CONFIG_VERSION = 2
export const FAUSTUS_CURRENCY = Object.freeze({ chaos: 'chaos', divine: 'divine' })
export const FAUSTUS_CURRENCY_LABELS = Object.freeze({ chaos: '混沌石', divine: '神圣石' })

export const FAUSTUS_REASON_LABELS = Object.freeze({
  repriced: '改价成功',
  withdrawn: '低价已取出到背包',
  withdraw_inventory_full: '背包空间不足，未取出',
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
  return {
    left, top, right, bottom,
    displayId: String(value?.displayId || ''),
    scaleFactor: Number.isFinite(scaleFactor) ? scaleFactor : 0,
    capturedAt: String(value?.capturedAt || '')
  }
}

function normalizeAutoWithdraw(value = {}) {
  const raw = value && typeof value === 'object' ? value : {}
  return {
    enabled: Boolean(raw.enabled),
    threshold: decimalText(raw.threshold),
    currency: normalizeCurrencyField(raw.currency, FAUSTUS_CURRENCY.chaos)
  }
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
      threshold: '',
      currency: FAUSTUS_CURRENCY.chaos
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
  if (!config.autoWithdraw.enabled || config.bands.length === 0) return ''
  const ratio = parseDecimal(config.chaosPerDivine)
  const threshold = parseDecimal(config.autoWithdraw.threshold)
  if (!isPositive(ratio) || !isPositive(threshold) || !SUPPORTED_CURRENCIES.has(config.autoWithdraw.currency)) return ''
  const thresholdChaos = toChaos(threshold, config.autoWithdraw.currency, ratio)
  const firstBand = config.bands.find(band => isPositive(parseDecimal(band.start)) && SUPPORTED_CURRENCIES.has(band.rangeCurrency))
  if (!firstBand) return ''
  const firstStartChaos = toChaos(parseDecimal(firstBand.start), firstBand.rangeCurrency, ratio)
  if (compare(thresholdChaos, firstStartChaos) < 0) return ''
  const unitLabel = FAUSTUS_CURRENCY_LABELS[config.autoWithdraw.currency] || config.autoWithdraw.currency
  return `低价自动取出（≤ ${config.autoWithdraw.threshold} ${unitLabel}）优先于价格分段生效，≤ ${config.autoWithdraw.threshold} ${unitLabel} 的物品将直接取出到背包`
}

function error(code, field, bandId = '') {
  return { code, field, bandId }
}

function bandNumber(config, bandId) {
  const index = config?.bands?.findIndex(item => item.id === bandId) ?? -1
  return index >= 0 ? `第 ${index + 1} 段` : '价格分段'
}

export function formatFaustusValidationError(item, input) {
  const config = normalizeFaustusConfig(input, { sortBands: true })
  const band = bandNumber(config, item?.bandId)
  const labels = {
    invalid_ratio: '“神圣石兑混沌石”必须填写大于 0 的数字',
    missing_rules: '请至少添加一个价格分段，或开启“低价自动取出”',
    invalid_withdraw_threshold: '开启“低价自动取出”后，阈值必须填写大于 0 的数字',
    unsupported_withdraw_currency: '“低价自动取出”使用了不支持的通货单位',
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
  let withdrawThresholdChaos = null
  if (withdrawEnabled) {
    const threshold = parseDecimal(config.autoWithdraw.threshold)
    if (!SUPPORTED_CURRENCIES.has(config.autoWithdraw.currency)) {
      errors.push(error('unsupported_withdraw_currency', 'autoWithdraw.currency'))
    }
    if (!isPositive(threshold)) {
      errors.push(error('invalid_withdraw_threshold', 'autoWithdraw.threshold'))
    } else if (isPositive(ratio) && SUPPORTED_CURRENCIES.has(config.autoWithdraw.currency)) {
      withdrawThresholdChaos = toChaos(threshold, config.autoWithdraw.currency, ratio)
    }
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
      ...config.autoWithdraw,
      thresholdChaos: withdrawThresholdChaos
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

export function planFaustusReprice({ oldPrice, oldCurrency, config: input }) {
  if (!Number.isSafeInteger(Number(oldPrice)) || Number(oldPrice) <= 0 || !SUPPORTED_CURRENCIES.has(oldCurrency)) {
    return skipped('invalid_old_price')
  }
  const validation = validateFaustusConfig(input)
  if (!validation.valid) return skipped('invalid_configuration', { errors: validation.errors })
  const oldValue = fraction(BigInt(Number(oldPrice)))
  const oldChaos = toChaos(oldValue, oldCurrency, validation.ratio)

  if (validation.autoWithdraw.enabled && validation.autoWithdraw.thresholdChaos
      && compare(oldChaos, validation.autoWithdraw.thresholdChaos) <= 0) {
    return {
      success: true,
      skipped: false,
      action: 'withdraw',
      reasonCode: 'withdrawn',
      oldPrice: Number(oldPrice),
      oldCurrency,
      newPrice: null,
      newCurrency: ''
    }
  }

  const matched = validation.bands.find(item => (
    item.startChaos && compare(oldChaos, item.startChaos) >= 0 && (!item.endChaos || compare(oldChaos, item.endChaos) < 0)
  ))
  if (!matched) return skipped('no_matching_band')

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
