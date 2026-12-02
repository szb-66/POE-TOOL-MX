import { BEAST_NAMES } from './beastData.js'
import internationalMapData from '../../data/internationalMapData.js'
import { currentServer } from '../../utils/serverContext.js'
import { compileCompactExpressions, escapeRegexText } from './compactExpression.js'
import { generateMapPriceExpression } from './mapRegexConfig.js'
import { finalizeRegex, quotedToken } from './regexResult.js'
import { finalizeLocalizedResult, localizedExpression } from './localizedRegex.js'
import {
  CN_NAME_TO_CANONICAL_ID,
  normalizeBeastRegexId,
  createDefaultBeastRegexConfig,
  cleanBeastRegexConfig,
  createDefaultBeastRegexPreset,
  cleanBeastRegexPresets
} from './beastRegexConfig.js'

export {
  normalizeBeastRegexId,
  createDefaultBeastRegexConfig,
  cleanBeastRegexConfig,
  createDefaultBeastRegexPreset,
  cleanBeastRegexPresets
}

const chineseExpressions = compileCompactExpressions(BEAST_NAMES.map(name => ({
  id: CN_NAME_TO_CANONICAL_ID.get(name) || name,
  source: name,
  variants: [name],
  fallbackExpression: `^${escapeRegexText(name)}$`
})), { minimumHanLength: 1 })
const catalogs = new Map([['zh-CN', BEAST_NAMES.map(name => {
  const id = CN_NAME_TO_CANONICAL_ID.get(name) || name
  return { id, name, expression: chineseExpressions.get(id) }
})]])
export function beastRegexOptions(language = currentServer.language) {
  if (catalogs.has(language)) return catalogs.get(language)
  if (language !== 'en') throw new Error('不支持的客户端语言')
  const expressions = compileCompactExpressions(internationalMapData.beasts.map(beast => ({
    id: beast.id, source: beast.name, variants: [beast.name], fallbackExpression: `^${escapeRegexText(beast.name)}$`
  })), { language: 'en' })
  const options = internationalMapData.beasts.map(beast => ({ ...beast, expression: expressions.get(beast.id) }))
  catalogs.set(language, options)
  return options
}
export const BEAST_REGEX_OPTIONS = beastRegexOptions()

export function generateBeastRegex(value, language = currentServer.language, aliases = null) {
  const config = cleanBeastRegexConfig(value, language)
  const options = beastRegexOptions(language)
  const missing = []
  const expressions = new Map(options.map(beast => {
    const localized = localizedExpression(beast.expression, [beast.name], aliases)
    if (aliases && !localized.mapped && [...config.includeIds, ...config.excludeIds].includes(beast.id)) missing.push(beast.name)
    return [beast.id, localized.expression]
  }))
  const includedExprs = config.includeIds.map(id => expressions.get(id)).filter(Boolean)
  const excludedExprs = config.excludeIds.map(id => expressions.get(id)).filter(Boolean)
  const price = generateMapPriceExpression(config.priceRange)
  return finalizeLocalizedResult(finalizeRegex([
    quotedToken(price),
    quotedToken(includedExprs.join('|')),
    quotedToken(excludedExprs.join('|'), true)
  ], { includeCount: includedExprs.length + Number(Boolean(price)), excludeCount: excludedExprs.length }), missing, Boolean(aliases))
}
