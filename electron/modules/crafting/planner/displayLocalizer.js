import { seasonAsset } from '../../season.js'
import fs from 'node:fs'
import { toSimplifiedChinese } from '../../localization/opencc.js'
import { getCachedTradeCatalog } from '../../priceCheck/catalog.js'
import {
  translateAffixFallback,
  translateResourceName
} from '../manualLocalization.js'

const BASE_NAMES_CN_URL = new URL('../../../assets/crafting-base-names-cn.json', import.meta.url)
const PRICE_CHECK_CATALOG_URL = seasonAsset('cn', 'trade', new URL('../../priceCheck/catalog.json', import.meta.url))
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
    .replace(/\+\(\s*-/g, '(-')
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
    if (/^任意/u.test(raw)) return raw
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

function cleanNumericFragment(seg = '') {
  const numTok = '[+-]?\\d+(?:\\.\\d+)?'
  const rangeTok = `[+-]?\\(\\s*${numTok}\\s*[—–~-]\\s*${numTok}\\s*\\)%?`
  let s = String(seg || '').trim()
  if (!s) return ''
  // 1. Strip paired range or numeric spans like "+(10—20) 至 (30—40)", "10 至 20", "# 至 #"
  s = s.replace(new RegExp(`(?:${rangeTok}|${numTok}%?|#)\\s*(?:至|到|to)\\s*(?:${rangeTok}|${numTok}%?|#)`, 'gi'), ' ')
  // 2. Strip single parenthesized roll range like "+(64—82)", "+(6—11)%", "(-7—-6)"
  s = s.replace(new RegExp(rangeTok, 'g'), ' ')
  // 3. Strip standalone percentages and signed single numbers (preserve 等级 20 / 每 10 点 / 1 级)
  s = s.replace(/(?<![A-Za-z0-9等级第每])[+-]?\d+(?:\.\d+)?%/g, ' ')
  s = s.replace(/(?<![A-Za-z0-9等级第每])[+-]\d+(?:\.\d+)?(?!\s*(?:级|秒|次|个|层))/g, ' ')
  // 4. Strip leading bare number + optional 点 before Chinese text
  s = s.replace(/^\s*(?:增加|提高)?\s*\d+(?:\.\d+)?\s*(?=点?[\u4e00-\u9fff])/u, '')
  // 5. Collapse spaces and strip orphan "点" / "至" left behind after range removal
  s = s.replace(/\s{2,}/g, ' ').trim()
  s = s.replace(/^点(?=[\u4e00-\u9fff])/u, '')
  s = s.replace(/(附加|额外|提供|获得|增加|提高|减少|降低)\s*点(?=[\u4e00-\u9fff])/gu, '$1')
  s = s.replace(/^至\s*(?=[\u4e00-\u9fff])/u, '')
  s = s.replace(/(附加|额外|造成|提供)\s+至\s+(?=[\u4e00-\u9fff])/gu, '$1')
  s = s.replace(/(附加|增加|提高|加快|减少|降低)\s+(?=[\u4e00-\u9fff])/gu, '$1')
  s = s.replace(/([【（[(])\s+/g, '$1')
  s = s.replace(/\s+([】）\])])/g, '$1')
  s = s.replace(/\s{2,}/g, ' ').trim()
  return s
}

export function stripSingleTierNumericRange(rawText = '') {
  const input = String(rawText ?? '').trim()
  if (!input) return ''
  const parts = input.split(/\s*\/\s*/).map((seg) => cleanNumericFragment(seg)).filter(Boolean)
  return parts.join(' / ')
}

/**
 * 为一条目标词缀（spec）生成全简体中文可读效果描述（绝不含英文词缀名/修饰词）。
 */
export function formatSpecEffectCn(spec, { overrides = null, catalog = null } = {}) {
  if (!spec) return ''
  const finalize = (text) => {
    const cleaned = cleanPlaceholderHashes(cleanSingleLineEffect(text))
    if (spec.anyTier) {
      const stripped = stripSingleTierNumericRange(cleaned)
      if (stripped) return stripped
    }
    return cleaned
  }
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
    return finalize(normalizeSimplifiedCnText(overrideByTier))
  }
  const overrideByGoal = spec.goalId ? overrides?.affixByGoalId?.[spec.goalId] : ''
  if (overrideByGoal && CJK_RE.test(overrideByGoal) && !spec.text?.includes('(')) {
    return finalize(normalizeSimplifiedCnText(overrideByGoal))
  }

  for (const cand of candidates) {
    const translated = translateAffixTextToCn(cand, { overrides, catalog })
    if (translated && CJK_RE.test(translated) && !HAS_LATIN_RE.test(translated)) {
      return finalize(translated)
    }
  }

  if (overrideByGoal && CJK_RE.test(overrideByGoal)) {
    return finalize(normalizeSimplifiedCnText(overrideByGoal))
  }

  const fallback = candidates[0] || ''
  return finalize(translateAffixTextToCn(fallback, { overrides, catalog }))
}

export function formatSpecTierLabel(spec) {
  if (!spec) return 'T1'
  if (spec.anyTier) return spec.isAspect ? '任意等级' : '任意 T 级'
  return formatCleanTierTag(spec.displayTierTag || spec.tierName, spec.tierNumber ?? spec.requiredTier?.tier, {
    isElevated: Boolean(spec.isElevated)
  })
}

