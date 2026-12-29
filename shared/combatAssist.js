import { classifyArea } from './mapTrackerAreaCatalog.js'
import { normalizeFlaskBarCalibration } from './poeHudGeometry.js'

export const COMBAT_POTION_RESPONSE_VERSION = 2
export const AUTO_FLASK_SLOT_COUNT = 5
export const AUTO_FLASK_DEFAULT_KEYS = Object.freeze(['1', '2', '3', '4', '5'])
export const AUTO_FLASK_GROUPS = Object.freeze(['independent', 'A', 'B'])
export const AUTO_FLASK_SERVER_IDS = Object.freeze(['cn', 'international'])
export const AUTO_FLASK_ALIGNMENT_MODES = Object.freeze(['auto-default', 'auto-custom', 'manual'])
// 国服默认 barLeft=313、国际服默认 barLeft=255，中点 284 用于旧单份自定义校准的自动区服归属迁移。
const AUTO_FLASK_LEGACY_SERVER_SPLIT_BAR_LEFT = 284

const LEGACY_POTION_DEFAULTS = Object.freeze({
  scanIntervalMs: 100,
  maxTriggersPerSecond: 5,
  protectionCooldownMs: 1000,
  healthRecoveryCooldownMs: 500,
  instantIntervalMs: 100
})

const DEFAULT_RESOURCE = {
  enabled: false,
  point: { x: 0, y: 0 },
  threshold: 60,
  keys: [],
  recoveryMode: 'duration',
  recoveryCooldownMs: 300,
  instantIntervalMs: 50
}

const COMBAT_OVERRIDE_AREA_IDS = new Set(['Menagerie'])
const SAFE_ZONE_AREA_IDS = new Set(['SanctumFoyer'])

export function resolveAutoFlaskServerId(serverId = 'cn') {
  return String(serverId || '').trim().toLowerCase() === 'international' ? 'international' : 'cn'
}

export function formatAutoFlaskResolution(input) {
  if (!input) return ''
  if (typeof input === 'object') {
    const width = Number(input.width)
    const height = Number(input.height)
    if (Number.isFinite(width) && Number.isFinite(height) && width >= 100 && height >= 100) {
      return `${Math.round(width)}×${Math.round(height)}`
    }
    return ''
  }
  const match = String(input).trim().match(/^(\d{3,5})\s*[x×X]\s*(\d{3,5})$/)
  if (!match) return ''
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 100 || height < 100) return ''
  return `${width}×${height}`
}

export function normalizeAutoFlaskAlignmentRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const mode = AUTO_FLASK_ALIGNMENT_MODES.includes(raw.mode) ? raw.mode : ''
  if (!mode) return null
  const resolution = formatAutoFlaskResolution(raw.resolution)
  let verifiedAt = ''
  if (raw.verifiedAt !== undefined && raw.verifiedAt !== null && raw.verifiedAt !== '') {
    const parsed = typeof raw.verifiedAt === 'number'
      ? new Date(raw.verifiedAt)
      : new Date(String(raw.verifiedAt))
    if (!Number.isNaN(parsed.getTime())) {
      verifiedAt = parsed.toISOString()
    }
  }
  return {
    mode,
    resolution,
    verifiedAt
  }
}

export function createDefaultAutoFlaskSlots() {
  return AUTO_FLASK_DEFAULT_KEYS.map((key, index) => ({
    index,
    enabled: false,
    key,
    group: 'independent'
  }))
}

export function createDefaultAutoFlask() {
  return {
    scanIntervalMs: 25,
    calibration: null,
    calibrationsByServer: {
      cn: null,
      international: null
    },
    alignmentRecordsByServer: {
      cn: null,
      international: null
    },
    slots: createDefaultAutoFlaskSlots()
  }
}

export function getAutoFlaskServerCalibration(autoFlask, serverId = 'cn') {
  if (!autoFlask || typeof autoFlask !== 'object') return null
  const sid = resolveAutoFlaskServerId(serverId)
  if (autoFlask.calibrationsByServer && typeof autoFlask.calibrationsByServer === 'object') {
    return normalizeFlaskBarCalibration(autoFlask.calibrationsByServer[sid])
  }
  const legacy = normalizeFlaskBarCalibration(autoFlask.calibration)
  if (!legacy) return null
  const inferred = legacy.barLeft < AUTO_FLASK_LEGACY_SERVER_SPLIT_BAR_LEFT ? 'international' : 'cn'
  return inferred === sid ? legacy : null
}

