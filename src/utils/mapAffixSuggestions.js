import { FRAGMENT_CHART_MODS } from '../../shared/chartModsData.js'
import crossServerMapAffixData from '../../shared/crossServerMapAffixData.js'
import { ATLAS_MAP_AFFIX_SUGGESTIONS } from '../data/mapAffixSuggestionsData.js'
import { HEIST_AFFIX_SUGGESTIONS } from '../data/heistAffixSuggestionsData.js'
import internationalMapData from '../data/internationalMapData.js'
import { getActiveServerContext } from './serverContext.js'

const EN_UBER_EXAMPLE_BY_ID = new Map(
  (crossServerMapAffixData.atlas || [])
    .filter(row => row?.id && row?.enUberExample)
    .map(row => [row.id, row.enUberExample])
)

const CHART_REWARD_LINE = /^\u76f8\u90bb\u533a\u57df(?:\u4e2d\u627e\u5230\u7684(?:\u7269\u54c1\u6570\u91cf|\u7269\u54c1\u7a00\u6709\u5ea6|\u4ea1\u8005\u786b\u78fa)|\u7684\u602a\u7269\u7fa4\u89c4\u6a21)\u63d0\u9ad8/
const UNVEILED_TEXT = '\u822a\u884c\u8bcd\u7f00\u5c06\u5728\u5b8c\u6210\u6d4b\u7ed8\u540e\u63ed\u793a'
const VARIABLE_NUMBER = /[+-]?\(?[+-]?\d+(?:[\u2014-][+-]?\d+)?\)?%?/g
const DISPLAY_NUMBER = '[+-]?\\d+(?:\\.\\d+)?'
const DISPLAY_NUMBER_OR_RANGE = `${DISPLAY_NUMBER}(?:\\s*[—–-]\\s*${DISPLAY_NUMBER})?`
const DISPLAY_VALUE_TOKEN = new RegExp(
  `[+-]?(?:\\(${DISPLAY_NUMBER_OR_RANGE}\\)|\\uff08${DISPLAY_NUMBER_OR_RANGE}\\uff09|${DISPLAY_NUMBER_OR_RANGE})%?`,
  'g'
)
const EDGE_PUNCTUATION = /^[\s+()\uff08\uff09,%\u2014\-\uff0c\u3002:：]+|[\s+()\uff08\uff09,%\u2014\-\uff0c\u3002:：]+$/g

export function extractMapAffixValueSummary(text) {
  const matches = [...String(text || '').matchAll(DISPLAY_VALUE_TOKEN)].map(match => match[0])
  return matches.join(' / ')
}

export function resolveMapAffixUberExample(entry, language = 'zh-CN') {
  if (!entry) return ''
  if (entry.uberExample) return entry.uberExample
  if (language === 'en') {
    return EN_UBER_EXAMPLE_BY_ID.get(entry.id || entry.canonicalId) || ''
  }
  return ''
}

export function formatMapAffixTierDisplay(entry, { referenceTier = 'top', language = 'zh-CN', localizedCatalog = null } = {}) {
  const rawExample = String(entry?.example || '')
  const rawUber = resolveMapAffixUberExample(entry, language)
  const normalText = localizedCatalog?.get?.(rawExample)?.displayText || rawExample
  const uberText = rawUber ? (localizedCatalog?.get?.(rawUber)?.displayText || rawUber) : ''

  if (!uberText || uberText === normalText) {
    return {
      uberExample: '',
      displayExample: normalText,
      secondaryTierLabel: '',
      exampleTooltip: normalText
    }
  }

  const normalToken = extractMapAffixValueSummary(normalText)
  const uberToken = extractMapAffixValueSummary(uberText)
  if (referenceTier === 'uber' || referenceTier === 'originator') {
    return {
      uberExample: uberText,
      displayExample: uberText,
      secondaryTierLabel: normalToken ? `T1–16 ${normalToken}` : '',
      exampleTooltip: `常规 T1–16：${normalText}\nT16.5 / T17：${uberText}`
    }
  }

  return {
    uberExample: uberText,
    displayExample: normalText,
    secondaryTierLabel: uberToken ? `T17 ${uberToken}` : '',
    exampleTooltip: `常规 T1–16：${normalText}\nT16.5 / T17：${uberText}`
  }
}

function shapeVariableNumbers(text) {
  return String(text || '').replace(VARIABLE_NUMBER, '#').replace(/\s+/g, ' ').trim()
}

function stableSegment(pattern) {
  return pattern
    .split('#')
    .map(part => part.replace(EDGE_PUNCTUATION, '').trim())
    .filter(part => part.length >= 4 && !/\d/.test(part))
    .sort((left, right) => right.length - left.length || left.localeCompare(right, 'zh-CN'))[0] || ''
}

function chartPrimaryLines(mod) {
  return (mod?.lines || []).filter(line => (
    line &&
    line !== UNVEILED_TEXT &&
    !CHART_REWARD_LINE.test(line)
  ))
}

/**
 * 从现有海图快照生成联想目录。数值档位先按文本结构分组，
 * 再仅选取实际文本中最长的共有连续非数值片段，不会拼接数字两侧的文本。
 */
