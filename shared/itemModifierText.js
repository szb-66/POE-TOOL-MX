// 保留无法确认来源的详细词缀块边界，禁止其正文降级为显式词缀。
export const UNRESOLVED_MODIFIER_HEADER = '{ Unresolved Modifier }'

// This clipboard display annotation is not part of a trade stat condition.
const FIXED_VALUE_ANNOTATION_LABELS = Object.freeze([
  '数值不可调整',
  '數值不可調整',
  '数值不可估量',
  '數值不可估量',
  '無法使用的值',
  '无法使用的值',
  'Unscalable Value'
])

const FIXED_VALUE_LABEL_SET = new Set(FIXED_VALUE_ANNOTATION_LABELS.map(label => label.toLowerCase()))
const ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g
const FIXED_VALUE_LEADING_DASH_RE = /^[ \t\u00a0\u3000]*[—–―-][ \t\u00a0\u3000]*(.+?)[ \t\u00a0\u3000]*$/u

const escapeRegex = value => String(value).replace(ESCAPE_REGEX_RE, '\\$&')

function buildFixedValueAnnotationRegex(labels) {
  const sorted = [...labels].sort((a, b) => b.length - a.length)
  return new RegExp(
    `(?:[ \\t\\u00a0\\u3000]*[—–―][ \\t\\u00a0\\u3000]*|[ \\t\\u00a0\\u3000]+-[ \\t\\u00a0\\u3000]+)(?:${sorted.map(escapeRegex).join('|')})[ \\t\\u00a0\\u3000\\r]*$`,
    'iu'
  )
}

const DEFAULT_FIXED_VALUE_ANNOTATION_RE = buildFixedValueAnnotationRegex(FIXED_VALUE_ANNOTATION_LABELS)

function stripWithPattern(value, pattern) {
  return String(value || '').split('\n').map(line => {
    const body = line.replace(pattern, '')
    return body.trim() ? body : line
  }).join('\n')
}

export function extractFixedValueAnnotationLabel(visibleAnnotation) {
  const text = String(visibleAnnotation || '').trim()
  if (!text || text.includes('\n') || text.includes('\r')) return ''
  const match = text.match(FIXED_VALUE_LEADING_DASH_RE)
  const label = match?.[1]?.trim() || ''
  if (!label || label.length > 64 || /[{}<>]/.test(label)) return ''
  return label
}

export function createFixedValueAnnotationStripper(extraLabels = []) {
  const merged = [...FIXED_VALUE_ANNOTATION_LABELS]
  const seen = new Set(FIXED_VALUE_LABEL_SET)
  let hasExtra = false
  for (const raw of Array.isArray(extraLabels) ? extraLabels : []) {
    const label = String(raw || '').trim()
    if (!label || label.length > 64 || /[\r\n{}<>]/.test(label)) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(label)
    hasExtra = true
  }
  if (!hasExtra) return stripFixedValueAnnotation
  const pattern = buildFixedValueAnnotationRegex(merged)
  return value => stripWithPattern(value, pattern)
}

export function stripFixedValueAnnotation(value) {
  return stripWithPattern(value, DEFAULT_FIXED_VALUE_ANNOTATION_RE)
}

// Ctrl+Alt+C 详细词缀会在数值后紧跟括号标注基础区间 (min-max) 或固定值被品质/附魔缩放前的原值 (base)，
// 例如 18(15-20)%、24(20)%、784(700)%。仅剥离紧贴数值右侧的括号标注，避免误伤正文中独立的括号数字。
export const DETAILED_NUMERIC_ANNOTATION_RE = /([+-]?\d+(?:\.\d+)?)[（(][+-]?\d+(?:\.\d+)?(?:\s*[-–—]\s*[+-]?\d+(?:\.\d+)?)?[）)]/g

export function stripDetailedNumericAnnotation(value) {
  return String(value || '').replace(DETAILED_NUMERIC_ANNOTATION_RE, '$1')
}