export function getAutoFlaskServerAlignmentRecord(autoFlask, serverId = 'cn') {
  if (!autoFlask || typeof autoFlask !== 'object') return null
  const sid = resolveAutoFlaskServerId(serverId)
  if (autoFlask.alignmentRecordsByServer && typeof autoFlask.alignmentRecordsByServer === 'object') {
    return normalizeAutoFlaskAlignmentRecord(autoFlask.alignmentRecordsByServer[sid])
  }
  return normalizeAutoFlaskAlignmentRecord(autoFlask.alignmentRecord)
}

export function setAutoFlaskServerAlignment(autoFlask, serverId = 'cn', {
  calibration = undefined,
  alignmentRecord = undefined
} = {}) {
  const normalized = normalizeAutoFlask(autoFlask)
  const sid = resolveAutoFlaskServerId(serverId)
  const nextCalibrations = { ...normalized.calibrationsByServer }
  const nextRecords = { ...normalized.alignmentRecordsByServer }
  if (calibration !== undefined) {
    nextCalibrations[sid] = normalizeFlaskBarCalibration(calibration)
  }
  if (alignmentRecord !== undefined) {
    nextRecords[sid] = normalizeAutoFlaskAlignmentRecord(alignmentRecord)
  }
  return {
    ...normalized,
    calibration: nextCalibrations[sid] || null,
    calibrationsByServer: nextCalibrations,
    alignmentRecordsByServer: nextRecords
  }
}

export function formatAutoFlaskAlignmentStatus({ calibration = null, alignmentRecord = null, clientRect = null } = {}) {
  const customCal = normalizeFlaskBarCalibration(calibration)
  const record = normalizeAutoFlaskAlignmentRecord(alignmentRecord)
  const resolution = formatAutoFlaskResolution(clientRect) || record?.resolution || ''
  if (customCal) {
    const label = resolution ? `已对齐（自定义校准 · ${resolution}）` : '已对齐（自定义校准）'
    return { aligned: true, custom: true, resolution, label, mode: record?.mode || 'manual', record }
  }
  if (record) {
    const modeLabel = record.mode === 'auto-default' ? '自动定位' : '自定义校准'
    const label = resolution ? `已对齐（${modeLabel} · ${resolution}）` : `已对齐（${modeLabel}）`
    return { aligned: true, custom: false, resolution, label, mode: record.mode, record }
  }
  return { aligned: false, custom: false, resolution, label: '', mode: '', record: null }
}

export function createDefaultCombatAssist() {
  return {
    potionResponseVersion: COMBAT_POTION_RESPONSE_VERSION,
    autoPauseInSafeZone: true,
    potion: {
      scanIntervalMs: 20,
      maxTriggersPerSecond: 10,
      protectionCooldownMs: 300,
      health: {
        ...DEFAULT_RESOURCE,
        point: { x: 0, y: 0 },
        threshold: 60,
        keys: ['1']
      },
      mana: {
        ...DEFAULT_RESOURCE,
        point: { x: 0, y: 0 },
        threshold: 80,
        keys: [],
        recoveryCooldownMs: 2000
      }
    },
    autoFlask: createDefaultAutoFlask(),
    portal: {
      openKey: '',
      clickPoint: { x: 0, y: 0 },
      waitMs: 500
    },
    loop: {
      tickMs: 50,
      items: []
    }
  }
}

function positiveNumber(value, fallback, minimum = 1) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback
}

function isConfiguredPoint(point) {
  const x = Number(point?.x)
  const y = Number(point?.y)
  return Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)
}

function normalizeAutoFlaskGroup(value) {
  if (value === 'A' || value === 'B') return value
  return 'independent'
}

