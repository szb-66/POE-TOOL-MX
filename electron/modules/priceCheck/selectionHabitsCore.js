import { PRICE_CHECK_RARITY_VALUES, PRICE_CHECK_STATE_VALUES } from '../../../shared/priceCheckMetadata.js'

const STREAK_CONFIRM_COUNT = 2
const STREAK_MIN_SCORE = 1.2
const STRONG_SCORE_THRESHOLD = 1.75
const STATE_STREAK_MIN_SCORE = 1.2
const STATE_MARGIN_THRESHOLD = 0.5

export function decideLearnedBoolean(entry) {
  if (!entry || typeof entry !== 'object') return null
  const score = Number(entry.score) || 0
  const streakCount = Number(entry.streakCount) || 0
  const streakValue = entry.streakValue
  if ((streakValue === true && streakCount >= STREAK_CONFIRM_COUNT && score >= STREAK_MIN_SCORE) || score >= STRONG_SCORE_THRESHOLD) {
    return true
  }
  if ((streakValue === false && streakCount >= STREAK_CONFIRM_COUNT && score <= -STREAK_MIN_SCORE) || score <= -STRONG_SCORE_THRESHOLD) {
    return false
  }
  return null
}

export function decideLearnedOptionValue(entry, allowedValues) {
  if (!entry || typeof entry !== 'object' || !Array.isArray(allowedValues) || !allowedValues.length) return null
  const allowedSet = new Set(allowedValues)
  const scores = entry.scores && typeof entry.scores === 'object' ? entry.scores : {}
  const lastValue = allowedSet.has(entry.lastValue) ? entry.lastValue : null
  const streakCount = Number(entry.streakCount) || 0
  const ranked = allowedValues
    .map((val) => ({ val, score: Number(scores[val]) || 0 }))
    .sort((a, b) => b.score - a.score)
  const best = ranked[0]
  const second = ranked[1] || { score: 0 }
  if (!best || best.score <= 0) return null
  if (lastValue === best.val && streakCount >= STREAK_CONFIRM_COUNT && best.score >= STATE_STREAK_MIN_SCORE && (best.score - second.score) >= STATE_MARGIN_THRESHOLD) {
    return best.val
  }
  if (best.score >= STRONG_SCORE_THRESHOLD && (best.score - second.score) >= STATE_MARGIN_THRESHOLD) {
    return best.val
  }
  return null
}

export function decideLearnedStateValue(entry) {
  return decideLearnedOptionValue(entry, PRICE_CHECK_STATE_VALUES)
}

export function decideLearnedRarityValue(entry) {
  return decideLearnedOptionValue(entry, PRICE_CHECK_RARITY_VALUES)
}
