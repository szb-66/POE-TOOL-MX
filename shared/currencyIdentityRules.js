/**
 * Purpose: 集中维护通货/精华身份判定规则与 Python 侧消费的声明式纯数据规则快照（可随分析规则包云端热更）。
 * Inputs: 物品剪贴板文本、通货 ID、期望名称集合与装饰符规则配置。
 * Outputs: 通货/精华精确判定结果（含堆叠数量）与可 JSON 序列化的纯数据规则快照。
 * Edge cases: 仅做精确名称匹配，绝不做宽松子串包含匹配，杜绝“点金石碎片/加密混沌石/混沌石碎片”等误匹配。
 */

import {
  DEFAULT_ITEM_NAME_DECORATION_RULES,
  normalizeItemNameDecorationRules,
  stripItemNameDecorations,
  unwrapPoeRichTextTags
} from './itemNameDecoration.js'
import { recoverGbkSignedCharMojibake } from './gbkMojibake.js'

const STACK_SIZE_RE = /(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)/
const SEPARATOR_RE = /^-{4,}$/
const MAX_ALIAS_MAP_ENTRIES = 256
const MAX_ALIAS_LIST_LEN = 64
const MAX_ALIAS_TEXT_LEN = 128

export const DEFAULT_CN_CURRENCY_NAMES = Object.freeze({
  alteration: '改造石',
  augmentation: '增幅石',
  regal: '富豪石',
  chaos: '混沌石',
  exalted: '崇高石',
  alchemy: '点金石',
  scouring: '重铸石',
  transmutation: '蜕变石',
  jewellers: '工匠石',
  fusing: '链结石',
  chromic: '幻色石',
  vaal: '瓦尔宝珠',
  wisdom: '知识卷轴',
  'lesser-eldritch-ember': '次级古灵余烬',
  'greater-eldritch-ember': '高级古灵余烬',
  'grand-eldritch-ember': '上级古灵余烬',
  'exceptional-eldritch-ember': '卓越古灵余烬',
  'lesser-eldritch-ichor': '次级古灵溶液',
  'greater-eldritch-ichor': '高级古灵溶液',
  'grand-eldritch-ichor': '上级古灵溶液',
  'exceptional-eldritch-ichor': '卓越古灵溶液'
})

// 国际服繁中及繁转简通货精确别称（覆盖台服/第三方汉化常见译法，绝不放行碎片/混合词条）。
export const DEFAULT_LOCALIZED_CURRENCY_ALIASES = Object.freeze({
  alchemy: Object.freeze(['點金石']),
  scouring: Object.freeze(['重鑄石']),
  transmutation: Object.freeze(['蛻變石']),
  fusing: Object.freeze(['鏈結石']),
  vaal: Object.freeze(['瓦爾寶珠']),
  wisdom: Object.freeze(['知識卷軸']),
  'lesser-eldritch-ember': Object.freeze(['低階灼烙餘燼', '低阶灼烙余烬']),
  'greater-eldritch-ember': Object.freeze(['高階灼烙餘燼', '高阶灼烙余烬']),
  'grand-eldritch-ember': Object.freeze(['宏偉灼烙餘燼', '宏伟灼烙余烬']),
  'exceptional-eldritch-ember': Object.freeze(['卓越灼烙餘燼', '卓越灼烙余烬']),
  'lesser-eldritch-ichor': Object.freeze(['低階吞噬靈液', '低阶吞噬灵液', '低階吞噬膿液', '低阶吞噬脓液']),
  'greater-eldritch-ichor': Object.freeze(['高階吞噬靈液', '高阶吞噬灵液', '高階吞噬膿液', '高阶吞噬脓液']),
  'grand-eldritch-ichor': Object.freeze(['宏偉吞噬靈液', '宏伟吞噬灵液', '宏偉吞噬膿液', '宏伟吞噬脓液']),
  'exceptional-eldritch-ichor': Object.freeze(['卓越吞噬靈液', '卓越吞噬灵液', '卓越吞噬膿液', '卓越吞噬脓液'])
})

// 预留热更扩展：按 currencyId 追加精确别名，默认保持空对象。
export const DEFAULT_CURRENCY_CUSTOM_ALIASES = Object.freeze({})

// 国际服汉化词库尚未覆盖的新赛季通货兜底映射（可热更追加）。
export const DEFAULT_INTERNATIONAL_CURRENCY_FALLBACK_ALIASES = Object.freeze({
  '開創者的崇高石': "Originator's Exalted Orb",
  '起源者的崇高石': "Originator's Exalted Orb",
  '遠古崇高石': 'Primordial Exalted Orb',
  '远古崇高石': 'Primordial Exalted Orb'
})

// 浮士德市集改价币种别称（可热更追加补丁别称）。
export const DEFAULT_FAUSTUS_CURRENCY_ALIASES = Object.freeze({
  chaos: Object.freeze(['混沌石']),
  divine: Object.freeze(['神圣石', '神聖石'])
})

