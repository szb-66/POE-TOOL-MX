import { pobLocalizer } from './localizer.js'
import {
  extractRetainableModsForSlot,
  loadCnTradeCatalog,
  loadEnglishTradeCatalog
} from './slotMods.js'
import { resolveTradeCategoryForSlot } from './tradeAdvisor.js'
import { resolveWatchersEyeModCatalogInfo } from './watchersEye.js'

const STATUS_MAP = Object.freeze({
  instant: 'securable',
  online: 'online',
  any: 'any'
})

const SUBSTITUTE_DEFAULT_SCALE = 0.82

const FLASK_NAME_RE = /Flask$/i
const ABYSS_JEWEL_BASE_RE = /(?:Murderous|Searching|Hypnotic|Ghastly)\s+Eye\s+Jewel/i
const CLUSTER_JEWEL_BASE_RE = /Cluster\s+Jewel/i
const DISCRETE_PRESERVE_RE = /to Level of|additional Curse|additional Target|Abyssal Socket|maximum (?:Fire|Cold|Lightning|Chaos|all Elemental) Resistance|maximum number of|Endurance Charges|Frenzy Charges|Power Charges/i

function cleanUniqueHeaderNames(nameEn = '', baseNameEn = '') {
  const rawName = String(nameEn || '').trim()
  const [firstPart, secondPart] = rawName.includes(',')
    ? rawName.split(',').map(s => s.trim())
    : [rawName, '']
  return {
    uniqueNameEn: firstPart,
    baseNameEn: String(baseNameEn || secondPart || '').trim()
  }
}

function inferCategoryForReferenceItem({ slotName = '', itemType = '', baseNameEn = '', subType = '' }) {
  if (subType === 'flask' || /^Flask\s+\d+$/i.test(String(slotName || '')) || FLASK_NAME_RE.test(baseNameEn)) {
    return 'flask'
  }
  if (subType === 'jewel' || /^Jewel\s+\d+$/i.test(String(slotName || '')) || /Abyssal Socket/i.test(String(slotName || ''))) {
    if (ABYSS_JEWEL_BASE_RE.test(baseNameEn) || /Abyssal Socket/i.test(String(slotName || ''))) {
      return 'jewel.abyss'
    }
    if (CLUSTER_JEWEL_BASE_RE.test(baseNameEn)) {
      return 'jewel.cluster'
    }
    return 'jewel.base'
  }
  return resolveTradeCategoryForSlot(slotName, itemType)
}

export function buildReferenceDirectSearchUrl({ origin = '', league = '', queryPayload = null } = {}) {
  const safeOrigin = String(origin || '').replace(/\/+$/, '')
  const safeLeague = String(league || '').trim()
  if (!safeOrigin || !safeLeague || !queryPayload) return ''
  const encodedQ = encodeURIComponent(JSON.stringify(queryPayload))
  return `${safeOrigin}/trade/search/${encodeURIComponent(safeLeague)}?q=${encodedQ}`
}

/**
 * Scale a reference rare mod's numerical roll into a realistic substitute lower bound
 * (default 82%, i.e., within 80%~85%), keeping small discrete integer breakpoints (+1/+2 gems,
 * +1 max res, sockets, etc.) unreduced so the substitute preserves the core item structure.
 */
export function scaleSubstituteMinValue(value, textEn = '', scaleFactor = SUBSTITUTE_DEFAULT_SCALE) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  if (num <= 3 && Number.isInteger(num) && DISCRETE_PRESERVE_RE.test(String(textEn || ''))) {
    return num
  }
  if (num <= 2 && Number.isInteger(num)) {
    return num
  }
  const safeScale = Math.min(0.85, Math.max(0.8, Number(scaleFactor) || SUBSTITUTE_DEFAULT_SCALE))
  const scaled = Math.floor(num * safeScale)
  return Math.max(1, scaled)
}

/**
 * Build an official PoE Trade search payload for an exact Reference Unique item
 * (Unique equipment, Unique jewel, or Unique flask) on either CN or International server.
 */
