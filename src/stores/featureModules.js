import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { availableFeatureCatalog, featureForRoute } from '../features/featureCatalog.js'
import {
  appendEnabledFeatureToOrder,
  mergeReorderedEnabledIds,
  resolveOrderedFeatureCatalog,
  sanitizeFeatureOrder
} from '../features/featureOrder.js'
import { currentServer } from '../utils/serverContext.js'
import {
  migrateLegacyDisabledRecipeFeature,
  readFeatureModuleState,
  resetFeatureModuleState,
  saveFeatureModuleState
} from '../features/featureModuleRepository.js'

const development = Boolean(import.meta.env?.DEV)

export const useFeatureModulesStore = defineStore('featureModules', () => {
  const catalog = Object.freeze(availableFeatureCatalog({ development }))
  const validIdSet = new Set(catalog.map(item => item.id))
  migrateLegacyDisabledRecipeFeature(globalThis.localStorage, { development })
  const initial = readFeatureModuleState(localStorage, { development })
  const disabledFeatureIds = ref([...initial.disabledFeatureIds])
  const featureOrder = ref(Array.isArray(initial.featureOrder) ? [...initial.featureOrder] : [])
  const disabledSet = computed(() => new Set(disabledFeatureIds.value))
  const supported = item => currentServer.capabilities[item.id]?.available !== false
  const orderedCatalog = computed(() => resolveOrderedFeatureCatalog(catalog, featureOrder.value))
  const enabledFeatures = computed(() => orderedCatalog.value.filter(item => supported(item) && !disabledSet.value.has(item.id)))
  const enabledNavigationFeatures = computed(() => enabledFeatures.value.filter(item => item.navigation && item.route))
  const disabledFeatures = computed(() => orderedCatalog.value.filter(item => supported(item) && disabledSet.value.has(item.id)))
  const unsupportedFeatures = computed(() => orderedCatalog.value.filter(item => !supported(item)).map(item => ({
    ...item,
    unavailableReason: currentServer.capabilities[item.id].reason
  })))

  function isSupported(id) {
    return catalog.some(item => item.id === id && supported(item))
  }

  function isEnabled(id) {
    return isSupported(id) && !disabledSet.value.has(id)
  }

  function commit(nextDisabledIds, nextOrderIds = featureOrder.value) {
    const normalizedDisabled = sanitizeFeatureOrder(nextDisabledIds, validIdSet)
    const normalizedOrder = sanitizeFeatureOrder(nextOrderIds, validIdSet)
    disabledFeatureIds.value = normalizedDisabled
    featureOrder.value = normalizedOrder
    const payload = normalizedOrder.length
      ? { version: 1, disabledFeatureIds: normalizedDisabled, featureOrder: normalizedOrder }
      : { version: 1, disabledFeatureIds: normalizedDisabled }
    saveFeatureModuleState(payload, localStorage, { development })
  }

  function disable(id) {
    if (!isSupported(id) || disabledSet.value.has(id)) return false
    const nextDisabled = [...disabledFeatureIds.value, id]
    const nextOrder = featureOrder.value.length
      ? featureOrder.value.filter(current => current !== id)
      : []
    commit(nextDisabled, nextOrder)
    return true
  }

  function enable(id, { appendToEnd = false } = {}) {
    if (!isSupported(id) || !disabledSet.value.has(id)) return false
    const currentEnabledIds = enabledFeatures.value.map(item => item.id)
    const nextDisabled = disabledFeatureIds.value.filter(current => current !== id)
    let nextOrder = featureOrder.value
    if (appendToEnd || featureOrder.value.length > 0) {
      nextOrder = appendEnabledFeatureToOrder({
        catalog,
        currentOrder: featureOrder.value,
        currentEnabledIds,
        addedId: id,
        disabledIds: nextDisabled
      })
    }
    commit(nextDisabled, nextOrder)
    return true
  }

  function reorderEnabledFeatures(nextEnabledIds) {
    const currentEnabledIds = enabledFeatures.value.map(item => item.id)
    const merged = mergeReorderedEnabledIds({
      catalog,
      currentOrder: featureOrder.value,
      currentEnabledIds,
      nextEnabledIds,
      disabledIds: disabledFeatureIds.value
    })
    if (!merged) return false
    commit(disabledFeatureIds.value, merged)
    return true
  }

  function resetOrder() {
    if (!featureOrder.value.length) return false
    commit(disabledFeatureIds.value, [])
    return true
  }

  function reset() {
    disabledFeatureIds.value = []
    featureOrder.value = []
    resetFeatureModuleState(localStorage)
  }

  function moduleForRoute(path) {
    return featureForRoute(path, { development })
  }

  return {
    catalog,
    disabledFeatureIds,
    featureOrder,
    enabledFeatures,
    enabledNavigationFeatures,
    disabledFeatures,
    unsupportedFeatures,
    isSupported,
    isEnabled,
    disable,
    enable,
    reorderEnabledFeatures,
    resetOrder,
    reset,
    moduleForRoute
  }
})
