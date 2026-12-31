const HAN_CHARACTER = /^\p{Script=Han}$/u

export function escapeRegexText(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function expressionMatches(expression, value) {
  try {
    return new RegExp(expression, 'u').test(String(value || ''))
  } catch {
    return false
  }
}

export function hasMinimumHanFragment(expression, minimum = 2) {
  let run = 0
  for (const character of Array.from(String(expression || ''))) {
    run = HAN_CHARACTER.test(character) ? run + 1 : 0
    if (run >= minimum) return true
  }
  return false
}

function hanFragments(source, minimum) {
  const characters = Array.from(String(source || ''))
  const fragments = []
  const seen = new Set()
  for (let length = minimum; length <= characters.length; length += 1) {
    for (let start = 0; start + length <= characters.length; start += 1) {
      const slice = characters.slice(start, start + length)
      if (!slice.every(character => HAN_CHARACTER.test(character))) continue
      const text = slice.join('')
      if (seen.has(text)) continue
      seen.add(text)
      fragments.push({ text, start, end: start + length })
    }
  }
  return fragments
}

const LINE_BREAK_RE = /[\r\n\u2028\u2029]/

function compileExpression(expression) {
  try {
    return new RegExp(expression, 'u')
  } catch {
    return null
  }
}

function isSafeWithCompiled(expression, positives, negatives) {
  if (positives.length === 0) return false
  const regex = compileExpression(expression)
  if (!regex) return false
  return positives.every(value => regex.test(value))
    && negatives.every(value => !regex.test(value))
}

function matchesOrderedPair(value, hasLineBreak, firstText, secondText) {
  if (!hasLineBreak) {
    const start = value.indexOf(firstText)
    return start !== -1 && value.indexOf(secondText, start + firstText.length) !== -1
  }
  const lines = value.split(LINE_BREAK_RE)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const start = line.indexOf(firstText)
    if (start !== -1 && line.indexOf(secondText, start + firstText.length) !== -1) return true
  }
  return false
}

function withRequiredPattern(expression, requiredPattern) {
  return requiredPattern ? `${expression}.*${requiredPattern}` : expression
}