function normalizeAutoFlask(raw) {
  const defaults = createDefaultAutoFlask()
  const rawSlots = Array.isArray(raw?.slots) ? raw.slots : []
  const byIndex = new Map()
  rawSlots.forEach((entry, position) => {
    if (!entry || typeof entry !== 'object') return
    const idx = Number.isInteger(Number(entry.index)) ? Number(entry.index) : position
    if (idx >= 0 && idx < AUTO_FLASK_SLOT_COUNT && !byIndex.has(idx)) {
      byIndex.set(idx, entry)
    }
  })
  const slots = defaults.slots.map((fallbackSlot, index) => {
    const source = byIndex.get(index) || rawSlots[index]
    const rawKey = source?.key === undefined ? fallbackSlot.key : String(source.key || '').trim()
    return {
      index,
      enabled: source?.enabled === undefined ? false : Boolean(source.enabled),
      key: rawKey,
      group: normalizeAutoFlaskGroup(source?.group)
    }
  })

  const legacyCalibration = normalizeFlaskBarCalibration(raw?.calibration)
  const hasScopedCalibrations = Boolean(raw?.calibrationsByServer && typeof raw.calibrationsByServer === 'object')
  const calibrationsByServer = { cn: null, international: null }
  const healedInvalidServers = new Set()
  if (hasScopedCalibrations) {
    for (const sid of AUTO_FLASK_SERVER_IDS) {
      const rawScoped = raw.calibrationsByServer[sid]
      calibrationsByServer[sid] = normalizeFlaskBarCalibration(rawScoped)
      if (rawScoped && typeof rawScoped === 'object' && !calibrationsByServer[sid]) {
        healedInvalidServers.add(sid)
      }
    }
  } else if (legacyCalibration) {
    // 兼容老配置单份 calibration：按国服(313)/国际服(255)中点自动归属，避免跨服互相污染。
    const targetServer = legacyCalibration.barLeft < AUTO_FLASK_LEGACY_SERVER_SPLIT_BAR_LEFT ? 'international' : 'cn'
    calibrationsByServer[targetServer] = legacyCalibration
  } else if (raw?.calibration && typeof raw.calibration === 'object') {
    const rawBarLeft = Number(raw.calibration.barLeft)
    const targetServer = Number.isFinite(rawBarLeft) && rawBarLeft < AUTO_FLASK_LEGACY_SERVER_SPLIT_BAR_LEFT
      ? 'international'
      : 'cn'
    healedInvalidServers.add(targetServer)
  }

  const hasScopedRecords = Boolean(raw?.alignmentRecordsByServer && typeof raw.alignmentRecordsByServer === 'object')
  const alignmentRecordsByServer = { cn: null, international: null }
  if (hasScopedRecords) {
    for (const sid of AUTO_FLASK_SERVER_IDS) {
      const rec = normalizeAutoFlaskAlignmentRecord(raw.alignmentRecordsByServer[sid])
      // 历史超高畸形校准被自动自愈清零后，一并清除指向该失效自定义校准的旧对齐记录，避免 UI 误显示「已对齐（自定义校准）」
      alignmentRecordsByServer[sid] = (healedInvalidServers.has(sid) && rec && rec.mode !== 'auto-default') ? null : rec
    }
  } else {
    const legacyRecord = normalizeAutoFlaskAlignmentRecord(raw?.alignmentRecord)
    if (legacyRecord) {
      const targetServer = legacyCalibration && legacyCalibration.barLeft < AUTO_FLASK_LEGACY_SERVER_SPLIT_BAR_LEFT
        ? 'international'
        : 'cn'
      alignmentRecordsByServer[targetServer] = (healedInvalidServers.has(targetServer) && legacyRecord.mode !== 'auto-default')
        ? null
        : legacyRecord
    }
  }

  const compatCalibration = hasScopedCalibrations
    ? (legacyCalibration && Object.values(calibrationsByServer).some(cal => cal && JSON.stringify(cal) === JSON.stringify(legacyCalibration))
        ? legacyCalibration
        : (calibrationsByServer.cn || calibrationsByServer.international || null))
    : legacyCalibration

  return {
    scanIntervalMs: positiveNumber(raw?.scanIntervalMs, defaults.scanIntervalMs, 15),
    calibration: compatCalibration,
    calibrationsByServer,
    alignmentRecordsByServer,
    slots
  }
}

function normalizeResource(raw, defaults) {
  return {
    ...defaults,
    ...(raw || {}),
    enabled: raw?.enabled === undefined ? defaults.enabled : Boolean(raw.enabled),
    point: {
      x: Number.isFinite(Number(raw?.point?.x)) ? Number(raw.point.x) : defaults.point.x,
      y: Number.isFinite(Number(raw?.point?.y)) ? Number(raw.point.y) : defaults.point.y
    },
    threshold: Math.min(255, Math.max(0, Number(raw?.threshold ?? defaults.threshold))),
    keys: Array.isArray(raw?.keys)
      ? raw.keys.map(key => String(key).trim()).filter(Boolean)
      : defaults.keys,
    recoveryMode: raw?.recoveryMode === 'instant' ? 'instant' : 'duration',
    recoveryCooldownMs: positiveNumber(raw?.recoveryCooldownMs, defaults.recoveryCooldownMs),
    instantIntervalMs: positiveNumber(raw?.instantIntervalMs, defaults.instantIntervalMs)
  }
}

