import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import {
  FEATURE_MODULE_STORAGE_KEY,
  FEATURE_MODULE_STORAGE_VERSION,
  availableFeatureCatalog
} from './featureCatalog.js'
import { sanitizeFeatureOrder } from './featureOrder.js'

const emptyState = () => ({ version: FEATURE_MODULE_STORAGE_VERSION, disabledFeatureIds: [] })

export function normalizeFeatureModuleState(value, { development = false } = {}) {
  if (!value || value.version !== FEATURE_MODULE_STORAGE_VERSION || !Array.isArray(value.disabledFeatureIds)) {
    return emptyState()
  }
  const validIds = new Set(availableFeatureCatalog({ development }).map(item => item.id))
  const disabledFeatureIds = sanitizeFeatureOrder(value.disabledFeatureIds, validIds)
  const featureOrder = sanitizeFeatureOrder(value.featureOrder, validIds)
  return featureOrder.length
    ? { version: FEATURE_MODULE_STORAGE_VERSION, disabledFeatureIds, featureOrder }
    : { version: FEATURE_MODULE_STORAGE_VERSION, disabledFeatureIds }
}

export function readFeatureModuleState(storage = localStorage, options = {}) {
  try {
    const raw = storage?.getItem?.(FEATURE_MODULE_STORAGE_KEY)
    if (raw == null) return emptyState()
    return normalizeFeatureModuleState(JSON.parse(raw), options)
  } catch {
    return emptyState()
  }
}

export function saveFeatureModuleState(state, storage = localStorage, options = {}) {
  const normalized = normalizeFeatureModuleState(state, options)
  try {
    storage?.setItem?.(FEATURE_MODULE_STORAGE_KEY, JSON.stringify(normalized))
    return Boolean(storage)
  } catch {
    return false
  }
}

export function resetFeatureModuleState(storage = localStorage) {
  try {
    storage?.removeItem?.(FEATURE_MODULE_STORAGE_KEY)
    return Boolean(storage)
  } catch {
    return false
  }
}
