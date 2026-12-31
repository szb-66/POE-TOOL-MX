const HOUR = 3_600_000
const MINUTE = 60_000
export const LOOT_ATTRIBUTION_WINDOW_MS = 15 * MINUTE

const parseTime = (value) => {
  const ts = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ts) ? ts : NaN
}

const safeQuantity = (item) => {
  const num = Number(item?.quantity ?? item?.stackSize)
  return Number.isFinite(num) && num > 0 ? num : 1
}

const positiveFinite = (value) => {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

const nonNegative = (value) => {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : 0
}

const round2 = (value) => Number((Number(value) || 0).toFixed(2))
const round4 = (value) => Number((Number(value) || 0).toFixed(4))

const normalizeKeyPart = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()

const identity = (character) =>
  character ? JSON.stringify([character.accountName || '', character.league || '', character.name || '']) : null

function canonicalRunKey(run) {
  const character = run.sessionKey || identity(run.character)
  return character && run.instanceKey && !run.instanceKey.endsWith(':unknown')
    ? JSON.stringify([character, run.instanceKey, run.areaId || run.areaName, run.mapTier])
    : run.id
}

function dedupeManualAdjustments(list = []) {
  const map = new Map()
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || !entry.id) continue
    map.set(entry.id, {
      id: String(entry.id),
      label: String(entry.label || '手动补记').trim() || '手动补记',
      chaosValue: nonNegative(entry.chaosValue),
      quantity: safeQuantity(entry),
      recordedAt: entry.recordedAt || null
    })
  }
  return [...map.values()]
}

/**
 * 同实例合并：仅在存在可信 sessionKey + seed 时合并。
 * 返回合并后的 runs 数组，同时可选择获取 runId 别名映射（旧 id -> 合并后 id）。
 */
export function mergeDashboardRunsWithAliases(runs = []) {
  const merged = new Map()
  const aliases = new Map()
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || !run.id) continue
    const key = canonicalRunKey(run)
    const previous = merged.get(key)
    if (!previous) {
      merged.set(key, {
        ...run,
        activeDurationMs: nonNegative(run.activeDurationMs),
        deaths: nonNegative(run.deaths),
        portalsUsed: nonNegative(run.portalsUsed),
        costChaos: nonNegative(run.costChaos),
        manualAdjustments: dedupeManualAdjustments(run.manualAdjustments)
      })
      aliases.set(run.id, run.id)
    } else {
      previous.activeDurationMs += nonNegative(run.activeDurationMs)
      previous.deaths += nonNegative(run.deaths)
      previous.portalsUsed = Math.max(previous.portalsUsed, nonNegative(run.portalsUsed))
      if (parseTime(run.startedAt) < parseTime(previous.startedAt)) previous.startedAt = run.startedAt
      if (parseTime(run.endedAt) > parseTime(previous.endedAt)) {
        previous.endedAt = run.endedAt
        previous.endReason = run.endReason
      }
      // 同一实例重返不重复扣除开图成本；若首段未设置成本则继承后续成本
      if (previous.costChaos <= 0 && nonNegative(run.costChaos) > 0) {
        previous.costChaos = nonNegative(run.costChaos)
      }
      previous.manualAdjustments = dedupeManualAdjustments([
        ...previous.manualAdjustments,
        ...(Array.isArray(run.manualAdjustments) ? run.manualAdjustments : [])
      ])
      aliases.set(run.id, previous.id)
    }
  }
  return { runs: [...merged.values()], aliases }
}

export function mergeDashboardRuns(runs = []) {
  return mergeDashboardRunsWithAliases(runs).runs
}

/**
 * 解析单条入库事件在当前用户改价、排除、低价过滤与汇率下的生效价值。
 */
