/**
 * Purpose: 清洗词缀补丁/汉化补丁在物品名（尤其是通货名）首尾注入的装饰符号与标注标签。
 * Inputs: value (string) - 原始物品名称行；options.stripFullwidthBrackets (boolean) - 是否同时剥离首尾全角方括号标签（仅用于通货等官方名不含【】的类别）；options.rules (object) - 可选声明式清洗规则配置。
 * Outputs: 清洗后的纯净物品名称；若整行全为装饰符号导致清洗为空，则保留原 trim 后文本。
 * Edge cases: 保留官方合法名称中的普通括号（如“裂隙碎片(夏乌拉)”）以及非通货传奇的“【仿品】”“【双眼】”等；支持 PUA 私有区自造图标与受控字面量前后缀剥离且不构造动态正则。
 */

const ZERO_WIDTH_RE = /[\u200b-\u200d\ufeff]/gu
const POE_RICH_TEXT_TAG_RE = /<[A-Za-z][A-Za-z0-9_:-]{0,31}>\{([^{}]*)\}/gu
const SQUARE_TAG_RE = /\[[^\[\]]*\]/gu
const LEADING_PAREN_RE = /^[（(]([^（）()]*)[）)]\s*/u
const TRAILING_PAREN_RE = /[（(]([^（）()]*)[）)]$/u
const LEADING_FULLWIDTH_TAG_RE = /^【[^【】]*】\s*/u
const TRAILING_FULLWIDTH_TAG_RE = /【[^【】]*】$/u
const TRAILING_DELIMITED_PRICE_RE = /(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)(?:[¥￥$]\s*(?!\s)\d+(?:\.\d+)?(?:\s*(?!\s)[-~～]\s*(?!\s)(?:[¥￥$]\s*(?!\s))?\d+(?:\.\d+)?)?(?:\s*(?!\s)(?:元|块|塊|rmb|r))?|\d+(?:\.\d+)?[kKwW万萬]?(?:(?:\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))?\s*(?!\s)[-~～]\s*(?!\s)\d+(?:\.\d+)?[kKwW万萬]?)?\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))(?:\s*(?!\s)[/／]\s*(?!\s)(?:个|個|颗|顆|组|組|张|張|把|件|瓶|枚|each|stack|ea))?$/iu
const LEADING_PRICE_PAREN_RE = /^[（(]\s*(?!\s)(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?|(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?)?(?:[¥￥$]\s*(?!\s)\d+(?:\.\d+)?(?:\s*(?!\s)[-~～]\s*(?!\s)(?:[¥￥$]\s*(?!\s))?\d+(?:\.\d+)?)?(?:\s*(?!\s)(?:元|块|塊|rmb|r))?|\d+(?:\.\d+)?[kKwW万萬]?(?:(?:\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))?\s*(?!\s)[-~～]\s*(?!\s)\d+(?:\.\d+)?[kKwW万萬]?)?\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))(?:\s*(?!\s)[/／]\s*(?!\s)(?:个|個|颗|顆|组|組|张|張|把|件|瓶|枚|each|stack|ea))?\s*(?!\s)[）)]\s*/iu
const TRAILING_PRICE_PAREN_RE = /[（(]\s*(?!\s)(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?|(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?)?(?:[¥￥$]\s*(?!\s)\d+(?:\.\d+)?(?:\s*(?!\s)[-~～]\s*(?!\s)(?:[¥￥$]\s*(?!\s))?\d+(?:\.\d+)?)?(?:\s*(?!\s)(?:元|块|塊|rmb|r))?|\d+(?:\.\d+)?[kKwW万萬]?(?:(?:\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))?\s*(?!\s)[-~～]\s*(?!\s)\d+(?:\.\d+)?[kKwW万萬]?)?\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))(?:\s*(?!\s)[/／]\s*(?!\s)(?:个|個|颗|顆|组|組|张|張|把|件|瓶|枚|each|stack|ea))?\s*(?!\s)[）)]$/iu
const LEADING_SINGLE_CORNER_RE = /^「([^「」]*)」\s*/u
const TRAILING_SINGLE_CORNER_RE = /「([^「」]*)」$/u
const LEADING_DOUBLE_CORNER_RE = /^『([^『』]*)』\s*/u
const TRAILING_DOUBLE_CORNER_RE = /『([^『』]*)』$/u
const PRICE_ANNOTATION_CONTENT_RE = /^(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s)(?:(?:约|約)\s*(?!\s))?|(?:约|約)\s*(?!\s)(?:(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])\s*(?!\s))?)?(?:[¥￥$]\s*(?!\s)\d+(?:\.\d+)?(?:\s*(?!\s)[-~～]\s*(?!\s)(?:[¥￥$]\s*(?!\s))?\d+(?:\.\d+)?)?(?:\s*(?!\s)(?:元|块|塊|rmb|r))?|\d+(?:\.\d+)?[kKwW万萬]?(?:(?:\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))?\s*(?!\s)[-~～]\s*(?!\s)\d+(?:\.\d+)?[kKwW万萬]?)?\s*(?!\s)(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊))(?:\s*(?!\s)[/／]\s*(?!\s)(?:个|個|颗|顆|组|組|张|張|把|件|瓶|枚|each|stack|ea))?$/iu
const SYMBOL_CHAR_RE = /^\p{S}$/u
const PUA_CHAR_RE = /^\p{Co}$/u
const SPACE_CHAR_RE = /^\s$/u

