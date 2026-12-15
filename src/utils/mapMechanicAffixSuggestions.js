import {
  MAP_MECHANIC_AFFIX_CATEGORIES,
  MAP_MECHANIC_AFFIX_SUGGESTIONS
} from '../data/mapMechanicAffixSuggestionsData.js'
import {
  detectMechanicTextLanguage,
  extractNumericValues,
  normalizeMechanicText,
  toSimplifiedMechanicText
} from '../../shared/mapMechanicRoller.js'
import {
  isChineseGameLanguage,
  normalizeGameLanguage,
  resolveEffectiveGameLanguage
} from '../../shared/gameLanguage.js'
import { currentServer } from './serverContext.js'

const HARVEST_HINT_RE = /花园|花園|根须|根鬚|根系|神圣动物|神聖動物|神圣植物|神聖植物|命能|鬼灵|鬼靈|荒林|原始|鲜活|鮮活|活性|荒野|harvest|sacred|fauna|flora|lifeforce|wisp|roots/i
const STRONGBOX_HINT_RE = /保险箱|保險箱|箱子|宝箱|寶箱|强盗|強盜|预言师|預言師|秘宝|秘寶|奥术师|奧術師|制图师|製圖師|宝石匠|寶石匠|珠宝师|珠寶師|工匠|特工|侦探|偵探|药师|藥師|灵柩|靈柩|尸爆|屍爆|冰冻|冰凍|流放者|流亡者|丝缕|絲縷|命运卡|命運卡|strongbox|arcanist|diviner|cartographer|gemcutter|operative|artisan|chemist|corpse|freeze|exile|chest/i
const TIER_NUMBER_RE = /(?:\b\d+\s*[阶階]|(?<![a-z0-9])\d+\s*[阶階]|\btier\s*\d+\b)/gi
const VARIABLE_NUMBER_RE = /[+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?[%％]?/g
const EDGE_PUNCTUATION_RE = /^[\s+()（）[\]【】,，。.:：;；!！?？'"`~～%％—–\-_/\\]+|[\s+()（）[\]【】,，。.:：;；!！?？'"`~～%％—–\-_/\\]+$/g

export function resolveMechanicSuggestionLanguage(options = {}) {
  const explicit = normalizeGameLanguage(options.language || options.gameLanguage)
  if (explicit) return explicit

  const serverId = options.serverMode || options.serverId || currentServer?.id || 'cn'
  if (options.localizationStatus !== undefined) {
    return resolveEffectiveGameLanguage({
      serverId,
      localizationStatus: options.localizationStatus
    })
  }
  return resolveEffectiveGameLanguage({ serverId })
}

export function detectMechanicInputLanguage(query = '') {
  return detectMechanicTextLanguage(query)
}

function compactSearchText(text) {
  return toSimplifiedMechanicText(String(text || '').normalize('NFKC'))
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s·•・,，。.:：;；!！?？'"`~～()（）[\]【】%％+\-—–_/\\]+/g, '')
}

function entryFieldsForLanguage(entry, language) {
  const isEn = language === 'en'
  const isTw = language === 'zh-TW'
  const keyword = isEn
    ? entry.keywordEn
    : (isTw ? (entry.keywordTw || entry.keywordCn) : entry.keywordCn)
  const title = isEn
    ? (entry.titleEn || entry.keywordEn)
    : (isTw ? (entry.titleTw || entry.keywordTw || entry.titleCn || entry.keywordCn) : (entry.titleCn || entry.keywordCn))
  const example = isEn
    ? entry.exampleEn
    : (isTw ? (entry.exampleTw || entry.exampleCn) : entry.exampleCn)
  const secondaryKeyword = isEn ? entry.keywordCn : entry.keywordEn
  const secondaryTitle = isEn ? (entry.titleCn || entry.keywordCn) : (entry.titleEn || entry.keywordEn)
  const secondaryExample = isEn ? entry.exampleCn : entry.exampleEn
  return {
    keyword,
    title,
    example,
    secondaryKeyword,
    secondaryTitle,
    secondaryExample
  }
}

function buildSearchFields(entry, language) {
  const categoryMeta = MAP_MECHANIC_AFFIX_CATEGORIES[entry.category]
  const resolved = entryFieldsForLanguage(entry, language)
  const affixLabel = entry.affixType === 'prefix' ? '前缀 前綴 prefix' : '后缀 後綴 suffix'
  const categoryText = `${categoryMeta?.labelCn || ''} ${categoryMeta?.labelTw || ''} ${categoryMeta?.labelEn || ''} ${entry.subTag || ''} ${affixLabel}`
  const extraVariants = [
    ...(entry.matchKeywordsCn || []),
    ...(entry.matchKeywordsEn || [])
  ]

  return {
    primaryKeyword: compactSearchText(resolved.keyword),
    secondaryKeyword: compactSearchText(resolved.secondaryKeyword),
    primaryTitle: compactSearchText(resolved.title),
    secondaryTitle: compactSearchText(resolved.secondaryTitle),
    primaryExample: compactSearchText(resolved.example),
    secondaryExample: compactSearchText(resolved.secondaryExample),
    aliases: [...(entry.aliases || []), ...extraVariants].map(compactSearchText).filter(Boolean),
    categoryText: compactSearchText(categoryText),
    allText: compactSearchText([
      entry.keywordCn,
      entry.keywordTw,
      entry.keywordEn,
      entry.titleCn,
      entry.titleTw,
      entry.titleEn,
      entry.exampleCn,
      entry.exampleTw,
      entry.exampleEn,
      categoryText,
      ...extraVariants,
      ...(entry.aliases || [])
    ].join(' '))
  }
}

function isCrossLanguageQuery(inputLang, effectiveLanguage) {
  if (!inputLang || inputLang === 'unknown') return false
  if (inputLang === 'mixed') return true
  const effectiveIsZh = isChineseGameLanguage(effectiveLanguage)
  const inputIsZh = inputLang === 'zh-CN' || inputLang === 'zh-TW'
  return effectiveIsZh !== inputIsZh
}

function formatSuggestionItem(entry, effectiveLanguage, inputLanguage = 'unknown') {
  const categoryMeta = MAP_MECHANIC_AFFIX_CATEGORIES[entry.category]
  const resolved = entryFieldsForLanguage(entry, effectiveLanguage)
  const categoryLabel = effectiveLanguage === 'zh-TW'
    ? (categoryMeta?.labelTw || categoryMeta?.labelCn || entry.category)
    : (categoryMeta?.labelCn || entry.category)

  return {
    ...entry,
    language: effectiveLanguage,
    inputLanguage,
    crossLanguageMatched: isCrossLanguageQuery(inputLanguage, effectiveLanguage),
    value: resolved.keyword,
    keyword: resolved.keyword,
    displayTitle: resolved.title,
    primaryExample: resolved.example,
    secondaryKeyword: resolved.secondaryKeyword,
    secondaryTitle: resolved.secondaryTitle,
    secondaryExample: resolved.secondaryExample,
    categoryLabel,
    affixTypeLabel: entry.affixType === 'prefix' ? '前缀' : '后缀'
  }
}

/**
 * 根据当前方案名称、组合名及已有关键词推断所属玩法分类（'harvest_roots' | 'strongbox' | null）。
 */
export function inferPresetMechanicCategory(preset) {
  if (!preset || typeof preset !== 'object') return null
  let harvestScore = 0
  let strongboxScore = 0

  const scoreText = (text, weight = 1) => {
    const raw = String(text || '').trim()
    if (!raw) return
    if (HARVEST_HINT_RE.test(raw)) harvestScore += weight
    if (STRONGBOX_HINT_RE.test(raw)) strongboxScore += weight
  }

  scoreText(preset.name, 4)

  const groups = Array.isArray(preset.targetGroups) ? preset.targetGroups : []
  for (const group of groups) {
    scoreText(group?.name, 2)
    for (const rule of group?.rules || []) {
      scoreText(rule?.keyword, 2)
    }
  }
  // 兼容旧版单组 targets
  for (const rule of preset.targets || []) {
    scoreText(rule?.keyword, 2)
  }
  for (const ban of preset.blacklist || []) {
    scoreText(ban?.keyword, 1)
  }

  if (harvestScore === 0 && strongboxScore === 0) return null
  if (harvestScore > strongboxScore) return 'harvest_roots'
  if (strongboxScore > harvestScore) return 'strongbox'
  return null
}

/**
 * 搜索并排序地图玩法离线词库候选项。
 * 支持：
 * - 严格按当前游戏生效语言（zh-CN / zh-TW / en）展示与写入标准关键词
 * - 多语言输入检测（简中 / 繁中 / 英文 / 中英混合），跨语言检索自动展示对照译文
 * - 空输入聚焦上下文智能排序（按方案类型优先、黑名单危险词置顶）
 * - 繁简归一、大小写不敏感、去空格/符号、多词空格拆词（AND）、口语别名命中
 */
export function searchMechanicAffixSuggestions(query = '', options = {}) {
  const mode = options.mode === 'blacklist' ? 'blacklist' : 'target'
  const effectiveLanguage = resolveMechanicSuggestionLanguage(options)
  const preferredCategory = options.preferredCategory !== undefined
    ? options.preferredCategory
    : inferPresetMechanicCategory(options.preset)
  const safeLimit = Number.isFinite(Number(options.limit))
    ? Math.max(1, Math.floor(Number(options.limit)))
    : 30

  const rawQuery = String(query || '').trim()
  const inputLanguage = detectMechanicInputLanguage(rawQuery)
  const tokens = rawQuery
    .split(/\s+/)
    .map(compactSearchText)
    .filter(Boolean)

  if (tokens.length === 0) {
    const sorted = [...MAP_MECHANIC_AFFIX_SUGGESTIONS].sort((a, b) => {
      if (mode === 'blacklist') {
        if (a.danger !== b.danger) return a.danger ? -1 : 1
        const aPref = preferredCategory && a.category === preferredCategory ? 1 : 0
        const bPref = preferredCategory && b.category === preferredCategory ? 1 : 0
        if (aPref !== bPref) return bPref - aPref
        if (a.priority !== b.priority) return b.priority - a.priority
        return a.id.localeCompare(b.id)
      }

      // 目标词条聚焦：非危险收益词优先于危险词；同级内按方案上下文分类优先
      if (a.danger !== b.danger) return a.danger ? 1 : -1
      const aPref = preferredCategory && a.category === preferredCategory ? 1 : 0
      const bPref = preferredCategory && b.category === preferredCategory ? 1 : 0
      if (aPref !== bPref) return bPref - aPref
      if (a.priority !== b.priority) return b.priority - a.priority
      return a.id.localeCompare(b.id)
    })
    return sorted.slice(0, safeLimit).map(item => formatSuggestionItem(item, effectiveLanguage, inputLanguage))
  }

  const fullCompactQuery = compactSearchText(rawQuery)
  const scored = []

  for (const entry of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    const fields = buildSearchFields(entry, effectiveLanguage)
    const allMatched = tokens.every(token => fields.allText.includes(token))
    if (!allMatched) continue

    let score = 0
    if (fields.primaryKeyword === fullCompactQuery || fields.primaryTitle === fullCompactQuery) {
      score += 220
    } else if (fields.secondaryKeyword === fullCompactQuery || fields.secondaryTitle === fullCompactQuery) {
      score += 200
    } else if (fields.aliases.includes(fullCompactQuery)) {
      score += 190
    } else if (fields.primaryKeyword.startsWith(fullCompactQuery) || fields.primaryTitle.startsWith(fullCompactQuery)) {
      score += 160
    } else if (fields.secondaryKeyword.startsWith(fullCompactQuery) || fields.secondaryTitle.startsWith(fullCompactQuery)) {
      score += 145
    } else if (fields.aliases.some(alias => alias.startsWith(fullCompactQuery))) {
      score += 135
    }

    for (const token of tokens) {
      if (fields.primaryKeyword.includes(token) || fields.primaryTitle.includes(token)) {
        score += 45
      } else if (fields.secondaryKeyword.includes(token) || fields.secondaryTitle.includes(token)) {
        score += 38
      } else if (fields.aliases.some(alias => alias.includes(token))) {
        score += 34
      } else if (fields.primaryExample.includes(token) || fields.secondaryExample.includes(token)) {
        score += 24
      } else if (fields.categoryText.includes(token)) {
        score += 14
      }
    }

    if (preferredCategory && entry.category === preferredCategory) {
      score += 28
    }
    if (mode === 'blacklist') {
      if (entry.danger) score += 55
    } else if (!entry.danger) {
      score += 14
    }

    score += (entry.priority || 0) * 0.15
    scored.push({ entry, score })
  }

  scored.sort((a, b) => b.score - a.score || b.entry.priority - a.entry.priority || a.entry.id.localeCompare(b.entry.id))
  return scored.slice(0, safeLimit).map(item => formatSuggestionItem(item.entry, effectiveLanguage, inputLanguage))
}

/**
 * 在目标词条输入框选中自动填充建议时，计算联动后的 keyword / operator / value。
 */
export function applyTargetSuggestionToRule(rule = {}, suggestion = {}) {
  const keyword = String(suggestion?.value ?? suggestion?.keyword ?? rule?.keyword ?? '').trim()
  const hasValue = Boolean(suggestion?.hasValue)
  if (!hasValue) {
    return {
      keyword,
      operator: 'none',
      value: 0
    }
  }

  const prevOperator = String(rule?.operator || 'none')
  const nextOperator = prevOperator === 'none' ? '>=' : prevOperator
  const rawPrevValue = rule?.value
  const prevValueNum = Number(rawPrevValue)
  const hasUserNumericValue = (
    prevOperator !== 'none'
    && rawPrevValue !== ''
    && rawPrevValue !== null
    && rawPrevValue !== undefined
    && Number.isFinite(prevValueNum)
    && prevValueNum !== 0
  )

  const defaultVal = Number(suggestion?.defaultValue)
  const nextValue = hasUserNumericValue
    ? prevValueNum
    : (Number.isFinite(defaultVal) ? defaultVal : (Number.isFinite(prevValueNum) ? prevValueNum : 0))

  return {
    keyword,
    operator: nextOperator,
    value: nextValue
  }
}

function extractPrimaryOcrValue(line) {
  const withoutTier = String(line || '').replace(TIER_NUMBER_RE, ' ')
  const maskedValues = extractNumericValues(withoutTier)
  if (maskedValues.length > 0) return maskedValues[0]
  const rawValues = extractNumericValues(line)
  return rawValues.length > 0 ? rawValues[0] : null
}

function findMatchingCatalogEntry(line, preferredLanguage = '') {
  const normLine = normalizeMechanicText(line)
  if (!normLine) return null
  const detectedLineLang = detectMechanicTextLanguage(line)
  const explicitLang = normalizeGameLanguage(preferredLanguage)
  const targetLang = explicitLang || (detectedLineLang === 'zh-TW' ? 'zh-TW' : detectedLineLang === 'en' ? 'en' : 'zh-CN')
  const preferCn = targetLang !== 'en'

  let best = null
  for (const entry of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    const cnNorm = normalizeMechanicText(entry.keywordCn)
    const enNorm = normalizeMechanicText(entry.keywordEn)
    const cnVariants = [cnNorm, ...(entry.matchKeywordsCn || []).map(normalizeMechanicText)].filter(Boolean)
    const enVariants = [enNorm, ...(entry.matchKeywordsEn || []).map(normalizeMechanicText)].filter(Boolean)
    const cnMatchLen = Math.max(0, ...cnVariants.filter(v => normLine.includes(v)).map(v => v.length))
    const enMatchLen = Math.max(0, ...enVariants.filter(v => normLine.includes(v)).map(v => v.length))
    if (!cnMatchLen && !enMatchLen) continue

    const score = preferCn
      ? (cnMatchLen ? cnMatchLen * 10 + 5 : enMatchLen * 10)
      : (enMatchLen ? enMatchLen * 10 + 5 : cnMatchLen * 10)
    if (!best || score > best.score || (score === best.score && entry.priority > best.entry.priority)) {
      const resolved = entryFieldsForLanguage(entry, targetLang)
      best = {
        entry,
        score,
        matchedKeyword: resolved.keyword
      }
    }
  }
  return best
}

function cleanGenericOcrKeyword(line) {
  const raw = String(line || '').trim()
  if (!raw) return ''
  const withoutNumbers = raw.replace(VARIABLE_NUMBER_RE, '#')
  const parts = withoutNumbers
    .split('#')
    .map(part => part.replace(EDGE_PUNCTUATION_RE, '').replace(/\s+/g, ' ').trim())
    .filter(part => part.length > 0 && !/[\d%％]/.test(part))
  if (parts.length > 0) {
    parts.sort((a, b) => b.length - a.length)
    return parts[0].slice(0, 120)
  }
  return raw.replace(/[\d%％]+/g, '').replace(EDGE_PUNCTUATION_RE, '').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/**
 * 从单行 OCR 识别回显提取稳定的去数字关键词与行内数值（用于「+ 目标」和「+ 黑名单」）。
 */
export function extractMechanicRuleFromOcrLine(line, options = {}) {
  const rawLine = String(line || '').trim()
  if (!rawLine) {
    return {
      keyword: '',
      operator: 'none',
      value: 0,
      hasNumericValue: false,
      matchedEntryId: ''
    }
  }

  const catalogMatch = findMatchingCatalogEntry(rawLine, options.language)
  const numericValue = extractPrimaryOcrValue(rawLine)

  if (catalogMatch) {
    const useValue = catalogMatch.entry.hasValue && numericValue !== null
    return {
      keyword: catalogMatch.matchedKeyword,
      operator: useValue ? '>=' : 'none',
      value: useValue ? numericValue : 0,
      hasNumericValue: useValue,
      matchedEntryId: catalogMatch.entry.id
    }
  }

  const keyword = cleanGenericOcrKeyword(rawLine)
  const hasNum = numericValue !== null
  return {
    keyword,
    operator: hasNum ? '>=' : 'none',
    value: hasNum ? numericValue : 0,
    hasNumericValue: hasNum,
    matchedEntryId: ''
  }
}

/**
 * 将一条 OCR 回显词缀一键填入指定（或第一套启用）目标词条组合。
 * 纯数据操作，返回结果状态便于 UI 提示与单测验证。
 */
export function appendOcrLineToTargetGroup(preset, line, { groupId = '', running = false, language = '' } = {}) {
  if (running) return { ok: false, reason: 'running', message: '自动洗词运行中，已禁止修改规则' }
  if (!preset || typeof preset !== 'object') return { ok: false, reason: 'no_preset', message: '未找到当前洗词方案' }

  const extracted = extractMechanicRuleFromOcrLine(line, { language })
  if (!extracted.keyword) return { ok: false, reason: 'empty_keyword', message: '未能从该行提取有效关键词' }

  const groups = Array.isArray(preset.targetGroups) ? preset.targetGroups : []
  if (!groups.length) return { ok: false, reason: 'no_group', message: '当前方案没有可用的目标词条组合' }

  const targetGroup = (
    (groupId ? groups.find(g => g.id === groupId) : null)
    || groups.find(g => g.enabled !== false)
    || groups[0]
  )
  if (!targetGroup) return { ok: false, reason: 'no_group', message: '未找到目标词条组合' }
  if (!Array.isArray(targetGroup.rules)) targetGroup.rules = []

  const normKw = normalizeMechanicText(extracted.keyword)
  const duplicateRule = targetGroup.rules.find(r => normalizeMechanicText(r?.keyword) === normKw)
  if (duplicateRule) {
    return {
      ok: false,
      duplicate: true,
      reason: 'duplicate',
      groupId: targetGroup.id,
      groupName: targetGroup.name,
      keyword: extracted.keyword,
      operator: extracted.operator,
      value: extracted.value,
      message: `组合「${targetGroup.name}」中已存在关键词「${extracted.keyword}」`
    }
  }

  const emptyRule = targetGroup.rules.find(r => !String(r?.keyword || '').trim())
  if (emptyRule) {
    emptyRule.enabled = true
    emptyRule.keyword = extracted.keyword
    emptyRule.operator = extracted.operator
    emptyRule.value = extracted.value
    return {
      ok: true,
      reusedEmptyRow: true,
      groupId: targetGroup.id,
      groupName: targetGroup.name,
      rule: emptyRule,
      ...extracted
    }
  }

  const newRule = {
    id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    keyword: extracted.keyword,
    operator: extracted.operator,
    value: extracted.value
  }
  targetGroup.rules.push(newRule)
  return {
    ok: true,
    reusedEmptyRow: false,
    groupId: targetGroup.id,
    groupName: targetGroup.name,
    rule: newRule,
    ...extracted
  }
}

/**
 * 将一条 OCR 回显词缀清洗后的稳定关键词一键加入黑名单（自动去重、运行中保护）。
 */
export function appendOcrLineToBlacklist(preset, line, { running = false, language = '' } = {}) {
  if (running) return { ok: false, reason: 'running', message: '自动洗词运行中，已禁止修改规则' }
  if (!preset || typeof preset !== 'object') return { ok: false, reason: 'no_preset', message: '未找到当前洗词方案' }

  const extracted = extractMechanicRuleFromOcrLine(line, { language })
  if (!extracted.keyword) return { ok: false, reason: 'empty_keyword', message: '未能从该行提取有效关键词' }

  if (!Array.isArray(preset.blacklist)) preset.blacklist = []
  const normKw = normalizeMechanicText(extracted.keyword)
  const existing = preset.blacklist.find(item => normalizeMechanicText(item?.keyword) === normKw)
  if (existing) {
    return {
      ok: false,
      duplicate: true,
      reason: 'duplicate',
      keyword: extracted.keyword,
      message: `黑名单中已存在关键词「${extracted.keyword}」`
    }
  }

  const emptyItem = preset.blacklist.find(item => !String(item?.keyword || '').trim())
  if (emptyItem) {
    emptyItem.enabled = true
    emptyItem.keyword = extracted.keyword
    return {
      ok: true,
      reusedEmptyRow: true,
      item: emptyItem,
      keyword: extracted.keyword
    }
  }

  const newItem = {
    id: `ban-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    keyword: extracted.keyword
  }
  preset.blacklist.push(newItem)
  return {
    ok: true,
    reusedEmptyRow: false,
    item: newItem,
    keyword: extracted.keyword
  }
}
