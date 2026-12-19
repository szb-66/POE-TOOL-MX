import { isPermanentLeagueName } from '../../shared/priceCheckMetadata.js'
import { isChallengeCurrencyIsolatedLeague } from '../../shared/leagueScope.js'

export const DEFAULT_PRICE_CHECK_SETTINGS = Object.freeze({
  enabled: false,
  queryImmediately: false,
  status: 'available',
  listed: 'any',
  currency: 'any',
  collapseListings: false,
  autoLoadDistribution: true,
  initialSelection: 'auto'
})

const allowed = {
  status: new Set(['available', 'instant', 'any']),
  listed: new Set(['any', '1day', '3days', '1week', '2weeks', '1month', '2months']),
  currency: new Set(['any', 'chaos', 'divine', 'chaos_divine']),
  initialSelection: new Set(['auto', 'all', 'none'])
}

export function normalizePriceCheckSettings(raw = {}) {
  const normalized = {
    ...DEFAULT_PRICE_CHECK_SETTINGS,
    enabled: raw.enabled === true,
    queryImmediately: raw.queryImmediately === true,
    collapseListings: raw.collapseListings === true,
    autoLoadDistribution: raw.autoLoadDistribution !== false
  }
  for (const key of Object.keys(allowed)) {
    if (allowed[key].has(raw[key])) normalized[key] = raw[key]
  }
  return normalized
}

const CHALLENGE_AUTO_DC_SOURCES = new Set(['cn-price-db', 'poecurrency.top'])

/**
 * 与主进程 PriceCheckService.currentDcRate() 保持完全一致的纯自动展示优先级，
 * 平滑忽略任何历史遗留的手动 DC 字段，确保绝不被旧配置覆盖自动汇率。
 */
export function resolveDisplayDcRate({
  statusDcRate = null,
  league = '',
  serverId = ''
} = {}) {
  const targetLeague = String(league || '').trim()
  const isInternational = String(serverId || '').trim().toLowerCase() === 'international'
  const permanentLeague = isPermanentLeagueName(targetLeague)
  const isolatedLeague = !isInternational && isChallengeCurrencyIsolatedLeague(targetLeague)

  const statusVal = Number(statusDcRate?.value)
  const statusSource = String(statusDcRate?.source || '')
  const statusLeague = String(statusDcRate?.league || '').trim()
  const hasValidStatus = Number.isFinite(statusVal) && statusVal > 0

  if (
    hasValidStatus &&
    !isolatedLeague &&
    CHALLENGE_AUTO_DC_SOURCES.has(statusSource)
  ) {
    return {
      ...statusDcRate,
      value: statusVal,
      league: targetLeague || statusLeague,
      permanentLeague,
      isolatedLeague: false
    }
  }

  if (
    hasValidStatus &&
    statusSource === 'poe.ninja' &&
    (!statusLeague || !targetLeague || statusLeague === targetLeague)
  ) {
    return {
      ...statusDcRate,
      value: statusVal,
      league: statusLeague || targetLeague,
      permanentLeague,
      isolatedLeague: false
    }
  }

  if (
    hasValidStatus &&
    statusSource === 'trade-sample' &&
    (!statusLeague || !targetLeague || statusLeague === targetLeague)
  ) {
    return {
      ...statusDcRate,
      value: statusVal,
      league: statusLeague || targetLeague,
      permanentLeague,
      isolatedLeague
    }
  }

  if (
    hasValidStatus &&
    statusSource &&
    statusSource !== 'unavailable' &&
    statusSource !== 'manual' &&
    !(isolatedLeague && CHALLENGE_AUTO_DC_SOURCES.has(statusSource)) &&
    (!statusLeague || !targetLeague || statusLeague === targetLeague)
  ) {
    return {
      ...statusDcRate,
      value: statusVal,
      league: statusLeague || targetLeague,
      permanentLeague,
      isolatedLeague
    }
  }

  return {
    value: null,
    source: 'unavailable',
    league: targetLeague,
    permanentLeague,
    isolatedLeague,
    updatedAt: null,
    stale: false
  }
}
