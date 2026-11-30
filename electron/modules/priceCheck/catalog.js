import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { enrichOfficialItemsWithImages, enrichInternationalItemsWithImages } from './uniqueItemSnapshot.js'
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

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_TRADE_CATALOG_PATH = path.join(moduleDir, 'catalog.json')
const sharedCatalogCache = new Map()
const sharedCatalogPending = new Map()

function resolveCatalogFilePath(file = DEFAULT_TRADE_CATALOG_PATH) {
  if (file instanceof URL) return path.resolve(fileURLToPath(file))
  return path.resolve(String(file || DEFAULT_TRADE_CATALOG_PATH))
}

const compact = (value) => String(value || '').replace(/\s+/g, ' ').trim()
const isUsableMatcher = (value) => {
  const matcher = compact(value)
  return Boolean(matcher) && !/<[A-Z]{2}\d+>|}}/.test(matcher)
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
const LOCAL_ITEM_CATEGORY_PATTERN = /(?:弓|剑|斧|锤|权杖|法杖|匕首|爪|长杖|战杖|钓竿|胸甲|头盔|手套|鞋子|盾|药剂|Bow|Sword|Axe|Mace|Sceptre|Wand|Dagger|Claw|Staff|Warstaff|Fishing Rod|Body Armour|Helmet|Gloves|Boots|Shield|Flask)/i
const SHIELD_BLOCK_STAT = 'stat_4253454700'
const SHIELD_BLOCK_MATCHER = '+#% Chance to Block (Shields)'
const SHIELD_CATEGORY_PATTERN = /^(?:盾|盾牌|Shields?)$/i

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

export function isCatalogStatQueryable(catalog, id, provider = catalog?.provider, gameVersion = catalog?.gameVersion) {
  const identity = compact(id)
  if (!identity) return false
  return !(catalog?.unqueryableStats || []).some((entry) => (
    compact(entry?.provider) === compact(provider) &&
    compact(entry?.gameVersion) === compact(gameVersion) &&
    compact(entry?.id) === identity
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
  const next = structuredClone(catalog)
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
  const key = compact(value).replace(/\s+/g, '')
  if (!key) return null
  const matches = (catalog?.items || []).filter((entry) => (
    entry.category === 'chart' && entry.discriminator === 'chart' &&
    [entry.displayName, ...(entry.aliases || [])].some((alias) => compact(alias).replace(/\s+/g, '') === key)
  ))
  if (matches.length !== 1) return null
  const entry = matches[0]
  return {
    type: compact(entry.baseType || entry.type),
    displayName: compact(entry.displayName),
    aliases: [...(entry.aliases || [])]
  }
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

export function getCachedTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH) {
  return sharedCatalogCache.get(resolveCatalogFilePath(file))?.catalog || null
}

export async function loadSharedTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH) {
  const resolved = resolveCatalogFilePath(file)
  const fileStat = await stat(resolved)
  const signature = `${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}`
  const cached = sharedCatalogCache.get(resolved)
  if (cached && cached.signature === signature) return cached.catalog
  const pendingKey = `${resolved}\u0000${signature}`
  const existingPending = sharedCatalogPending.get(pendingKey)
  if (existingPending) return existingPending
  const task = (async () => {
    const catalog = validateTradeCatalog(JSON.parse(await readFile(resolved, 'utf8')))
    sharedCatalogCache.set(resolved, { signature, catalog })
    return catalog
  })().finally(() => {
    if (sharedCatalogPending.get(pendingKey) === task) sharedCatalogPending.delete(pendingKey)
  })
  sharedCatalogPending.set(pendingKey, task)
  return task
}

export async function loadTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH, now = Date.now()) {
  const shared = await loadSharedTradeCatalog(file)
  return { catalog: { ...shared }, status: tradeCatalogStatus(shared, now) }
}

