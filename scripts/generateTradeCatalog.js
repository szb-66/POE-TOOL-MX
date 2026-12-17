import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import {
  TRADE_CATALOG_SCHEMA_VERSION,
  VERSIONED_UNQUERYABLE_STATS,
  auditPseudoRules,
  createLocalizedOfficialTradeCatalog,
  officialCurrencyLabels,
  validateTradeCatalog
} from '../electron/modules/priceCheck/catalog.js'
import { createVersionedPseudoRules } from '../electron/modules/priceCheck/pseudoRules.js'

const SIDEKICK_COMMIT = 'deb2455264929447748f1d3d25a1f8d9f5e10628'
const APT_STAT_MATCHER_COMMIT = '18a401efce4683a274978e3f41ce08ac8948732b'
const SIDEKICK_POE1_ZH_STATS_URL = `https://raw.githubusercontent.com/Sidekick-Poe/Sidekick/${SIDEKICK_COMMIT}/data/poe1/zh/stats.json`
const APT_POE1_EN_STATS_URL = `https://raw.githubusercontent.com/SnosMe/awakened-poe-trade/${APT_STAT_MATCHER_COMMIT}/renderer/public/data/en/stats.ndjson`
const compactMatcher = (value) => String(value || '').replace(/\s+/g, ' ').trim()
const BROKEN_MARKUP_MATCHER_RE = /<[a-zA-Z][a-zA-Z0-9_]*>|\}/
const isUsableMatcher = (value) => {
  const matcher = compactMatcher(value)
  return Boolean(matcher) && !BROKEN_MARKUP_MATCHER_RE.test(matcher)
}
const matcherCollisionKey = (value) => compactMatcher(value)
  .replace(/\s*(?:\((?:Local|区域|Shields|护盾|Staves|长杖)\)|（(?:区域|护盾|长杖)）)\s*$/i, '')
  .replace(/\d+(?:\.\d+)?/g, '#')
  .replace(/[+-]#/g, '#')
  .trim()

function buildOfficialPrimaryIndex(stats = []) {
  const index = new Map()
  for (const entry of stats) {
    const primary = compactMatcher(entry?.matchers?.[0])
    if (!isUsableMatcher(primary)) continue
    const key = matcherCollisionKey(primary)
    if (!key) continue
    for (const type of Object.keys(entry?.ids || {})) {
      const bucketKey = `${type}\u0000${key}`
      const owners = index.get(bucketKey) || new Set()
      owners.add(entry)
      index.set(bucketKey, owners)
    }
  }
  return index
}

const placeholderCount = (value) => (String(value || '').match(/#/g) || []).length
const NEGATIVE_POLARITY_WORD_RE = /\b(?:reduced|less|slower|shorter|decreased|fewer|lower|lose)\b/i
const POSITIVE_POLARITY_WORD_RE = /\b(?:increased|more|faster|longer|greater|higher|gain)\b/i
function hasSameEnglishPolarity(primaryMatcher, candidateMatcher) {
  const p = compactMatcher(primaryMatcher)
  const c = compactMatcher(candidateMatcher)
  if (!p || !c) return false
  const pNeg = NEGATIVE_POLARITY_WORD_RE.test(p)
  const pPos = POSITIVE_POLARITY_WORD_RE.test(p)
  const cNeg = NEGATIVE_POLARITY_WORD_RE.test(c)
  const cPos = POSITIVE_POLARITY_WORD_RE.test(c)
  return (pNeg && !pPos && cNeg && !cPos) || (pPos && !pNeg && cPos && !cNeg)
}

function isCrossStatPollutedAlias(entry, matcher, officialPrimaryIndex, equivalentIdsByEntry = null) {
  const key = matcherCollisionKey(matcher)
  if (!key) return false
  const ownPrimary = compactMatcher(entry?.matchers?.[0])
  const ownPrimaryKey = matcherCollisionKey(ownPrimary)
  if (key === ownPrimaryKey) return false
  // 0-占位符别名挂在带 # 占位符的词缀上（如「免疫晕眩」挂在「#% 几率避免被晕眩」上）
  // 属于 PoE 100% 极值时的真实合法游戏文案，不属于第三方跨词缀污染。
  if (placeholderCount(matcher) === 0 && placeholderCount(ownPrimary) > 0) return false
  const ownEquivIds = equivalentIdsByEntry?.get(entry) || null
  for (const [type, rawIds] of Object.entries(entry?.ids || {})) {
    const owners = officialPrimaryIndex.get(`${type}\u0000${key}`)
    if (!owners || !owners.size || owners.has(entry)) continue
    const entryIds = Array.isArray(rawIds) ? rawIds : [rawIds]
    for (const owner of owners) {
      if (owner === entry) continue
      if (Boolean(owner.local) !== Boolean(entry.local)) continue
      const ownerIds = Array.isArray(owner.ids?.[type]) ? owner.ids[type] : [owner.ids?.[type]]
      if (ownEquivIds && ownerIds.some((id) => ownEquivIds.has(id))) continue
      if (ownerIds.some((id) => entryIds.includes(id))) continue
      return true
    }
  }
  return false
}

function unqueryableStatsForEntries(stats) {
  const ids = new Set(stats.flatMap((entry) => Object.values(entry.ids || {}).flat()))
  return structuredClone(VERSIONED_UNQUERYABLE_STATS.filter((entry) => ids.has(entry.id)))
}

export function parseNdjson(text) {
  return String(text || '').split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try { return JSON.parse(line) } catch { throw new Error(`NDJSON 第 ${index + 1} 行无效`) }
  })
}

export function generateTradeCatalog({ items = [], stats = [], gameVersion, generatedAt }) {
  const statsByIdentity = new Map()
  for (const entry of stats) {
    const matcherRecords = (entry.matchers || [])
      .map((matcher) => ({ string: compactMatcher(matcher?.string), negate: matcher?.negate === true }))
      .filter(({ string }) => string)
    const matchers = [...new Set(matcherRecords.map(({ string }) => string))]
    const negatedMatchers = [...new Set(matcherRecords.filter(({ negate }) => negate).map(({ string }) => string))]
    const rawIds = entry.trade?.ids || entry.ids || {}
    if (!entry.ref || !matchers.length) continue
    for (const [type, values] of Object.entries(rawIds)) {
      for (const id of [...new Set((Array.isArray(values) ? values : [values]).filter(Boolean))]) {
        const identity = `${type}\u0000${id}`
        const existing = statsByIdentity.get(identity)
        if (existing) {
          existing.matchers = [...new Set([...existing.matchers, ...matchers])]
          existing.negatedMatchers = [...new Set([...(existing.negatedMatchers || []), ...negatedMatchers])]
          if (!existing.negatedMatchers.length) delete existing.negatedMatchers
          existing.refs = [...new Set([...(existing.refs || []), entry.ref])]
          continue
        }
        statsByIdentity.set(identity, {
          key: `generated-${type}-${String(id).replace(/[^a-z0-9]+/gi, '-')}`,
          label: entry.label || entry.ref,
          matchers,
          ...(negatedMatchers.length ? { negatedMatchers } : {}),
          refs: [entry.ref],
          ids: { [type]: id },
          ...(entry.categories?.length ? { categories: [...new Set(entry.categories)] } : {}),
          ...(entry.merge ? { merge: entry.merge } : {}),
          ...(entry.resolve ? { resolver: structuredClone(entry.resolve) } : {})
        })
      }
    }
  }
  const normalizedStats = [...statsByIdentity.values()].sort((a, b) => a.key.localeCompare(b.key, 'en'))

  const localizedBaseByRef = new Map(items
    .filter((entry) => entry.namespace !== 'UNIQUE' && entry.refName && entry.name)
    .map((entry) => [entry.refName, entry.name]))
  const itemsByIdentity = new Map()
  for (const entry of items) {
    const baseRef = entry.unique?.base
    const baseType = entry.base || entry.type || localizedBaseByRef.get(baseRef) || baseRef || entry.name
    const unique = entry.namespace === 'UNIQUE' || entry.unique === true || Boolean(entry.unique?.base)
    if (!entry.name || !baseType) continue
    const identity = `${entry.namespace || 'ITEM'}\u0000${entry.refName || entry.name}\u0000${baseType}`
    if (itemsByIdentity.has(identity)) continue
    itemsByIdentity.set(identity, {
      key: [entry.namespace || 'ITEM', entry.refName || entry.name, baseType].join(':'),
      name: entry.name,
      refName: entry.refName || '',
      baseType,
      tradeTag: entry.tradeTag || '',
      unique
    })
  }
  const normalizedItems = [...itemsByIdentity.values()].sort((a, b) => a.key.localeCompare(b.key, 'zh-CN'))
  return validateTradeCatalog({
    schemaVersion: TRADE_CATALOG_SCHEMA_VERSION,
    game: 'poe1',
    locale: 'zh-CN',
    provider: 'poe-cn',
    gameVersion: String(gameVersion || ''),
    generatedAt: generatedAt || new Date().toISOString(),
    sources: [`Awakened PoE Trade ${APT_STAT_MATCHER_COMMIT.slice(0, 12)} 英文 NDJSON`],
    items: normalizedItems,
    stats: normalizedStats,
    statEquivalenceGroups: [],
    unqueryableStats: unqueryableStatsForEntries(normalizedStats),
    ...createVersionedPseudoRules()
  })
}

export function attachStableStatRefs(catalog, definitions) {
  if (!Array.isArray(definitions)) throw new Error('Awakened PoE Trade 词缀目录结构无效')
  const next = structuredClone(catalog)
  const byIdentity = new Map(next.stats.flatMap((entry) => Object.entries(entry.ids || {}).flatMap(([type, value]) =>
    (Array.isArray(value) ? value : [value]).map((id) => [`${type}\u0000${id}`, entry])
  )))
  const missingOfficialIds = new Set()
  let linked = 0
  for (const definition of definitions) {
    const ref = compactMatcher(definition?.ref)
    if (!ref) continue
    let matched = false
    for (const [type, values] of Object.entries(definition?.trade?.ids || definition?.ids || {})) {
      for (const id of Array.isArray(values) ? values : [values]) {
        const entry = byIdentity.get(`${type}\u0000${id}`)
        if (!entry) {
          missingOfficialIds.add(`${type}\u0000${id}`)
          continue
        }
        entry.refs = [...new Set([...(entry.refs || []), ref])]
        for (const matcherRecord of definition.matchers || []) {
          const matcher = compactMatcher(matcherRecord?.string)
          if (!matcher) continue
          if (!entry.matchers.includes(matcher)) entry.matchers.push(matcher)
          if (matcherRecord?.negate === true) {
            entry.negatedMatchers = [...new Set([...(entry.negatedMatchers || []), matcher])]
          }
        }
        matched = true
      }
    }
    if (matched) linked += 1
  }
  const source = `Awakened PoE Trade ${APT_STAT_MATCHER_COMMIT.slice(0, 12)} 英文 NDJSON`
  if (!next.sources.includes(source)) next.sources.push(source)
  const validated = validateTradeCatalog(next)
  return {
    catalog: validated,
    audit: {
      definitions: definitions.length,
      linked,
      missingOfficialIds: missingOfficialIds.size,
      pseudoRules: auditPseudoRules(validated)
    }
  }
}

export function reconcileLocalizedMatcherNegation(catalog, stableDefinitions, clipboardDefinitions, convertText = (text) => text) {
  if (!Array.isArray(stableDefinitions) || !Array.isArray(clipboardDefinitions)) {
    throw new Error('词缀符号恢复目录结构无效')
  }
  const next = structuredClone(catalog)
  const byIdentity = new Map(next.stats.flatMap((entry) => Object.entries(entry.ids || {}).flatMap(([type, value]) =>
    (Array.isArray(value) ? value : [value]).map((id) => [`${type}\u0000${id}`, entry])
  )))
  const clipboardMatchersByIdentity = new Map()
  for (const definition of clipboardDefinitions) {
    const matcher = compactMatcher(convertText(definition?.text))
    if (!isUsableMatcher(matcher)) continue
    for (const id of definition?.tradeIds || []) {
      const type = String(id).split('.')[0]
      const identity = `${type}\u0000${id}`
      const matchers = clipboardMatchersByIdentity.get(identity) || new Set()
      matchers.add(matcher)
      clipboardMatchersByIdentity.set(identity, matchers)
    }
  }

  let aligned = 0
  let aliasesRecovered = 0
  let skipped = 0
  for (const definition of stableDefinitions) {
    const matcherRecords = (definition?.matchers || [])
      .map((matcher) => ({ string: compactMatcher(matcher?.string), negate: matcher?.negate === true }))
      .filter(({ string }) => isUsableMatcher(string))
    if (!matcherRecords.some(({ negate }) => negate)) continue
    const stableMatchers = new Set(matcherRecords.map(({ string }) => string))
    for (const [type, values] of Object.entries(definition?.trade?.ids || definition?.ids || {})) {
      for (const id of Array.isArray(values) ? values : [values]) {
        const identity = `${type}\u0000${id}`
        const entry = byIdentity.get(identity)
        if (!entry) continue
        const clipboardMatchers = clipboardMatchersByIdentity.get(identity) || new Set()
        const localizedMatchers = entry.matchers.filter((matcher) => (
          !stableMatchers.has(compactMatcher(matcher)) && !clipboardMatchers.has(compactMatcher(matcher))
        ))
        if (localizedMatchers.length !== matcherRecords.length) {
          skipped += 1
          continue
        }
        aligned += 1
        const before = entry.negatedMatchers?.length || 0
        entry.negatedMatchers = [...new Set([
          ...(entry.negatedMatchers || []),
          ...matcherRecords.flatMap((record, index) => record.negate ? [localizedMatchers[index]] : [])
        ])]
        aliasesRecovered += entry.negatedMatchers.length - before
      }
    }
  }
  return {
    catalog: validateTradeCatalog(next),
    audit: { aligned, aliasesRecovered, skipped }
  }
}

export function attachPseudoRuleMatcherRefs(catalog) {
  const next = structuredClone(catalog)
  const ruleRefs = new Set(next.pseudoRules.flatMap((rule) => [rule.target, ...rule.sources.map(({ ref }) => ref)]))
  let aliasesAdded = 0
  for (const entry of next.stats) {
    const aliases = entry.matchers.filter((matcher) => ruleRefs.has(compactMatcher(matcher)))
    if (!aliases.length) continue
    const before = entry.refs?.length || 0
    entry.refs = [...new Set([...(entry.refs || []), ...aliases])]
    aliasesAdded += entry.refs.length - before
  }
  const validated = validateTradeCatalog(next)
  return { catalog: validated, audit: { aliasesAdded, pseudoRules: auditPseudoRules(validated) } }
}

function upgradeBaseCatalog(catalog) {
  const stats = structuredClone(catalog.stats || [])
  return {
    ...structuredClone(catalog),
    schemaVersion: TRADE_CATALOG_SCHEMA_VERSION,
    provider: 'poe-cn',
    stats,
    statEquivalenceGroups: structuredClone(catalog.statEquivalenceGroups || []),
    unqueryableStats: unqueryableStatsForEntries(stats),
    ...createVersionedPseudoRules()
  }
}

export function mergeClipboardStatMatchers(catalog, definitions, convertText = (text) => text) {
  if (!Array.isArray(definitions)) throw new Error('当前游戏描述目录响应结构无效')
  const next = catalog.schemaVersion === TRADE_CATALOG_SCHEMA_VERSION
    ? structuredClone(catalog)
    : upgradeBaseCatalog(catalog)
  const byIdentity = new Map(next.stats.flatMap((entry) => Object.entries(entry.ids || {}).flatMap(([type, value]) =>
    (Array.isArray(value) ? value : [value]).map((id) => [`${type}\u0000${id}`, entry])
  )))
  const officialPrimaryIndex = buildOfficialPrimaryIndex(next.stats)
  const missingOfficialIds = new Set()
  let linked = 0
  let aliasesAdded = 0
  let unusableMatchers = 0
  let crossStatPollutedBlocked = 0
  for (const definition of definitions) {
    const matcher = compactMatcher(convertText(definition?.text))
    if (!isUsableMatcher(matcher)) {
      unusableMatchers += 1
      continue
    }
    let hasOfficialId = false
    for (const id of definition?.tradeIds || []) {
      const type = String(id).split('.')[0]
      const entry = byIdentity.get(`${type}\u0000${id}`)
      if (!entry) {
        missingOfficialIds.add(`${type}\u0000${id}`)
        continue
      }
      hasOfficialId = true
      if (isCrossStatPollutedAlias(entry, matcher, officialPrimaryIndex)) {
        crossStatPollutedBlocked += 1
        continue
      }
      if (!entry.matchers.includes(matcher)) {
        entry.matchers.push(matcher)
        aliasesAdded += 1
      }
      if (definition?.negate === true) {
        entry.negatedMatchers = [...new Set([...(entry.negatedMatchers || []), matcher])]
      }
    }
    if (hasOfficialId) linked += 1
  }
  const source = `Sidekick 当前 POE1 游戏描述 ${SIDEKICK_COMMIT.slice(0, 12)}（繁中经 OpenCC 转简中）`
  if (!next.sources.includes(source)) next.sources.push(source)
  return {
    catalog: validateTradeCatalog(next),
    audit: {
      definitions: definitions.length,
      linked,
      aliasesAdded,
      missingOfficialIds: missingOfficialIds.size,
      unusableMatchers,
      crossStatPollutedBlocked
    }
  }
}

export function sanitizeBundledTradeCatalogs({ cnCatalog, intlCatalog }) {
  if (!cnCatalog || !intlCatalog) {
    throw new Error('sanitizeBundledTradeCatalogs 需要同时提供国服与国际服目录')
  }
  const nextCn = structuredClone(cnCatalog)
  const nextIntl = structuredClone(intlCatalog)

  // 1. 先从国服目录（含待移除的 international 条目）提取英文 APT negatedMatchers 补齐国际服目录
  const englishNegatedByIdentity = new Map()
  for (const entry of nextCn.stats || []) {
    const englishNegated = (entry.negatedMatchers || [])
      .map(compactMatcher)
      .filter((matcher) => isUsableMatcher(matcher) && !/\p{Script=Han}/u.test(matcher))
    if (!englishNegated.length) continue
    for (const [type, rawIds] of Object.entries(entry.ids || {})) {
      for (const id of Array.isArray(rawIds) ? rawIds : [rawIds]) {
        const identity = `${type}\u0000${id}`
        const set = englishNegatedByIdentity.get(identity) || new Set()
        for (const matcher of englishNegated) set.add(matcher)
        englishNegatedByIdentity.set(identity, set)
      }
    }
  }

  let intlBrokenMatchersRemoved = 0
  let intlNegatedEntriesUpdated = 0
  let intlNegatedMatchersAdded = 0
  for (const entry of nextIntl.stats || []) {
    const beforeLen = (entry.matchers || []).length
    const cleanedMatchers = [...new Set((entry.matchers || []).map(compactMatcher).filter(isUsableMatcher))]
    intlBrokenMatchersRemoved += Math.max(0, beforeLen - cleanedMatchers.length)
    const primaryMatcher = cleanedMatchers[0] || ''
    const primaryCollision = matcherCollisionKey(primaryMatcher)
    const isInvalidNegation = (matcher) => (
      !isUsableMatcher(matcher) ||
      matcher === primaryMatcher ||
      matcherCollisionKey(matcher) === primaryCollision ||
      hasSameEnglishPolarity(primaryMatcher, matcher)
    )
    const negatedSet = new Set((entry.negatedMatchers || []).map(compactMatcher).filter((matcher) => (
      !isInvalidNegation(matcher)
    )))
    const beforeNeg = negatedSet.size
    for (const [type, rawIds] of Object.entries(entry.ids || {})) {
      for (const id of Array.isArray(rawIds) ? rawIds : [rawIds]) {
        const inherited = englishNegatedByIdentity.get(`${type}\u0000${id}`)
        if (!inherited) continue
        for (const matcher of inherited) {
          // 官方主文案 matchers[0] 定义了该 stat ID 的正向方向，同极性旧措辞别名也不能标为 negatedMatcher
          if (isInvalidNegation(matcher)) continue
          if (!cleanedMatchers.includes(matcher)) cleanedMatchers.push(matcher)
          negatedSet.add(matcher)
        }
      }
    }
    entry.matchers = cleanedMatchers
    if (negatedSet.size) {
      entry.negatedMatchers = [...negatedSet].filter((matcher) => entry.matchers.includes(matcher))
      if (entry.negatedMatchers.length > beforeNeg) {
        intlNegatedEntriesUpdated += 1
        intlNegatedMatchersAdded += entry.negatedMatchers.length - beforeNeg
      }
    } else {
      delete entry.negatedMatchers
    }
  }
  const intlRetainedIds = new Set(nextIntl.stats.flatMap((entry) => Object.values(entry.ids || {}).flat()))
  nextIntl.unqueryableStats = (nextIntl.unqueryableStats || []).filter((entry) => intlRetainedIds.has(entry.id))

  // 2. 清洗国服目录：剔除 availability === 'international'、清除残缺标签与跨词缀污染别名
  const cnInternationalRemoved = (nextCn.stats || []).filter((entry) => entry.availability === 'international').length
  nextCn.stats = (nextCn.stats || []).filter((entry) => entry.availability !== 'international')

  const equivalentIdsByEntry = new Map()
  const entryById = new Map()
  for (const entry of nextCn.stats) {
    for (const rawIds of Object.values(entry.ids || {})) {
      for (const id of Array.isArray(rawIds) ? rawIds : [rawIds]) {
        entryById.set(id, entry)
      }
    }
  }
  for (const group of nextCn.statEquivalenceGroups || []) {
    const memberIds = (group.ids || []).filter(Boolean)
    const memberSet = new Set(memberIds)
    for (const id of memberIds) {
      const entry = entryById.get(id)
      if (!entry) continue
      const existing = equivalentIdsByEntry.get(entry) || new Set()
      for (const otherId of memberSet) existing.add(otherId)
      equivalentIdsByEntry.set(entry, existing)
    }
  }

  const officialPrimaryIndex = buildOfficialPrimaryIndex(nextCn.stats)
  let cnBrokenMatchersRemoved = 0
  let cnPollutedAliasesRemoved = 0
  const removedAliasSamples = []
  for (const entry of nextCn.stats) {
    const primary = compactMatcher(entry.matchers?.[0])
    const cleaned = []
    for (let i = 0; i < (entry.matchers || []).length; i += 1) {
      const matcher = compactMatcher(entry.matchers[i])
      if (!isUsableMatcher(matcher)) {
        cnBrokenMatchersRemoved += 1
        continue
      }
      if (i > 0 && matcher !== primary && isCrossStatPollutedAlias(entry, matcher, officialPrimaryIndex, equivalentIdsByEntry)) {
        cnPollutedAliasesRemoved += 1
        if (removedAliasSamples.length < 30) {
          removedAliasSamples.push({
            id: Object.values(entry.ids || {}).flat()[0] || entry.key,
            primary,
            removed: matcher
          })
        }
        continue
      }
      if (!cleaned.includes(matcher)) cleaned.push(matcher)
    }
    entry.matchers = cleaned.length ? cleaned : (isUsableMatcher(primary) ? [primary] : [])
    if (entry.negatedMatchers?.length) {
      const matcherSet = new Set(entry.matchers)
      const nextNeg = [...new Set(entry.negatedMatchers.map(compactMatcher).filter((m) => matcherSet.has(m)))]
      if (nextNeg.length) entry.negatedMatchers = nextNeg
      else delete entry.negatedMatchers
    }
  }
  nextCn.stats = nextCn.stats.filter((entry) => entry.matchers.length > 0)

  const cnRetainedIds = new Set(nextCn.stats.flatMap((entry) => Object.values(entry.ids || {}).flat()))
  nextCn.statEquivalenceGroups = (nextCn.statEquivalenceGroups || [])
    .map((group) => ({
      ...group,
      ids: (group.ids || []).filter((id) => cnRetainedIds.has(id))
    }))
    .filter((group) => group.ids.length >= 2)
  nextCn.unqueryableStats = (nextCn.unqueryableStats || []).filter((entry) => cnRetainedIds.has(entry.id))

  return {
    cnCatalog: validateTradeCatalog(nextCn),
    intlCatalog: validateTradeCatalog(nextIntl),
    audit: {
      cnInternationalRemoved,
      cnBrokenMatchersRemoved,
      cnPollutedAliasesRemoved,
      intlBrokenMatchersRemoved,
      intlNegatedEntriesUpdated,
      intlNegatedMatchersAdded,
      removedAliasSamples
    }
  }
}

export async function refreshOfficialTradeCatalog({ baseCatalog, gameVersion, now = Date.now(), fetchImpl = fetch }) {
  const requestJson = async (url, headers, validate = (payload) => Array.isArray(payload?.result)) => {
    let response = null
    let networkError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await fetchImpl(url, { headers })
        break
      } catch (error) {
        networkError = error
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
      }
    }
    if (!response) throw new Error(`交易目录请求失败：${url}：${networkError?.message || '网络连接失败'}`)
    if (!response.ok) throw new Error(`官方交易目录请求失败：HTTP ${response.status} ${url}`)
    const payload = await response.json()
    if (!validate(payload)) throw new Error(`官方交易目录响应无效：${url}`)
    return payload
  }
  const requestText = async (url, headers) => {
    let response = null
    let networkError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await fetchImpl(url, { headers })
        break
      } catch (error) {
        networkError = error
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
      }
    }
    if (!response) throw new Error(`词缀目录请求失败：${url}：${networkError?.message || '网络连接失败'}`)
    if (!response.ok) throw new Error(`词缀目录请求失败：HTTP ${response.status} ${url}`)
    return response.text()
  }
  const [internationalStats, clipboardStats, stableStatsText] = await Promise.all([
    requestJson('https://www.pathofexile.com/api/trade/data/stats', {
      Accept: 'application/json',
      'User-Agent': 'PoePriceCheckerDev/1.0'
    }),
    requestJson(SIDEKICK_POE1_ZH_STATS_URL, {
      Accept: 'application/json',
      'User-Agent': 'PoePriceCheckerDev/1.0'
    }, Array.isArray),
    requestText(APT_POE1_EN_STATS_URL, {
      Accept: 'application/x-ndjson,text/plain',
      'User-Agent': 'PoePriceCheckerDev/1.0'
    })
  ])
  const cnHeaders = {
    Accept: 'application/json',
    Origin: 'https://poe.game.qq.com',
    'User-Agent': 'Mozilla/5.0',
    'X-Requested-With': 'XMLHttpRequest'
  }
  const cnStats = await requestJson('https://poe.game.qq.com/api/trade/data/stats', cnHeaders)
  const cnItems = await requestJson('https://poe.game.qq.com/api/trade/data/items', cnHeaders)
  const cnStatic = await requestJson('https://poe.game.qq.com/api/trade/data/static', cnHeaders)
  const official = createLocalizedOfficialTradeCatalog(
    upgradeBaseCatalog(baseCatalog),
    internationalStats,
    cnStats,
    now,
    cnItems
  )
  const currentItemNames = new Set(official.catalog.items.map(item => item.name))
  const retainedCurrencyLabels = Object.fromEntries(Object.entries(baseCatalog.currencyLabels || {})
    .filter(([, label]) => currentItemNames.has(label)))
  const currencyLabels = { ...retainedCurrencyLabels, ...officialCurrencyLabels(cnStatic) }
  official.catalog.currencyLabels = Object.fromEntries(Object.entries(currencyLabels)
    .sort(([a], [b]) => a.localeCompare(b, 'en')))
  official.catalog.sources.push('腾讯国服官方 /api/trade/data/static')
  const OpenCC = (await import('opencc-js')).default
  const toSimplified = OpenCC.Converter({ from: 'tw', to: 'cn' })
  const bridge = mergeClipboardStatMatchers(official.catalog, clipboardStats, toSimplified)
  const stableDefinitions = parseNdjson(stableStatsText)
  const stableRefs = attachStableStatRefs(bridge.catalog, stableDefinitions)
  const localizedNegation = reconcileLocalizedMatcherNegation(
    stableRefs.catalog,
    stableDefinitions,
    clipboardStats,
    toSimplified
  )
  const pseudoRefs = attachPseudoRuleMatcherRefs(localizedNegation.catalog)
  const result = {
    catalog: pseudoRefs.catalog,
    status: {
      ...official.status,
      clipboardCoverage: bridge.audit,
      stableRefCoverage: {
        ...stableRefs.audit,
        localizedNegation: localizedNegation.audit,
        pseudoRules: pseudoRefs.audit.pseudoRules,
        pseudoAliasesAdded: pseudoRefs.audit.aliasesAdded
      }
    }
  }
  result.catalog.gameVersion = String(gameVersion || baseCatalog.gameVersion || '')
  result.catalog.generatedAt = new Date(now).toISOString()
  result.status = {
    ...result.status,
    gameVersion: result.catalog.gameVersion,
    generatedAt: result.catalog.generatedAt,
    counts: {
      items: result.catalog.items.length,
      stats: result.catalog.stats.length,
      currencies: Object.keys(result.catalog.currencyLabels || {}).length,
      equivalenceGroups: result.catalog.statEquivalenceGroups.length,
      unqueryableStats: result.catalog.unqueryableStats.filter((entry) => (
        entry.provider === result.catalog.provider && entry.gameVersion === result.catalog.gameVersion
      )).length
    },
    sources: [...result.catalog.sources]
  }
  return result
}

