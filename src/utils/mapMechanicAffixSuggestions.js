import {
  MAP_MECHANIC_AFFIX_CATEGORIES,
  MAP_MECHANIC_AFFIX_SUGGESTIONS
} from '../data/mapMechanicAffixSuggestionsData.js'
import {
  extractNumericValues,
  normalizeMechanicText
} from '../../shared/mapMechanicRoller.js'
import { currentServer } from './serverContext.js'

const HARVEST_HINT_RE = /花园|根须|根系|神圣动物|神圣植物|命能|鬼灵|荒林|原始|鲜活|活性|荒野|harvest|sacred|fauna|flora|lifeforce|wisp|roots/i
const STRONGBOX_HINT_RE = /保险箱|箱子|宝箱|强盗|预言师|秘宝|奥术师|制图师|宝石匠|珠宝师|工匠|特工|侦探|药师|灵柩|尸爆|冰冻|流放者|流亡者|丝缕|命运卡|strongbox|arcanist|diviner|cartographer|gemcutter|operative|artisan|chemist|corpse|freeze|exile|chest/i
const TIER_NUMBER_RE = /(?:\b\d+\s*阶|(?<![a-z0-9])\d+\s*阶|\btier\s*\d+\b)/gi
const VARIABLE_NUMBER_RE = /[+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?[%％]?/g
const EDGE_PUNCTUATION_RE = /^[\s+()（）[\]【】,，。.:：;；!！?？'"`~～%％—–\-_/\\]+|[\s+()（）[\]【】,，。.:：;；!！?？'"`~～%％—–\-_/\\]+$/g
const CJK_RE = /[\u4e00-\u9fff]/

function resolveServerId(options = {}) {
  const explicit = options.serverMode || options.serverId
  if (explicit === 'international' || explicit === 'en') return 'international'
  if (explicit === 'cn' || explicit === 'zh-CN') return 'cn'
  return currentServer?.id === 'international' ? 'international' : 'cn'
}

function compactSearchText(text) {
  return String(text || '')
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s·•・,，。.:：;；!！?？'"`~～()（）[\]【】%％+\-—–_/\\]+/g, '')
}

function buildSearchFields(entry, isInternational) {
  const categoryMeta = MAP_MECHANIC_AFFIX_CATEGORIES[entry.category]
  const primaryKeyword = isInternational ? entry.keywordEn : entry.keywordCn
  const secondaryKeyword = isInternational ? entry.keywordCn : entry.keywordEn
  const primaryTitle = isInternational ? entry.titleEn : entry.titleCn
  const secondaryTitle = isInternational ? entry.titleCn : entry.titleEn
  const primaryExample = isInternational ? entry.exampleEn : entry.exampleCn
  const secondaryExample = isInternational ? entry.exampleCn : entry.exampleEn
  const affixLabel = entry.affixType === 'prefix' ? '前缀 prefix' : '后缀 suffix'
  const categoryText = `${categoryMeta?.labelCn || ''} ${categoryMeta?.labelEn || ''} ${entry.subTag || ''} ${affixLabel}`

  return {
    primaryKeyword: compactSearchText(primaryKeyword),
    secondaryKeyword: compactSearchText(secondaryKeyword),
    primaryTitle: compactSearchText(primaryTitle),
    secondaryTitle: compactSearchText(secondaryTitle),
    primaryExample: compactSearchText(primaryExample),
    secondaryExample: compactSearchText(secondaryExample),
    aliases: (entry.aliases || []).map(compactSearchText).filter(Boolean),
    categoryText: compactSearchText(categoryText),
    allText: compactSearchText([
      primaryKeyword,
      secondaryKeyword,
      primaryTitle,
      secondaryTitle,
      primaryExample,
      secondaryExample,
      categoryText,
      ...(entry.aliases || [])
    ].join(' '))
  }
}

function formatSuggestionItem(entry, isInternational) {
  const categoryMeta = MAP_MECHANIC_AFFIX_CATEGORIES[entry.category]
  const keyword = isInternational ? entry.keywordEn : entry.keywordCn
  const displayTitle = isInternational ? (entry.titleEn || entry.keywordEn) : (entry.titleCn || entry.keywordCn)
  const primaryExample = isInternational ? entry.exampleEn : entry.exampleCn
  const secondaryExample = isInternational ? entry.exampleCn : entry.exampleEn

  return {
    ...entry,
    value: keyword,
    keyword,
    displayTitle,
    primaryExample,
    secondaryExample,
    categoryLabel: categoryMeta?.labelCn || entry.category,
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
 * - 空输入聚焦上下文智能排序（按方案类型优先、黑名单危险词置顶）
 * - 中英双向互搜、大小写不敏感、去空格/符号、多词空格拆词（AND）
 * - 常见口语别名命中（尸爆、命能、生成率、复数、箱子等）
 */
export function searchMechanicAffixSuggestions(query = '', options = {}) {
  const mode = options.mode === 'blacklist' ? 'blacklist' : 'target'
  const serverId = resolveServerId(options)
  const isInternational = serverId === 'international'
  const preferredCategory = options.preferredCategory !== undefined
    ? options.preferredCategory
    : inferPresetMechanicCategory(options.preset)
  const safeLimit = Number.isFinite(Number(options.limit))
    ? Math.max(1, Math.floor(Number(options.limit)))
    : 30

  const rawQuery = String(query || '').trim()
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
    return sorted.slice(0, safeLimit).map(item => formatSuggestionItem(item, isInternational))
  }

  const fullCompactQuery = compactSearchText(rawQuery)
  const scored = []

  for (const entry of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    const fields = buildSearchFields(entry, isInternational)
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
  return scored.slice(0, safeLimit).map(item => formatSuggestionItem(item.entry, isInternational))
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

function findMatchingCatalogEntry(line) {
  const normLine = normalizeMechanicText(line)
  if (!normLine) return null
  const preferCn = CJK_RE.test(String(line || ''))

  let best = null
  for (const entry of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    const cnNorm = normalizeMechanicText(entry.keywordCn)
    const enNorm = normalizeMechanicText(entry.keywordEn)
    const cnHit = cnNorm && normLine.includes(cnNorm)
    const enHit = enNorm && normLine.includes(enNorm)
    if (!cnHit && !enHit) continue

    const matchedLen = preferCn
      ? (cnHit ? cnNorm.length * 10 + 5 : enNorm.length * 10)
      : (enHit ? enNorm.length * 10 + 5 : cnNorm.length * 10)
    if (!best || matchedLen > best.score || (matchedLen === best.score && entry.priority > best.entry.priority)) {
      best = {
        entry,
        score: matchedLen,
        matchedKeyword: cnHit && (preferCn || !enHit) ? entry.keywordCn : entry.keywordEn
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
export function extractMechanicRuleFromOcrLine(line) {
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

  const catalogMatch = findMatchingCatalogEntry(rawLine)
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
export function appendOcrLineToTargetGroup(preset, line, { groupId = '', running = false } = {}) {
  if (running) return { ok: false, reason: 'running', message: '自动洗词运行中，已禁止修改规则' }
  if (!preset || typeof preset !== 'object') return { ok: false, reason: 'no_preset', message: '未找到当前洗词方案' }

  const extracted = extractMechanicRuleFromOcrLine(line)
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
export function appendOcrLineToBlacklist(preset, line, { running = false } = {}) {
  if (running) return { ok: false, reason: 'running', message: '自动洗词运行中，已禁止修改规则' }
  if (!preset || typeof preset !== 'object') return { ok: false, reason: 'no_preset', message: '未找到当前洗词方案' }

  const extracted = extractMechanicRuleFromOcrLine(line)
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