export function resolveTrackedLootEntry(raw = {}, {
  overrides = {},
  excludedKeys = [],
  minUnitChaos = 0,
  chaosPerDivine = 0,
  hasOverrides = null
} = {}) {
  const excludedSet = excludedKeys instanceof Set
    ? excludedKeys
    : new Set(Array.isArray(excludedKeys) ? excludedKeys : [])
  const overridesObj = overrides && typeof overrides === 'object' ? overrides : null
  const checkOverrides = hasOverrides !== null
    ? Boolean(hasOverrides)
    : Boolean(overridesObj && Object.keys(overridesObj).length > 0)
  const checkExcluded = excludedSet.size > 0
  const name = String(raw.displayName || raw.name || raw.baseType || '未知物品').trim()
  const baseType = String(raw.baseType || '').trim()
  const zhName = String(raw.zhName || '').trim()
  const valuationKey = String(raw.valuationKey || '').trim()
    || (baseType && normalizeKeyPart(baseType) !== normalizeKeyPart(name)
      ? `item:${normalizeKeyPart(name)}:${normalizeKeyPart(baseType)}`
      : `item:${normalizeKeyPart(name)}`)

  let rawOverride = checkOverrides ? overridesObj[valuationKey] : null
  let excluded = checkExcluded && Boolean(valuationKey && excludedSet.has(valuationKey))

  // 向后兼容国服旧版占位适配器以 item:<name> / item:<name>:<base> 保存的手动覆盖与排除键
  if ((checkOverrides && rawOverride == null) || (checkExcluded && !excluded)) {
    const legacyFallbackKeys = []
    const pushLegacy = (candidate) => {
      if (candidate && candidate !== valuationKey && !legacyFallbackKeys.includes(candidate)) {
        legacyFallbackKeys.push(candidate)
      }
    }
    const nName = normalizeKeyPart(name)
    const nBase = normalizeKeyPart(baseType)
    const nZh = normalizeKeyPart(zhName)
    const nRawName = normalizeKeyPart(raw.name)
    if (nName && nBase && nBase !== nName) pushLegacy(`item:${nName}:${nBase}`)
    if (nName) pushLegacy(`item:${nName}`)
    if (nZh && nBase && nBase !== nZh) pushLegacy(`item:${nZh}:${nBase}`)
    if (nZh) pushLegacy(`item:${nZh}`)
    if (nRawName && nBase && nBase !== nRawName) pushLegacy(`item:${nRawName}:${nBase}`)
    if (nRawName) pushLegacy(`item:${nRawName}`)

    if (checkOverrides && rawOverride == null) {
      for (const legacyKey of legacyFallbackKeys) {
        if (overridesObj[legacyKey] != null) {
          rawOverride = overridesObj[legacyKey]
          break
        }
      }
    }
    if (checkExcluded && !excluded) {
      excluded = legacyFallbackKeys.some((legacyKey) => excludedSet.has(legacyKey))
    }
  }

  const qty = safeQuantity(raw)
  const overrideChaos = positiveFinite(typeof rawOverride === 'object' ? rawOverride?.chaosValue : rawOverride)
  const baseUnitChaos = positiveFinite(raw.unitChaos)
  const effectiveUnitChaos = overrideChaos ?? baseUnitChaos ?? 0
  const hasPrice = effectiveUnitChaos > 0
  const overridden = overrideChaos !== null
  const confidence = overridden
    ? 'exact'
    : hasPrice
      ? (raw.confidence === 'estimated' ? 'estimated' : 'exact')
      : 'unpriced'
  const minUnit = nonNegative(minUnitChaos)
  const filteredDust = !excluded && hasPrice && minUnit > 0 && effectiveUnitChaos < minUnit
  const effectiveTotalChaos = (!excluded && !filteredDust && hasPrice)
    ? round4(effectiveUnitChaos * qty)
    : 0
  const rate = positiveFinite(chaosPerDivine) || 0
  const effectiveTotalDivine = rate > 0 && effectiveTotalChaos > 0
    ? round4(effectiveTotalChaos / rate)
    : 0

  return {
    id: String(raw.id || ''),
    runId: raw.runId ? String(raw.runId) : null,
    valuationKey,
    name,
    zhName,
    baseType,
    displayVariant: String(raw.displayVariant || '').trim(),
    category: String(raw.category || 'unpriced'),
    icon: String(raw.icon || ''),
    quantity: qty,
    at: parseTime(raw.recordedAt ?? raw.at),
    unitChaos: hasPrice ? round4(effectiveUnitChaos) : 0,
    effectiveTotalChaos,
    effectiveTotalDivine,
    confidence,
    overridden,
    overrideChaos,
    lowConfidence: Boolean(raw.lowConfidence && !overridden),
    excluded,
    filteredDust,
    unpricedReason: hasPrice ? '' : String(raw.unpricedReason || ''),
    source: raw.source || 'stash'
  }
}

