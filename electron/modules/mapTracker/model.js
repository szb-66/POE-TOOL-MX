import { randomUUID } from 'node:crypto'
import { normalizeMapName } from '../../../shared/mapTrackerAreaCatalog.js'

export const DEFAULT_MAP_TRACKER_VALUATION = Object.freeze({
  league: '',
  displayUnit: 'divine',
  minUnitChaos: 0,
  defaultMapCostChaos: 0,
  manualChaosPerDivine: 0,
  overrides: Object.freeze({}),
  excludedKeys: Object.freeze([])
})

export const MAP_TRACKER_SETTINGS_SCHEMA_VERSION = 3

export const DEFAULT_MAP_TRACKER_SETTINGS = Object.freeze({
  schemaVersion: MAP_TRACKER_SETTINGS_SCHEMA_VERSION,
  enabled: false,
  paused: false,
  lootInitialized: false,
  enhancements: Object.freeze({ loot: false }),
  overlay: Object.freeze({ enabled: false, x: null, y: null }),
  valuation: DEFAULT_MAP_TRACKER_VALUATION,
  sessionStartedAt: null
})

const cleanText = (value, max = 120) => String(value || '').trim().slice(0, max)

function nonNegativeNumber(value, max = 1_000_000) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.min(max, Number(num.toFixed(4)))
}

function positiveInt(value, fallback = null, max = 100_000) {
  const num = Number(value)
  if (!Number.isInteger(num) || num <= 0) return fallback
  return Math.min(max, num)
}

function normalizeOverrides(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result = {}
  for (const [key, value] of Object.entries(raw)) {
    const cleanKey = cleanText(key, 180)
    if (!cleanKey) continue
    const chaosValue = nonNegativeNumber(typeof value === 'object' ? value?.chaosValue : value)
    if (chaosValue <= 0) continue
    result[cleanKey] = {
      chaosValue,
      updatedAt: typeof value === 'object' && value?.updatedAt && Number.isFinite(Date.parse(value.updatedAt))
        ? new Date(value.updatedAt).toISOString()
        : new Date().toISOString()
    }
  }
  return result
}

function normalizeExcludedKeys(raw = []) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const list = []
  for (const entry of raw) {
    const key = cleanText(entry, 180)
    if (!key || seen.has(key)) continue
    seen.add(key)
    list.push(key)
    if (list.length >= 2000) break
  }
  return list
}

export function normalizeValuationSettings(value = {}) {
  const input = value && typeof value === 'object' ? value : {}
  return {
    league: cleanText(input.league, 80),
    displayUnit: input.displayUnit === 'chaos' ? 'chaos' : 'divine',
    minUnitChaos: nonNegativeNumber(input.minUnitChaos, 100_000),
    defaultMapCostChaos: nonNegativeNumber(input.defaultMapCostChaos, 100_000),
    manualChaosPerDivine: nonNegativeNumber(input.manualChaosPerDivine, 100_000),
    overrides: normalizeOverrides(input.overrides),
    excludedKeys: normalizeExcludedKeys(input.excludedKeys)
  }
}

export function normalizeManualAdjustments(list = []) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const id = cleanText(raw.id, 80) || randomUUID()
    if (seen.has(id)) continue
    const chaosValue = nonNegativeNumber(raw.chaosValue, 10_000_000)
    if (chaosValue <= 0) continue
    seen.add(id)
    result.push({
      id,
      label: cleanText(raw.label, 120) || '手动补记',
      chaosValue,
      quantity: positiveInt(raw.quantity, 1, 50_000) || 1,
      recordedAt: raw.recordedAt && Number.isFinite(Date.parse(raw.recordedAt))
        ? new Date(raw.recordedAt).toISOString()
        : new Date().toISOString()
    })
    if (result.length >= 200) break
  }
  return result
}

export function normalizeMapTrackerSettings(value = {}) {
  const input = value && typeof value === 'object' ? value : {}
  const enhancements = input.enhancements || {}
  const overlay = input.overlay || {}
  const sessionStartedAt = input.sessionStartedAt && Number.isFinite(Date.parse(input.sessionStartedAt))
    ? new Date(input.sessionStartedAt).toISOString()
    : null
  return {
    schemaVersion: MAP_TRACKER_SETTINGS_SCHEMA_VERSION,
    enabled: input.enabled === true,
    // 地图追踪与刷图计时统一为单一 enabled 真相源，废弃旧版独立 paused 暂停态
    paused: false,
    lootInitialized: input.lootInitialized === true,
    selectedCharacter: input.selectedCharacter && typeof input.selectedCharacter === 'object' ? {
      name: cleanText(input.selectedCharacter.name),
      accountName: cleanText(input.selectedCharacter.accountName),
      league: cleanText(input.selectedCharacter.league),
      className: cleanText(input.selectedCharacter.className),
      level: Number.isInteger(input.selectedCharacter.level) ? input.selectedCharacter.level : null
    } : null,
    enhancements: Object.fromEntries(
      Object.keys(DEFAULT_MAP_TRACKER_SETTINGS.enhancements).map((key) => [key, enhancements[key] === true])
    ),
    overlay: {
      enabled: overlay.enabled === true,
      x: Number.isFinite(overlay.x) ? Math.round(overlay.x) : null,
      y: Number.isFinite(overlay.y) ? Math.round(overlay.y) : null
    },
    valuation: normalizeValuationSettings(input.valuation),
    sessionStartedAt
  }
}

