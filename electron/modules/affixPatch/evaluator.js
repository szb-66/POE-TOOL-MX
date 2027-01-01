import { createHash } from 'node:crypto'
import { parseItemInfo } from '../item/parser.js'
import { resolveCatalogStat } from '../priceCheck/catalogCore.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { stripDetailedNumericAnnotation } from '../../../shared/itemModifierText.js'

export const AFFIX_PATCH_DETECTOR_VERSION = 3

export const ALLOWED_ISSUE_FLAGS = Object.freeze([
  'green_color_mask',
  'non_blue_color',
  'font_size_tag',
  'unsupported_header',
  'unstripped_decoration',
  'csd_text_rewritten',
  'base_name_rewritten',
  'raw_markup_leaked',
  'camera_zoom_mod',
  'env_light_or_fog_mod',
  'clay_texture_mode',
  'shader_or_effect_mod'
])

export const ALLOWED_GRAPHICS_MOD_KINDS = Object.freeze([
  'camera_zoom',
  'env_lighting',
  'clay_ini',
  'bloom_shader',
  'minimap_shader',
  'postprocess_shader',
  'effect_smoother'
])

const ALLOWED_GRAPHICS_KIND_SET = new Set(ALLOWED_GRAPHICS_MOD_KINDS)

const AFFIX_ISSUE_FLAG_SET = new Set([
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
  'ModDescriptionLineMonster',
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
const VALID_POE_RICH_TAG_NAME_RE = /^(?:rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:\d{1,3}(?:\.\d+)?|\.\d+))?\s*\)|size\s*:\s*\d{1,3}|#[0-9a-f]{3,8}|(?!size\s*:)[A-Za-z][A-Za-z0-9_:-]{0,47})$/i
const LEAKED_MARKUP_RE = /(?:<(?:rgba?\(|size\s*:|#[0-9a-f]{3,8}|[A-Za-z][A-Za-z0-9_:-]{0,47}[>{])|\brgba?\(\s*\d|\bsize\s*:\s*\d)/i
const SINGLE_PLACEHOLDER_RE = /^\{\d+(?::[^}]+)?\}$/
const NON_EQUIPMENT_STAT_ID_RE = /^(?:chest_|monster_|einhar_|map_einhar_|atlas_|scarab_|master_|delve_biome_|heist_contract_)/i
const CATALOG_VERIFY_STAT_TYPES = Object.freeze(['explicit', 'implicit', 'enchant', 'crafted', 'fractured'])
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

function findMatchingCloseBrace(str, openIdx) {
  let depth = 0
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function hasSingleOuterBracePair(str) {
  return str.length >= 2
    && str[0] === '{'
    && str[str.length - 1] === '}'
    && findMatchingCloseBrace(str, 0) === str.length - 1
}

/**
 * 无损解包合法闭合的 PoE 富文本标签（支持嵌套 <tag>{...}、<size:N>{...}、<rgb(...)>{...}、
 * <rgba(...)>{...}、<#hex>{...} 及 .csd 中转义后的双/三花括号如 <green>{{{0:+d}}} / <green>{{+10}}）。
 * 未闭合或语法畸形的标签保持原样，供后续残余标记检测捕获 raw_markup_leaked。
 */
export function unwrapPoeRichTextMarkup(value, { allowDoubleBraces = false } = {}) {
  const str = String(value || '')
  if (!str || !str.includes('<') || !str.includes('{')) return str

  const unwrapRecursive = (input, depth) => {
    if (depth >= 12 || !input.includes('<') || !input.includes('{')) return input
    let out = ''
    let i = 0
    while (i < input.length) {
      if (input[i] === '<') {
        const gtIdx = input.indexOf('>', i + 1)
        if (gtIdx > i + 1 && gtIdx + 1 < input.length && input[gtIdx + 1] === '{') {
          const tagInner = input.slice(i + 1, gtIdx).trim()
          if (VALID_POE_RICH_TAG_NAME_RE.test(tagInner)) {
            const openBraceIdx = gtIdx + 1
            const closeBraceIdx = findMatchingCloseBrace(input, openBraceIdx)
            if (closeBraceIdx > openBraceIdx) {
              let inner = input.slice(openBraceIdx + 1, closeBraceIdx)
              if (allowDoubleBraces && hasSingleOuterBracePair(inner) && !SINGLE_PLACEHOLDER_RE.test(inner)) {
                inner = inner.slice(1, -1)
              }
              out += unwrapRecursive(inner, depth + 1)
              i = closeBraceIdx + 1
              continue
            }
          }
        }
      }
      out += input[i]
      i += 1
    }
    return out
  }

  return unwrapRecursive(str, 0)
}

function hasLeakedMarkup(value) {
  return LEAKED_MARKUP_RE.test(String(value || ''))
}

export function renderCsdTemplateToText(template) {
  let text = String(template || '')
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
  let prev
  do {
    prev = text
    text = text.replace(/\[[^\[\]|]+\|([^\[\]]*)\]/g, '$1')
  } while (text !== prev)
  text = text
    .replace(/\{\d+:\+[^}]*\}/g, '+10')
    .replace(/\{\d+(?::[^}]+)?\}/g, '10')
  return unwrapPoeRichTextMarkup(text, { allowDoubleBraces: true }).trim()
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
  return stripDetailedNumericAnnotation(
    singleLine
      .replace(/^[▲▽]\s*/, '')
      .replace(/(?:\s*(?:\[[^\]]*\]|\([^()\]]*★[^()\]]*\)))+\s*$/g, '')
  )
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