function aggregateLootItems(entries = [], chaosPerDivine = 0) {
  const rate = positiveFinite(chaosPerDivine) || 0
  const map = new Map()
  for (const entry of entries) {
    const key = entry.valuationKey
    const existing = map.get(key)
    if (!existing) {
      map.set(key, {
        valuationKey: key,
        name: entry.name,
        zhName: entry.zhName,
        baseType: entry.baseType,
        displayVariant: entry.displayVariant,
        category: entry.category,
        icon: entry.icon,
        quantity: entry.quantity,
        unitChaos: entry.unitChaos,
        totalChaos: entry.effectiveTotalChaos,
        totalDivine: entry.effectiveTotalDivine,
        confidence: entry.confidence,
        overridden: entry.overridden,
        overrideChaos: entry.overrideChaos,
        lowConfidence: entry.lowConfidence,
        excluded: entry.excluded,
        filteredDust: entry.filteredDust,
        unpricedReason: entry.unpricedReason,
        source: entry.source
      })
    } else {
      existing.quantity += entry.quantity
      existing.totalChaos += entry.effectiveTotalChaos
      if (!existing.icon && entry.icon) existing.icon = entry.icon
      if (!existing.zhName && entry.zhName) existing.zhName = entry.zhName
    }
  }
  const list = [...map.values()]
  for (const item of list) {
    item.totalChaos = round4(item.totalChaos)
    item.totalDivine = rate > 0 && item.totalChaos > 0 ? round4(item.totalChaos / rate) : 0
  }
  return list.sort((a, b) =>
    Number(a.excluded) - Number(b.excluded)
    || b.totalChaos - a.totalChaos
    || b.quantity - a.quantity
    || a.name.localeCompare(b.name)
  )
}

export function buildRunValuationDetail(run, runEntries = [], chaosPerDivine = 0) {
  const rate = positiveFinite(chaosPerDivine) || 0
  const toDivine = (chaos) => (rate > 0 ? round2(chaos / rate) : 0)
  const items = aggregateLootItems(runEntries, rate)
  const manualAdjustments = dedupeManualAdjustments(run.manualAdjustments)
  const manualChaos = manualAdjustments.reduce((sum, entry) => sum + nonNegative(entry.chaosValue), 0)
  const manualCount = manualAdjustments.reduce((sum, entry) => sum + safeQuantity(entry), 0)

  let stashChaos = 0
  let stashCount = 0
  let pricedCount = 0
  let unpricedCount = 0
  let filteredDustCount = 0

  for (const entry of runEntries) {
    stashCount += entry.quantity
    if (entry.excluded) continue
    if (entry.filteredDust) {
      filteredDustCount += entry.quantity
      continue
    }
    if (entry.confidence === 'unpriced') {
      unpricedCount += entry.quantity
      continue
    }
    pricedCount += entry.quantity
    stashChaos += entry.effectiveTotalChaos
  }

  const grossChaos = round2(stashChaos + manualChaos)
  const costChaos = round2(nonNegative(run.costChaos))
  const netChaos = round2(grossChaos - costChaos)

  return {
    id: run.id,
    areaId: run.areaId || '',
    areaName: run.areaName || '',
    mapTier: run.mapTier ?? null,
    areaLevel: run.areaLevel ?? null,
    startedAt: run.startedAt || null,
    endedAt: run.endedAt || null,
    activeDurationMs: nonNegative(run.activeDurationMs),
    deaths: nonNegative(run.deaths),
    portalsUsed: nonNegative(run.portalsUsed),
    endReason: run.endReason || null,
    lootCount: stashCount + manualCount,
    pricedCount: pricedCount + manualCount,
    unpricedCount,
    filteredDustCount,
    grossChaos,
    costChaos,
    netChaos,
    grossDivine: toDivine(grossChaos),
    costDivine: toDivine(costChaos),
    netDivine: toDivine(netChaos),
    items,
    manualAdjustments
  }
}

