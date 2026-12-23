import { createHash } from 'node:crypto'
import { parseItemInfo } from '../item/parser.js'
import { resolveCatalogStat } from '../priceCheck/catalogCore.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'

export const AFFIX_PATCH_DETECTOR_VERSION = 1

export const ALLOWED_ISSUE_FLAGS = Object.freeze([
  'green_color_mask',
  'non_blue_color',
  'font_size_tag',
  'unsupported_header',
  'unstripped_decoration',
  'csd_text_rewritten',
  'base_name_rewritten',
  'raw_markup_leaked'
])

const ALLOWED_CSD_FILES = new Set([
  'stat_descriptions.csd',
  'map_stat_descriptions.csd',
  'chest_stat_descriptions.csd',
  'heist_equipment_stat_descriptions.csd',
  'sanctum_relic_stat_descriptions.csd',
  'expedition_relic_stat_descriptions.csd'
])

const PRIMARY_HEADER_IDS = new Set([
  'ModDescriptionLinePrefix',
  'ModDescriptionLineSuffix',
  'ModDescriptionLineImplicit',
  'ModDescriptionLineEnchantmentImplicit',
  'ModDescriptionLineCorruptedImplicit',
  'ModDescriptionLineGreatTangleImplicit',
  'ModDescriptionLineCleansingFireImplicit',
  'ModDescriptionLineCrafted',
  'ModDescriptionLineFractured',
  'ModDescriptionLineDesecrated',
  'ModDescriptionLineUnique',
  'ModDescriptionLineHellscape',
  'ModDescriptionLineBrequelMutated',
  'ModDescriptionLineWeaponPassiveTreeAllocated',
  'ModDescriptionLineDivergentImplicit',
  'ModDescriptionLineRareOnly'
])

const WRAPPER_HEADER_IDS = new Set([
  'ModDescriptionLineCrafted',
  'ModDescriptionLineFractured',
  'ModDescriptionLineDesecrated',
  'ModDescriptionLineRareOnly'
])

const RAW_MARKUP_RE = /<(?:rgba?\(|size:|#[0-9a-f]{3,8})/i
const RGB_TAG_RE = /^<rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)>$/i
const HEX_TAG_RE = /^<#([0-9a-f]{6}|[0-9a-f]{8}|[0-9a-f]{3})>$/i
const SIZE_TAG_RE = /^<size\s*:\s*(\d{1,3})>$/i
const GREEN_NAMED_TAG_RE = /^<(?:questitem|gemitem|green|craft|prophecy)>$/i
const UNSTRIPPED_CSD_DECORATION_RE = /[【】★☆✿◆●■▲▽※\uE000-\uF8FF]/u
const NON_LINK_BRACKET_RE = /\[[^\[\]|]+\]/u
const BASE_NAME_UNSTRIPPED_RE = /[<>\[\]【】=＝≈¥￥★☆✿◆●■▲▽※\uE000-\uF8FF]/u
const EXTRA_NEWLINE_ANNOTATION_RE = /[【】\[\]★☆✿◆▲▽※]|(?:^|\s)(?:注[:：]|T\d)/u

function trunc(value, maxLen) {
  const str = String(value || '')
  return str.length <= maxLen ? str : str.slice(0, maxLen)
}

function sanitizeFileName(raw) {
  const base = String(raw || '').trim().replace(/^.*[\\/]/, '')
  return ALLOWED_CSD_FILES.has(base) ? base : trunc(base, 80)
}

/**
 * 判断 RGB / Hex / 命名颜色标签是否落入 map_mechanic_vision.py 的绿血条掩膜区间。
 * 严格对齐 map_mechanic_vision.py:1233: g >= 85 && g - r >= 18 && g - b >= 6
 */
export function isGreenMaskColorTag(tag) {
  const raw = String(tag || '').trim()
  if (!raw) return false
  if (GREEN_NAMED_TAG_RE.test(raw)) return true
  const rgbMatch = raw.match(RGB_TAG_RE)
  if (rgbMatch) {
    const r = Number(rgbMatch[1])
    const g = Number(rgbMatch[2])
    const b = Number(rgbMatch[3])
    return g >= 85 && (g - r) >= 18 && (g - b) >= 6
  }
  const hexMatch = raw.match(HEX_TAG_RE)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3) {
      hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
    }
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    return g >= 85 && (g - r) >= 18 && (g - b) >= 6
  }
  return false
}

