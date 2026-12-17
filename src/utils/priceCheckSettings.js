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
