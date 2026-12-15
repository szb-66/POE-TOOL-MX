/** 地图内特殊玩法（保险箱、花园根须等）自动洗词条共享配置、规则匹配与策略决策。 */

export const MAP_MECHANIC_ROLLER_STORAGE_KEY = 'mapMechanicRoller:v1'
export const MAP_MECHANIC_ROLLER_SCHEMA_VERSION = 1

export const MECHANIC_STRATEGIES = Object.freeze([
  Object.freeze({
    id: 'chaos',
    label: '混沌洗',
    description: '白→点金，蓝→重铸再点金，黄→未达标点混沌石'
  }),
  Object.freeze({
    id: 'scour_alch',
    label: '重铸+点金洗',
    description: '白→点金，蓝→重铸再点金，黄→未达标点重铸石循环点金'
  }),
  Object.freeze({
    id: 'alteration',
    label: '改造洗',
    description: '白→蜕变，黄→重铸再蜕变，蓝→支持单条词缀智能增幅，未达标点改造石'
  })
])

export const MECHANIC_MATCH_MODES = Object.freeze([
  Object.freeze({ id: 'all', label: '满足全部启用项 (AND)' }),
  Object.freeze({ id: 'any', label: '满足任一条 (OR)' }),
  Object.freeze({ id: 'at_least', label: '至少满足 N 条' })
])

export const MECHANIC_NUMERIC_OPERATORS = Object.freeze([
  Object.freeze({ id: 'none', label: '不限数值' }),
  Object.freeze({ id: '>=', label: '>=' }),
  Object.freeze({ id: '>', label: '>' }),
  Object.freeze({ id: '<=', label: '<=' }),
  Object.freeze({ id: '<', label: '<' }),
  Object.freeze({ id: '=', label: '=' })
])

export const MECHANIC_RARITY_LABELS = Object.freeze({
  normal: '普通（白）',
  magic: '魔法（蓝）',
  rare: '稀有（黄）',
  unique: '传奇（橙）'
})

export const MECHANIC_CURRENCY_LABELS = Object.freeze({
  wisdom: '知识卷轴',
  transmutation: '蜕变石',
  augmentation: '增幅石',
  alteration: '改造石',
  alchemy: '点金石',
  scouring: '重铸石',
  chaos: '混沌石',
  regal: '富豪石',
  exalted: '崇高石',
  vaal: '瓦尔宝珠',
  binding: '高阶点金石',
  'orb-of-chance': '机会石'
})

