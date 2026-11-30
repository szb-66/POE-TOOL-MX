import { serverStorage as localStorage } from '../../../shared/serverStorage.js'
import { PUZZLE_TYPES, maskForType } from '../../domains/puzzle/solver.js'
import {
  normalizePuzzleOrientation,
  normalizePuzzleSettings
} from '../../../shared/puzzleConfig.js'
import { BORDER_EDGE_IDS } from '../../../shared/chartEdgeGeometry.js'
import { BORDER_CHART_MODS } from '../../../shared/chartModsData.js'
import { CONFIGURATION_ACTIONS } from '../../domains/configurationGuide/configurationIssues.js'

export const STORAGE_KEY = 'puzzleSettings'
export const SLOT_COUNT = 60

export function configurationAwarePuzzleError(value, { actionId, page } = {}) {
  const error = value && typeof value === 'object'
    ? { ...value }
    : { code: 'PUZZLE_OPERATION_FAILED', message: String(value || '海图操作失败') }
  const code = String(error.code || '')
  const normalizedPage = [1, 2].includes(Number(page ?? error.page)) ? Number(page ?? error.page) : null
  if (code === 'EMPTY_GRID_UNCERTAIN') {
    Object.assign(error, { failureCode: 'REGION_GEOMETRY_CHANGED', configurationIssueId: 'puzzle.inventory-region' })
  } else if (code === 'TAB_SWITCH_FAILED' || code === 'DUPLICATE_INVENTORY_PAGE') {
    Object.assign(error, {
      failureCode: 'TAB_SWITCH_FAILED',
      configurationIssueId: normalizedPage ? `puzzle.tab.${normalizedPage}` : ''
    })
  } else if (['TARGET_MISMATCH', 'FINAL_VERIFICATION_FAILED'].includes(code)) {
    Object.assign(error, { failureCode: code, configurationIssueId: 'puzzle.atlas-region' })
  } else if (['REGION_INVALID', 'REGION_GEOMETRY_CHANGED'].includes(code)) {
    Object.assign(error, {
      failureCode: code,
      configurationIssueId: actionId === CONFIGURATION_ACTIONS.border ? 'puzzle.atlas-region' : 'puzzle.inventory-region'
    })
  }
  error.configurationActionId = actionId || error.configurationActionId || ''
  return error
}

export function slotKey(slot) {
  return `${Number(slot?.page)}:${Number(slot?.row)}:${Number(slot?.column)}`
}

export function captureCellKey(page, row, column) {
  return `${Number(page)}:${Number(row)}:${Number(column)}`
}

export function normalizeLockedSlots(value) {
  const unique = new Map()
  for (const candidate of Array.isArray(value) ? value : []) {
    const page = Number(candidate?.page)
    const row = Number(candidate?.row)
    const column = Number(candidate?.column)
    if (![page, row, column].every(Number.isInteger)) continue
    if (![1, 2].includes(page) || row < 0 || row >= 10 || column < 0 || column >= 6) continue
    unique.set(`${page}:${row}:${column}`, { page, row, column })
  }
  return [...unique.values()].sort((left, right) => (
    left.page - right.page || left.row - right.row || left.column - right.column
  ))
}

export function emptySlots(page = 1) {
  return Array.from({ length: SLOT_COUNT }, (_, index) => ({
    page,
    row: Math.floor(index / 6),
    column: index % 6,
    candidate: false,
    occupied: false,
    type: null,
    typeSource: null,
    shapeLabel: '',
    orientation: 0,
    confidence: 0,
    directionConfidence: 0,
    corrected: false,
    uncertain: false,
    mods: null
  }))
}

export function emptyEdges() {
  return Object.fromEntries(BORDER_EDGE_IDS.map(id => [id, { id, status: 'unknown', mod: null, confidence: 0, rawTexts: [] }]))
}

export function normalizeRecognizedMod(value) {
  if (!value || !Array.isArray(value.lines)) return null
  const lines = value.lines.filter(line => typeof line === 'string')
  if (!lines.length) return null
  const mod = { lines }
  if (Number.isFinite(Number(value.tier))) mod.tier = Number(value.tier)
  if (['prefix', 'suffix', 'legendary'].includes(value.affixType)) mod.affixType = value.affixType
  if (Array.isArray(value.tags)) mod.tags = value.tags.filter(tag => typeof tag === 'string')
  return mod
}

export function normalizeSlotMods(value) {
  if (!value) return null
  const mod = normalizeRecognizedMod(value.mod)
  const status = value.status === 'unveiled' ? 'unveiled' : value.status === 'matched' && mod ? 'matched' : 'unknown'
  return {
    status,
    mod,
    confidence: Math.max(0, Math.min(1, Number(value.confidence) || 0)),
    rawText: typeof value.rawText === 'string' ? value.rawText.slice(0, 600) : ''
  }
}

export function normalizeBorderMods(value) {
  const edges = emptyEdges()
  if (!value || typeof value !== 'object') return edges
  for (const id of BORDER_EDGE_IDS) {
    const entry = value[id]
    if (!entry) continue
    const mod = normalizeRecognizedMod(entry.mod)
    edges[id] = {
      id,
      status: entry.status === 'matched' && mod ? 'matched' : 'unknown',
      mod,
      confidence: Math.max(0, Math.min(1, Number(entry.confidence) || 0)),
      rawTexts: Array.isArray(entry.rawTexts)
        ? entry.rawTexts.filter(line => typeof line === 'string').slice(0, 20).map(line => line.slice(0, 600))
        : []
    }
  }
  return edges
}