/**
 * 平滑迁移存量老配置到单一真相源（schemaVersion 3）：
 * 1. 清除历史残留的 paused: true 或废弃计时开关字段（如 timerEnabled），杜绝“地图追踪开着但计时/掉落全停”；
 * 2. 若旧版已开启地图追踪但从未初始化入库掉落记录（lootInitialized !== true && enhancements.loot !== true），
 *    自动联动开启入库掉落统计，避免老用户升级后依然漏记掉落（若用户曾显式关闭则尊重选择）。
 */
export function migrateLegacyMapTrackerSettings(raw = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { settings: normalizeMapTrackerSettings(), migrated: false }
  }
  const normalized = normalizeMapTrackerSettings(raw)
  const hadLegacyPaused = raw.paused === true
  const hadLegacyTimerKey = Object.hasOwn(raw, 'timerEnabled')
  const needsLegacyLootAlign = normalized.enabled === true
    && raw.lootInitialized !== true
    && normalized.enhancements.loot !== true
  const needsSchemaBump = Number(raw.schemaVersion) !== MAP_TRACKER_SETTINGS_SCHEMA_VERSION

  if (needsLegacyLootAlign) {
    normalized.enhancements.loot = true
    normalized.lootInitialized = true
  }

  return {
    settings: normalized,
    migrated: Boolean(hadLegacyPaused || hadLegacyTimerKey || needsLegacyLootAlign || needsSchemaBump)
  }
}

export function createMapRun(input = {}) {
  const now = input.startedAt || new Date().toISOString()
  return {
    id: cleanText(input.id, 80) || randomUUID(),
    instanceKey: cleanText(input.instanceKey, 180),
    sessionKey: cleanText(input.sessionKey, 1000),
    areaId: cleanText(input.areaId, 160),
    areaName: normalizeMapName(input.areaId, cleanText(input.areaName, 160)),
    areaLevel: Number.isInteger(input.areaLevel) ? input.areaLevel : null,
    mapTier: Number.isInteger(input.mapTier) ? input.mapTier : null,
    startedAt: now,
    endedAt: input.endedAt || null,
    activeDurationMs: Math.max(0, Number(input.activeDurationMs) || 0),
    deaths: Math.max(0, Number(input.deaths) || 0),
    portalsUsed: Math.max(0, Number(input.portalsUsed) || 0),
    costChaos: nonNegativeNumber(input.costChaos, 100_000),
    manualAdjustments: normalizeManualAdjustments(input.manualAdjustments),
    character: input.character || null,
    endReason: input.endReason || null
  }
}

export function normalizeTrackedStashEvent(item = {}, { eventId = '', runId = null, recordedAt = null } = {}) {
  const name = cleanText(item.name || item.baseName || item.baseType, 160)
  if (!name) throw new Error('无法识别物品名称')
  const baseType = cleanText(item.baseName || item.baseType, 160)
  const zhName = cleanText(item.zhName || item.originalHeader?.name, 160)
  const mapTier = positiveInt(item.mapTier, null, 20)
  const gemLevel = positiveInt(item.gemLevel, null, 30)
  const gemQuality = Number.isInteger(Number(item.gemQuality)) && Number(item.gemQuality) > 0
    ? Math.min(30, Number(item.gemQuality))
    : null
  const maxLinks = positiveInt(item.maxLinks, null, 6)
  const itemLevel = positiveInt(item.itemLevel ?? item.ilvl, null, 100)

  return {
    id: cleanText(eventId || item.id, 120) || randomUUID(),
    runId: runId ? cleanText(runId, 80) : (item.runId ? cleanText(item.runId, 80) : null),
    name,
    baseType,
    ...(zhName ? { zhName } : {}),
    category: cleanText(item.category, 80),
    rarity: cleanText(item.rarity, 40),
    quantity: Math.max(1, Math.min(50_000, Number(item.stackSize || item.quantity) || 1)),
    ...(mapTier ? { mapTier } : {}),
    ...(gemLevel ? { gemLevel } : {}),
    ...(gemQuality ? { gemQuality } : {}),
    ...(maxLinks ? { maxLinks } : {}),
    ...(itemLevel ? { itemLevel } : {}),
    ...(item.isCorrupted === true ? { isCorrupted: true } : {}),
    ...(item.isUnidentified === true ? { isUnidentified: true } : {}),
    recordedAt: recordedAt || item.recordedAt || new Date().toISOString()
  }
}
