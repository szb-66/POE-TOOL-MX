import { electronApi } from '../../api/electron.js'
import { PUZZLE_TYPES, maskForType } from '../../domains/puzzle/solver.js'
import { normalizePuzzleOrientation } from '../../../shared/puzzleConfig.js'
import { captureCellKey, normalizeDirectionCandidates, slotKey } from './stateNormalizers.js'

export function createPuzzleCalibrationActions({
  inventoryPages,
  calibrationSamples,
  captureCells,
  pendingCorrections,
  solutionIndex,
  persistRegions,
  recompute
}) {
  function rememberCaptureCells(page, rawSlots) {
    const prefix = `${Number(page)}:`
    const retained = Object.fromEntries(Object.entries(captureCells.value).filter(([key]) => !key.startsWith(prefix)))
    for (const slot of rawSlots || []) {
      const key = captureCellKey(page, slot.row, slot.column)
      retained[key] = {
        tileDataUrl: typeof slot.tileDataUrl === 'string' ? slot.tileDataUrl : '',
        featureVector: Array.isArray(slot.calibrationFeature) ? slot.calibrationFeature : [],
        featureVersion: Number(slot.featureVersion) || 0,
        directionCandidates: normalizeDirectionCandidates(slot.directionCandidates),
        emptyCalibration: {
          matched: Boolean(slot.emptyCalibration?.matched),
          similarity: Math.max(0, Math.min(1, Number(slot.emptyCalibration?.similarity) || 0))
        }
      }
    }
    captureCells.value = retained
    pendingCorrections.value = Object.fromEntries(Object.entries(pendingCorrections.value)
      .filter(([key]) => !key.startsWith(prefix)))
  }

  function buildCalibrationQueue() {
    return [1, 2].flatMap(page => (
      inventoryPages.value[page].recognized ? inventoryPages.value[page].slots : []
    )).filter(slot => slot.uncertain || pendingCorrections.value[slotKey(slot)]).map(slot => {
      const key = slotKey(slot)
      return {
        key,
        page: slot.page,
        row: slot.row,
        column: slot.column,
        slot: { ...slot },
        capture: captureCells.value[key] || null,
        manualCorrection: Boolean(pendingCorrections.value[key]),
        typeLocked: slot.typeSource === 'copy' && PUZZLE_TYPES.includes(slot.type)
      }
    }).sort((left, right) => left.page - right.page || left.row - right.row || left.column - right.column)
  }

  async function saveCalibrationItem(key, correction = {}) {
    const [page, row, column] = String(key).split(':').map(Number)
    const slot = inventoryPages.value[page]?.slots[row * 6 + column]
    const capture = captureCells.value[key]
    if (!slot || !capture?.tileDataUrl) throw new Error('当前项目缺少截图图块，请重新识别后再校准')
    const lockedType = slot.typeSource === 'copy' && PUZZLE_TYPES.includes(slot.type) ? slot.type : null
    const requestedType = PUZZLE_TYPES.includes(correction.type) ? correction.type : null
    if (lockedType && correction.type != null && requestedType !== lockedType) {
      throw new Error('复制已确认的碎片类型不能修改')
    }
    const type = lockedType || requestedType
    const suggested = type ? capture.directionCandidates?.[type] : null
    const orientation = type
      ? normalizePuzzleOrientation(type, correction.orientation ?? (slot.type === type ? slot.orientation : suggested?.orientation))
      : 0
    const labelMask = type ? maskForType(type, orientation) : 0
    const item = {
      tileDataUrl: capture.tileDataUrl,
      featureVector: capture.featureVector,
      featureVersion: capture.featureVersion,
      page,
      row,
      column,
      kind: type ? 'fragment' : 'empty',
      type,
      labelMask
    }
    const samples = await electronApi.puzzle.saveCalibration([item])
    const nextSlot = {
      ...slot,
      candidate: Boolean(type),
      candidateState: type ? 'confirmed' : 'manual-empty',
      occupied: Boolean(type),
      type,
      typeSource: lockedType ? 'copy' : 'manual',
      orientation,
      mask: labelMask,
      confidence: 1,
      directionConfidence: 1,
      calibrated: true,
      calibrationSimilarity: 1,
      corrected: true,
      uncertain: false,
      mods: type ? slot.mods : null
    }
    inventoryPages.value[page].slots[row * 6 + column] = nextSlot
    calibrationSamples.value = Array.isArray(samples) ? samples : calibrationSamples.value
    pendingCorrections.value = Object.fromEntries(Object.entries(pendingCorrections.value)
      .filter(([pendingKey]) => pendingKey !== key))
    persistRegions()
    solutionIndex.value = 0
    await recompute()
    return { item, slot: nextSlot }
  }

  async function removeCalibration(id) {
    calibrationSamples.value = await electronApi.puzzle.removeCalibration(id)
    return calibrationSamples.value
  }

  async function resetCalibration() {
    calibrationSamples.value = await electronApi.puzzle.resetCalibration()
    return calibrationSamples.value
  }

  return {
    rememberCaptureCells,
    buildCalibrationQueue,
    saveCalibrationItem,
    removeCalibration,
    resetCalibration
  }
}
