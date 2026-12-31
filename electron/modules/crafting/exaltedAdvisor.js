/**
 * Purpose: 改造石模式与点金石模式的「智能崇高石」评估器（纯基于达标条件与 3.30 规则，不依赖通货动态价格）。
 * Inputs: itemInfo、目标词缀组合、制作模式与可选离线词缀数据集（dataset）。
 * Outputs: 结构化 exaltedPlan（是否补崇高、是否需富豪桥接、空槽位信息、命中率参考及人类可读原因）。
 * Safety: 严格遵守 PoE1 3.30 规则（崇高仅用于稀有、普通装备 3P3S=6 词上限、珠宝/星团 2P2S=4 词上限、药剂不可用、
 *         全词缀来源槽位统计（自然/工艺/隐匿/地心/破裂/势力/精华/穿越计槽，隐式/古灵隐式/附魔不计）、
 *         全源 ModGroup 与同效果/低 T 占坑互斥、元工艺限制、物等未知保守跳过、至少已命中 1 条目标且仅差 1 条达标才补崇高）。
 */

import { stripFixedValueAnnotation } from '../../../shared/itemModifierText.js'
import { stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import {
  expandAffixPatternsForMatching,
  lookupCrossServerBaseSourceIds,
  translateAffixPattern
} from './crossServerMap.js'
import { eligibleModifierTiers } from './craftState.js'
import { findBaseByName, getDatasetIndex, getModifiersByProfileId } from './datasetIndex.js'
import { matchAffixes } from '../item/matcher.js'

const CLASSIC_INFLUENCES = new Set(['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'])
const EXPLICIT_MODIFIER_TYPES = new Set([
  'prefix',
  'suffix',
  'explicit',
  'fractured',
  'crafted',
  'veiled',
  'delve',
  'essence',
  'incursion'
])
const ALL_EXPLICIT_DATASET_SOURCES = new Set([
  'natural',
  'crafted',
  'veiled',
  'essence',
  'delve',
  'incursion'
])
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
const CLUSTER_JEWEL_NAME_RE = /(?:大型|中型|小型)星[团團]珠[宝寶]|(?:Large|Medium|Small)\s+Cluster\s+Jewel/i
const CJK_RE = /[\u3400-\u9fff]/u

const RAW_NON_EXPLICIT_HEADER_RE = /附魔(?:(?:基底|固定)?(?:[属屬]性|[词詞][缀綴]))?|\bEnchant(?:ment)?\b|焚界者基底(?:[属屬]性|[词詞][缀綴])|灭界者基底(?:[属屬]性|[词詞][缀綴])|灼烙總督固定(?:[属屬]性|[词詞][缀綴])|吞噬天地固定(?:[属屬]性|[词詞][缀綴])|\b(?:Searing Exarch|Eater of Worlds) Implicit Modifier\b|(?:腐化|瓦[尔爾])基底|已[污汙]染固定(?:[属屬]性|[词詞][缀綴])|\bCorrupt(?:ed|ion) Implicit\b|退化基底(?:[属屬]性|[词詞][缀綴])|[残殘]存固定(?:[属屬]性|[词詞][缀綴])|\bVestigial Implicit\b|(?:[隐隱]式|固定)(?:[属屬]性|[词詞][缀綴])?|\bImplicit\b|基底(?:[属屬]性|[词詞][缀綴])|\bBase Modifier\b|[传傳]奇(?:[属屬]性|[词詞][缀綴])|\bUnique Modifier\b|灌注|\bImbued\b|(?:异度天[灾災]|天[灾災]|[灾災][魇魘])(?:[属屬]性|[词詞][缀綴])?|\bScourge\b|佣兵|雇佣兵|\bMercenary\b|致命贪婪|\bUltimatum\b|禁域|\bSanctum\b|古神熔[炉爐]|分配熔[炉爐]天[赋賦]|配置熔火天[赋賦]|\bCrucible\b/i
const RAW_STATE_OR_INFLUENCE_LINE_RE = /^(?:已腐化|二次腐化|二次[污汙]染|Twice Corrupted|未鉴定|未鑑定|Unidentified|不可改变|不可調整的|Unmodifiable|已复制|镜像复制|已複製|Mirrored|已分裂|分裂|分化|分裂物品|Split|分裂之物|破裂之物|破碎之物|破裂物品|Fractured Item|烫金传奇|貼模傳奇|Foil Unique|账号绑定|帳號綁定|Account-bound|塑界之物|塑者之物|Shaper Item|裂界之物|尊師之物|Elder Item|圣战者物品|聖戰者物品|聖戰軍王物品|Crusader Item|救赎者物品|救贖者物品|Redeemer Item|狩猎者物品|狩獵者物品|Hunter Item|督军物品|督軍物品|總督軍物品|Warlord Item|忆境物品|憶境物品|追忆之物|追憶之物|Synthesised Item|焚界者物品|灼烙总督物品|灼烙總督物品|卓烙總督物品|Searing Exarch Item|灭界者物品|滅界者物品|吞噬天地物品|Eater of Worlds Item|秽生(?:物品)?|Foulborn(?: Item)?)$/i
const RAW_EXPLANATION_LINE_RE = /^[（(].*[）)]$/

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
const ALL_SOURCE_POOL_CACHE = new WeakMap()

function cleanEffectText(value = '') {
  return stripFixedValueAnnotation(String(value))
    .split(/\r?\n/)
    .map((line) => line
      .replace(/^[▲▽]\s*/, '')
      .replace(/\s*\((?:crafted|fractured|implicit|enchant)\)\s*$/i, '')
      .replace(/(?:\s*(?:\[[^\]]*\]|\([^()\]]*★[^()\]]*\)))+\s*$/g, '')
      .replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
      .replace(/[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '')
      .replace(/[（(](?:\.\.\.|…)[）)]/g, '')
      .replace(/\s+/g, ' ')
      .trim())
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