export function extractCopiedItemHeader(text) {
  const lines = []
  const normalized = recoverGbkSignedCharMojibake(String(text || '')).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.trim()
    if (SEPARATOR_RE.test(line)) break
    if (line) lines.push(line)
  }
  return lines
}

function isHeaderItemNameLine(line) {
  if (typeof line !== 'string' || !line) return false
  const unwrapped = unwrapPoeRichTextTags(line)
  return !unwrapped.includes(':') && !unwrapped.includes('：')
}

export function extractDetectedItemName(headerLines) {
  const candidates = (Array.isArray(headerLines) ? headerLines : []).filter(isHeaderItemNameLine)
  return candidates.length > 0 ? candidates[candidates.length - 1] : '未检测到物品'
}

export function parseCurrencyStackSize(clipboardText) {
  if (!clipboardText) return null
  const match = STACK_SIZE_RE.exec(recoverGbkSignedCharMojibake(String(clipboardText)))
  if (!match) return null
  const parsed = Number.parseInt(match[1].replace(/,/g, ''), 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function resolveExpectedNameList(currency, expectedNames) {
  if (!expectedNames) return []
  if (typeof expectedNames === 'string') return [expectedNames]
  if (Array.isArray(expectedNames)) return expectedNames
  if (typeof expectedNames === 'object') {
    const entry = expectedNames[currency]
    if (typeof entry === 'string') return [entry]
    if (Array.isArray(entry)) return entry
  }
  return []
}

export function evaluateCurrencyIdentity(
  clipboardText,
  {
    currency = '',
    expectedNames = null,
    currencyNames = DEFAULT_CN_CURRENCY_NAMES,
    customAliases = DEFAULT_CURRENCY_CUSTOM_ALIASES,
    decorationRules = DEFAULT_ITEM_NAME_DECORATION_RULES
  } = {}
) {
  const currencyId = String(currency || '').trim()
  const headerLines = extractCopiedItemHeader(clipboardText)
  const nameCandidates = headerLines.filter(isHeaderItemNameLine)
  const hasName = nameCandidates.length > 0
  const rawName = hasName ? nameCandidates[nameCandidates.length - 1] : '未检测到物品'
  const normalizedName = hasName
    ? stripItemNameDecorations(rawName, { stripFullwidthBrackets: true, rules: decorationRules })
    : ''
  const stackSize = parseCurrencyStackSize(clipboardText)

  if (!currencyId || !hasName || !normalizedName) {
    return {
      matched: false,
      currency: currencyId,
      rawName,
      normalizedName,
      stackSize
    }
  }

  const allowedNames = new Set()
  const addAllowed = (value) => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed) allowedNames.add(trimmed)
  }

  for (const name of resolveExpectedNameList(currencyId, expectedNames)) {
    addAllowed(name)
  }
  if (currencyNames && typeof currencyNames === 'object') {
    addAllowed(currencyNames[currencyId])
  }
  const localizedDefaults = DEFAULT_LOCALIZED_CURRENCY_ALIASES[currencyId]
  if (Array.isArray(localizedDefaults)) {
    for (const alias of localizedDefaults) addAllowed(alias)
  }
  if (customAliases && typeof customAliases === 'object') {
    const extras = customAliases[currencyId]
    if (Array.isArray(extras)) {
      for (const alias of extras) addAllowed(alias)
    } else if (typeof extras === 'string') {
      addAllowed(extras)
    }
  }

  const matched = allowedNames.size > 0 && allowedNames.has(normalizedName)
  return {
    matched,
    currency: currencyId,
    rawName,
    normalizedName,
    stackSize
  }
}

const ZH_ESSENCE_NAME_RE = /^(?:(?:喃喃|低语|低語|哭泣|哀嚎|尖啸|尖嘯|破空|震耳|破溃|破潰|忌妒|嫉妒|贪婪|貪婪|憎恨|轻视|輕視|恐惧|恐懼|热情|熱情|悲痛|悲慟|愤怒|憤怒|折磨|痛苦|极恐|極恐|错乱|錯亂|狂怒|悲惨|悲慘|傲慢|怀疑|懷疑|怨恨|受难|受難|嫉恨|轻蔑|輕蔑|憎恶|憎惡|苦痛|恐慌|妄想|歇斯底里|癫狂|癲狂|极恶|極惡|恐怖|惊惧|驚懼|极惧|極懼|忌憚|忌惮|咆哮|嘶吼|淒厲|凄厉|悲鳴|悲鸣|怨毒|忌恨|厭惡|厌恶|狂躁|瘋狂|疯狂|絕望|绝望|恐懼|震耳欲聾|震耳欲聋|破膽|破胆)[\u4e00-\u9fff·之的]{0,12}(?:精华|精髓|精華))$/u

