const parameters = /\{(\d*)(?::([^}]+))?\}|#/g
const singularize = value => value.replace(/\b([A-Za-z]{2,})s\b/g, '$1')

export function statNumber(value) {
  const text = String(value).replaceAll('（', '(').replaceAll('）', ')')
  const match = text.match(/^([+-]?\d+(?:\.\d+)?)(?:\(([+-]?\d+(?:\.\d+)?)(?:[—–-]([+-]?\d+(?:\.\d+)?))?\))?$/)
  if (!match || !Number.isFinite(Number(match[1]))) return null
  const number = Number(match[1])
  if (match[2] !== undefined) {
    // Detailed tooltips print either the unmodified base tier range `(min-max)`
    // or a single unmodified base value `(base)` for scaled fixed-roll modifiers;
    // mirrored/reflected, catalyzed, enchanted, and legacy rolls can legitimately sit outside it.
    const bounds = match[3] !== undefined ? [Number(match[2]), Number(match[3])] : [Number(match[2])]
    if (!bounds.every(Number.isFinite)) return null
  }
  return number
}

function metadata(entry) {
  if (entry?.kind !== 'stat' || !Array.isArray(entry.stats?.ids) || !Array.isArray(entry.stats?.variants)) return null
  const field = String(entry.field).match(/^variant:(\d+)$/)
  if (!field || !entry.stats.variants[Number(field[1])]) return null
  return { index: Number(field[1]), ...entry.stats }
}