export function buildReferenceUniqueTradeQuery({
  nameEn = '',
  baseNameEn = '',
  slotName = '',
  itemType = '',
  subType = '',
  modsEn = [],
  serverId = 'cn',
  language = '',
  statusOption = 'instant',
  intlCatalog = null,
  cnCatalog = null
} = {}) {
  const resolvedLang = language || (serverId === 'cn' ? 'zh-CN' : 'en')
  const { uniqueNameEn, baseNameEn: cleanBaseEn } = cleanUniqueHeaderNames(nameEn, baseNameEn)
  if (!uniqueNameEn) return null

  let queryName = uniqueNameEn
  let queryType = cleanBaseEn
  if (resolvedLang === 'zh-CN') {
    const zhName = pobLocalizer.itemName(uniqueNameEn)
    if (!zhName || !/[\u4e00-\u9fff]/.test(zhName)) {
      return null
    }
    queryName = zhName
    const zhBase = cleanBaseEn ? pobLocalizer.itemName(cleanBaseEn) : ''
    queryType = zhBase && /[\u4e00-\u9fff]/.test(zhBase) ? zhBase : ''
  }

  const statFilters = []
  // For Watcher's Eye unique jewels, preserve the reference aura mods in the exact search
  if (/^Watcher'?s Eye$/i.test(uniqueNameEn) && Array.isArray(modsEn) && modsEn.length && (intlCatalog || cnCatalog)) {
    const seenIds = new Set()
    for (const line of modsEn) {
      if (!/while affected by/i.test(String(line || ''))) continue
      const resolved = resolveWatchersEyeModCatalogInfo(
        { rolledLine: line, template: line },
        { intlCatalog, cnCatalog, serverId: resolvedLang === 'zh-CN' ? 'cn' : 'international' }
      )
      if (resolved.queryable && resolved.statId && !seenIds.has(resolved.statId)) {
        seenIds.add(resolved.statId)
        statFilters.push({ id: resolved.statId })
      }
    }
  }

  const category = inferCategoryForReferenceItem({
    slotName,
    itemType,
    baseNameEn: cleanBaseEn,
    subType
  })
  const typeFilters = { rarity: { option: 'unique' } }
  if (category && (subType === 'flask' || subType === 'jewel')) {
    typeFilters.category = { option: category }
  }

  const query = {
    status: { option: STATUS_MAP[statusOption] || 'securable' },
    name: queryName,
    stats: [{ type: 'and', filters: statFilters }],
    filters: {
      type_filters: {
        filters: typeFilters
      },
      trade_filters: {
        filters: {
          sale_type: { option: 'priced' }
        }
      }
    }
  }
  if (queryType) {
    query.type = queryType
  }

  return {
    query,
    sort: { price: 'asc' }
  }
}

function scoreRareModPriority(mod) {
  let priority = 10
  if (mod.recommendedRetain) priority += 50
  if (mod.sourceType === 'fractured') priority += 12
  if (mod.sourceType === 'explicit') priority += 10
  if (mod.sourceType === 'crafted') priority -= 8
  if (mod.sourceType === 'implicit') priority -= 4
  if (mod.hasValue && Number(mod.currentValue) > 0) priority += 8
  const text = String(mod.textEn || '')
  if (/\+\d+\s+to\s+Level\s+of/i.test(text)) priority += 40
  if (/chance to Suppress Spell Damage/i.test(text)) priority += 28
  if (/Critical Strike Multiplier|Damage over Time Multiplier/i.test(text)) priority += 24
  if (/increased (?:Attack|Cast|Movement) Speed/i.test(text)) priority += 22
  if (/increased (?:Spell|Physical|Elemental|Chaos|Minion).*Damage|Adds \d+ to \d+/i.test(text)) priority += 20
  if (/to maximum (?:Life|Energy Shield)/i.test(text)) priority += 18
  if (/Resistance/i.test(text)) priority += 14
  if (/to (?:Strength|Dexterity|Intelligence|all Attributes)/i.test(text)) priority += 12
  return priority
}