export function evaluateEssenceIdentity(
  clipboardText,
  {
    itemLanguage = 'zh-CN',
    expectedName = '',
    canonicalEssenceNames = [],
    essenceNames = [],
    decorationRules = DEFAULT_ITEM_NAME_DECORATION_RULES
  } = {}
) {
  const headerLines = extractCopiedItemHeader(clipboardText)
  const nameCandidates = headerLines.filter(isHeaderItemNameLine)
  const hasName = nameCandidates.length > 0
  const rawName = hasName ? nameCandidates[nameCandidates.length - 1] : '未检测到物品'
  const normalizedName = hasName
    ? stripItemNameDecorations(rawName, { stripFullwidthBrackets: true, rules: decorationRules })
    : ''
  const stackSize = parseCurrencyStackSize(clipboardText)

  if (!hasName || !normalizedName) {
    return {
      matched: false,
      rawName,
      normalizedName,
      stackSize
    }
  }

  const normalizedExpected = typeof expectedName === 'string' && expectedName.trim()
    ? stripItemNameDecorations(expectedName, { stripFullwidthBrackets: true, rules: decorationRules })
    : ''

  if (normalizedExpected) {
    return {
      matched: normalizedName === normalizedExpected,
      rawName,
      normalizedName,
      stackSize
    }
  }

  const isEn = String(itemLanguage || '') === 'en'
  let matched = false
  if (isEn) {
    const canonicalSet = new Set(
      (Array.isArray(canonicalEssenceNames) ? canonicalEssenceNames : [])
        .map((name) => String(name || '').trim().toLowerCase())
        .filter(Boolean)
    )
    const aliasSet = new Set(
      (Array.isArray(essenceNames) ? essenceNames : [])
        .map((name) => String(name || '').trim())
        .filter(Boolean)
    )
    matched = canonicalSet.has(normalizedName.toLowerCase())
      || aliasSet.has(normalizedName)
      || (aliasSet.size === 0 && ZH_ESSENCE_NAME_RE.test(normalizedName))
  } else {
    matched = normalizedName.includes('精华') || normalizedName.includes('精華') || normalizedName.includes('精髓')
  }

  return {
    matched,
    rawName,
    normalizedName,
    stackSize
  }
}

function sanitizeStringArrayMap(raw, fallback = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : fallback
  const out = {}
  let count = 0
  for (const [key, list] of Object.entries(source)) {
    if (count >= MAX_ALIAS_MAP_ENTRIES) break
    const safeKey = String(key || '').trim().slice(0, MAX_ALIAS_TEXT_LEN)
    if (!safeKey) continue
    const items = Array.isArray(list) ? list : (typeof list === 'string' ? [list] : [])
    const cleaned = []
    const seen = new Set()
    for (const item of items) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim().slice(0, MAX_ALIAS_TEXT_LEN)
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      cleaned.push(trimmed)
      if (cleaned.length >= MAX_ALIAS_LIST_LEN) break
    }
    if (cleaned.length > 0) {
      out[safeKey] = cleaned
      count += 1
    }
  }
  return out
}

function sanitizeStringMap(raw, fallback = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : fallback
  const out = {}
  let count = 0
  for (const [key, value] of Object.entries(source)) {
    if (count >= MAX_ALIAS_MAP_ENTRIES) break
    if (typeof value !== 'string') continue
    const safeKey = String(key || '').trim().slice(0, MAX_ALIAS_TEXT_LEN)
    const safeValue = value.trim().slice(0, MAX_ALIAS_TEXT_LEN)
    if (!safeKey || !safeValue) continue
    out[safeKey] = safeValue
    count += 1
  }
  return out
}

export function sanitizePythonRulesSnapshot(raw = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const defaultSnapshot = getPythonRulesSnapshot()
  return {
    schemaVersion: 1,
    decoration: normalizeItemNameDecorationRules(source.decoration),
    currencyAliases: sanitizeStringArrayMap(source.currencyAliases, defaultSnapshot.currencyAliases),
    internationalCurrencyFallbackAliases: sanitizeStringMap(
      source.internationalCurrencyFallbackAliases,
      defaultSnapshot.internationalCurrencyFallbackAliases
    ),
    faustusCurrencyAliases: sanitizeStringArrayMap(
      source.faustusCurrencyAliases,
      defaultSnapshot.faustusCurrencyAliases
    )
  }
}

export function getPythonRulesSnapshot() {
  return {
    schemaVersion: 1,
    decoration: normalizeItemNameDecorationRules(DEFAULT_ITEM_NAME_DECORATION_RULES),
    currencyAliases: sanitizeStringArrayMap(DEFAULT_CURRENCY_CUSTOM_ALIASES),
    internationalCurrencyFallbackAliases: sanitizeStringMap(DEFAULT_INTERNATIONAL_CURRENCY_FALLBACK_ALIASES),
    faustusCurrencyAliases: sanitizeStringArrayMap(DEFAULT_FAUSTUS_CURRENCY_ALIASES)
  }
}