export function formatSpecWithTierCn(spec, { prefix = '', overrides = null, catalog = null } = {}) {
  if (!spec) return ''
  const tier = formatSpecTierLabel(spec)
  const effectivePrefix = spec.anyTier && prefix === '≥' ? '' : prefix
  const effect = formatSpecEffectCn(spec, { overrides, catalog })
  if (!effect) return `${effectivePrefix}${tier}`.trim()
  return `${effectivePrefix}${tier} ${effect}`.trim()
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

/**
 * 为匹配池目标（必选 + 多选 K 达标）生成全简体中文动态 OR 停手说明与结构化摘要。
 */
export function formatPoolTargetSummaryCn(goalSpec, { overrides = null, catalog = null } = {}) {
  if (!goalSpec) {
    return { text: '', poolSummary: { requiredLabels: [], pools: [] } }
  }
  const formatOne = (spec) => formatSpecWithTierCn(spec, { prefix: '≥', overrides, catalog })
  const requiredLabels = (goalSpec.requiredSpecs || []).map(formatOne).filter(Boolean)
  const activePools = (goalSpec.pools || []).filter((p) => Number(p?.optionalMinCount) > 0 && (p.specs?.length || 0) > 0)

  const parts = []
  if (requiredLabels.length > 0) {
    parts.push(`必选【${requiredLabels.join(' + ')}】`)
  }

  const poolDetails = []
  const sideCounts = { prefix: 0, suffix: 0 }
  for (const p of activePools) {
    sideCounts[p.side] = (sideCounts[p.side] || 0) + 1
  }
  const sideIdx = { prefix: 0, suffix: 0 }

  for (const pool of activePools) {
    sideIdx[pool.side] = (sideIdx[pool.side] || 0) + 1
    const sideLabel = pool.side === 'prefix' ? '前缀' : '后缀'
    const poolTitle = sideCounts[pool.side] > 1
      ? `${sideLabel}匹配池 ${sideIdx[pool.side]}`
      : `${sideLabel}匹配池`
    const candidateLabels = (pool.specs || []).map((sp) => formatSpecWithTierCn(sp, { overrides, catalog })).filter(Boolean)
    const n = candidateLabels.length
    const k = Math.max(1, Number(pool.optionalMinCount) || 1)
    const clause = `${poolTitle}【${n} 选 ${k} 任中即停：${candidateLabels.join(' / ')}】`
    parts.push(clause)
    poolDetails.push({
      id: pool.id,
      side: pool.side,
      label: pool.label || poolTitle,
      optionalMinCount: k,
      candidateCount: n,
      candidateLabels
    })
  }

  return {
    text: parts.join(' + '),
    poolSummary: {
      requiredLabels,
      pools: poolDetails
    }
  }
}

/**
 * 当化石组合主动屏蔽池内低协同词缀（「弃车保帅」）时，生成透明的简体中文跳过提示与结构化词缀名清单。
 */
export function formatFossilSkippedPoolNoteCn(blockedPoolSpecs = [], survivingCount = 0, { overrides = null, catalog = null } = {}) {
  const skipped = Array.isArray(blockedPoolSpecs) ? blockedPoolSpecs.filter(Boolean) : []
  if (!skipped.length) {
    return { skippedPoolModLabels: [], note: '' }
  }
  const skippedPoolModLabels = [...new Set(
    skipped.map((sp) => formatSpecEffectCn(sp, { overrides, catalog }) || String(sp.name || '')).filter(Boolean)
  )]
  if (!skippedPoolModLabels.length) {
    return { skippedPoolModLabels: [], note: '' }
  }
  const remainText = survivingCount > 0 ? `其余 ${survivingCount} 条高协同池词` : '其余高协同池词'
  return {
    skippedPoolModLabels,
    note: `本方案跳过池内【${skippedPoolModLabels.join(' / ')}】，专攻${remainText}`
  }
}

/**
 * 为动态工艺补位（池内缺 1 词自动挑最便宜可工艺词缀补齐）生成全简体中文说明。
 */
export function formatDynamicBenchPoolNoteCn(benchSpecs = [], { overrides = null, catalog = null } = {}) {
  const sorted = [...(benchSpecs || [])]
    .filter((sp) => sp?.qualifyingBenchOption)
    .sort((a, b) => (a.qualifyingBenchOption?.chaosCost ?? Infinity) - (b.qualifyingBenchOption?.chaosCost ?? Infinity))
  if (!sorted.length) {
    return { benchCandidateLabels: [], preferredLabel: '', note: '' }
  }
  const benchCandidateLabels = sorted.map((sp) => formatSpecEffectCn(sp, { overrides, catalog }) || String(sp.name || '')).filter(Boolean)
  const preferredLabel = benchCandidateLabels[0] || ''
  const note = benchCandidateLabels.length > 1
    ? `自然达标直接完工；若恰缺 1 条匹配池词缀且未占坑、有空位，自动在工艺台补齐候选池内非冲突可工艺词缀（优先最便宜项【${preferredLabel}】，备选：${benchCandidateLabels.slice(1).join(' / ')}）`
    : `自然达标直接完工；若恰缺 1 条且未占坑、有空位，直接在工艺台补齐【${preferredLabel}】`
  return {
    benchCandidateLabels,
    preferredLabel,
    note
  }
}