function chooseBucketMs(start, end) {
  const span = Math.max(MINUTE, end - start)
  if (span <= 2 * HOUR) return 5 * MINUTE
  if (span <= 8 * HOUR) return 15 * MINUTE
  return HOUR
}

function aggregateWindow(completedRuns, resolvedEntries, start, end, bucketMs, chaosPerDivine, precomputed = null) {
  const rate = positiveFinite(chaosPerDivine) || 0
  const toDivine = (chaos) => (rate > 0 ? round2(chaos / rate) : 0)

  const runsWithEnded = []
  for (const run of completedRuns) {
    const ended = precomputed?.runEndedMs?.get(run.id) ?? parseTime(run.endedAt)
    if (Number.isFinite(ended) && ended >= start && ended <= end) {
      runsWithEnded.push({ run, ended })
    }
  }
  runsWithEnded.sort((a, b) => b.ended - a.ended)
  const runsInWindow = runsWithEnded.map((item) => item.run)

  const runMap = new Map(runsInWindow.map((run) => [run.id, run]))
  const entriesByRun = precomputed?.entriesByRun || new Map()
  const usePrecomputedEntries = Boolean(precomputed?.entriesByRun)
  const unassignedEntries = []
  const windowEntries = []

  for (const entry of resolvedEntries) {
    const inRun = entry.runId && runMap.has(entry.runId)
    const inTime = Number.isFinite(entry.at) && entry.at >= start && entry.at <= end
    if (inRun) {
      if (!usePrecomputedEntries) {
        let list = entriesByRun.get(entry.runId)
        if (!list) {
          list = []
          entriesByRun.set(entry.runId, list)
        }
        list.push(entry)
      }
      windowEntries.push(entry)
    } else if (inTime && !entry.runId) {
      unassignedEntries.push(entry)
      windowEntries.push(entry)
    } else if (inTime && entry.runId && !runMap.has(entry.runId)) {
      // 跨窗口归属的入库事件：保留在时间窗的物品明细与未归属汇总中
      unassignedEntries.push(entry)
      windowEntries.push(entry)
    }
  }

  const resolvedBucketMs = bucketMs || chooseBucketMs(start, end)
  const bucketCount = Math.max(1, Math.ceil(Math.max(1, end - start) / resolvedBucketMs))
  const buckets = Array.from({ length: bucketCount }, (_, index) => ({
    start: start + index * resolvedBucketMs,
    end: Math.min(end, start + (index + 1) * resolvedBucketMs),
    count: 0,
    loot: 0,
    grossChaos: 0,
    netChaos: 0
  }))
  const findBucket = (ts) => {
    if (!Number.isFinite(ts) || ts < start || ts > end) return null
    const idx = Math.min(buckets.length - 1, Math.max(0, Math.floor((ts - start) / resolvedBucketMs)))
    return buckets[idx] || null
  }

  const runDetailCache = precomputed?.runDetailCache || null
  const runDetails = runsInWindow.map((run) => {
    if (runDetailCache) {
      let cached = runDetailCache.get(run.id)
      if (!cached) {
        cached = buildRunValuationDetail(run, entriesByRun.get(run.id) || [], rate)
        runDetailCache.set(run.id, cached)
      }
      return cached
    }
    return buildRunValuationDetail(run, entriesByRun.get(run.id) || [], rate)
  })

  let totalDurationMs = 0
  let totalRunGrossChaos = 0
  let totalCostChaos = 0
  let totalLootCount = 0
  let totalUnpricedCount = 0
  let totalFilteredDustCount = 0

  const mapGroupAccumulator = new Map()

  for (const detail of runDetails) {
    totalDurationMs += detail.activeDurationMs
    totalRunGrossChaos += detail.grossChaos
    totalCostChaos += detail.costChaos
    totalLootCount += detail.lootCount
    totalUnpricedCount += detail.unpricedCount
    totalFilteredDustCount += detail.filteredDustCount

    const targetBucket = findBucket(parseTime(detail.endedAt))
    if (targetBucket) {
      targetBucket.count += 1
      targetBucket.grossChaos = round2(targetBucket.grossChaos + detail.grossChaos)
      targetBucket.netChaos = round2(targetBucket.netChaos + detail.netChaos)
    }

    const groupKey = JSON.stringify([detail.areaName, detail.mapTier])
    let group = mapGroupAccumulator.get(groupKey)
    if (!group) {
      group = {
        name: detail.areaName,
        mapTier: detail.mapTier,
        count: 0,
        totalDurationMs: 0,
        grossChaos: 0,
        costChaos: 0,
        netChaos: 0,
        lootCount: 0,
        deaths: 0
      }
      mapGroupAccumulator.set(groupKey, group)
    }
    group.count += 1
    group.totalDurationMs += detail.activeDurationMs
    group.grossChaos += detail.grossChaos
    group.costChaos += detail.costChaos
    group.netChaos += detail.netChaos
    group.lootCount += detail.lootCount
    group.deaths += detail.deaths
  }

  // 把入库件数与未归属收益计入分桶与总汇总
  let unassignedCount = 0
  let unassignedChaos = 0
  for (const entry of windowEntries) {
    const targetBucket = findBucket(entry.at)
    if (targetBucket) targetBucket.loot += entry.quantity
  }
  for (const entry of unassignedEntries) {
    unassignedCount += entry.quantity
    totalLootCount += entry.quantity
    if (entry.excluded) continue
    if (entry.filteredDust) {
      totalFilteredDustCount += entry.quantity
      continue
    }
    if (entry.confidence === 'unpriced') {
      totalUnpricedCount += entry.quantity
      continue
    }
    unassignedChaos += entry.effectiveTotalChaos
    const targetBucket = findBucket(entry.at)
    if (targetBucket) {
      targetBucket.grossChaos = round2(targetBucket.grossChaos + entry.effectiveTotalChaos)
      targetBucket.netChaos = round2(targetBucket.netChaos + entry.effectiveTotalChaos)
    }
  }

  const count = runDetails.length
  const grossChaos = round2(totalRunGrossChaos + unassignedChaos)
  const costChaos = round2(totalCostChaos)
  const netChaos = round2(grossChaos - costChaos)
  // 修复：总平均用时使用真实加权平均（总有效用时 / 完成张数）
  const averageDurationMs = count > 0 ? Math.round(totalDurationMs / count) : 0
  const durationHours = totalDurationMs > 0 ? totalDurationMs / HOUR : 0
  const mapsPerHour = durationHours > 0 ? round2(count / durationHours) : 0
  const chaosPerHour = durationHours > 0 ? round2(grossChaos / durationHours) : 0
  const netChaosPerHour = durationHours > 0 ? round2(netChaos / durationHours) : 0
  const avgGrossChaos = count > 0 ? round2(totalRunGrossChaos / count) : 0
  const avgNetChaos = count > 0 ? round2((totalRunGrossChaos - costChaos) / count) : 0

  const mapGroups = [...mapGroupAccumulator.values()]
    .map((group) => {
      const avgDuration = group.count > 0 ? Math.round(group.totalDurationMs / group.count) : 0
      const hours = group.totalDurationMs > 0 ? group.totalDurationMs / HOUR : 0
      const groupGross = round2(group.grossChaos)
      const groupCost = round2(group.costChaos)
      const groupNet = round2(group.netChaos)
      const groupAvgGross = group.count > 0 ? round2(groupGross / group.count) : 0
      const groupAvgNet = group.count > 0 ? round2(groupNet / group.count) : 0
      const groupGrossPerHour = hours > 0 ? round2(groupGross / hours) : 0
      const groupNetPerHour = hours > 0 ? round2(groupNet / hours) : 0
      return {
        name: group.name,
        mapTier: group.mapTier,
        count: group.count,
        totalDurationMs: group.totalDurationMs,
        averageDurationMs: avgDuration,
        lootCount: group.lootCount,
        deaths: group.deaths,
        grossChaos: groupGross,
        costChaos: groupCost,
        netChaos: groupNet,
        grossDivine: toDivine(groupGross),
        netDivine: toDivine(groupNet),
        avgGrossChaos: groupAvgGross,
        avgNetChaos: groupAvgNet,
        avgGrossDivine: toDivine(groupAvgGross),
        avgNetDivine: toDivine(groupAvgNet),
        chaosPerHour: groupGrossPerHour,
        netChaosPerHour: groupNetPerHour,
        divinePerHour: toDivine(groupGrossPerHour),
        netDivinePerHour: toDivine(groupNetPerHour)
      }
    })
    .sort((a, b) => b.count - a.count || b.netChaos - a.netChaos || a.name.localeCompare(b.name))

  const items = aggregateLootItems(windowEntries, rate)

  return {
    start,
    end,
    count,
    loot: totalLootCount,
    totalDurationMs,
    averageDurationMs,
    mapsPerHour,
    grossChaos,
    costChaos,
    netChaos,
    grossDivine: toDivine(grossChaos),
    costDivine: toDivine(costChaos),
    netDivine: toDivine(netChaos),
    avgGrossChaos,
    avgNetChaos,
    avgGrossDivine: toDivine(avgGrossChaos),
    avgNetDivine: toDivine(avgNetChaos),
    chaosPerHour,
    netChaosPerHour,
    divinePerHour: toDivine(chaosPerHour),
    netDivinePerHour: toDivine(netChaosPerHour),
    unassignedCount,
    unassignedChaos: round2(unassignedChaos),
    unassignedDivine: toDivine(unassignedChaos),
    unpricedCount: totalUnpricedCount,
    filteredDustCount: totalFilteredDustCount,
    buckets,
    runs: runDetails,
    mapGroups,
    durations: mapGroups,
    items
  }
}