const MAX_EXTRA_CHARS_LEN = 128
const MAX_EDGE_CHARS_LEN = 64
const MAX_LITERALS_COUNT = 64
const MAX_LITERAL_LEN = 64

export const DEFAULT_ITEM_NAME_DECORATION_RULES = Object.freeze({
  extraDecorationChars: '*※•·‧・',
  edgeVariationChars: '\ufe0e\ufe0f',
  stripSquareTags: true,
  stripDecoratedParens: true,
  stripFullwidthBracketsForCurrency: true,
  stripPrivateUseArea: true,
  stripPriceAnnotations: true,
  extraLeadingLiterals: Object.freeze([]),
  extraTrailingLiterals: Object.freeze([])
})

function sanitizeLiterals(raw) {
  if (!Array.isArray(raw)) return []
  const result = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.replace(ZERO_WIDTH_RE, '').slice(0, MAX_LITERAL_LEN)
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= MAX_LITERALS_COUNT) break
  }
  return result
}

export function normalizeItemNameDecorationRules(rawRules = null) {
  if (!rawRules || typeof rawRules !== 'object') {
    return {
      ...DEFAULT_ITEM_NAME_DECORATION_RULES,
      extraLeadingLiterals: [...DEFAULT_ITEM_NAME_DECORATION_RULES.extraLeadingLiterals],
      extraTrailingLiterals: [...DEFAULT_ITEM_NAME_DECORATION_RULES.extraTrailingLiterals]
    }
  }
  return {
    extraDecorationChars: typeof rawRules.extraDecorationChars === 'string'
      ? rawRules.extraDecorationChars.slice(0, MAX_EXTRA_CHARS_LEN)
      : DEFAULT_ITEM_NAME_DECORATION_RULES.extraDecorationChars,
    edgeVariationChars: typeof rawRules.edgeVariationChars === 'string'
      ? rawRules.edgeVariationChars.slice(0, MAX_EDGE_CHARS_LEN)
      : DEFAULT_ITEM_NAME_DECORATION_RULES.edgeVariationChars,
    stripSquareTags: typeof rawRules.stripSquareTags === 'boolean'
      ? rawRules.stripSquareTags
      : DEFAULT_ITEM_NAME_DECORATION_RULES.stripSquareTags,
    stripDecoratedParens: typeof rawRules.stripDecoratedParens === 'boolean'
      ? rawRules.stripDecoratedParens
      : DEFAULT_ITEM_NAME_DECORATION_RULES.stripDecoratedParens,
    stripFullwidthBracketsForCurrency: typeof rawRules.stripFullwidthBracketsForCurrency === 'boolean'
      ? rawRules.stripFullwidthBracketsForCurrency
      : DEFAULT_ITEM_NAME_DECORATION_RULES.stripFullwidthBracketsForCurrency,
    stripPrivateUseArea: typeof rawRules.stripPrivateUseArea === 'boolean'
      ? rawRules.stripPrivateUseArea
      : DEFAULT_ITEM_NAME_DECORATION_RULES.stripPrivateUseArea,
    stripPriceAnnotations: typeof rawRules.stripPriceAnnotations === 'boolean'
      ? rawRules.stripPriceAnnotations
      : DEFAULT_ITEM_NAME_DECORATION_RULES.stripPriceAnnotations,
    extraLeadingLiterals: sanitizeLiterals(rawRules.extraLeadingLiterals),
    extraTrailingLiterals: sanitizeLiterals(rawRules.extraTrailingLiterals)
  }
}

function isDecorationSymbol(ch, extraSet, stripPrivateUseArea) {
  if (ch === '<' || ch === '>') return false
  if (extraSet.has(ch)) return true
  if (SYMBOL_CHAR_RE.test(ch)) return true
  if (stripPrivateUseArea && PUA_CHAR_RE.test(ch)) return true
  return false
}

function isEdgeDecoration(ch, extraSet, edgeVariationSet, stripPrivateUseArea) {
  if (SPACE_CHAR_RE.test(ch)) return true
  if (edgeVariationSet.has(ch)) return true
  return isDecorationSymbol(ch, extraSet, stripPrivateUseArea)
}