function conditionTokens(condition, count) {
  const tokens = String(condition).trim().split(/\s+/).map(token => token.replace(/^(-?\d+(?:\.\d+)?\|-?\d+(?:\.\d+)?)#$/, '$1'))
  const supported = token => /^(?:#|!?-?\d+(?:\.\d+)?)$/.test(token) || /^(?:#|-?\d+(?:\.\d+)?)\|(?:#|-?\d+(?:\.\d+)?)$/.test(token)
  return tokens.length === count && tokens.every(supported) ? tokens : null
}

function tokenSpecificity(token) {
  if (token === '#') return 0
  if (token.startsWith('!')) return 1
  if (token.includes('|')) {
    const [low, high] = token.split('|')
    return (low === '#' || high === '#') ? 1 : 2
  }
  return 3
}

// PoE .csd files occasionally place a broad fallback variant (e.g. `#` or `1|#`)
// before a narrower constant/opposite-sign variant (e.g. `100` or `#|-1`).
function isBroadFallback(previousTokens, ownTokens) {
  if (!previousTokens || !ownTokens || previousTokens.length !== ownTokens.length) return false
  let strictlyBroader = false
  for (let index = 0; index < previousTokens.length; index++) {
    const prevRank = tokenSpecificity(previousTokens[index])
    const ownRank = tokenSpecificity(ownTokens[index])
    if (prevRank > ownRank) return false
    if (prevRank < ownRank) strictlyBroader = true
  }
  return strictlyBroader
}

function hasMarkupHandler(handlers) {
  return String(handlers || '').split(/\s+/).includes('markup')
}

function sameConditionTokens(left, right) {
  return Boolean(left && right && left.length === right.length && left.every((token, index) => token === right[index]))
}

function handlerTransformSignature(handlers) {
  const tokens = String(handlers || '').split(/\s+/).filter(Boolean)
  const transforms = []
  for (let index = 0; index < tokens.length; index++) {
    const handler = tokens[index]
    if (handler === 'reminderstring' || handler === 'canonical_stat') {
      if (++index >= tokens.length) return null
      continue
    }
    if (['canonical_line', 'markup'].includes(handler)) continue
    const position = Number(tokens[++index])
    if (!Number.isInteger(position) || position < 1) return null
    transforms.push(`${handler}:${position}`)
  }
  return transforms.join(' ')
}

// PoE .csd files occasionally define sibling variants with the exact same condition
// (e.g. `#` + `` vs `#` + `negate 1`, or `#` + `markup` vs `#` + ``).
// They are parallel sign/display variants rather than mutually exclusive fallbacks.
function isParallelSameCondition(previous, own, previousTokens, ownTokens) {
  if (!sameConditionTokens(previousTokens, ownTokens)) return false
  if (hasMarkupHandler(previous.handlers) !== hasMarkupHandler(own.handlers)) return true
  const prevTransform = handlerTransformSignature(previous.handlers)
  const ownTransform = handlerTransformSignature(own.handlers)
  return prevTransform !== null && ownTransform !== null && prevTransform !== ownTransform
}

function matches(token, value) {
  if (token === '#') return true
  if (value === undefined) return null
  if (token.startsWith('!')) return value !== Number(token.slice(1))
  const range = token.split('|')
  if (range.length === 1) return value === Number(token)
  return (range[0] === '#' || value >= Number(range[0])) && (range[1] === '#' || value <= Number(range[1]))
}

function evaluate(tokens, values) {
  if (!tokens) return null
  const result = tokens.map((token, index) => matches(token, values.get(index)))
  return result.includes(false) ? false : result.includes(null) ? null : true
}

function rawNumbers(captured, handlers) {
  const result = new Map()
  for (const [key, text] of captured) {
    const number = statNumber(text)
    if (number === null) return null
    result.set(Number(key), number)
  }
  const tokens = String(handlers || '').split(/\s+/).filter(Boolean)
  const transforms = []
  for (let index = 0; index < tokens.length; index++) {
    const handler = tokens[index]
    if (handler === 'reminderstring' || handler === 'canonical_stat') { index++; continue }
    if (['canonical_line', 'markup'].includes(handler)) continue
    const position = Number(tokens[++index]) - 1
    if (!Number.isInteger(position) || position < 0) return null
    let factor = 1
    let offset = 0
    if (handler === 'negate') factor = -1
    else if (handler === 'double') factor = 0.5
    else if (handler === 'negate_and_double') factor = -0.5
    else if (handler === 'divide_by_one_hundred_and_negate') factor = -100
    else if (handler === 'divide_by_one_thousand') factor = 1000
    else if (/^divide_by_one_hundred(?:_|$)/.test(handler)) factor = 100
    else if (handler === 'divide_by_twenty') factor = 20
    else if (handler === 'divide_by_twelve') factor = 12
    else if (/^divide_by_ten(?:_|$)/.test(handler)) factor = 10
    else if (handler === 'divide_by_six') factor = 6
    else if (handler === 'divide_by_five') factor = 5
    else if (handler === 'divide_by_two_0dp') factor = 2
    else if (handler === 'milliseconds_to_seconds_halved') factor = 2000
    else if (/^milliseconds_to_seconds(?:_|$)/.test(handler)) factor = 1000
    else if (handler === 'deciseconds_to_seconds') factor = 10
    else if (handler === 'per_minute_to_per_second') factor = 60
    else if (handler === 'locations_to_metres') factor = 10
    else if (handler === 'multiply_by_ten') factor = 0.1
    else if (handler === 'multiply_by_one_hundred') factor = 0.01
    else if (handler === 'times_twenty') factor = 0.05
    else if (handler === 'plus_two_hundred') offset = -200
    else return null
    transforms.push({ position, factor, offset })
  }
  for (const { position, factor, offset } of transforms.reverse()) {
    if (result.has(position)) result.set(position, (result.get(position) + offset) * factor)
  }
  return result
}

// null preserves uncertainty for metadata needing undisplayed state or unknown handlers.
export function statVariantApplies(entry, captured = new Map()) {
  const info = metadata(entry)
  if (!info) return true
  const ownVariant = info.variants[info.index]
  const own = conditionTokens(ownVariant.condition, info.ids.length)
  if (!own) return null
  const values = rawNumbers(captured, ownVariant.handlers)
  if (!values) return null
  // Constant, undisplayed switches are implied by this variant's literal text.
  own.forEach((token, index) => {
    if (!values.has(index) && /^-?\d+(?:\.\d+)?$/.test(token)) values.set(index, Number(token))
  })
  const applicable = evaluate(own, values)
  if (applicable !== true) return applicable
  for (const previous of info.variants.slice(0, info.index)) {
    const prevTokens = conditionTokens(previous.condition, info.ids.length)
    if (isBroadFallback(prevTokens, own)) continue
    if (isParallelSameCondition(previous, ownVariant, prevTokens, own)) continue
    const selected = evaluate(prevTokens, values)
    if (selected === true) return false
    if (selected === null) return null
  }
  return true
}

export function sameStatPluralFamily(left, right) {
  const a = metadata(left), b = metadata(right)
  if (!a || !b || left.table !== right.table || left.id !== right.id || a.variants[a.index].handlers !== b.variants[b.index].handlers) return false
  const keys = value => [...String(value).matchAll(parameters)].map((match, index) => `${match[1] ?? index}:${match[2] || ''}`).join(',')
  if (keys(left.en) !== keys(right.en)) return false
  const stem = value => singularize(String(value).replace(parameters, '#'))
  return stem(left.en) === stem(right.en)
}

// A literal trade filter can represent the same game stat without exposing its amount.
export function sameStatPresenceFamily(source, literal, amount) {
  const a = metadata(source), b = metadata(literal)
  if (!a || !b || source.fragmentOf || literal.fragmentOf || source.table !== literal.table || source.id !== literal.id ||
      a.ids.length !== 1 || b.ids.length !== 1 || a.ids[0] !== b.ids[0] || !(amount > 0)) return false
  const from = a.variants[a.index]
  const to = b.variants[b.index]
  if (from.placeholders?.length !== 1 || from.placeholders[0] !== '{0}' || to.placeholders?.length !== 0 ||
      /[{}#]/.test(literal.en)) return false

  const wording = singularize(source.en)
  const target = singularize(literal.en)
  if (to.condition === '1000' && from.handlers === 'milliseconds_to_seconds 1' && !to.handlers) {
    return /\b(?:every|each) \{0\} second\b/.test(wording) && wording.replace('{0} ', '') === target
  }
  if (to.condition !== '1' || !Number.isInteger(amount) ||
      !/^(?:reminderstring \S+)?$/.test(from.handlers) || from.handlers !== to.handlers) return false
  return ['a', 'an', '1'].some(one => wording.replace('{0}', one) === target)
}

function hasOnlyDisplayHandlers(handlers) {
  const tokens = String(handlers || '').split(/\s+/).filter(Boolean)
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index] === 'reminderstring') {
      if (++index >= tokens.length) return false
      continue
    }
    if (['canonical_line', 'markup'].includes(tokens[index])) continue
    return false
  }
  return true
}

function hasVariantAbove(variants, threshold) {
  return variants.some((variant) => {
    const token = String(variant?.condition || '').trim()
    if (!token || token.startsWith('!')) return false
    const lower = Number(token.split('|')[0])
    return Number.isFinite(lower) && lower > threshold
  })
}

const GUARANTEED_NUMERIC_CONDITIONS = new Set(['1|99', '0|99', '#|99', '1|#', '#'])

function numericTransformSignature(handlers) {
  const tokens = String(handlers || '').split(/\s+/).filter(Boolean)
  let sign = 1
  const scale = []
  for (let index = 0; index < tokens.length; index++) {
    const handler = tokens[index]
    if (handler === 'reminderstring' || handler === 'canonical_stat') {
      if (++index >= tokens.length) return null
      continue
    }
    if (['canonical_line', 'markup'].includes(handler)) continue
    const position = Number(tokens[++index])
    if (position !== 1) return null
    if (handler === 'negate') sign *= -1
    else if (handler === 'double') scale.push('double')
    else if (handler === 'negate_and_double') { sign *= -1; scale.push('double') }
    else if (handler === 'divide_by_one_hundred_and_negate') { sign *= -1; scale.push('divide_by_one_hundred') }
    else if (/^(?:divide_by_one_thousand$|divide_by_one_hundred(?:_|$)|divide_by_twenty$|divide_by_twelve$|divide_by_ten(?:_|$)|divide_by_six$|divide_by_five$|divide_by_two_0dp$|deciseconds_to_seconds$|milliseconds_to_seconds(?:_|$)|per_minute_to_per_second$|locations_to_metres$|multiply_by_ten$|multiply_by_one_hundred$|times_twenty$)/.test(handler)) {
      scale.push(handler)
    } else return null
  }
  return { sign, scale: scale.join(' ') }
}

function conditionSign(token) {
  if (!token || token.startsWith('!') || token === '#') return 0
  const parts = token.split('|')
  const lower = parts[0] === '#' ? -Infinity : Number(parts[0])
  const upper = parts.length === 1 ? lower : (parts[1] === '#' ? Infinity : Number(parts[1]))
  if (Number.isNaN(lower) || Number.isNaN(upper)) return 0
  if (lower > 0) return 1
  if (upper < 0) return -1
  return 0
}

// Bridge single-parameter variants of the same stat across opposite sign branches:
// returns -1 when one variant negates parameter 1 relative to the other (e.g. reduced <-> increased),
// or 1 when both share the same numeric transform across opposite sign ranges (e.g. #|-1 <-> 1|# with {0:+d}).
export function signedVariantMultiplier(source, target, { allowSameSign = true, requireNegatedSource = false } = {}) {
  const a = metadata(source), b = metadata(target)
  if (!a || !b || source.fragmentOf || target.fragmentOf || source.table !== target.table || source.id !== target.id ||
      a.ids.length === 0 || a.ids.length !== b.ids.length || a.ids.some((id, index) => id !== b.ids[index])) return null
  const from = a.variants[a.index]
  const to = b.variants[b.index]
  const fromTokens = conditionTokens(from.condition, a.ids.length)
  const toTokens = conditionTokens(to.condition, b.ids.length)
  if (!fromTokens || !toTokens || fromTokens.slice(1).some((token, index) => token !== toTokens[index + 1])) return null
  const fromTransform = numericTransformSignature(from.handlers)
  const toTransform = numericTransformSignature(to.handlers)
  if (!fromTransform || !toTransform || fromTransform.scale !== toTransform.scale) return null
  const multiplier = fromTransform.sign * toTransform.sign
  if (multiplier === -1) return !requireNegatedSource || fromTransform.sign === -1 ? -1 : null
  if (!allowSameSign || requireNegatedSource) return null
  const fromSign = conditionSign(fromTokens[0])
  const toSign = conditionSign(toTokens[0])
  return fromSign !== 0 && toSign !== 0 && fromSign === -toSign ? 1 : null
}

// The clipboard guarantees a 100% stat variant (0 placeholders, condition 100|# or ceiling 100).
// The trade filter exposes the sibling percentage variant, which can express that threshold as min 100.
export function sameGuaranteedChanceFamily(literal, numeric) {
  const a = metadata(literal), b = metadata(numeric)
  if (!a || !b || literal.fragmentOf || numeric.fragmentOf || literal.table !== numeric.table || literal.id !== numeric.id ||
      a.ids.length !== 1 || b.ids.length !== 1 || a.ids[0] !== b.ids[0]) return false
  const source = a.variants[a.index]
  const target = b.variants[b.index]
  if (!['100|#', '100'].includes(source.condition) ||
      (source.condition === '100' && hasVariantAbove(a.variants, 100)) ||
      !GUARANTEED_NUMERIC_CONDITIONS.has(target.condition) ||
      !hasOnlyDisplayHandlers(source.handlers) || !hasOnlyDisplayHandlers(target.handlers) ||
      source.placeholders?.length !== 0 || /[{}#]/.test(literal.en)) return false
  const paramMatches = [...String(numeric.en || '').matchAll(/\{(\d*)(?::([^}]+))?\}/g)]
  if (paramMatches.length !== 1 || (paramMatches[0][1] !== '' && paramMatches[0][1] !== '0')) return false
  return Boolean(target.placeholders?.includes('%') && String(numeric.en).includes(`${paramMatches[0][0]}%`))
}
