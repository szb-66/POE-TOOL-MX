import { BEAST_CROSS_SERVER_ENTRIES, BEAST_NAMES } from './beastData.js'
import internationalMapData from '../../data/internationalMapData.js'
import { currentServer } from '../../utils/serverContext.js'
import { cleanMapRegexConfig } from './mapRegexConfig.js'

export const CN_NAME_TO_CANONICAL_ID = new Map(BEAST_CROSS_SERVER_ENTRIES.map(entry => [entry.cnName, entry.id]))
export const EN_NAME_TO_CANONICAL_ID = new Map(BEAST_CROSS_SERVER_ENTRIES.map(entry => [entry.enName, entry.id]))

export function normalizeBeastRegexId(id) {
  const key = String(id || '').trim()
  if (!key) return ''
  return CN_NAME_TO_CANONICAL_ID.get(key) || EN_NAME_TO_CANONICAL_ID.get(key) || key
}

const ALL_VALID_BEAST_IDS = new Set([
  ...BEAST_NAMES.map(name => CN_NAME_TO_CANONICAL_ID.get(name) || name),
  ...internationalMapData.beasts.map(beast => beast.id)
])
const uniqueNormalizedIds = value => [...new Set(Array.isArray(value) ? value.map(normalizeBeastRegexId).filter(id => ALL_VALID_BEAST_IDS.has(id)) : [])]

export function createDefaultBeastRegexConfig() {
  return { priceRange: { min: null, max: null, currencies: [] }, includeIds: [], excludeIds: [] }
}

export function cleanBeastRegexConfig(value, language = currentServer.language) {
  const source = value && typeof value === 'object' ? value : {}
  const excludeIds = uniqueNormalizedIds(source.excludeIds)
  return {
    priceRange: cleanMapRegexConfig(source, language).priceRange,
    includeIds: uniqueNormalizedIds(source.includeIds).filter(id => !excludeIds.includes(id)),
    excludeIds
  }
}

export function createDefaultBeastRegexPreset(id = 'default', name = '默认预设') {
  return { id, name, beastRegex: createDefaultBeastRegexConfig() }
}

export function cleanBeastRegexPresets(value) {
  const ids = new Set()
  const presets = (Array.isArray(value) ? value : []).filter(raw => raw && typeof raw === 'object').map((raw, index) => ({
    id: typeof raw.id === 'string' && raw.id ? raw.id : `beast_regex_${index}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '预设',
    beastRegex: cleanBeastRegexConfig(raw.beastRegex)
  })).filter(preset => !ids.has(preset.id) && ids.add(preset.id))
  if (!ids.has('default')) presets.unshift(createDefaultBeastRegexPreset())
  return presets
}
