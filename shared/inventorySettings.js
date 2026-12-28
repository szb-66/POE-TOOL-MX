import { normalizeHudRelativeMeta } from './hudRelativeMeta.js'

export const EMPTY_SLOT_THRESHOLD = Object.freeze({
  min: 1,
  max: 60,
  default: 5
})

export const INVENTORY_LAYOUT = Object.freeze({
  nativeColumns: 12,
  rows: 5,
  minExtraColumns: 1,
  maxExtraColumns: 6,
  defaultExtraColumns: 6
})

// PoE 原生 12×5 背包单格接近 1:1 正方形；[0.88, 1.12] 既容忍正常框选的像素手抖，
// 又能拦截国服左侧额外小背包（14~18×5 -> 比例 >= 1.17）或连带框入上方装备栏（比例 <= 0.83）。
export const INVENTORY_SLOT_ASPECT_RATIO = Object.freeze({
  min: 0.88,
  max: 1.12
})

export function normalizeEmptySlotThreshold(value) {
  if (value == null || value === '' || typeof value === 'boolean') return EMPTY_SLOT_THRESHOLD.default
  const number = Number(value)
  if (!Number.isFinite(number)) return EMPTY_SLOT_THRESHOLD.default
  return Math.min(EMPTY_SLOT_THRESHOLD.max, Math.max(EMPTY_SLOT_THRESHOLD.min, Math.trunc(number)))
}

export function normalizeInventoryRegion(region) {
  if (!region || typeof region !== 'object') return null
  const rawLeft = Number(region.left)
  const rawTop = Number(region.top)
  const rawRight = Number(region.right)
  const rawBottom = Number(region.bottom)
  if (![rawLeft, rawTop, rawRight, rawBottom].every(Number.isFinite)) return null
  const left = Math.round(Math.min(rawLeft, rawRight))
  const top = Math.round(Math.min(rawTop, rawBottom))
  const right = Math.round(Math.max(rawLeft, rawRight))
  const bottom = Math.round(Math.max(rawTop, rawBottom))
  if (right <= left || bottom <= top) return null
  const relative = normalizeHudRelativeMeta(region.relative, { requireSize: true })
  return {
    left,
    top,
    right,
    bottom,
    ...(relative ? { relative } : {})
  }
}

export function validateInventoryGridRegion(region) {
  const normalized = normalizeInventoryRegion(region)
  if (!normalized) {
    return {
      valid: false,
      code: 'INVALID_REGION',
      error: '选区无法换算背包网格，请重新框选右侧原生 12×5（60 格）背包外框',
      ratio: null,
      grid: null
    }
  }
  const width = normalized.right - normalized.left
  const height = normalized.bottom - normalized.top
  const rawSlotW = width / INVENTORY_LAYOUT.nativeColumns
  const rawSlotH = height / INVENTORY_LAYOUT.rows
  const slotSize = {
    w: Math.round(rawSlotW),
    h: Math.round(rawSlotH)
  }
  if (rawSlotW <= 0 || rawSlotH <= 0 || slotSize.w <= 0 || slotSize.h <= 0) {
    return {
      valid: false,
      code: 'INVALID_REGION',
      error: '选区过小，无法换算背包网格，请重新框选右侧原生 12×5（60 格）背包外框',
      ratio: null,
      grid: null
    }
  }
  const ratio = rawSlotW / rawSlotH
  if (ratio < INVENTORY_SLOT_ASPECT_RATIO.min || ratio > INVENTORY_SLOT_ASPECT_RATIO.max) {
    return {
      valid: false,
      code: 'ASPECT_RATIO_INVALID',
      error: `单格宽高比例异常（当前约 ${Math.round(rawSlotW)}×${Math.round(rawSlotH)}，宽高比 ${ratio.toFixed(2)}），请仅框选右侧原生 12×5（60 格）背包外框，不要包含国服左侧额外小背包或上方装备栏`,
      ratio,
      grid: null
    }
  }
  return {
    valid: true,
    code: '',
    error: '',
    ratio,
    grid: {
      startPos: {
        x: Math.round(normalized.left + rawSlotW / 2),
        y: Math.round(normalized.top + rawSlotH / 2)
      },
      slotSize,
      region: normalized
    }
  }
}

export function deriveInventoryGridFromRegion(region) {
  const validation = validateInventoryGridRegion(region)
  return validation.valid ? validation.grid : null
}

export function computeInventorySlotCenter(
  inventory,
  col,
  row,
  { cols = INVENTORY_LAYOUT.nativeColumns, rows = INVENTORY_LAYOUT.rows } = {}
) {
  const safeCols = Math.max(1, Math.trunc(Number(cols) || INVENTORY_LAYOUT.nativeColumns))
  const safeRows = Math.max(1, Math.trunc(Number(rows) || INVENTORY_LAYOUT.rows))
  const region = normalizeInventoryRegion(inventory?.region)
  if (region) {
    return {
      x: Math.round(region.left + (Number(col) + 0.5) * (region.right - region.left) / safeCols),
      y: Math.round(region.top + (Number(row) + 0.5) * (region.bottom - region.top) / safeRows)
    }
  }
  const startX = Number(inventory?.startPos?.x ?? inventory?.startX ?? 0)
  const startY = Number(inventory?.startPos?.y ?? inventory?.startY ?? 0)
  const offsetX = Number(inventory?.slotSize?.w ?? inventory?.offsetX ?? 0)
  const offsetY = Number(inventory?.slotSize?.h ?? inventory?.offsetY ?? 0)
  return {
    x: Math.round(startX + Number(col) * offsetX),
    y: Math.round(startY + Number(row) * offsetY)
  }
}

export function resolveInventoryPreviewRegion(
  inventory,
  { cols = INVENTORY_LAYOUT.nativeColumns, rows = INVENTORY_LAYOUT.rows } = {}
) {
  const direct = normalizeInventoryRegion(inventory?.region)
  if (direct) return direct
  const startX = Number(inventory?.startPos?.x)
  const startY = Number(inventory?.startPos?.y)
  const slotW = Number(inventory?.slotSize?.w)
  const slotH = Number(inventory?.slotSize?.h)
  if (
    !Number.isFinite(startX) || !Number.isFinite(startY) ||
    !Number.isFinite(slotW) || !Number.isFinite(slotH) ||
    (startX === 0 && startY === 0) || slotW <= 0 || slotH <= 0
  ) {
    return null
  }
  const safeCols = Math.max(1, Math.trunc(Number(cols) || INVENTORY_LAYOUT.nativeColumns))
  const safeRows = Math.max(1, Math.trunc(Number(rows) || INVENTORY_LAYOUT.rows))
  const left = Math.round(startX - slotW / 2)
  const top = Math.round(startY - slotH / 2)
  return {
    left,
    top,
    right: Math.round(left + slotW * safeCols),
    bottom: Math.round(top + slotH * safeRows)
  }
}