function buildStatFilterEntry(id, scaledMin, valueMultiplier = 1, weight = null) {
  const value = {}
  if (scaledMin != null && Number.isFinite(Number(scaledMin))) {
    if (valueMultiplier === -1) value.max = -Number(scaledMin)
    else value.min = Number(scaledMin)
  }
  if (weight != null && Number.isFinite(Number(weight))) {
    value.weight = Number(weight)
  }
  return Object.keys(value).length > 0 ? { id, value } : { id }
}

/**
 * Build an official PoE Trade search payload for a Rare substitute ("搜市集平替")
 * by extracting queryable core mods via slotMods + dual-server catalogs and scaling
 * numeric roll floors to 80%~85% (default 82%).
 */
export function buildReferenceRareSubstituteQuery({
  rawText = '',
  slotName = '',
  itemType = '',
  baseNameEn = '',
  subType = 'slot',
  serverId = 'cn',
  statusOption = 'instant',
  scaleFactor = SUBSTITUTE_DEFAULT_SCALE,
  intlCatalog = null,
  cnCatalog = null
} = {}) {
  const cleanRaw = String(rawText || '').trim()
  if (!cleanRaw || !intlCatalog) return null

  const syntheticSlot = {
    slotName: slotName || (subType === 'jewel' ? 'Jewel 1' : ''),
    equipped: true,
    itemType,
    baseName: baseNameEn,
    raw: cleanRaw
  }
  const extracted = extractRetainableModsForSlot(intlCatalog, syntheticSlot, itemType, cnCatalog, { serverId })
  const candidates = extracted
    .filter(mod =>
      mod &&
      mod.queryable &&
      !mod.synthetic &&
      !mod.isEldritch &&
      mod.sourceType !== 'enchant' &&
      (mod.statId || (Array.isArray(mod.queryIds) && mod.queryIds.length > 0))
    )
    .map(mod => ({
      ...mod,
      priority: scoreRareModPriority(mod),
      scaledMin: mod.hasValue ? scaleSubstituteMinValue(mod.currentValue, mod.textEn, scaleFactor) : null
    }))
    .sort((a, b) => b.priority - a.priority)

  // Deduplicate by primary statId and cap to top 6 core mods so trade search stays realistic
  const picked = []
  const seenStatIds = new Set()
  for (const mod of candidates) {
    const primaryId = mod.statId || mod.queryIds?.[0]
    if (!primaryId || seenStatIds.has(primaryId)) continue
    seenStatIds.add(primaryId)
    picked.push(mod)
    if (picked.length >= 6) break
  }

  if (!picked.length) return null

  const category = inferCategoryForReferenceItem({
    slotName,
    itemType,
    baseNameEn,
    subType
  })

  // Structure-critical mods (up to 2) go into `and`/`count` hard filters;
  // all core mods enter a `weight` group with scaled substitute floors (82%) to rank best matches first.
  const hardMods = picked.filter(m => m.recommendedRetain || m.priority >= 50).slice(0, 2)
  const hardModKeys = new Set(hardMods.map(m => m.modKey))

  const weightFilters = []
  for (const mod of picked) {
    const primaryId = mod.statId || mod.queryIds?.[0]
    if (!primaryId) continue
    const weight = hardModKeys.has(mod.modKey) ? 2 : 1
    weightFilters.push(buildStatFilterEntry(primaryId, mod.scaledMin, mod.valueMultiplier, weight))
  }

  const statGroups = []
  if (weightFilters.length) {
    statGroups.push({
      type: 'weight',
      value: { min: Math.max(1, Math.min(weightFilters.length, Math.ceil(weightFilters.length * 0.6))) },
      filters: weightFilters
    })
  }

  const andFilters = []
  const countGroups = []
  for (const mod of hardMods) {
    const ids = Array.isArray(mod.queryIds) && mod.queryIds.length
      ? mod.queryIds
      : (mod.statId ? [mod.statId] : [])
    if (!ids.length) continue
    if (ids.length === 1) {
      andFilters.push(buildStatFilterEntry(ids[0], mod.scaledMin, mod.valueMultiplier))
    } else {
      countGroups.push({
        type: 'count',
        value: { min: 1 },
        filters: ids.map(id => buildStatFilterEntry(id, mod.scaledMin, mod.valueMultiplier))
      })
    }
  }
  if (andFilters.length) {
    statGroups.push({ type: 'and', filters: andFilters })
  }
  for (const cg of countGroups) {
    statGroups.push(cg)
  }

  const queryPayload = {
    query: {
      status: { option: STATUS_MAP[statusOption] || 'securable' },
      stats: statGroups,
      filters: {
        type_filters: {
          filters: {
            category: { option: category },
            rarity: { option: 'nonunique' }
          }
        },
        trade_filters: {
          filters: {
            sale_type: { option: 'priced' }
          }
        }
      }
    },
    sort: weightFilters.length ? { 'statgroup.0': 'desc' } : { price: 'asc' }
  }

  return {
    queryPayload,
    matchedMods: picked.map(m => ({
      statId: m.statId || m.queryIds?.[0] || '',
      textZh: m.textZh || m.textEn,
      originalValue: m.currentValue,
      scaledMin: m.scaledMin
    })),
    matchedModCount: picked.length
  }
}

