import { translateMapAffixList } from './crossServerMapAffix.js'

export const MAP_BASE_STATS = Object.freeze({
  '异界掉落': 'atlasDrops',
  '物品稀有度': 'rarity',
  '怪物群大小': 'packSize',
  '更多地图': 'moreMaps',
  '更多丝线': 'moreThreads',
  '更多通货': 'moreCurrency'
})

export const INTERNATIONAL_MAP_BASE_STATS = Object.freeze({
  '异界掉落（Atlas Drops）': 'atlasDrops',
  '物品稀有度': 'rarity',
  '怪物群大小': 'packSize',
  '更多地图': 'moreMaps',
  '更多丝线（Threads）': 'moreThreads',
  '更多通货': 'moreCurrency'
})

const ALL_MAP_STAT_KEYS = Object.freeze([...new Set([...Object.values(MAP_BASE_STATS), ...Object.values(INTERNATIONAL_MAP_BASE_STATS)])])

export const CHART_BASE_STATS = {
  '物品数量': 'quantity',
  '物品稀有度': 'rarity',
  '怪物群大小': 'packSize',
  '亡者硫磺': 'deadmanSulphur'
}

export const INTERNATIONAL_CHART_BASE_STATS = Object.freeze({
  '相邻区域物品稀有度': 'rarity',
  '相邻区域怪物群大小': 'packSize',
  "亡者硫磺（Dead Man's Sulphur）": 'deadmanSulphur'
})

// PoE 3.30 契约蓝图已移除物品数量属性，双服统一为四项可洗百分比属性。
export const HEIST_BASE_STATS = Object.freeze({
  '物品稀有度': 'rarity',
  '警报等级衰减': 'alertLevelReduction',
  '封锁前的时间': 'timeBeforeLockdown',
  '最大存活援军': 'maximumAliveReinforcements'
})

export const INTERNATIONAL_HEIST_BASE_STATS = Object.freeze({
  '物品稀有度': 'rarity',
  '警报等级衰减': 'alertLevelReduction',
  '封锁前的时间': 'timeBeforeLockdown',
  '最大存活援军': 'maximumAliveReinforcements'
})

const COMMON_MIGRATIONS = {
  quantity: ['quantity', 'quantityNormal', 'quantityT17'],
  rarity: ['rarity', 'rarityNormal', 'rarityT17'],
  packSize: ['packSize', 'packSizeNormal', 'packSizeT17']
}

const SPECIAL_KEYS = ['moreMaps', 'moreScarabs', 'moreThreads', 'atlasDrops', 'moreCurrency']
const DEFAULT_GRID = { startX: 0, startY: 0, offsetX: 0, offsetY: 0, rows: 5, cols: 12 }

function normalizeStat(value) {
  return {
    enabled: Boolean(value?.enabled),
    value: Number.isFinite(Number(value?.value)) ? Number(value.value) : 0
  }
}

function migrateStats(stats = {}, keys = Object.values(MAP_BASE_STATS)) {
  const migrated = {}

  for (const [target, candidates] of Object.entries(COMMON_MIGRATIONS)) {
    if (!keys.includes(target)) continue
    const values = candidates.filter(key => stats[key]).map(key => normalizeStat(stats[key]))
    const enabledValues = values.filter(item => item.enabled)
    migrated[target] = {
      enabled: enabledValues.length > 0,
      value: enabledValues.length > 0
        ? Math.max(...enabledValues.map(item => item.value))
        : (values[0]?.value ?? 0)
    }
  }

  for (const key of SPECIAL_KEYS) {
    if (!keys.includes(key)) continue
    migrated[key] = normalizeStat(stats[key])
  }

  for (const key of ['alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements']) {
    if (keys.includes(key)) migrated[key] = normalizeStat(stats[key])
  }

  if (keys.includes('deadmanSulphur')) {
    migrated.deadmanSulphur = normalizeStat(stats.deadmanSulphur)
  }

  return migrated
}

