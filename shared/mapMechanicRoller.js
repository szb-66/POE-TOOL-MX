/** 地图内特殊玩法（保险箱、花园根须等）自动洗词条共享配置、多语言检测、跨语言规则匹配与策略决策。 */

import catalog from './mapMechanicAffixCatalog.json' with { type: 'json' }
import {
  normalizeGameLanguage,
  resolveEffectiveGameLanguage
} from './gameLanguage.js'

export const MAP_MECHANIC_ROLLER_STORAGE_KEY = 'mapMechanicRoller:v1'
export const MAP_MECHANIC_ROLLER_PRESETS_STORAGE_KEY = 'mapMechanicRoller:presets:v1'
export const MAP_MECHANIC_ROLLER_SCHEMA_VERSION = 2
export const UNIVERSAL_MECHANIC_PRESET_ID = 'preset-universal-harvest-strongbox'
export const LEGACY_BUILTIN_MECHANIC_PRESET_IDS = Object.freeze([
  'preset-harvest-roots',
  'preset-strongbox',
  'preset-strongbox-currency-diviner'
])

export const MECHANIC_STRATEGIES = Object.freeze([
  Object.freeze({
    id: 'chaos',
    label: '混沌洗',
    description: '已达标蓝/黄卡直接保护停机；白→点金，未达标蓝→重铸（无重铸自动用富豪升黄），未达标黄→点混沌石'
  }),
  Object.freeze({
    id: 'scour_alch',
    label: '重铸+点金洗',
    description: '已达标蓝/黄卡直接保护停机；白→点金，未达标蓝/黄→点重铸石循环点金'
  }),
  Object.freeze({
    id: 'alteration',
    label: '改造洗',
    description: '已达标蓝/黄卡直接保护停机；白→蜕变，未达标黄→重铸再蜕变，未达标蓝→支持单词缀智能增幅，否则点改造石'
  })
])

export const MECHANIC_MATCH_MODES = Object.freeze([
  Object.freeze({ id: 'all', label: '满足全部 (AND)' }),
  Object.freeze({ id: 'any', label: '满足任一 (OR)' }),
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
  'orb-of-chance': '机会石'
})

