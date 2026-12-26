import internationalMapData from '../../data/internationalMapData.js'
import { resolveMapAffixUberExample } from '../../utils/mapAffixSuggestions.js'
import { currentServer } from '../../utils/serverContext.js'
import { catalogSearchText } from '../../utils/localizedCatalog.js'
import { compileCompactExpressions, escapeRegexText } from './compactExpression.js'
import {
  expandCnMapRegexVariants,
  resolveCnMapRegexFallback
} from '../../../shared/mapAffixCnAliases.js'
import { finalizeRegex, quotedToken, REGEX_LENGTH_LIMIT } from './regexResult.js'
import { finalizeLocalizedResult, localizedExpression } from './localizedRegex.js'
import {
  RAW_MAP_STATS,
  RAW_MAP_RARITIES,
  rawAffixes,
  normalizeMapRegexAffixId,
  MAP_PRICE_CURRENCIES,
  createDefaultMapRegexConfig,
  cleanMapRegexConfig,
  createDefaultMapRegexPreset,
  cleanMapRegexPresets,
  numericAtLeastPattern,
  numericRangePattern,
  validateMapPriceRange,
  generateMapPriceExpression
} from './mapRegexConfig.js'

export {
  REGEX_LENGTH_LIMIT,
  normalizeMapRegexAffixId,
  MAP_PRICE_CURRENCIES,
  createDefaultMapRegexConfig,
  cleanMapRegexConfig,
  createDefaultMapRegexPreset,
  cleanMapRegexPresets,
  numericAtLeastPattern,
  numericRangePattern,
  validateMapPriceRange,
  generateMapPriceExpression
}

const mapCorpusEntries = [
  ...RAW_MAP_STATS.map(item => ({ id: `stat:${item.id}`, source: item.label, variants: [item.sample], fallbackExpression: item.label })),
  ...RAW_MAP_RARITIES.map(item => ({ id: `rarity:${item.id}`, source: item.text, variants: [item.text], fallbackExpression: escapeRegexText(item.text) })),
  { id: 'state:corrupted', source: '已腐化', variants: ['已腐化'], fallbackExpression: '已腐化' },
  ...rawAffixes.map(item => ({
    id: `affix:${item.id}`,
    source: item.example,
    variants: expandCnMapRegexVariants(item.variants),
    fallbackExpression: resolveCnMapRegexFallback(item.value, escapeRegexText(item.value))
  }))
]
const compactExpressions = compileCompactExpressions(mapCorpusEntries)

const CN_MAP_COMPACT_EXPRESSIONS = Object.freeze(Object.fromEntries(compactExpressions))

const CN_MAP_REGEX_CORPUS = Object.freeze(mapCorpusEntries.map(entry => Object.freeze({
  id: entry.id,
  variants: Object.freeze([...entry.variants])
})))

const CN_MAP_REGEX_STATS = Object.freeze(RAW_MAP_STATS.map(item => Object.freeze({
  id: item.id,
  label: item.label,
  expression: `${compactExpressions.get(`stat:${item.id}`)}.*`,
  compactExpression: compactExpressions.get(`stat:${item.id}`),
  suffix: '%'
})))

const CN_MAP_RARITY_OPTIONS = Object.freeze(RAW_MAP_RARITIES.map(item => Object.freeze({
  id: item.id,
  label: item.label,
  expression: compactExpressions.get(`rarity:${item.id}`)
})))

const CN_MAP_CORRUPTED_EXPRESSION = compactExpressions.get('state:corrupted')

const CN_MAP_REGEX_AFFIXES = Object.freeze(rawAffixes.map(item => Object.freeze({
  id: item.id,
  value: item.value,
  example: item.example,
  ...(item.uberExample ? { uberExample: item.uberExample } : {}),
  variants: Object.freeze([...item.variants]),
  compactExpression: compactExpressions.get(`affix:${item.id}`),
  affixType: item.affixType,
  tags: Object.freeze([...item.tags]),
  regions: Object.freeze([...item.regions])
})))