export function emptyInventoryPage(page) {
  return { page, recognized: false, slots: emptySlots(page), warnings: [], gridConfidence: null }
}

export function slotSignature(slots = []) {
  return slots.map(slot => slot?.occupied
    ? `${slot.type}:${Number(slot.orientation || 0)}`
    : slot?.candidate ? `?:${slot.typeSource || 'unresolved'}` : '-').join('|')
}

export function emptyResult() {
  return { score: null, rewardScore: null, rewardDataAvailable: false, strategy: 'balanced', effectiveStrategy: null, totalOptimalCount: 0, solutions: [], truncated: false, error: '' }
}

export function normalizeSlots(value, page = 1) {
  const byPosition = new Map((Array.isArray(value) ? value : []).map(slot => [`${slot.row}:${slot.column}`, slot]))
  return emptySlots(page).map(fallback => {
    const slot = byPosition.get(`${fallback.row}:${fallback.column}`)
    const rawOccupied = Boolean(slot?.occupied && PUZZLE_TYPES.includes(slot.type))
    const rawTypeSource = typeof slot?.typeSource === 'string' ? slot.typeSource : null
    const typeSource = rawTypeSource || (slot?.corrected ? 'manual' : (rawOccupied ? 'legacy-unverified' : null))
    const occupied = Boolean(rawOccupied && ['copy', 'manual'].includes(typeSource))
    const candidate = Boolean(slot?.candidate || rawOccupied) && typeSource !== 'calibration-empty'
    const orientation = occupied ? normalizePuzzleOrientation(slot.type, slot?.orientation) : 0
    return {
      page,
      row: fallback.row,
      column: fallback.column,
      candidate,
      occupied,
      type: occupied ? slot.type : null,
      typeSource,
      shapeLabel: typeof slot?.shapeLabel === 'string' ? slot.shapeLabel.slice(0, 80) : '',
      orientation,
      mask: occupied ? maskForType(slot.type, orientation) : 0,
      confidence: Math.max(0, Math.min(1, Number(slot?.confidence) || 0)),
      directionConfidence: Math.max(0, Math.min(1, Number(slot?.directionConfidence ?? slot?.orientationConfidence) || 0)),
      calibrated: Boolean(slot?.calibrated),
      calibrationSimilarity: Math.max(0, Math.min(1, Number(slot?.calibrationSimilarity) || 0)),
      corrected: Boolean(slot?.corrected),
      uncertain: Boolean(slot?.uncertain || (rawOccupied && !occupied)),
      mods: occupied || candidate ? normalizeSlotMods(slot?.mods) : null
    }
  })
}

export const BORDER_MODS_BY_LINES = new Map(BORDER_CHART_MODS
  .filter(mod => Array.isArray(mod.lines) && mod.lines.length)
  .map(mod => [JSON.stringify(mod.lines), normalizeRecognizedMod(mod)]))

export function normalizeDirectionCandidates(value) {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(PUZZLE_TYPES.flatMap(type => {
    const direction = value[type]
    if (!direction) return []
    const orientation = normalizePuzzleOrientation(type, direction.orientation)
    return [[type, {
      mask: maskForType(type, orientation),
      orientation,
      confidence: Math.max(0, Math.min(1, Number(direction.confidence) || 0)),
      uncertain: Boolean(direction.uncertain),
      calibrated: Boolean(direction.calibrated),
      calibrationSimilarity: Math.max(0, Math.min(1, Number(direction.calibrationSimilarity) || 0))
    }]]
  }))
}

export function normalizeInventoryPage(value, page) {
  if (!value || value.recognized !== true || !Array.isArray(value.slots)) return emptyInventoryPage(page)
  const gridConfidence = value.gridConfidence == null ? null : Number(value.gridConfidence)
  return {
    page,
    recognized: true,
    slots: normalizeSlots(value.slots, page),
    warnings: Array.isArray(value.warnings)
      ? value.warnings.flatMap(warning => typeof warning === 'string'
        ? [warning.slice(0, 300)]
        : typeof warning?.message === 'string' ? [{ message: warning.message.slice(0, 300) }] : []).slice(0, SLOT_COUNT)
      : [],
    gridConfidence: Number.isFinite(gridConfidence) ? Math.max(0, Math.min(1, gridConfidence)) : null
  }
}

export function normalizeInventoryPages(value = {}) {
  return Object.fromEntries([1, 2].map(page => [page, normalizeInventoryPage(value?.[page] ?? value?.[String(page)], page)]))
}

export function loadPuzzleSettings() {
  const defaults = () => ({
    ...normalizePuzzleSettings(),
    inventoryPages: normalizeInventoryPages(),
    lockedSlots: [],
    edges: emptyEdges(),
    edgesRecognized: false
  })
  if (!localStorage.available()) return defaults()
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    const hasStoredEdges = value?.edges && typeof value.edges === 'object' &&
      BORDER_EDGE_IDS.every(id => Object.hasOwn(value.edges, id))
    return {
      ...normalizePuzzleSettings(value),
      inventoryPages: normalizeInventoryPages(value?.inventoryPages),
      lockedSlots: normalizeLockedSlots(value?.lockedSlots),
      edges: normalizeBorderMods(value?.edges),
      edgesRecognized: Boolean(value?.edgesRecognized && hasStoredEdges)
    }
  } catch (error) {
    console.warn('[puzzle] 解析本地海图配置失败，已降级为默认值:', error)
    return defaults()
  }
}

export function persistPuzzleSettings(payload) {
  if (!localStorage.available()) return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch (error) {
    console.warn('[puzzle] 保存本地海图配置失败:', error)
  }
}