/**
 * Load both catalogs once and build a unified trade search specification for a reference item.
 */
export async function loadReferenceTradeCatalogs({ intlCatalog = null, cnCatalog = null } = {}) {
  const [resolvedIntl, resolvedCn] = await Promise.all([
    intlCatalog ? Promise.resolve(intlCatalog) : loadEnglishTradeCatalog().catch(() => null),
    cnCatalog ? Promise.resolve(cnCatalog) : loadCnTradeCatalog().catch(() => null)
  ])
  return { intlCatalog: resolvedIntl, cnCatalog: resolvedCn }
}

export function buildReferenceTradeSearchSpec({
  isUnique = false,
  isCluster = false,
  subType = 'slot',
  slotName = '',
  itemType = '',
  nameEn = '',
  baseNameEn = '',
  rawText = '',
  modsEn = [],
  server = null,
  league = '',
  statusOption = 'instant',
  intlCatalog = null,
  cnCatalog = null
} = {}) {
  if (!['slot', 'jewel', 'flask'].includes(subType)) return null
  if (isCluster && !isUnique) return null

  const serverId = server?.id === 'international' ? 'international' : 'cn'
  const language = server?.language || (serverId === 'cn' ? 'zh-CN' : 'en')
  const origin = server?.origin || (serverId === 'cn' ? 'https://poe.game.qq.com' : 'https://www.pathofexile.com')
  const targetLeague = String(league || '').trim() || 'Standard'

  if (isUnique) {
    const queryPayload = buildReferenceUniqueTradeQuery({
      nameEn,
      baseNameEn,
      slotName,
      itemType,
      subType,
      modsEn,
      serverId,
      language,
      statusOption,
      intlCatalog,
      cnCatalog
    })
    if (!queryPayload) return null
    return {
      kind: 'unique',
      buttonLabel: '搜市集同款',
      queryPayload,
      directUrl: buildReferenceDirectSearchUrl({ origin, league: targetLeague, queryPayload }),
      matchedModCount: queryPayload.query.stats?.[0]?.filters?.length || 0,
      summaryZh: `按${serverId === 'cn' ? '国服' : '国际服'}精确暗金名称直达在售搜索`,
      queryable: true
    }
  }

  // Non-unique regular flask: no need to construct rare mod substitute query
  if (subType === 'flask') return null

  const subRes = buildReferenceRareSubstituteQuery({
    rawText,
    slotName,
    itemType,
    baseNameEn,
    subType,
    serverId,
    statusOption,
    intlCatalog,
    cnCatalog
  })
  if (!subRes?.queryPayload) return null

  return {
    kind: 'rare_substitute',
    buttonLabel: '搜市集平替',
    queryPayload: subRes.queryPayload,
    directUrl: buildReferenceDirectSearchUrl({ origin, league: targetLeague, queryPayload: subRes.queryPayload }),
    matchedModCount: subRes.matchedModCount,
    matchedMods: subRes.matchedMods,
    summaryZh: `提取 ${subRes.matchedModCount} 条核心词缀（数值按 82% 折算平替下限）`,
    queryable: true
  }
}
