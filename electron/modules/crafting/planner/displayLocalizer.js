import fs from 'node:fs'
import { toSimplifiedChinese } from '../../localization/opencc.js'
import { getCachedTradeCatalog } from '../../priceCheck/catalog.js'
import {
  translateAffixFallback,
  translateResourceName
} from '../manualLocalization.js'

const BASE_NAMES_CN_URL = new URL('../../../assets/crafting-base-names-cn.json', import.meta.url)
const PRICE_CHECK_CATALOG_URL = new URL('../../priceCheck/catalog.json', import.meta.url)
const CJK_RE = /[\u3400-\u9fff]/u
const HAS_LATIN_RE = /[A-Za-z]/

let cachedBaseNamesMap = null
let cachedFallbackCatalog = null

function loadBaseNamesMap() {
  if (cachedBaseNamesMap) return cachedBaseNamesMap
  try {
    const raw = JSON.parse(fs.readFileSync(BASE_NAMES_CN_URL, 'utf8'))
    cachedBaseNamesMap = {
      bySourceId: new Map(Object.entries(raw?.bySourceId || {})),
      byEnName: new Map(Object.entries(raw?.byEnName || {}))
    }
  } catch {
    cachedBaseNamesMap = { bySourceId: new Map(), byEnName: new Map() }
  }
  return cachedBaseNamesMap
}

function resolveTradeCatalogForPlanner() {
  const cached = getCachedTradeCatalog()
  if (cached) return cached
  if (cachedFallbackCatalog !== null) return cachedFallbackCatalog
  try {
    cachedFallbackCatalog = JSON.parse(fs.readFileSync(PRICE_CHECK_CATALOG_URL, 'utf8'))
  } catch {
    cachedFallbackCatalog = undefined
  }
  return cachedFallbackCatalog || null
}

/**
 * 统一将文本规范为纯正国服简体中文（消解台服繁体与常见港台术语差异）。
 */
export function normalizeSimplifiedCnText(rawText = '') {
  const source = String(rawText ?? '').trim()
  if (!source) return ''
  if (!CJK_RE.test(source)) return source

  let text = toSimplifiedChinese(source, { from: 'tw', to: 'cn' })
  // 常见台服词缀句式 → 国服简体标准表达
  text = text
    .replace(/增加\s*(\([^)]+\)%?|\d+(?:\.\d+)?%?)\s*召唤(?:物|生物)所造成的伤害/g, '召唤生物的伤害提高 $1')
    .replace(/增加\s*(\([^)]+\)%?|\d+(?:\.\d+)?%?)\s*召唤(?:物|生物)的攻击和施法速度/g, '召唤生物的攻击和施法速度加快 $1')
    .replace(/召唤物/g, '召唤生物')
    .replace(/全域暴击加成/g, '全域暴击伤害加成')
    .replace(/装备的/g, '装备的')
    .replace(/技能宝石等级/g, '技能石等级')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return text
}

/**
 * 提取纯阶级标签（如 T1 / T2 / T0 尊崇 / 等级 20），彻底剥离英文或晦涩词缀前缀/后缀修饰词
 * （如 Queen's、Magister's、Martinet's、of the Order 等）。
 */
export function formatCleanTierTag(rawTierName = '', fallbackTierNum = null, { isElevated = false } = {}) {
  if (isElevated) return 'T0 尊崇'
  const raw = String(rawTierName || '').trim()
  if (raw) {
    if (/尊崇|T0\b/i.test(raw)) return 'T0 尊崇'
    if (/^等级\s*\d+$/u.test(raw)) return raw
    if (/^精华档$/u.test(raw)) return raw
    const tMatch = raw.match(/\b(T\d+)\b/i)
    if (tMatch) return tMatch[1].toUpperCase()
  }
  const num = Number(fallbackTierNum)
  if (Number.isFinite(num) && num > 0) return `T${Math.trunc(num)}`
  if (raw && CJK_RE.test(raw) && !HAS_LATIN_RE.test(raw)) return normalizeSimplifiedCnText(raw)
  return 'T1'
}

