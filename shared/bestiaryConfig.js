/**
 * Purpose: 魔物园自动取件（猎魔笔记批量封印取出入包）共享配置归一化与前置校验纯函数。
 */
import { normalizeInventoryRegion } from './inventorySettings.js'
import { estimateBestiaryFirstCardPoint } from './poeHudGeometry.js'

export const BESTIARY_DETECTION_MODES = Object.freeze(['default', 'custom'])
export const BESTIARY_CLICK_POINT_MODES = Object.freeze(['default', 'custom'])

function finiteNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

export function normalizeBestiaryClickPoint(point) {
  if (!point || typeof point !== 'object') return null
  const x = Math.round(finiteNumber(point.x))
  const y = Math.round(finiteNumber(point.y))
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (x <= 0 && y <= 0) return null
  return { x, y }
}

export function createDefaultBestiarySettings() {
  return {
    enabled: false,
    detectionMode: 'default',
    clickPointMode: 'default',
    customClickPoint: null
  }
}

export function normalizeBestiarySettings(raw = {}) {
  const detectionMode = raw?.detectionMode === 'custom' ? 'custom' : 'default'
  const customClickPoint = normalizeBestiaryClickPoint(raw?.customClickPoint)
  const clickPointMode = raw?.clickPointMode === 'custom' && customClickPoint ? 'custom' : 'default'
  return {
    enabled: Boolean(raw?.enabled),
    detectionMode,
    clickPointMode,
    customClickPoint
  }
}

export function isInventoryCalibratedForBestiary(inventory) {
  if (!inventory || typeof inventory !== 'object') return false
  const region = normalizeInventoryRegion(inventory.region)
  if (region) return true
  const startX = finiteNumber(inventory.startPos?.x)
  const startY = finiteNumber(inventory.startPos?.y)
  const slotW = finiteNumber(inventory.slotSize?.w)
  const slotH = finiteNumber(inventory.slotSize?.h)
  return Number.isFinite(startX) && Number.isFinite(startY) &&
    Number.isFinite(slotW) && Number.isFinite(slotH) &&
    slotW >= 8 && slotH >= 8 && (startX > 0 || startY > 0)
}

export function hasCustomBestiaryTemplate(templates = {}) {
  const title = String(templates?.bestiaryBookmarkTitle || '').trim()
  const region = templates?.bestiaryBookmarkRegion || {}
  const left = finiteNumber(region.left)
  const top = finiteNumber(region.top)
  const right = finiteNumber(region.right)
  const bottom = finiteNumber(region.bottom)
  return Boolean(title) && Number.isFinite(left) && Number.isFinite(top) &&
    Number.isFinite(right) && Number.isFinite(bottom) && right > left && bottom > top
}

/**
 * 校验魔物园自动取件前置配置：
 * - 强依赖已有 12×5 背包网格校准；
 * - 自定义识别模式要求已框选自定义识别模板；
 * - 自定义点击点模式要求有效坐标。
 */
export function validateBestiaryConfiguration({ settings = {}, inventory = null, templates = {} } = {}) {
  const normalized = normalizeBestiarySettings(settings)
  if (!isInventoryCalibratedForBestiary(inventory)) {
    return {
      ready: false,
      reason: '请先校准 12×5 背包网格区域，再启用魔物园自动取件',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'inventory.grid'
    }
  }
  if (normalized.detectionMode === 'custom' && !hasCustomBestiaryTemplate(templates)) {
    return {
      ready: false,
      reason: '自定义识别模式尚未框选猎魔笔记识别区域，请先框选或切回默认推荐识别区域',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'template.bestiary-bookmark'
    }
  }
  if (normalized.clickPointMode === 'custom' && !normalized.customClickPoint) {
    return {
      ready: false,
      reason: '自定义执行坐标无效，请重新拾取或恢复默认位置',
      failureCode: 'CONFIGURATION_MISSING',
      configurationIssueId: 'bestiary.click-point'
    }
  }
  return { ready: true, reason: '', failureCode: '', configurationIssueId: '' }
}

/**
 * 计算实际执行点击坐标：自定义优先，默认按游戏客户区推算列表左上角第 1 张魔物卡片中心。
 */
export function resolveBestiaryClickPoint({ settings = {}, gameBounds = null } = {}) {
  const normalized = normalizeBestiarySettings(settings)
  if (normalized.clickPointMode === 'custom' && normalized.customClickPoint) {
    return {
      mode: 'custom',
      x: normalized.customClickPoint.x,
      y: normalized.customClickPoint.y,
      region: null
    }
  }
  const estimated = estimateBestiaryFirstCardPoint(gameBounds)
  if (!estimated) return null
  return {
    mode: 'default',
    x: estimated.x,
    y: estimated.y,
    region: estimated.region
  }
}

export const BESTIARY_SUCCESS_STOP_REASONS = Object.freeze(['inventory-full', 'list-empty', 'completed'])
export const BESTIARY_WARNING_STOP_REASONS = Object.freeze([
  'seal-unconfirmed',
  'seal-failed-or-empty',
  'place-unconfirmed',
  'inventory-not-open',
  'bestiary-not-open',
  'game-not-foreground',
  'no-empty-slots'
])

export function getBestiaryStopAlertType(status = '', reason = '') {
  const key = String(reason || '').trim()
  if (String(status || '').trim() === 'completed' && BESTIARY_SUCCESS_STOP_REASONS.includes(key)) {
    return 'success'
  }
  return 'warning'
}

export function formatBestiaryStopReason(reason = '') {
  const key = String(reason || '').trim()
  if (!key) return ''
  return ({
    'inventory-full': '背包可用空位已全部放满，已自动停止',
    'no-empty-slots': '背包当前没有可用空位，请先清理背包后再试',
    'inventory-not-open': '未检测到右侧道具背包开启，请先按 I 打开背包后再试',
    'bestiary-not-open': '未检测到猎魔笔记界面，取件已安全停止',
    'list-empty': '魔物列表已取空，已自动停止',
    'seal-unconfirmed': '未确认魔物封印入包，已安全停止以避免掉落，请检查是否位于魔物园、网络延迟与执行坐标',
    'seal-failed-or-empty': '未检测到魔物入包，请确认已传送至魔物园、列表非空且执行坐标准确',
    'place-unconfirmed': '放入背包未确认落稳，已停止以避免粘球误点，请检查鼠标与背包后重试',
    'game-not-foreground': '游戏窗口不在前台，取件已安全停止',
    'user': '已手动停止魔物园取件',
    'user-stopped': '已手动停止魔物园取件',
    'shortcut': '已通过急停快捷键停止魔物园取件',
    'disabled': '已关闭魔物园自动取件',
    'completed': '魔物园取件已完成'
  })[key] || `魔物园取件已停止：${key}`
}