export function normalizeCombatAssist(raw = {}) {
  const defaults = createDefaultCombatAssist()
  const rawVersion = Number(raw?.potionResponseVersion)
  return {
    potionResponseVersion: Number.isInteger(rawVersion) && rawVersion > 0
      ? rawVersion
      : defaults.potionResponseVersion,
    autoPauseInSafeZone: raw?.autoPauseInSafeZone === undefined
      ? defaults.autoPauseInSafeZone
      : Boolean(raw.autoPauseInSafeZone),
    potion: {
      scanIntervalMs: positiveNumber(raw.potion?.scanIntervalMs, defaults.potion.scanIntervalMs, 10),
      maxTriggersPerSecond: positiveNumber(raw.potion?.maxTriggersPerSecond, defaults.potion.maxTriggersPerSecond),
      protectionCooldownMs: positiveNumber(raw.potion?.protectionCooldownMs, defaults.potion.protectionCooldownMs),
      health: normalizeResource(raw.potion?.health, defaults.potion.health),
      mana: normalizeResource(raw.potion?.mana, defaults.potion.mana)
    },
    autoFlask: normalizeAutoFlask(raw.autoFlask),
    portal: {
      openKey: String(raw.portal?.openKey || defaults.portal.openKey).trim(),
      clickPoint: {
        x: Number.isFinite(Number(raw.portal?.clickPoint?.x)) ? Number(raw.portal.clickPoint.x) : defaults.portal.clickPoint.x,
        y: Number.isFinite(Number(raw.portal?.clickPoint?.y)) ? Number(raw.portal.clickPoint.y) : defaults.portal.clickPoint.y
      },
      waitMs: positiveNumber(raw.portal?.waitMs, defaults.portal.waitMs, 0)
    },
    loop: {
      tickMs: positiveNumber(raw.loop?.tickMs, defaults.loop.tickMs, 10),
      items: Array.isArray(raw.loop?.items)
        ? raw.loop.items
          .map(item => ({
            id: String(item?.id || '').trim(),
            key: String(item?.key || '').trim(),
            intervalMs: positiveNumber(item?.intervalMs, 1000, 100),
            enabled: item?.enabled === undefined ? true : Boolean(item.enabled)
          }))
          .filter(item => Boolean(item.key))
        : []
    }
  }
}

export function migrateLegacyCombatAssist(raw) {
  const normalized = normalizeCombatAssist(raw)
  const defaults = createDefaultCombatAssist()
  // 旧版本生命/魔力默认开启；升级到统一启停后，仅关闭从未配置过坐标与按键的默认开启项，避免阻塞仅使用循环按键的用户。
  if (raw && typeof raw === 'object' && !Object.hasOwn(raw, 'autoPauseInSafeZone')) {
    for (const key of ['health', 'mana']) {
      const resource = normalized.potion[key]
      if (resource.enabled && !isConfiguredPoint(resource.point) && resource.keys.length === 0) {
        resource.enabled = false
      }
    }
  }
  // 平滑升级旧版本较慢的默认喝药响应参数，仅替换仍等于旧默认值的项，保留用户自定义配置。
  if (raw && typeof raw === 'object' && Number(raw.potionResponseVersion) !== COMBAT_POTION_RESPONSE_VERSION) {
    if (normalized.potion.scanIntervalMs === LEGACY_POTION_DEFAULTS.scanIntervalMs) {
      normalized.potion.scanIntervalMs = defaults.potion.scanIntervalMs
    }
    if (normalized.potion.maxTriggersPerSecond === LEGACY_POTION_DEFAULTS.maxTriggersPerSecond) {
      normalized.potion.maxTriggersPerSecond = defaults.potion.maxTriggersPerSecond
    }
    if (normalized.potion.protectionCooldownMs === LEGACY_POTION_DEFAULTS.protectionCooldownMs) {
      normalized.potion.protectionCooldownMs = defaults.potion.protectionCooldownMs
    }
    if (normalized.potion.health.recoveryCooldownMs === LEGACY_POTION_DEFAULTS.healthRecoveryCooldownMs) {
      normalized.potion.health.recoveryCooldownMs = defaults.potion.health.recoveryCooldownMs
    }
    for (const key of ['health', 'mana']) {
      if (normalized.potion[key].instantIntervalMs === LEGACY_POTION_DEFAULTS.instantIntervalMs) {
        normalized.potion[key].instantIntervalMs = defaults.potion[key].instantIntervalMs
      }
    }
    normalized.potionResponseVersion = COMBAT_POTION_RESPONSE_VERSION
  }
  return normalized
}