export function buildChartAffixSuggestions(mods = FRAGMENT_CHART_MODS) {
  const groups = new Map()
  for (const mod of Array.isArray(mods) ? mods : []) {
    if (!['prefix', 'suffix'].includes(mod?.affixType)) continue
    for (const line of chartPrimaryLines(mod)) {
      const pattern = shapeVariableNumbers(line)
      const value = stableSegment(pattern)
      if (!value || !line.includes(value)) continue
      const groupKey = `${mod.affixType}\u0000${pattern}`
      const group = groups.get(groupKey) || {
        value,
        example: line,
        affixType: mod.affixType,
        tags: new Set(),
        variants: new Set()
      }
      for (const tag of mod.tags || []) if (tag) group.tags.add(tag)
      group.variants.add(line)
      groups.set(groupKey, group)
    }
  }

  const byValue = new Map()
  const ambiguousValues = new Set()
  for (const group of groups.values()) {
    if (![...group.variants].every(line => line.includes(group.value))) continue
    const candidate = {
      value: group.value,
      example: group.example,
      affixType: group.affixType,
      tags: [...group.tags].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      variants: [...group.variants]
    }
    if (ambiguousValues.has(candidate.value)) continue
    const existing = byValue.get(candidate.value)
    if (!existing) {
      byValue.set(candidate.value, candidate)
      continue
    }
    // 同一稳定文本若跨前后缀出现，无法提供唯一且准确的类型标签，保守排除。
    if (existing.affixType !== candidate.affixType) {
      byValue.delete(candidate.value)
      ambiguousValues.add(candidate.value)
      continue
    }
    // 同一稳定片段出现在多个数值结构时合并，保证类型内 value 唯一。
    existing.tags = [...new Set([...existing.tags, ...candidate.tags])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    existing.variants = [...new Set([...existing.variants, ...candidate.variants])]
  }

  return [...byValue.values()].sort((left, right) => left.value.localeCompare(right.value, 'zh-CN'))
}

export const CHART_AFFIX_SUGGESTIONS = Object.freeze(
  buildChartAffixSuggestions().map(entry => Object.freeze({
    ...entry,
    tags: Object.freeze(entry.tags),
    variants: Object.freeze(entry.variants)
  }))
)

function defaultMapAffixLanguage() {
  const activeServer = getActiveServerContext()
  return activeServer?.id === 'international' ? (activeServer.language || 'en') : 'zh-CN'
}

export function affixSuggestionsForKind(targetKind, language = defaultMapAffixLanguage()) {
  if (language === 'en') return internationalMapData[targetKind] || []
  if (language !== 'zh-CN') throw new Error('不支持的客户端语言')
  if (targetKind === 'atlas') return ATLAS_MAP_AFFIX_SUGGESTIONS
  if (targetKind === 'chart') return CHART_AFFIX_SUGGESTIONS
  if (targetKind === 'heist') return HEIST_AFFIX_SUGGESTIONS
  return []
}

export function searchMapAffixSuggestions(targetKind, query, limit = 50, language = defaultMapAffixLanguage(), localizedCatalog = new Map(), options = {}) {
  try {
    const keyword = String(query || '').trim().toLocaleLowerCase('zh-CN')
    if (!keyword) return []
    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 50
    const referenceTier = options?.referenceTier === 'uber' || options?.referenceTier === 'originator'
      ? options.referenceTier
      : 'top'
    // 国服（zh-CN）恒定使用简体中文词库，绝不被国际服受管汉化或回退词库覆盖。
    const effectiveCatalog = language === 'zh-CN' ? new Map() : (localizedCatalog || new Map())
    return affixSuggestionsForKind(targetKind, language)
      .map(entry => {
        const localized = effectiveCatalog.get(entry.value) || effectiveCatalog.get(entry.pattern)
        const displayText = localized?.displayText || entry.value
        const rawUber = targetKind === 'atlas' ? resolveMapAffixUberExample(entry, language) : ''
        const tierDisplay = targetKind === 'atlas'
          ? formatMapAffixTierDisplay(entry, { referenceTier, language, localizedCatalog: effectiveCatalog })
          : {
              uberExample: '',
              displayExample: effectiveCatalog.get(entry.example)?.displayText || entry.example,
              secondaryTierLabel: '',
              exampleTooltip: effectiveCatalog.get(entry.example)?.displayText || entry.example
            }
        return {
          ...entry,
          canonicalValue: entry.value,
          // 联想保存用户实际看到的文本，匹配也直接使用这段文本，不再自动换算语言。
          value: displayText,
          displayText,
          example: effectiveCatalog.get(entry.example)?.displayText || entry.example,
          ...(tierDisplay.uberExample ? { uberExample: tierDisplay.uberExample } : {}),
          displayExample: tierDisplay.displayExample,
          secondaryTierLabel: tierDisplay.secondaryTierLabel,
          exampleTooltip: tierDisplay.exampleTooltip,
          aliases: [
            ...(localized?.aliases || []),
            ...(effectiveCatalog.get(entry.example)?.aliases || []),
            ...(rawUber ? (effectiveCatalog.get(rawUber)?.aliases || []) : [])
          ]
        }
      })
      .filter(entry => `${entry.canonicalValue} ${entry.value} ${entry.example} ${entry.uberExample || ''} ${(entry.variants || []).join(' ')} ${entry.displayText} ${entry.aliases.join(' ')} ${(entry.tags || []).join(' ')}`.toLocaleLowerCase('zh-CN').includes(keyword))
      .slice(0, safeLimit)
  } catch {
    return []
  }
}
