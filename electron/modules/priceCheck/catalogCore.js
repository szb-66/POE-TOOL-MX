import { deepClone } from '../../../shared/deepClone.js'
import { enrichOfficialItemsWithImages, enrichInternationalItemsWithImages } from './uniqueItemSnapshotCore.js'
import { createVersionedPseudoRules } from './pseudoRules.js'
import {
  CHART_BASE_TYPES,
  CHART_REGION_ALIASES_VERSION,
  chartRegionByType
} from './chartRegions.js'

export const TRADE_CATALOG_SCHEMA_VERSION = 5
export const TRADE_CATALOG_STALE_MS = 180 * 24 * 60 * 60 * 1000

export const VERSIONED_UNQUERYABLE_STATS = Object.freeze(
  ['3.29', '3.30.0'].map(gameVersion => Object.freeze({
    provider: 'poe-cn',
    gameVersion,
    id: 'implicit.stat_1571797746',
    reason: '与有效过滤项重复，已有官方查询稳定返回零结果的记录'
  }))
)

const compact = (value) => String(value || '').replace(/\s+/g, ' ').trim()
const BROKEN_MARKUP_MATCHER_RE = /<[a-zA-Z][a-zA-Z0-9_]*>|\}/
const isUsableMatcher = (value) => {
  const matcher = compact(value)
  return Boolean(matcher) && !BROKEN_MARKUP_MATCHER_RE.test(matcher)
}
const officialMatcherAliases = (value) => {
  const matcher = compact(value)
  const clipboard = matcher.replace(/\s*(?:\((?:Local|区域)\)|（区域）)\s*$/i, '').trim()
  return [...new Set([matcher, clipboard].filter(isUsableMatcher))]
}
const matcherIndexKey = (value) => compact(value)
  .replace(/\d+(?:\.\d+)?/g, '#')
  .replace(/[+-]#/g, '#')
// These are the stat namespaces currently exposed by the official PoE 1 trade API.
// Keep the universal namespace set independent from client language.
const SUPPORTED_STAT_TYPES = new Set([
  'crafted', 'crucible', 'delve', 'enchant', 'explicit', 'fractured', 'imbued',
  'implicit', 'mercenary', 'pseudo', 'sanctum', 'scourge', 'ultimatum', 'veiled'
])
const MERGE_STRATEGIES = new Set(['sum', 'max'])
const RESOLVER_ARRAY_FIELDS = ['categories', 'modifierNames', 'tagsAny', 'tagsAll', 'textIncludes']
const catalogMatcherIndexes = new WeakMap()
const catalogEquivalenceIndexes = new WeakMap()
const catalogUnavailableStatIds = new WeakMap()
const WEAPON_CATEGORY_PATTERN = /(?:弓|剑|细剑|斧|锤|权杖|短杖|法杖|匕首|爪|长杖|战杖|钓竿|鱼竿|武器|Bow|Sword|Rapier|Axe|Mace|Sceptre|Wand|Dagger|Claw|Staves|Staff|Warstaves|Warstaff|Fishing Rod|Weapon)/i
const ARMOUR_CATEGORY_PATTERN = /(?:胸甲|头盔|头部|手套|鞋子|长靴|靴子|盾|Body Armour|Helmet|Gloves|Boots|Shield)/i
const SHIELD_BLOCK_STAT = 'stat_4253454700'
const STAFF_BLOCK_STAT = 'stat_1001829678'
const SHIELD_SUFFIX_PATTERN = /\s*(?:\((?:Shields|护盾)\)|（护盾）)\s*$/i
const STAFF_SUFFIX_PATTERN = /\s*(?:\((?:Staves|长杖)\)|（长杖）)\s*$/i
const SHIELD_CATEGORY_PATTERN = /^(?:盾|盾牌|Shields?)$/i
const STAFF_CATEGORY_PATTERN = /^(?:长杖|战杖|Staves|Staff|Warstaves|Warstaff)$/i

const WEAPON_LOCAL_STAT_SUFFIXES = new Set([
  'stat_210067635',  // 攻击速度加快 #% (区域)
  'stat_691932474',  // +# 命中值 (区域)
  'stat_1940865751', // 附加 # - # 基础物理伤害 (区域)
  'stat_3336890334', // 附加 # - # 基础闪电伤害 (区域)
  'stat_1037193709', // 附加 # - # 基础冰霜伤害 (区域)
  'stat_709508406',  // 附加 # - # 基础火焰伤害 (区域)
  'stat_2223678961', // 附加 # - # 基础混沌伤害 (区域)
  'stat_55876295',   // 物理攻击伤害的 #% 会转化为生命偷取 (区域)
  'stat_3885634897', // 击中时有 #% 的几率使目标中毒 (区域)
  'stat_669069897'   // 物理攻击伤害的 #% 转化为魔力偷取 (区域)
])

const ARMOUR_LOCAL_STAT_SUFFIXES = new Set([
  'stat_4052037485', // +# 最大能量护盾 (区域)
  'stat_4015621042', // 该装备的能量护盾提高 #% (区域)
  'stat_3321629045', // 该装备的护甲与能量护盾提高 #% (区域)
  'stat_1062208444', // 该装备的护甲提高 #% (区域)
  'stat_124859000',  // 该装备的闪避值提高 #% (区域)
  'stat_1999113824', // 该装备的闪避与能量护盾提高 #% (区域)
  'stat_53045048',   // +# 点闪避值 (区域)
  'stat_2451402625', // 该装备的护甲与闪避提高 #% (区域)
  'stat_3484657501', // +# 护甲 (区域)
  'stat_3523867985'  // 该装备的护甲、闪避和能量护盾提高 #% (区域)
])

// PoE 3.25 怒火重做后，旧版固定 1 点怒火的古灵手套基底被现行 # 点怒火词缀替代；
// 中文下两者在数值为 1 时文案重合，仅当成对同时命中时优先保留现行词缀（英文原句仍各自精确匹配）。
const SUPERSEDED_LEGACY_CATALOG_STAT_PAIRS = new Map([
  ['implicit.stat_2802161115', 'implicit.stat_2676601655'],
  ['implicit.stat_996960575', 'implicit.stat_2206516141'],
  ['implicit.stat_1774362541', 'implicit.stat_3344624374']
])

export function isCatalogEntryAvailableForProvider(catalog, entry) {
  if (!entry || typeof entry !== 'object') return false
  const provider = compact(catalog?.provider)
  const availability = compact(entry.availability)
  if (!availability) return true
  if (provider === 'poe-cn') return availability !== 'international'
  if (provider === 'poe-international') return availability !== 'cn'
  return true
}

export function resolveStatLocalDomain(statId) {
  const raw = compact(statId)
  const dot = raw.indexOf('.')
  const suffix = dot >= 0 ? raw.slice(dot + 1) : raw
  if (WEAPON_LOCAL_STAT_SUFFIXES.has(suffix)) return 'weapon'
  if (ARMOUR_LOCAL_STAT_SUFFIXES.has(suffix)) return 'armour'
  if (suffix === SHIELD_BLOCK_STAT) return 'shield'
  if (suffix === STAFF_BLOCK_STAT) return 'staff'
  return 'any'
}

export function resolveItemLocalDomain(context = {}) {
  const explicit = compact(context?.localDomain)
  if (explicit === 'weapon' || explicit === 'armour' || explicit === 'none' || explicit === 'any') {
    return explicit
  }
  const category = compact(context?.category)
  if (category) {
    if (WEAPON_CATEGORY_PATTERN.test(category)) return 'weapon'
    if (ARMOUR_CATEGORY_PATTERN.test(category)) return 'armour'
    return 'none'
  }
  if (context?.localItem === true) return 'any'
  if (context?.localItem === false) return 'none'
  return ''
}

export function isTradeStatId(id, type = '') {
  const value = compact(id)
  const expectedType = compact(type)
  if (expectedType && !SUPPORTED_STAT_TYPES.has(expectedType)) return false
  if (!/^[a-z][a-z0-9_]*\.[a-z0-9_]+(?:\|\d+)*$/.test(value)) return false
  return !expectedType || value.startsWith(`${expectedType}.`)
}

function statIds(entry) {
  return Object.entries(entry?.ids || {}).flatMap(([type, value]) => {
    const ids = Array.isArray(value) ? value : [value]
    return ids.map(compact).filter(Boolean).map((id) => ({ type, id }))
  })
}

function assertUnique(values, label) {
  const seen = new Set()
  for (const value of values) {
    if (seen.has(value)) throw new Error(`交易目录存在重复${label}：${value}`)
    seen.add(value)
  }
}

const officialTextSignature = (value) => compact(value).normalize('NFKC')
const placeholderSignature = (value) => (officialTextSignature(value).match(/#/g) || []).length

function stableGroupKey(type, text, valueArity) {
  const source = `${type}\u0000${officialTextSignature(text)}\u0000${valueArity}`
  let hash = 2166136261
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `poe-cn:${type}:${(hash >>> 0).toString(16).padStart(8, '0')}:${valueArity}`
}

export function createStatEquivalenceGroups(payload) {
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方词缀目录响应结构无效')
  const groups = new Map()
  for (const group of payload.result) {
    for (const entry of group?.entries || []) {
      const text = compact(entry?.text)
      const textSignature = officialTextSignature(text)
      const type = compact(entry?.type || group?.id)
      const id = compact(entry?.id)
      if (!text || !SUPPORTED_STAT_TYPES.has(type) || !isTradeStatId(id, type)) continue
      if (!officialMatcherAliases(text).length) continue
      const valueArity = placeholderSignature(text)
      const identity = `${type}\u0000${textSignature}\u0000${valueArity}`
      const record = groups.get(identity) || { type, text, valueArity, ids: new Set() }
      if (text.localeCompare(record.text, 'zh-CN') < 0) record.text = text
      record.ids.add(id)
      groups.set(identity, record)
    }
  }
  return [...groups.values()]
    .filter(({ ids }) => ids.size > 1)
    .map(({ type, text, valueArity, ids }) => ({
      key: stableGroupKey(type, text, valueArity),
      type,
      text,
      valueArity,
      ids: [...ids].sort((a, b) => a.localeCompare(b, 'en'))
    }))
    .sort((a, b) => a.key.localeCompare(b.key, 'en'))
}

function getUnavailableStatIdSet(catalog) {
  if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.stats)) return null
  let cached = catalogUnavailableStatIds.get(catalog)
  if (cached) return cached
  const available = new Set()
  const all = new Set()
  for (const entry of catalog.stats) {
    const ok = isCatalogEntryAvailableForProvider(catalog, entry)
    for (const rawIds of Object.values(entry?.ids || {})) {
      for (const id of Array.isArray(rawIds) ? rawIds : [rawIds]) {
        const identity = compact(id)
        if (!identity) continue
        all.add(identity)
        if (ok) available.add(identity)
      }
    }
  }
  cached = new Set()
  for (const id of all) {
    if (!available.has(id)) cached.add(id)
  }
  catalogUnavailableStatIds.set(catalog, cached)
  return cached
}

export function isCatalogStatQueryable(catalog, id, provider = catalog?.provider, gameVersion = catalog?.gameVersion, entry = null) {
  const identity = compact(id)
  if (!identity) return false
  if (entry && !isCatalogEntryAvailableForProvider(catalog, entry)) return false
  if (!entry) {
    const unavailable = getUnavailableStatIdSet(catalog)
    if (unavailable?.has(identity)) return false
  }
  return !(catalog?.unqueryableStats || []).some((record) => (
    compact(record?.provider) === compact(provider) &&
    compact(record?.gameVersion) === compact(gameVersion) &&
    compact(record?.id) === identity
  ))
}

function buildEquivalenceIndex(catalog) {
  let index = catalogEquivalenceIndexes.get(catalog)
  if (index) return index
  index = new Map()
  for (const group of catalog?.statEquivalenceGroups || []) {
    for (const id of group.ids) {
      for (const matcher of officialMatcherAliases(group.text)) {
        index.set(`${group.type}\u0000${id}\u0000${matcherIndexKey(officialTextSignature(matcher))}`, group)
      }
    }
  }
  catalogEquivalenceIndexes.set(catalog, index)
  return index
}

function chartDisplayName(entry) {
  return compact(entry?.text).match(/Chart\s*[（(](.+?)[）)]/)?.[1] || ''
}

export function enrichTradeCatalogChartRegions(catalog) {
  const next = deepClone(catalog)
  next.chartRegionAliasesVersion = CHART_REGION_ALIASES_VERSION
  next.items = (next.items || []).map((entry) => {
    const type = compact(entry.baseType || entry.type)
    const region = entry.discriminator === 'chart' ? chartRegionByType(type) : null
    const displayName = entry.discriminator === 'chart'
      ? (region?.displayName || chartDisplayName(entry))
      : ''
    if (displayName) {
      return {
        ...entry,
        category: 'chart',
        displayName,
        aliases: [...new Set([...(region?.aliases || []), displayName].map(compact).filter(Boolean))]
      }
    }
    if (CHART_BASE_TYPES.includes(type)) return { ...entry, category: 'chart' }
    return entry
  })
  return next
}

export function resolveChartRegion(catalog, value) {
  const key = compact(value).replace(/\s+/g, '').toLowerCase()
  if (!key) return null
  const matches = (catalog?.items || []).filter((entry) => {
    if (entry.category !== 'chart' || entry.discriminator !== 'chart') return false
    const staticRegion = chartRegionByType(compact(entry.baseType || entry.type))
    const allAliases = [
      entry.displayName,
      chartDisplayName(entry),
      ...(entry.aliases || []),
      ...(staticRegion?.aliases || [])
    ]
    return allAliases.some((alias) => compact(alias).replace(/\s+/g, '').toLowerCase() === key)
  })
  if (matches.length !== 1) return null
  const entry = matches[0]
  const staticRegion = chartRegionByType(compact(entry.baseType || entry.type))
  return {
    type: compact(entry.baseType || entry.type),
    displayName: compact(entry.displayName || staticRegion?.displayName || chartDisplayName(entry)),
    aliases: [...new Set([...(entry.aliases || []), ...(staticRegion?.aliases || [])])]
  }
}

export function applyCatalogPatch(baseCatalog, patch) {
  if (!baseCatalog || typeof baseCatalog !== 'object') return baseCatalog
  if (!patch || typeof patch !== 'object') return { ...baseCatalog }

  const next = { ...baseCatalog }

  // 1. addItems & addChartRegions
  const addItems = Array.isArray(patch.addItems) ? patch.addItems : []
  const addChartRegions = patch.addChartRegions && typeof patch.addChartRegions === 'object' && !Array.isArray(patch.addChartRegions)
    ? patch.addChartRegions
    : null
  if (addItems.length || (addChartRegions && Object.keys(addChartRegions).length)) {
    const items = Array.isArray(baseCatalog.items) ? baseCatalog.items.slice() : []
    const itemKeyIndex = new Map()
    const itemIdentityIndex = new Map()
    items.forEach((entry, idx) => {
      const k = compact(entry?.key)
      if (k) itemKeyIndex.set(k, idx)
      const baseType = compact(entry?.baseType || entry?.type)
      const name = compact(entry?.name)
      const disc = compact(entry?.discriminator)
      itemIdentityIndex.set(`${entry?.unique === true ? 'unique' : 'base'}\u0000${name}\u0000${baseType}\u0000${disc}`, idx)
    })

    for (let i = 0; i < addItems.length; i += 1) {
      const raw = addItems[i]
      if (!raw || typeof raw !== 'object') continue
      const baseType = compact(raw.baseType || raw.type)
      const unique = raw.unique === true
      const name = compact(raw.name) || (unique ? '' : baseType)
      if (!name || !baseType) continue
      const discriminator = compact(raw.discriminator || raw.disc)
      const identity = `${unique ? 'unique' : 'base'}\u0000${name}\u0000${baseType}\u0000${discriminator}`
      const existingById = itemIdentityIndex.get(identity)
      const rawKey = compact(raw.key)
      const existingByKey = rawKey ? itemKeyIndex.get(rawKey) : undefined
      const existingIdx = existingByKey != null ? existingByKey : existingById
      const existing = existingIdx != null ? items[existingIdx] : null
      const key = existingByKey != null
        ? rawKey
        : (existingById != null ? existing.key : (rawKey || `patch-item-${items.length + 1}-${baseType}`))
      const queryName = typeof raw.queryName === 'string' && compact(raw.queryName) ? raw.queryName : ''
      const queryType = typeof raw.queryType === 'string' && compact(raw.queryType) ? raw.queryType : ''
      const rawCategory = compact(raw.category)
      const record = {
        ...raw,
        key,
        name,
        baseType,
        text: raw.text != null
          ? compact(raw.text)
          : (existing ? existing.text : compact(unique ? `${name} ${baseType}` : baseType)),
        discriminator,
        category: rawCategory || existing?.category || '',
        unique
      }
      if (queryName) record.queryName = queryName
      else delete record.queryName
      if (queryType) record.queryType = queryType
      else delete record.queryType
      if (existingIdx != null) {
        items[existingIdx] = { ...existing, ...record }
      } else {
        const idx = items.length
        items.push(record)
        itemKeyIndex.set(key, idx)
        itemIdentityIndex.set(identity, idx)
      }
    }

    if (addChartRegions) {
      for (const [regionTypeRaw, spec] of Object.entries(addChartRegions)) {
        const regionType = compact(regionTypeRaw)
        if (!regionType || !spec) continue
        const displayName = typeof spec === 'string' ? compact(spec) : compact(spec.displayName)
        const extraAliases = typeof spec === 'object' && Array.isArray(spec.aliases)
          ? spec.aliases.map(compact).filter(Boolean)
          : []
        const aliases = [...new Set([...extraAliases, ...(displayName ? [displayName] : [])])]
        if (!displayName && !aliases.length) continue

        const existingIndex = items.findIndex((entry) => (
          entry?.discriminator === 'chart' && compact(entry.baseType || entry.type) === regionType
        ))
        if (existingIndex >= 0) {
          const existing = items[existingIndex]
          const nextDisplayName = displayName || compact(existing.displayName)
          const mergedAliases = [...new Set([
            ...(existing.aliases || []),
            ...aliases,
            ...(nextDisplayName ? [nextDisplayName] : [])
          ].map(compact).filter(Boolean))]
          items[existingIndex] = {
            ...existing,
            category: 'chart',
            displayName: nextDisplayName,
            aliases: mergedAliases
          }
        } else if (displayName) {
          items.push({
            key: `patch-chart-${regionType}`,
            name: regionType,
            baseType: regionType,
            text: `Chart (${displayName})`,
            discriminator: 'chart',
            category: 'chart',
            unique: false,
            displayName,
            aliases
          })
        }
      }
    }
    next.items = items
  }

  // 2. addStats & patchStats
  const addStats = Array.isArray(patch.addStats) ? patch.addStats : []
  const patchStats = Array.isArray(patch.patchStats) ? patch.patchStats : []
  if (addStats.length || patchStats.length) {
    const stats = Array.isArray(baseCatalog.stats) ? baseCatalog.stats.slice() : []
    const indexByKey = new Map()
    const indexByIdentity = new Map()
    const indexById = new Map()

    const registerStat = (entry, idx) => {
      const k = compact(entry?.key)
      if (k) indexByKey.set(k, idx)
      for (const { type, id } of statIds(entry)) {
        indexByIdentity.set(`${type}\u0000${id}`, idx)
        if (!indexById.has(id)) indexById.set(id, [])
        const list = indexById.get(id)
        if (!list.includes(idx)) list.push(idx)
      }
    }
    stats.forEach(registerStat)

    for (let i = 0; i < addStats.length; i += 1) {
      const raw = addStats[i]
      if (!raw || typeof raw !== 'object') continue
      const matchers = [...new Set((raw.matchers || []).map(compact).filter(isUsableMatcher))]
      if (!matchers.length) continue
      const validIds = {}
      const collectedIdentities = []
      for (const [rawType, rawVal] of Object.entries(raw.ids || {})) {
        const type = compact(rawType)
        if (!SUPPORTED_STAT_TYPES.has(type)) continue
        const idList = (Array.isArray(rawVal) ? rawVal : [rawVal])
          .map(compact)
          .filter((id) => isTradeStatId(id, type))
        if (!idList.length) continue
        validIds[type] = idList.length === 1 && !Array.isArray(rawVal) ? idList[0] : idList
        for (const id of idList) collectedIdentities.push(`${type}\u0000${id}`)
      }
      if (!collectedIdentities.length) continue

      const negatedMatchers = [...new Set(
        (raw.negatedMatchers || []).map(compact).filter((m) => matchers.includes(m))
      )]

      const existingIdx = (compact(raw.key) && indexByKey.has(compact(raw.key)))
        ? indexByKey.get(compact(raw.key))
        : collectedIdentities.map((idKey) => indexByIdentity.get(idKey)).find((idx) => idx != null)

      if (existingIdx != null) {
        const current = stats[existingIdx]
        const mergedMatchers = [...new Set([...(current.matchers || []), ...matchers])]
        const mergedNegated = [...new Set([
          ...(current.negatedMatchers || []),
          ...negatedMatchers
        ].filter((m) => mergedMatchers.includes(m)))]
        const mergedIds = { ...(current.ids || {}) }
        for (const [type, val] of Object.entries(validIds)) {
          const prev = mergedIds[type]
          if (!prev) {
            mergedIds[type] = val
          } else {
            const combined = [...new Set([
              ...(Array.isArray(prev) ? prev : [prev]),
              ...(Array.isArray(val) ? val : [val])
            ])]
            mergedIds[type] = combined.length === 1 ? combined[0] : combined
          }
        }
        const mergedRefs = [...new Set([
          ...(current.refs || []),
          ...(Array.isArray(raw.refs) ? raw.refs.map(compact).filter(Boolean) : [])
        ])]
        const updated = {
          ...current,
          matchers: mergedMatchers,
          ids: mergedIds,
          ...(mergedNegated.length ? { negatedMatchers: mergedNegated } : {}),
          ...(mergedRefs.length ? { refs: mergedRefs } : {})
        }
        stats[existingIdx] = updated
        registerStat(updated, existingIdx)
      } else {
        const firstIdentity = collectedIdentities[0].replace('\u0000', '-').replace(/[^a-z0-9]+/gi, '-')
        let key = compact(raw.key) || `patch-stat-${firstIdentity}`
        let suffix = 2
        while (indexByKey.has(key)) {
          key = `${compact(raw.key) || `patch-stat-${firstIdentity}`}-${suffix}`
          suffix += 1
        }
        const record = {
          ...raw,
          key,
          label: compact(raw.label) || matchers[0].replaceAll('#', '数值'),
          matchers,
          ids: validIds,
          ...(negatedMatchers.length ? { negatedMatchers } : {})
        }
        if (!negatedMatchers.length) delete record.negatedMatchers
        const idx = stats.length
        stats.push(record)
        registerStat(record, idx)
      }
    }

    for (const raw of patchStats) {
      if (!raw || typeof raw !== 'object') continue
      const targetId = compact(raw.id)
      const targetKey = compact(raw.key)
      const appendMatchers = (raw.appendMatchers || []).map(compact).filter(isUsableMatcher)
      const appendNegated = (raw.appendNegatedMatchers || []).map(compact).filter(Boolean)
      const appendRefs = (raw.appendRefs || []).map(compact).filter(Boolean)
      if (!appendMatchers.length && !appendNegated.length && !appendRefs.length) continue

      const targetIndices = new Set()
      if (targetKey && indexByKey.has(targetKey)) targetIndices.add(indexByKey.get(targetKey))
      if (targetId && indexById.has(targetId)) {
        for (const idx of indexById.get(targetId)) targetIndices.add(idx)
      }
      for (const idx of targetIndices) {
        const current = stats[idx]
        const mergedMatchers = [...new Set([...(current.matchers || []), ...appendMatchers])]
        const mergedNegated = [...new Set([
          ...(current.negatedMatchers || []),
          ...appendNegated
        ].filter((m) => mergedMatchers.includes(m)))]
        const mergedRefs = [...new Set([...(current.refs || []), ...appendRefs])]
        stats[idx] = {
          ...current,
          matchers: mergedMatchers,
          ...(mergedNegated.length ? { negatedMatchers: mergedNegated } : {}),
          ...(mergedRefs.length ? { refs: mergedRefs } : {})
        }
      }
    }

    next.stats = stats
  }

  // 3. addUnqueryableStats
  const addUnqueryableStats = Array.isArray(patch.addUnqueryableStats) ? patch.addUnqueryableStats : []
  if (addUnqueryableStats.length) {
    const existing = Array.isArray(baseCatalog.unqueryableStats) ? baseCatalog.unqueryableStats.slice() : []
    const seen = new Set(existing.map((entry) => (
      `${compact(entry?.provider)}\u0000${compact(entry?.gameVersion)}\u0000${compact(entry?.id)}`
    )))
    for (const raw of addUnqueryableStats) {
      if (!raw || typeof raw !== 'object') continue
      const id = compact(raw.id)
      if (!id || !isTradeStatId(id)) continue
      const provider = compact(raw.provider) || compact(baseCatalog.provider) || 'poe-cn'
      const gameVersion = compact(raw.gameVersion) || compact(baseCatalog.gameVersion)
      const reason = compact(raw.reason) || '云端规则补丁标记为不可查'
      if (!gameVersion) continue
      const key = `${provider}\u0000${gameVersion}\u0000${id}`
      if (seen.has(key)) continue
      seen.add(key)
      existing.push({ provider, gameVersion, id, reason })
    }
    next.unqueryableStats = existing
  }

  // 4. addCurrencyLabels
  const addCurrencyLabels = patch.addCurrencyLabels && typeof patch.addCurrencyLabels === 'object' && !Array.isArray(patch.addCurrencyLabels)
    ? patch.addCurrencyLabels
    : null
  if (addCurrencyLabels && Object.keys(addCurrencyLabels).length) {
    const mergedLabels = { ...(baseCatalog.currencyLabels || {}) }
    for (const [idRaw, labelRaw] of Object.entries(addCurrencyLabels)) {
      const id = compact(idRaw)
      const label = compact(labelRaw)
      if (id && label) mergedLabels[id] = label
    }
    next.currencyLabels = mergedLabels
  }

  return next
}

export function validateTradeCatalog(catalog) {
  if (!catalog || typeof catalog !== 'object') throw new Error('交易目录不是对象')
  if (catalog.chartRegionAliasesVersion !== CHART_REGION_ALIASES_VERSION) {
    catalog = enrichTradeCatalogChartRegions(catalog)
  }
  if (catalog.schemaVersion !== TRADE_CATALOG_SCHEMA_VERSION) {
    throw new Error(`交易目录 schema 不兼容：${catalog.schemaVersion}`)
  }
  if (catalog.game !== 'poe1' || !['zh-CN', 'en'].includes(catalog.locale)) throw new Error('交易目录游戏或语言无效')
  if (!catalog.gameVersion || !Number.isFinite(Date.parse(catalog.generatedAt))) throw new Error('交易目录版本元数据缺失')
  if (!Array.isArray(catalog.items) || !Array.isArray(catalog.stats) || !Array.isArray(catalog.pseudoRules) ||
      !Array.isArray(catalog.statEquivalenceGroups) || !Array.isArray(catalog.unqueryableStats)) {
    throw new Error('交易目录记录结构无效')
  }
  if (!compact(catalog.provider)) throw new Error('交易目录 Provider 缺失')
  if (!compact(catalog.pseudoRuleVersion) || !compact(catalog.pseudoRuleSource?.commit) || !compact(catalog.pseudoRuleSource?.file)) {
    throw new Error('交易目录综合规则版本元数据缺失')
  }

  assertUnique(catalog.items.map((entry) => compact(entry.key || `${entry.name}:${entry.baseType || entry.type || ''}:${entry.discriminator || ''}`)), '物品键')
  for (const entry of catalog.items) {
    if (!compact(entry.name) || !compact(entry.baseType || entry.type)) throw new Error('交易目录物品缺少名称或底材')
    if (entry.queryName != null && (typeof entry.queryName !== 'string' || !compact(entry.queryName))) {
      throw new Error(`交易目录物品 ${entry.key} 的官方查询名称无效`)
    }
    if (entry.queryType != null && (typeof entry.queryType !== 'string' || !compact(entry.queryType))) {
      throw new Error(`交易目录物品 ${entry.key} 的官方查询底材无效`)
    }
    if (entry.aliases != null && (!Array.isArray(entry.aliases) || entry.aliases.some((alias) => !compact(alias)))) {
      throw new Error(`交易目录物品 ${entry.key} 的别名无效`)
    }
    if (entry.discriminator === 'chart' && (
      entry.category !== 'chart' || !compact(entry.displayName) || !entry.aliases?.length
    )) throw new Error(`交易目录海图区域 ${entry.key} 元数据无效`)
  }
  const chartAliases = catalog.items.flatMap((entry) => entry.discriminator === 'chart'
    ? (entry.aliases || []).map((alias) => compact(alias).replace(/\s+/g, ''))
    : [])
  assertUnique(chartAliases, '海图区域别名')
  assertUnique(catalog.stats.map((entry) => compact(entry.key)), '词缀键')
  const statIdentities = []
  for (const entry of catalog.stats) {
    if (!entry.key || !Array.isArray(entry.matchers) || !entry.matchers.length) throw new Error('交易目录词缀缺少 matcher')
    if (entry.negatedMatchers != null && (
      !Array.isArray(entry.negatedMatchers) ||
      entry.negatedMatchers.some((matcher) => !compact(matcher))
    )) throw new Error(`交易目录词缀 ${entry.key} 的负向 matcher 无效`)
    if (entry.negatedMatchers && entry.negatedMatchers.length !== new Set(entry.negatedMatchers.map(compact)).size) {
      throw new Error(`交易目录词缀 ${entry.key} 的负向 matcher 重复`)
    }
    const matcherSet = new Set(entry.matchers.map(compact))
    if ((entry.negatedMatchers || []).some((matcher) => !matcherSet.has(compact(matcher)))) {
      throw new Error(`交易目录词缀 ${entry.key} 的负向 matcher 必须属于同一词缀的 matcher 集合`)
    }
    const ids = statIds(entry)
    if (!ids.length || ids.some(({ type, id }) => !SUPPORTED_STAT_TYPES.has(type) || !isTradeStatId(id, type))) {
      throw new Error(`交易目录词缀 ${entry.key} 的 stat ID 无效`)
    }
    if (entry.categories != null && (!Array.isArray(entry.categories) || entry.categories.some((value) => !compact(value)))) {
      throw new Error(`交易目录词缀 ${entry.key} 的类别无效`)
    }
    if (entry.refs != null && (!Array.isArray(entry.refs) || entry.refs.some((value) => !compact(value)))) {
      throw new Error(`交易目录词缀 ${entry.key} 的稳定 ref 无效`)
    }
    if (entry.refs && entry.refs.length !== new Set(entry.refs).size) throw new Error(`交易目录词缀 ${entry.key} 的稳定 ref 重复`)
    if (entry.merge != null && !MERGE_STRATEGIES.has(entry.merge)) {
      throw new Error(`交易目录词缀 ${entry.key} 的合并策略无效`)
    }
    if (entry.resolver != null && (
      typeof entry.resolver !== 'object' || Array.isArray(entry.resolver) ||
      RESOLVER_ARRAY_FIELDS.some((field) => entry.resolver[field] != null && (
        !Array.isArray(entry.resolver[field]) || entry.resolver[field].some((value) => !compact(value))
      ))
    )) throw new Error(`交易目录词缀 ${entry.key} 的 resolver 无效`)
    statIdentities.push(...ids.map(({ type, id }) => `${type}\u0000${id}`))
    for (const matcher of entry.matchers) {
      const key = compact(matcher)
      if (!key) throw new Error(`交易目录 matcher 无效：${matcher}`)
    }
  }
  assertUnique(statIdentities, '词缀类型 ID')
  const statIdentitySet = new Set(statIdentities)
  assertUnique(catalog.statEquivalenceGroups.map((group) => compact(group?.key)), '词缀等价组键')
  for (const group of catalog.statEquivalenceGroups) {
    if (!compact(group?.key) || !SUPPORTED_STAT_TYPES.has(compact(group?.type)) || !compact(group?.text) ||
        !Number.isInteger(group?.valueArity) || group.valueArity < 0 || !Array.isArray(group?.ids) || group.ids.length < 2) {
      throw new Error('交易目录词缀等价组结构无效')
    }
    if (group.valueArity !== placeholderSignature(group.text)) throw new Error(`交易目录词缀等价组 ${group.key} 占位结构无效`)
    const sortedIds = [...group.ids].sort((a, b) => a.localeCompare(b, 'en'))
    if (group.ids.some((id, index) => id !== sortedIds[index])) throw new Error(`交易目录词缀等价组 ${group.key} 成员未稳定排序`)
    for (const id of group.ids) {
      if (!isTradeStatId(id, group.type) || !statIdentitySet.has(`${group.type}\u0000${id}`)) {
        throw new Error(`交易目录词缀等价组 ${group.key} 成员无效：${id}`)
      }
    }
  }
  assertUnique(catalog.unqueryableStats.map((entry) => `${compact(entry?.provider)}\u0000${compact(entry?.gameVersion)}\u0000${compact(entry?.id)}`), '不可查询词缀标记')
  for (const entry of catalog.unqueryableStats) {
    const type = compact(entry?.id).split('.')[0]
    if (!compact(entry?.provider) || !compact(entry?.gameVersion) || !compact(entry?.reason)) {
      throw new Error('交易目录不可查询词缀版本元数据缺失')
    }
    if (!isTradeStatId(entry.id, type) || !statIdentitySet.has(`${type}\u0000${entry.id}`)) {
      throw new Error(`交易目录不可查询词缀 ${entry.id} 成员无效`)
    }
  }
  assertUnique(catalog.pseudoRules.map((rule) => compact(rule?.target)), '综合规则目标')
  for (const [index, rule] of catalog.pseudoRules.entries()) {
    if (!compact(rule?.target) || !Array.isArray(rule?.sources) || !rule.sources.length) {
      throw new Error(`交易目录综合规则 ${index + 1} 结构无效`)
    }
    if (rule.sources.some((source) => !compact(source?.ref) || (
      source.multiplier != null && !Number.isFinite(source.multiplier)
    ))) throw new Error(`交易目录综合规则 ${rule.target} 的来源无效`)
  }
  return catalog
}

export function auditPseudoRules(catalog) {
  const refs = new Map()
  for (const entry of catalog.stats || []) {
    for (const ref of entry.refs || []) {
      const records = refs.get(ref) || []
      records.push(...statIds(entry).map(({ type, id }) => ({ type, id, key: entry.key })))
      refs.set(ref, records)
    }
  }
  const missingTargets = []
  const ambiguousTargets = []
  const invalidTargetNamespaces = []
  const missingSources = []
  const rules = []
  for (const rule of catalog.pseudoRules || []) {
    const allTargets = refs.get(rule.target) || []
    const targets = allTargets.filter(({ type }) => type === 'pseudo')
    const targetIds = [...new Set(targets.map(({ id }) => id))]
    const absentSources = rule.sources.map(({ ref }) => ref).filter((ref) => !refs.has(ref))
    if (!targetIds.length) missingTargets.push(rule.target)
    if (targetIds.length > 1) ambiguousTargets.push(rule.target)
    if (!targets.length && allTargets.some(({ type }) => type !== 'pseudo')) invalidTargetNamespaces.push(rule.target)
    missingSources.push(...absentSources)
    rules.push({ target: rule.target, targetId: targetIds.length === 1 ? targetIds[0] : null, missingSources: absentSources })
  }
  return {
    version: catalog.pseudoRuleVersion,
    total: (catalog.pseudoRules || []).length,
    usable: rules.filter(({ targetId }) => targetId).length,
    missingTargets: [...new Set(missingTargets)],
    ambiguousTargets: [...new Set(ambiguousTargets)],
    invalidTargetNamespaces: [...new Set(invalidTargetNamespaces)],
    missingSources: [...new Set(missingSources)],
    rules
  }
}

export function tradeCatalogStatus(catalog, now = Date.now()) {
  const generatedAt = Date.parse(catalog.generatedAt)
  return {
    schemaVersion: catalog.schemaVersion,
    gameVersion: catalog.gameVersion,
    locale: catalog.locale,
    generatedAt: catalog.generatedAt,
    stale: now - generatedAt > TRADE_CATALOG_STALE_MS,
    counts: {
      items: catalog.items.length,
      stats: catalog.stats.length,
      currencies: Object.keys(catalog.currencyLabels || {}).length,
      equivalenceGroups: catalog.statEquivalenceGroups.length,
      unqueryableStats: catalog.unqueryableStats.filter((entry) => (
        entry.provider === catalog.provider && entry.gameVersion === catalog.gameVersion
      )).length
    },
    sources: [...(catalog.sources || [])]
  }
}

export function officialCurrencyLabels(payload) {
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方静态交易目录响应结构无效')
  const labels = new Map()
  for (const group of payload.result) {
    for (const entry of group?.entries || []) {
      const id = compact(entry?.id)
      const label = compact(entry?.text)
      if (id && label && !labels.has(id)) labels.set(id, label)
    }
  }
  return Object.fromEntries([...labels].sort(([a], [b]) => a.localeCompare(b, 'en')))
}

function officialItems(payload, uniqueItemCatalog = null) {
  if (!payload) return []
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方物品目录响应结构无效')
  const items = []
  const seen = new Set()
  for (const group of payload.result) {
    const category = compact(group?.id)
    for (const entry of group?.entries || []) {
      const rawBaseType = typeof entry?.type === 'string' ? entry.type : ''
      const baseType = compact(rawBaseType)
      const unique = entry?.flags?.unique === true
      const rawName = typeof entry?.name === 'string' ? entry.name : ''
      const name = compact(rawName) || (unique ? '' : baseType)
      if (!name || !baseType) continue
      const discriminator = compact(entry?.disc)
      const identity = `${unique ? 'unique' : 'base'}\u0000${name}\u0000${baseType}\u0000${discriminator}`
      if (seen.has(identity)) continue
      seen.add(identity)
      items.push({
        key: `official-item-${items.length + 1}`,
        name,
        baseType,
        ...(rawName && rawName !== name ? { queryName: rawName } : {}),
        ...(rawBaseType && rawBaseType !== baseType ? { queryType: rawBaseType } : {}),
        text: compact(entry?.text),
        discriminator,
        category,
        unique
      })
    }
  }
  const enrichedItems = enrichTradeCatalogChartRegions({ items }).items
  return enrichOfficialItemsWithImages(enrichedItems, uniqueItemCatalog)
}

export function createOfficialTradeCatalog(baseCatalog, payload, now = Date.now(), itemsPayload = null, uniqueItemCatalog = null) {
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方词缀目录响应结构无效')
  const stats = []
  const byIdentity = new Map()
  for (const group of payload.result) {
    for (const entry of group?.entries || []) {
      const matcher = compact(entry?.text)
      const type = compact(entry?.type || group?.id)
      const id = compact(entry?.id)
      if (!matcher || !SUPPORTED_STAT_TYPES.has(type)) continue
      if (!isTradeStatId(id, type)) continue
      const aliases = officialMatcherAliases(matcher)
      if (!aliases.length) continue
      const identity = `${type}\u0000${id}`
      const existing = byIdentity.get(identity)
      if (existing) {
        existing.matchers = [...new Set([...existing.matchers, ...aliases])]
        existing.local ||= /(?:\((?:Local|区域)\)|（区域）)$/i.test(matcher)
        continue
      }
      const record = {
        key: `official-${type}-${id.replace(/[^a-z0-9]+/gi, '-')}`,
        label: matcher.replaceAll('#', '数值'),
        matchers: aliases,
        ids: { [type]: id },
        ...(/(?:\((?:Local|区域)\)|（区域）)$/i.test(matcher) ? { local: true } : {}),
        availability: 'cn'
      }
      byIdentity.set(identity, record)
      stats.push(record)
    }
  }
  const officialPrimaryKeyOwners = new Map()
  for (const record of stats) {
    const primaryAliases = officialMatcherAliases(record.matchers?.[0] || '')
    for (const { type, id } of statIds(record)) {
      for (const alias of primaryAliases) {
        const ownerKey = `${type}\u0000${matcherIndexKey(alias)}`
        let owners = officialPrimaryKeyOwners.get(ownerKey)
        if (!owners) {
          owners = new Set()
          officialPrimaryKeyOwners.set(ownerKey, owners)
        }
        owners.add(id)
      }
    }
  }
  const canMergeBaseAlias = (official, type, id, alias) => {
    const ownerKey = `${type}\u0000${matcherIndexKey(alias)}`
    const owners = officialPrimaryKeyOwners.get(ownerKey)
    if (!owners || owners.has(id)) return true
    // 0-占位符极值别名挂在带 # 的数值词缀上（如「免疫晕眩」挂在「#% 几率避免被晕眩」上）属于 PoE 真实合法文案
    if (placeholderSignature(alias) === 0 && placeholderSignature(official.matchers?.[0] || '') > 0) {
      return true
    }
    // 盾牌/长杖格挡词缀去掉 (护盾)/(长杖) 括号后缀后的自身别名应保留
    const statSuffix = id.includes('.') ? id.slice(id.indexOf('.') + 1) : id
    if (statSuffix === SHIELD_BLOCK_STAT || statSuffix === STAFF_BLOCK_STAT) {
      const stripBlockQualifier = (value) => compact(value)
        .replace(SHIELD_SUFFIX_PATTERN, '')
        .replace(STAFF_SUFFIX_PATTERN, '')
        .trim()
      if (matcherIndexKey(stripBlockQualifier(alias)) === matcherIndexKey(stripBlockQualifier(official.matchers?.[0] || ''))) {
        return true
      }
    }
    // 若该别名命中另一条官方词缀主文案，但二者是双向本地/全局同名对，则允许合并
    const siblingIds = [...owners]
    const allSameLocalPair = siblingIds.every((otherId) => {
      const other = byIdentity.get(`${type}\u0000${otherId}`)
      return other && Boolean(other.local) !== Boolean(official.local)
    })
    if (allSameLocalPair) return true
    return false
  }
  for (const entry of baseCatalog.stats) {
    for (const { type, id } of statIds(entry)) {
      const official = byIdentity.get(`${type}\u0000${id}`)
      if (official) {
        const extraMatchers = entry.matchers
          .map(compact)
          .filter((matcher) => isUsableMatcher(matcher) && canMergeBaseAlias(official, type, id, matcher))
        official.matchers = [...new Set([
          ...official.matchers,
          ...extraMatchers
        ])]
        if (entry.negatedMatchers?.length) {
          official.negatedMatchers = [...new Set([
            ...(official.negatedMatchers || []),
            ...entry.negatedMatchers.map(compact).filter((matcher) => official.matchers.includes(matcher))
          ])]
        }
        official.local ||= Boolean(entry.local)
        if (entry.availability === 'international' || entry.availability === 'both') official.availability = 'both'
        if (entry.categories) official.categories = deepClone(entry.categories)
        if (entry.merge) official.merge = entry.merge
        if (entry.resolver) official.resolver = deepClone(entry.resolver)
        if (entry.refs?.length) official.refs = [...new Set([...(official.refs || []), ...entry.refs.map(compact).filter(Boolean)])]
      }
    }
  }
  if (stats.length < 100) throw new Error('腾讯官方词缀目录记录数异常')
  const retainedIdentities = new Set(stats.flatMap(statIds).map(({ type, id }) => `${type}\u0000${id}`))
  const filteredUnqueryable = deepClone(baseCatalog.unqueryableStats || VERSIONED_UNQUERYABLE_STATS)
    .filter((entry) => {
      const type = compact(entry?.id).split('.')[0]
      return retainedIdentities.has(`${type}\u0000${compact(entry?.id)}`)
    })
  const catalog = validateTradeCatalog(enrichTradeCatalogChartRegions({
    ...deepClone(baseCatalog),
    schemaVersion: TRADE_CATALOG_SCHEMA_VERSION,
    provider: compact(baseCatalog.provider) || 'poe-cn',
    statEquivalenceGroups: [],
    unqueryableStats: filteredUnqueryable,
    generatedAt: new Date(now).toISOString(),
    sources: ['腾讯国服官方 /api/trade/data/stats', ...(baseCatalog.sources || [])],
    itemCoverage: itemsPayload ? 'all' : baseCatalog.itemCoverage,
    items: itemsPayload
      ? officialItems(itemsPayload, uniqueItemCatalog)
      : enrichOfficialItemsWithImages(deepClone(baseCatalog.items), uniqueItemCatalog),
    stats
  }))
  return {
    catalog,
    status: {
      ...tradeCatalogStatus(catalog, now),
      provider: 'official',
      degraded: false,
      coverage: auditOfficialTradeCatalog(payload, catalog)
    }
  }
}

export function createCnOfficialTradeCatalog(
  baseCatalog,
  cnStatsPayload,
  now = Date.now(),
  cnItemsPayload = null,
  uniqueItemCatalog = null
) {
  const localized = createOfficialTradeCatalog(
    baseCatalog,
    cnStatsPayload,
    now,
    cnItemsPayload,
    uniqueItemCatalog
  )
  localized.catalog.provider = 'poe-cn'
  localized.catalog.statEquivalenceGroups = createStatEquivalenceGroups(cnStatsPayload)
  const retainedIdentities = new Set(localized.catalog.stats.flatMap(statIds).map(({ type, id }) => `${type}\u0000${id}`))
  localized.catalog.unqueryableStats = deepClone(VERSIONED_UNQUERYABLE_STATS)
    .filter((entry) => retainedIdentities.has(`${compact(entry?.id).split('.')[0]}\u0000${compact(entry?.id)}`))
  localized.catalog = validateTradeCatalog(localized.catalog)
  localized.status = {
    ...tradeCatalogStatus(localized.catalog, now),
    provider: 'official',
    degraded: false,
    coverage: auditOfficialTradeCatalog(cnStatsPayload, localized.catalog)
  }
  return localized
}

export function emptyInternationalTradeCatalog(baseCatalog) {
  return {
    ...deepClone(baseCatalog), provider: 'poe-international', locale: 'en', gameVersion: 'unverified',
    sources: [], items: [], stats: [], pseudoRules: [], statEquivalenceGroups: [], unqueryableStats: [],
    currencyLabels: {}, itemCoverage: 'none'
  }
}

export function applyInternationalPseudoRules(catalog, baseCatalog = null) {
  if (!catalog || catalog.provider !== 'poe-international') return catalog
  const versioned = createVersionedPseudoRules()
  catalog.pseudoRuleVersion = compact(baseCatalog?.pseudoRuleVersion) || versioned.pseudoRuleVersion
  catalog.pseudoRuleSource = deepClone(baseCatalog?.pseudoRuleSource || versioned.pseudoRuleSource)
  catalog.pseudoRules = deepClone(baseCatalog?.pseudoRules?.length ? baseCatalog.pseudoRules : versioned.pseudoRules)

  const refsByIdentity = new Map()
  const enNegatedByIdentity = new Map()
  const addRefs = (identity, refs) => {
    const values = (Array.isArray(refs) ? refs : [refs]).map(compact).filter(Boolean)
    if (!values.length) return
    const current = refsByIdentity.get(identity) || new Set()
    for (const ref of values) current.add(ref)
    refsByIdentity.set(identity, current)
  }
  const addEnNegated = (identity, matchers) => {
    const values = (Array.isArray(matchers) ? matchers : [])
      .map(compact)
      .filter((matcher) => isUsableMatcher(matcher) && !/[\u4e00-\u9fff]/.test(matcher))
    if (!values.length) return
    const current = enNegatedByIdentity.get(identity) || new Set()
    for (const matcher of values) current.add(matcher)
    enNegatedByIdentity.set(identity, current)
  }
  for (const entry of baseCatalog?.stats || []) {
    for (const { type, id } of statIds(entry)) {
      addRefs(`${type}\u0000${id}`, entry.refs)
      addEnNegated(`${type}\u0000${id}`, entry.negatedMatchers)
    }
  }
  const NEGATIVE_POLARITY_WORD_RE = /\b(?:reduced|less|slower|shorter|decreased|fewer|lower|lose)\b/i
  const POSITIVE_POLARITY_WORD_RE = /\b(?:increased|more|faster|longer|greater|higher|gain)\b/i
  const hasSamePolarity = (primary, candidate) => {
    if (!primary || !candidate) return false
    const pNeg = NEGATIVE_POLARITY_WORD_RE.test(primary)
    const pPos = POSITIVE_POLARITY_WORD_RE.test(primary)
    const cNeg = NEGATIVE_POLARITY_WORD_RE.test(candidate)
    const cPos = POSITIVE_POLARITY_WORD_RE.test(candidate)
    return (pNeg && !pPos && cNeg && !cPos) || (pPos && !pNeg && cPos && !cNeg)
  }
  catalog.stats = (catalog.stats || []).map((entry) => {
    const refs = new Set((entry.refs || []).map(compact).filter(Boolean))
    const primaryMatcher = compact(entry.matchers?.[0])
    const primaryKey = matcherIndexKey(primaryMatcher)
    const isInvalidNegation = (matcher) => (
      !isUsableMatcher(matcher) ||
      (Boolean(primaryMatcher) && (
        matcher === primaryMatcher ||
        matcherIndexKey(matcher) === primaryKey ||
        hasSamePolarity(primaryMatcher, matcher)
      ))
    )
    const negated = new Set((entry.negatedMatchers || [])
      .map(compact)
      .filter((matcher) => !isInvalidNegation(matcher)))
    for (const { type, id } of statIds(entry)) {
      const inherited = refsByIdentity.get(`${type}\u0000${id}`)
      if (inherited) for (const ref of inherited) refs.add(ref)
      const inheritedNegated = enNegatedByIdentity.get(`${type}\u0000${id}`)
      if (inheritedNegated) {
        for (const matcher of inheritedNegated) {
          if (!isInvalidNegation(matcher)) negated.add(matcher)
        }
      }
    }
    if (!refs.size) for (const matcher of entry.matchers || []) refs.add(compact(matcher))
    const mergedMatchers = negated.size
      ? [...new Set([...(entry.matchers || []), ...negated])]
      : entry.matchers
    return {
      ...entry,
      ...(mergedMatchers !== entry.matchers ? { matchers: mergedMatchers } : {}),
      ...(negated.size ? { negatedMatchers: [...negated] } : {}),
      ...(refs.size ? { refs: [...refs] } : {})
    }
  })
  return catalog
}

export function createInternationalTradeCatalog(baseCatalog, statsPayload, itemsPayload, staticPayload, gameVersion, now = Date.now(), uniqueItemCatalog = null) {
  if (!gameVersion || gameVersion === 'unverified') throw new Error('请明确指定国际服补丁版本')
  const base = emptyInternationalTradeCatalog(baseCatalog)
  base.gameVersion = String(gameVersion)
  const result = createOfficialTradeCatalog(base, statsPayload, now, itemsPayload)
  result.catalog.provider = 'poe-international'
  result.catalog.locale = 'en'
  result.catalog.items = enrichInternationalItemsWithImages(result.catalog.items, uniqueItemCatalog)
  result.catalog.sources = ['https://www.pathofexile.com/api/trade/data/stats', 'https://www.pathofexile.com/api/trade/data/items', 'https://www.pathofexile.com/api/trade/data/static']
  result.catalog.stats = result.catalog.stats.map(entry => ({ ...entry, availability: 'international' }))
  result.catalog.statEquivalenceGroups = createStatEquivalenceGroups(statsPayload).map(group => ({ ...group, key: group.key.replace(/^poe-cn:/, 'poe-international:') }))
  result.catalog.currencyLabels = officialCurrencyLabels(staticPayload)
  applyInternationalPseudoRules(result.catalog, baseCatalog)
  validateTradeCatalog(result.catalog)
  result.status = { ...result.status, ...tradeCatalogStatus(result.catalog, now) }
  return result
}

export function createLocalizedOfficialTradeCatalog(
  baseCatalog,
  internationalStatsPayload,
  cnStatsPayload,
  now = Date.now(),
  cnItemsPayload = null,
  uniqueItemCatalog = null
) {
  const international = createOfficialTradeCatalog(baseCatalog, internationalStatsPayload, now)
  for (const entry of international.catalog.stats) entry.availability = 'international'
  international.catalog.sources = ['Path of Exile official /api/trade/data/stats']

  const localized = createCnOfficialTradeCatalog(
    international.catalog,
    cnStatsPayload,
    now,
    cnItemsPayload,
    uniqueItemCatalog
  )
  localized.catalog.sources = [
    'Path of Exile official /api/trade/data/stats',
    '腾讯国服官方 /api/trade/data/stats',
    ...(cnItemsPayload ? ['腾讯国服官方 /api/trade/data/items'] : [])
  ]
  localized.status = {
    ...tradeCatalogStatus(localized.catalog, now),
    provider: 'official-localized',
    degraded: false,
    coverage: {
      international: auditOfficialTradeCatalog(internationalStatsPayload, international.catalog),
      cn: auditOfficialTradeCatalog(cnStatsPayload, localized.catalog)
    }
  }
  return localized
}

export function matcherToRegExp(matcher, signedPlus = false) {
  const number = '\\d+(?:\\.\\d+)?'
  let escaped = compact(matcher)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (signedPlus) escaped = escaped.replace(/\\\+#/g, '([+-]' + number + ')')
  escaped = escaped.replaceAll('#', '([-+]?' + number + ')')
    .replace(/\\ /g, '\\s*')
  return new RegExp(`^${escaped}$`)
}

const CLASS_STARTING_MATCHER_SPECS = [
  {
    prefix: "While your Passive Skill Tree connects to a class' starting location, you gain:",
    classPattern: /\b(Marauder|Duelist|Ranger|Shadow|Witch|Templar|Scion):/g,
    format: (className, effect) => `While your Passive Skill Tree connects to the ${className}'s starting location, you gain: ${effect}`
  },
  {
    prefix: '你在天赋树上连接到一个职业的出发位置时，你获得：',
    classPattern: /(野蛮人|决斗者|游侠|暗影|女巫|圣堂武僧|贵族)[：:]/g,
    format: (className, effect) => `你在天赋树上连接到${className}的出发位置时，你获得： ${effect}`
  }
]

function expandCombinedClassStartingMatchers(matcher) {
  const normalized = compact(matcher)
  const derived = []
  for (const spec of CLASS_STARTING_MATCHER_SPECS) {
    if (!normalized.startsWith(spec.prefix)) continue
    const body = normalized.slice(spec.prefix.length).trim()
    const headers = [...body.matchAll(spec.classPattern)]
    if (headers.length < 2) continue
    for (let index = 0; index < headers.length; index++) {
      const className = headers[index][1]
      const start = headers[index].index + headers[index][0].length
      const end = index + 1 < headers.length ? headers[index + 1].index : body.length
      const effect = body.slice(start, end).trim()
      if (effect) derived.push(spec.format(className, effect))
    }
  }
  return derived
}

function buildMatcherIndex(catalog) {
  let index = catalogMatcherIndexes.get(catalog)
  if (index) return index
  index = new Map()
  const add = (entry, matcher, {
    shieldBlockAlias = false,
    staffBlockAlias = false,
    valueless = false,
    officialPrimary = false
  } = {}) => {
    const key = matcherIndexKey(matcher)
    const candidates = index.get(key) || []
    candidates.push({ entry, matcher, shieldBlockAlias, staffBlockAlias, valueless, officialPrimary })
    index.set(key, candidates)
  }
  for (const entry of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) continue
    const primaryAliases = new Set(officialMatcherAliases(entry.matchers?.[0] || ''))
    for (const matcher of entry.matchers || []) {
      const normalizedMatcher = compact(matcher)
      if (!isUsableMatcher(normalizedMatcher)) continue
      const isPrimary = primaryAliases.has(normalizedMatcher)
      add(entry, normalizedMatcher, { officialPrimary: isPrimary })
      if (SHIELD_SUFFIX_PATTERN.test(normalizedMatcher)) {
        const stripped = normalizedMatcher.replace(SHIELD_SUFFIX_PATTERN, '').trim()
        if (isUsableMatcher(stripped)) {
          add(entry, stripped, { shieldBlockAlias: true, officialPrimary: isPrimary })
        }
      }
      if (STAFF_SUFFIX_PATTERN.test(normalizedMatcher)) {
        const stripped = normalizedMatcher.replace(STAFF_SUFFIX_PATTERN, '').trim()
        if (isUsableMatcher(stripped)) {
          add(entry, stripped, { staffBlockAlias: true, officialPrimary: isPrimary })
        }
      }
      for (const expanded of expandCombinedClassStartingMatchers(normalizedMatcher)) {
        add(entry, expanded, { valueless: true, officialPrimary: isPrimary })
      }
    }
  }
  catalogMatcherIndexes.set(catalog, index)
  return index
}

export function warmTradeCatalogIndexes(catalog) {
  if (!catalog || typeof catalog !== 'object') return false
  buildMatcherIndex(catalog)
  buildEquivalenceIndex(catalog)
  return true
}

function candidateLabel(entry, id) {
  const suffix = String(id).split('.').at(-1)
  return `${entry.label || entry.matchers?.[0] || '词缀'} · ${suffix}`
}

function matchesResolver(entry, normalized, context) {
  const resolver = entry.resolver || {}
  const category = compact(context.category)
  const modifierName = compact(context.name)
  const tags = new Set((context.tags || []).map(compact).filter(Boolean))
  const categories = entry.categories || resolver.categories || []
  if (categories.length && category && !categories.includes(category)) return false
  if (resolver.modifierNames?.length && modifierName && !resolver.modifierNames.includes(modifierName)) return false
  if (resolver.tagsAny?.length && tags.size && !resolver.tagsAny.some((tag) => tags.has(tag))) return false
  if (resolver.tagsAll?.length && tags.size && !resolver.tagsAll.every((tag) => tags.has(tag))) return false
  if (resolver.textIncludes?.length && !resolver.textIncludes.every((text) => normalized.includes(text))) return false
  return true
}

export function resolveCatalogStat(catalog, text, type = 'explicit', context = {}) {
  const original = compact(text)
  // 官方 100|# 变体省略概率。仅还原完整旧句，仍由当前目录按来源、冷却和消耗精确匹配。
  const guaranteedTrigger = catalog.locale === 'en' &&
    original === 'Trigger a Socketed Spell when you Use a Skill, with a 8 second Cooldown Spells Triggered this way have 150% more Cost'
  const normalized = guaranteedTrigger
    ? '100% chance to Trigger a Socketed Spell on Using a Skill, with a 8 second Cooldown Spells Triggered this way have 150% more Cost'
    : original
  const index = buildMatcherIndex(catalog)
  const key = matcherIndexKey(normalized)
  const candidates = []
  const signedCandidates = []
  const category = compact(context.category)
  const isShield = SHIELD_CATEGORY_PATTERN.test(category)
  const isStaff = STAFF_CATEGORY_PATTERN.test(category)
  const primaryArityByCandidate = new WeakMap()
  const officialPrimaryById = new Set()
  const mayHaveSignedPlus = /-\d/.test(normalized)
  let textMatchedOtherType = false
  for (const { entry, matcher, shieldBlockAlias, staffBlockAlias, valueless, officialPrimary } of index.get(key) || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) continue
    if (shieldBlockAlias && !isShield) continue
    if (staffBlockAlias && !isStaff) continue
    const direct = normalized.match(matcherToRegExp(matcher))
    const match = direct || (mayHaveSignedPlus && matcher.includes('+#')
      ? normalized.match(matcherToRegExp(matcher, true)) : null)
    if (!match) continue
    const rawIds = entry.ids?.[type]
    if (!rawIds) {
      textMatchedOtherType = true
      continue
    }
    if (!matchesResolver(entry, normalized, context)) continue
    const multiplier = entry.negatedMatchers?.includes(matcher) ? -1 : 1
    const values = valueless
      ? []
      : match.slice(1).map(Number).filter(Number.isFinite).map((value) => value * multiplier)
    const primaryArity = placeholderSignature(entry.matchers?.[0])
    for (const id of Array.isArray(rawIds) ? rawIds : [rawIds]) {
      if (guaranteedTrigger && (id !== type + '.stat_3079007202' || !entry.refs?.includes(original))) continue
      if (shieldBlockAlias && id !== `${type}.${SHIELD_BLOCK_STAT}`) continue
      if (staffBlockAlias && id !== `${type}.${STAFF_BLOCK_STAT}`) continue
      // 非盾牌/非长杖物品不允许通过裸别名误配盾牌/长杖专属局部格挡词缀
      if (!shieldBlockAlias && id === `${type}.${SHIELD_BLOCK_STAT}` && category && !isShield && !SHIELD_SUFFIX_PATTERN.test(normalized)) {
        continue
      }
      if (!staffBlockAlias && id === `${type}.${STAFF_BLOCK_STAT}` && category && !isStaff && !STAFF_SUFFIX_PATTERN.test(normalized)) {
        continue
      }
      if (!isCatalogStatQueryable(catalog, id, catalog?.provider, catalog?.gameVersion, entry)) continue
      const matches = direct ? candidates : signedCandidates
      const localDomain = resolveStatLocalDomain(id)
      const isLocal = shieldBlockAlias || staffBlockAlias || Boolean(entry.local) ||
        localDomain === 'shield' || localDomain === 'staff'
      const candidate = {
        key: entry.key,
        label: candidateLabel(entry, id),
        id,
        matcher,
        values,
        valueMultiplier: multiplier,
        type,
        refs: [...(entry.refs || [])],
        ref: entry.refs?.length === 1 ? entry.refs[0] : null,
        categories: [...(entry.categories || [])],
        merge: entry.merge || null,
        local: isLocal,
        localDomain: isLocal ? localDomain : ''
      }
      if (officialPrimary) officialPrimaryById.add(id)
      primaryArityByCandidate.set(candidate, primaryArity)
      matches.push(candidate)
    }
  }
  const matched = candidates.length ? candidates : signedCandidates
  const unique = [...new Map(matched.map((candidate) => [candidate.id, candidate])).values()]
    .sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const hasLocalVariant = unique.some((candidate) => candidate.local)
  const hasGlobalVariant = unique.some((candidate) => !candidate.local)
  const itemLocalDomain = resolveItemLocalDomain(context)
  let contextualCandidates = []
  if (unique.length > 1 && hasLocalVariant && hasGlobalVariant && itemLocalDomain) {
    const localMatchesDomain = (candidate) => {
      if (!candidate.local) return false
      if (candidate.localDomain === 'shield') return isShield
      if (candidate.localDomain === 'staff') return isStaff
      if (itemLocalDomain === 'none') return false
      if (itemLocalDomain === 'any') return true
      return candidate.localDomain === 'any' || candidate.localDomain === itemLocalDomain
    }
    const matchingLocals = unique.filter(localMatchesDomain)
    contextualCandidates = matchingLocals.length > 0
      ? matchingLocals
      : unique.filter((candidate) => !candidate.local)
  }
  let resolved = contextualCandidates.length === 1 ? contextualCandidates : (contextualCandidates.length > 0 && contextualCandidates.length < unique.length ? contextualCandidates : unique)
  if (resolved.length > 1 && new Set(resolved.map((candidate) => String(candidate.matcher).replace(/\+#/g, '#'))).size === 1) {
    const textPlus = (normalized.match(/\+\d/g) || []).length
    const exactIds = new Set(matched
      .filter((candidate) => (String(candidate.matcher).match(/\+#/g) || []).length === textPlus)
      .map((candidate) => candidate.id))
    const signExact = resolved.filter((candidate) => exactIds.has(candidate.id))
    if (signExact.length === 1) resolved = signExact
  }
  if (
    resolved.length > 1 &&
    resolved.every((candidate) => candidate.valueMultiplier === resolved[0].valueMultiplier)
  ) {
    const compatibleById = new Map()
    for (const candidate of matched) {
      const matchedArity = placeholderSignature(candidate.matcher)
      const numericMismatch = matchedArity > 0 && primaryArityByCandidate.get(candidate) !== matchedArity
      if (!numericMismatch && !compatibleById.has(candidate.id)) {
        compatibleById.set(candidate.id, candidate)
      }
    }
    const arityCompatible = resolved
      .filter((candidate) => compatibleById.has(candidate.id))
      .map((candidate) => compatibleById.get(candidate.id))
    if (arityCompatible.length > 0 && arityCompatible.length < resolved.length) {
      resolved = arityCompatible
    }
  }
  // 官方原生主文案精确命中优先于第三方（Sidekick 等）扩展别名，避免脏别名引发伪歧义；
  // 但保留 0-占位符 100% 极值真实合法候选（如「免疫晕眩」同时对应 #% 几率避免被晕眩）。
  if (resolved.length > 1) {
    const primaryExact = resolved.filter((candidate) => officialPrimaryById.has(candidate.id))
    const hasExtremeZeroArityCandidate = resolved.some((candidate) => (
      !officialPrimaryById.has(candidate.id) &&
      placeholderSignature(candidate.matcher) === 0 &&
      (primaryArityByCandidate.get(candidate) || 0) > 0
    ))
    if (primaryExact.length === 1 && !hasExtremeZeroArityCandidate) {
      resolved = primaryExact
    }
  }
  let match = resolved.length === 1 ? resolved[0] : null
  if (!match && resolved.length > 1) {
    const resolvedIds = new Set(resolved.map((candidate) => candidate.id))
    const currentOnly = resolved.filter((candidate) => {
      const replacement = SUPERSEDED_LEGACY_CATALOG_STAT_PAIRS.get(candidate.id)
      return !(replacement && resolvedIds.has(replacement))
    })
    if (currentOnly.length === 1) {
      match = currentOnly[0]
    }
  }
  if (!match && resolved.length > 1) {
    const equivalenceIndex = buildEquivalenceIndex(catalog)
    const groups = resolved.map((candidate) => equivalenceIndex.get(
      `${candidate.type}\u0000${candidate.id}\u0000${matcherIndexKey(officialTextSignature(normalized))}`
    ))
    const group = groups[0]
    const equivalent = group && groups.every((candidateGroup) => candidateGroup?.key === group.key) &&
      resolved.every((candidate) => (
        candidate.type === resolved[0].type &&
        candidate.values.length === resolved[0].values.length &&
        candidate.valueMultiplier === resolved[0].valueMultiplier
      ))
    if (equivalent) {
      match = {
        ...resolved[0],
        equivalenceGroup: group.key,
        queryVariants: resolved.map((candidate) => ({
          id: candidate.id,
          type: candidate.type,
          valueMultiplier: candidate.valueMultiplier
        }))
      }
    }
  }
  return {
    match,
    candidates: resolved,
    reason: match ? null : resolved.length > 1 ? 'ambiguous' : textMatchedOtherType ? 'type-mismatch' : 'not-found'
  }
}

export function matchCatalogStat(catalog, text, type = 'explicit', context = {}) {
  return resolveCatalogStat(catalog, text, type, context).match
}

export function auditOfficialTradeCatalog(payload, catalog) {
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方词缀目录响应结构无效')
  const retained = new Set(catalog.stats.flatMap(statIds).map(({ type, id }) => `${type}\u0000${id}`))
  const valid = []
  let rejected = 0
  let filteredMatchers = 0
  for (const group of payload.result) {
    for (const entry of group?.entries || []) {
      const matcher = compact(entry?.text)
      const type = compact(entry?.type || group?.id)
      const id = compact(entry?.id)
      if (!matcher || !SUPPORTED_STAT_TYPES.has(type) || !isTradeStatId(id, type)) {
        rejected += 1
        continue
      }
      if (!officialMatcherAliases(matcher).length) {
        filteredMatchers += 1
        continue
      }
      valid.push({ matcher, type, id })
    }
  }
  const identities = new Set(valid.map(({ type, id }) => `${type}\u0000${id}`))
  const silentDropped = [...identities].filter((identity) => !retained.has(identity))
  const groups = new Map()
  for (const entry of valid) {
    const group = groups.get(`${entry.matcher}\u0000${entry.type}`) || new Set()
    group.add(entry.id)
    groups.set(`${entry.matcher}\u0000${entry.type}`, group)
  }
  const ambiguous = [...groups.values()].filter((ids) => ids.size > 1)
  const activeUnqueryable = (catalog.unqueryableStats || []).filter((entry) => (
    entry.provider === catalog.provider && entry.gameVersion === catalog.gameVersion
  ))
  const report = {
    valid: identities.size,
    retained: identities.size - silentDropped.length,
    unique: identities.size - ambiguous.reduce((sum, ids) => sum + ids.size, 0),
    ambiguous: ambiguous.reduce((sum, ids) => sum + ids.size, 0),
    duplicateGroups: ambiguous.length,
    equivalenceGroups: (catalog.statEquivalenceGroups || []).length,
    unqueryable: activeUnqueryable.length,
    unqueryableReasons: activeUnqueryable.map(({ id, reason }) => ({ id, reason })),
    rejected,
    filteredMatchers,
    silentDropped: silentDropped.length
  }
  if (report.silentDropped) throw new Error(`腾讯官方词缀目录静默丢弃 ${report.silentDropped} 条有效记录`)
  return report
}