export function resolveEffectiveChaosPerDivine({ priceStatus = null } = {}) {
  return positiveFinite(priceStatus?.chaosPerDivine) || 0
}

export function buildDashboardSummary({
  runs = [],
  activeRun = null,
  lastSettledRun = null,
  stashEvents = [],
  valuation = {},
  priceStatus = {},
  sessionStartedAt = null,
  now = Date.now()
} = {}) {
  const unique = new Map()
  for (const run of Array.isArray(runs) ? runs : []) {
    if (run && run.id) unique.set(run.id, run)
  }
  if (activeRun && activeRun.id) {
    const settled = unique.get(activeRun.id)
    unique.set(activeRun.id, { ...activeRun, endedAt: settled?.endedAt || activeRun.endedAt })
  }

  const allRuns = [...unique.values()]
  const completedRaw = allRuns.filter((run) => run.endedAt)
  const { runs: completed, aliases } = mergeDashboardRunsWithAliases(completedRaw)

  const chaosPerDivine = resolveEffectiveChaosPerDivine({ priceStatus, valuation })
  const overrides = valuation?.overrides || {}
  const excludedSet = valuation?.excludedKeys instanceof Set
    ? valuation.excludedKeys
    : new Set(Array.isArray(valuation?.excludedKeys) ? valuation.excludedKeys : [])
  const resolveOptions = {
    overrides,
    excludedKeys: excludedSet,
    hasOverrides: Boolean(overrides && typeof overrides === 'object' && Object.keys(overrides).length > 0),
    minUnitChaos: valuation?.minUnitChaos || 0,
    chaosPerDivine
  }

  const entriesByRun = new Map()
  const resolvedEntries = (Array.isArray(stashEvents) ? stashEvents : []).map((raw) => {
    const mappedRunId = raw?.runId ? (aliases.get(raw.runId) || raw.runId) : null
    const entry = resolveTrackedLootEntry(
      mappedRunId === raw?.runId ? raw : { ...raw, runId: mappedRunId },
      resolveOptions
    )
    if (entry.runId) {
      let list = entriesByRun.get(entry.runId)
      if (!list) {
        list = []
        entriesByRun.set(entry.runId, list)
      }
      list.push(entry)
    }
    return entry
  })

  const runEndedMs = new Map()
  for (const run of completed) {
    runEndedMs.set(run.id, parseTime(run.endedAt))
  }
  const precomputed = {
    entriesByRun,
    runEndedMs,
    runDetailCache: new Map()
  }

  const todayStart = new Date(now)
  todayStart.setHours(0, 0, 0, 0)
  const todayStartMs = todayStart.getTime()
  const parsedSessionStart = parseTime(sessionStartedAt)
  const sessionStartMs = Number.isFinite(parsedSessionStart)
    ? Math.min(now, parsedSessionStart)
    : todayStartMs

  const today = aggregateWindow(completed, resolvedEntries, todayStartMs, now, null, chaosPerDivine, precomputed)
  const session = aggregateWindow(completed, resolvedEntries, sessionStartMs, now, null, chaosPerDivine, precomputed)
  const windows = {
    session,
    today,
    1: aggregateWindow(completed, resolvedEntries, now - 1 * HOUR, now, HOUR / 12, chaosPerDivine, precomputed),
    6: aggregateWindow(completed, resolvedEntries, now - 6 * HOUR, now, HOUR / 4, chaosPerDivine, precomputed),
    24: aggregateWindow(completed, resolvedEntries, now - 24 * HOUR, now, HOUR, chaosPerDivine, precomputed)
  }

  // 进行中局与刚结束局的实时收益摘要（用于首页顶部实时状态条）
  let activeRunSummary = null
  if (activeRun && activeRun.id) {
    const activeTargetId = aliases.get(activeRun.id) || activeRun.id
    const activeEntries = entriesByRun.get(activeTargetId) || []
    activeRunSummary = buildRunValuationDetail(activeRun, activeEntries, chaosPerDivine)
  }

  let recentRunSummary = null
  const recentCandidate = lastSettledRun || completed.slice().sort((a, b) => (runEndedMs.get(b.id) ?? 0) - (runEndedMs.get(a.id) ?? 0))[0] || null
  if (recentCandidate && recentCandidate.endedAt) {
    const endedMs = runEndedMs.get(recentCandidate.id) ?? parseTime(recentCandidate.endedAt)
    const canonicalId = aliases.get(recentCandidate.id) || recentCandidate.id
    const matchedRun = completed.find((item) => item.id === canonicalId) || recentCandidate
    const cachedDetail = precomputed.runDetailCache.get(canonicalId)
    const recentDetail = cachedDetail || buildRunValuationDetail(matchedRun, entriesByRun.get(canonicalId) || [], chaosPerDivine)
    recentRunSummary = {
      ...recentDetail,
      acceptingLoot: !activeRun
        && Boolean(lastSettledRun?.id && lastSettledRun.id === recentCandidate.id)
        && Number.isFinite(endedMs)
        && now >= endedMs
        && (now - endedMs) <= LOOT_ATTRIBUTION_WINDOW_MS
    }
  }

  return {
    chaosPerDivine,
    sessionStartedAt: new Date(sessionStartMs).toISOString(),
    // 兼容旧版顶层快捷字段
    todayCount: today.count,
    todayLoot: today.loot,
    todayGrossChaos: today.grossChaos,
    todayNetChaos: today.netChaos,
    todayGrossDivine: today.grossDivine,
    todayNetDivine: today.netDivine,
    averageDurationMs: today.averageDurationMs,
    activeRunSummary,
    recentRunSummary,
    windows
  }
}