export function hasEnabledPotionResource(config = {}) {
  return Boolean(config?.potion?.health?.enabled || config?.potion?.mana?.enabled)
}

export function hasEnabledAutoFlaskSlot(config = {}) {
  return (config?.autoFlask?.slots || []).some(slot => Boolean(slot?.enabled))
}

export function hasEnabledPotionEngineTask(config = {}) {
  return hasEnabledPotionResource(config) || hasEnabledAutoFlaskSlot(config)
}

export function hasEnabledLoopItem(config = {}) {
  return (config?.loop?.items || []).some(item => Boolean(item?.enabled && String(item?.key || '').trim()))
}

export function findAutoFlaskLoopKeyConflicts(config = {}) {
  const autoKeys = new Map()
  for (const slot of config?.autoFlask?.slots || []) {
    if (!slot?.enabled) continue
    const rawKey = String(slot?.key || '').trim()
    if (!rawKey) continue
    const norm = rawKey.toLowerCase()
    if (!autoKeys.has(norm)) autoKeys.set(norm, rawKey)
  }
  if (!autoKeys.size) return []
  const conflicts = []
  const seen = new Set()
  for (const item of config?.loop?.items || []) {
    if (!item?.enabled) continue
    const rawKey = String(item?.key || '').trim()
    if (!rawKey) continue
    const norm = rawKey.toLowerCase()
    if (autoKeys.has(norm) && !seen.has(norm)) {
      seen.add(norm)
      conflicts.push(autoKeys.get(norm))
    }
  }
  return conflicts
}

export function isCombatSafeZoneArea(areaId) {
  const id = String(areaId || '').trim()
  if (!id) return false
  const compactId = id.replace(/\s+/g, '')
  if (COMBAT_OVERRIDE_AREA_IDS.has(id) || COMBAT_OVERRIDE_AREA_IDS.has(compactId)) return false
  if (SAFE_ZONE_AREA_IDS.has(id) || SAFE_ZONE_AREA_IDS.has(compactId)) return true
  const area = classifyArea(id)
  return area.type === 'town' || area.type === 'hideout'
}

export function createDefaultCombatAreaGate() {
  return {
    paused: false,
    reason: 'disabled',
    areaName: '',
    areaId: '',
    warning: ''
  }
}

export function evaluateCombatAreaGate({
  enabled = true,
  clientState = 'stopped',
  gameState = 'unknown',
  gameStateReason = '',
  areaId = '',
  playerDead = false
} = {}) {
  if (playerDead) {
    const area = areaId ? classifyArea(areaId) : null
    return {
      paused: true,
      reason: 'player-dead',
      areaName: area?.areaName || '',
      areaId: area?.areaId || String(areaId || '').trim(),
      warning: ''
    }
  }
  if (!enabled) {
    return createDefaultCombatAreaGate()
  }
  if (!['started', 'resyncing'].includes(clientState)) {
    return {
      paused: false,
      reason: 'log-unavailable',
      areaName: '',
      areaId: '',
      warning: 'Client.txt 日志监听未就绪，安全区自动暂停暂未生效'
    }
  }
  if (gameState === 'disconnected') {
    const isLogout = gameStateReason === 'logout'
    return {
      paused: true,
      reason: isLogout ? 'logout' : 'disconnected',
      areaName: '',
      areaId: '',
      warning: ''
    }
  }
  if (gameState === 'loading') {
    const area = areaId ? classifyArea(areaId) : null
    return {
      paused: true,
      reason: 'loading',
      areaName: area?.areaName || '',
      areaId: area?.areaId || String(areaId || '').trim(),
      warning: ''
    }
  }
  if (gameState === 'in-game' && String(areaId || '').trim()) {
    const area = classifyArea(areaId)
    if (isCombatSafeZoneArea(area.areaId)) {
      return {
        paused: true,
        reason: 'safe-zone',
        areaName: area.areaName || '安全区',
        areaId: area.areaId,
        warning: ''
      }
    }
    return {
      paused: false,
      reason: 'combat-area',
      areaName: area.areaName || '',
      areaId: area.areaId,
      warning: ''
    }
  }
  return {
    paused: false,
    reason: 'area-unknown',
    areaName: '',
    areaId: '',
    warning: '尚未识别当前游戏区域，安全区自动暂停暂未生效'
  }
}