export async function loadInternationalTradeCatalog({ baseCatalog, cacheFile, bundledFile = path.join(moduleDir, 'catalog.international.json'), uniqueItemCatalog = null, now = Date.now() }) {
  for (const [file, provider] of [[cacheFile, 'cached'], [bundledFile, 'bundled']]) {
    if (!file) continue
    try {
      const bundle = await loadTradeCatalog(file, now)
      const { catalog, status } = bundle
      if (catalog.provider !== 'poe-international' || catalog.locale !== 'en' ||
          catalog.manifest?.server !== 'international' || catalog.manifest.language !== 'en' ||
          catalog.manifest.gameVersion !== catalog.gameVersion) continue
      catalog.items = enrichInternationalItemsWithImages(catalog.items, uniqueItemCatalog)
      applyInternationalPseudoRules(catalog, baseCatalog)
      return { catalog, status: { ...status, provider, degraded: status.stale, loading: false,
        warning: status.stale ? '国际服交易目录快照已过期，请刷新官方目录' : '' } }
    } catch { /* 缓存损坏时继续读取国际服内置快照，绝不加载国服目录。 */ }
  }
  const catalog = emptyInternationalTradeCatalog(baseCatalog)
  return { catalog, status: { ...tradeCatalogStatus(catalog, now), provider: 'unavailable', degraded: true,
    loading: false, warning: '国际服交易目录不可用，请登录后刷新官方目录' } }
}

