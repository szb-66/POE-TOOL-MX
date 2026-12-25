/**
 * Purpose: 改造石模式与点金石模式的「智能崇高石」评估器（纯基于达标条件与 3.30 规则，不依赖通货动态价格）。
 * Inputs: itemInfo、目标词缀组合、制作模式与可选离线词缀数据集（dataset）。
 * Outputs: 结构化 exaltedPlan（是否补崇高、是否需富豪桥接、空槽位信息、命中率参考及人类可读原因）。
 * Safety: 严格遵守 PoE1 3.30 规则（崇高仅用于稀有、普通装备 3P3S=6 词上限、珠宝 2P2S=4 词上限、药剂不可用、
 *         同 ModGroup / 低 T 占坑互斥、至少已命中 1 条目标且仅差 1 条达标才补崇高，避免对 0 命中垃圾装备空烧）。
 */

import { stripFixedValueAnnotation } from '../../../shared/itemModifierText.js'
import { stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import { expandAffixPatternsForMatching, lookupCrossServerBaseSourceIds } from './crossServerMap.js'
import { eligibleModifierTiers } from './craftState.js'
import { findBaseByName, getDatasetIndex } from './datasetIndex.js'
import { matchAffixes } from '../item/matcher.js'

const CLASSIC_INFLUENCES = new Set(['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'])
const EXPLICIT_MODIFIER_TYPES = new Set(['prefix', 'suffix', 'explicit', 'fractured', 'crafted'])
const FLASK_CATEGORIES = new Set([
  '生命药剂', '魔力药剂', '复合药剂', '混合药剂', '功能药剂', '暴击药剂',
  '生命藥劑', '魔力藥劑', '複合藥劑', '混合藥劑', '功能藥劑', '暴擊藥劑',
  'Life Flasks', 'Mana Flasks', 'Hybrid Flasks', 'Utility Flasks', 'Critical Utility Flasks'
])
const JEWEL_CATEGORIES = new Set([
  '珠宝', '深渊珠宝', '星团珠宝', '珠寶', '深淵珠寶', '星團珠寶',
  'Jewels', 'Abyss Jewels', 'Cluster Jewels'
])
const CLUSTER_JEWEL_CATEGORIES = new Set(['星团珠宝', '星團珠寶', 'Cluster Jewels'])
const CJK_RE = /[\u3400-\u9fff]/u

const CATEGORY_TO_ITEM_CLASSES = Object.freeze({
  胸甲: ['BodyArmour'],
  身体护甲: ['BodyArmour'],
  头盔: ['Helmet'],
  头部: ['Helmet'],
  手套: ['Gloves'],
  鞋子: ['Boots'],
  长靴: ['Boots'],
  盾: ['Shield'],
  盾牌: ['Shield'],
  戒指: ['Ring'],
  项链: ['Amulet'],
  护身符: ['Amulet'],
  腰带: ['Belt'],
  箭袋: ['Quiver'],
  爪: ['Claw'],
  匕首: ['Dagger', 'RuneDagger'],
  符文匕首: ['RuneDagger', 'Dagger'],
  法杖: ['Wand'],
  单手剑: ['OneHandSword', 'ThrustingOneHandSword'],
  细剑: ['ThrustingOneHandSword', 'OneHandSword'],
  单手斧: ['OneHandAxe'],
  单手锤: ['OneHandMace'],
  短杖: ['Sceptre'],
  权杖: ['Sceptre'],
  弓: ['Bow'],
  长杖: ['Staff', 'Warstaff'],
  战杖: ['Warstaff', 'Staff'],
  双手剑: ['TwoHandSword'],
  双手斧: ['TwoHandAxe'],
  双手锤: ['TwoHandMace'],
  珠宝: ['Jewel'],
  深渊珠宝: ['AbyssJewel'],
  'Body Armours': ['BodyArmour'],
  Helmets: ['Helmet'],
  Gloves: ['Gloves'],
  Boots: ['Boots'],
  Shields: ['Shield'],
  Rings: ['Ring'],
  Amulets: ['Amulet'],
  Belts: ['Belt'],
  Quivers: ['Quiver'],
  Claws: ['Claw'],
  Daggers: ['Dagger', 'RuneDagger'],
  'Rune Daggers': ['RuneDagger', 'Dagger'],
  Wands: ['Wand'],
  'One Hand Swords': ['OneHandSword', 'ThrustingOneHandSword'],
  'Thrusting One Hand Swords': ['ThrustingOneHandSword', 'OneHandSword'],
  'One Hand Axes': ['OneHandAxe'],
  'One Hand Maces': ['OneHandMace'],
  Sceptres: ['Sceptre'],
  Bows: ['Bow'],
  Staves: ['Staff', 'Warstaff'],
  Warstaves: ['Warstaff', 'Staff'],
  'Two Hand Swords': ['TwoHandSword'],
  'Two Hand Axes': ['TwoHandAxe'],
  'Two Hand Maces': ['TwoHandMace'],
  Jewels: ['Jewel'],
  'Abyss Jewels': ['AbyssJewel']
})

const BASE_POOL_CACHE = new WeakMap()

function cleanEffectText(value = '') {
  return stripFixedValueAnnotation(String(value))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

function effectPatternRegex(pattern) {
  const numeric = '[+\\-]?\\d+(?:\\.\\d+)?'
  const source = cleanEffectText(pattern)
    .split('#')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join(numeric)
  return new RegExp(`^${source}$`, 'u')
}

function normalizeTextShape(value = '') {
  return cleanEffectText(value)
    .replace(/\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\+#/g, '#')
    .replace(/#+/g, '#')
    .toLowerCase()
}

function isFlaskCategory(category = '') {
  const text = String(category || '').trim()
  return FLASK_CATEGORIES.has(text) || /药剂|藥劑|Flask/i.test(text)
}

function isJewelCategory(category = '') {
  const text = String(category || '').trim()
  return JEWEL_CATEGORIES.has(text) || /珠宝|珠寶|Jewel/i.test(text)
}

function isClusterJewelCategory(category = '') {
  const text = String(category || '').trim()
  return CLUSTER_JEWEL_CATEGORIES.has(text) || /星团|星團|Cluster\s+Jewel/i.test(text)
}

function normalizeCondition(condition) {
  if (typeof condition === 'string') {
    const keyword = condition.trim()
    return keyword ? { kind: 'keyword', keyword, effectPattern: '', affixType: '', minTier: null } : null
  }
  if (!condition || typeof condition !== 'object') return null
  const effectPattern = String(condition.effectPattern || '').trim()
  const keyword = String(condition.keyword || condition.displayName || effectPattern).trim()
  if (!keyword && !effectPattern) return null
  const tier = Math.trunc(Number(condition.minTier))
  return {
    ...condition,
    kind: condition.kind === 'catalog' && effectPattern ? 'catalog' : 'keyword',
    keyword,
    effectPattern,
    affixType: condition.affixType === 'prefix' || condition.affixType === 'suffix' ? condition.affixType : '',
    minTier: tier > 0 ? tier : null
  }
}

function conditionIdentityKey(condition) {
  if (!condition) return ''
  return condition.kind === 'catalog'
    ? `catalog:${cleanEffectText(condition.effectPattern).toLocaleLowerCase('zh-CN')}`
    : `keyword:${String(condition.keyword || '').trim().toLocaleLowerCase('zh-CN')}`
}

function normalizeGroups(affixGroupsOrRequired, selectedAffixes = [], selectedCount = 1) {
  const raw = Array.isArray(affixGroupsOrRequired)
    && affixGroupsOrRequired.some((entry) => entry && typeof entry === 'object' && ('requiredAffixes' in entry || 'selectedAffixes' in entry))
    ? affixGroupsOrRequired
    : [{
        id: 'affix_group_1',
        name: '组合 1',
        enabled: true,
        requiredAffixes: affixGroupsOrRequired ?? [],
        selectedAffixes,
        selectedCount
      }]
  return raw
    .filter((group) => group && group.enabled !== false)
    .map((group, index) => {
      const required = (group.requiredAffixes ?? [])
        .filter((condition) => condition?.enabled !== false)
        .map(normalizeCondition)
        .filter(Boolean)
      const selected = (group.selectedAffixes ?? [])
        .filter((condition) => condition?.enabled !== false)
        .map(normalizeCondition)
        .filter(Boolean)
      if (!required.length && !selected.length) return null
      const requiredSelectedCount = selected.length
        ? Math.max(1, Math.min(selected.length, Math.trunc(Number(group.selectedCount)) || 1))
        : 0
      return {
        id: String(group.id || `affix_group_${index + 1}`),
        name: String(group.name || `组合 ${index + 1}`),
        required,
        selected,
        selectedCount: requiredSelectedCount
      }
    })
    .filter(Boolean)
}

function modifierAffixSlot(modifier) {
  if (!modifier || typeof modifier !== 'object') return null
  if (modifier.affixType === 'prefix' || modifier.type === 'prefix') return 'prefix'
  if (modifier.affixType === 'suffix' || modifier.type === 'suffix') return 'suffix'
  return null
}

function extractExplicitModifiers(itemInfo) {
  const modifiers = Array.isArray(itemInfo?.modifiers) ? itemInfo.modifiers : []
  const structured = modifiers.filter((modifier) => modifier && typeof modifier === 'object' && EXPLICIT_MODIFIER_TYPES.has(modifier.type))
  if (structured.length) {
    return {
      known: true,
      entries: structured.map((modifier) => ({
        type: String(modifier.type || ''),
        name: String(modifier.name || ''),
        text: cleanEffectText(modifier.text || modifier.lines?.join('\n') || ''),
        aliases: [...(modifier.textAliases || []), ...(modifier.nameAliases || []), ...(itemInfo?.modTextAliases?.[modifier.text] ?? [])],
        tier: Math.trunc(Number(modifier.tier)) || 0,
        slot: modifierAffixSlot(modifier),
        fractured: modifier.type === 'fractured',
        crafted: modifier.type === 'crafted'
      }))
    }
  }
  const detailedMods = Array.isArray(itemInfo?.detailedMods) ? itemInfo.detailedMods : []
  if (detailedMods.length) {
    return {
      known: true,
      entries: detailedMods.map((modifier) => ({
        type: String(modifier.type || ''),
        name: String(modifier.name || ''),
        text: cleanEffectText(modifier.text || modifier.lines?.join('\n') || ''),
        aliases: [...(modifier.textAliases || []), ...(modifier.nameAliases || []), ...(itemInfo?.modTextAliases?.[modifier.text] ?? [])],
        tier: Math.trunc(Number(modifier.tier)) || 0,
        slot: modifierAffixSlot(modifier),
        fractured: modifier.type === 'fractured',
        crafted: modifier.type === 'crafted'
      }))
    }
  }
  return { known: false, entries: [] }
}

function candidateModifiersForMatch(itemInfo) {
  const structured = Array.isArray(itemInfo?.modifiers) && itemInfo.modifiers.length
    ? itemInfo.modifiers
    : (itemInfo?.detailedMods ?? [])
  const candidates = structured.map((modifier) => ({
    name: String(modifier.name || ''),
    text: cleanEffectText(modifier.text || modifier.lines?.join('\n') || ''),
    aliases: [...(modifier.textAliases || []), ...(modifier.nameAliases || [])],
    tier: Math.trunc(Number(modifier.tier)) || 0
  }))
  const existingTexts = new Set(candidates.map((modifier) => modifier.text))
  for (const text of [...(itemInfo?.implicitMods ?? []), ...(itemInfo?.explicitMods ?? []), ...(itemInfo?.craftedMods ?? [])]) {
    const normalized = cleanEffectText(text)
    if (normalized && !existingTexts.has(normalized)) {
      candidates.push({ name: '', text: normalized, aliases: [...(itemInfo?.modTextAliases?.[text] ?? [])], tier: 0 })
      existingTexts.add(normalized)
    }
  }
  return candidates
}

function matchConditionAgainstItem(condition, candidates) {
  if (!condition) return false
  const patterns = condition.kind === 'catalog'
    ? expandAffixPatternsForMatching(condition).map(effectPatternRegex)
    : []
  return candidates.some((modifier) => {
    const texts = patterns.length ? [modifier.text, ...(modifier.aliases ?? [])] : []
    const effectMatches = condition.kind === 'catalog'
      ? texts.some((text) => patterns.some((pattern) => pattern.test(text)))
      : modifier.name.includes(condition.keyword)
        || modifier.text.includes(condition.keyword)
        || modifier.aliases?.some((value) => value.includes(condition.keyword))
    if (!effectMatches) return false
    return condition.minTier === null || (modifier.tier > 0 && modifier.tier <= condition.minTier)
  })
}

function isConditionBlockedByLowerTierOnItem(condition, conditionSlot, explicitEntries) {
  if (!condition || condition.kind !== 'catalog' || condition.minTier === null) return false
  const patterns = expandAffixPatternsForMatching(condition).map(effectPatternRegex)
  if (!patterns.length) return false
  return explicitEntries.some((modifier) => {
    if (!(modifier.tier > 0 && modifier.tier > condition.minTier)) return false
    if (conditionSlot && conditionSlot !== 'any' && modifier.slot && modifier.slot !== conditionSlot) return false
    const texts = [modifier.text, ...(modifier.aliases ?? [])]
    return texts.some((text) => patterns.some((pattern) => pattern.test(text)))
  })
}

function resolveBaseFromDataset(dataset, itemInfo) {
  if (!dataset || typeof dataset !== 'object' || !itemInfo) return null
  if (isClusterJewelCategory(itemInfo.category)) return null
  const category = String(itemInfo.category || '').trim()
  const simplifiedCategory = CJK_RE.test(category) ? toSimplifiedChinese(category, { from: 'tw', to: 'cn' }).trim() : category
  const allowedClasses = CATEGORY_TO_ITEM_CLASSES[category] || CATEGORY_TO_ITEM_CLASSES[simplifiedCategory] || null

  const rawNames = [itemInfo.baseName, itemInfo.name]
    .filter(Boolean)
    .flatMap((value) => {
      const trimmed = String(value).trim()
      const simplified = CJK_RE.test(trimmed) ? toSimplifiedChinese(trimmed, { from: 'tw', to: 'cn' }).trim() : trimmed
      const stripped = stripItemNameBasePrefixes(trimmed)
      const strippedSimplified = CJK_RE.test(stripped) ? toSimplifiedChinese(stripped, { from: 'tw', to: 'cn' }).trim() : stripped
      return [...new Set([trimmed, simplified, stripped, strippedSimplified].filter(Boolean))]
    })

  for (const name of rawNames) {
    if (allowedClasses?.length) {
      for (const itemClass of allowedClasses) {
        const hit = findBaseByName(dataset, name, { itemClass })
        if (hit) return hit
      }
    }
    const anyHit = findBaseByName(dataset, name)
    if (anyHit && (!allowedClasses?.length || allowedClasses.includes(anyHit.itemClass))) {
      return anyHit
    }
  }

  const { basesById } = getDatasetIndex(dataset)
  const basesBySourceId = new Map()
  for (const base of basesById.values()) {
    if (base.sourceId) basesBySourceId.set(base.sourceId, base)
  }
  for (const name of rawNames) {
    const sourceIds = lookupCrossServerBaseSourceIds(name)
    for (const sourceId of sourceIds) {
      const hit = basesBySourceId.get(sourceId)
      if (hit && (!allowedClasses?.length || allowedClasses.includes(hit.itemClass))) {
        return hit
      }
    }
  }

  return null
}

function normalizeVariantFromItem(itemInfo) {
  const influences = [...new Set(
    (Array.isArray(itemInfo?.influences) ? itemInfo.influences : [])
      .map((entry) => String(entry || '').trim().toLowerCase())
      .filter((entry) => CLASSIC_INFLUENCES.has(entry))
  )]
  if (influences.length >= 1 && influences.length <= 2) {
    return { kind: 'influenced', influences, fracturedTierId: null, implicits: [] }
  }
  return { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
}

function getCachedNaturalPool(dataset, base, itemLevel, variant) {
  let cache = BASE_POOL_CACHE.get(dataset)
  if (!cache) {
    cache = new Map()
    BASE_POOL_CACHE.set(dataset, cache)
  }
  const key = `${base.id}|${itemLevel}|${variant.kind}|${(variant.influences || []).join(',')}`
  const existing = cache.get(key)
  if (existing) return existing

  const emptyState = { rarity: 'rare', prefixes: [], suffixes: [], influences: variant.influences || [], implicits: [], meta: {} }
  const entries = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { source: 'natural' })
    .filter((entry) => Number(entry.weight) > 0)

  const byShape = new Map()
  for (const entry of entries) {
    const shapes = new Set([
      normalizeTextShape(entry.modifier.effectKey),
      normalizeTextShape(entry.tier.text)
    ].filter(Boolean))
    for (const shape of shapes) {
      let bucket = byShape.get(shape)
      if (!bucket) {
        bucket = []
        byShape.set(shape, bucket)
      }
      bucket.push(entry)
    }
  }

  const prepared = { entries, byShape }
  if (cache.size > 256) cache.clear()
  cache.set(key, prepared)
  return prepared
}

function detectMetaRestrictions(explicitEntries) {
  let cannotRollAttack = false
  let cannotRollCaster = false
  for (const entry of explicitEntries) {
    if (!entry.crafted) continue
    const lowered = cleanEffectText(entry.text).toLowerCase()
    if (/无法骰出攻击词缀|無法骰出攻擊詞綴|cannot roll attack modifiers/.test(lowered)) {
      cannotRollAttack = true
    }
    if (/无法骰出法术词缀|無法骰出法術詞綴|cannot roll caster modifiers/.test(lowered)) {
      cannotRollCaster = true
    }
  }
  return { cannotRollAttack, cannotRollCaster }
}

function matchPoolEntriesForExplicit(explicitEntry, naturalPool) {
  const texts = [explicitEntry.text, ...(explicitEntry.aliases || [])].filter(Boolean)
  const matchedEntries = []
  const seenModIds = new Set()
  for (const text of texts) {
    const shape = normalizeTextShape(text)
    const candidates = naturalPool.byShape.get(shape)
    if (!candidates?.length) continue
    for (const candidate of candidates) {
      if (explicitEntry.slot && candidate.modifier.affixType !== explicitEntry.slot) continue
      if (!seenModIds.has(candidate.modifier.id)) {
        seenModIds.add(candidate.modifier.id)
        matchedEntries.push(candidate)
      }
    }
  }
  return matchedEntries
}

function filterPoolByMeta(entries, { cannotRollAttack, cannotRollCaster }) {
  if (!cannotRollAttack && !cannotRollCaster) return entries
  return entries.filter(({ modifier }) => {
    const tags = Array.isArray(modifier.tags) ? modifier.tags : []
    if (cannotRollAttack && (tags.includes('attack') || tags.includes('攻击'))) return false
    if (cannotRollCaster && (tags.includes('caster') || tags.includes('法术') || tags.includes('施法'))) return false
    return true
  })
}

function matchingPoolEntriesForCondition(condition, poolEntries) {
  if (!condition || !poolEntries.length) return []
  const isCatalog = condition.kind === 'catalog'
  const expandedPatterns = isCatalog ? expandAffixPatternsForMatching(condition) : []
  const patternShapes = isCatalog
    ? new Set(expandedPatterns.map((pattern) => normalizeTextShape(pattern)).filter(Boolean))
    : null
  const patternRegexes = isCatalog ? expandedPatterns.map(effectPatternRegex) : []
  const kw = String(condition.keyword || '').trim()
  const matched = []
  for (const entry of poolEntries) {
    const { modifier, tier } = entry
    if (condition.affixType && modifier.affixType !== condition.affixType) continue
    if (isCatalog) {
      if (condition.minTier !== null) {
        const tierNum = Math.trunc(Number(tier.tier))
        if (!(tierNum > 0 && tierNum <= condition.minTier)) continue
      }
      const effectShape = normalizeTextShape(modifier.effectKey)
      const tierShape = normalizeTextShape(tier.text)
      const shapeMatch = (effectShape && patternShapes.has(effectShape)) || (tierShape && patternShapes.has(tierShape))
      if (!shapeMatch) {
        const texts = [cleanEffectText(modifier.effectKey), cleanEffectText(tier.text)].filter(Boolean)
        if (!texts.some((text) => patternRegexes.some((pattern) => pattern.test(text)))) continue
      }
      matched.push(entry)
    } else if (kw) {
      if (
        String(modifier.name || '').includes(kw)
        || String(modifier.effectKey || '').includes(kw)
        || String(tier.text || '').includes(kw)
      ) {
        matched.push(entry)
      }
    }
  }
  return matched
}

/**
 * 判断某个词缀组合在魔法品质（最多 1 前 + 1 后）下是否无论如何都不可能凑到「仅差 1 条」。
 * 例如：需要 3 条前缀、3 条后缀、或总共 4+ 条词缀 -> 必须先经富豪升级为稀有，再靠崇高补齐。
 */
function groupExceedsMagicOneAwayCapacity(analyzedGroup) {
  const { reqStates, selStates, group } = analyzedGroup
  const requiredPrefixCount = reqStates.filter((s) => s.slot === 'prefix').length
  const requiredSuffixCount = reqStates.filter((s) => s.slot === 'suffix').length
  const reqKeys = new Set(reqStates.map((s) => s.key).filter(Boolean))
  const distinctSelCount = selStates.filter((s) => !reqKeys.has(s.key)).length
  const effectiveSelNeed = Math.min(group.selectedCount, distinctSelCount)
  const totalGoalAffixes = reqStates.length + effectiveSelNeed

  // 魔法最多同时持有 2 条词缀（1 前 + 1 后），因此目标 ≥ 4 条必然无法在魔法态达到差 1 条
  if (totalGoalAffixes >= 4) return true
  // 必选同侧 ≥ 3 条（魔法同侧最多 1 条，至少还差 2 条）
  if (requiredPrefixCount >= 3 || requiredSuffixCount >= 3) return true
  // 必选同侧 2 条 + 挑选池全是同侧且至少要 1 条 -> 同样同侧 ≥ 3 条
  const distinctSelStates = selStates.filter((s) => !reqKeys.has(s.key))
  if (effectiveSelNeed >= 1 && distinctSelStates.length > 0) {
    if (requiredPrefixCount + effectiveSelNeed >= 3 && distinctSelStates.every((s) => s.slot === 'prefix')) return true
    if (requiredSuffixCount + effectiveSelNeed >= 3 && distinctSelStates.every((s) => s.slot === 'suffix')) return true
  }
  return false
}

function formatPercent(prob) {
  const pct = Number(prob) * 100
  if (!Number.isFinite(pct) || pct <= 0) return '0%'
  if (pct >= 10) return `${pct.toFixed(1)}%`
  if (pct >= 1) return `${pct.toFixed(2)}%`
  return `${pct.toFixed(3)}%`
}

function buildResult(partial = {}) {
  return {
    enabled: true,
    mode: 'alchemy',
    shouldExalted: false,
    shouldRegalBridge: false,
    reason: 'skipped',
    skipExaltedReason: '',
    actionReason: '',
    hitProbability: null,
    openPrefixes: 0,
    openSuffixes: 0,
    maxPrefixes: 3,
    maxSuffixes: 3,
    minMissingCount: null,
    ...partial
  }
}

export function evaluateSmartExaltedPlan(itemInfo, affixGroupsOrRequired, options = {}) {
  const {
    mode = 'alchemy',
    enableExalted = false,
    enableRegal = false,
    selectedAffixes = [],
    selectedCount = 1,
    matchResult = null,
    dataset = null,
    resolveAffixType = null
  } = options

  if (!enableExalted || !['alteration', 'alchemy'].includes(mode)) {
    return buildResult({ enabled: false, mode, reason: 'disabled' })
  }

  if (!itemInfo || typeof itemInfo !== 'object') {
    return buildResult({ mode, reason: 'no_item' })
  }

  if (itemInfo.isLegendary || itemInfo.isCorrupted || itemInfo.isMirrored || itemInfo.isUnmodifiable) {
    return buildResult({ mode, reason: 'unmodifiable', skipExaltedReason: '该装备状态不可修改，跳过崇高石' })
  }

  if (isFlaskCategory(itemInfo.category)) {
    return buildResult({
      mode,
      maxPrefixes: 1,
      maxSuffixes: 1,
      reason: 'flask_unsupported',
      skipExaltedReason: '药剂无法升级为稀有或使用崇高石，跳过崇高'
    })
  }

  const effectiveMatch = matchResult ?? matchAffixes(itemInfo, affixGroupsOrRequired, selectedAffixes, selectedCount)
  if (effectiveMatch?.isMatch) {
    return buildResult({
      mode,
      reason: 'already_matched',
      skipExaltedReason: '已满足达标条件，跳过崇高石'
    })
  }

  const groups = normalizeGroups(affixGroupsOrRequired, selectedAffixes, selectedCount)
  if (!groups.length) {
    return buildResult({ mode, reason: 'no_targets', skipExaltedReason: '未配置有效目标词缀，跳过崇高石' })
  }

  const rarity = String(itemInfo.rarity || '').replace(/\s+/g, '')
  const isMagicBridgeCandidate = mode === 'alteration' && enableRegal && rarity === '魔法'
  if (rarity !== '稀有' && !isMagicBridgeCandidate) {
    return buildResult({
      mode,
      reason: 'not_rare',
      skipExaltedReason: rarity === '魔法'
        ? '崇高石仅可用于稀有装备（需先经富豪石升级为稀有）'
        : '当前装备非稀有品质，无法使用崇高石'
    })
  }

  const base = resolveBaseFromDataset(dataset, itemInfo)
  const fallbackJewel = isJewelCategory(itemInfo.category)
  const maxP = Number(base?.maxAffixes?.prefix) > 0 ? Number(base.maxAffixes.prefix) : (fallbackJewel ? 2 : 3)
  const maxS = Number(base?.maxAffixes?.suffix) > 0 ? Number(base.maxAffixes.suffix) : (fallbackJewel ? 2 : 3)
  const maxTotal = maxP + maxS

  const explicit = extractExplicitModifiers(itemInfo)
  if (!explicit.known) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      reason: 'affix_count_unknown',
      skipExaltedReason: '无法确认当前前后缀数量，保守跳过崇高石'
    })
  }

  const variant = normalizeVariantFromItem(itemInfo)
  const itemLevel = Math.max(1, Math.min(100, Math.trunc(Number(itemInfo.level) || 86)))
  const naturalPool = base && dataset ? getCachedNaturalPool(dataset, base, itemLevel, variant) : null

  const occupiedGroupIds = new Set()
  let prefixCount = 0
  let suffixCount = 0
  let unknownSlotCount = 0

  for (const entry of explicit.entries) {
    let slot = entry.slot
    if (naturalPool) {
      const matched = matchPoolEntriesForExplicit(entry, naturalPool)
      for (const hit of matched) {
        const gid = hit.modifier.groupId || hit.modifier.id
        if (gid) occupiedGroupIds.add(gid)
      }
      if (!slot && matched.length === 1) {
        slot = matched[0].modifier.affixType
        entry.slot = slot
      }
    }
    if (slot === 'prefix') prefixCount += 1
    else if (slot === 'suffix') suffixCount += 1
    else unknownSlotCount += 1
  }

  const totalCount = explicit.entries.length
  const openPrefixes = Math.max(0, maxP - prefixCount - unknownSlotCount)
  const openSuffixes = Math.max(0, maxS - suffixCount - unknownSlotCount)
  const openTotal = Math.max(0, Math.min(maxTotal - totalCount, openPrefixes + openSuffixes))

  if (rarity === '稀有') {
    if (totalCount >= maxTotal) {
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes: 0,
        openSuffixes: 0,
        reason: 'affixes_full',
        skipExaltedReason: `当前装备已达词缀上限（${maxTotal} 条），无法使用崇高石`
      })
    }
    if (unknownSlotCount > 0 && openPrefixes === 0 && openSuffixes === 0) {
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes,
        openSuffixes,
        reason: 'slot_unknown',
        skipExaltedReason: '无法确认空前/后缀位，保守跳过崇高石'
      })
    }
    if (openTotal <= 0) {
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes,
        openSuffixes,
        reason: 'affixes_full',
        skipExaltedReason: '当前没有可用的空前/后缀位，跳过崇高石'
      })
    }
  }

  const candidates = candidateModifiersForMatch(itemInfo)
  const resolveSlot = (condition) => {
    if (!condition || condition.kind !== 'catalog') return 'any'
    if (condition.affixType === 'prefix' || condition.affixType === 'suffix') return condition.affixType
    const resolved = typeof resolveAffixType === 'function' ? resolveAffixType(condition) : null
    return resolved === 'prefix' || resolved === 'suffix' ? resolved : 'any'
  }

  const analyzedGroups = groups.map((group) => {
    const evalCond = (cond) => {
      const matched = matchConditionAgainstItem(cond, candidates)
      const slot = resolveSlot(cond)
      const blocked = !matched && isConditionBlockedByLowerTierOnItem(cond, slot, explicit.entries)
      return { cond, matched, slot, blocked, key: conditionIdentityKey(cond) }
    }
    const reqStates = group.required.map(evalCond)
    const selStates = group.selected.map(evalCond)
    const unsatReq = reqStates.filter((entry) => !entry.matched)
    if (unsatReq.some((entry) => entry.blocked)) {
      return { group, reqStates, selStates, blocked: true, matchedCount: 0, totalNeed: Infinity, unsatReq: [], availSel: [], needReq: 0, needSel: 0 }
    }
    const matchedReqCount = reqStates.length - unsatReq.length
    const matchedSelCount = selStates.filter((entry) => entry.matched).length
    const effectiveMatchedSelCount = Math.min(group.selectedCount, matchedSelCount)
    const rawNeedSel = Math.max(0, group.selectedCount - matchedSelCount)
    const unsatReqKeys = new Set(unsatReq.map((entry) => entry.key).filter(Boolean))
    const unsatAvailSel = selStates.filter((entry) => !entry.matched && !entry.blocked)
    const overlappingSelCount = unsatAvailSel.filter((entry) => unsatReqKeys.has(entry.key)).length
    const availSel = unsatAvailSel.filter((entry) => !unsatReqKeys.has(entry.key))
    const needReq = unsatReq.length
    const needSel = Math.max(0, rawNeedSel - overlappingSelCount)
    if (availSel.length < needSel) {
      return { group, reqStates, selStates, blocked: true, matchedCount: 0, totalNeed: Infinity, unsatReq: [], availSel: [], needReq: 0, needSel: 0 }
    }
    return {
      group,
      reqStates,
      selStates,
      blocked: false,
      matchedCount: matchedReqCount + effectiveMatchedSelCount,
      totalNeed: needReq + needSel,
      unsatReq,
      availSel,
      needReq,
      needSel
    }
  })

  const reachableGroups = analyzedGroups.filter((entry) => !entry.blocked)
  if (!reachableGroups.length) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      reason: 'blocked',
      skipExaltedReason: '目标词缀已被更低 T 级占用，补崇高无法达标，跳过崇高石'
    })
  }

  const minMissingCount = Math.min(...reachableGroups.map((entry) => entry.totalNeed))
  const metaRestrictions = detectMetaRestrictions(explicit.entries)

  // 魔法态富豪桥接：仅针对「已至少命中 1 条目标、差 2 条达标、且魔法品质永远无法凑到差 1 条」的目标组合
  if (rarity === '魔法') {
    const bridgeGroups = reachableGroups.filter((entry) => (
      entry.totalNeed === 2
      && entry.matchedCount >= 1
      && groupExceedsMagicOneAwayCapacity(entry)
    ))
    if (!bridgeGroups.length) {
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes,
        openSuffixes,
        minMissingCount,
        reason: 'not_rare'
      })
    }

    // 若离线词缀池可用，核验缺失的目录词缀在当前物等下确实可自然掷出
    if (naturalPool?.entries?.length) {
      const regalPool = filterPoolByMeta(
        naturalPool.entries.filter((entry) => !occupiedGroupIds.has(entry.modifier.groupId || entry.modifier.id)),
        metaRestrictions
      )
      const anyRollable = bridgeGroups.some((grp) => {
        const reqOk = grp.unsatReq.every((u) => (
          u.cond.kind !== 'catalog' || matchingPoolEntriesForCondition(u.cond, regalPool).length > 0
        ))
        if (!reqOk) return false
        if (grp.needSel <= 0) return true
        const rollableSelCount = grp.availSel.filter((s) => (
          s.cond.kind !== 'catalog' || matchingPoolEntriesForCondition(s.cond, regalPool).length > 0
        )).length
        return rollableSelCount >= grp.needSel
      })
      if (!anyRollable) {
        return buildResult({
          mode,
          maxPrefixes: maxP,
          maxSuffixes: maxS,
          openPrefixes,
          openSuffixes,
          minMissingCount,
          reason: 'target_unrollable_by_exalted',
          skipExaltedReason: '缺失的目标词缀在当前物等下无法自然掷出，跳过富豪→崇高桥接'
        })
      }
    }

    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      minMissingCount,
      shouldExalted: false,
      shouldRegalBridge: true,
      reason: 'regal_bridge_required',
      actionReason: '当前魔法底材已达魔法上限进度且目标需经富豪→崇高两步补齐，先点富豪升级为稀有'
    })
  }

  // 稀有态判定：必须已有至少 1 条目标词缀命中，且仅差 1 条即可达标
  const oneAwayGroups = reachableGroups.filter((entry) => entry.totalNeed === 1)
  if (!oneAwayGroups.length) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      minMissingCount,
      reason: 'too_many_missing',
      skipExaltedReason: `距离达标仍缺 ${minMissingCount} 条词缀，保守跳过崇高石`
    })
  }

  const progressedOneAwayGroups = oneAwayGroups.filter((entry) => entry.matchedCount >= 1)
  if (!progressedOneAwayGroups.length) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      minMissingCount: 1,
      reason: 'no_matched_progress',
      skipExaltedReason: '当前尚未命中任何目标词缀，保守跳过崇高石'
    })
  }

  const slotOpen = (slot) => (
    slot === 'prefix' ? openPrefixes > 0
      : slot === 'suffix' ? openSuffixes > 0
        : (openPrefixes > 0 || openSuffixes > 0)
  )
  const slotFeasibleGroups = progressedOneAwayGroups.filter((entry) => (
    entry.needReq === 1
      ? slotOpen(entry.unsatReq[0].slot)
      : entry.availSel.some((sel) => slotOpen(sel.slot))
  ))

  if (!slotFeasibleGroups.length) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      minMissingCount: 1,
      reason: 'no_open_slot_for_target',
      skipExaltedReason: '当前空槽位与目标所需前/后缀不匹配，跳过崇高石'
    })
  }

  // 若能解析离线词缀池，核验缺失的目标目录词缀是否真能在当前空槽位+物等+未占组下自然掷出（并计算参考命中率）
  let hitProbability = null
  if (naturalPool?.entries?.length) {
    const allowedSides = []
    if (openPrefixes > 0) allowedSides.push('prefix')
    if (openSuffixes > 0) allowedSides.push('suffix')

    const exaltedPool = filterPoolByMeta(
      naturalPool.entries.filter((entry) => (
        allowedSides.includes(entry.modifier.affixType)
        && !occupiedGroupIds.has(entry.modifier.groupId || entry.modifier.id)
      )),
      metaRestrictions
    )
    const totalExaltedWeight = exaltedPool.reduce((sum, entry) => sum + entry.weight, 0)

    const winningEntries = new Map()
    let hasKeywordCandidate = false
    for (const grp of slotFeasibleGroups) {
      const targetConds = grp.needReq === 1
        ? [grp.unsatReq[0].cond]
        : grp.availSel.filter((sel) => slotOpen(sel.slot)).map((sel) => sel.cond)
      for (const cond of targetConds) {
        if (cond.kind !== 'catalog') {
          hasKeywordCandidate = true
        }
        for (const entry of matchingPoolEntriesForCondition(cond, exaltedPool)) {
          const uniqueKey = `${entry.modifier.id}:${entry.tier.id}`
          if (!winningEntries.has(uniqueKey)) winningEntries.set(uniqueKey, entry)
        }
      }
    }

    if (winningEntries.size > 0 && totalExaltedWeight > 0) {
      let hitWeight = 0
      for (const entry of winningEntries.values()) hitWeight += entry.weight
      hitProbability = hitWeight / totalExaltedWeight
    } else if (!hasKeywordCandidate) {
      // 全为目录词缀但在当前空槽位/物等/未占用词缀组中权重为 0（如精华/隐匿专属、物等不足或同 ModGroup 占坑）
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes,
        openSuffixes,
        minMissingCount: 1,
        hitProbability: 0,
        reason: 'target_unrollable_by_exalted',
        skipExaltedReason: '缺失的目标词缀在当前物等/空位下无法由崇高石自然掷出，跳过崇高石'
      })
    }
  }

  const slotDesc = openPrefixes > 0 && openSuffixes > 0
    ? `空前 ${openPrefixes} / 空后 ${openSuffixes}`
    : (openPrefixes > 0 ? `空前 ${openPrefixes}` : `空后 ${openSuffixes}`)
  const probSuffix = hitProbability != null ? `，理论命中率 ${formatPercent(hitProbability)}` : ''

  return buildResult({
    mode,
    maxPrefixes: maxP,
    maxSuffixes: maxS,
    openPrefixes,
    openSuffixes,
    minMissingCount: 1,
    shouldExalted: true,
    hitProbability,
    reason: 'exalted_one_away',
    actionReason: `已命中部分目标且仅差 1 词达标（${slotDesc}${probSuffix}），使用崇高石尝试补齐`
  })
}