const VALID_STRATEGIES = new Set(MECHANIC_STRATEGIES.map(item => item.id))
const VALID_MATCH_MODES = new Set(MECHANIC_MATCH_MODES.map(item => item.id))
const VALID_OPERATORS = new Set(MECHANIC_NUMERIC_OPERATORS.map(item => item.id))
const NUMBER_RE = /[+-]?\d+(?:\.\d+)?/g
const STRIP_NOISE_RE = /[\s·•・,，。.:：;；!！?？'"`~～()（）[\]【】%％+\-_/\\]+/g

function clampInteger(value, fallback, min, max) {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function createId(prefix, index = 0) {
  return `${prefix}-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`
}

export function createDefaultMechanicRollerPresets(serverId = 'cn') {
  const isIntl = serverId === 'international'
  return [
    {
      id: 'preset-harvest-roots',
      name: '花园根须（示例）',
      strategy: 'chaos',
      smartAugment: true,
      matchMode: 'any',
      minMatches: 1,
      targets: [
        {
          id: 'rule-harvest-spawn',
          enabled: true,
          keyword: isIntl ? '生成率提高' : '生成率提高',
          operator: '>=',
          value: 80
        },
        {
          id: 'rule-harvest-pack',
          enabled: false,
          keyword: '怪物群规模提高',
          operator: '>=',
          value: 35
        },
        {
          id: 'rule-harvest-rarity',
          enabled: false,
          keyword: '物品稀有度提高',
          operator: '>=',
          value: 100
        }
      ],
      blacklist: []
    },
    {
      id: 'preset-strongbox',
      name: '保险箱（示例）',
      strategy: 'scour_alch',
      smartAugment: true,
      matchMode: 'any',
      minMatches: 1,
      targets: [
        {
          id: 'rule-box-extra-items',
          enabled: true,
          keyword: '额外',
          operator: '>=',
          value: 5
        },
        {
          id: 'rule-box-quant',
          enabled: true,
          keyword: '物品数量提高',
          operator: '>=',
          value: 50
        },
        {
          id: 'rule-box-currency',
          enabled: false,
          keyword: '通货',
          operator: 'none',
          value: 0
        }
      ],
      blacklist: [
        {
          id: 'ban-detonate-dead',
          enabled: true,
          keyword: '引爆附近尸体'
        },
        {
          id: 'ban-freeze',
          enabled: true,
          keyword: '冰冻'
        }
      ]
    }
  ]
}

export function createDefaultMechanicRollerConfig(serverId = 'cn') {
  const presets = createDefaultMechanicRollerPresets(serverId)
  return {
    schemaVersion: MAP_MECHANIC_ROLLER_SCHEMA_VERSION,
    activePresetId: presets[0].id,
    maxOperations: 100,
    stopOnMouseMove: true,
    mouseMoveThresholdPx: 28,
    afterClickDelayMs: 190,
    maxNotFoundRounds: 3,
    maxStagnantRounds: 4,
    playSoundOnStop: true,
    presets
  }
}

export function normalizeMechanicTargetRule(raw = {}, index = 0) {
  const operator = VALID_OPERATORS.has(raw?.operator) ? raw.operator : 'none'
  const rawValue = Number(raw?.value)
  return {
    id: String(raw?.id || '').trim() || createId('rule', index),
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    keyword: String(raw?.keyword || '').trim().slice(0, 120),
    operator,
    value: Number.isFinite(rawValue) ? rawValue : 0
  }
}

export function normalizeMechanicBlacklistRule(raw = {}, index = 0) {
  return {
    id: String(raw?.id || '').trim() || createId('ban', index),
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    keyword: String(raw?.keyword || '').trim().slice(0, 120)
  }
}

export function normalizeMechanicPreset(raw = {}, index = 0) {
  const strategy = VALID_STRATEGIES.has(raw?.strategy) ? raw.strategy : 'chaos'
  const matchMode = VALID_MATCH_MODES.has(raw?.matchMode) ? raw.matchMode : 'any'
  const targets = Array.isArray(raw?.targets)
    ? raw.targets.map((item, idx) => normalizeMechanicTargetRule(item, idx))
    : []
  const blacklist = Array.isArray(raw?.blacklist)
    ? raw.blacklist.map((item, idx) => normalizeMechanicBlacklistRule(item, idx))
    : []
  const enabledCount = Math.max(1, targets.filter(item => item.enabled && item.keyword).length)
  return {
    id: String(raw?.id || '').trim() || createId('preset', index),
    name: String(raw?.name || '').trim().slice(0, 40) || `洗词方案 ${index + 1}`,
    strategy,
    smartAugment: raw?.smartAugment === undefined ? true : Boolean(raw.smartAugment),
    matchMode,
    minMatches: clampInteger(raw?.minMatches, 1, 1, Math.max(1, Math.max(targets.length, enabledCount))),
    targets,
    blacklist
  }
}

export function normalizeMechanicRollerConfig(raw = {}, serverId = 'cn') {
  const defaults = createDefaultMechanicRollerConfig(serverId)
  const rawPresets = Array.isArray(raw?.presets) && raw.presets.length
    ? raw.presets.map((preset, idx) => normalizeMechanicPreset(preset, idx))
    : defaults.presets

  // 保证预设 id 唯一
  const seen = new Set()
  const presets = rawPresets.map((preset, idx) => {
    let id = preset.id
    if (seen.has(id)) id = createId('preset', idx)
    seen.add(id)
    return { ...preset, id }
  })

  const requestedActive = String(raw?.activePresetId || '').trim()
  const activePresetId = presets.some(item => item.id === requestedActive)
    ? requestedActive
    : presets[0].id

  return {
    schemaVersion: MAP_MECHANIC_ROLLER_SCHEMA_VERSION,
    activePresetId,
    maxOperations: clampInteger(raw?.maxOperations, defaults.maxOperations, 1, 2000),
    stopOnMouseMove: raw?.stopOnMouseMove === undefined ? defaults.stopOnMouseMove : Boolean(raw.stopOnMouseMove),
    mouseMoveThresholdPx: clampInteger(raw?.mouseMoveThresholdPx, defaults.mouseMoveThresholdPx, 12, 200),
    afterClickDelayMs: clampInteger(raw?.afterClickDelayMs, defaults.afterClickDelayMs, 80, 1500),
    maxNotFoundRounds: clampInteger(raw?.maxNotFoundRounds, defaults.maxNotFoundRounds, 1, 10),
    maxStagnantRounds: clampInteger(raw?.maxStagnantRounds, defaults.maxStagnantRounds, 2, 10),
    playSoundOnStop: raw?.playSoundOnStop === undefined ? defaults.playSoundOnStop : Boolean(raw.playSoundOnStop),
    presets
  }
}

export function getActiveMechanicPreset(config = {}) {
  const presets = Array.isArray(config?.presets) ? config.presets : []
  return presets.find(item => item.id === config?.activePresetId) || presets[0] || null
}

export function validateMechanicPreset(preset = {}) {
  const errors = []
  if (!preset || typeof preset !== 'object') {
    return { isValid: false, errors: ['未选择洗词方案'] }
  }
  if (!VALID_STRATEGIES.has(preset.strategy)) {
    errors.push('洗词策略无效')
  }
  const enabledTargets = (preset.targets || []).filter(item => item?.enabled && String(item?.keyword || '').trim())
  if (!enabledTargets.length) {
    errors.push('请至少启用一条包含关键词的目标词条规则')
  }
  if (preset.matchMode === 'at_least') {
    const minMatches = Number(preset.minMatches)
    if (!Number.isInteger(minMatches) || minMatches < 1) {
      errors.push('至少满足条数必须为正整数')
    } else if (enabledTargets.length && minMatches > enabledTargets.length) {
      errors.push(`至少满足条数（${minMatches}）不能大于已启用的目标词条数量（${enabledTargets.length}）`)
    }
  }
  return { isValid: errors.length === 0, errors }
}

export function validateMechanicRollerConfig(config = {}) {
  const preset = getActiveMechanicPreset(config)
  return validateMechanicPreset(preset)
}

// ---------- 纯规则匹配与策略决策（与 Python 侧保持严格等价语义） ----------

export function normalizeMechanicText(text) {
  return String(text || '').replace(STRIP_NOISE_RE, '').toLowerCase()
}

export function extractNumericValues(text) {
  const matches = String(text || '').match(NUMBER_RE)
  if (!matches) return []
  return matches.map(Number).filter(Number.isFinite)
}

export function compareNumericValues(values = [], operator = 'none', threshold = 0) {
  if (!Array.isArray(values) || !values.length) return false
  if (!operator || operator === 'none') return true
  const eps = 1e-6
  const target = Number(threshold)
  if (!Number.isFinite(target)) return false
  return values.some(val => {
    if (operator === '>=') return val >= target - eps
    if (operator === '>') return val > target + eps
    if (operator === '<=') return val <= target + eps
    if (operator === '<') return val < target - eps
    if (operator === '=') return Math.abs(val - target) <= eps
    return false
  })
}

export function matchMechanicRule(rule = {}, affixLines = []) {
  const normKw = normalizeMechanicText(rule?.keyword)
  if (!normKw) return { matched: false, line: '', values: [] }
  const operator = VALID_OPERATORS.has(rule?.operator) ? rule.operator : 'none'
  const checkNum = operator !== 'none'
  for (const line of affixLines || []) {
    if (normalizeMechanicText(line).includes(normKw)) {
      const values = extractNumericValues(line)
      if (!checkNum || compareNumericValues(values, operator, rule.value)) {
        return { matched: true, line, values }
      }
    }
  }
  return { matched: false, line: '', values: [] }
}

export function evaluateMechanicAffixes(affixLines = [], preset = {}, { rarity = 'rare', unidentified = false } = {}) {
  if (unidentified) {
    return { satisfied: false, reason: 'unidentified', matchedTargets: [], matchedBlacklist: [] }
  }
  if (rarity === 'normal' || !Array.isArray(affixLines) || affixLines.length === 0) {
    return { satisfied: false, reason: 'no_affixes', matchedTargets: [], matchedBlacklist: [] }
  }

  const blacklist = (preset?.blacklist || []).filter(item => item?.enabled !== false && String(item?.keyword || '').trim())
  const matchedBlacklist = []
  for (const ban of blacklist) {
    const res = matchMechanicRule({ keyword: ban.keyword, operator: 'none' }, affixLines)
    if (res.matched) matchedBlacklist.push({ keyword: ban.keyword, line: res.line })
  }
  if (matchedBlacklist.length) {
    return { satisfied: false, reason: 'blacklist_hit', matchedTargets: [], matchedBlacklist }
  }

  const targets = (preset?.targets || []).filter(item => item?.enabled !== false && String(item?.keyword || '').trim())
  if (!targets.length) {
    return { satisfied: false, reason: 'no_target_rules', matchedTargets: [], matchedBlacklist: [] }
  }

  const matchedTargets = []
  for (const rule of targets) {
    const res = matchMechanicRule(rule, affixLines)
    if (res.matched) {
      matchedTargets.push({
        keyword: rule.keyword,
        operator: rule.operator || 'none',
        value: rule.value,
        line: res.line,
        values: res.values
      })
    }
  }

  const mode = VALID_MATCH_MODES.has(preset?.matchMode) ? preset.matchMode : 'any'
  const required = mode === 'all'
    ? targets.length
    : mode === 'at_least'
      ? Math.max(1, Math.min(targets.length, Math.round(Number(preset.minMatches) || 1)))
      : 1

  const satisfied = matchedTargets.length >= required
  return {
    satisfied,
    reason: satisfied ? 'matched' : 'not_matched',
    matchedCount: matchedTargets.length,
    requiredCount: required,
    matchedTargets,
    matchedBlacklist: []
  }
}

export function decideMechanicNextAction(observation = {}, preset = {}) {
  if (!observation?.found) {
    return { action: 'not_found', stop: false, reason: '未检测到地图玩法卡片' }
  }
  const rarity = String(observation.rarity || 'normal')
  const unidentified = Boolean(observation.unidentified)
  const corrupted = Boolean(observation.corrupted)
  const affixLines = Array.isArray(observation.affixLines) ? observation.affixLines : []
  const currencyMap = new Map((observation.currencies || []).map(item => [item.key, item]))

  if (corrupted) {
    return { action: 'stop', stop: true, stopCode: 'corrupted', reason: '目标卡片已腐化，无法继续洗词条' }
  }
  if (unidentified) {
    if (currencyMap.has('wisdom')) {
      return {
        action: 'click',
        stop: false,
        currency: 'wisdom',
        currencyName: MECHANIC_CURRENCY_LABELS.wisdom,
        target: currencyMap.get('wisdom'),
        reason: '卡片未鉴定，使用知识卷轴鉴定'
      }
    }
    return {
      action: 'stop',
      stop: true,
      stopCode: 'missing_currency',
      missingCurrency: 'wisdom',
      reason: '缺少对应通货（知识卷轴）'
    }
  }
  if (rarity === 'unique') {
    return { action: 'stop', stop: true, stopCode: 'unique_card', reason: '目标卡片为传奇品质，不支持自动洗词条' }
  }

  const strategy = VALID_STRATEGIES.has(preset?.strategy) ? preset.strategy : 'chaos'
  const smartAugment = preset?.smartAugment !== false
  const evaluation = evaluateMechanicAffixes(affixLines, preset, { rarity, unidentified: false })

  const requireCurrency = (key, why) => {
    const currencyName = MECHANIC_CURRENCY_LABELS[key] || key
    if (currencyMap.has(key)) {
      return { action: 'click', stop: false, currency: key, currencyName, target: currencyMap.get(key), reason: why, evaluation }
    }
    return {
      action: 'stop',
      stop: true,
      stopCode: 'missing_currency',
      missingCurrency: key,
      reason: `缺少对应通货（${currencyName}）`,
      evaluation
    }
  }

  if (strategy === 'chaos' || strategy === 'scour_alch') {
    if (rarity === 'normal') return requireCurrency('alchemy', '普通白色卡片，使用点金石升级为稀有')
    if (rarity === 'magic') return requireCurrency('scouring', '魔法蓝色卡片，先使用重铸石还原为普通再点金')
    if (evaluation.satisfied) return { action: 'stop', stop: true, stopCode: 'matched', reason: '已洗出目标词条', evaluation }
    return strategy === 'chaos'
      ? requireCurrency('chaos', '稀有词条未达标，使用混沌石重铸')
      : requireCurrency('scouring', '稀有词条未达标，使用重铸石（重铸+点金循环）')
  }

  if (strategy === 'alteration') {
    if (rarity === 'normal') return requireCurrency('transmutation', '普通白色卡片，使用蜕变石升级为魔法')
    if (rarity === 'rare') return requireCurrency('scouring', '稀有黄色卡片，先使用重铸石还原为普通再蜕变')
    if (evaluation.satisfied) return { action: 'stop', stop: true, stopCode: 'matched', reason: '已洗出目标词条', evaluation }
    if (smartAugment && affixLines.length === 1 && currencyMap.has('augmentation')) {
      return requireCurrency('augmentation', '当前仅 1 条词缀，使用增幅石补词')
    }
    return requireCurrency('alteration', '魔法词条未达标，使用改造石重洗')
  }

  return { action: 'stop', stop: true, stopCode: 'invalid_strategy', reason: `未知洗词策略：${strategy}`, evaluation }
}
