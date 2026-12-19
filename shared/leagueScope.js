import { isPermanentLeagueName } from './priceCheckMetadata.js'

const ISOLATED_SPECIAL_LEAGUE_RE = /(?:专家|專家|无情|無情|独狼|獨狼|hardcore|ruthless|\bssf\b)/i

/**
 * 判断赛季是否属于非标准挑战赛季（永久 / 专家 / 无情 / 独狼等）。
 * 这些赛季严禁套用当前标准挑战赛季的浮士德通货快照与自动 D:C 汇率。
 */
export function isChallengeCurrencyIsolatedLeague(league) {
  const text = String(league || '').trim()
  if (!text) return false
  return isPermanentLeagueName(text) || ISOLATED_SPECIAL_LEAGUE_RE.test(text)
}