function isClusterJewelItem(itemInfo) {
  if (!itemInfo || typeof itemInfo !== 'object') return false
  if (itemInfo.cluster) return true
  if (isClusterJewelCategory(itemInfo.category)) return true
  const baseName = String(itemInfo.baseName || '').trim()
  const name = String(itemInfo.name || '').trim()
  return CLUSTER_JEWEL_NAME_RE.test(baseName) || CLUSTER_JEWEL_NAME_RE.test(name)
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

function lookupAliasesForLines(itemInfo, rawLines = [], cleanedText = '') {
  const aliasMap = itemInfo?.modTextAliases
  if (!aliasMap || typeof aliasMap !== 'object') return []
  const out = new Set()
  const addFrom = (key) => {
    const list = aliasMap[key]
    if (Array.isArray(list)) {
      for (const val of list) {
        const cleaned = cleanEffectText(val)
        if (cleaned) out.add(cleaned)
      }
    }
  }
  if (cleanedText) addFrom(cleanedText)
  for (const line of rawLines) {
    if (!line) continue
    addFrom(line)
    const cleaned = cleanEffectText(line)
    if (cleaned) addFrom(cleaned)
  }
  return [...out]
}

/**
 * 当原始剪贴板文本包含 PoE 详细词缀头 `{ ... }` 时，直接按词缀块提取全部显式词缀：
 * 保留工艺台 `(crafted)`、破裂 `(fractured)`、隐匿/影匿、地心、势力、精华、穿越的准确块边界、前后缀与等阶，
 * 并严格排除基底、普通隐式、古灵隐式（焚界者/灭界者）、腐化隐式、附魔与天灾等非显式行。
 */
function extractExplicitModifiersFromRawText(rawText, itemInfo) {
  const source = String(rawText || '')
  if (!source || !/^\s*\{.+\}\s*$/m.test(source)) return null
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  let sawAnyHeader = false
  let active = null
  const entries = []

  const flush = () => {
    if (!active || !active.cleanedLines.length) {
      active = null
      return
    }
    if (active.isExplicit) {
      const text = active.cleanedLines.join('\n')
      entries.push({
        type: active.type,
        name: active.name,
        text,
        aliases: lookupAliasesForLines(itemInfo, active.rawLines, text),
        tier: active.tier,
        slot: active.slot,
        fractured: active.type === 'fractured',
        crafted: active.type === 'crafted'
      })
    }
    active = null
  }

  for (const line of lines) {
    if (/^-{3,}$/.test(line)) {
      flush()
      continue
    }
    if (line.startsWith('{') && line.endsWith('}')) {
      sawAnyHeader = true
      flush()
      const headerName = line.match(/"([^"]*)"/)?.[1] || ''
      const semanticHeader = line.replace(/"[^"]*"/g, '""').split('—')[0]
      if (RAW_NON_EXPLICIT_HEADER_RE.test(semanticHeader)) {
        active = { isExplicit: false, cleanedLines: [], rawLines: [] }
        continue
      }
      const slot = /前[缀綴](?:[属屬]性|[词詞][缀綴])?|\bPrefix(?:\s+Modifier)?\b/i.test(semanticHeader)
        ? 'prefix'
        : (/[后後][缀綴](?:[属屬]性|[词詞][缀綴])?|\bSuffix(?:\s+Modifier)?\b/i.test(semanticHeader) ? 'suffix' : null)
      const semanticType = [
        [/已破裂|(?:破碎|破裂|分裂)的?|\bFractured\b/i, 'fractured'],
        [/已大[师師]工[艺藝]|大[师師][级級]|工[艺藝](?:[属屬]性|[词詞][缀綴])?|\b(?:Master Crafted|Crafted)\b/i, 'crafted'],
        [/影匿|解密|[隐隱]匿(?:[属屬]性|[词詞][缀綴])?|\bVeiled\b/i, 'veiled'],
        [/地心|\bDelve\b/i, 'delve']
      ].find(([pattern]) => pattern.test(semanticHeader))?.[1]
        || (/影匿|\bof .*Veil\b/i.test(headerName) ? 'veiled' : null)
      const fallbackExplicit = /[仅僅]限稀有|稀有限定|\bRare-only\b|[亵褻][渎瀆]的|已[亵褻][渎瀆]|\bDesecrated\b/i.test(semanticHeader)
        ? 'explicit'
        : null
      const type = semanticType || slot || fallbackExplicit
      if (!type) {
        active = { isExplicit: false, cleanedLines: [], rawLines: [] }
        continue
      }
      const tierMatch = semanticHeader.match(/(?:等[阶階]|位[阶階]|[阶階][级級]|[阶階][层層])[：:]\s*(\d+)|\b(?:Tier|Rank)\s*[：:]\s*(\d+)/i)
        || (type === 'crafted' ? semanticHeader.match(/(?:等[级級]|\bLvl)\s*[：:]\s*(\d+)/i) : null)
      const tier = tierMatch ? parseInt(tierMatch[1] || tierMatch[2], 10) : 0
      active = {
        isExplicit: true,
        type,
        slot,
        name: headerName,
        tier: Number.isFinite(tier) ? tier : 0,
        cleanedLines: [],
        rawLines: []
      }
      continue
    }

    if (!active) continue
    if (RAW_EXPLANATION_LINE_RE.test(line)) continue
    if (/\((?:implicit|enchant)\)\s*$/i.test(line) || RAW_STATE_OR_INFLUENCE_LINE_RE.test(line)) {
      flush()
      continue
    }
    const strippedLine = line.replace(/\s*\((?:crafted|fractured)\)\s*$/i, '').trim()
    const cleaned = cleanEffectText(strippedLine)
    if (cleaned) {
      active.rawLines.push(strippedLine)
      active.cleanedLines.push(cleaned)
    }
  }
  flush()
  if (!sawAnyHeader) return null
  return { known: true, entries }
}

