import { createFaustusRunSnapshot } from '../../../shared/faustusConfig.js'
import {
  normalizeBatchListingExecutionItems,
  normalizeFaustusBatchListingConfig
} from '../../../shared/faustusBatchListing.js'

function assertOnlyKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('浮士德请求必须是对象')
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length) throw new Error(`不支持的浮士德请求字段：${unknown.join('、')}`)
}

export function normalizeFaustusStartRequest(value) {
  assertOnlyKeys(value, ['config'])
  return { config: createFaustusRunSnapshot(value.config) }
}

export function normalizeFaustusDcRateRequest(value) {
  if (value === undefined || value === null) return { league: '', force: false }
  assertOnlyKeys(value, ['league', 'force'])
  const league = value.league === undefined || value.league === null ? '' : String(value.league).trim()
  const force = Boolean(value.force)
  return { league, force }
}

export function normalizeFaustusBatchScanRequest(value) {
  if (value === undefined || value === null) return { config: normalizeFaustusBatchListingConfig() }
  assertOnlyKeys(value, ['config', 'inventory', 'excludedSlots', 'chaosPerDivine', 'league', 'timing', 'triggerSource'])
  return {
    config: normalizeFaustusBatchListingConfig(value.config),
    ...(value.inventory && typeof value.inventory === 'object' ? { inventory: value.inventory } : {}),
    ...(Array.isArray(value.excludedSlots) ? { excludedSlots: value.excludedSlots } : {}),
    ...(value.chaosPerDivine !== undefined ? { chaosPerDivine: Number(value.chaosPerDivine) } : {}),
    ...(value.league ? { league: String(value.league).trim() } : {}),
    ...(value.timing && typeof value.timing === 'object' ? { timing: value.timing } : {}),
    triggerSource: value.triggerSource === 'overlay' ? 'overlay' : 'main'
  }
}

export function normalizeFaustusBatchPriceCheckRequest(value) {
  assertOnlyKeys(value, ['itemId', 'rawText', 'league', 'stackSize', 'config', 'chaosPerDivine'])
  const rawText = String(value.rawText || '').trim()
  if (!rawText) throw new Error('缺少待查价物品文本')
  return {
    itemId: String(value.itemId || '').trim(),
    rawText,
    league: value.league ? String(value.league).trim() : '',
    stackSize: Math.max(1, Math.floor(Number(value.stackSize) || 1)),
    config: normalizeFaustusBatchListingConfig(value.config),
    ...(value.chaosPerDivine !== undefined ? { chaosPerDivine: Number(value.chaosPerDivine) } : {})
  }
}

export function normalizeFaustusBatchStartRequest(value) {
  assertOnlyKeys(value, ['items', 'config', 'gridCalibration', 'inventory'])
  return {
    items: normalizeBatchListingExecutionItems(value.items),
    config: normalizeFaustusBatchListingConfig(value.config),
    ...(value.gridCalibration && typeof value.gridCalibration === 'object' ? { gridCalibration: value.gridCalibration } : {}),
    ...(value.inventory && typeof value.inventory === 'object' ? { inventory: value.inventory } : {})
  }
}