export function isFontSizeTag(tag) {
  return SIZE_TAG_RE.test(String(tag || '').trim())
}

function renderCsdTemplateToText(template) {
  // 将 PoE 链接 [Target|Display] 还原为游戏内可见文本 Display，将 {0}/{0:+d} 渲染为测试数值
  let text = String(template || '')
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
  let prev
  do {
    prev = text
    text = text.replace(/\[[^\[\]|]+\|([^\[\]]*)\]/g, '$1')
  } while (text !== prev)
  return text
    .replace(/\{\d+:\+d\}/g, '+10')
    .replace(/\{\d+(?::[^}]+)?\}/g, '10')
    .trim()
}

function cleanLineViaParser(rawLine, parseFn) {
  const singleLine = String(rawLine || '').split('\n')[0].trim()
  if (!singleLine) return ''
  const synthetic = [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '锻铁戒指',
    '--------',
    '物品等级: 80',
    '--------',
    '{ 前缀属性 "测试" (等阶：1) }',
    singleLine
  ].join('\n')
  try {
    const parsed = parseFn(synthetic)
    const cleaned = parsed?.modifiers?.[0]?.lines?.[0]
    if (typeof cleaned === 'string' && cleaned.trim()) {
      return cleaned.trim()
    }
  } catch {
    // 兜底使用与 parser.js 一致的等价清洗
  }
  return singleLine
    .replace(/^[▲▽]\s*/, '')
    .replace(/(?:\s*(?:\[[^\]]*\]|\([^()\]]*★[^()\]]*\)))+\s*$/g, '')
    .replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
    .replace(/[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '')
    .replace(/[（(](?:\.\.\.|…)[）)]/g, '')
    .trim()
}

function buildSyntheticHeaderItem(id, cnTemplate) {
  let rendered = String(cnTemplate || '').trim()
  if (WRAPPER_HEADER_IDS.has(id)) {
    rendered = rendered.replace(/\{0\}/g, '前缀属性 "测试"')
  } else if (id === 'ModDescriptionLineGreatTangleImplicit' || id === 'ModDescriptionLineCleansingFireImplicit') {
    rendered = rendered.replace(/\{0\}/g, '次级')
  } else {
    rendered = rendered.replace(/\{0\}/g, '测试')
  }
  rendered = rendered.replace(/\{\d+\}/g, '1')
  return [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '锻铁戒指',
    '--------',
    '物品等级: 80',
    '--------',
    `{ ${rendered} }`,
    '最大生命 +50'
  ].join('\n')
}

function normalizeForMechanicPattern(text) {
  return String(text || '')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, '')
    .toLowerCase()
}

function buildMechanicPatternSet(mapMechanicCatalog) {
  const exact = new Set()
  const keywords = []
  const entries = Array.isArray(mapMechanicCatalog?.entries) ? mapMechanicCatalog.entries : []
  for (const entry of entries) {
    for (const pat of [entry.patternCn, entry.patternTw, entry.patternEn]) {
      if (pat) exact.add(normalizeForMechanicPattern(pat))
    }
    for (const kw of [entry.keywordCn, ...(entry.matchKeywordsCn || [])]) {
      if (kw && kw.length >= 4) keywords.push(String(kw).replace(/\s+/g, '').toLowerCase())
    }
  }
  return { exact, keywords }
}

function matchesCatalogOrMechanic(cleanedLine, file, catalog, resolveStatFn, mechanicPatterns) {
  const candidates = [cleanedLine]
  if (cleanedLine.includes('+10')) candidates.push(cleanedLine.replace(/\+10/g, '10'))
  if (cleanedLine.includes('10%')) candidates.push(cleanedLine.replace(/10%/g, '+10%'))

  if (file === 'chest_stat_descriptions.csd' && mechanicPatterns) {
    for (const cand of candidates) {
      const norm = normalizeForMechanicPattern(cand)
      if (mechanicPatterns.exact.has(norm)) return true
      const compact = cand.replace(/\s+/g, '').toLowerCase()
      if (mechanicPatterns.keywords.some(kw => compact.includes(kw))) return true
    }
  }

  if (catalog) {
    for (const cand of candidates) {
      for (const statType of ['explicit', 'implicit', 'enchant']) {
        try {
          const res = resolveStatFn(catalog, cand, statType)
          if (res?.match || (Array.isArray(res?.candidates) && res.candidates.length > 0)) {
            return true
          }
        } catch { /* ignore individual match error */ }
      }
    }
  }
  return false
}

