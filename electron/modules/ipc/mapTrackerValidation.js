const text = (value, max) => String(value || '').trim().slice(0, max)
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

function nonNegativeNumber(value, max = 1_000_000) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.min(max, Number(num.toFixed(4)))
}

export function sanitizeMapTrackerQuery(value = {}) {
  const input = object(value)
  return {
    league: text(input.league, 80),
    map: text(input.map, 120),
    from: text(input.from, 40),
    to: text(input.to, 40),
    page: Math.max(1, Math.floor(Number(input.page) || 1)),
    pageSize: Math.min(100, Math.max(1, Math.floor(Number(input.pageSize) || 25))),
    direction: input.direction === 'asc' ? 'asc' : 'desc'
  }
}

function sanitizeValuationPatch(raw = {}) {
  const input = object(raw)
  const result = {}
  if (Object.hasOwn(input, 'league')) result.league = text(input.league, 80)
  if (Object.hasOwn(input, 'displayUnit')) result.displayUnit = input.displayUnit === 'chaos' ? 'chaos' : 'divine'
  if (Object.hasOwn(input, 'minUnitChaos')) result.minUnitChaos = nonNegativeNumber(input.minUnitChaos, 100_000)
  if (Object.hasOwn(input, 'defaultMapCostChaos')) result.defaultMapCostChaos = nonNegativeNumber(input.defaultMapCostChaos, 100_000)
  if (Object.hasOwn(input, 'manualChaosPerDivine')) result.manualChaosPerDivine = nonNegativeNumber(input.manualChaosPerDivine, 100_000)
  if (Object.hasOwn(input, 'overrides') && input.overrides && typeof input.overrides === 'object' && !Array.isArray(input.overrides)) {
    const cleanOverrides = {}
    for (const [key, entry] of Object.entries(input.overrides)) {
      const cleanKey = text(key, 180)
      if (!cleanKey) continue
      const chaosValue = nonNegativeNumber(typeof entry === 'object' ? entry?.chaosValue : entry)
      if (chaosValue > 0) cleanOverrides[cleanKey] = { chaosValue }
    }
    result.overrides = cleanOverrides
  }
  if (Object.hasOwn(input, 'excludedKeys') && Array.isArray(input.excludedKeys)) {
    result.excludedKeys = [...new Set(input.excludedKeys.map((entry) => text(entry, 180)).filter(Boolean))].slice(0, 2000)
  }
  return result
}

export function sanitizeMapTrackerPatch(value = {}) {
  const input = object(value)
  const result = {}
  if (Object.hasOwn(input, 'enabled')) result.enabled = input.enabled === true
  if (Object.hasOwn(input, 'paused')) result.paused = input.paused === true
  if (Object.hasOwn(input, 'sessionStartedAt')) {
    result.sessionStartedAt = input.sessionStartedAt && Number.isFinite(Date.parse(input.sessionStartedAt))
      ? new Date(input.sessionStartedAt).toISOString()
      : null
  }
  if (input.enhancements) {
    result.enhancements = Object.fromEntries(
      ['loot']
        .filter((key) => Object.hasOwn(input.enhancements, key))
        .map((key) => [key, input.enhancements[key] === true])
    )
  }
  if (input.overlay) {
    result.overlay = {
      ...(Object.hasOwn(input.overlay, 'enabled') ? { enabled: input.overlay.enabled === true } : {})
    }
  }
  if (input.valuation) {
    const valuation = sanitizeValuationPatch(input.valuation)
    if (Object.keys(valuation).length > 0) result.valuation = valuation
  }
  return result
}

export function sanitizeMapTrackerRunPatch(value = {}) {
  const input = object(value)
  const result = {}
  if (Object.hasOwn(input, 'areaName')) result.areaName = text(input.areaName, 160)
  if (Object.hasOwn(input, 'costChaos')) result.costChaos = nonNegativeNumber(input.costChaos, 100_000)
  return result
}

export function sanitizeMapTrackerManualLoot(value = {}) {
  const input = object(value)
  return {
    label: text(input.label, 120) || '手动补记',
    chaosValue: nonNegativeNumber(input.chaosValue, 10_000_000),
    quantity: Math.max(1, Math.min(50_000, Math.floor(Number(input.quantity) || 1)))
  }
}

export const mapTrackerIpcText = text
export const mapTrackerIpcObject = object