const catalogs = new Map([['zh-CN', { expressions: CN_MAP_COMPACT_EXPRESSIONS, corpus: CN_MAP_REGEX_CORPUS, stats: CN_MAP_REGEX_STATS, rarities: CN_MAP_RARITY_OPTIONS, corrupted: CN_MAP_CORRUPTED_EXPRESSION, affixes: CN_MAP_REGEX_AFFIXES }]])

export function mapRegexCatalog(language = currentServer.language) {
  if (catalogs.has(language)) return catalogs.get(language)
  if (language !== 'en') throw new Error('不支持的客户端语言')
  const stats = [
    ['rarity', '物品稀有度', 'Item Rarity'], ['atlasDrops', '星界掉落', 'Atlas Drops'],
    ['packSize', '怪物群大小', 'Monster Pack Size'], ['threads', '更多丝线', 'More Threads'],
    ['maps', '更多地图', 'More Maps'], ['currency', '更多通货', 'More Currency'], ['quality', '地图品质', 'Quality']
  ].map(([id, label, text]) => ({ id, label, text, sample: `${text}: +80%` }))
  const rarities = [['normal', '普通', 'Normal'], ['magic', '魔法', 'Magic'], ['rare', '稀有', 'Rare']].map(([id, label, name]) => ({ id, label, text: `Rarity: ${name}` }))
  const numericShape = text => text.replace(/\(-([\d.]+)[—–-]-([\d.]+)\)/g, '-($1—$2)').replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
  const numericToken = '\\(?[+\\-]?\\d+(?:\\.\\d+)?(?:[—–-][+\\-]?\\d+(?:\\.\\d+)?)?\\)?'
  const entries = [
    ...stats.map(stat => ({ id: `stat:${stat.id}`, source: `${stat.text}:`, variants: [stat.sample], fallbackExpression: escapeRegexText(`${stat.text}:`) })),
    ...rarities.map(item => ({ id: `rarity:${item.id}`, source: item.text, variants: [item.text], fallbackExpression: `^${escapeRegexText(item.text)}$` })),
    { id: 'state:corrupted', source: 'Corrupted', variants: ['Corrupted'], fallbackExpression: '^Corrupted$' },
    ...internationalMapData.atlas.map(item => ({ id: `affix:${item.id}`, source: item.example, variants: item.variants, fallbackExpression: `^${numericShape(item.example).split('#').map(escapeRegexText).join(numericToken)}$` }))
  ]
  const expressions = compileCompactExpressions(entries, { language: 'en' })
  const catalog = {
    expressions: Object.freeze(Object.fromEntries(expressions)), corpus: entries.map(entry => ({ id: entry.id, variants: entry.variants })),
    stats: stats.map(stat => ({ id: stat.id, label: stat.label, text: stat.text, expression: `${escapeRegexText(stat.text)}:[ \\t+]*`, compactExpression: expressions.get(`stat:${stat.id}`), suffix: '%' })),
    rarities: rarities.map(item => ({ ...item, expression: expressions.get(`rarity:${item.id}`) })),
    corrupted: expressions.get('state:corrupted'),
    affixes: internationalMapData.atlas.map(item => {
      const uberExample = resolveMapAffixUberExample(item, 'en')
      return {
        ...item,
        ...(uberExample ? { uberExample } : {}),
        regions: ['atlas'],
        compactExpression: expressions.get(`affix:${item.id}`)
      }
    })
  }
  catalogs.set(language, catalog)
  return catalog
}

const currentCatalog = mapRegexCatalog()
export const MAP_COMPACT_EXPRESSIONS = currentCatalog.expressions
export const MAP_REGEX_CORPUS = currentCatalog.corpus
export const MAP_REGEX_STATS = currentCatalog.stats
export const MAP_RARITY_OPTIONS = currentCatalog.rarities
export const MAP_CORRUPTED_EXPRESSION = currentCatalog.corrupted
export const MAP_REGEX_AFFIXES = currentCatalog.affixes