function hasDecorationSymbol(text, extraSet, stripPrivateUseArea) {
  for (const ch of text) {
    if (isDecorationSymbol(ch, extraSet, stripPrivateUseArea)) return true
  }
  return false
}

function stripPriceCornerBrackets(text) {
  let out = text
  const leadSingle = LEADING_SINGLE_CORNER_RE.exec(out)
  if (leadSingle && PRICE_ANNOTATION_CONTENT_RE.test(leadSingle[1].trim())) {
    out = out.slice(leadSingle[0].length)
  }
  const leadDouble = LEADING_DOUBLE_CORNER_RE.exec(out)
  if (leadDouble && PRICE_ANNOTATION_CONTENT_RE.test(leadDouble[1].trim())) {
    out = out.slice(leadDouble[0].length)
  }
  const trailSingle = TRAILING_SINGLE_CORNER_RE.exec(out)
  if (trailSingle && PRICE_ANNOTATION_CONTENT_RE.test(trailSingle[1].trim())) {
    out = out.slice(0, trailSingle.index).trimEnd()
  }
  const trailDouble = TRAILING_DOUBLE_CORNER_RE.exec(out)
  if (trailDouble && PRICE_ANNOTATION_CONTENT_RE.test(trailDouble[1].trim())) {
    out = out.slice(0, trailDouble.index).trimEnd()
  }
  return out
}

export function unwrapPoeRichTextTags(value) {
  if (typeof value !== 'string' || !value) return ''
  let current = value
  for (let i = 0; i < 8; i += 1) {
    const next = current.replace(POE_RICH_TEXT_TAG_RE, '$1')
    if (next === current) break
    current = next
  }
  return current
}

export function stripItemNameDecorations(value, { stripFullwidthBrackets = false, rules = null } = {}) {
  const original = String(value || '').replace(ZERO_WIDTH_RE, '').trim()
  if (!original) return ''

  const effectiveRules = rules ? normalizeItemNameDecorationRules(rules) : DEFAULT_ITEM_NAME_DECORATION_RULES
  const extraSet = new Set(Array.from(effectiveRules.extraDecorationChars))
  const edgeVariationSet = new Set(Array.from(effectiveRules.edgeVariationChars))
  const stripPua = Boolean(effectiveRules.stripPrivateUseArea)
  const leadingLiterals = effectiveRules.extraLeadingLiterals
  const trailingLiterals = effectiveRules.extraTrailingLiterals
  const allowFullwidthBrackets = Boolean(stripFullwidthBrackets) && Boolean(effectiveRules.stripFullwidthBracketsForCurrency)

  let current = original
  for (let round = 0; round < 8; round += 1) {
    let next = unwrapPoeRichTextTags(current).trim()
    if (effectiveRules.stripSquareTags) {
      next = next.replace(SQUARE_TAG_RE, '').trim()
    }
    if (effectiveRules.stripDecoratedParens) {
      const leadParen = LEADING_PAREN_RE.exec(next)
      if (leadParen && hasDecorationSymbol(leadParen[1], extraSet, stripPua)) {
        next = next.slice(leadParen[0].length)
      }
      const trailParen = TRAILING_PAREN_RE.exec(next)
      if (trailParen && hasDecorationSymbol(trailParen[1], extraSet, stripPua)) {
        next = next.slice(0, trailParen.index).trimEnd()
      }
    }
    if (allowFullwidthBrackets) {
      next = next
        .replace(LEADING_FULLWIDTH_TAG_RE, '')
        .replace(TRAILING_FULLWIDTH_TAG_RE, '')
        .trimEnd()
    }
    if (effectiveRules.stripPriceAnnotations) {
      next = stripPriceCornerBrackets(
        next
          .replace(LEADING_PRICE_PAREN_RE, '')
          .replace(TRAILING_PRICE_PAREN_RE, '')
          .trimEnd()
      )
        .replace(TRAILING_DELIMITED_PRICE_RE, '')
        .trimEnd()
    }
    for (const literal of leadingLiterals) {
      if (literal && next.startsWith(literal)) {
        next = next.slice(literal.length).trimStart()
      }
    }
    for (const literal of trailingLiterals) {
      if (literal && next.endsWith(literal)) {
        next = next.slice(0, next.length - literal.length).trimEnd()
      }
    }

    const chars = Array.from(next)
    let start = 0
    let end = chars.length
    while (start < end && isEdgeDecoration(chars[start], extraSet, edgeVariationSet, stripPua)) {
      start += 1
    }
    while (end > start && isEdgeDecoration(chars[end - 1], extraSet, edgeVariationSet, stripPua)) {
      end -= 1
    }
    next = chars.slice(start, end).join('').trim()
    if (next === current) break
    current = next
  }

  return current || original
}