function officialItems(payload, uniqueItemCatalog = null) {
  if (!payload) return []
  if (!Array.isArray(payload?.result)) throw new Error('腾讯官方物品目录响应结构无效')
  const items = []
  const seen = new Set()
  for (const group of payload.result) {
    const category = compact(group?.id)
    for (const entry of group?.entries || []) {
      const baseType = compact(entry?.type)
      const unique = entry?.flags?.unique === true
      const name = compact(entry?.name) || (unique ? '' : baseType)
      if (!name || !baseType) continue
      const discriminator = compact(entry?.disc)
      const identity = `${unique ? 'unique' : 'base'}\u0000${name}\u0000${baseType}\u0000${discriminator}`
      if (seen.has(identity)) continue
      seen.add(identity)
      items.push({
        key: `official-item-${items.length + 1}`,
        name,
        baseType,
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
        // “(Local)/(区域)” is official trade UI metadata and is absent from
        // the game's detailed clipboard text. Keep both forms under the same ID.
        matchers: aliases,
        ids: { [type]: id },
        ...(/(?:\((?:Local|区域)\)|（区域）)$/i.test(matcher) ? { local: true } : {}),
        availability: 'cn'
      }
      byIdentity.set(identity, record)
      stats.push(record)
    }
  }
  for (const entry of baseCatalog.stats) {
    const missingIds = {}
    for (const { type, id } of statIds(entry)) {
      const official = byIdentity.get(`${type}\u0000${id}`)
      if (official) {
        official.matchers = [...new Set([
          ...official.matchers,
          ...entry.matchers.map(compact).filter(isUsableMatcher)
        ])]
        if (entry.negatedMatchers?.length) {
          official.negatedMatchers = [...new Set([
            ...(official.negatedMatchers || []),
            ...entry.negatedMatchers.map(compact).filter((matcher) => official.matchers.includes(matcher))
          ])]
        }
        official.local ||= Boolean(entry.local)
        if (entry.availability === 'international' || entry.availability === 'both') official.availability = 'both'
        if (entry.categories) official.categories = structuredClone(entry.categories)
        if (entry.merge) official.merge = entry.merge
        if (entry.resolver) official.resolver = structuredClone(entry.resolver)
        if (entry.refs?.length) official.refs = [...new Set([...(official.refs || []), ...entry.refs.map(compact).filter(Boolean)])]
      } else if (entry.availability === 'international' || entry.availability === 'both') {
        missingIds[type] = id
      }
    }
    if (Object.keys(missingIds).length) {
      const matchers = entry.matchers.map(compact).filter(isUsableMatcher)
      if (matchers.length) {
        const { negatedMatchers: _negatedMatchers, ...clonedEntry } = structuredClone(entry)
        const negatedMatchers = entry.negatedMatchers?.map(compact).filter((matcher) => matchers.includes(matcher)) || []
        stats.push({
          ...clonedEntry,
          matchers,
          ...(negatedMatchers.length ? { negatedMatchers } : {}),
          availability: 'international',
          ids: missingIds
        })
      }
    }
  }
  if (stats.length < 100) throw new Error('腾讯官方词缀目录记录数异常')
  const catalog = validateTradeCatalog(enrichTradeCatalogChartRegions({
    ...structuredClone(baseCatalog),
    schemaVersion: TRADE_CATALOG_SCHEMA_VERSION,
    provider: compact(baseCatalog.provider) || 'poe-cn',
    // Provider-local equivalence is rebuilt after the matching official
    // payload has been applied; never carry CN groups through the temporary
    // international-only catalog created during a refresh.
    statEquivalenceGroups: [],
    unqueryableStats: structuredClone(baseCatalog.unqueryableStats || VERSIONED_UNQUERYABLE_STATS),
    generatedAt: new Date(now).toISOString(),
    sources: ['腾讯国服官方 /api/trade/data/stats', ...(baseCatalog.sources || [])],
    itemCoverage: itemsPayload ? 'all' : baseCatalog.itemCoverage,
    items: itemsPayload
      ? officialItems(itemsPayload, uniqueItemCatalog)
      : enrichOfficialItemsWithImages(structuredClone(baseCatalog.items), uniqueItemCatalog),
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
  localized.catalog.unqueryableStats = structuredClone(VERSIONED_UNQUERYABLE_STATS)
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
    ...structuredClone(baseCatalog), provider: 'poe-international', locale: 'en', gameVersion: 'unverified',
    sources: [], items: [], stats: [], pseudoRules: [], statEquivalenceGroups: [], unqueryableStats: [],
    currencyLabels: {}, itemCoverage: 'none'
  }
}

/**
 * The official international payload only contains trade matchers, while the
 * aggregate ("综合") rules need the Awakened PoE Trade reference strings.
 * Reuse the reference strings (English only) from the bundled CN catalog and
 * restore the versioned pseudo rules so international price checks keep the
 * same aggregate filters as the CN client. No localized matcher is copied.
 */
export function applyInternationalPseudoRules(catalog, baseCatalog = null) {
  if (!catalog || catalog.provider !== 'poe-international') return catalog
  const versioned = createVersionedPseudoRules()
  catalog.pseudoRuleVersion = compact(baseCatalog?.pseudoRuleVersion) || versioned.pseudoRuleVersion
  catalog.pseudoRuleSource = structuredClone(baseCatalog?.pseudoRuleSource || versioned.pseudoRuleSource)
  catalog.pseudoRules = structuredClone(baseCatalog?.pseudoRules?.length ? baseCatalog.pseudoRules : versioned.pseudoRules)

  const refsByIdentity = new Map()
  const addRefs = (identity, refs) => {
    const values = (Array.isArray(refs) ? refs : [refs]).map(compact).filter(Boolean)
    if (!values.length) return
    const current = refsByIdentity.get(identity) || new Set()
    for (const ref of values) current.add(ref)
    refsByIdentity.set(identity, current)
  }
  for (const entry of baseCatalog?.stats || []) {
    for (const { type, id } of statIds(entry)) addRefs(`${type}\u0000${id}`, entry.refs)
  }
  catalog.stats = (catalog.stats || []).map((entry) => {
    const refs = new Set((entry.refs || []).map(compact).filter(Boolean))
    for (const { type, id } of statIds(entry)) {
      const inherited = refsByIdentity.get(`${type}\u0000${id}`)
      if (inherited) for (const ref of inherited) refs.add(ref)
    }
    // Official matchers are English trade references; use them only when the
    // CN catalog had no reference for this stat so no localized text leaks.
    if (!refs.size) for (const matcher of entry.matchers || []) refs.add(compact(matcher))
    return refs.size ? { ...entry, refs: [...refs] } : entry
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
      international: auditOfficialTradeCatalog(internationalStatsPayload, localized.catalog),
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
  const add = (entry, matcher, { shieldBlockAlias = false, valueless = false } = {}) => {
    const key = matcherIndexKey(matcher)
    const candidates = index.get(key) || []
    candidates.push({ entry, matcher, shieldBlockAlias, valueless })
    index.set(key, candidates)
  }
  for (const entry of catalog.stats || []) {
    for (const matcher of entry.matchers || []) {
      add(entry, matcher)
      // The game omits the official shield qualifier in the local block description.
      if (catalog.locale === 'en' && matcher === SHIELD_BLOCK_MATCHER) {
        add(entry, '+#% Chance to Block', { shieldBlockAlias: true })
      }
      // Split-per-class unique jewels (e.g. Pure Talent) copy as 7 separate two-line modifiers,
      // while the official trade API still indexes them under one combined presence stat.
      for (const expanded of expandCombinedClassStartingMatchers(matcher)) {
        add(entry, expanded, { valueless: true })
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
  const normalized = compact(text)
  const index = buildMatcherIndex(catalog)
  const key = matcherIndexKey(normalized)
  const candidates = []
  const signedCandidates = []
  const category = compact(context.category)
  const isShield = SHIELD_CATEGORY_PATTERN.test(category)
  const primaryArityByCandidate = new WeakMap()
  const mayHaveSignedPlus = catalog.locale === 'en' && /-\d/.test(normalized)
  let textMatchedOtherType = false
  for (const { entry, matcher, shieldBlockAlias, valueless } of index.get(key) || []) {
    if (shieldBlockAlias && !isShield) continue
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
      if (shieldBlockAlias && id !== type + '.' + SHIELD_BLOCK_STAT) continue
      if (!isCatalogStatQueryable(catalog, id)) continue
      const matches = direct ? candidates : signedCandidates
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
        local: shieldBlockAlias || Boolean(entry.local)
      }
      primaryArityByCandidate.set(candidate, primaryArity)
      matches.push(candidate)
    }
  }
  // The English trade catalog uses +# for values that can display with a minus sign.
  // A direct matcher takes precedence whenever the catalog already supports the text.
  const matched = candidates.length ? candidates : signedCandidates
  const unique = [...new Map(matched.map((candidate) => [candidate.id, candidate])).values()]
    .sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const hasLocalVariant = unique.some((candidate) => candidate.local)
  const hasGlobalVariant = unique.some((candidate) => !candidate.local)
  const hasLocalContext = context.localItem != null || Boolean(category)
  const localItem = context.localItem == null
    ? LOCAL_ITEM_CATEGORY_PATTERN.test(category)
    : Boolean(context.localItem)
  const contextualCandidates = unique.length > 1 && hasLocalVariant && hasGlobalVariant && hasLocalContext
    ? unique.filter((candidate) => candidate.local === localItem)
    : []
  let resolved = contextualCandidates.length === 1 ? contextualCandidates : unique
  if (resolved.length > 1 && new Set(resolved.map((candidate) => String(candidate.matcher).replace(/\+#/g, '#'))).size === 1) {
    // "+25% X" may match both "+#% X" and "#% X"; prefer the id whose matcher's explicit
    // plus signs agree with the copied text (considering every matcher of that id).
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
    // A 0-arity official stat (e.g. "暴击时获得 1 点充能" / "免疫晕眩") cannot represent
    // a numeric "#%" matcher (e.g. "暴击时有 32% 的几率获得 1 充能"), whereas a numeric
    // stat can legitimately render as a 0-arity phrase at 100% (e.g. "立即回复" / "免疫晕眩").
    // Drop candidates that only matched via a numeric matcher whose arity disagrees with
    // their official primary matcher whenever arity-compatible candidates exist.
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
  let match = resolved.length === 1 ? resolved[0] : null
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
      // Mirror createOfficialTradeCatalog: unusable matchers (old translation
      // control codes) are dropped there, so they are not a retention error.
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