function cleanSingleLineEffect(rawText = '') {
  return String(rawText || '')
    .replace(/\r?\n/g, ' / ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function cleanPlaceholderHashes(rawText = '') {
  const input = String(rawText || '').trim()
  if (!input || !input.includes('#')) return input
  return input
    .replace(/(?:\(\s*)?[+-]?#(?!\d)\s*(?:[—–~-]|to)\s*[+-]?#(?!\d)(?:\s*\))?%?/gi, ' ')
    .replace(/[+-]?#(?!\d)%?/g, '')
    .replace(/([【（[(])\s+/g, '$1')
    .replace(/\s+([】）\])])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function translateBaseNameToCn(baseOrName, overrides = null) {
  if (!baseOrName) return ''
  const isObj = typeof baseOrName === 'object'
  const rawName = isObj ? String(baseOrName.name || '').trim() : String(baseOrName || '').trim()
  const rawDisplay = isObj ? String(baseOrName.displayName || '').trim() : ''
  const sourceId = isObj ? String(baseOrName.sourceId || '').trim() : ''

  if (overrides?.baseName && CJK_RE.test(overrides.baseName)) {
    return normalizeSimplifiedCnText(overrides.baseName)
  }
  if (rawDisplay && CJK_RE.test(rawDisplay) && !HAS_LATIN_RE.test(rawDisplay)) {
    return normalizeSimplifiedCnText(rawDisplay)
  }
  if (rawName && CJK_RE.test(rawName) && !HAS_LATIN_RE.test(rawName)) {
    return normalizeSimplifiedCnText(rawName)
  }

  const map = loadBaseNamesMap()
  if (sourceId && map.bySourceId.has(sourceId)) {
    return normalizeSimplifiedCnText(map.bySourceId.get(sourceId))
  }
  if (rawName) {
    const byEn = map.byEnName.get(rawName.toLowerCase())
    if (byEn) return normalizeSimplifiedCnText(byEn)
  }
  if (rawDisplay) {
    const byEn = map.byEnName.get(rawDisplay.toLowerCase())
    if (byEn) return normalizeSimplifiedCnText(byEn)
  }

  return normalizeSimplifiedCnText(rawDisplay || rawName)
}

export function translateAffixTextToCn(rawText, { eldritch = null, overrides = null, catalog = null } = {}) {
  const source = String(rawText ?? '').trim()
  if (!source) return ''

  if (overrides?.affixByText && typeof overrides.affixByText === 'object') {
    const direct = overrides.affixByText[source]
    if (direct && CJK_RE.test(direct)) {
      return normalizeSimplifiedCnText(direct)
    }
  }

  if (CJK_RE.test(source) && !HAS_LATIN_RE.test(source)) {
    return normalizeSimplifiedCnText(source)
  }

  const effectiveCatalog = catalog || resolveTradeCatalogForPlanner()
  const translated = translateAffixFallback(source, {
    eldritch,
    catalog: effectiveCatalog,
    allowLineSplit: true
  })
  if (translated && CJK_RE.test(translated)) {
    return normalizeSimplifiedCnText(translated)
  }

  return normalizeSimplifiedCnText(source)
}

export function translateResourceNameToCn(rawName, overrides = null) {
  const source = String(rawName ?? '').trim()
  if (!source) return ''
  if (overrides?.resourceByName && typeof overrides.resourceByName === 'object') {
    const hit = overrides.resourceByName[source]
    if (hit && CJK_RE.test(hit)) return normalizeSimplifiedCnText(hit)
  }
  if (CJK_RE.test(source) && !HAS_LATIN_RE.test(source)) {
    return normalizeSimplifiedCnText(source)
  }
  const mapped = translateResourceName(source)
  return normalizeSimplifiedCnText(mapped)
}

/**
 * 为一条目标词缀（spec）生成全简体中文可读效果描述（绝不含英文词缀名/修饰词）。
 */
export function formatSpecEffectCn(spec, { overrides = null, catalog = null } = {}) {
  if (!spec) return ''
  const candidates = [
    spec.displayText,
    spec.text,
    spec.requiredTier?.text,
    spec.modifier?.tiers?.[0]?.text,
    spec.modifier?.effectKey,
    spec.displayName,
    spec.name
  ].filter(Boolean)

  const overrideByTier = spec.minTierId ? overrides?.affixByTierId?.[spec.minTierId] : ''
  if (overrideByTier && CJK_RE.test(overrideByTier)) {
    return cleanPlaceholderHashes(cleanSingleLineEffect(normalizeSimplifiedCnText(overrideByTier)))
  }
  const overrideByGoal = spec.goalId ? overrides?.affixByGoalId?.[spec.goalId] : ''
  if (overrideByGoal && CJK_RE.test(overrideByGoal) && !spec.text?.includes('(')) {
    return cleanPlaceholderHashes(cleanSingleLineEffect(normalizeSimplifiedCnText(overrideByGoal)))
  }

  for (const cand of candidates) {
    const translated = translateAffixTextToCn(cand, { overrides, catalog })
    if (translated && CJK_RE.test(translated) && !HAS_LATIN_RE.test(translated)) {
      return cleanPlaceholderHashes(cleanSingleLineEffect(translated))
    }
  }

  if (overrideByGoal && CJK_RE.test(overrideByGoal)) {
    return cleanPlaceholderHashes(cleanSingleLineEffect(normalizeSimplifiedCnText(overrideByGoal)))
  }

  const fallback = candidates[0] || ''
  return cleanPlaceholderHashes(cleanSingleLineEffect(translateAffixTextToCn(fallback, { overrides, catalog })))
}

export function formatSpecTierLabel(spec) {
  if (!spec) return 'T1'
  return formatCleanTierTag(spec.displayTierTag || spec.tierName, spec.tierNumber ?? spec.requiredTier?.tier, {
    isElevated: Boolean(spec.isElevated)
  })
}

export function formatSpecWithTierCn(spec, { prefix = '', overrides = null, catalog = null } = {}) {
  if (!spec) return ''
  const tier = formatSpecTierLabel(spec)
  const effect = formatSpecEffectCn(spec, { overrides, catalog })
  if (!effect) return `${prefix}${tier}`.trim()
  return `${prefix}${tier} ${effect}`.trim()
}

export function createPlannerDisplayLocalizer({ base = null, displayOverrides = null, catalog = null } = {}) {
  const effectiveCatalog = catalog || resolveTradeCatalogForPlanner()
  const overrides = displayOverrides && typeof displayOverrides === 'object' ? displayOverrides : null
  const resolvedBaseName = base ? translateBaseNameToCn(base, overrides) : ''

  return {
    baseName: (targetBase = base) => {
      if (!targetBase || targetBase === base) return resolvedBaseName || translateBaseNameToCn(targetBase, overrides)
      return translateBaseNameToCn(targetBase, overrides)
    },
    affixText: (rawText, opts = {}) => cleanSingleLineEffect(
      translateAffixTextToCn(rawText, { ...opts, overrides, catalog: effectiveCatalog })
    ),
    benchText: (optionOrCraft) => {
      const raw = typeof optionOrCraft === 'string'
        ? optionOrCraft
        : (optionOrCraft?.displayText || optionOrCraft?.text || optionOrCraft?.name || '')
      return cleanPlaceholderHashes(
        cleanSingleLineEffect(translateAffixTextToCn(raw, { overrides, catalog: effectiveCatalog }))
      )
    },
    eldritchText: (rawText, { familyId = '', source = '' } = {}) => cleanSingleLineEffect(
      translateAffixTextToCn(rawText, {
        eldritch: { ...(familyId ? { familyId } : {}), ...(source ? { source } : {}) },
        overrides,
        catalog: effectiveCatalog
      })
    ),
    resourceName: (rawName) => translateResourceNameToCn(rawName, overrides),
    tierTag: (rawTierName, fallbackTierNum = null, opts = {}) => formatCleanTierTag(rawTierName, fallbackTierNum, opts),
    specTier: (spec) => formatSpecTierLabel(spec),
    specEffect: (spec) => formatSpecEffectCn(spec, { overrides, catalog: effectiveCatalog }),
    specWithTier: (spec, prefix = '') => formatSpecWithTierCn(spec, { prefix, overrides, catalog: effectiveCatalog })
  }
}