function lookupShapesForText(text, aliases = []) {
  const texts = [text, ...aliases].filter(Boolean)
  const shapes = new Set()
  for (const raw of texts) {
    const cleaned = cleanEffectText(raw)
    if (!cleaned) continue
    const shape = normalizeTextShape(cleaned)
    if (shape) shapes.add(shape)
    if (CJK_RE.test(cleaned)) {
      const simplified = toSimplifiedChinese(cleaned, { from: 'tw', to: 'cn' })
      const simpShape = normalizeTextShape(simplified)
      if (simpShape) shapes.add(simpShape)
    } else {
      const translated = translateAffixPattern(cleaned, 'zh-CN')
      if (translated && translated !== cleaned) {
        const transShape = normalizeTextShape(translated)
        if (transShape) shapes.add(transShape)
      }
      if (cleaned.includes('\n')) {
        const perLineTranslated = cleaned
          .split('\n')
          .map((line) => translateAffixPattern(line, 'zh-CN'))
          .join('\n')
        const perLineShape = normalizeTextShape(perLineTranslated)
        if (perLineShape) shapes.add(perLineShape)
      }
    }
  }
  return [...shapes]
}

function mergeMultiLineUnstructuredEntries(entries, targetType, allSourcePool) {
  if (!allSourcePool || entries.length < 2) return entries
  const merged = []
  let i = 0
  while (i < entries.length) {
    const curr = entries[i]
    const next = entries[i + 1]
    if (
      next
      && curr.type === targetType
      && next.type === targetType
      && !curr.slot
      && !next.slot
    ) {
      const combinedText = `${curr.text}\n${next.text}`
      const combinedShapes = lookupShapesForText(combinedText)
      const hits = []
      for (const shape of combinedShapes) {
        const bucket = allSourcePool.byShape.get(shape)
        if (bucket?.length) hits.push(...bucket)
      }
      if (hits.length > 0) {
        merged.push({
          ...curr,
          text: combinedText,
          aliases: [...new Set([...(curr.aliases || []), ...(next.aliases || [])])]
        })
        i += 2
        continue
      }
    }
    merged.push(curr)
    i += 1
  }
  return merged
}

