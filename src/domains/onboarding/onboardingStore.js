import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useFeatureModulesStore } from '../../stores/featureModules.js'
import { disableFeatureModule, enableFeatureModule } from '../../features/featureRuntime.js'
import { readFeatureModuleState, saveFeatureModuleState } from '../../features/featureModuleRepository.js'
import { currentServer } from '../../utils/serverContext.js'
import { recordOnboardingCompleted } from '../../utils/onboardingTelemetry.js'
import { serverContext } from '../../../shared/serverMode.js'
import { serverStorage } from '../../../shared/serverStorage.js'
import {
  DEFAULT_PLAYSTYLE_PACK_IDS,
  ONBOARDING_STORAGE_VERSION,
  computeDefaultDisabledFeatureIds,
  computeDisabledFeatureIdsForPacks,
  detectExistingUserProfile,
  readOnboardingState,
  saveOnboardingState
} from './onboardingModel.js'

function safeLocalStorage() {
  try {
    return globalThis.localStorage || null
  } catch {
    return null
  }
}

async function applyDisabledFeatureIds(disabledIds, { featureStore = useFeatureModulesStore(), router = null } = {}) {
  const disabledSet = new Set(disabledIds)
  const warnings = []

  for (const feature of featureStore.catalog) {
    if (!featureStore.isSupported(feature.id)) continue
    const shouldDisable = disabledSet.has(feature.id)
    const currentlyEnabled = featureStore.isEnabled(feature.id)
    if (shouldDisable && currentlyEnabled) {
      const result = await disableFeatureModule(feature.id, { store: featureStore, router })
      if (!result?.success && result?.error) {
        warnings.push(`${feature.label}停用失败：${result.error}`)
      }
    } else if (!shouldDisable && !currentlyEnabled) {
      const result = await enableFeatureModule(feature.id, { store: featureStore })
      if (!result?.success) {
        warnings.push(`${feature.label}启用失败：${(result?.warnings || []).join('；')}`)
      }
    }
  }

  return { disabledFeatureIds: disabledIds, warnings }
}

export async function applyDefaultFeatureLayout({ featureStore = useFeatureModulesStore(), router = null } = {}) {
  featureStore.resetOrder?.()
  const disabledIds = computeDefaultDisabledFeatureIds(featureStore.catalog, {
    isSupported: id => featureStore.isSupported(id)
  })
  const result = await applyDisabledFeatureIds(disabledIds, { featureStore, router })
  featureStore.resetOrder?.()
  return result
}

export async function applyPlaystylePacks(packIds, { featureStore = useFeatureModulesStore(), router = null } = {}) {
  const disabledIds = computeDisabledFeatureIdsForPacks(packIds, featureStore.catalog, {
    isSupported: id => featureStore.isSupported(id)
  })
  return applyDisabledFeatureIds(disabledIds, { featureStore, router })
}