export const EXALTED_TIMINGS = Object.freeze(['afterMatch', 'beforeBase'])
export const LIST_PRIORITIES = Object.freeze(['whitelist', 'blacklist'])
export const REQUIRED_MOD_MODES = Object.freeze(['all', 'atLeast'])
export const AFFIX_RULES_VERSION = 2

function normalizeExaltedTiming(value) {
  return EXALTED_TIMINGS.includes(value) ? value : 'afterMatch'
}

function normalizeListPriority(value) {
  return LIST_PRIORITIES.includes(value) ? value : 'whitelist'
}

function normalizeRequiredMode(value) {
  return REQUIRED_MOD_MODES.includes(value) ? value : 'all'
}

function createRollingProfile(statKeys) {
  return {
    method: 'alchemy',
    exalted: { enabled: false, timing: 'afterMatch' },
    vaal: { enabled: false, checkAfter: false },
    autoStash: false,
    match: {
      affixRulesVersion: AFFIX_RULES_VERSION,
      listPriority: 'whitelist',
      blacklist: [],
      requiredMods: [],
      requiredMode: 'all',
      requiredCount: 1,
      whitelist: [],
      selectedCount: 1,
      mandatoryStats: migrateStats({}, statKeys),
      optionalStats: migrateStats({}, statKeys)
    }
  }
}

function migrateRollingProfile(rawProfile = {}, statKeys, { migrateLegacyHeistWhitelist = false } = {}) {
  const defaults = createRollingProfile(statKeys)
  const match = rawProfile.match || {}
  const rawBlacklist = Array.isArray(match.blacklist) ? [...match.blacklist] : []
  let whitelist = Array.isArray(match.whitelist) ? [...match.whitelist] : []
  let requiredMods = Array.isArray(match.requiredMods) ? [...match.requiredMods] : []
  let requiredMode = normalizeRequiredMode(match.requiredMode)
  let requiredCount = Math.max(1, Number(match.requiredCount) || 1)
  const rawVersion = Number(match.affixRulesVersion) || 1
  const preserveLegacyBlacklistPriority = (
    rawVersion < AFFIX_RULES_VERSION
    && !match.listPriority
    && rawBlacklist.some(term => typeof term === 'string' && term.trim())
  )

  if (
    migrateLegacyHeistWhitelist
    && rawVersion < AFFIX_RULES_VERSION
    && requiredMods.length === 0
    && whitelist.some(term => typeof term === 'string' && term.trim())
  ) {
    requiredMods = whitelist.filter(term => typeof term === 'string' && term.trim())
    requiredMode = 'atLeast'
    requiredCount = 1
    whitelist = []
  }

  const { binding: _legacyBinding, ...restProfile } = rawProfile
  return {
    ...defaults,
    ...restProfile,
    exalted: {
      ...defaults.exalted,
      ...(rawProfile.exalted || {}),
      timing: normalizeExaltedTiming(rawProfile.exalted?.timing)
    },
    vaal: { ...defaults.vaal, ...(rawProfile.vaal || {}) },
    match: {
      ...defaults.match,
      ...match,
      affixRulesVersion: AFFIX_RULES_VERSION,
      listPriority: preserveLegacyBlacklistPriority ? 'blacklist' : normalizeListPriority(match.listPriority),
      blacklist: rawBlacklist,
      requiredMods,
      requiredMode,
      requiredCount,
      whitelist,
      selectedCount: Math.max(1, Number(match.selectedCount) || 1),
      mandatoryStats: migrateStats(match.mandatoryStats, statKeys),
      optionalStats: migrateStats(match.optionalStats, statKeys)
    }
  }
}

export function createDefaultHeistConfig() {
  return { ...createRollingProfile(Object.values(HEIST_BASE_STATS)), grid: { ...DEFAULT_GRID } }
}

function hasAnyMapRollingCondition(match = {}, validKeys = []) {
  const hasMandatory = validKeys.some(key => Boolean(match.mandatoryStats?.[key]?.enabled))
  const hasOptional = validKeys.some(key => Boolean(match.optionalStats?.[key]?.enabled))
  const hasTerms = list => Array.isArray(list) && list.some(item => typeof item === 'string' && item.trim().length > 0)
  return hasMandatory || hasOptional || hasTerms(match.blacklist) || hasTerms(match.requiredMods) || hasTerms(match.whitelist)
}