export function filterMapRegexAffixes(config, query = '', language = currentServer.language, aliases = null) {
  const keyword = query.trim().toLocaleLowerCase('zh-CN')
  const types = config?.affixTypes || ['prefix', 'suffix']
  return mapRegexCatalog(language).affixes
    .filter(item => item.affixType === 'mixed' || types.includes(item.affixType))
    .filter(item => !keyword || catalogSearchText([item.value, item.example, item.uberExample, ...(item.variants || []), ...(item.tags || [])].filter(Boolean), aliases).includes(keyword))
}

export function mapRegexLocalizationTexts() {
  const catalog = mapRegexCatalog('en')
  return [...catalog.stats.map(stat => `${stat.text}:`), ...catalog.rarities.map(item => item.text), 'Corrupted', ...catalog.affixes.flatMap(item => [item.value, item.example, item.uberExample, ...(item.variants || [])].filter(Boolean))]
}

export function generateMapRegex(rawConfig, language = currentServer.language, aliases = null) {
  const config = cleanMapRegexConfig(rawConfig, language)
  const catalog = mapRegexCatalog(language)
  const tokens = []
  let includeCount = 0
  let excludeCount = 0
  const missing = []
  const statExpressions = catalog.stats.filter(stat => config.stats[stat.id].enabled).map(stat => {
    includeCount += 1
    const localized = localizedExpression(stat.expression, [`${stat.text}:`], aliases, { suffix: '[ \\t+]*' })
    if (aliases && !localized.mapped) missing.push(stat.label)
    return `${localized.expression}${numericAtLeastPattern(config.stats[stat.id].value, config.numericMode)}${stat.suffix}`
  })
  if (statExpressions.length) {
    if (config.statMatch === 'any') tokens.push(quotedToken(statExpressions.join('|')))
    else tokens.push(...statExpressions.map(expression => quotedToken(expression)))
  }

  const rarityExpressions = catalog.rarities.filter(item => config.rarity.selectedIds.includes(item.id)).map(item => {
    const localized = localizedExpression(item.expression, [item.text], aliases)
    if (aliases && !localized.mapped) missing.push(item.label)
    return localized.expression
  })
  if (rarityExpressions.length) {
    tokens.push(quotedToken(rarityExpressions.join('|'), config.rarity.mode === 'exclude'))
    if (config.rarity.mode === 'exclude') excludeCount += rarityExpressions.length
    else includeCount += rarityExpressions.length
  }
  if (config.corrupted.enabled) {
    const localized = localizedExpression(catalog.corrupted, ['Corrupted'], aliases)
    if (aliases && !localized.mapped) missing.push('腐化状态')
    tokens.push(quotedToken(localized.expression, config.corrupted.mode === 'exclude'))
    if (config.corrupted.mode === 'exclude') excludeCount += 1
    else includeCount += 1
  }

  const priceExpression = generateMapPriceExpression(config.priceRange)
  if (priceExpression) {
    tokens.push(quotedToken(priceExpression))
    includeCount += 1
  }

  const expressionForIds = ids => ids.map(id => {
    const item = catalog.affixes.find(item => item.id === id)
    if (!item) return null
    const localized = localizedExpression(item.compactExpression, [item.value, item.example, ...(item.variants || [])], aliases)
    if (aliases && !localized.mapped) missing.push(item.value)
    return localized.expression
  }).filter(Boolean)
  const included = expressionForIds(config.includeAffixIds)
  const excluded = expressionForIds(config.excludeAffixIds)
  if (included.length) {
    if (config.affixMatch === 'all') tokens.push(...included.map(expression => quotedToken(expression)))
    else tokens.push(quotedToken(included.join('|')))
    includeCount += included.length
  }
  if (excluded.length) {
    tokens.push(quotedToken(excluded.join('|'), true))
    excludeCount += excluded.length
  }
  return finalizeLocalizedResult(finalizeRegex(tokens, { includeCount, excludeCount }), missing, Boolean(aliases))
}