const VALID_STRATEGIES = new Set(MECHANIC_STRATEGIES.map(item => item.id))
const VALID_MATCH_MODES = new Set(MECHANIC_MATCH_MODES.map(item => item.id))
const VALID_OPERATORS = new Set(MECHANIC_NUMERIC_OPERATORS.map(item => item.id))
const NUMBER_RE = /[+-]?\d+(?:\.\d+)?/g
const TIER_NUMBER_RE = /(?:\b\d+\s*[阶階]|(?<![a-z0-9])\d+\s*[阶階]|\btier\s*\d+\b)/gi
const PARENTHESIZED_RANGE_RE = /\(\s*[+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\s*\)/g
const VARIABLE_NUMBER_RANGE_RE = /[+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?[%％]?/g
const STRIP_NOISE_RE = /[\s·•・,，。.:：;；!！?？'"`~～()（）[\]【】%％+\-—–_/\\]+/g
const TEMPLATE_NOISE_RE = /[\s·•・,，。:：;；!！?？'"`~～()（）[\]【】%％+\-—–_/\\]+/g
const NON_DECIMAL_DOT_RE = /(?<!\d)\.(?!\d)|\.(?!\d)|(?<!\d)\./g
const CJK_CHAR_RE = /[\u3400-\u9fff]/u
const CJK_ONLY_RE = /[\u3400-\u9fff]+/gu
const EN_WORD_RE = /[a-z]+/g
const ASCII_LETTER_RE = /[a-zA-Z]/
const EN_PLURAL_NOUN_RE = /(item|exile|gem|monster|deck|thread|socket|wisp|flask|corpse|skeleton|card)s$/i
const EN_SINGULAR_VERB_RE = /(drop|spawn|contain|grant)$/i
const EN_SINGULAR_ARTICLE_RE = /\b(?:an?)\s+(?:additional|extra|rogue|rare|magic|unique|currency|stacked|breach|legion|blight|ritual|betrayal|ultimatum|bestiary|abyss|expedition|incursion|wildwood|vaal|item|thread|deck|exile|socket|monster)\b/i
const CN_QUANTIFIER_NUMBER_RE = /(?<![第统統唯同万萬百千亿億兆0-9])([一二两兩三四五六七八九]?十[一二三四五六七八九]?|[一二两兩三四五六七八九])(?=\s*(?:个|個|叠|疊|只|隻|名|位|条|條|次|件|把|组|組|群|张|張|颗|顆|枚|座|波|层|層|额外|額外))/g
const CN_DIGIT_MAP = Object.freeze({
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
})

const TRAD_CHARS = [...String(catalog.traditionalToSimplified?.trad || '')]
const SIMP_CHARS = [...String(catalog.traditionalToSimplified?.simp || '')]
const TRAD_TO_SIMP_MAP = new Map(
  TRAD_CHARS.map((ch, idx) => [ch, SIMP_CHARS[idx] || ch]).filter(([t, s]) => t && s && t !== s)
)

const CATALOG_ENTRIES = Array.isArray(catalog.entries) ? catalog.entries : []

function clampInteger(value, fallback, min, max) {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function createId(prefix, index = 0) {
  return `${prefix}-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`
}

export function toSimplifiedMechanicText(text) {
  const raw = String(text || '')
  if (!raw || !CJK_CHAR_RE.test(raw) || TRAD_TO_SIMP_MAP.size === 0) return raw
  let changed = false
  const chars = [...raw]
  for (let i = 0; i < chars.length; i += 1) {
    const mapped = TRAD_TO_SIMP_MAP.get(chars[i])
    if (mapped) {
      chars[i] = mapped
      changed = true
    }
  }
  return changed ? chars.join('') : raw
}

export function hasTraditionalChineseChars(text) {
  const raw = String(text || '')
  if (!raw || TRAD_TO_SIMP_MAP.size === 0) return false
  for (const ch of raw) {
    if (TRAD_TO_SIMP_MAP.has(ch)) return true
  }
  return false
}

/**
 * 检测用户输入或单行词缀文本的语言特征：
 * 返回 'zh-CN' | 'zh-TW' | 'en' | 'mixed' | 'unknown'
 */
export function detectMechanicTextLanguage(text) {
  const raw = String(text || '').normalize('NFKC').trim()
  if (!raw) return 'unknown'
  let cjkCount = 0
  let tradCount = 0
  let latinCount = 0
  for (const ch of raw) {
    if (CJK_CHAR_RE.test(ch)) {
      cjkCount += 1
      if (TRAD_TO_SIMP_MAP.has(ch)) tradCount += 1
    } else if (ASCII_LETTER_RE.test(ch)) {
      latinCount += 1
    }
  }
  if (cjkCount >= 1 && latinCount >= 2) return 'mixed'
  if (cjkCount >= 1) return tradCount > 0 ? 'zh-TW' : 'zh-CN'
  if (latinCount >= 1) return 'en'
  return 'unknown'
}

/**
 * 检测卡片正文/多行文本整体语言（与 Python detect_card_language 保持严格一致）：
 * 返回 'zh' | 'en' | 'mixed' | 'unknown'
 */
export function detectMechanicCardLanguage(lines) {
  const combined = Array.isArray(lines) ? lines.join(' ') : String(lines || '')
  const raw = combined.normalize('NFKC').trim()
  if (!raw) return 'unknown'
  let cjkCount = 0
  let latinCount = 0
  for (const ch of raw) {
    if (CJK_CHAR_RE.test(ch)) cjkCount += 1
    else if (ASCII_LETTER_RE.test(ch)) latinCount += 1
  }
  if (cjkCount >= 1 && latinCount === 0) return 'zh'
  if (latinCount >= 2 && cjkCount === 0) return 'en'
  if (cjkCount >= 2 && latinCount >= 3) return 'mixed'
  if (cjkCount >= 1 && latinCount >= 1) return cjkCount >= latinCount ? 'zh' : 'en'
  return 'unknown'
}

function resolvePresetLanguage(languageOrServerOrOptions = 'cn') {
  if (languageOrServerOrOptions && typeof languageOrServerOrOptions === 'object') {
    return resolveEffectiveGameLanguage({
      serverId: languageOrServerOrOptions.serverId || languageOrServerOrOptions.serverMode || 'cn',
      localizationStatus: languageOrServerOrOptions.localizationStatus || null,
      explicitLanguage: languageOrServerOrOptions.language || ''
    })
  }
  const explicit = normalizeGameLanguage(languageOrServerOrOptions)
  if (explicit) return explicit
  if (languageOrServerOrOptions === 'international') return 'en'
  return 'zh-CN'
}

function pickLocalizedPresetPattern(entryId, language, fallback) {
  const entry = CATALOG_ENTRIES.find(item => item.id === entryId)
  if (!entry) return fallback
  if (language === 'en') return entry.patternEn || entry.keywordEn || fallback
  if (language === 'zh-TW') return entry.patternTw || entry.patternCn || entry.keywordTw || entry.keywordCn || fallback
  return entry.patternCn || entry.keywordCn || fallback
}

const UNIVERSAL_PRESET_NAMES = Object.freeze({
  'zh-CN': '庄园根须 + 保险箱（通用）',
  'zh-TW': '莊園根鬚 + 保險箱（通用）',
  en: 'Sacred Flora + Strongbox (Universal)'
})

const UNIVERSAL_PRESET_NAME_SET = new Set(Object.values(UNIVERSAL_PRESET_NAMES))

const UNIVERSAL_GROUP_NAMES = Object.freeze({
  'group-harvest-jackpot': Object.freeze({
    'zh-CN': '庄园·稀缺大奖',
    'zh-TW': '莊園·稀缺大獎',
    en: 'Harvest · Jackpot'
  }),
  'group-harvest-lifeforce': Object.freeze({
    'zh-CN': '庄园·命能高产',
    'zh-TW': '莊園·命能高產',
    en: 'Harvest · High Lifeforce'
  }),
  'group-box-combo': Object.freeze({
    'zh-CN': '保险箱·双词达标',
    'zh-TW': '保險箱·雙詞達標',
    en: 'Strongbox · Quant + Extra'
  }),
  'group-box-single-or-card': Object.freeze({
    'zh-CN': '保险箱·高单核/命运卡',
    'zh-TW': '保險箱·高單核/命運卡',
    en: 'Strongbox · High Roll / Cards'
  })
})

function pickLocalizedLabel(table, language) {
  if (!table) return ''
  if (language === 'en') return table.en || table['zh-CN'] || ''
  if (language === 'zh-TW') return table['zh-TW'] || table['zh-CN'] || ''
  return table['zh-CN'] || ''
}

export function createDefaultMechanicRollerPresets(languageOrServerOrOptions = 'cn') {
  const language = resolvePresetLanguage(languageOrServerOrOptions)
  const pat = (entryId, fallback) => pickLocalizedPresetPattern(entryId, language, fallback)
  return [
    {
      id: UNIVERSAL_MECHANIC_PRESET_ID,
      name: pickLocalizedLabel(UNIVERSAL_PRESET_NAMES, language),
      strategy: 'chaos',
      smartAugment: true,
      applyRegalOnMatch: false,
      applyVaalOnMatch: false,
      autoTriggerOnMatch: false,
      targetGroups: [
        {
          id: 'group-harvest-jackpot',
          name: pickLocalizedLabel(UNIVERSAL_GROUP_NAMES['group-harvest-jackpot'], language),
          enabled: true,
          matchMode: 'any',
          minMatches: 1,
          rules: [
            {
              id: 'rule-harvest-duplicated',
              enabled: true,
              keyword: pat('hr-items-duplicated', language === 'en' ? 'Items dropped by Sacred Fauna are Duplicated' : '神圣动物掉落的物品被复制'),
              operator: 'none',
              value: 0
            },
            {
              id: 'rule-harvest-stacked-decks',
              enabled: true,
              keyword: pat('hr-t3-stacked-decks', language === 'en' ? 'Tier 3 Sacred Fauna drop # additional Stacked Decks' : '3 阶神圣动物额外掉落 # 叠未知命运卡'),
              operator: 'none',
              value: 0
            },
            {
              id: 'rule-harvest-threads',
              enabled: true,
              keyword: pat('hr-t3-threads', language === 'en' ? 'Tier 3 Sacred Fauna drop # additional Threads' : '3 阶神圣动物掉落 # 个额外丝线'),
              operator: 'none',
              value: 0
            },
            {
              id: 'rule-harvest-currency',
              enabled: true,
              keyword: pat('hr-t3-currency', language === 'en' ? 'Tier 3 Sacred Fauna drop # additional Currency Items' : '3 阶神圣动物掉落 # 个额外通货物品'),
              operator: 'none',
              value: 0
            }
          ]
        },
        {
          id: 'group-harvest-lifeforce',
          name: pickLocalizedLabel(UNIVERSAL_GROUP_NAMES['group-harvest-lifeforce'], language),
          enabled: true,
          matchMode: 'at_least',
          minMatches: 2,
          rules: [
            {
              id: 'rule-harvest-lifeforce',
              enabled: true,
              keyword: pat('hr-lifeforce-quantity', language === 'en' ? 'Sacred Fauna drop #% increased Quantity of Lifeforce' : '神圣动物掉落的命能数量提高 #%'),
              operator: '>=',
              value: 75
            },
            {
              id: 'rule-harvest-t3-rare',
              enabled: true,
              keyword: pat('hr-extra-t3-rare', language === 'en' ? 'Spawns # additional Rare Tier 3 Sacred Fauna' : '额外生成 # 只稀有 3 阶神圣动物'),
              operator: '>=',
              value: 3
            },
            {
              id: 'rule-harvest-pack-size',
              enabled: true,
              keyword: pat('hr-pack-size', language === 'en' ? 'Sacred Fauna have #% increased Pack Size' : '神圣动物怪物群规模提高 #%'),
              operator: '>=',
              value: 30
            },
            {
              id: 'rule-harvest-spawned-count',
              enabled: true,
              keyword: pat('hr-spawned-count', language === 'en' ? '#% increased Sacred Fauna spawned' : '生成的神圣动物数量提高 #%'),
              operator: '>=',
              value: 30
            }
          ]
        },
        {
          id: 'group-box-combo',
          name: pickLocalizedLabel(UNIVERSAL_GROUP_NAMES['group-box-combo'], language),
          enabled: true,
          matchMode: 'all',
          minMatches: 2,
          rules: [
            {
              id: 'rule-box-combo-extra',
              enabled: true,
              keyword: pat('sb-additional-items', language === 'en' ? 'Contains # additional Items' : '内含 # 个额外物品'),
              operator: '>=',
              value: 4
            },
            {
              id: 'rule-box-combo-quant',
              enabled: true,
              keyword: pat('sb-quantity', language === 'en' ? '#% increased Quantity of Contained Items' : '内含物品的数量提高 #%'),
              operator: '>=',
              value: 40
            }
          ]
        },
        {
          id: 'group-box-single-or-card',
          name: pickLocalizedLabel(UNIVERSAL_GROUP_NAMES['group-box-single-or-card'], language),
          enabled: true,
          matchMode: 'any',
          minMatches: 1,
          rules: [
            {
              id: 'rule-box-high-extra',
              enabled: true,
              keyword: pat('sb-additional-items', language === 'en' ? 'Contains # additional Items' : '内含 # 个额外物品'),
              operator: '>=',
              value: 6
            },
            {
              id: 'rule-box-high-quant',
              enabled: true,
              keyword: pat('sb-quantity', language === 'en' ? '#% increased Quantity of Contained Items' : '内含物品的数量提高 #%'),
              operator: '>=',
              value: 50
            },
            {
              id: 'rule-box-diviner-currency',
              enabled: true,
              keyword: pat('sb-diviner-currency', language === 'en' ? 'Contains additional Divination Cards that give Currency' : '内含可以兑换通货的命运卡'),
              operator: 'none',
              value: 0
            },
            {
              id: 'rule-box-diviner-unique',
              enabled: true,
              keyword: pat('sb-diviner-unique', language === 'en' ? 'Contains additional Divination Cards that give Unique Items' : '内含可以兑换传奇物品的命运卡'),
              operator: 'none',
              value: 0
            }
          ]
        }
      ],
      blacklist: []
    }
  ]
}

export function createDefaultMechanicRollerConfig(languageOrServerOrOptions = 'cn') {
  const presets = createDefaultMechanicRollerPresets(languageOrServerOrOptions)
  return {
    schemaVersion: MAP_MECHANIC_ROLLER_SCHEMA_VERSION,
    enabled: false,
    activePresetId: presets[0].id,
    maxOperations: 100,
    stopOnMouseMove: true,
    mouseMoveThresholdPx: 28,
    pacingMode: 'auto',
    afterClickDelayMs: 190,
    maxNotFoundRounds: 3,
    maxMissingCurrencyRounds: 3,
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

export function normalizeMechanicTargetGroup(raw = {}, index = 0) {
  const matchMode = VALID_MATCH_MODES.has(raw?.matchMode) ? raw.matchMode : 'all'
  const rawRules = Array.isArray(raw?.rules)
    ? raw.rules
    : Array.isArray(raw?.targets)
      ? raw.targets
      : Array.isArray(raw?.targetRules)
        ? raw.targetRules
        : []
  const rules = rawRules.map((item, idx) => normalizeMechanicTargetRule(item, idx))
  const enabledCount = Math.max(1, rules.filter(item => item.enabled && item.keyword).length)
  return {
    id: String(raw?.id || '').trim() || createId('group', index),
    name: String(raw?.name || '').trim().slice(0, 40) || `组合 ${index + 1}`,
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    matchMode,
    minMatches: clampInteger(raw?.minMatches, 1, 1, Math.max(1, Math.max(rules.length, enabledCount))),
    rules
  }
}

export function normalizeMechanicBlacklistRule(raw = {}, index = 0) {
  return {
    id: String(raw?.id || '').trim() || createId('ban', index),
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    keyword: String(raw?.keyword || '').trim().slice(0, 120)
  }
}

export function extractPresetTargetGroups(raw = {}) {
  if (Array.isArray(raw?.targetGroups)) {
    return raw.targetGroups.map((group, idx) => normalizeMechanicTargetGroup(group, idx))
  }
  // 向后兼容旧版单组配置（targets / targetRules + matchMode + minMatches）
  const legacyRules = Array.isArray(raw?.targets)
    ? raw.targets
    : Array.isArray(raw?.targetRules)
      ? raw.targetRules
      : null
  if (legacyRules) {
    return [
      normalizeMechanicTargetGroup({
        id: 'group-migrated-1',
        name: '组合 1',
        enabled: true,
        matchMode: VALID_MATCH_MODES.has(raw?.matchMode) ? raw.matchMode : 'any',
        minMatches: raw?.minMatches ?? 1,
        rules: legacyRules
      }, 0)
    ]
  }
  return []
}

export function normalizeMechanicPreset(raw = {}, index = 0) {
  const strategy = VALID_STRATEGIES.has(raw?.strategy) ? raw.strategy : 'chaos'
  const rawGroups = extractPresetTargetGroups(raw)
  const seenGroupIds = new Set()
  const targetGroups = rawGroups.map((group, idx) => {
    let id = group.id
    if (seenGroupIds.has(id)) id = createId('group', idx)
    seenGroupIds.add(id)
    return { ...group, id }
  })
  const blacklist = Array.isArray(raw?.blacklist)
    ? raw.blacklist.map((item, idx) => normalizeMechanicBlacklistRule(item, idx))
    : []
  return {
    id: String(raw?.id || '').trim() || createId('preset', index),
    name: String(raw?.name || '').trim().slice(0, 40) || `洗词方案 ${index + 1}`,
    strategy,
    smartAugment: raw?.smartAugment === undefined ? true : Boolean(raw.smartAugment),
    applyRegalOnMatch: Boolean(raw?.applyRegalOnMatch),
    applyVaalOnMatch: Boolean(raw?.applyVaalOnMatch),
    autoTriggerOnMatch: Boolean(raw?.autoTriggerOnMatch),
    targetGroups,
    blacklist
  }
}

export function normalizeMechanicRollerConfig(raw = {}, languageOrServerOrOptions = 'cn') {
  const defaults = createDefaultMechanicRollerConfig(languageOrServerOrOptions)
  const rawPresets = Array.isArray(raw?.presets) && raw.presets.length
    ? raw.presets.map((preset, idx) => normalizeMechanicPreset(preset, idx))
    : defaults.presets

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

  const rawPacingMode = String(raw?.pacingMode || defaults.pacingMode || 'auto').trim().toLowerCase()
  const pacingMode = rawPacingMode === 'manual' ? 'manual' : 'auto'

  return {
    schemaVersion: MAP_MECHANIC_ROLLER_SCHEMA_VERSION,
    enabled: raw?.enabled === undefined ? defaults.enabled : Boolean(raw.enabled),
    activePresetId,
    maxOperations: clampInteger(raw?.maxOperations, defaults.maxOperations, 1, 2000),
    stopOnMouseMove: raw?.stopOnMouseMove === undefined ? defaults.stopOnMouseMove : Boolean(raw.stopOnMouseMove),
    mouseMoveThresholdPx: clampInteger(raw?.mouseMoveThresholdPx, defaults.mouseMoveThresholdPx, 12, 200),
    pacingMode,
    afterClickDelayMs: clampInteger(raw?.afterClickDelayMs, defaults.afterClickDelayMs, 80, 1500),
    maxNotFoundRounds: clampInteger(raw?.maxNotFoundRounds, defaults.maxNotFoundRounds, 1, 10),
    maxMissingCurrencyRounds: clampInteger(raw?.maxMissingCurrencyRounds, defaults.maxMissingCurrencyRounds, 1, 10),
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

  const rawGroups = Array.isArray(preset.targetGroups)
    ? preset.targetGroups
    : extractPresetTargetGroups(preset)
  const enabledGroups = rawGroups.filter(group => group?.enabled !== false)
  let validEnabledGroups = 0

  for (const group of enabledGroups) {
    const rules = Array.isArray(group?.rules) ? group.rules : []
    const enabledRules = rules.filter(item => item?.enabled !== false && String(item?.keyword || '').trim())
    if (!enabledRules.length) continue
    validEnabledGroups += 1
    if (group.matchMode === 'at_least') {
      const minMatches = Number(group.minMatches)
      if (!Number.isInteger(minMatches) || minMatches < 1) {
        errors.push(`组合「${group.name || '未命名'}」的至少满足条数必须为正整数`)
      } else if (minMatches > enabledRules.length) {
        errors.push(`组合「${group.name || '未命名'}」的至少满足条数（${minMatches}）不能大于其已启用词条数（${enabledRules.length}）`)
      }
    }
  }

  if (validEnabledGroups === 0) {
    errors.push('请至少启用一个包含有效关键词词条的目标组合')
  }
  return { isValid: errors.length === 0, errors }
}

export function validateMechanicRollerConfig(config = {}) {
  const preset = getActiveMechanicPreset(config)
  return validateMechanicPreset(preset)
}

// ---------- 纯规则多语言归一化、完整 # 模板匹配、血条遮挡容错与策略决策（与 Python 侧保持严格等价语义） ----------

function parseChineseSmallNumber(token) {
  const s = String(token || '')
  if (!s) return null
  if (!s.includes('十')) {
    return CN_DIGIT_MAP[s] ?? null
  }
  const [tensPart, onesPart] = s.split('十')
  const tens = tensPart ? (CN_DIGIT_MAP[tensPart] ?? null) : 1
  const ones = onesPart ? (CN_DIGIT_MAP[onesPart] ?? null) : 0
  if (tens === null || ones === null) return null
  return tens * 10 + ones
}

/**
 * 仅在紧跟 PoE 数量量词或「额外」之前（且不跟在「第/统/唯/同/万/百」等非数量词前缀之后）时，
 * 将中文数量词（如「一个」「一叠」「两只」）等价转为阿拉伯数字，避免误改「一般/一致/唯一/一大群」。
 */
export function normalizeChineseQuantifierNumbers(text) {
  const raw = String(text || '')
  if (!raw || !CJK_CHAR_RE.test(raw)) return raw
  return raw.replace(CN_QUANTIFIER_NUMBER_RE, (match, numStr) => {
    const val = parseChineseSmallNumber(numStr)
    return val === null ? match : String(val)
  })
}

function parseCapturedHashValue(token) {
  const s = String(token || '').trim().toLowerCase()
  if (!s) return Number.NaN
  if (s === 'a' || s === 'an') return 1
  return Number(s)
}

export function normalizeMechanicText(text) {
  const nfkc = String(text || '').normalize('NFKC')
  const simplified = toSimplifiedMechanicText(nfkc)
  return simplified.replace(STRIP_NOISE_RE, '').toLowerCase()
}

function normalizeLineForTemplate(text) {
  const nfkc = String(text || '').normalize('NFKC')
  const simplified = normalizeChineseQuantifierNumbers(toSimplifiedMechanicText(nfkc)).toLowerCase()
  return simplified.replace(NON_DECIMAL_DOT_RE, '').replace(TEMPLATE_NOISE_RE, '')
}

function normalizeTemplatePreservingHash(text) {
  const raw = String(text || '').normalize('NFKC')
  const collapsedRange = raw.replace(PARENTHESIZED_RANGE_RE, '#')
  const simplified = toSimplifiedMechanicText(collapsedRange).toLowerCase()
  return simplified.replace(NON_DECIMAL_DOT_RE, '').replace(TEMPLATE_NOISE_RE, '')
}

function extractCjkOnly(text) {
  const simplified = normalizeChineseQuantifierNumbers(
    toSimplifiedMechanicText(String(text || '').normalize('NFKC'))
  )
  const parts = simplified.match(CJK_ONLY_RE)
  return parts ? parts.join('') : ''
}

function extractEnWords(text) {
  const lowered = String(text || '').normalize('NFKC').toLowerCase()
  return lowered.match(EN_WORD_RE) || []
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function segmentToRegexSource(seg) {
  const escaped = escapeRegExp(seg)
  if (EN_PLURAL_NOUN_RE.test(seg)) {
    return `${escaped.slice(0, -1)}s?`
  }
  if (EN_SINGULAR_VERB_RE.test(seg)) {
    return `${escaped}s?`
  }
  return escaped
}

function compileHashTemplateRegex(rawTemplate) {
  const rawNfkc = String(rawTemplate || '').normalize('NFKC').replace(PARENTHESIZED_RANGE_RE, '#')
  const norm = normalizeTemplatePreservingHash(rawNfkc)
  if (!norm || !norm.includes('#')) return null
  const segments = norm.split('#')
  const nonEmptyChars = segments.join('')
  if (!nonEmptyChars) return null
  const isEnglishCountTemplate = (
    ASCII_LETTER_RE.test(norm)
    && !/#\s*[%％]/.test(rawNfkc)
    && !/\+\s*#/.test(rawNfkc)
  )
  const placeholder = isEnglishCountTemplate
    ? '(?<!\\d)(\\d+(?:\\.\\d+)?|an?)(?!\\d)'
    : '(?<!\\d)(\\d+(?:\\.\\d+)?)(?!\\d)'
  const source = segments
    .map(segmentToRegexSource)
    .join(placeholder)
  return {
    normTemplate: norm,
    regex: new RegExp(source)
  }
}

function compileExactPatternRegex(rawPattern) {
  const norm = normalizeLineForTemplate(rawPattern)
  if (!norm) return null
  return {
    normPattern: norm,
    regex: new RegExp(segmentToRegexSource(norm))
  }
}

function extractHashAnchorContext(rawTemplate) {
  const norm = normalizeTemplatePreservingHash(rawTemplate)
  const idx = norm.indexOf('#')
  if (idx < 0) return { before: '', after: '' }
  const before = norm.slice(0, idx)
  const after = norm.slice(idx + 1)
  return {
    before: before.slice(-4),
    after: after.slice(0, 4)
  }
}

function stripExampleNumbers(text) {
  return String(text || '').replace(VARIABLE_NUMBER_RANGE_RE, ' ').trim()
}

function isSufficientForExactCrossLang(normText) {
  if (!normText) return false
  if (CJK_CHAR_RE.test(normText)) return normText.length >= 2
  return normText.length >= 4
}

function isSufficientForSubstringCrossLang(normText) {
  if (!normText) return false
  if (CJK_CHAR_RE.test(normText)) return normText.length >= 3
  return normText.length >= 6
}

function lcsLength(a, b) {
  const m = a.length
  const n = b.length
  if (!m || !n) return 0
  let prev = new Uint16Array(n + 1)
  let curr = new Uint16Array(n + 1)
  for (let i = 1; i <= m; i += 1) {
    const chA = a.charCodeAt(i - 1)
    for (let j = 1; j <= n; j += 1) {
      if (chA === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1] + 1
      } else {
        curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1]
      }
    }
    const tmp = prev
    prev = curr
    curr = tmp
    curr.fill(0)
  }
  return prev[n]
}

function longestCommonSubstringLength(a, b) {
  const m = a.length
  const n = b.length
  if (!m || !n) return 0
  let prev = new Uint16Array(n + 1)
  let curr = new Uint16Array(n + 1)
  let best = 0
  for (let i = 1; i <= m; i += 1) {
    const chA = a.charCodeAt(i - 1)
    for (let j = 1; j <= n; j += 1) {
      if (chA === b.charCodeAt(j - 1)) {
        const val = prev[j - 1] + 1
        curr[j] = val
        if (val > best) best = val
      } else {
        curr[j] = 0
      }
    }
    const tmp = prev
    prev = curr
    curr = tmp
    curr.fill(0)
  }
  return best
}

function levenshteinDistance(a, b) {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 2) return 3
  let prev = new Uint16Array(n + 1)
  let curr = new Uint16Array(n + 1)
  for (let j = 0; j <= n; j += 1) prev[j] = j
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i
    for (let j = 1; j <= n; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }
  return prev[n]
}

function isOrderedSubsequence(shortStr, longStr) {
  let i = 0
  for (let j = 0; j < longStr.length && i < shortStr.length; j += 1) {
    if (shortStr.charCodeAt(i) === longStr.charCodeAt(j)) i += 1
  }
  return i === shortStr.length
}

function enWordMatchWeight(templateWord, lineWord) {
  if (templateWord === lineWord) return 1.0
  if (templateWord.length >= 4 && lineWord.length >= 4) {
    const tStem = templateWord.endsWith('s') ? templateWord.slice(0, -1) : templateWord
    const lStem = lineWord.endsWith('s') ? lineWord.slice(0, -1) : lineWord
    if (tStem === lStem) return 1.0
  }
  if (templateWord.length >= 5 && lineWord.length >= 4 && levenshteinDistance(templateWord, lineWord) <= 1) {
    return 0.85
  }
  if (templateWord.length === 4 && lineWord.length === 3 && isOrderedSubsequence(lineWord, templateWord)) {
    return 0.85
  }
  return 0.0
}

function enWordLcsMetrics(tWords, lWords) {
  const m = tWords.length
  const n = lWords.length
  if (!m || !n) return { matchedWeight: 0, matchedCount: 0 }
  const dpW = Array.from({ length: m + 1 }, () => new Float64Array(n + 1))
  const dpC = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const w = enWordMatchWeight(tWords[i - 1], lWords[j - 1])
      let bestW = dpW[i - 1][j]
      let bestC = dpC[i - 1][j]
      if (dpW[i][j - 1] > bestW || (dpW[i][j - 1] === bestW && dpC[i][j - 1] > bestC)) {
        bestW = dpW[i][j - 1]
        bestC = dpC[i][j - 1]
      }
      if (w > 0) {
        const candW = dpW[i - 1][j - 1] + w
        const candC = dpC[i - 1][j - 1] + 1
        if (candW > bestW || (candW === bestW && candC > bestC)) {
          bestW = candW
          bestC = candC
        }
      }
      dpW[i][j] = bestW
      dpC[i][j] = bestC
    }
  }
  return { matchedWeight: dpW[m][n], matchedCount: dpC[m][n] }
}

// 构建跨语言语义等价、# 模板编译与遮挡容错索引（零运行期 I/O，基于单一 JSON 真源）
const CROSS_LANG_INDEX = (() => {
  const exactMap = new Map()
  const hashExactMap = new Map()
  const records = []

  const addToBucket = (map, key, record) => {
    if (!key) return
    let bucket = map.get(key)
    if (!bucket) {
      bucket = []
      map.set(key, bucket)
    }
    if (!bucket.includes(record)) bucket.push(record)
  }

  const addExact = (normKey, record) => {
    if (!isSufficientForExactCrossLang(normKey)) return
    addToBucket(exactMap, normKey, record)
  }

  for (const entry of CATALOG_ENTRIES) {
    const patternCn = String(entry.patternCn || entry.keywordCn || '').trim()
    const patternTw = String(entry.patternTw || patternCn).trim()
    const patternEn = String(entry.patternEn || entry.keywordEn || '').trim()

    const matchTargetSet = new Set()
    const pushTarget = (raw, minCjkLen = 2) => {
      const norm = normalizeMechanicText(raw)
      if (!isSufficientForExactCrossLang(norm)) return
      if (CJK_CHAR_RE.test(norm) && norm.length < minCjkLen) return
      matchTargetSet.add(norm)
    }
    pushTarget(entry.keywordCn, 2)
    pushTarget(entry.keywordEn, 2)
    if (!entry.hasValue) {
      pushTarget(patternCn, 2)
      pushTarget(patternEn, 2)
    }
    for (const variant of entry.matchKeywordsCn || []) {
      pushTarget(variant, 3)
    }
    for (const variant of entry.matchKeywordsEn || []) {
      pushTarget(variant, 2)
    }

    const searchSurfaceSet = new Set()
    for (const raw of [
      patternCn.replace(/#/g, ''),
      patternTw.replace(/#/g, ''),
      patternEn.replace(/#/g, ''),
      entry.keywordCn,
      entry.keywordTw,
      entry.keywordEn,
      entry.titleCn,
      entry.titleTw,
      entry.titleEn,
      ...(entry.matchKeywordsCn || []),
      ...(entry.matchKeywordsEn || [])
    ]) {
      const norm = normalizeMechanicText(raw)
      if (isSufficientForExactCrossLang(norm)) searchSurfaceSet.add(norm)
    }

    const compiledRegexes = []
    if (entry.hasValue) {
      const cnRx = compileHashTemplateRegex(patternCn)
      const enRx = compileHashTemplateRegex(patternEn)
      if (cnRx) compiledRegexes.push(cnRx)
      if (enRx) compiledRegexes.push(enRx)
    }

    const exactPatternRegexes = []
    if (!entry.hasValue) {
      const cnExact = compileExactPatternRegex(patternCn)
      const enExact = compileExactPatternRegex(patternEn)
      if (cnExact) exactPatternRegexes.push(cnExact)
      if (enExact) exactPatternRegexes.push(enExact)
    }

    const distinctiveCn = (entry.distinctiveTokensCn || [])
      .map(extractCjkOnly)
      .filter(Boolean)
    const distinctiveEn = (entry.distinctiveTokensEn || [])
      .map(extractEnWords)
      .filter(words => words.length > 0)

    const record = {
      id: entry.id,
      category: entry.category || '',
      hasValue: Boolean(entry.hasValue),
      priority: Number(entry.priority) || 0,
      entry,
      patternCn,
      patternTw,
      patternEn,
      compiledRegexes,
      exactPatternRegexes,
      cjkSkeleton: extractCjkOnly(patternCn),
      enWords: extractEnWords(patternEn),
      distinctiveCn,
      distinctiveEn,
      hashAnchorCn: extractHashAnchorContext(patternCn),
      hashAnchorEn: extractHashAnchorContext(patternEn),
      searchSurfaces: [...searchSurfaceSet],
      matchTargets: [...matchTargetSet]
    }
    records.push(record)

    for (const patRaw of [patternCn, patternTw, patternEn]) {
      const hKey = normalizeTemplatePreservingHash(patRaw)
      if (hKey && hKey.includes('#')) addToBucket(hashExactMap, hKey, record)
    }
    for (const key of searchSurfaceSet) addExact(key, record)
    const exCn = normalizeMechanicText(stripExampleNumbers(entry.exampleCn))
    const exEn = normalizeMechanicText(stripExampleNumbers(entry.exampleEn))
    if (exCn) addExact(exCn, record)
    if (exEn) addExact(exEn, record)
  }

  return { exactMap, hashExactMap, records }
})()

export function resolveCatalogEntriesForMechanicKeyword(keyword) {
  const raw = String(keyword || '').trim()
  if (!raw) return []
  const hashKey = normalizeTemplatePreservingHash(raw)
  const plainKey = normalizeMechanicText(raw.replace(PARENTHESIZED_RANGE_RE, '').replace(/#/g, ''))
  if (!isSufficientForExactCrossLang(plainKey)) return []

  if (hashKey.includes('#')) {
    const hashHits = CROSS_LANG_INDEX.hashExactMap.get(hashKey)
    if (hashHits && hashHits.length > 0 && hashHits.length <= 2) {
      return hashHits
    }
  }

  const exactHits = CROSS_LANG_INDEX.exactMap.get(plainKey)
  if (exactHits && exactHits.length > 0 && exactHits.length <= 2) {
    return exactHits
  }

  if (isSufficientForSubstringCrossLang(plainKey)) {
    const matchedRecords = []
    for (const rec of CROSS_LANG_INDEX.records) {
      const hit = rec.searchSurfaces.some(surface => (
        surface.includes(plainKey)
        || (isSufficientForSubstringCrossLang(surface) && plainKey.includes(surface))
      ))
      if (hit) {
        matchedRecords.push(rec)
        if (matchedRecords.length > 1) break
      }
    }
    if (matchedRecords.length === 1) {
      return matchedRecords
    }
  }

  // 兜底：若输入为带实际数值/中文量词/英文单数冠词的完整词条句（如「3 阶神圣动物掉落一个额外丝线」），反查精确 # 模板
  const normLine = normalizeLineForTemplate(raw)
  if (normLine) {
    const regexHits = []
    for (const rec of CROSS_LANG_INDEX.records) {
      if (rec.hasValue && rec.compiledRegexes.some(item => item.regex.test(normLine))) {
        regexHits.push(rec)
        if (regexHits.length > 1) break
      }
    }
    if (regexHits.length === 1) {
      return regexHits
    }
  }

  return []
}

/**
 * 将一条规则关键词扩展为跨语言等效归一化关键词列表（中/繁/英双向等效）。
 * 约束：
 * - 单字/过短词（中文 < 2 字或英文 < 4 字母）严禁扩展，防止误命中无关词条；
 * - 优先精确命中词库条目；其次仅在唯一无歧义匹配单一词库条目时扩展；
 * - 未命中词库或存在多条歧义时，安全兜底为仅字面归一化关键词。
 */
export function resolveMechanicEquivalentKeywords(keyword) {
  const raw = String(keyword || '').trim()
  const normKw = normalizeMechanicText(raw.replace(PARENTHESIZED_RANGE_RE, '').replace(/#/g, ''))
  if (!normKw) return []
  if (!isSufficientForExactCrossLang(normKw)) {
    return [normKw]
  }
  const records = resolveCatalogEntriesForMechanicKeyword(raw)
  if (records.length > 0) {
    const out = new Set([normKw])
    for (const rec of records) {
      for (const target of rec.matchTargets) out.add(target)
    }
    return [...out]
  }
  return [normKw]
}

/**
 * 将唯一命中词库的规则关键词本地化为当前生效语言（zh-CN / zh-TW / en）的标准模板；
 * 未命中词库或存在多条歧义的用户自定义词条原样保留。
 */
export function localizeMechanicRuleKeyword(keyword, languageOrServerOrOptions = 'cn') {
  const raw = String(keyword || '').trim()
  if (!raw) return ''
  const language = resolvePresetLanguage(languageOrServerOrOptions)
  const records = resolveCatalogEntriesForMechanicKeyword(raw)
  if (records.length !== 1) return raw
  return pickLocalizedPresetPattern(records[0].id, language, raw)
}

/**
 * 将单个玩法洗词预设内的已知词库词条（及未改名的内置通用预设名/组合名）本地化为当前生效语言。
 * 用户自建或手动输入的非词库关键词与自定义命名 100% 原样保留。
 */
export function localizeMechanicPresetForLanguage(preset, languageOrServerOrOptions = 'cn') {
  if (!preset || typeof preset !== 'object') return preset
  const language = resolvePresetLanguage(languageOrServerOrOptions)
  const nextName = (
    preset.id === UNIVERSAL_MECHANIC_PRESET_ID
    && UNIVERSAL_PRESET_NAME_SET.has(String(preset.name || '').trim())
  )
    ? pickLocalizedLabel(UNIVERSAL_PRESET_NAMES, language)
    : preset.name

  const rawGroups = Array.isArray(preset.targetGroups)
    ? preset.targetGroups
    : extractPresetTargetGroups(preset)
  const targetGroups = rawGroups.map(group => {
    const groupNameTable = preset.id === UNIVERSAL_MECHANIC_PRESET_ID
      ? UNIVERSAL_GROUP_NAMES[group?.id]
      : null
    const nextGroupName = (
      groupNameTable
      && Object.values(groupNameTable).includes(String(group?.name || '').trim())
    )
      ? pickLocalizedLabel(groupNameTable, language)
      : group?.name
    const rules = (Array.isArray(group?.rules) ? group.rules : []).map(rule => ({
      ...rule,
      keyword: localizeMechanicRuleKeyword(rule?.keyword, language)
    }))
    return {
      ...group,
      name: nextGroupName,
      rules
    }
  })

  const blacklist = (Array.isArray(preset.blacklist) ? preset.blacklist : []).map(item => ({
    ...item,
    keyword: localizeMechanicRuleKeyword(item?.keyword, language)
  }))

  return {
    ...preset,
    name: nextName,
    targetGroups,
    blacklist
  }
}

export function localizeMechanicPresetsForLanguage(presets = [], languageOrServerOrOptions = 'cn') {
  const language = resolvePresetLanguage(languageOrServerOrOptions)
  if (!Array.isArray(presets)) return []
  return presets.map(preset => localizeMechanicPresetForLanguage(preset, language))
}

function canonicalMechanicKeywordKey(keyword) {
  const raw = String(keyword || '').trim()
  if (!raw) return ''
  const records = resolveCatalogEntriesForMechanicKeyword(raw)
  if (records.length === 1) return `entry:${records[0].id}`
  return `text:${normalizeMechanicText(raw.replace(PARENTHESIZED_RANGE_RE, '').replace(/#/g, ''))}`
}

function stableMechanicStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableMechanicStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableMechanicStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * 构建跨语言等价语义签名（将已知词库词条归一为 entry:<id>，忽略方案/组合/规则 ID 与名称），
 * 用于双服合并去重与旧版未改动内置预设精准识别。
 */
export function buildMechanicPresetSemanticSignature(preset) {
  const normalized = normalizeMechanicPreset(preset || {})
  return stableMechanicStringify({
    strategy: normalized.strategy,
    smartAugment: normalized.smartAugment,
    applyRegalOnMatch: normalized.applyRegalOnMatch,
    applyVaalOnMatch: normalized.applyVaalOnMatch,
    autoTriggerOnMatch: normalized.autoTriggerOnMatch,
    targetGroups: normalized.targetGroups.map(group => ({
      enabled: group.enabled,
      matchMode: group.matchMode,
      minMatches: group.matchMode === 'at_least' ? group.minMatches : 1,
      rules: group.rules.map(rule => ({
        enabled: rule.enabled,
        key: canonicalMechanicKeywordKey(rule.keyword),
        operator: rule.operator,
        value: rule.operator === 'none' ? 0 : rule.value
      }))
    })),
    blacklist: normalized.blacklist.map(item => ({
      enabled: item.enabled,
      key: canonicalMechanicKeywordKey(item.keyword)
    }))
  })
}

const LEGACY_BUILTIN_PRESET_SPECS = Object.freeze([
  {
    id: 'preset-harvest-roots',
    names: new Set(['庄园根须（高生成率/规模稀有度）', '莊園根鬚（高生成率/規模稀有度）']),
    preset: {
      id: 'preset-harvest-roots',
      name: '庄园根须（高生成率/规模稀有度）',
      strategy: 'chaos',
      smartAugment: true,
      applyRegalOnMatch: false,
      applyVaalOnMatch: false,
      autoTriggerOnMatch: false,
      targetGroups: [
        {
          id: 'group-harvest-high-spawn',
          name: '高生成率单核',
          enabled: true,
          matchMode: 'all',
          minMatches: 1,
          rules: [{ id: 'rule-harvest-spawn', enabled: true, keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }]
        },
        {
          id: 'group-harvest-pack-rarity',
          name: '规模 + 稀有度双高',
          enabled: true,
          matchMode: 'all',
          minMatches: 2,
          rules: [
            { id: 'rule-harvest-pack', enabled: true, keyword: '神圣动物怪物群规模提高 #%', operator: '>=', value: 35 },
            { id: 'rule-harvest-rarity', enabled: true, keyword: '神圣动物的物品稀有度提高 #%', operator: '>=', value: 110 }
          ]
        }
      ],
      blacklist: []
    }
  },
  {
    id: 'preset-strongbox',
    names: new Set(['通用保险箱（额外物品/高数量）', '通用保險箱（額外物品/高數量）']),
    preset: {
      id: 'preset-strongbox',
      name: '通用保险箱（额外物品/高数量）',
      strategy: 'scour_alch',
      smartAugment: true,
      applyRegalOnMatch: false,
      applyVaalOnMatch: false,
      autoTriggerOnMatch: false,
      targetGroups: [
        {
          id: 'group-box-extra',
          name: '高额外物品',
          enabled: true,
          matchMode: 'all',
          minMatches: 1,
          rules: [{ id: 'rule-box-extra-items', enabled: true, keyword: '内含 # 个额外物品', operator: '>=', value: 5 }]
        },
        {
          id: 'group-box-quant-currency',
          name: '高数量或通货命运卡',
          enabled: true,
          matchMode: 'any',
          minMatches: 1,
          rules: [
            { id: 'rule-box-quant', enabled: true, keyword: '内含物品的数量提高 #%', operator: '>=', value: 50 },
            { id: 'rule-box-currency', enabled: true, keyword: '内含可以兑换通货的命运卡', operator: 'none', value: 0 }
          ]
        }
      ],
      blacklist: [
        { id: 'ban-detonate-dead', enabled: true, keyword: '引爆附近的灵柩' },
        { id: 'ban-freeze', enabled: true, keyword: '开启后将你冰冻' }
      ]
    }
  },
  {
    id: 'preset-strongbox-currency-diviner',
    names: new Set(['通货/命运卡保险箱（复制+额外物品）', '通貨/命運卡保險箱（複制+額外物品）']),
    preset: {
      id: 'preset-strongbox-currency-diviner',
      name: '通货/命运卡保险箱（复制+额外物品）',
      strategy: 'scour_alch',
      smartAugment: true,
      applyRegalOnMatch: false,
      applyVaalOnMatch: false,
      autoTriggerOnMatch: false,
      targetGroups: [
        {
          id: 'group-diviner-extra-quant',
          name: '额外物品 + 高数量',
          enabled: true,
          matchMode: 'all',
          minMatches: 2,
          rules: [
            { id: 'rule-diviner-extra-items', enabled: true, keyword: '内含 # 个额外物品', operator: '>=', value: 4 },
            { id: 'rule-diviner-quantity', enabled: true, keyword: '内含物品的数量提高 #%', operator: '>=', value: 45 }
          ]
        },
        {
          id: 'group-diviner-cards',
          name: '通货或传奇命运卡',
          enabled: true,
          matchMode: 'any',
          minMatches: 1,
          rules: [
            { id: 'rule-diviner-currency-card', enabled: true, keyword: '内含可以兑换通货的命运卡', operator: 'none', value: 0 },
            { id: 'rule-diviner-unique-card', enabled: true, keyword: '内含可以兑换传奇物品的命运卡', operator: 'none', value: 0 }
          ]
        }
      ],
      blacklist: [
        { id: 'ban-diviner-detonate-dead', enabled: true, keyword: '引爆附近的灵柩' },
        { id: 'ban-diviner-freeze', enabled: true, keyword: '开启后将你冰冻' }
      ]
    }
  }
])

let cachedLegacyBuiltinSignatures = null

function getLegacyBuiltinSignatures() {
  if (!cachedLegacyBuiltinSignatures) {
    cachedLegacyBuiltinSignatures = new Map(
      LEGACY_BUILTIN_PRESET_SPECS.map(spec => [
        spec.id,
        {
          names: spec.names,
          signature: buildMechanicPresetSemanticSignature(spec.preset)
        }
      ])
    )
  }
  return cachedLegacyBuiltinSignatures
}

/**
 * 判定一条预设是否为「完全未被用户改动过的旧版 3 套内置预设」（兼容中/繁/英三语文本）。
 * 只要用户改过名称、策略、阈值、规则或黑名单，均返回 false 以 100% 保护用户定制。
 */
export function isUntouchedLegacyBuiltinMechanicPreset(preset) {
  if (!preset || typeof preset !== 'object') return false
  const id = String(preset.id || '').trim()
  const entry = getLegacyBuiltinSignatures().get(id)
  if (!entry) return false
  const name = String(preset.name || '').trim()
  if (name && !entry.names.has(name)) return false
  return buildMechanicPresetSemanticSignature(preset) === entry.signature
}

/**
 * 将一份玩法预设列表中的「未改动旧版 3 套内置预设」平滑替换为新版 1 套通用预设，
 * 同时 100% 保留任何用户自建或改过的预设。
 */
export function upgradeLegacyBuiltinMechanicPresets(presets = [], languageOrServerOrOptions = 'cn') {
  const list = Array.isArray(presets) ? presets.filter(item => item && typeof item === 'object') : []
  const language = resolvePresetLanguage(languageOrServerOrOptions)
  const kept = []
  const replacedIds = new Set()

  for (const preset of list) {
    if (isUntouchedLegacyBuiltinMechanicPreset(preset)) {
      replacedIds.add(String(preset.id || '').trim())
      continue
    }
    kept.push(normalizeMechanicPreset(preset, kept.length))
  }

  if (replacedIds.size === 0) {
    return {
      changed: false,
      presets: kept,
      replacedIds
    }
  }

  const universalPreset = createDefaultMechanicRollerPresets(language)[0]
  const universalSig = buildMechanicPresetSemanticSignature(universalPreset)
  const hasUniversal = kept.some(item => (
    item.id === UNIVERSAL_MECHANIC_PRESET_ID
    || buildMechanicPresetSemanticSignature(item) === universalSig
  ))
  const nextPresets = hasUniversal ? kept : [universalPreset, ...kept]

  return {
    changed: true,
    presets: nextPresets,
    replacedIds
  }
}

export function extractNumericValues(text) {
  const raw = normalizeChineseQuantifierNumbers(toSimplifiedMechanicText(String(text || '').normalize('NFKC')))
  if (!raw) return []
  const hasTier = TIER_NUMBER_RE.test(raw)
  TIER_NUMBER_RE.lastIndex = 0
  const withoutTier = raw.replace(TIER_NUMBER_RE, ' ')
  const maskedMatches = withoutTier.match(NUMBER_RE)
  if (maskedMatches && maskedMatches.length > 0) {
    const values = maskedMatches.map(Number).filter(Number.isFinite)
    if (values.length > 0) return values
  }
  if (EN_SINGULAR_ARTICLE_RE.test(withoutTier)) {
    return [1]
  }
  // 当行内只剩固定阶数数字（如 "3 阶" / "Tier 3"）而真实数值被遮挡缺失时，严禁把阶数当成词缀数值！
  if (hasTier) return []
  const matches = raw.match(NUMBER_RE)
  if (!matches) return []
  return matches.map(Number).filter(Number.isFinite)
}

function extractAnchoredNumericValues(line, anchor = null) {
  const raw = normalizeChineseQuantifierNumbers(toSimplifiedMechanicText(String(line || '').normalize('NFKC')))
  if (!raw) return []
  const hasTier = TIER_NUMBER_RE.test(raw)
  TIER_NUMBER_RE.lastIndex = 0
  const withoutTier = raw.replace(TIER_NUMBER_RE, ' ')
  const normLine = normalizeLineForTemplate(withoutTier)
  const found = []
  const numRe = /\d+(?:\.\d+)?/g
  let m
  while ((m = numRe.exec(normLine)) !== null) {
    const val = Number(m[0])
    if (Number.isFinite(val)) {
      found.push({ val, start: m.index, end: m.index + m[0].length })
    }
  }
  if (!found.length) {
    if (EN_SINGULAR_ARTICLE_RE.test(withoutTier)) return [1]
    return hasTier ? [] : extractNumericValues(raw)
  }
  if (found.length === 1 || !anchor || (!anchor.before && !anchor.after)) {
    return found.map(item => item.val)
  }
  let best = found[0]
  let bestScore = -1
  for (const item of found) {
    const leftCtx = normLine.slice(Math.max(0, item.start - 6), item.start)
    const rightCtx = normLine.slice(item.end, Math.min(normLine.length, item.end + 6))
    let score = 0
    if (anchor.before) score += lcsLength(anchor.before, leftCtx) * 2 + (leftCtx.endsWith(anchor.before.slice(-2)) ? 3 : 0)
    if (anchor.after) score += lcsLength(anchor.after, rightCtx) * 2 + (rightCtx.startsWith(anchor.after.slice(0, 2)) ? 3 : 0)
    if (score > bestScore) {
      bestScore = score
      best = item
    }
  }
  return bestScore > 0 ? [best.val] : found.map(item => item.val)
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

function rawChineseSimilarity(templateCjk, lineCjk) {
  if (!templateCjk || !lineCjk) return { score: 0, lcs: 0, covT: 0, precL: 0, maxRun: 0 }
  const lcs = lcsLength(templateCjk, lineCjk)
  const maxRun = longestCommonSubstringLength(templateCjk, lineCjk)
  const covT = lcs / templateCjk.length
  const precL = lcs / lineCjk.length
  const score = 0.50 * covT + 0.35 * precL + 0.15 * (maxRun / templateCjk.length)
  return { score, lcs, covT, precL, maxRun }
}

function scoreChineseCatalogRecord(record, lineCjk, { allowWrappedHalf = true } = {}) {
  const T = record.cjkSkeleton
  if (!T || !lineCjk || T.length <= 3) return null
  if (lineCjk.length > T.length + 4) return null

  const sim = rawChineseSimilarity(T, lineCjk)
  const { lcs, covT, precL, maxRun } = sim

  let passedCoverage = false
  let usedWrappedHalf = false
  if (T.length <= 5) {
    passedCoverage = (
      lcs >= T.length - 1
      && maxRun >= 2
      && precL >= 0.70
      && Math.abs(lineCjk.length - T.length) <= 2
    )
  } else {
    const standardPass = lcs >= 4 && covT >= 0.55 && maxRun >= 3 && precL >= 0.65
    // 超长折行词缀（>= 18 字，如荒林鬼灵/复活猛攻）若单行残段保留 >= 7 字完整连续锚段且高纯度命中独特词，也允许命中
    const wrappedHalfPass = allowWrappedHalf && !standardPass && T.length >= 18 && maxRun >= 7 && precL >= 0.85
    passedCoverage = standardPass || wrappedHalfPass
    usedWrappedHalf = wrappedHalfPass
  }
  if (!passedCoverage) return null

  let exactDistinctive = false
  let fuzzyDistinctive = false
  for (const tok of record.distinctiveCn) {
    if (lineCjk.includes(tok)) {
      exactDistinctive = true
      break
    }
    if (tok.length >= 3 && covT >= 0.75) {
      const tokLcs = lcsLength(tok, lineCjk)
      if (tokLcs >= tok.length - 1 && tokLcs >= 2) {
        fuzzyDistinctive = true
      }
    }
  }
  if (!exactDistinctive && !fuzzyDistinctive) return null
  if (usedWrappedHalf && !exactDistinctive) return null

  const effectiveScore = usedWrappedHalf
    ? Math.max(sim.score, 0.55 * precL + 0.30 * (maxRun / lineCjk.length) + 0.15 * covT)
    : sim.score

  return {
    ...sim,
    score: effectiveScore,
    exactDistinctive,
    usedWrappedHalf
  }
}

function rawEnglishSimilarity(tWords, lWords) {
  if (!tWords.length || !lWords.length) return { score: 0, matchedWeight: 0, matchedCount: 0, covT: 0, precL: 0 }
  const { matchedWeight, matchedCount } = enWordLcsMetrics(tWords, lWords)
  const covT = matchedWeight / tWords.length
  const precL = matchedWeight / lWords.length
  const score = 0.55 * covT + 0.45 * precL
  return { score, matchedWeight, matchedCount, covT, precL }
}

function scoreEnglishCatalogRecord(record, lineWords) {
  const T = record.enWords
  if (!T.length || !lineWords.length || T.length <= 1) return null
  if (lineWords.length > T.length + 3) return null

  const sim = rawEnglishSimilarity(T, lineWords)
  const { matchedCount, covT, precL } = sim

  let distinctiveMatched = false
  for (const dtWords of record.distinctiveEn) {
    const ok = dtWords.every(dw => lineWords.some(lw => {
      const w = enWordMatchWeight(dw, lw)
      if (dtWords.length === 1 && dw.length <= 4) return w >= 1.0
      return w >= 0.85
    }))
    if (ok) {
      distinctiveMatched = true
      break
    }
  }
  if (!distinctiveMatched) return null

  if (T.length === 2) {
    const bothHit = matchedCount === 2 && covT >= 0.85
    const singleLongDistinctive = matchedCount === 1 && lineWords.length === 1 && lineWords[0].length >= 6 && precL >= 0.85
    if (!bothHit && !singleLongDistinctive) return null
  } else {
    if (matchedCount < 2 || covT < 0.50 || precL < 0.60) return null
  }

  return sim
}

function passesGlobalDisambiguation(candidateRec, candidateScore, allowedIds, lineCjk, lineWords, isChinese) {
  for (const other of CROSS_LANG_INDEX.records) {
    if (allowedIds.has(other.id)) continue
    const otherSim = isChinese
      ? rawChineseSimilarity(other.cjkSkeleton, lineCjk)
      : rawEnglishSimilarity(other.enWords, lineWords)
    if (otherSim.score >= candidateScore - 0.08) {
      return false
    }
  }
  return true
}

function matchCustomRuleFuzzy(rawKeyword, line) {
  const hasHash = rawKeyword.includes('#') || PARENTHESIZED_RANGE_RE.test(rawKeyword)
  PARENTHESIZED_RANGE_RE.lastIndex = 0
  const skeletonRaw = rawKeyword.replace(PARENTHESIZED_RANGE_RE, '').replace(/#/g, '')
  const cjkT = extractCjkOnly(skeletonRaw)
  const lineCjk = extractCjkOnly(line)

  if (cjkT.length >= 5 && lineCjk.length >= 4) {
    const maxMissing = cjkT.length >= 8 ? 2 : 1
    if (hasHash) {
      if (lineCjk.length <= cjkT.length + 4) {
        const lcs = lcsLength(cjkT, lineCjk)
        const maxRun = longestCommonSubstringLength(cjkT, lineCjk)
        const minLcs = Math.max(4, Math.ceil(cjkT.length * 0.65))
        if (lcs >= minLcs && maxRun >= 3 && (lcs / lineCjk.length) >= 0.65) {
          return { matched: true, lcs }
        }
      }
    } else {
      // 无 # 长短语（>=5 字）：支持滑窗内 1~2 字局部遮挡容错
      const winLen = Math.min(lineCjk.length, cjkT.length + 2)
      let bestLcs = 0
      let bestRun = 0
      for (let start = 0; start <= lineCjk.length - winLen; start += 1) {
        const slice = lineCjk.slice(start, start + winLen)
        const lcs = lcsLength(cjkT, slice)
        if (lcs > bestLcs) {
          bestLcs = lcs
          bestRun = longestCommonSubstringLength(cjkT, slice)
        }
      }
      if (bestLcs >= cjkT.length - maxMissing && bestLcs >= 4 && bestRun >= 3) {
        return { matched: true, lcs: bestLcs }
      }
    }
  }

  const enT = extractEnWords(skeletonRaw)
  const enLetters = enT.join('').length
  const lineWords = extractEnWords(line)
  if (enLetters >= 8 && enT.length >= 2 && lineWords.length >= 2) {
    const sim = rawEnglishSimilarity(enT, lineWords)
    if (sim.matchedCount >= 2 && sim.covT >= 0.65 && (!hasHash || sim.precL >= 0.65)) {
      return { matched: true, lcs: sim.matchedCount }
    }
  }

  return { matched: false, lcs: 0 }
}

function lineMatchesAnyCatalogExact(line) {
  const normLine = normalizeLineForTemplate(line)
  if (!normLine) return false
  for (const rec of CROSS_LANG_INDEX.records) {
    if (rec.hasValue) {
      if (rec.compiledRegexes.some(item => item.regex.test(normLine))) return true
    } else {
      if (rec.exactPatternRegexes.some(item => item.regex.test(normLine))) return true
    }
  }
  return false
}

function joinAdjacentLines(lineA, lineB) {
  const a = String(lineA || '').trim()
  const b = String(lineB || '').trim()
  if (!a || !b) return ''
  const needSpace = /[A-Za-z0-9]$/.test(a) || /^[A-Za-z0-9]/.test(b)
  return needSpace ? `${a} ${b}` : `${a}${b}`
}

function buildAdjacentJoinedCandidates(affixLines) {
  const lines = Array.isArray(affixLines) ? affixLines : []
  if (lines.length < 2) return []
  const exactFlags = lines.map(line => lineMatchesAnyCatalogExact(line))
  const numFlags = lines.map(line => extractNumericValues(line).length > 0)
  const pairs = []
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (exactFlags[i] || exactFlags[i + 1]) continue
    if (numFlags[i] && numFlags[i + 1]) continue
    const joined = joinAdjacentLines(lines[i], lines[i + 1])
    if (joined) {
      pairs.push({ joined, lineA: lines[i], lineB: lines[i + 1] })
    }
  }
  return pairs
}

function tryLayer1OnLine(line, {
  catalogRecords,
  rawHasHash,
  customHashRegex,
  plainNormKw,
  checkNum,
  operator,
  threshold
}) {
  const normLine = normalizeLineForTemplate(line)
  if (!normLine) return null

  // 1a. 词库标准 # 模板正则（精准位置捕获数值）或无数值完整句匹配
  for (const rec of catalogRecords) {
    if (rec.hasValue) {
      for (const item of rec.compiledRegexes) {
        const m = item.regex.exec(normLine)
        if (m) {
          const captured = m.slice(1).map(parseCapturedHashValue).filter(Number.isFinite)
          if (!checkNum || compareNumericValues(captured, operator, threshold)) {
            return { matched: true, line, values: captured, matchLayer: 'exact_template', matchedEntryId: rec.id }
          }
        }
      }
    } else {
      for (const item of rec.exactPatternRegexes) {
        if (item.regex.test(normLine)) {
          const vals = extractNumericValues(line)
          if (!checkNum || compareNumericValues(vals, operator, threshold)) {
            return { matched: true, line, values: vals, matchLayer: 'exact_template', matchedEntryId: rec.id }
          }
        }
      }
    }
  }

  // 1b. 非词库自定义 # 模板正则
  if (!catalogRecords.length && customHashRegex) {
    const m = customHashRegex.regex.exec(normLine)
    if (m) {
      const captured = m.slice(1).map(parseCapturedHashValue).filter(Number.isFinite)
      if (!checkNum || compareNumericValues(captured, operator, threshold)) {
        return { matched: true, line, values: captured, matchLayer: 'exact_template', matchedEntryId: '' }
      }
    }
  }

  // 1c. 向后兼容无 # 旧短词 / 跨语言短词精确子串包含（如 "生成率提高" / "个额外丝线" / "additional Currency Items"）
  if (!rawHasHash) {
    const legacyNormLine = normalizeMechanicText(line)
    const legacyTargets = catalogRecords.length > 0
      ? [...new Set([plainNormKw, ...catalogRecords.flatMap(rec => rec.matchTargets)])]
      : [plainNormKw]
    if (legacyNormLine && legacyTargets.some(kw => kw && legacyNormLine.includes(kw))) {
      const vals = extractNumericValues(line)
      if (!checkNum || compareNumericValues(vals, operator, threshold)) {
        return {
          matched: true,
          line,
          values: vals,
          matchLayer: 'exact_substring',
          matchedEntryId: catalogRecords[0]?.id || ''
        }
      }
    }
  }

  return null
}

function tryLayer2OnLine(line, {
  catalogRecords,
  rawKeyword,
  customAnchor,
  checkNum,
  operator,
  threshold,
  requireImprovementOver = null,
  allowWrappedHalf = true
}) {
  const lineCjk = extractCjkOnly(line)
  const lineWords = extractEnWords(line)
  const allowedIds = new Set(catalogRecords.map(rec => rec.id))

  if (catalogRecords.length > 0) {
    let bestHit = null
    for (const rec of catalogRecords) {
      if (lineCjk.length > 0) {
        const scored = scoreChineseCatalogRecord(rec, lineCjk, { allowWrappedHalf })
        if (scored && passesGlobalDisambiguation(rec, scored.score, allowedIds, lineCjk, lineWords, true)) {
          if (requireImprovementOver) {
            const lcsA = lcsLength(rec.cjkSkeleton, extractCjkOnly(requireImprovementOver.lineA))
            const lcsB = lcsLength(rec.cjkSkeleton, extractCjkOnly(requireImprovementOver.lineB))
            if (scored.lcs <= Math.max(lcsA, lcsB)) continue
          }
          const vals = extractAnchoredNumericValues(line, rec.hasValue ? rec.hashAnchorCn : null)
          if (!checkNum || compareNumericValues(vals, operator, threshold)) {
            if (!bestHit || scored.score > bestHit.score) {
              bestHit = { matched: true, line, values: vals, matchLayer: 'fuzzy_occlusion', matchedEntryId: rec.id, score: scored.score }
            }
          }
        }
      }
      if (lineWords.length > 0) {
        const scoredEn = scoreEnglishCatalogRecord(rec, lineWords)
        if (scoredEn && passesGlobalDisambiguation(rec, scoredEn.score, allowedIds, lineCjk, lineWords, false)) {
          if (requireImprovementOver) {
            const mA = enWordLcsMetrics(rec.enWords, extractEnWords(requireImprovementOver.lineA)).matchedCount
            const mB = enWordLcsMetrics(rec.enWords, extractEnWords(requireImprovementOver.lineB)).matchedCount
            if (scoredEn.matchedCount <= Math.max(mA, mB)) continue
          }
          const vals = extractAnchoredNumericValues(line, rec.hasValue ? rec.hashAnchorEn : null)
          if (!checkNum || compareNumericValues(vals, operator, threshold)) {
            if (!bestHit || scoredEn.score > bestHit.score) {
              bestHit = { matched: true, line, values: vals, matchLayer: 'fuzzy_occlusion', matchedEntryId: rec.id, score: scoredEn.score }
            }
          }
        }
      }
    }
    if (bestHit) {
      return {
        matched: true,
        line: bestHit.line,
        values: bestHit.values,
        matchLayer: bestHit.matchLayer,
        matchedEntryId: bestHit.matchedEntryId
      }
    }
    return null
  }

  // 词库外自定义词条容错
  const customHit = matchCustomRuleFuzzy(rawKeyword, line)
  if (customHit.matched) {
    if (requireImprovementOver) {
      const hitA = matchCustomRuleFuzzy(rawKeyword, requireImprovementOver.lineA)
      const hitB = matchCustomRuleFuzzy(rawKeyword, requireImprovementOver.lineB)
      if (customHit.lcs <= Math.max(hitA.lcs, hitB.lcs)) return null
    }
    const vals = extractAnchoredNumericValues(line, customAnchor)
    if (!checkNum || compareNumericValues(vals, operator, threshold)) {
      return { matched: true, line, values: vals, matchLayer: 'fuzzy_custom', matchedEntryId: '' }
    }
  }
  return null
}

/**
 * 尝试将单行（或折行）OCR 文本归类到最匹配的词库条目（供 OCR 回显一键填入复用）。
 */
export function matchCatalogEntryForOcrLine(line) {
  const raw = String(line || '').trim()
  if (!raw) return null
  const normLine = normalizeLineForTemplate(raw)
  const lineCjk = extractCjkOnly(raw)
  const lineWords = extractEnWords(raw)

  // 1. 精确 # 模板或完整句匹配
  for (const rec of CROSS_LANG_INDEX.records) {
    if (rec.hasValue) {
      for (const item of rec.compiledRegexes) {
        const m = item.regex.exec(normLine)
        if (m) {
          const captured = m.slice(1).map(parseCapturedHashValue).filter(Number.isFinite)
          return { entry: rec.entry, values: captured, matchLayer: 'exact_template' }
        }
      }
    } else if (rec.exactPatternRegexes.some(item => item.regex.test(normLine))) {
      return { entry: rec.entry, values: extractNumericValues(raw), matchLayer: 'exact_template' }
    }
  }

  // 2. 血条遮挡容错归类（全局择优且校验唯一胜出）
  let best = null
  for (const rec of CROSS_LANG_INDEX.records) {
    const allowedIds = new Set([rec.id])
    if (lineCjk.length > 0) {
      const scored = scoreChineseCatalogRecord(rec, lineCjk)
      if (scored && passesGlobalDisambiguation(rec, scored.score, allowedIds, lineCjk, lineWords, true)) {
        if (!best || scored.score > best.score || (scored.score === best.score && rec.priority > best.rec.priority)) {
          best = { rec, score: scored.score, anchor: rec.hasValue ? rec.hashAnchorCn : null }
        }
      }
    }
    if (lineWords.length > 0) {
      const scoredEn = scoreEnglishCatalogRecord(rec, lineWords)
      if (scoredEn && passesGlobalDisambiguation(rec, scoredEn.score, allowedIds, lineCjk, lineWords, false)) {
        if (!best || scoredEn.score > best.score || (scoredEn.score === best.score && rec.priority > best.rec.priority)) {
          best = { rec, score: scoredEn.score, anchor: rec.hasValue ? rec.hashAnchorEn : null }
        }
      }
    }
  }
  if (best) {
    return {
      entry: best.rec.entry,
      values: extractAnchoredNumericValues(raw, best.anchor),
      matchLayer: 'fuzzy_occlusion'
    }
  }

  return null
}

export function matchMechanicRule(rule = {}, affixLines = []) {
  const rawKeyword = String(rule?.keyword || '').trim()
  if (!rawKeyword) return { matched: false, line: '', values: [] }

  const plainNormKw = normalizeMechanicText(rawKeyword.replace(PARENTHESIZED_RANGE_RE, '').replace(/#/g, ''))
  if (!plainNormKw) return { matched: false, line: '', values: [] }

  const operator = VALID_OPERATORS.has(rule?.operator) ? rule.operator : 'none'
  const checkNum = operator !== 'none'
  const threshold = Number(rule?.value)
  const rawHasHash = rawKeyword.includes('#') || PARENTHESIZED_RANGE_RE.test(rawKeyword)
  PARENTHESIZED_RANGE_RE.lastIndex = 0

  const catalogRecords = resolveCatalogEntriesForMechanicKeyword(rawKeyword)
  const customHashRegex = !catalogRecords.length && rawHasHash ? compileHashTemplateRegex(rawKeyword) : null
  const customAnchor = !catalogRecords.length && rawHasHash ? extractHashAnchorContext(rawKeyword) : null
  const lines = Array.isArray(affixLines) ? affixLines.filter(l => String(l || '').trim()) : []
  if (!lines.length) return { matched: false, line: '', values: [] }

  const ctx = {
    catalogRecords,
    rawKeyword,
    rawHasHash,
    customHashRegex,
    customAnchor,
    plainNormKw,
    checkNum,
    operator,
    threshold
  }

  // Pass 1: 单行第 1 层精确匹配（# 模板 / 完整句 / 兼容旧短词）
  for (const line of lines) {
    const hit = tryLayer1OnLine(line, ctx)
    if (hit) return hit
  }

  const joinedPairs = buildAdjacentJoinedCandidates(lines)

  // Pass 2: 相邻 2 行折行拼接第 1 层精确匹配
  for (const pair of joinedPairs) {
    const hit = tryLayer1OnLine(pair.joined, { ...ctx, rawHasHash: true })
    if (hit) return hit
  }

  // Pass 3: 单行第 2 层血条遮挡容错匹配（优先完整覆盖）
  for (const line of lines) {
    const hit = tryLayer2OnLine(line, { ...ctx, allowWrappedHalf: false })
    if (hit) return hit
  }

  // Pass 4: 相邻 2 行折行拼接第 2 层血条遮挡容错匹配
  for (const pair of joinedPairs) {
    const hit = tryLayer2OnLine(pair.joined, { ...ctx, requireImprovementOver: pair, allowWrappedHalf: false })
    if (hit) return hit
  }

  // Pass 5: 超长折行词缀（>=18字）仅剩半行存活时的单行残段兜底
  for (const line of lines) {
    const hit = tryLayer2OnLine(line, { ...ctx, allowWrappedHalf: true })
    if (hit) return hit
  }

  return { matched: false, line: '', values: [] }
}

export function evaluateMechanicAffixes(affixLines = [], preset = {}, { rarity = 'rare', unidentified = false } = {}) {
  const empty = {
    satisfied: false,
    reason: 'not_matched',
    matchedGroupId: '',
    matchedGroupName: '',
    matchedTargets: [],
    matchedGroups: [],
    matchedBlacklist: []
  }
  if (unidentified) {
    return { ...empty, reason: 'unidentified' }
  }
  if (rarity === 'normal' || !Array.isArray(affixLines) || affixLines.length === 0) {
    return { ...empty, reason: 'no_affixes' }
  }

  // 全局黑名单拥有一票否决权（支持跨语言 & 繁简匹配）
  const blacklist = (preset?.blacklist || []).filter(item => item?.enabled !== false && String(item?.keyword || '').trim())
  const matchedBlacklist = []
  for (const ban of blacklist) {
    const res = matchMechanicRule({ keyword: ban.keyword, operator: 'none' }, affixLines)
    if (res.matched) matchedBlacklist.push({ keyword: ban.keyword, line: res.line })
  }
  if (matchedBlacklist.length) {
    return { ...empty, reason: 'blacklist_hit', matchedBlacklist }
  }

  const rawGroups = Array.isArray(preset?.targetGroups)
    ? preset.targetGroups
    : extractPresetTargetGroups(preset)
  const activeGroups = rawGroups
    .map((group, idx) => ({
      id: String(group?.id || `group-${idx + 1}`),
      name: String(group?.name || '').trim() || `组合 ${idx + 1}`,
      enabled: group?.enabled !== false,
      matchMode: VALID_MATCH_MODES.has(group?.matchMode) ? group.matchMode : 'all',
      minMatches: group?.minMatches ?? 1,
      rules: (Array.isArray(group?.rules) ? group.rules : Array.isArray(group?.targets) ? group.targets : [])
        .filter(rule => rule?.enabled !== false && String(rule?.keyword || '').trim())
    }))
    .filter(group => group.enabled && group.rules.length > 0)

  if (!activeGroups.length) {
    return { ...empty, reason: 'no_target_rules' }
  }

  const matchedGroups = []
  for (const group of activeGroups) {
    const matchedTargets = []
    for (const rule of group.rules) {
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
    const required = group.matchMode === 'all'
      ? group.rules.length
      : group.matchMode === 'at_least'
        ? Math.max(1, Math.min(group.rules.length, Math.round(Number(group.minMatches) || 1)))
        : 1
    if (matchedTargets.length >= required) {
      matchedGroups.push({
        groupId: group.id,
        groupName: group.name,
        matchMode: group.matchMode,
        matchedCount: matchedTargets.length,
        requiredCount: required,
        matchedTargets
      })
    }
  }

  if (matchedGroups.length > 0) {
    const first = matchedGroups[0]
    return {
      satisfied: true,
      reason: 'matched',
      matchedGroupId: first.groupId,
      matchedGroupName: first.groupName,
      matchedCount: first.matchedCount,
      requiredCount: first.requiredCount,
      matchedTargets: first.matchedTargets,
      matchedGroups,
      matchedBlacklist: []
    }
  }

  return empty
}

export function formatMatchedReason(evaluation = {}) {
  const groupName = String(evaluation?.matchedGroupName || '').trim()
  const lines = (evaluation?.matchedTargets || []).map(item => item.line).filter(Boolean)
  if (groupName && lines.length) {
    return `已洗出目标词条（命中组合「${groupName}」：${lines.join('、')}）`
  }
  if (groupName) {
    return `已洗出目标词条（命中组合「${groupName}」）`
  }
  return '已洗出目标词条'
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

  const rawStrategy = String(preset?.strategy || 'chaos').trim().toLowerCase()
  if (!VALID_STRATEGIES.has(rawStrategy)) {
    return { action: 'stop', stop: true, stopCode: 'invalid_strategy', reason: `未知洗词策略：${rawStrategy}` }
  }
  const strategy = rawStrategy
  const smartAugment = preset?.smartAugment !== false
  const applyRegalOnMatch = Boolean(preset?.applyRegalOnMatch)
  const applyVaalOnMatch = Boolean(preset?.applyVaalOnMatch)
  const autoTriggerOnMatch = Boolean(preset?.autoTriggerOnMatch)
  const evaluation = evaluateMechanicAffixes(affixLines, preset, { rarity, unidentified: false })

  const matchedBase = () => ({
    matchedGroupId: evaluation.matchedGroupId,
    matchedGroupName: evaluation.matchedGroupName,
    matchedTargets: evaluation.matchedTargets,
    matchedGroups: evaluation.matchedGroups,
    autoTriggerOnMatch,
    evaluation
  })

  const buildMatchedStop = (missingNotes = []) => {
    const notes = missingNotes.filter(Boolean)
    const baseReason = formatMatchedReason(evaluation)
    const noteSuffix = notes.length
      ? `（已按达标停止：${notes.join('、')}${autoTriggerOnMatch ? '，未自动开启' : ''}）`
      : ''
    return {
      action: 'stop',
      stop: true,
      stopCode: 'matched',
      autoTriggerBody: autoTriggerOnMatch && notes.length === 0,
      missingPostMatchNotes: notes,
      reason: `${baseReason}${noteSuffix}`,
      ...matchedBase()
    }
  }

  // 1. 已达标保护优先：已鉴定且非白卡（magic/rare）满足目标且未命中黑名单时，先判达标（绝不重铸洗毁）
  if ((rarity === 'magic' || rarity === 'rare') && evaluation.satisfied) {
    const missingNotes = []
    if (strategy === 'alteration' && rarity === 'magic' && applyRegalOnMatch) {
      if (currencyMap.has('regal')) {
        const baseReason = formatMatchedReason(evaluation)
        return {
          action: 'click',
          stop: false,
          postMatchAction: true,
          stopAfterClick: !applyVaalOnMatch,
          nextPostMatchCurrency: applyVaalOnMatch ? 'vaal' : '',
          autoTriggerBody: autoTriggerOnMatch,
          missingPostMatchNotes: [],
          currency: 'regal',
          currencyName: MECHANIC_CURRENCY_LABELS.regal,
          target: currencyMap.get('regal'),
          reason: applyVaalOnMatch
            ? `${baseReason}，使用富豪石升级为稀有后继续瓦尔腐化`
            : `${baseReason}，使用富豪石升级为稀有后停止`,
          postMatchDoneReason: `${baseReason}，已使用富豪石升级为稀有并停止`,
          ...matchedBase()
        }
      }
      missingNotes.push('未找到富豪石')
    }
    if (applyVaalOnMatch) {
      if (currencyMap.has('vaal')) {
        const baseReason = formatMatchedReason(evaluation)
        const noteSuffix = missingNotes.length ? `（${missingNotes.join('、')}）` : ''
        return {
          action: 'click',
          stop: false,
          postMatchAction: true,
          stopAfterClick: true,
          nextPostMatchCurrency: '',
          autoTriggerBody: autoTriggerOnMatch && missingNotes.length === 0,
          missingPostMatchNotes: [...missingNotes],
          currency: 'vaal',
          currencyName: MECHANIC_CURRENCY_LABELS.vaal,
          target: currencyMap.get('vaal'),
          reason: `${baseReason}${noteSuffix}，使用瓦尔宝珠腐化后停止`,
          postMatchDoneReason: `${baseReason}${noteSuffix}，已使用瓦尔宝珠腐化并停止`,
          ...matchedBase()
        }
      }
      missingNotes.push('未找到瓦尔宝珠')
    }
    return buildMatchedStop(missingNotes)
  }

  const requireCurrency = (key, why) => {
    const currencyName = MECHANIC_CURRENCY_LABELS[key] || key
    const blacklistNote = evaluation.reason === 'blacklist_hit' && evaluation.matchedBlacklist?.length
      ? `（命中禁止词：${evaluation.matchedBlacklist.map(item => item.keyword).join('、')}）`
      : ''
    if (currencyMap.has(key)) {
      return {
        action: 'click',
        stop: false,
        currency: key,
        currencyName,
        target: currencyMap.get(key),
        reason: `${why}${blacklistNote}`,
        matchedBlacklist: evaluation.matchedBlacklist || [],
        evaluation
      }
    }
    return {
      action: 'stop',
      stop: true,
      stopCode: 'missing_currency',
      missingCurrency: key,
      reason: `缺少对应通货（${currencyName}）`,
      matchedBlacklist: evaluation.matchedBlacklist || [],
      evaluation
    }
  }

  const requireCurrencyWithFallback = (primaryKey, primaryWhy, fallbackKey, fallbackWhy) => {
    if (currencyMap.has(primaryKey)) return requireCurrency(primaryKey, primaryWhy)
    if (fallbackKey && currencyMap.has(fallbackKey)) return requireCurrency(fallbackKey, fallbackWhy)
    return requireCurrency(primaryKey, primaryWhy)
  }

  if (strategy === 'chaos' || strategy === 'scour_alch') {
    if (rarity === 'normal') {
      return requireCurrency('alchemy', '普通白色卡片，使用点金石升级为稀有')
    }
    if (rarity === 'magic') {
      if (strategy === 'chaos') {
        return requireCurrencyWithFallback(
          'scouring',
          '魔法蓝色卡片未达标，先使用重铸石还原为普通再点金',
          'regal',
          '魔法蓝色卡片未达标，缺少重铸石，自动使用富豪石升级为稀有继续混沌洗'
        )
      }
      return requireCurrency('scouring', '魔法蓝色卡片未达标，先使用重铸石还原为普通再点金')
    }
    return strategy === 'chaos'
      ? requireCurrency('chaos', '稀有词条未达标，使用混沌石重铸')
      : requireCurrency('scouring', '稀有词条未达标，使用重铸石（重铸+点金循环）')
  }

  if (strategy === 'alteration') {
    if (rarity === 'normal') return requireCurrency('transmutation', '普通白色卡片，使用蜕变石升级为魔法')
    if (rarity === 'rare') return requireCurrency('scouring', '稀有黄色卡片未达标，先使用重铸石还原为普通再蜕变')
    if (smartAugment && affixLines.length === 1 && evaluation.reason !== 'blacklist_hit' && currencyMap.has('augmentation')) {
      return requireCurrency('augmentation', '当前仅 1 条词缀，使用增幅石补词')
    }
    return requireCurrency('alteration', '魔法词条未达标，使用改造石重洗')
  }

  return { action: 'stop', stop: true, stopCode: 'invalid_strategy', reason: `未知洗词策略：${strategy}`, evaluation }
}