function buildCatalogBaseNameSet(catalog) {
  const names = new Set()
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  for (const entry of items) {
    for (const field of [entry?.baseType, entry?.type, entry?.text, entry?.name]) {
      if (typeof field === 'string' && field.trim()) {
        names.add(field.trim())
      }
    }
  }
  return names
}

/**
 * 基于排序规范化后的未适配特征集合计算跨设备、跨小版本稳定的 64 位小写 SHA-256 签名。
 */
export function computePatchSignatureHash({ issueFlags = [], samples = {} } = {}) {
  const canonical = {
    v: 1,
    issueFlags: [...new Set(issueFlags)].sort(),
    colorTags: (samples.colorTags || [])
      .map(item => `${item.file}|${String(item.tag || '').toLowerCase()}`)
      .sort()
      .slice(0, 12),
    headers: (samples.headers || [])
      .map(item => `${item.id}|${item.cn}`)
      .sort()
      .slice(0, 10),
    csdMismatches: (samples.csdMismatches || [])
      .map(item => `${item.file}|${(item.statIds || []).join(',')}|${item.cnCleaned}`)
      .sort()
      .slice(0, 10),
    baseItems: (samples.baseItems || [])
      .map(item => `${item.itemId}|${item.cnCleaned}`)
      .sort()
      .slice(0, 10),
    runtimeUnknowns: (samples.runtimeUnknowns || [])
      .map(item => `${item.category}|${item.headerShape}|${item.modPattern}`)
      .sort()
      .slice(0, 10)
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

export function deriveAffectedModules(issueFlags = []) {
  const modules = new Set()
  for (const flag of issueFlags) {
    if (flag === 'green_color_mask' || flag === 'non_blue_color' || flag === 'font_size_tag') {
      modules.add('玩法洗词')
    }
    if (
      flag === 'unsupported_header'
      || flag === 'unstripped_decoration'
      || flag === 'csd_text_rewritten'
      || flag === 'base_name_rewritten'
      || flag === 'raw_markup_leaked'
    ) {
      modules.add('查价')
      modules.add('制作')
      modules.add('洗图')
    }
    if (flag === 'csd_text_rewritten' || flag === 'unstripped_decoration') {
      modules.add('玩法洗词')
    }
  }
  return [...modules]
}

export function describeIssueFlags(issueFlags = []) {
  const labels = []
  if (issueFlags.includes('green_color_mask')) labels.push('绿色改色（会触发玩法洗词血条屏蔽）')
  else if (issueFlags.includes('non_blue_color')) labels.push('词缀改色')
  if (issueFlags.includes('font_size_tag')) labels.push('字号修改')
  if (issueFlags.includes('unsupported_header')) labels.push('未适配词缀头格式')
  if (issueFlags.includes('unstripped_decoration')) labels.push('词缀未兼容装饰符')
  if (issueFlags.includes('csd_text_rewritten')) labels.push('词缀正文缩写/改写')
  if (issueFlags.includes('base_name_rewritten')) labels.push('物品/底材名称改写')
  if (issueFlags.includes('raw_markup_leaked')) labels.push('标记语法泄漏')
  return labels
}

/**
 * 综合评估 inspect-patches 原始输出，返回统一判定结果与严格对齐契约的脱敏样本。
 */
export function evaluatePatchInspection(raw, {
  serverMode = 'cn',
  catalog = null,
  mapMechanicCatalog = null,
  localizationState = null,
  analysisRules = null,
  decorationRules = null
} = {}) {
  const effectiveServer = serverMode === 'international' ? 'international' : 'cn'
  const parseFn = typeof analysisRules?.call === 'function'
    ? (text) => analysisRules.call('parseItemInfo', text)
    : parseItemInfo
  const resolveStatFn = typeof analysisRules?.call === 'function'
    ? (cat, text, type) => analysisRules.call('resolveCatalogStat', cat, text, type)
    : resolveCatalogStat

  const managed = raw?.managed || {}
  const rawColorTags = Array.isArray(raw?.colorTags) ? raw.colorTags : []
  const rawHeaders = Array.isArray(raw?.headerSamples) ? raw.headerSamples : []
  const rawCsdSuspicious = Array.isArray(raw?.csdSuspicious) ? raw.csdSuspicious : []
  const rawCsdSamples = Array.isArray(raw?.csdSamples) ? raw.csdSamples : []
  const rawBaseItems = Array.isArray(raw?.baseItemSamples) ? raw.baseItemSamples : []
  const csdSummary = raw?.csdSummary || {}

  // 第一关：国际服助手自有受管汉化白名单
  const isOwnManagedLocalization = effectiveServer === 'international'
    && managed.hasPoEHelper === true
    && managed.hasLibGgpk3 !== true
    && Number(managed.targetFilesInPoEHelper || 0) > 0
    && rawColorTags.length === 0
    && (
      !localizationState
      || localizationState.applied === true
    )
    && (
      !localizationState?.indexHash
      || !raw?.indexHash
      || localizationState.indexHash === raw.indexHash
    )

  if (isOwnManagedLocalization) {
    return {
      status: 'ready',
      compatibility: 'official_localization',
      serverMode: effectiveServer,
      clientKind: raw?.clientKind || 'steam',
      gameVersion: String(raw?.gameVersion || '').slice(0, 32),
      issueFlags: [],
      affectedModules: [],
      issueLabels: [],
      patchSignatureHash: '',
      text: '已检测到流放助手内置汉化（受支持），不影响查价与自动化',
      samples: {
        colorTags: [],
        headers: [],
        csdMismatches: [],
        baseItems: [],
        runtimeUnknowns: []
      }
    }
  }

  const issueFlags = new Set()
  const samples = {
    colorTags: [],
    headers: [],
    csdMismatches: [],
    baseItems: [],
    runtimeUnknowns: []
  }
  let hasCompatibleTextPatch = false

  // 第二关：未支持的颜色 / 字号样式标签检测
  for (const item of rawColorTags) {
    const file = sanitizeFileName(item?.file)
    const tag = trunc(String(item?.tag || '').trim(), 64)
    const count = Math.max(1, Math.trunc(Number(item?.count) || 1))
    const sampleCn = trunc(String(item?.sampleCn || '').trim(), 200)
    if (!tag) continue

    if (isFontSizeTag(tag)) {
      issueFlags.add('font_size_tag')
    } else if (isGreenMaskColorTag(tag)) {
      issueFlags.add('green_color_mask')
    } else {
      issueFlags.add('non_blue_color')
    }
    if (samples.colorTags.length < 12) {
      samples.colorTags.push({ file, tag, count, sampleCn })
    }
  }

  // 第三关：ClientStrings 词缀头试跑（复用 parser.js / 活跃 analysisRules）
  for (const header of rawHeaders) {
    const id = trunc(String(header?.id || '').trim(), 80)
    const en = trunc(String(header?.en || '').trim(), 160)
    const cn = trunc(String(header?.cn || '').trim(), 160)
    if (!id || !cn) continue

    if (RAW_MARKUP_RE.test(cn)) {
      issueFlags.add('raw_markup_leaked')
      issueFlags.add('unsupported_header')
      if (samples.headers.length < 10) samples.headers.push({ id, en, cn })
      continue
    }

    if (!PRIMARY_HEADER_IDS.has(id)) continue

    const syntheticItem = buildSyntheticHeaderItem(id, cn)
    let parsed = null
    try {
      parsed = parseFn(syntheticItem)
    } catch {
      parsed = null
    }

    const ok = Boolean(parsed && !parsed.affixFormatUnsupported && Array.isArray(parsed.modifiers) && parsed.modifiers.length > 0)
    if (!ok) {
      issueFlags.add('unsupported_header')
      if (samples.headers.length < 10) {
        samples.headers.push({ id, en, cn })
      }
    } else if (/[▲▽★☆✿◆]|词缀/.test(cn) && id === 'ModDescriptionLinePrefix') {
      hasCompatibleTextPatch = true
    }
  }

  // 第四关：.csd 装饰符清洗试跑 + 正文缩写/改写抽样比对
  const seenCsdKeys = new Set()
  const addCsdMismatch = (entry) => {
    const key = `${entry.file}|${(entry.statIds || []).join(',')}|${entry.cnCleaned}`
    if (seenCsdKeys.has(key) || samples.csdMismatches.length >= 20) return
    seenCsdKeys.add(key)
    samples.csdMismatches.push(entry)
  }

  for (const susp of rawCsdSuspicious) {
    const file = sanitizeFileName(susp?.file)
    const statIds = Array.isArray(susp?.statIds) ? susp.statIds.slice(0, 6).map(s => trunc(s, 96)) : []
    const en = trunc(String(susp?.en || ''), 240)
    const cnRaw = trunc(String(susp?.cn || ''), 240)
    const extraNewline = Boolean(susp?.extraNewline)
    if (!cnRaw) continue

    if (RAW_MARKUP_RE.test(cnRaw)) {
      // 颜色/字号标签已在第二关采集，若未闭合/残留在正文中也补充样本
      if (!/<(?:rgba?\([^)]+\)|size:\d+|#[0-9a-f]{3,8})>/i.test(cnRaw)) {
        issueFlags.add('raw_markup_leaked')
      }
    }

    const renderedCn = renderCsdTemplateToText(cnRaw)
    const firstLine = renderedCn.split('\n')[0] || ''
    const cnCleaned = trunc(cleanLineViaParser(firstLine, parseFn), 240)

    const hadStrippableDecoration = firstLine !== cnCleaned
    const stillHasSymbol = UNSTRIPPED_CSD_DECORATION_RE.test(cnCleaned)
    const stillHasBracket = NON_LINK_BRACKET_RE.test(cnCleaned) && !NON_LINK_BRACKET_RE.test(en)
    const suspiciousMultiLine = extraNewline && (
      Number(csdSummary.extraNewlineBlocks || 0) >= 15
      || renderedCn.split('\n').slice(1).some(line => EXTRA_NEWLINE_ANNOTATION_RE.test(line))
    )

    if (stillHasSymbol || stillHasBracket || suspiciousMultiLine) {
      issueFlags.add('unstripped_decoration')
      addCsdMismatch({ file, statIds, en, cnRaw, cnCleaned })
    } else if (hadStrippableDecoration) {
      hasCompatibleTextPatch = true
    }
  }

  // 词缀正文缩写/改写抽样验证（仅对国服简体或中文目录可核对词条做抽样，国际服若为纯官方繁中跳过中文目录比对）
  const canVerifyCatalogText = effectiveServer === 'cn' && Boolean(catalog || mapMechanicCatalog)
  if (canVerifyCatalogText && rawCsdSamples.length > 0) {
    const mechanicPatterns = buildMechanicPatternSet(mapMechanicCatalog)
    let checkedCount = 0
    const rewriteMismatches = []

    for (const sample of rawCsdSamples) {
      const file = sanitizeFileName(sample?.file)
      const statIds = Array.isArray(sample?.statIds) ? sample.statIds.slice(0, 6).map(s => trunc(s, 96)) : []
      const en = trunc(String(sample?.en || ''), 240)
      const cnRaw = trunc(String(sample?.cn || ''), 240)
      if (!cnRaw) continue
      // 跳过含复杂占位符或多行复杂描述，避免游戏原版特殊词缀造成噪声
      if (cnRaw.includes('\\n') || /\{[2-9]/.test(cnRaw)) continue

      const renderedCn = renderCsdTemplateToText(cnRaw)
      const cnCleaned = trunc(cleanLineViaParser(renderedCn, parseFn), 240)
      if (!cnCleaned || !/[\u4e00-\u9fff]/.test(cnCleaned)) continue

      checkedCount += 1
      const matched = matchesCatalogOrMechanic(cnCleaned, file, catalog, resolveStatFn, mechanicPatterns)
      if (!matched) {
        rewriteMismatches.push({ file, statIds, en, cnRaw, cnCleaned })
      }
    }

    // 阈值保护：避免官方小补丁个别译名微调触发误报；补丁大面积缩写/改写时失配比例会远超 35% 且 >= 5 条
    const mismatchRatio = checkedCount > 0 ? rewriteMismatches.length / checkedCount : 0
    if (rewriteMismatches.length >= 5 && mismatchRatio >= 0.35) {
      issueFlags.add('csd_text_rewritten')
      for (const item of rewriteMismatches) {
        addCsdMismatch(item)
      }
    }
  }

  // 第五关：BaseItemTypes 通货/地图/装备底材名检查（复用 stripItemNameDecorations）
  const catalogBaseNames = effectiveServer === 'cn' && catalog ? buildCatalogBaseNameSet(catalog) : null
  let baseRewriteCount = 0
  const baseRewriteCandidates = []

  for (const base of rawBaseItems) {
    const itemId = trunc(String(base?.itemId || '').trim(), 120)
    const en = trunc(String(base?.en || '').trim(), 120)
    const cnRaw = trunc(String(base?.cn || '').trim(), 120)
    const kind = String(base?.kind || 'equipment')
    if (!itemId || !cnRaw) continue

    if (RAW_MARKUP_RE.test(cnRaw)) {
      issueFlags.add('raw_markup_leaked')
      issueFlags.add('base_name_rewritten')
      if (samples.baseItems.length < 15) {
        samples.baseItems.push({ itemId, en, cnRaw, cnCleaned: cnRaw })
      }
      continue
    }

    const cnCleaned = trunc(stripItemNameDecorations(cnRaw, {
      stripFullwidthBrackets: kind === 'currency',
      rules: decorationRules || null
    }), 120)

    const stillDecorated = BASE_NAME_UNSTRIPPED_RE.test(cnCleaned) && !BASE_NAME_UNSTRIPPED_RE.test(en)
    if (stillDecorated) {
      issueFlags.add('base_name_rewritten')
      if (samples.baseItems.length < 15) {
        samples.baseItems.push({ itemId, en, cnRaw, cnCleaned })
      }
      continue
    }

    if (cnCleaned !== cnRaw) {
      hasCompatibleTextPatch = true
    }

    // 对核心通货和常驻装备底材，校验清洗后名称是否仍在官方交易目录内（防止底材被整体重命名；地图受赛季轮换影响仅做装饰/标记校验）
    if (catalogBaseNames && catalogBaseNames.size > 0 && (kind === 'currency' || kind === 'equipment')) {
      if (!catalogBaseNames.has(cnCleaned)) {
        baseRewriteCount += 1
        baseRewriteCandidates.push({ itemId, en, cnRaw, cnCleaned })
      }
    }
  }

  if (baseRewriteCount >= 3) {
    issueFlags.add('base_name_rewritten')
    for (const item of baseRewriteCandidates) {
      if (samples.baseItems.length < 15) samples.baseItems.push(item)
    }
  }

  const orderedFlags = ALLOWED_ISSUE_FLAGS.filter(flag => issueFlags.has(flag))

  if (orderedFlags.length === 0) {
    return {
      status: 'ready',
      compatibility: hasCompatibleTextPatch ? 'compatible_patch' : 'vanilla',
      serverMode: effectiveServer,
      clientKind: raw?.clientKind || 'unknown',
      gameVersion: String(raw?.gameVersion || '').slice(0, 32),
      issueFlags: [],
      affectedModules: [],
      issueLabels: [],
      patchSignatureHash: '',
      text: hasCompatibleTextPatch
        ? '检测到已兼容的纯文本词缀补丁，不影响查价与自动化'
        : '未检测到影响功能的第三方词缀补丁',
      samples
    }
  }

  const affectedModules = deriveAffectedModules(orderedFlags)
  const issueLabels = describeIssueFlags(orderedFlags)
  const patchSignatureHash = computePatchSignatureHash({ issueFlags: orderedFlags, samples })

  const severityPrefix = orderedFlags.includes('green_color_mask')
    ? '检测到高危第三方词缀补丁：'
    : '检测到未完全适配的第三方词缀补丁：'
  const text = `${severityPrefix}${issueLabels.slice(0, 3).join('、')}；可能影响${affectedModules.join(' / ')}。建议还原原版词缀文件或更换兼容补丁。`

  return {
    status: 'attention',
    compatibility: 'unsupported_patch',
    serverMode: effectiveServer,
    clientKind: raw?.clientKind || 'unknown',
    gameVersion: String(raw?.gameVersion || '').slice(0, 32),
    issueFlags: orderedFlags,
    affectedModules,
    issueLabels,
    patchSignatureHash,
    text,
    samples
  }
}
