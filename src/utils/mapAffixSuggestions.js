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

const DISPLAY_NUMBER = '[+-]?\\d+(?:\\.\\d+)?'
const DISPLAY_NUMBER_OR_RANGE = `${DISPLAY_NUMBER}(?:\\s*[—–-]\\s*${DISPLAY_NUMBER})?`
const DISPLAY_VALUE_TOKEN = new RegExp(
  `[+-]?(?:\\(${DISPLAY_NUMBER_OR_RANGE}\\)|\\uff08${DISPLAY_NUMBER_OR_RANGE}\\uff09|${DISPLAY_NUMBER_OR_RANGE})%?`,
  'g'
)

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

function defaultMapAffixLanguage() {
  const activeServer = getActiveServerContext()
  return activeServer?.id === 'international' ? (activeServer.language || 'en') : 'zh-CN'
}

export function affixSuggestionsForKind(targetKind, language = defaultMapAffixLanguage()) {
  if (language === 'en') return internationalMapData[targetKind] || []
  if (language !== 'zh-CN') throw new Error('不支持的客户端语言')
  if (targetKind === 'atlas') return ATLAS_MAP_AFFIX_SUGGESTIONS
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
