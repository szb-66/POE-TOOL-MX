import { isPermanentLeagueName } from './priceCheckMetadata.js'

const SSF_LEAGUE_RE = /(?:独狼|獨狼|\bssf\b|\bsolo\s+self[-\s]?found\b)/i
const ISOLATED_SPECIAL_LEAGUE_RE = /(?:专家|專家|无情|無情|hardcore|ruthless)/i

/**
 * 判断赛季是否为独狼（SSF / Solo Self-Found）赛季。
 * 独狼赛季无官方交易市集，不参与后台查价领单与共享市集回传。
 */
export function isSsfLeague(league) {
  const text = String(league || '').trim()
  if (!text) return false
  return SSF_LEAGUE_RE.test(text)
}

/**
 * 判断赛季是否属于非标准挑战赛季（永久 / 专家 / 无情 / 独狼等）。
 * 这些赛季严禁套用当前标准挑战赛季的浮士德通货快照与自动 D:C 汇率。
 */
export function isChallengeCurrencyIsolatedLeague(league) {
  const text = String(league || '').trim()
  if (!text) return false
  return isPermanentLeagueName(text) || isSsfLeague(text) || ISOLATED_SPECIAL_LEAGUE_RE.test(text)
}