function convergeSelectedCountForRemovedStats(profile, rawMatch, validKeys, removedKeys) {
  const hadRemovedOptional = removedKeys.some(key => Boolean(rawMatch?.optionalStats?.[key]?.enabled))
  const hadRemovedMandatory = removedKeys.some(key => Boolean(rawMatch?.mandatoryStats?.[key]?.enabled))
  const enabledOptionalKeys = validKeys.filter(key => Boolean(profile.match.optionalStats?.[key]?.enabled))
  const effectiveOptionalKeys = enabledOptionalKeys.filter(key => !profile.match.mandatoryStats?.[key]?.enabled)
  let selectedCount = Math.min(profile.match.selectedCount, validKeys.length)
  if (hadRemovedOptional) {
    const cap = effectiveOptionalKeys.length || enabledOptionalKeys.length
    selectedCount = cap > 0 ? Math.max(1, Math.min(selectedCount, cap)) : 1
  }
  const hasConditions = hasAnyMapRollingCondition(profile.match, validKeys)
  const legacyQuantityCleared = Boolean((hadRemovedOptional || hadRemovedMandatory || profile.legacyQuantityCleared) && !hasConditions)
  return { selectedCount, legacyQuantityCleared }
}

export function cleanMigratedHeistConfig(raw = {}) {
  const heistKeys = Object.values(HEIST_BASE_STATS)
  const profile = migrateRollingProfile(raw, heistKeys, { migrateLegacyHeistWhitelist: true })
  const { selectedCount, legacyQuantityCleared } = convergeSelectedCountForRemovedStats(
    profile,
    raw?.match,
    heistKeys,
    ['quantity']
  )
  const migrated = {
    ...profile,
    match: {
      ...profile.match,
      selectedCount
    },
    exalted: { enabled: false, timing: 'afterMatch' },
    vaal: { enabled: false, checkAfter: false },
    grid: { ...DEFAULT_GRID, ...(raw.grid || {}) }
  }
  if (legacyQuantityCleared) migrated.legacyQuantityCleared = true
  else delete migrated.legacyQuantityCleared
  return migrated
}

export function createDefaultChartConfig() {
  return {
    ...createRollingProfile(Object.values(CHART_BASE_STATS)),
    grid: { ...DEFAULT_GRID }
  }
}

export function createDefaultMapConfig() {
  return {
    ...createRollingProfile(Object.values(MAP_BASE_STATS)),
    grid: { ...DEFAULT_GRID }
  }
}

export function migrateMapConfig(rawMap = {}) {
  const defaults = createDefaultMapConfig()
  // 国服与国际服统一采用 3.30 异界地图基底口径，老预设中的物品数量/更多圣甲虫字段自动清理。
  const statKeys = ALL_MAP_STAT_KEYS
  const atlas = migrateRollingProfile(rawMap, statKeys)
  const { selectedCount } = convergeSelectedCountForRemovedStats(
    atlas,
    rawMap?.match,
    statKeys,
    ['quantity', 'quantityNormal', 'quantityT17', 'moreScarabs']
  )

  const migrated = {
    ...defaults,
    ...atlas,
    match: {
      ...atlas.match,
      selectedCount
    },
    grid: { ...defaults.grid, ...(rawMap.grid || {}) },
    strategy: undefined,
    tiers: undefined
  }
  delete migrated.activeKind
  delete migrated.chart
  delete migrated.targetKind
  return migrated
}

export function migrateChartConfig(rawChart = {}, fallbackGrid = {}) {
  const defaults = createDefaultChartConfig()
  const chart = migrateRollingProfile(rawChart, Object.values(CHART_BASE_STATS))
  const migrated = {
    ...defaults,
    ...chart,
    grid: { ...defaults.grid, ...fallbackGrid, ...(rawChart.grid || {}) }
  }
  delete migrated.activeKind
  delete migrated.chart
  delete migrated.targetKind
  return migrated
}