export function shortestSafeExpression({
  source,
  positives,
  negatives,
  fallbackExpression,
  requiredPattern = '',
  minimumHanLength = 2
}) {
  const positiveValues = [...new Set((positives || []).map(String).filter(Boolean))]
  const negativeValues = [...new Set((negatives || []).map(String).filter(Boolean))]
  const fallback = String(fallbackExpression || escapeRegexText(source))
  if (positiveValues.length === 0) return fallback

  const fragments = hanFragments(source, minimumHanLength)
  // Any Han fragment absent from a positive value cannot match that positive alone,
  // anchored, or as part of an ordered pair.
  const positiveFragments = fragments.filter(fragment =>
    positiveValues.every(value => value.includes(fragment.text))
  )

  if (!requiredPattern) {
    for (const fragment of positiveFragments) {
      if (negativeValues.every(value => !value.includes(fragment.text))) {
        return escapeRegexText(fragment.text)
      }
    }

    for (const fragment of positiveFragments) {
      if (
        positiveValues.every(value => value.startsWith(fragment.text))
        && negativeValues.every(value => !value.startsWith(fragment.text))
      ) {
        return `^${escapeRegexText(fragment.text)}`
      }
      if (
        positiveValues.every(value => value.endsWith(fragment.text))
        && negativeValues.every(value => !value.endsWith(fragment.text))
      ) {
        return `${escapeRegexText(fragment.text)}$`
      }
    }

    let bestLength = fallback.length
    let shortestPair = ''
    const minPairLength = minimumHanLength * 2 + 2
    if (minPairLength < bestLength && positiveFragments.length > 1) {
      const positiveHasBreak = positiveValues.map(value => LINE_BREAK_RE.test(value))
      const negativeHasBreak = negativeValues.map(value => LINE_BREAK_RE.test(value))
      const pairCandidates = positiveFragments.filter(
        fragment => fragment.text.length + minimumHanLength + 2 < bestLength
      )
      const negativeHitsByFragment = new Map()
      const getNegativeHits = (fragment) => {
        let hits = negativeHitsByFragment.get(fragment.text)
        if (hits) return hits
        hits = []
        for (let i = 0; i < negativeValues.length; i += 1) {
          if (negativeValues[i].includes(fragment.text)) hits.push(i)
        }
        negativeHitsByFragment.set(fragment.text, hits)
        return hits
      }

      for (let i = 0; i < pairCandidates.length; i += 1) {
        const first = pairCandidates[i]
        // pairCandidates is sorted by fragment.text.length ascending.
        if (first.text.length + minimumHanLength + 2 >= bestLength) break
        const firstNegHits = getNegativeHits(first)
        for (let j = 0; j < pairCandidates.length; j += 1) {
          const second = pairCandidates[j]
          const candidateLength = first.text.length + second.text.length + 2
          if (candidateLength >= bestLength) break
          if (first.end > second.start) continue

          let positiveOk = true
          for (let p = 0; p < positiveValues.length; p += 1) {
            if (!matchesOrderedPair(positiveValues[p], positiveHasBreak[p], first.text, second.text)) {
              positiveOk = false
              break
            }
          }
          if (!positiveOk) continue

          const secondNegHits = getNegativeHits(second)
          const scanHits = firstNegHits.length <= secondNegHits.length ? firstNegHits : secondNegHits
          let negativeBlocked = false
          for (let k = 0; k < scanHits.length; k += 1) {
            const negIndex = scanHits[k]
            if (matchesOrderedPair(negativeValues[negIndex], negativeHasBreak[negIndex], first.text, second.text)) {
              negativeBlocked = true
              break
            }
          }
          if (negativeBlocked) continue

          shortestPair = `${escapeRegexText(first.text)}.*${escapeRegexText(second.text)}`
          bestLength = shortestPair.length
          break
        }
        if (bestLength <= minPairLength) break
      }
    }

    return shortestPair && shortestPair.length < fallback.length ? shortestPair : fallback
  }

  for (const fragment of positiveFragments) {
    const expression = withRequiredPattern(escapeRegexText(fragment.text), requiredPattern)
    if (isSafeWithCompiled(expression, positiveValues, negativeValues)) return expression
  }

  for (const fragment of positiveFragments) {
    for (const expression of [
      withRequiredPattern(`^${escapeRegexText(fragment.text)}`, requiredPattern),
      withRequiredPattern(`${escapeRegexText(fragment.text)}$`, requiredPattern)
    ]) {
      if (isSafeWithCompiled(expression, positiveValues, negativeValues)) return expression
    }
  }

  let bestLength = fallback.length
  let shortestPair = ''
  const requiredSuffixLength = requiredPattern.length + 2
  for (const first of positiveFragments) {
    if (first.text.length + minimumHanLength + 2 + requiredSuffixLength >= bestLength) break
    for (const second of positiveFragments) {
      const candidateLength = first.text.length + second.text.length + 2 + requiredSuffixLength
      if (candidateLength >= bestLength) break
      if (first.end > second.start) continue
      const expression = withRequiredPattern(
        `${escapeRegexText(first.text)}.*${escapeRegexText(second.text)}`,
        requiredPattern
      )
      if (!isSafeWithCompiled(expression, positiveValues, negativeValues)) continue
      shortestPair = expression
      bestLength = expression.length
      break
    }
  }

  return shortestPair && shortestPair.length < fallback.length ? shortestPair : fallback
}

export function compileCompactExpressions(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : []
  const variantsById = new Map(list.map(entry => [entry.id, entry.variants || []]))
  return new Map(list.map(entry => {
    const positiveIds = new Set([entry.id, ...(entry.matchIds || [])])
    const positives = [...positiveIds].flatMap(id => variantsById.get(id) || [])
    const negatives = list.filter(candidate => !positiveIds.has(candidate.id)).flatMap(candidate => candidate.variants || [])
    if (options.language === 'en') {
      return [entry.id, shortestEnglishExpression(entry.source, positives, negatives, entry.fallbackExpression)]
    }
    return [entry.id, shortestSafeExpression({
      source: entry.source,
      positives,
      negatives,
      fallbackExpression: entry.fallbackExpression,
      requiredPattern: entry.requiredPattern,
      minimumHanLength: options.minimumHanLength || 2
    })]
  }))
}

// The game's English search is case-insensitive. Validate against the entire
// selected-language corpus before shortening, including the fallback.
export function shortestEnglishExpression(source, positives, negatives, fallbackExpression) {
  const positiveValues = positives.map(value => String(value).toLowerCase())
  const negativeValues = negatives.map(value => String(value).toLowerCase())
  const text = String(source || '').toLowerCase()
  const seen = new Set()
  for (let length = 3; length <= text.length; length += 1) {
    for (let start = 0; start + length <= text.length; start += 1) {
      const fragment = text.slice(start, start + length)
      if (seen.has(fragment) || !/[a-z]/.test(fragment) || /^\s|\s$|[\d\n\r"]/u.test(fragment)) continue
      seen.add(fragment)
      if (positiveValues.every(value => value.includes(fragment)) && negativeValues.every(value => !value.includes(fragment))) return escapeRegexText(fragment)
    }
  }
  const fallback = String(fallbackExpression || escapeRegexText(source))
  const pattern = new RegExp(fallback, 'iu')
  if (!positiveValues.every(value => pattern.test(value)) || negativeValues.some(value => pattern.test(value))) throw new Error(`英文条件没有唯一匹配表达式：${source}`)
  return fallback
}
