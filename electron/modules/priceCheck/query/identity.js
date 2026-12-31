import { resolveCatalogStat } from '../catalogCore.js'
import { stripItemNameDecorations } from '../../../../shared/itemNameDecoration.js'
import { stripItemNameBasePrefixes } from '../../../../shared/itemNamePrefixes.js'
import { normalizeGemIdentityKey, resolveCnGemActiveSkillAlias } from '../../../../shared/vaalGemRules.js'
import { resolvePriceCheckCategory } from '../../../../shared/priceCheckMetadata.js'
import { safeUniqueItemImageId, uniqueItemImageUrl } from '../uniqueItemSnapshotCore.js'
import { MERCENARY_WARRANT_DISCRIMINATOR, safeQueryIdentityText, safeText } from './constants.js'

const hasCjkPunctuationVariant = (value) => /[（()）：:．・·]/.test(String(value || ''))
const normalizeCjkPunctuation = (value) => safeText(value)
  .replaceAll('（', '(')
  .replaceAll('）', ')')
  .replace(/\s*\(\s*/g, '(')
  .replace(/\s*\)/g, ')')
  .replace(/\s*[：:]\s*/g, ':')
  .replace(/\s*[．・·]\s*/g, '·')

const catalogQueryIdentityIndexes = new WeakMap()
const catalogUniqueNameBucketIndexes = new WeakMap()