function matchesCatalogOrMechanic(cleanedLine, file, catalog, resolveStatFn, mechanicPatterns, catalogMatchCache = null) {
  const candidates = [cleanedLine]
  if (cleanedLine.includes('+10')) candidates.push(cleanedLine.replace(/\+10/g, '10'))
  if (/(?<!\+)10%/.test(cleanedLine)) candidates.push(cleanedLine.replace(/(?<!\+)10%/g, '+10%'))

  if (mechanicPatterns) {
    for (const cand of candidates) {
      const norm = normalizeForMechanicPattern(cand)
      if (mechanicPatterns.exact.has(norm)) return true
      const compact = cand.replace(/\s+/g, '').toLowerCase()
      if (mechanicPatterns.keywords.some(kw => compact.includes(kw))) return true
    }
  }

  if (catalog) {
    for (const cand of candidates) {
      if (catalogMatchCache && catalogMatchCache.has(cand)) {
        if (catalogMatchCache.get(cand)) return true
        continue
      }
      let matched = false
      for (const statType of CATALOG_VERIFY_STAT_TYPES) {
        try {
          const res = resolveStatFn(catalog, cand, statType)
          if (res?.match || (Array.isArray(res?.candidates) && res.candidates.length > 0)) {
            matched = true
            break
          }
          // resolveCatalogStat 明确返回 not-found 表示目录索引中无任何词缀文案命中，其余 statType 无需重复跨 VM 探测。
          if (res?.reason === 'not-found') {
            break
          }
        } catch { /* ignore individual match error */ }
      }
      if (catalogMatchCache) catalogMatchCache.set(cand, matched)
      if (matched) return true
    }
  }
  return false
}

/**
 * 判断一条 .csd 抽样词缀是否属于交易目录或机制目录覆盖的可校验基线：
 * 若同一 description 块的官方英文原文 en 本身既不在交易目录也不在机制目录内
 * （如 stat_descriptions.csd 中的宝箱/伊恩哈尔/怪物等非装备词缀），
 * 则不将其视为正文改写错配，避免对原版非交易目录词缀误报 csd_text_rewritten。
 */