export const useOnboardingStore = defineStore('onboarding', () => {
  const initial = readOnboardingState(safeLocalStorage(), { serverId: currentServer.id })
  const visible = ref(false)
  const step = ref(0)
  const completed = ref(initial.completed)
  const completedAt = ref(initial.completedAt)
  const skippedReason = ref(initial.skippedReason)
  const selectedPackIds = ref(
    initial.selectedPackIds.length ? [...initial.selectedPackIds] : [...DEFAULT_PLAYSTYLE_PACK_IDS]
  )
  const manualOpen = ref(false)

  function persistState(patch = {}, storage = safeLocalStorage(), { serverIds = null } = {}) {
    const next = {
      version: ONBOARDING_STORAGE_VERSION,
      completed: patch.completed ?? completed.value,
      completedAt: patch.completedAt !== undefined ? patch.completedAt : completedAt.value,
      skippedReason: patch.skippedReason !== undefined ? patch.skippedReason : skippedReason.value,
      selectedPackIds: Array.isArray(patch.selectedPackIds) ? [...patch.selectedPackIds] : [...selectedPackIds.value]
    }
    completed.value = next.completed
    completedAt.value = next.completedAt
    skippedReason.value = next.skippedReason
    if (next.selectedPackIds.length || patch.selectedPackIds) {
      selectedPackIds.value = next.selectedPackIds.length ? next.selectedPackIds : [...DEFAULT_PLAYSTYLE_PACK_IDS]
    }
    const targetServers = Array.isArray(serverIds) && serverIds.length
      ? serverIds
      : [currentServer.id]
    saveOnboardingState(next, storage, { serverIds: targetServers })
    return next
  }

  function hasExistingUserProfile(storage = safeLocalStorage()) {
    return detectExistingUserProfile(storage)
  }

  function evaluateStartupPrompt({ existingProfileDetected, storage = safeLocalStorage(), serverId = currentServer.id } = {}) {
    const stored = readOnboardingState(storage, { serverId })
    completed.value = stored.completed
    completedAt.value = stored.completedAt
    skippedReason.value = stored.skippedReason
    if (stored.selectedPackIds.length) {
      selectedPackIds.value = [...stored.selectedPackIds]
    }

    if (stored.completed) {
      visible.value = false
      return { shouldShow: false, reason: 'already-completed' }
    }

    const existing = typeof existingProfileDetected === 'boolean'
      ? existingProfileDetected
      : detectExistingUserProfile(storage)

    if (existing) {
      // 老用户无感升级：静默标记已完成，绝不弹窗，也不修改任何现有侧边栏模块开关。
      persistState({
        completed: true,
        completedAt: new Date().toISOString(),
        skippedReason: 'existing-user',
        selectedPackIds: []
      }, storage, { serverIds: [serverId] })
      visible.value = false
      return { shouldShow: false, reason: 'existing-user' }
    }

    step.value = 0
    manualOpen.value = false
    selectedPackIds.value = [...DEFAULT_PLAYSTYLE_PACK_IDS]
    visible.value = true
    return { shouldShow: true, reason: 'new-user' }
  }

  function openManual({ startStep = 0 } = {}) {
    void startStep
    step.value = 0
    manualOpen.value = true
    visible.value = true
  }

  function confirmServerModeInMain() {
    try {
      void globalThis.window?.electronAPI?.confirmServerMode?.()?.catch?.(() => {})
    } catch {
      /* 非桌面环境或测试环境忽略 */
    }
  }

  function skipOnboarding(storage = safeLocalStorage()) {
    visible.value = false
    if (!completed.value) {
      persistState({
        completed: true,
        completedAt: new Date().toISOString(),
        skippedReason: 'user-skipped',
        selectedPackIds: []
      }, storage)
      confirmServerModeInMain()
    }
  }

  function close() {
    skipOnboarding()
  }

  async function completeOnboarding({
    applyDefaultLayout = !manualOpen.value,
    router = null,
    storage = safeLocalStorage(),
    serverIds = null
  } = {}) {
    let applyResult = { disabledFeatureIds: [], warnings: [] }
    if (applyDefaultLayout) {
      applyResult = await applyDefaultFeatureLayout({ router })
    }
    persistState({
      completed: true,
      completedAt: new Date().toISOString(),
      skippedReason: 'completed',
      selectedPackIds: []
    }, storage, { serverIds })
    confirmServerModeInMain()
    recordOnboardingCompleted()
    visible.value = false
    manualOpen.value = false
    return {
      success: true,
      disabledFeatureIds: applyResult.disabledFeatureIds,
      warnings: applyResult.warnings
    }
  }

  async function prepareServerSwitch({
    targetServerId,
    currentServerId = currentServer.id,
    applyDefaultLayout = !manualOpen.value,
    router = null,
    storage = safeLocalStorage(),
    featureStore = null,
    featureStorage = serverStorage
  } = {}) {
    const involvedServers = [...new Set([currentServerId, targetServerId].filter(Boolean))]
    let applyResult = { disabledFeatureIds: [], warnings: [] }

    if (applyDefaultLayout) {
      const activeFeatureStore = featureStore || useFeatureModulesStore()
      applyResult = await applyDefaultFeatureLayout({ featureStore: activeFeatureStore, router })
      if (targetServerId && targetServerId !== currentServerId) {
        const targetDisabledIds = computeDefaultDisabledFeatureIds(activeFeatureStore.catalog, {
          capabilities: serverContext(targetServerId).capabilities
        })
        if (targetDisabledIds.length) {
          const currentPersisted = readFeatureModuleState(featureStorage)
          const mergedIds = [...new Set([...currentPersisted.disabledFeatureIds, ...targetDisabledIds])]
          saveFeatureModuleState({ ...currentPersisted, version: 1, disabledFeatureIds: mergedIds }, featureStorage)
          applyResult = { ...applyResult, disabledFeatureIds: mergedIds }
        }
      }
    }

    persistState({
      completed: true,
      completedAt: new Date().toISOString(),
      skippedReason: 'completed',
      selectedPackIds: []
    }, storage, { serverIds: involvedServers })
    recordOnboardingCompleted()

    return {
      success: true,
      serverIds: involvedServers,
      disabledFeatureIds: applyResult.disabledFeatureIds,
      warnings: applyResult.warnings
    }
  }

  return {
    visible,
    step,
    completed,
    completedAt,
    skippedReason,
    selectedPackIds,
    manualOpen,
    hasExistingUserProfile,
    evaluateStartupPrompt,
    openManual,
    skipOnboarding,
    close,
    completeOnboarding,
    prepareServerSwitch
  }
})