async function main() {
  const [itemsFile, statsFile, outputFile, gameVersion] = process.argv.slice(2)
  if (itemsFile === '--sanitize-bundled') {
    const cnFile = statsFile || 'electron/modules/priceCheck/catalog.json'
    const intlFile = outputFile || 'electron/modules/priceCheck/catalog.international.json'
    const [cnRaw, intlRaw] = await Promise.all([
      readFile(cnFile, 'utf8'),
      readFile(intlFile, 'utf8')
    ])
    const { cnCatalog, intlCatalog, audit } = sanitizeBundledTradeCatalogs({
      cnCatalog: JSON.parse(cnRaw),
      intlCatalog: JSON.parse(intlRaw)
    })
    await Promise.all([
      writeFile(cnFile, `${JSON.stringify(cnCatalog, null, 2)}\n`),
      writeFile(intlFile, `${JSON.stringify(intlCatalog, null, 2)}\n`)
    ])
    console.log(JSON.stringify(audit, null, 2))
    return
  }
  if (itemsFile === '--official') {
    const inputOutputFile = statsFile
    const officialGameVersion = outputFile
    if (!inputOutputFile || !officialGameVersion) {
      throw new Error('用法: node scripts/generateTradeCatalog.js --official <catalog.json> <gameVersion>')
    }
    const baseCatalog = JSON.parse(await readFile(inputOutputFile, 'utf8'))
    const { catalog, status } = await refreshOfficialTradeCatalog({ baseCatalog, gameVersion: officialGameVersion })
    await writeFile(inputOutputFile, `${JSON.stringify(catalog, null, 2)}\n`)
    console.log(JSON.stringify(status))
    return
  }
  if (!itemsFile || !statsFile || !outputFile || !gameVersion) {
    throw new Error('用法: node scripts/generateTradeCatalog.js <items.ndjson> <stats.ndjson> <output.json> <gameVersion>')
  }
  const catalog = generateTradeCatalog({
    items: parseNdjson(await readFile(itemsFile, 'utf8')),
    stats: parseNdjson(await readFile(statsFile, 'utf8')),
    gameVersion
  })
  await writeFile(outputFile, `${JSON.stringify(catalog, null, 2)}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1 })
}