function isVerifiableInCatalogOrMechanic({ en, file, statIds, catalog, resolveStatFn, mechanicPatterns, catalogMatchCache = null }) {
  const renderedEn = en ? renderCsdTemplateToText(en).replace(/#/g, '10').trim() : ''
  if (/[A-Za-z]{2,}/.test(renderedEn)) {
    return matchesCatalogOrMechanic(renderedEn, file, catalog, resolveStatFn, mechanicPatterns, catalogMatchCache)
  }
  if (
    file === 'stat_descriptions.csd'
    && Array.isArray(statIds)
    && statIds.length > 0
    && statIds.every(id => NON_EQUIPMENT_STAT_ID_RE.test(String(id || '')))
  ) {
    return false
  }
  return true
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
      .slice(0, 10),
    graphicsMods: (samples.graphicsMods || [])
      .map(item => `${item.kind}|${item.target}|${item.detail}`)
      .sort()
      .slice(0, 10)
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

export function deriveAffectedModules(issueFlags = [], graphicsMods = []) {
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
    if (flag === 'camera_zoom_mod') {
      modules.add('玩法洗词')
    }
    if (flag === 'env_light_or_fog_mod' || flag === 'clay_texture_mode') {
      modules.add('玩法洗词')
      modules.add('战斗辅助')
      modules.add('存取')
    }
  }
  if (
    issueFlags.includes('shader_or_effect_mod')
    && Array.isArray(graphicsMods)
    && graphicsMods.some(mod => mod?.kind === 'minimap_shader')
  ) {
    modules.add('玩法洗词')
  }
  return [...modules]
}

function splitIssueLabels(issueFlags = [], graphicsMods = []) {
  const affixLabels = []
  const graphicsLabels = []
  const modKinds = new Set((Array.isArray(graphicsMods) ? graphicsMods : []).map(m => m?.kind))

  if (issueFlags.includes('green_color_mask')) affixLabels.push('绿色改色')
  else if (issueFlags.includes('non_blue_color')) affixLabels.push('词缀改色')
  if (issueFlags.includes('font_size_tag')) affixLabels.push('字号修改')
  if (issueFlags.includes('unsupported_header')) affixLabels.push('词缀头格式修改')
  if (issueFlags.includes('unstripped_decoration')) affixLabels.push('词缀装饰符')
  if (issueFlags.includes('csd_text_rewritten')) affixLabels.push('词缀正文改写')
  if (issueFlags.includes('base_name_rewritten')) affixLabels.push('底材名称改写')
  if (issueFlags.includes('raw_markup_leaked')) affixLabels.push('标记语法残留')

  if (issueFlags.includes('clay_texture_mode')) graphicsLabels.push('泥人纹理模式')
  if (issueFlags.includes('env_light_or_fog_mod')) graphicsLabels.push('去黑暗环境光')
  if (issueFlags.includes('camera_zoom_mod')) graphicsLabels.push('视距调整')
  if (issueFlags.includes('shader_or_effect_mod')) {
    if (modKinds.has('minimap_shader')) {
      graphicsLabels.push('小地图着色器修改')
    }
    if (modKinds.has('bloom_shader') || modKinds.has('effect_smoother')) {
      if (!modKinds.has('minimap_shader')) {
        graphicsLabels.push('画面特效精简')
      }
    }
    if (!modKinds.has('minimap_shader') && !modKinds.has('bloom_shader') && !modKinds.has('effect_smoother')) {
      graphicsLabels.push('着色器修改')
    }
  }

  return { affixLabels, graphicsLabels }
}

export function describeIssueFlags(issueFlags = [], graphicsMods = []) {
  const { affixLabels, graphicsLabels } = splitIssueLabels(issueFlags, graphicsMods)
  return [...affixLabels, ...graphicsLabels]
}

function formatObjectiveAttentionText(issueFlags, graphicsMods, affectedModules) {
  const { affixLabels, graphicsLabels } = splitIssueLabels(issueFlags, graphicsMods)
  const parts = []
  if (affixLabels.length > 0) {
    parts.push(`未适配词缀修改（${affixLabels.slice(0, 3).join('、')}）`)
  }
  if (graphicsLabels.length > 0) {
    parts.push(`画面修改（${graphicsLabels.slice(0, 3).join('、')}）`)
  }
  const detectedPhrase = parts.length > 0 ? parts.join('与') : '客户端修改'
  const impactPhrase = affectedModules.length > 0
    ? `可能影响${affectedModules.join('、')}的识别或匹配效果。`
    : '可能影响部分功能的界面识别或匹配效果。'
  return `检测到${detectedPhrase}，${impactPhrase}`
}

function collectGraphicsFindings(rawGraphicsMods, iniGraphicsMod) {
  const combined = []
  if (Array.isArray(rawGraphicsMods)) combined.push(...rawGraphicsMods)
  if (iniGraphicsMod && typeof iniGraphicsMod === 'object') combined.push(iniGraphicsMod)

  const graphicsMods = []
  const seen = new Set()
  const flags = new Set()
  let hasAttentionGraphics = false
  let hasHarmlessSmoother = false
  let hasBundleGraphics = false
  let hasConfigGraphics = false

  for (const item of combined) {
    const kind = String(item?.kind || '').trim()
    const target = trunc(String(item?.target || '').trim(), 80)
    const detail = trunc(String(item?.detail || '').trim(), 160)
    if (!ALLOWED_GRAPHICS_KIND_SET.has(kind) || !target || !detail) continue
    const dedupKey = `${kind}|${target}|${detail}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    if (graphicsMods.length < 10) {
      graphicsMods.push({ kind, target, detail })
    }

    if (kind === 'clay_ini') {
      flags.add('clay_texture_mode')
      hasAttentionGraphics = true
      hasConfigGraphics = true
    } else if (kind === 'camera_zoom') {
      flags.add('camera_zoom_mod')
      hasAttentionGraphics = true
      hasBundleGraphics = true
    } else if (kind === 'env_lighting' || kind === 'postprocess_shader') {
      flags.add('env_light_or_fog_mod')
      hasAttentionGraphics = true
      hasBundleGraphics = true
    } else if (kind === 'minimap_shader') {
      flags.add('shader_or_effect_mod')
      hasAttentionGraphics = true
      hasBundleGraphics = true
    } else if (kind === 'bloom_shader' || kind === 'effect_smoother') {
      flags.add('shader_or_effect_mod')
      hasHarmlessSmoother = true
      hasBundleGraphics = true
    }
  }

  return {
    graphicsMods,
    flags,
    hasAttentionGraphics,
    hasHarmlessSmoother,
    hasBundleGraphics,
    hasConfigGraphics
  }
}

function createPatchInspectionEvaluator(raw, {
  serverMode = 'cn',
  catalog = null,
  mapMechanicCatalog = null,
  localizationState = null,
  analysisRules = null,
  decorationRules = null,
  iniGraphicsMod = null
} = {}) {
  const effectiveServer = serverMode === 'international' ? 'international' : 'cn'
  const parseFn = typeof analysisRules?.call === 'function'
    ? (text) => analysisRules.call('parseItemInfo', text)
    : parseItemInfo
  const resolveStatFn = typeof analysisRules?.call === 'function'
    ? (cat, text, type) => analysisRules.call('resolveCatalogStat', cat, text, type)
    : resolveCatalogStat
  const stripNameDecorationsFn = typeof analysisRules?.call === 'function'
    ? (value, options) => {
        try {
          return analysisRules.call('stripItemNameDecorations', value, options)
        } catch {
          return stripItemNameDecorations(value, options)
        }
      }
    : stripItemNameDecorations

  const managed = raw?.managed || {}
  const rawColorTags = Array.isArray(raw?.colorTags) ? raw.colorTags : []
  const rawHeaders = Array.isArray(raw?.headerSamples) ? raw.headerSamples : []
  const rawCsdSuspicious = Array.isArray(raw?.csdSuspicious) ? raw.csdSuspicious : []
  const rawCsdSamples = Array.isArray(raw?.csdSamples) ? raw.csdSamples : []
  const rawBaseItems = Array.isArray(raw?.baseItemSamples) ? raw.baseItemSamples : []
  const rawGraphicsMods = Array.isArray(raw?.graphicsMods) ? raw.graphicsMods : []
  const csdSummary = raw?.csdSummary || {}

  const graphics = collectGraphicsFindings(rawGraphicsMods, iniGraphicsMod)

  // 第一关：国际服助手自有受管汉化白名单（仅免除词缀误报，仍独立评估画面修改）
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

  const issueFlags = new Set()
  const samples = {
    colorTags: [],
    headers: [],
    csdMismatches: [],
    baseItems: [],
    runtimeUnknowns: [],
    graphicsMods: graphics.graphicsMods
  }
  let hasCompatibleTextPatch = false
  let hasAffixIssue = false

  const seenCsdKeys = new Set()
  const addCsdMismatch = (entry) => {
    const key = `${entry.file}|${(entry.statIds || []).join(',')}|${entry.cnCleaned}`
    if (seenCsdKeys.has(key) || samples.csdMismatches.length >= 20) return
    seenCsdKeys.add(key)
    samples.csdMismatches.push(entry)
  }

  const canVerifyCatalogText = effectiveServer === 'cn' && Boolean(catalog || mapMechanicCatalog)
  const mechanicPatterns = (!isOwnManagedLocalization && canVerifyCatalogText && rawCsdSamples.length > 0)
    ? buildMechanicPatternSet(mapMechanicCatalog)
    : null
  const catalogMatchCache = new Map()
  let checkedCount = 0
  const rewriteMismatches = []

  const catalogBaseNames = (!isOwnManagedLocalization && effectiveServer === 'cn' && catalog)
    ? buildCatalogBaseNameSet(catalog)
    : null
  let baseRewriteCount = 0
  const baseRewriteCandidates = []

  const processColorTags = () => {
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
  }

  const processHeader = (header) => {
    const id = trunc(String(header?.id || '').trim(), 80)
    const en = trunc(String(header?.en || '').trim(), 160)
    const cn = trunc(String(header?.cn || '').trim(), 160)
    if (!id || !cn) return

    const unwrappedCn = unwrapPoeRichTextMarkup(cn, { allowDoubleBraces: true }).trim()

    if (hasLeakedMarkup(unwrappedCn)) {
      issueFlags.add('raw_markup_leaked')
      issueFlags.add('unsupported_header')
      if (samples.headers.length < 10) samples.headers.push({ id, en, cn })
      return
    }

    if (!PRIMARY_HEADER_IDS.has(id)) return

    const syntheticItem = buildSyntheticHeaderItem(id, unwrappedCn)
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
    } else if (
      (/[▲▽★☆✿◆]|词缀/.test(unwrappedCn) && id === 'ModDescriptionLinePrefix')
      || (unwrappedCn !== cn && RAW_MARKUP_RE.test(cn))
    ) {
      hasCompatibleTextPatch = true
    }
  }

  const processCsdSuspicious = (susp) => {
    const file = sanitizeFileName(susp?.file)
    const statIds = Array.isArray(susp?.statIds) ? susp.statIds.slice(0, 6).map(s => trunc(s, 96)) : []
    const en = trunc(String(susp?.en || ''), 240)
    const cnRaw = trunc(String(susp?.cn || ''), 240)
    const extraNewline = Boolean(susp?.extraNewline)
    if (!cnRaw) return

    const renderedCn = renderCsdTemplateToText(cnRaw)
    const firstLine = renderedCn.split('\n')[0] || ''
    const cnCleaned = trunc(cleanLineViaParser(firstLine, parseFn), 240)

    if (hasLeakedMarkup(renderedCn)) {
      issueFlags.add('raw_markup_leaked')
      addCsdMismatch({ file, statIds, en, cnRaw, cnCleaned })
    }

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

  const processCsdSample = (sample) => {
    const file = sanitizeFileName(sample?.file)
    if (file === 'chest_stat_descriptions.csd' && !mapMechanicCatalog) return
    const statIds = Array.isArray(sample?.statIds) ? sample.statIds.slice(0, 6).map(s => trunc(s, 96)) : []
    const en = trunc(String(sample?.en || ''), 240)
    const cnRaw = trunc(String(sample?.cn || ''), 240)
    if (!cnRaw) return
    if (cnRaw.includes('\\n') || /\{[2-9]/.test(cnRaw)) return

    const renderedCn = renderCsdTemplateToText(cnRaw)
    const cnCleaned = trunc(cleanLineViaParser(renderedCn, parseFn), 240)
    if (!cnCleaned || !/[\u4e00-\u9fff]/.test(cnCleaned)) return

    if (hasLeakedMarkup(renderedCn)) {
      issueFlags.add('raw_markup_leaked')
      addCsdMismatch({ file, statIds, en, cnRaw, cnCleaned })
      return
    }

    const matched = matchesCatalogOrMechanic(cnCleaned, file, catalog, resolveStatFn, mechanicPatterns, catalogMatchCache)
    if (matched) {
      checkedCount += 1
      return
    }

    if (!isVerifiableInCatalogOrMechanic({ en, file, statIds, catalog, resolveStatFn, mechanicPatterns, catalogMatchCache })) {
      return
    }

    checkedCount += 1
    rewriteMismatches.push({ file, statIds, en, cnRaw, cnCleaned })
  }

  const finalizeCsdSamples = () => {
    const mismatchRatio = checkedCount > 0 ? rewriteMismatches.length / checkedCount : 0
    if (rewriteMismatches.length >= 5 && mismatchRatio >= 0.35) {
      issueFlags.add('csd_text_rewritten')
      for (const item of rewriteMismatches) {
        addCsdMismatch(item)
      }
    }
  }

  const processBaseItem = (base) => {
    const itemId = trunc(String(base?.itemId || '').trim(), 120)
    const en = trunc(String(base?.en || '').trim(), 120)
    const cnRaw = trunc(String(base?.cn || '').trim(), 120)
    const kind = String(base?.kind || 'equipment')
    if (!itemId || !cnRaw) return

    if (RAW_MARKUP_RE.test(cnRaw)) {
      issueFlags.add('raw_markup_leaked')
      issueFlags.add('base_name_rewritten')
      if (samples.baseItems.length < 15) {
        samples.baseItems.push({ itemId, en, cnRaw, cnCleaned: cnRaw })
      }
      return
    }

    const cnCleaned = trunc(stripNameDecorationsFn(cnRaw, {
      stripFullwidthBrackets: kind === 'currency',
      rules: decorationRules || null
    }), 120)

    const stillDecorated = BASE_NAME_UNSTRIPPED_RE.test(cnCleaned) && !BASE_NAME_UNSTRIPPED_RE.test(en)
    if (stillDecorated) {
      issueFlags.add('base_name_rewritten')
      if (samples.baseItems.length < 15) {
        samples.baseItems.push({ itemId, en, cnRaw, cnCleaned })
      }
      return
    }

    if (cnCleaned !== cnRaw) {
      hasCompatibleTextPatch = true
    }

    if (catalogBaseNames && catalogBaseNames.size > 0 && (kind === 'currency' || kind === 'equipment')) {
      if (!catalogBaseNames.has(cnCleaned)) {
        baseRewriteCount += 1
        baseRewriteCandidates.push({ itemId, en, cnRaw, cnCleaned })
      }
    }
  }

  const finalize = () => {
    if (!isOwnManagedLocalization) {
      if (canVerifyCatalogText && rawCsdSamples.length > 0) {
        finalizeCsdSamples()
      }
      if (baseRewriteCount >= 3) {
        issueFlags.add('base_name_rewritten')
        for (const item of baseRewriteCandidates) {
          if (samples.baseItems.length < 15) samples.baseItems.push(item)
        }
      }
      hasAffixIssue = [...issueFlags].some(flag => AFFIX_ISSUE_FLAG_SET.has(flag))
    }

    // 合并画面修改标志
    for (const flag of graphics.flags) {
      issueFlags.add(flag)
    }

    const orderedFlags = ALLOWED_ISSUE_FLAGS.filter(flag => issueFlags.has(flag))
    const needsAttention = hasAffixIssue || graphics.hasAttentionGraphics
    const defaultClientKind = isOwnManagedLocalization ? 'steam' : 'unknown'
    const clientKind = raw?.clientKind || defaultClientKind
    const gameVersion = String(raw?.gameVersion || '').slice(0, 32)
    const detectionSource = !hasAffixIssue && !graphics.hasBundleGraphics && graphics.hasConfigGraphics
      ? 'static_config'
      : 'static_bundle'

    // 无任何告警级修改：区分纯原版、自有汉化、兼容文本补丁、以及仅无害画面特效精简
    if (!needsAttention) {
      if (graphics.hasHarmlessSmoother) {
        const smootherText = isOwnManagedLocalization
          ? '已检测到流放助手内置汉化，同时检测到画面特效精简修改'
          : '已检测到画面特效精简修改'
        return {
          status: 'ready',
          compatibility: 'graphics_smoother_only',
          source: detectionSource,
          serverMode: effectiveServer,
          clientKind,
          gameVersion,
          issueFlags: orderedFlags,
          affectedModules: [],
          issueLabels: describeIssueFlags(orderedFlags, samples.graphicsMods),
          patchSignatureHash: '',
          text: smootherText,
          samples
        }
      }

      if (isOwnManagedLocalization) {
        return {
          status: 'ready',
          compatibility: 'official_localization',
          source: 'static_bundle',
          serverMode: effectiveServer,
          clientKind,
          gameVersion,
          issueFlags: [],
          affectedModules: [],
          issueLabels: [],
          patchSignatureHash: '',
          text: '已检测到流放助手内置汉化（受支持）',
          samples
        }
      }

      return {
        status: 'ready',
        compatibility: hasCompatibleTextPatch ? 'compatible_patch' : 'vanilla',
        source: 'static_bundle',
        serverMode: effectiveServer,
        clientKind,
        gameVersion,
        issueFlags: [],
        affectedModules: [],
        issueLabels: [],
        patchSignatureHash: '',
        text: hasCompatibleTextPatch
          ? '检测到已兼容的纯文本词缀修改'
          : '未检测到影响识别的词缀或画面修改',
        samples
      }
    }

    const affectedModules = deriveAffectedModules(orderedFlags, samples.graphicsMods)
    const issueLabels = describeIssueFlags(orderedFlags, samples.graphicsMods)
    const patchSignatureHash = computePatchSignatureHash({ issueFlags: orderedFlags, samples })
    const text = formatObjectiveAttentionText(orderedFlags, samples.graphicsMods, affectedModules)

    return {
      status: 'attention',
      compatibility: 'unsupported_patch',
      source: detectionSource,
      serverMode: effectiveServer,
      clientKind,
      gameVersion,
      issueFlags: orderedFlags,
      affectedModules,
      issueLabels,
      patchSignatureHash,
      text,
      samples
    }
  }

  return {
    isOwnManagedLocalization,
    canVerifyCatalogText,
    rawHeaders,
    rawCsdSuspicious,
    rawCsdSamples,
    rawBaseItems,
    processColorTags,
    processHeader,
    processCsdSuspicious,
    processCsdSample,
    processBaseItem,
    finalize
  }
}

/**
 * 综合评估 inspect-patches 原始输出与 INI 画面配置，返回统一判定结果与严格对齐契约 v1.1 的脱敏样本。
 */
export function evaluatePatchInspection(raw, options = {}) {
  const evaluator = createPatchInspectionEvaluator(raw, options)
  if (!evaluator.isOwnManagedLocalization) {
    evaluator.processColorTags()
    for (const header of evaluator.rawHeaders) evaluator.processHeader(header)
    for (const susp of evaluator.rawCsdSuspicious) evaluator.processCsdSuspicious(susp)
    if (evaluator.canVerifyCatalogText && evaluator.rawCsdSamples.length > 0) {
      for (const sample of evaluator.rawCsdSamples) evaluator.processCsdSample(sample)
    }
    for (const base of evaluator.rawBaseItems) evaluator.processBaseItem(base)
  }
  return evaluator.finalize()
}

/**
 * 异步时间片版补丁评估：按 yieldBudgetMs 协作让出主进程事件循环，避免后台包体检测阶段触发 MAIN_LOOP_STALL。
 */
export async function evaluatePatchInspectionAsync(raw, options = {}) {
  const evaluator = createPatchInspectionEvaluator(raw, options)
  const yieldBudgetMs = Number.isFinite(Number(options?.yieldBudgetMs)) && Number(options.yieldBudgetMs) > 0
    ? Number(options.yieldBudgetMs)
    : 12
  const yieldNextTick = typeof options?.yieldFn === 'function'
    ? options.yieldFn
    : () => new Promise((resolve) => setImmediate(resolve))

  let sliceStartedAt = Date.now()
  const maybeYield = async () => {
    if (Date.now() - sliceStartedAt >= yieldBudgetMs) {
      await yieldNextTick()
      sliceStartedAt = Date.now()
    }
  }

  if (!evaluator.isOwnManagedLocalization) {
    evaluator.processColorTags()
    for (const header of evaluator.rawHeaders) {
      evaluator.processHeader(header)
      await maybeYield()
    }
    for (const susp of evaluator.rawCsdSuspicious) {
      evaluator.processCsdSuspicious(susp)
      await maybeYield()
    }
    if (evaluator.canVerifyCatalogText && evaluator.rawCsdSamples.length > 0) {
      for (const sample of evaluator.rawCsdSamples) {
        evaluator.processCsdSample(sample)
        await maybeYield()
      }
    }
    for (const base of evaluator.rawBaseItems) {
      evaluator.processBaseItem(base)
      await maybeYield()
    }
  }
  return evaluator.finalize()
}
