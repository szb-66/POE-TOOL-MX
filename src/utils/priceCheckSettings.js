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
  initialSelection: 'auto',
  manualDcRate: 0,
  manualDcRateOverride: false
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
    autoLoadDistribution: raw.autoLoadDistribution !== false,
    manualDcRate: Number.isFinite(Number(raw.manualDcRate))
      ? Math.min(1_000_000, Math.max(0, Number(raw.manualDcRate)))
      : 0,
    manualDcRateOverride: raw.manualDcRateOverride === true
  }
  for (const key of Object.keys(allowed)) {
    if (allowed[key].has(raw[key])) normalized[key] = raw[key]
  }
  return normalized
}

/**
 * 与主进程 PriceCheckService.currentDcRate() 保持完全一致的 4 级展示优先级，
 * 确保在主进程状态回传前或刚切换赛季/修改手动值时，UI 生效徽章绝不与实际折算汇率矛盾。
 */
export function resolveDisplayDcRate({
  statusDcRate = null,
  league = '',
  manualDcRate = 0,
  manualDcRateOverride = false
} = {}) {
  const targetLeague = String(league || '').trim()
  const permanentLeague = isPermanentLeagueName(targetLeague)
  const isolatedLeague = isChallengeCurrencyIsolatedLeague(targetLeague)
  const manual = Number(manualDcRate)
  const hasManual = Number.isFinite(manual) && manual > 0
  const override = manualDcRateOverride === true

  if (override && hasManual) {
    return {
      value: manual,
      source: 'manual',
      league: targetLeague,
      permanentLeague,
      isolatedLeague,
      updatedAt: null,
      stale: false
    }
  }

  const statusVal = Number(statusDcRate?.value)
  const statusSource = String(statusDcRate?.source || '')
  const statusLeague = String(statusDcRate?.league || '').trim()
  if (
    statusSource === 'trade-sample' &&
    Number.isFinite(statusVal) &&
    statusVal > 0 &&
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

  const CHALLENGE_AUTO_DC_SOURCES = new Set(['cn-price-db', 'poecurrency.top'])

  if (
    !isolatedLeague &&
    CHALLENGE_AUTO_DC_SOURCES.has(statusSource) &&
    Number.isFinite(statusVal) &&
    statusVal > 0
  ) {
    return {
      ...statusDcRate,
      value: statusVal,
      league: targetLeague || statusLeague,
      permanentLeague: false,
      isolatedLeague: false
    }
  }

  if (hasManual) {
    return {
      value: manual,
      source: 'manual',
      league: targetLeague,
      permanentLeague,
      isolatedLeague,
      updatedAt: null,
      stale: false
    }
  }

  if (
    statusSource &&
    statusSource !== 'unavailable' &&
    statusSource !== 'manual' &&
    !(isolatedLeague && CHALLENGE_AUTO_DC_SOURCES.has(statusSource)) &&
    Number.isFinite(statusVal) &&
    statusVal > 0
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