function extractExplicitModifiers(itemInfo, { clipboardText = '', allSourcePool = null } = {}) {
  const rawSource = clipboardText || itemInfo?.originalText || ''
  const fromRaw = extractExplicitModifiersFromRawText(rawSource, itemInfo)
  if (fromRaw) return fromRaw

  const modifiers = Array.isArray(itemInfo?.modifiers) ? itemInfo.modifiers : []
  const structuredModifiers = modifiers.filter((modifier) => (
    modifier && typeof modifier === 'object' && EXPLICIT_MODIFIER_TYPES.has(modifier.type)
  ))
  const detailedMods = Array.isArray(itemInfo?.detailedMods) ? itemInfo.detailedMods : []
  const structuredDetailed = structuredModifiers.length
    ? []
    : detailedMods.filter((modifier) => (
      modifier && typeof modifier === 'object' && (!modifier.type || EXPLICIT_MODIFIER_TYPES.has(modifier.type))
    ))
  const baseStructured = structuredModifiers.length ? structuredModifiers : structuredDetailed

  const mapStructured = (modifier) => {
    const rawText = modifier.text || modifier.lines?.join('\n') || ''
    const cleaned = cleanEffectText(rawText)
    return {
      type: String(modifier.type || 'explicit'),
      name: String(modifier.name || ''),
      text: cleaned,
      aliases: [
        ...(modifier.textAliases || []),
        ...(modifier.nameAliases || []),
        ...lookupAliasesForLines(itemInfo, modifier.lines || [rawText], cleaned)
      ],
      tier: Math.trunc(Number(modifier.tier)) || 0,
      slot: modifierAffixSlot(modifier),
      fractured: modifier.type === 'fractured',
      crafted: modifier.type === 'crafted'
    }
  }

  let entries = baseStructured.map(mapStructured).filter((entry) => entry.text)
  entries = mergeMultiLineUnstructuredEntries(entries, 'fractured', allSourcePool)

  // 合并 parser.js 写入 itemInfo.craftedMods 但未写入 itemInfo.modifiers 的工艺台词缀
  const rawCraftedMods = Array.isArray(itemInfo?.craftedMods) ? itemInfo.craftedMods : []
  const existingCraftedShapes = new Set(
    entries
      .filter((entry) => entry.crafted)
      .flatMap((entry) => [
        normalizeTextShape(entry.text),
        ...entry.text.split('\n').map((line) => normalizeTextShape(line))
      ])
      .filter(Boolean)
  )
  let pendingCrafted = []
  for (const rawMod of rawCraftedMods) {
    const cleaned = cleanEffectText(rawMod)
    if (!cleaned) continue
    const shape = normalizeTextShape(cleaned)
    if (existingCraftedShapes.has(shape)) continue
    pendingCrafted.push({
      type: 'crafted',
      name: '',
      text: cleaned,
      aliases: lookupAliasesForLines(itemInfo, [rawMod], cleaned),
      tier: 0,
      slot: null,
      fractured: false,
      crafted: true
    })
  }
  pendingCrafted = mergeMultiLineUnstructuredEntries(pendingCrafted, 'crafted', allSourcePool)

  const hasExplicitFallbackLines = Array.isArray(itemInfo?.explicitMods) && itemInfo.explicitMods.some((line) => cleanEffectText(line))
  if (entries.length > 0) {
    return { known: true, entries: [...entries, ...pendingCrafted] }
  }
  if (pendingCrafted.length > 0 && !hasExplicitFallbackLines) {
    return { known: true, entries: pendingCrafted }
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

function isConditionBlockedByExistingExplicit(condition, conditionSlot, explicitEntries) {
  if (!condition || condition.kind !== 'catalog') return false
  const patterns = expandAffixPatternsForMatching(condition).map(effectPatternRegex)
  if (!patterns.length) return false
  return explicitEntries.some((modifier) => {
    if (conditionSlot && conditionSlot !== 'any' && modifier.slot && modifier.slot !== conditionSlot) return false
    const texts = [modifier.text, ...(modifier.aliases ?? [])]
    if (!texts.some((text) => patterns.some((pattern) => pattern.test(text)))) return false
    // 已有同效果显式词缀但未满足 minTier（无论是低 T 还是无 T 的工艺/隐匿/破裂同效果），均会占坑阻断崇高石
    if (condition.minTier === null) return false
    return modifier.tier === 0 || modifier.tier > condition.minTier
  })
}

function resolveBaseFromDataset(dataset, itemInfo) {
  if (!dataset || typeof dataset !== 'object' || !itemInfo) return null
  if (isClusterJewelItem(itemInfo)) return null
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

function candidateModifiersForBase(dataset, base) {
  if (base?.modifierProfileId) {
    const scoped = getModifiersByProfileId(dataset, base.modifierProfileId)
    const defaults = base.modifierProfileId === 'default' ? [] : getModifiersByProfileId(dataset, 'default')
    if (scoped.length || defaults.length) return defaults.length ? [...scoped, ...defaults] : scoped
  }
  return Array.isArray(dataset?.modifiers) ? dataset.modifiers : []
}

function getCachedAllSourcePool(dataset, base) {
  let cache = ALL_SOURCE_POOL_CACHE.get(dataset)
  if (!cache) {
    cache = new Map()
    ALL_SOURCE_POOL_CACHE.set(dataset, cache)
  }
  const key = `${base.id}|${base.itemClass || ''}|${base.modifierProfileId || ''}`
  const existing = cache.get(key)
  if (existing) return existing

  const classKey = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
  const baseClassKey = classKey(base.itemClass)
  const byShape = new Map()

  const registerShape = (shape, record) => {
    if (!shape) return
    let bucket = byShape.get(shape)
    if (!bucket) {
      bucket = []
      byShape.set(shape, bucket)
    }
    bucket.push(record)
  }

  for (const modifier of candidateModifiersForBase(dataset, base)) {
    if (!modifier || !ALL_EXPLICIT_DATASET_SOURCES.has(modifier.source)) continue
    if (modifier.itemClasses?.length && baseClassKey && !modifier.itemClasses.some((itemClass) => classKey(itemClass) === baseClassKey)) {
      continue
    }
    const record = {
      modifier,
      source: modifier.source,
      hasCraftedOptions: Array.isArray(modifier.craftedOptions) && modifier.craftedOptions.length > 0
    }
    const shapes = new Set()
    const addText = (text) => {
      const shape = normalizeTextShape(text)
      if (shape) shapes.add(shape)
    }
    addText(modifier.effectKey)
    for (const tier of modifier.tiers ?? []) addText(tier?.text)
    for (const option of modifier.craftedOptions ?? []) addText(option?.text)
    for (const shape of shapes) registerShape(shape, record)
  }

  const prepared = { byShape }
  if (cache.size > 256) cache.clear()
  cache.set(key, prepared)
  return prepared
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

  const prepared = { entries }
  if (cache.size > 256) cache.clear()
  cache.set(key, prepared)
  return prepared
}

function inferKnownCraftedMetaSlot(entry) {
  if (!entry?.crafted) return null
  const texts = [entry.text, ...(entry.aliases || [])].filter(Boolean)
  for (const raw of texts) {
    const lowered = cleanEffectText(raw).toLowerCase()
    if (!lowered) continue
    if (/后缀无法被改变|後綴無法被改變|suffixes cannot be changed|suffix cannot be changed/.test(lowered)) {
      return 'prefix'
    }
    if (
      /无法骰出攻击词缀|無法骰出攻擊詞綴|cannot roll attack modifiers/.test(lowered)
      || /无法骰出法术词缀|無法骰出法術詞綴|cannot roll caster modifiers/.test(lowered)
      || /前缀无法被改变|前綴無法被改變|prefixes cannot be changed|prefix cannot be changed/.test(lowered)
      || /可以拥有多个工艺属性|可以擁有最多\s*3\s*個工藝詞綴|can have up to 3 crafted modifiers/.test(lowered)
    ) {
      return 'suffix'
    }
  }
  return null
}

function detectMetaRestrictions(explicitEntries, itemInfo) {
  let cannotRollAttack = false
  let cannotRollCaster = false
  const craftedTexts = []
  for (const entry of explicitEntries) {
    if (entry.crafted) {
      craftedTexts.push(entry.text, ...(entry.aliases || []))
    }
  }
  for (const rawMod of itemInfo?.craftedMods ?? []) {
    craftedTexts.push(rawMod, ...(itemInfo?.modTextAliases?.[rawMod] ?? []))
  }
  for (const rawText of craftedTexts) {
    const lowered = cleanEffectText(rawText).toLowerCase()
    if (!lowered) continue
    if (/无法骰出攻击词缀|無法骰出攻擊詞綴|cannot roll attack modifiers/.test(lowered)) {
      cannotRollAttack = true
    }
    if (/无法骰出法术词缀|無法骰出法術詞綴|cannot roll caster modifiers/.test(lowered)) {
      cannotRollCaster = true
    }
  }
  return { cannotRollAttack, cannotRollCaster }
}

function matchAllSourceEntriesForExplicit(explicitEntry, allSourcePool) {
  if (!allSourcePool) return []
  const shapes = lookupShapesForText(explicitEntry.text, explicitEntry.aliases)
  const rawMatches = []
  const seenModIds = new Set()
  for (const shape of shapes) {
    const candidates = allSourcePool.byShape.get(shape)
    if (!candidates?.length) continue
    for (const candidate of candidates) {
      if (explicitEntry.slot && candidate.modifier.affixType !== explicitEntry.slot) continue
      if (!seenModIds.has(candidate.modifier.id)) {
        seenModIds.add(candidate.modifier.id)
        rawMatches.push(candidate)
      }
    }
  }
  if (!rawMatches.length) return []

  if (explicitEntry.crafted) {
    const preferred = rawMatches.filter((entry) => entry.source === 'crafted' || entry.hasCraftedOptions)
    if (preferred.length) return preferred
  } else if (explicitEntry.type === 'veiled') {
    const preferred = rawMatches.filter((entry) => entry.source === 'veiled')
    if (preferred.length) return preferred
  } else if (explicitEntry.type === 'delve') {
    const preferred = rawMatches.filter((entry) => entry.source === 'delve')
    if (preferred.length) return preferred
  }
  return rawMatches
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

function enumerateTwoMissingPairs(grp) {
  if (grp.totalNeed !== 2) return []
  const pairs = []
  if (grp.needReq === 2 && grp.unsatReq.length === 2) {
    pairs.push([grp.unsatReq[0], grp.unsatReq[1]])
  } else if (grp.needReq === 1 && grp.needSel === 1 && grp.unsatReq.length === 1) {
    for (const sel of grp.availSel) {
      pairs.push([grp.unsatReq[0], sel])
    }
  } else if (grp.needReq === 0 && grp.needSel === 2) {
    for (let i = 0; i < grp.availSel.length; i += 1) {
      for (let j = i + 1; j < grp.availSel.length; j += 1) {
        pairs.push([grp.availSel[i], grp.availSel[j]])
      }
    }
  }
  return pairs
}

function pairFitsOpenSlots(slotA, slotB, openPrefixes, openSuffixes, openTotal) {
  if (openTotal < 2) return false
  const needP = (slotA === 'prefix' ? 1 : 0) + (slotB === 'prefix' ? 1 : 0)
  const needS = (slotA === 'suffix' ? 1 : 0) + (slotB === 'suffix' ? 1 : 0)
  return needP <= openPrefixes && needS <= openSuffixes
}

function pairRollableWithoutConflict(condA, condB, regalPool, openPrefixes, openSuffixes, openTotal) {
  if (!pairFitsOpenSlots(condA.slot, condB.slot, openPrefixes, openSuffixes, openTotal)) return false
  const isCatalogA = condA.cond.kind === 'catalog'
  const isCatalogB = condB.cond.kind === 'catalog'
  const entriesA = isCatalogA ? matchingPoolEntriesForCondition(condA.cond, regalPool) : null
  const entriesB = isCatalogB ? matchingPoolEntriesForCondition(condB.cond, regalPool) : null
  if (isCatalogA && !entriesA.length) return false
  if (isCatalogB && !entriesB.length) return false

  if (isCatalogA && isCatalogB) {
    for (const ea of entriesA) {
      const ga = ea.modifier.groupId || ea.modifier.id
      const sa = ea.modifier.affixType
      for (const eb of entriesB) {
        const gb = eb.modifier.groupId || eb.modifier.id
        if (ga && gb && ga === gb) continue
        const sb = eb.modifier.affixType
        if (pairFitsOpenSlots(sa, sb, openPrefixes, openSuffixes, openTotal)) {
          return true
        }
      }
    }
    return false
  }

  if (isCatalogA) {
    return entriesA.some((ea) => pairFitsOpenSlots(ea.modifier.affixType, condB.slot, openPrefixes, openSuffixes, openTotal))
  }
  if (isCatalogB) {
    return entriesB.some((eb) => pairFitsOpenSlots(condA.slot, eb.modifier.affixType, openPrefixes, openSuffixes, openTotal))
  }
  return true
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
    resolveAffixType = null,
    clipboardText = ''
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

  const isCluster = isClusterJewelItem(itemInfo)
  const base = isCluster ? null : resolveBaseFromDataset(dataset, itemInfo)
  const fallbackJewel = isCluster || isJewelCategory(itemInfo.category)
  const maxP = Number(base?.maxAffixes?.prefix) > 0 ? Number(base.maxAffixes.prefix) : (fallbackJewel ? 2 : 3)
  const maxS = Number(base?.maxAffixes?.suffix) > 0 ? Number(base.maxAffixes.suffix) : (fallbackJewel ? 2 : 3)
  const maxTotal = maxP + maxS

  const allSourcePool = base && dataset ? getCachedAllSourcePool(dataset, base) : null
  const explicit = extractExplicitModifiers(itemInfo, { clipboardText, allSourcePool })
  if (!explicit.known) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      reason: 'affix_count_unknown',
      skipExaltedReason: '无法确认当前前后缀数量，保守跳过崇高石'
    })
  }

  const occupiedGroupIds = new Set()
  let prefixCount = 0
  let suffixCount = 0
  let unknownSlotCount = 0

  for (const entry of explicit.entries) {
    let slot = entry.slot
    if (allSourcePool) {
      const matched = matchAllSourceEntriesForExplicit(entry, allSourcePool)
      const matchedSlots = new Set()
      for (const hit of matched) {
        const gid = hit.modifier.groupId || hit.modifier.id
        if (gid) occupiedGroupIds.add(gid)
        if (hit.modifier.affixType === 'prefix' || hit.modifier.affixType === 'suffix') {
          matchedSlots.add(hit.modifier.affixType)
        }
      }
      if (!slot && matchedSlots.size === 1) {
        slot = [...matchedSlots][0]
        entry.slot = slot
      }
    }
    if (!slot) {
      slot = inferKnownCraftedMetaSlot(entry)
      if (slot) entry.slot = slot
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

  const rawLevel = Math.trunc(Number(itemInfo.level))
  const hasKnownItemLevel = Number.isInteger(rawLevel) && rawLevel > 0
  if (!hasKnownItemLevel && base && dataset) {
    return buildResult({
      mode,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      openPrefixes,
      openSuffixes,
      reason: 'item_level_unknown',
      skipExaltedReason: '无法确认物品等级，保守跳过崇高石'
    })
  }

  const variant = normalizeVariantFromItem(itemInfo)
  const itemLevel = hasKnownItemLevel ? Math.max(1, Math.min(100, rawLevel)) : 0
  const naturalPool = base && dataset && hasKnownItemLevel
    ? getCachedNaturalPool(dataset, base, itemLevel, variant)
    : null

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
      const blocked = !matched && isConditionBlockedByExistingExplicit(cond, slot, explicit.entries)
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
      skipExaltedReason: '目标词缀已被同效果或更低 T 级词缀占用，补崇高无法达标，跳过崇高石'
    })
  }

  const minMissingCount = Math.min(...reachableGroups.map((entry) => entry.totalNeed))
  const metaRestrictions = detectMetaRestrictions(explicit.entries, itemInfo)

  // 魔法态富豪桥接：仅针对「已至少命中 1 条目标、差 2 条达标、魔法品质无法凑到差 1 条，且升级为稀有后槽位足够且无 ModGroup 冲突」的目标组合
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

    // 强制校验底材升级稀有后的前后缀空槽位容量（防珠宝 2P2S 等场景白烧富豪与重铸）
    const slotFeasibleBridgeGroups = bridgeGroups
      .map((grp) => ({
        grp,
        feasiblePairs: enumerateTwoMissingPairs(grp).filter(([a, b]) => (
          pairFitsOpenSlots(a.slot, b.slot, openPrefixes, openSuffixes, openTotal)
        ))
      }))
      .filter((entry) => entry.feasiblePairs.length > 0)

    if (!slotFeasibleBridgeGroups.length) {
      return buildResult({
        mode,
        maxPrefixes: maxP,
        maxSuffixes: maxS,
        openPrefixes,
        openSuffixes,
        minMissingCount,
        reason: 'no_open_slot_for_target',
        skipExaltedReason: '当前底材升级稀有后剩余前/后缀槽位不足以容纳缺失的 2 条目标词缀，跳过富豪→崇高桥接'
      })
    }

    // 若离线词缀池可用，核验至少存在一组缺失目标可在当前物等/空位下自然掷出且彼此不属互斥 ModGroup
    if (naturalPool?.entries?.length) {
      const regalPool = filterPoolByMeta(
        naturalPool.entries.filter((entry) => !occupiedGroupIds.has(entry.modifier.groupId || entry.modifier.id)),
        metaRestrictions
      )
      const anyRollablePair = slotFeasibleBridgeGroups.some(({ feasiblePairs }) => (
        feasiblePairs.some(([a, b]) => (
          pairRollableWithoutConflict(a, b, regalPool, openPrefixes, openSuffixes, openTotal)
        ))
      ))
      if (!anyRollablePair) {
        return buildResult({
          mode,
          maxPrefixes: maxP,
          maxSuffixes: maxS,
          openPrefixes,
          openSuffixes,
          minMissingCount,
          reason: 'target_unrollable_by_exalted',
          skipExaltedReason: '缺失的目标词缀在当前物等/槽位或词缀组互斥下无法自然掷出，跳过富豪→崇高桥接'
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