export function formatCombatAreaGateStatus(areaGate = {}) {
  if (!areaGate?.paused) return ''
  if (areaGate.reason === 'player-dead') return '角色已死亡（复活后自动恢复）'
  if (areaGate.reason === 'safe-zone') {
    return areaGate.areaName ? `安全区暂停（${areaGate.areaName}）` : '安全区暂停'
  }
  if (areaGate.reason === 'loading') return '过图加载中'
  if (areaGate.reason === 'logout') return '已退回登录/选角'
  if (areaGate.reason === 'disconnected') return '游戏已断开'
  return '已暂停'
}

export function validateAutoFlaskAssist(config = {}) {
  const errors = []
  const enabledSlots = (config.autoFlask?.slots || []).filter(slot => slot?.enabled)
  if (!enabledSlots.length) {
    errors.push('请至少启用一个自动喝药槽位')
  } else {
    const blankSlot = enabledSlots.find(slot => !String(slot?.key || '').trim())
    if (blankSlot) {
      errors.push(`自动喝药槽位 ${Number(blankSlot.index) + 1} 按键未配置`)
    }
  }
  return { isValid: errors.length === 0, errors }
}

export function validatePotionEngineConfig(config = {}) {
  const errors = []
  const passiveEnabled = hasEnabledPotionResource(config)
  const autoFlaskEnabled = hasEnabledAutoFlaskSlot(config)
  if (!passiveEnabled && !autoFlaskEnabled) {
    errors.push('请至少启用一项被动喝药或自动喝药槽位')
    return { isValid: false, errors }
  }
  if (passiveEnabled) {
    errors.push(...validatePotionAssist(config).errors)
  }
  if (autoFlaskEnabled) {
    errors.push(...validateAutoFlaskAssist(config).errors)
  }
  return { isValid: errors.length === 0, errors }
}

export function validatePotionAssist(config = {}) {
  const errors = []
  const resources = [
    ['health', '生命药剂'],
    ['mana', '魔力药剂']
  ]
  const enabledResources = resources.filter(([key]) => config.potion?.[key]?.enabled)

  if (!enabledResources.length) errors.push('请至少启用一项生命或魔力检测')

  for (const [key, label] of enabledResources) {
    const resource = config.potion[key]
    if (!isConfiguredPoint(resource.point)) {
      errors.push(`${label}检测坐标未配置`)
    }
    if (!Array.isArray(resource.keys) || resource.keys.length === 0) {
      errors.push(`${label}按键序列未配置`)
    }
  }

  return { isValid: errors.length === 0, errors }
}

export function validateLoopAssist(config = {}) {
  const errors = []
  const enabledItems = (config.loop?.items || []).filter(item => item.enabled)
  if (!enabledItems.length) {
    errors.push('请至少添加一个启用的循环按键')
  } else if (enabledItems.some(item => !String(item.key || '').trim())) {
    errors.push('存在已启用但未设置按键的循环项')
  }
  return { isValid: errors.length === 0, errors }
}

export function validatePortalAssist(config = {}) {
  const errors = []
  if (!String(config.portal?.openKey || '').trim()) errors.push('回城按键未配置')
  if (!isConfiguredPoint(config.portal?.clickPoint)) errors.push('回城点击坐标未配置')
  return { isValid: errors.length === 0, errors }
}

export function validateCombatAssist(config = {}) {
  const errors = []
  const potionEnabled = hasEnabledPotionResource(config)
  const autoFlaskEnabled = hasEnabledAutoFlaskSlot(config)
  const enabledLoopItems = (config.loop?.items || []).filter(item => item.enabled)
  const loopEnabled = enabledLoopItems.length > 0

  if (!potionEnabled && !autoFlaskEnabled && !loopEnabled) {
    errors.push('请至少开启一项被动喝药、自动喝药或主动触发')
    return { isValid: false, errors }
  }

  if (potionEnabled) {
    const potionValidation = validatePotionAssist(config)
    errors.push(...potionValidation.errors)
  }

  if (autoFlaskEnabled) {
    const autoFlaskValidation = validateAutoFlaskAssist(config)
    errors.push(...autoFlaskValidation.errors)
  }

  if (loopEnabled) {
    if (enabledLoopItems.some(item => !String(item.key || '').trim())) {
      errors.push('存在已启用但未设置按键的主动触发项')
    }
  }

  return { isValid: errors.length === 0, errors }
}
