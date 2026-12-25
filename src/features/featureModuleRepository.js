import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { SERVER_IDS, serverStorageKey } from '../../shared/serverMode.js'
import {
  FEATURE_MODULE_STORAGE_KEY,
  FEATURE_MODULE_STORAGE_VERSION,
  availableFeatureCatalog
} from './featureCatalog.js'
import { sanitizeFeatureOrder } from './featureOrder.js'

const LEGACY_RECIPE_FEATURE_ID = 'recipe'
const CHAOS_RECIPE_STORAGE_KEY = 'chaosRecipeSettings'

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

export function migrateLegacyDisabledRecipeFeature(rawStorage = globalThis.localStorage, options = {}) {
  if (!rawStorage || typeof rawStorage.getItem !== 'function' || typeof rawStorage.setItem !== 'function') {
    return { migrated: false, disabledChaosRecipe: false }
  }
  let parsed = null
  try {
    const raw = rawStorage.getItem(FEATURE_MODULE_STORAGE_KEY)
    if (raw == null) return { migrated: false, disabledChaosRecipe: false }
    parsed = JSON.parse(raw)
  } catch {
    return { migrated: false, disabledChaosRecipe: false }
  }
  if (!parsed || parsed.version !== FEATURE_MODULE_STORAGE_VERSION || !Array.isArray(parsed.disabledFeatureIds)) {
    return { migrated: false, disabledChaosRecipe: false }
  }
  const hasLegacyDisabledRecipe = parsed.disabledFeatureIds.some(
    id => typeof id === 'string' && id.trim() === LEGACY_RECIPE_FEATURE_ID
  )
  if (!hasLegacyDisabledRecipe) {
    return { migrated: false, disabledChaosRecipe: false }
  }

  let disabledChaosRecipe = false
  for (const serverId of SERVER_IDS) {
    const chaosKey = serverStorageKey(CHAOS_RECIPE_STORAGE_KEY, serverId)
    try {
      const rawChaos = rawStorage.getItem(chaosKey)
      if (!rawChaos) continue
      const chaosData = JSON.parse(rawChaos)
      if (chaosData && typeof chaosData === 'object' && !Array.isArray(chaosData) && chaosData.enabled) {
        chaosData.enabled = false
        rawStorage.setItem(chaosKey, JSON.stringify(chaosData))
        disabledChaosRecipe = true
      }
    } catch {
      // 忽略损坏的旧配方配置，继续清理已废弃的模块 ID
    }
  }

  const normalized = normalizeFeatureModuleState(parsed, options)
  try {
    rawStorage.setItem(FEATURE_MODULE_STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    return { migrated: false, disabledChaosRecipe }
  }
  return { migrated: true, disabledChaosRecipe }
}

export function resetFeatureModuleState(storage = localStorage) {
  try {
    storage?.removeItem?.(FEATURE_MODULE_STORAGE_KEY)
    return Boolean(storage)
  } catch {
    return false
  }
}