function getCatalogUniqueNameBuckets(catalog) {
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  if (!catalog || typeof catalog !== 'object' || !items.length) return new Map()
  const cached = catalogUniqueNameBucketIndexes.get(catalog)
  if (cached && cached.itemsRef === items && cached.itemsLength === items.length) {
    return cached.buckets
  }
  const buckets = new Map()
  for (const entry of items) {
    if (entry?.unique !== true) continue
    const baseType = safeText(entry.baseType || entry.type)
    const name = safeText(entry.name)
    if (!baseType || !name) continue
    const key = `${baseType}\u0000${safeText(entry.discriminator)}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { names: [], nameSet: new Set(), colonPrefixes: new Set() }
      buckets.set(key, bucket)
    }
    if (!bucket.nameSet.has(name)) {
      bucket.nameSet.add(name)
      bucket.names.push(name)
      const colonMatch = name.match(/^([^:：\s]+)\s*[:：]/u)
      if (colonMatch) bucket.colonPrefixes.add(colonMatch[1])
    }
  }
  catalogUniqueNameBucketIndexes.set(catalog, { itemsRef: items, itemsLength: items.length, buckets })
  return buckets
}

function getCatalogQueryIdentityEntries(catalog) {
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  if (!catalog || typeof catalog !== 'object' || !items.length) return []
  const cached = catalogQueryIdentityIndexes.get(catalog)
  if (cached && cached.itemsRef === items && cached.itemsLength === items.length) {
    return cached.entries
  }
  const entries = items.filter((entry) => (
    (typeof entry?.queryName === 'string' && entry.queryName.trim()) ||
    (typeof entry?.queryType === 'string' && entry.queryType.trim())
  ))
  catalogQueryIdentityIndexes.set(catalog, { itemsRef: items, itemsLength: items.length, entries })
  return entries
}

export function resolveCatalogQueryIdentity(catalog, { name = '', type = '', discriminator = '', category = '' } = {}) {
  const normalizedName = safeText(name)
  const normalizedType = safeText(type)
  const normalizedDisc = safeText(discriminator)
  const categoryFamily = safeText(category).split('.')[0]
  if ((!normalizedName && !normalizedType) || !catalog?.items?.length) {
    return { queryName: '', queryType: '' }
  }
  const entries = getCatalogQueryIdentityEntries(catalog)
  if (!entries.length) return { queryName: '', queryType: '' }

  const pickUniqueValue = (matches, field, expectedTrimmed) => {
    if (!expectedTrimmed || !matches.length) return ''
    const narrowed = matches.length > 1 && categoryFamily
      ? matches.filter((entry) => safeText(entry.category) === categoryFamily)
      : matches
    const pool = narrowed.length ? narrowed : matches
    const values = [...new Set(
      pool
        .map((entry) => safeQueryIdentityText(entry[field]))
        .filter((value) => value && value.trim() === expectedTrimmed)
    )]
    return values.length === 1 ? values[0] : ''
  }

  let matches = []
  if (normalizedName) {
    matches = entries.filter((entry) => (
      entry.unique === true &&
      safeText(entry.name) === normalizedName &&
      (!normalizedType || safeText(entry.baseType || entry.type) === normalizedType) &&
      safeText(entry.discriminator) === normalizedDisc
    ))
    if (!matches.length && normalizedType) {
      matches = entries.filter((entry) => (
        entry.unique === true &&
        safeText(entry.name) === normalizedName &&
        safeText(entry.discriminator) === normalizedDisc
      ))
    }
  } else {
    matches = entries.filter((entry) => (
      entry.unique !== true &&
      safeText(entry.baseType || entry.type) === normalizedType &&
      safeText(entry.discriminator) === normalizedDisc
    ))
  }

  return {
    queryName: pickUniqueValue(matches, 'queryName', normalizedName),
    queryType: pickUniqueValue(matches, 'queryType', normalizedType)
  }
}

export function resolveNonUniqueBaseType(item, catalog) {
  const fallback = safeText(item.baseName || item.name)
  if (item.baseName || item.category === '通货' || item.rarity?.replace(/\s/g, '') === '传奇') return fallback

  const fullName = safeText(item.name)
  if (!fullName) return fallback
  const normalizedRarity = item.rarity?.replace(/\s/g, '') || ''
  const family = resolvePriceCheckCategory(item.category)?.category.split('.')[0] || ''
  if (catalog?.locale === 'en' && normalizedRarity === '魔法') {
    const normalized = fullName.replace(/\s+/g, ' ').toLowerCase()
    const word = value => /[\p{Script=Latin}\p{N}_]/u.test(value || '')
    const matches = []
    for (const entry of catalog.items || []) {
      if (entry.unique || (family && entry.category !== family)) continue
      const baseType = safeText(entry.baseType || entry.type)
      const needle = baseType.replace(/\s+/g, ' ').toLowerCase()
      if (!needle) continue
      for (let start = normalized.indexOf(needle); start >= 0; start = normalized.indexOf(needle, start + 1)) {
        const end = start + needle.length
        if (word(normalized[start - 1]) || word(normalized[end])) continue
        matches.push({ start, end, baseType })
      }
    }
    const maximal = matches.filter(match => !matches.some(other => other.start <= match.start && other.end >= match.end && other.end - other.start > match.end - match.start))
    const identities = new Set(maximal.map(match => match.baseType))
    if (identities.size > 1) throw new Error('魔法物品名称含多个底材候选，已阻止查询')
    return identities.size === 1 ? identities.values().next().value : fallback
  }

  const familyBaseTypes = new Set()
  const allBaseTypes = new Set()
  for (const entry of catalog?.items || []) {
    if (entry?.unique === true) continue
    const baseType = safeText(entry?.baseType || entry?.type)
    if (!baseType) continue
    allBaseTypes.add(baseType)
    if (family && safeText(entry?.category) === family) familyBaseTypes.add(baseType)
  }
  if (!allBaseTypes.size) return fallback

  const isMap = family === 'map'
  const strippedDisplayName = stripItemNameBasePrefixes(fullName, { isMap })
  const nameCandidates = strippedDisplayName ? [fullName, strippedDisplayName] : [fullName]
  const pickLongestUnique = (candidates) => {
    if (!candidates.size) return ''
    const longestLength = Math.max(...[...candidates].map((baseType) => baseType.length))
    const longest = [...candidates].filter((baseType) => baseType.length === longestLength)
    return longest.length === 1 ? longest[0] : ''
  }
  const matchExact = (pool) => {
    for (const candidate of nameCandidates) {
      if (pool.has(candidate)) return candidate
    }
    for (const candidate of nameCandidates) {
      if (!hasCjkPunctuationVariant(candidate)) continue
      const normalizedCandidate = normalizeCjkPunctuation(candidate)
      let matched = ''
      let ambiguous = false
      for (const baseType of pool) {
        if (!hasCjkPunctuationVariant(baseType)) continue
        if (normalizeCjkPunctuation(baseType) !== normalizedCandidate) continue
        if (matched && matched !== baseType) {
          ambiguous = true
          break
        }
        matched = baseType
      }
      if (matched && !ambiguous) return matched
    }
    if (family === 'gem') {
      for (const candidate of nameCandidates) {
        const normalizedKey = normalizeGemIdentityKey(candidate)
        if (!normalizedKey) continue
        let matched = ''
        let ambiguous = false
        for (const baseType of pool) {
          if (normalizeGemIdentityKey(baseType) !== normalizedKey) continue
          if (matched && matched !== baseType) {
            ambiguous = true
            break
          }
          matched = baseType
        }
        if (matched && !ambiguous) return matched
        const aliased = resolveCnGemActiveSkillAlias(candidate)
        if (aliased && pool.has(aliased)) return aliased
      }
    }
    return ''
  }
  const affixNames = normalizedRarity === '魔法'
    ? (item.modifiers || [])
        .filter((mod) => (
          mod?.type !== 'crafted' && (
            mod?.type === 'prefix' || mod?.type === 'suffix' ||
            mod?.affixType === 'prefix' || mod?.affixType === 'suffix'
          )
        ))
        .map((mod) => safeText(mod?.name))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
    : []
  const matchByStrippingAffixes = (pool) => {
    if (!affixNames.length) return ''
    for (const candidate of nameCandidates) {
      let remaining = candidate
      const pending = [...affixNames]
      while (pending.length) {
        let matchedIndex = -1
        let stripFromStart = false
        for (let idx = 0; idx < pending.length; idx += 1) {
          const affix = pending[idx]
          if (remaining.length <= affix.length) continue
          const atStart = remaining.startsWith(affix)
          const atEnd = remaining.endsWith(affix)
          if (!atStart && !atEnd) continue
          const startSpaced = atStart && /^\s/u.test(remaining.slice(affix.length))
          const endSpaced = atEnd && /\s$/u.test(remaining.slice(0, remaining.length - affix.length))
          if (matchedIndex < 0 || startSpaced || endSpaced) {
            matchedIndex = idx
            stripFromStart = atStart && (!atEnd || (startSpaced && !endSpaced))
            if (startSpaced || endSpaced) break
          }
        }
        if (matchedIndex < 0) break
        const [affix] = pending.splice(matchedIndex, 1)
        remaining = (stripFromStart ? remaining.slice(affix.length) : remaining.slice(0, -affix.length)).trim()
        if (!remaining) break
        if (pool.has(remaining)) return remaining
        const strippedRemaining = stripItemNameBasePrefixes(remaining, { isMap })
        if (strippedRemaining && pool.has(strippedRemaining)) return strippedRemaining
      }
    }
    return ''
  }
  const matchEndsWith = (pool) => {
    for (const candidate of nameCandidates) {
      const hits = new Set()
      for (const baseType of pool) {
        if (candidate.endsWith(baseType)) hits.add(baseType)
      }
      const picked = pickLongestUnique(hits)
      if (picked) return picked
    }
    return ''
  }
  const matchMagicLeadingBase = (pool) => {
    if (normalizedRarity !== '魔法') return ''
    for (const candidate of nameCandidates) {
      const hits = new Set()
      for (const baseType of pool) {
        if (
          candidate.length > baseType.length &&
          candidate.startsWith(baseType) &&
          /^\s/u.test(candidate.slice(baseType.length)) &&
          candidate.slice(baseType.length).trim().length > 0
        ) {
          hits.add(baseType)
        }
      }
      const picked = pickLongestUnique(hits)
      if (picked) return picked
    }
    return ''
  }

  const resolveInPool = (pool, { allowLeadingMagic = true } = {}) => (
    matchExact(pool) ||
    matchByStrippingAffixes(pool) ||
    matchEndsWith(pool) ||
    (allowLeadingMagic ? matchMagicLeadingBase(pool) : '')
  )

  if (family && familyBaseTypes.size > 0) {
    if (family === 'gem') {
      return matchExact(familyBaseTypes) || fallback
    }
    const inFamily = resolveInPool(familyBaseTypes, { allowLeadingMagic: true })
    if (inFamily) return inFamily
    // 明确大类且目录已存在同大类底材时，魔法物品严禁跨大类用词头/词尾误配命运卡或技能宝石短名。
    if (normalizedRarity === '魔法') {
      return matchExact(allBaseTypes) || fallback
    }
  }

  return resolveInPool(allBaseTypes, { allowLeadingMagic: false }) || fallback
}

export function resolveDirectMapBaseType(item, catalog) {
  const candidateBase = resolveNonUniqueBaseType(item, catalog)
  if (!candidateBase || candidateBase === 'Map' || candidateBase === '地图') return ''
  const isUnique = item.rarity?.replace(/\s/g, '') === '传奇'
  const match = (catalog?.items || []).find((entry) => (
    entry?.category === 'map' &&
    !entry.discriminator &&
    safeText(entry.baseType || entry.type) === candidateBase &&
    (isUnique || entry.unique !== true)
  ))
  return match ? safeText(match.baseType || match.type) : ''
}

export function resolveMercenaryWarrantIdentity(item, catalog, resolver) {
  if (!item?.mercenary || item.category !== '地图碎片' || !/^(?:佣兵凭证|傭兵契約書|Mercenary Warrant)$/.test(item.name)) return null
  const build = safeText(item.mercenary.build)
  const displayText = item.name === 'Mercenary Warrant'
    ? `Mercenary Warrant (${build})` : `${item.name}（${build}）`
  const matches = resolver ? resolver.build(catalog, build) : (catalog?.items || [])
    .filter(entry => entry?.discriminator === MERCENARY_WARRANT_DISCRIMINATOR && safeText(entry.text) === displayText)
    .map(entry => safeText(entry.baseType || entry.type)).filter(Boolean)
  const server = catalog?.locale === 'en' ? '国际服' : '国服'
  if (matches.length !== 1) {
    throw new Error(matches.length
      ? `${server}交易目录中的佣兵构建“${build || '未知'}”存在歧义`
      : `${server}交易目录中没有佣兵构建“${build || '未知'}”`)
  }
  return {
    build,
    displayText,
    type: matches[0]
  }
}

export function createMercenarySkillGroups(item, catalog, resolver) {
  const server = catalog?.locale === 'en' ? '国际服' : '国服'
  const resolveId = (name, lookupText, type, tier = null) => {
    const ids = resolver ? resolver.stat(catalog, name, type, tier) :
      [resolveCatalogStat(catalog, lookupText, 'mercenary').match?.id].filter(id => id?.startsWith(`mercenary.${type}_`))
    return ids.length === 1 ? ids[0] : null
  }
  return (item?.mercenary?.skills || []).map((group, groupIndex) => {
    const skillText = safeText(group.name)
    const skillId = resolveId(skillText, skillText, 'skill')
    if (!skillId) {
      throw new Error(`${server}交易目录无法识别佣兵主动技能“${skillText || '未知'}”`)
    }
    const key = `mercenary-group:${groupIndex}:${skillId}`
    const supports = (group.supports || []).map((support, supportIndex) => {
      const name = safeText(support.name || support.text)
      const tier = Number.isInteger(Number(support.tier)) && Number(support.tier) > 0 ? Number(support.tier) : null
      const lookupText = tier ? `${name} （等阶 ${tier}）` : name
      const supportId = resolveId(name, lookupText, 'support', tier)
      if (!supportId) {
        throw new Error(`${server}交易目录无法识别佣兵辅助技能“${safeText(support.text) || lookupText || '未知'}”`)
      }
      return {
        key: `${key}:support:${supportIndex}:${supportId}`,
        id: supportId,
        type: 'mercenary',
        text: safeText(support.text) || lookupText,
        name,
        tier,
        enabled: false
      }
    })
    return {
      key,
      enabled: false,
      skill: {
        key: `${key}:skill`,
        id: skillId,
        type: 'mercenary',
        text: skillText,
        name: skillText
      },
      supports
    }
  })
}

/**
 * 判断官方交易目录中该底材是否对应纯怪物/野兽（category === 'monster', unique !== true）条目，
 * 且不存在同名通货条目。用于国际服汉化还原剥离野兽正文行后，仍把 Item Class: Stackable Currency
 * 准确归类为已捕获野兽（monster.beast），避免误发 category: currency。
 */
export function isCatalogMonsterBaseType(catalog, baseType, discriminator = '') {
  const type = safeText(baseType)
  const disc = safeText(discriminator)
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  if (!type || !items.length) return false
  let hasMonster = false
  for (const entry of items) {
    if (safeText(entry?.discriminator) !== disc) continue
    const entryBase = safeText(entry?.baseType || entry?.type)
    if (entryBase !== type) continue
    if (entry?.unique !== true && entry?.category === 'monster') hasMonster = true
    if (entry?.category === 'currency') return false
  }
  return hasMonster
}

/**
 * 部分游戏内显示为“传奇”的单行物品（如传奇已捕获野兽“黑羽之莫丽根” / "Black Mórrigan"），
 * 在官方交易目录中只有 type（unique: false，无独立的 name 字段）。
 * 若向官方交易接口同时提交 query.name，会触发 HTTP 400: Unknown item name。
 */
export function isCatalogTypeOnlyUnique(item, catalog, baseType, discriminator = '') {
  const rawName = safeText(item?.name)
  const type = safeText(baseType)
  const disc = safeText(discriminator)
  if (!rawName || !type || item?.isUnidentified || item?.isMutated || item?.rarity?.replace(/\s/g, '') !== '传奇') {
    return false
  }
  if (safeText(item?.baseName) && safeText(item?.baseName) !== rawName) return false
  if (rawName !== type) return false
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  if (!items.length) return false
  let hasNonUniqueType = false
  for (const entry of items) {
    if (safeText(entry?.discriminator) !== disc) continue
    const entryBase = safeText(entry?.baseType || entry?.type)
    if (entry?.unique === true) {
      if (entryBase === type) return false
    } else if (entryBase === type) {
      hasNonUniqueType = true
    }
  }
  return hasNonUniqueType
}

/**
 * 传奇物品的名称在官方目录中通常唯一。当复制的底材因显示前缀或译名漂移而不在目录中时，
 * 若该传奇名只对应一个官方底材，则采用目录底材，避免整件物品因底材文本差异无法查价。
 */
export function resolveUniqueCatalogBaseType(item, catalog, baseType) {
  const name = safeText(item?.name)
  const type = safeText(baseType)
  if (!name || item?.isUnidentified || item?.rarity?.replace(/\s/g, '') !== '传奇') return type
  const uniques = (catalog?.items || []).filter(entry => entry?.unique === true)
  if (uniques.some(entry => safeText(entry.name) === name && safeText(entry.baseType || entry.type) === type)) return type
  // 复制底材本身是有效官方底材却与传奇名不符时属于身份矛盾，保持原样交给后续严格校验。
  if ((catalog?.items || []).some(entry => safeText(entry.baseType || entry.type) === type)) return type
  const names = new Set([name, name.replace(/^(?:[秽穢]生\s*|Foulborn\s+)/, '')])
  const matched = uniques.filter(entry => names.has(safeText(entry.name)))
  const currentBases = new Set(matched
    .filter(entry => safeText(entry.discriminator) !== 'legacy')
    .map(entry => safeText(entry.baseType || entry.type))
    .filter(Boolean))
  const bases = currentBases.size
    ? currentBases
    : new Set(matched.map(entry => safeText(entry.baseType || entry.type)).filter(Boolean))
  return bases.size === 1 ? bases.values().next().value : type
}

/**
 * 当第三方补丁改写已鉴定传奇物品名称（如增加“地图:”前缀、尾部空格备注或方括号标签）导致无法精确命中官方目录时，
 * 仅在同底材+同 discriminator 的官方传奇候选中执行装饰清洗、非官方冒号前缀剥离与唯一空白边界前缀匹配，
 * 避免误伤官方自带冒号传奇（如“契约：...”）、【仿品】及前缀相近条目。
 */
export function resolveUniqueCatalogName(item, catalog, baseType, discriminator = '') {
  const rawName = safeText(item?.name)
  const type = safeText(baseType)
  const disc = safeText(discriminator)
  if (!rawName || item?.isUnidentified || item?.isMutated || item?.rarity?.replace(/\s/g, '') !== '传奇' || !type || !catalog?.items?.length) {
    return rawName
  }
  const bucket = getCatalogUniqueNameBuckets(catalog).get(`${type}\u0000${disc}`)
  if (!bucket || !bucket.names.length) return rawName
  if (bucket.nameSet.has(rawName)) return rawName

  const cleaned = stripItemNameDecorations(rawName)
  if (cleaned && bucket.nameSet.has(cleaned)) return cleaned

  const attempts = []
  if (cleaned) attempts.push(cleaned)

  const colonMatch = cleaned.match(/^([^:：\s]{1,16})\s*[:：]\s*(.+)$/u)
  if (colonMatch && !bucket.colonPrefixes.has(colonMatch[1])) {
    const afterColon = stripItemNameDecorations(colonMatch[2])
    if (afterColon && bucket.nameSet.has(afterColon)) return afterColon
    if (afterColon && !attempts.includes(afterColon)) attempts.push(afterColon)
  }

  for (const text of attempts) {
    const prefixMatches = bucket.names.filter((officialName) => (
      text.length > officialName.length &&
      text.startsWith(officialName) &&
      /^\s/u.test(text.slice(officialName.length))
    ))
    if (prefixMatches.length > 1) return rawName
    if (prefixMatches.length === 1) {
      const matched = prefixMatches[0]
      const trailing = text.slice(matched.length).trim()
      const trailingTokens = trailing ? trailing.split(/\s+/u) : []
      const hasOtherOfficialCandidate = (trailing && trailing !== matched && bucket.nameSet.has(trailing)) ||
        trailingTokens.some((token) => token !== matched && bucket.nameSet.has(token))
      if (hasOtherOfficialCandidate) return rawName
      return matched
    }
  }

  return rawName
}

export function resolveFoulbornUniqueName(item, catalog, baseType, discriminator = '') {
  const name = safeText(item.name)
  if (item.isUnidentified || item.rarity?.replace(/\s/g, '') !== '传奇' || !item.isMutated) return name
  const type = safeText(baseType)
  const disc = safeText(discriminator)
  const find = (candidate) => (catalog?.items || []).filter((entry) => (
    entry.unique === true &&
    safeText(entry.name) === candidate &&
    safeText(entry.baseType || entry.type) === type &&
    safeText(entry.discriminator) === disc
  ))
  const exact = find(name)
  if (exact.length === 1) return name
  if (!exact.length && /^(?:[秽穢]生|Foulborn\s+)/.test(name)) {
    const originalName = name.replace(/^(?:[秽穢]生\s*|Foulborn\s+)/, '')
    if (find(originalName).length === 1) return originalName
  }
  throw new Error(`无法识别秽生传奇“${name}”的官方查询身份`)
}

export function resolveUniqueModifierSnapshot(item, catalog, baseType, identityName = item.name, discriminator = '') {
  if (item?.isUnidentified || item?.rarity?.replace(/\s/g, '') !== '传奇') return null
  const name = safeText(identityName)
  const type = safeText(baseType)
  const disc = safeText(discriminator)
  if (!name || !type) return null
  const matches = (catalog?.items || []).filter((entry) => (
    entry?.unique === true &&
    entry?.uniqueSnapshotCovered === true &&
    safeText(entry.name) === name &&
    safeText(entry.baseType || entry.type) === type &&
    Array.isArray(entry.uniqueModifierMatchers)
  ))
  const snapshot = matches.find((entry) => safeText(entry.discriminator) === disc) || matches[0]
  return snapshot ? { matchers: snapshot.uniqueModifierMatchers } : null
}

export function resolveUnidentifiedUnique(model, catalog) {
  if (model?.item?.rarity !== '传奇' || !model.item.unidentified) return model
  if (model.identity?.category === 'map' && model.identity?.discriminator === 'map') {
    const baseType = catalog?.locale === 'en' ? 'Map' : '地图'
    model.identity = { ...model.identity, name: '', type: baseType, discriminator: 'map', nameEnabled: true }
    model.identityResolution = { required: false, baseType, candidates: [] }
    return model
  }
  const baseType = safeText(model.identity?.type || model.item.baseType)
  const candidates = []
  const seen = new Set()
  for (const entry of catalog?.items || []) {
    const entryBase = safeText(entry.baseType || entry.type)
    const name = safeText(entry.name)
    if (entry.unique !== true || entryBase !== baseType || !name) continue
    const key = `${name}\u0000${entryBase}`
    if (seen.has(key)) continue
    seen.add(key)
    const imageId = safeUniqueItemImageId(entry.imageId)
    candidates.push({
      key,
      name,
      baseType: entryBase,
      legacy: entry.legacy === true,
      imageId,
      imageUrl: uniqueItemImageUrl(imageId)
    })
  }
  candidates.sort((a, b) => Number(a.legacy) - Number(b.legacy) || a.name.localeCompare(b.name, 'zh-CN'))
  if (candidates.length === 1) {
    const queryIdentity = resolveCatalogQueryIdentity(catalog, {
      name: candidates[0].name,
      type: candidates[0].baseType,
      discriminator: model.identity?.discriminator,
      category: model.identity?.category
    })
    model.identity = {
      ...model.identity,
      name: candidates[0].name,
      type: candidates[0].baseType,
      ...(queryIdentity.queryName ? { queryName: queryIdentity.queryName } : {}),
      ...(queryIdentity.queryType ? { queryType: queryIdentity.queryType } : {}),
      nameEnabled: true
    }
    model.identityResolution = { required: false, baseType, candidates }
  } else {
    model.identity = { ...model.identity, name: '', type: baseType, nameEnabled: true }
    model.identityResolution = {
      required: true,
      baseType,
      candidates,
      message: candidates.length ? '请选择这件未鉴定传奇的实际名称' : '官方交易目录中没有找到该底材的传奇候选'
    }
  }
  return model
}
