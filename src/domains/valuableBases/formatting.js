export function formatChaosValue(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return '--'
  if (num >= 1000) return `${Math.round(num).toLocaleString()} C`
  if (num >= 100) return `${Math.round(num)} C`
  if (num >= 10) return `${Number(num.toFixed(1))} C`
  return `${Number(num.toFixed(2))} C`
}

export function formatDivineValue(chaos, chaosPerDivine) {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(rate) || rate <= 0) return ''
  const div = c / rate
  if (div >= 100) return `${Math.round(div)} D`
  if (div >= 10) return `${Number(div.toFixed(1))} D`
  return `${Number(div.toFixed(2))} D`
}

export function formatPrimaryPrice(chaos, chaosPerDivine, unit = 'auto') {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0) return '--'
  if (unit === 'divine' && rate > 0) return formatDivineValue(c, rate)
  if (unit === 'chaos') return formatChaosValue(c)
  if (rate > 0 && c >= rate * 0.9) return formatDivineValue(c, rate)
  return formatChaosValue(c)
}

export function formatSecondaryPrice(chaos, chaosPerDivine, unit = 'auto') {
  const c = Number(chaos)
  const rate = Number(chaosPerDivine)
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(rate) || rate <= 0) return ''
  if (unit === 'divine') return formatChaosValue(c)
  if (unit === 'chaos') return formatDivineValue(c, rate)
  if (c >= rate * 0.9) return formatChaosValue(c)
  return formatDivineValue(c, rate)
}

export function formatProbabilityPercent(prob) {
  const num = Number(prob)
  if (!Number.isFinite(num) || num <= 0) return '--'
  const pct = num * 100
  if (pct >= 1) return `${pct.toFixed(2)}%`
  if (pct >= 0.1) return `${pct.toFixed(3)}%`
  return `${pct.toFixed(4)}%`
}

export function formatChange7d(change) {
  const num = Number(change)
  if (change === null || change === undefined || !Number.isFinite(num)) return '--'
  const prefix = num > 0 ? '+' : ''
  return `${prefix}${num.toFixed(1)}%`
}

export function computeEstimatedMargin(marketQuote, estimate, chaosPerDivine = 0) {
  const sellChaos = Number(marketQuote?.medianChaos)
  const costChaos = Number(estimate?.estimatedChaos)
  if (!Number.isFinite(sellChaos) || sellChaos <= 0 || !Number.isFinite(costChaos) || costChaos <= 0) {
    return null
  }
  const diffChaos = Number((sellChaos - costChaos).toFixed(1))
  const roiPct = Number(((diffChaos / costChaos) * 100).toFixed(1))
  const diffDivine = chaosPerDivine > 0 ? Number((diffChaos / chaosPerDivine).toFixed(2)) : null
  return {
    diffChaos,
    diffDivine,
    roiPct,
    profitable: diffChaos > 0
  }
}

export function filterBaseMarketItems(items = [], filters = {}) {
  const minItemLevel = Number(filters.minItemLevel) || 0
  const category = String(filters.category || 'all')
  const influenceMode = String(filters.influenceMode || 'all')
  const minChaos = Number(filters.minChaos) || 0
  const hideLowConfidence = filters.hideLowConfidence !== false
  const query = String(filters.query || '').trim().toLowerCase()
  const sortBy = String(filters.sortBy || 'chaosDesc')

  const filtered = (Array.isArray(items) ? items : []).filter((item) => {
    if (hideLowConfidence && item.lowConfidence) return false
    if (minItemLevel > 0 && (Number(item.itemLevel) || 0) < minItemLevel) return false
    if (category && category !== 'all' && item.category !== category) return false
    if (minChaos > 0 && (Number(item.chaosValue) || 0) < minChaos) return false

    const influences = Array.isArray(item.influences) ? item.influences : []
    if (influenceMode === 'none') {
      if (influences.length > 0) return false
    } else if (influenceMode === 'any') {
      if (influences.length === 0) return false
    } else if (influenceMode && influenceMode !== 'all') {
      if (!influences.includes(influenceMode)) return false
    }

    if (query) {
      const hay = item.searchText || `${item.displayNameCn || ''} ${item.displayNameEn || ''}`.toLowerCase()
      const tokens = query.split(/\s+/).filter(Boolean)
      if (!tokens.every((token) => hay.includes(token))) return false
    }
    return true
  })

  return [...filtered].sort((a, b) => {
    if (sortBy === 'chaosAsc') return (a.chaosValue || 0) - (b.chaosValue || 0)
    if (sortBy === 'ilvlDesc') return (b.itemLevel || 0) - (a.itemLevel || 0) || (b.chaosValue || 0) - (a.chaosValue || 0)
    if (sortBy === 'changeDesc') return (b.change7d ?? -999999) - (a.change7d ?? -999999) || (b.chaosValue || 0) - (a.chaosValue || 0)
    if (sortBy === 'listingDesc') return (b.listingCount || 0) - (a.listingCount || 0) || (b.chaosValue || 0) - (a.chaosValue || 0)
    return (b.chaosValue || 0) - (a.chaosValue || 0) || (b.listingCount || 0) - (a.listingCount || 0)
  })
}