export function cleanMigratedMapConfig(rawMap = {}) {
  const migrated = migrateMapConfig(rawMap)
  delete migrated.strategy
  delete migrated.tiers
  return migrated
}

export function cleanMigratedChartConfig(rawChart = {}, fallbackGrid = {}) {
  return migrateChartConfig(rawChart, fallbackGrid)
}

function hasListChanged(before = [], after = []) {
  if (before.length !== after.length) return true
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) return true
  }
  return false
}

/**
 * 国服模式下将存量/跨服共享地图或契约蓝图预设中已知的英文词缀自动还原为标准简体中文词条；
 * 国际服模式保留用户实际保存的中/英文原文，不做强制改写。
 */
export function restoreMapProfileAffixesForServer(profile, targetKind = 'atlas', serverId = 'cn') {
  if (!profile || typeof profile !== 'object') {
    return { profile, changed: false }
  }
  if (serverId !== 'cn' || (targetKind !== 'atlas' && targetKind !== 'heist')) {
    return { profile, changed: false }
  }
  const match = profile.match
  if (!match || typeof match !== 'object') {
    return { profile, changed: false }
  }

  const rawBlacklist = Array.isArray(match.blacklist) ? match.blacklist : []
  const rawRequiredMods = Array.isArray(match.requiredMods) ? match.requiredMods : []
  const rawWhitelist = Array.isArray(match.whitelist) ? match.whitelist : []

  const nextBlacklist = translateMapAffixList(rawBlacklist, targetKind, 'zh-CN')
  const nextRequiredMods = translateMapAffixList(rawRequiredMods, targetKind, 'zh-CN')
  const nextWhitelist = translateMapAffixList(rawWhitelist, targetKind, 'zh-CN')

  const changed = (
    hasListChanged(rawBlacklist, nextBlacklist)
    || hasListChanged(rawRequiredMods, nextRequiredMods)
    || hasListChanged(rawWhitelist, nextWhitelist)
  )
  if (!changed) {
    return { profile, changed: false }
  }

  return {
    changed: true,
    profile: {
      ...profile,
      match: {
        ...match,
        blacklist: nextBlacklist,
        requiredMods: nextRequiredMods,
        whitelist: nextWhitelist
      }
    }
  }
}

export function getActiveMapRollingConfig(rawMap = {}, rawChart = null, requestedKind = null, serverId = 'cn') {
  if (requestedKind === 'heist' || rawMap.targetKind === 'heist') {
    const cleaned = restoreMapProfileAffixesForServer(cleanMigratedHeistConfig(rawMap), 'heist', serverId).profile
    if (serverId === 'international') {
      const intlKeys = Object.values(INTERNATIONAL_HEIST_BASE_STATS)
      return {
        ...cleaned,
        match: {
          ...cleaned.match,
          selectedCount: Math.min(cleaned.match.selectedCount, intlKeys.length),
          mandatoryStats: migrateStats(cleaned.match.mandatoryStats, intlKeys),
          optionalStats: migrateStats(cleaned.match.optionalStats, intlKeys)
        },
        serverId: 'international',
        targetKind: 'heist'
      }
    }
    return { ...cleaned, targetKind: 'heist' }
  }
  if (rawMap.targetKind === 'chart' || rawMap.targetKind === 'atlas') {
    const restored = rawMap.targetKind === 'atlas'
      ? restoreMapProfileAffixesForServer(rawMap, 'atlas', serverId).profile
      : rawMap
    return restored
  }
  const targetKind = requestedKind || rawMap.activeKind
  if (targetKind === 'chart') {
    const chartSource = rawChart || rawMap.chart || {}
    return { ...cleanMigratedChartConfig(chartSource, rawMap.grid), targetKind: 'chart' }
  }
  const cleanedAtlas = restoreMapProfileAffixesForServer(cleanMigratedMapConfig(rawMap), 'atlas', serverId).profile
  return { ...cleanedAtlas, targetKind: 'atlas' }
}
