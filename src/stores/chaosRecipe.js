import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../api/electron.js'
import { useInterfaceDetectionStore } from './interfaceDetection.js'
import { usePoeAccountStore } from './poeAccount.js'
import { useFeatureModulesStore } from './featureModules.js'
import { migrateLegacyDisabledRecipeFeature } from '../features/featureModuleRepository.js'
import { normalizeAutomationTiming } from '../../shared/operationDelay.js'
import {
  CHAOS_GRID_LAYOUT_LABELS,
  missingCalibrationKeys,
  requiredCalibrationKeys
} from '../../electron/modules/chaosRecipe/layout.js'
import {
  selectAllSingleRecipeItems,
  SINGLE_RECIPE_IDS,
  VENDOR_RECIPE_IDS
} from '../../electron/modules/chaosRecipe/engine.js'
import { normalizeStashGridRegion } from '../../shared/stashGridCalibration.js'
import { normalizeControlOffset } from '../../electron/modules/chaosRecipe/controlOverlayPosition.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from '../utils/diagnostics.js'
import { runWithConfigurationGuide } from '../domains/configurationGuide/configurationGuideStore.js'
import {
  collectShopConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '../domains/configurationGuide/configurationIssues.js'

const STORAGE_KEY = 'chaosRecipeSettings'

const defaultSettings = () => ({
  enabled: false,
  selectedTabIds: [],
  includeIdentified: false,
  activeRecipeId: 'chaos',
  targetSetCount: 1,
  controlOverlayOffset: null,
  calibration: { root: null, folder: null },
  tabFolderStates: {}
})

function normalizeTabFolderStates(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result = {}
  for (const [league, tabs] of Object.entries(value)) {
    if (!tabs || typeof tabs !== 'object' || Array.isArray(tabs)) continue
    result[String(league)] = {}
    for (const [tabId, override] of Object.entries(tabs)) {
      if (typeof override !== 'boolean' &&
          (!override || typeof override !== 'object' || Array.isArray(override))) continue
      result[String(league)][String(tabId)] = Boolean(
        typeof override === 'object' ? override.inFolder : override
      )
    }
  }
  return result
}

export function normalizeChaosRecipeSettings(raw = {}) {
  const activeRecipeId = VENDOR_RECIPE_IDS.includes(String(raw.activeRecipeId || ''))
    ? String(raw.activeRecipeId)
    : 'chaos'
  return {
    enabled: Boolean(raw.enabled),
    selectedTabIds: Array.isArray(raw.selectedTabIds) ? raw.selectedTabIds.map(String) : [],
    includeIdentified: Boolean(raw.includeIdentified),
    activeRecipeId,
    targetSetCount: Math.max(1, Math.min(20, Math.trunc(Number(raw.targetSetCount) || 1))),
    tabFolderStates: normalizeTabFolderStates(raw.tabFolderStates || raw.tabOverrides),
    controlOverlayOffset: normalizeControlOffset(raw.controlOverlayOffset),
    calibration: {
      root: normalizeStashGridRegion(raw.calibration?.root) ||
        normalizeStashGridRegion(raw.calibration?.normal) ||
        normalizeStashGridRegion(raw.calibration?.quad),
      folder: normalizeStashGridRegion(raw.calibration?.folder) ||
        normalizeStashGridRegion(raw.calibration?.folderNormal) ||
        normalizeStashGridRegion(raw.calibration?.folderQuad)
    }
  }
}

function loadSettings() {
  migrateLegacyDisabledRecipeFeature(globalThis.localStorage)
  try {
    return normalizeChaosRecipeSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'))
  } catch {
    return defaultSettings()
  }
}

function unwrap(response) {
  if (response?.success) return response.data
  const error = new Error(response?.error?.message || '国服商店配方操作失败')
  error.code = response?.error?.code || 'UNKNOWN'
  error.details = response?.error?.details || {}
  error.failureCode = response?.error?.failureCode || error.code
  error.configurationIssueId = response?.error?.configurationIssueId || ''
  throw error
}

export const useChaosRecipeStore = defineStore('chaosRecipe', () => {
  const interfaceDetectionStore = useInterfaceDetectionStore()
  const accountStore = usePoeAccountStore()
  const initial = loadSettings()
  const tabs = ref([])
  const snapshot = ref(null)
  const singleSelections = ref(Object.fromEntries(SINGLE_RECIPE_IDS.map((id) => [id, []])))
  const automation = ref({ status: 'idle', completedItems: 0, totalItems: 0, tabName: '', code: '', reason: '' })
  const settings = ref(initial)
  const stashGridCalibration = computed(() => interfaceDetectionStore.stashGridCalibration)
  const busy = ref(false)
  const error = ref(null)
  let runtimeRevision = 0
  let runtimeCommitQueue = Promise.resolve()
  const auth = computed(() => accountStore.status)
  const leagues = computed(() => accountStore.leagues)
  const league = computed(() => accountStore.settings.league)

  const effectiveTabs = computed(() => {
    const folderStates = settings.value.tabFolderStates[league.value] || {}
    return tabs.value.map((tab) => {
      return {
        ...tab,
        inFolder: Boolean(folderStates[tab.id])
      }
    })
  })
  const supportedTabs = computed(() => effectiveTabs.value.filter((tab) => tab.supported))
  const selectedTabs = computed(() => supportedTabs.value.filter((tab) => settings.value.selectedTabIds.includes(tab.id)))
  const requiredCalibrations = computed(() => requiredCalibrationKeys(selectedTabs.value))
  const missingCalibrations = computed(() => missingCalibrationKeys(selectedTabs.value, stashGridCalibration.value))
  const missingCalibrationLabels = computed(() =>
    missingCalibrations.value.map((key) => CHAOS_GRID_LAYOUT_LABELS[key])
  )
  const activeRecipe = computed(() =>
    snapshot.value?.recipes?.[settings.value.activeRecipeId] || null
  )
  const activeSelectedItemIds = computed(() =>
    singleSelections.value[settings.value.activeRecipeId] || []
  )

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings.value))
  }

  function runtimePayload(overrides = {}) {
    let savedTiming = {}
    try { savedTiming = JSON.parse(localStorage.getItem('settings') || '{}') } catch {}
    const timing = normalizeAutomationTiming(savedTiming)
    const { calibration: _ignoredSettingsCalibration, ...restSettings } = JSON.parse(JSON.stringify(settings.value))
    const { calibration: _ignoredOverrideCalibration, ...restOverrides } = overrides || {}
    return {
      ...restSettings,
      league: league.value,
      selectedItemIds: [...activeSelectedItemIds.value],
      selectedItemIdsByRecipe: JSON.parse(JSON.stringify(singleSelections.value)),
      timingMode: timing.timingMode,
      operationDelayMs: timing.operationDelayMs,
      fixedTiming: timing.fixedTiming,
      ...interfaceDetectionStore.runtime(),
      ...restOverrides,
      calibration: JSON.parse(JSON.stringify(stashGridCalibration.value))
    }
  }

  function resetSingleSelections(value = snapshot.value) {
    singleSelections.value = selectAllSingleRecipeItems(value)
  }

  function currentPlanRequest() {
    return {
      recipeId: settings.value.activeRecipeId,
      setCount: settings.value.targetSetCount,
      itemIds: [...activeSelectedItemIds.value],
      calibration: JSON.parse(JSON.stringify(stashGridCalibration.value))
    }
  }

  async function syncRuntime(overrides = {}) {
    const requested = runtimePayload(overrides)
    requested.enabled = useFeatureModulesStore().isEnabled('bag') && Boolean(requested.enabled)
    return unwrap(await electronApi.chaosRecipe.updateRuntime(requested))
  }

  async function resetControlOverlayOffset() {
    settings.value.controlOverlayOffset = null
    save()
    return syncRuntime({ controlOverlayOffset: null })
  }

  function collectConfiguration(actionId) {
    return collectShopConfigurationIssues({
      actionId,
      authenticated: auth.value.authenticated,
      league: league.value,
      templates: interfaceDetectionStore.templates,
      selectedTabs: selectedTabs.value,
      missingCalibrations: missingCalibrations.value
    })
  }

  async function setEnabled(enabled, { configurationGuideBypass = false } = {}) {
    const next = Boolean(enabled)
    if (next && !configurationGuideBypass) {
      const check = collectConfiguration(CONFIGURATION_ACTIONS.enable)
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.shop,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成商城配方配置',
          actionLabel: '启用',
          collect: () => collectConfiguration(CONFIGURATION_ACTIONS.enable),
          execute: () => setEnabled(true, { configurationGuideBypass: true })
        })
      }
    }
    try {
      await syncRuntime({ enabled: next })
      settings.value.enabled = next
      save()
      return next
    } catch (error) {
      settings.value.enabled = false
      save()
      throw error
    }
  }

  async function initializeRuntime({ preserveEnabledOnFailure = false } = {}) {
    try {
      await accountStore.restore()
      if (accountStore.status.authenticated && league.value) await loadTabs()
      await syncRuntime()
      return { success: true }
    } catch (error) {
      if (!preserveEnabledOnFailure && settings.value.enabled) {
        settings.value.enabled = false
        save()
      }
      setError(error)
      return { success: false, error: error?.message || String(error) }
    }
  }

  function setError(value) {
    error.value = value ? {
      code: value.code || 'UNKNOWN',
      message: value.message || String(value),
      failureCode: value.failureCode || value.code || '',
      configurationIssueId: value.configurationIssueId || ''
    } : null
  }

  async function run(action) {
    busy.value = true
    setError(null)
    try { return await action() } catch (reason) { setError(reason); throw reason } finally { busy.value = false }
  }

  async function loadTabs(nextLeague = league.value) {
    if (String(nextLeague || '') !== league.value) await accountStore.setLeague(nextLeague)
    if (!league.value) {
      tabs.value = []
      return []
    }
    tabs.value = unwrap(await electronApi.chaosRecipe.listTabs(league.value))
    const available = new Set(tabs.value.filter((tab) => tab.supported).map((tab) => String(tab.id)))
    settings.value.selectedTabIds = settings.value.selectedTabIds.filter((id) => available.has(String(id)))
    save()
    if (settings.value.enabled) await syncRuntime()
    return tabs.value
  }

  async function refresh() {
    try {
      const result = await run(async () => {
      snapshot.value = unwrap(await electronApi.chaosRecipe.refresh({
        league: league.value,
        selectedTabIds: settings.value.selectedTabIds,
        includeIdentified: settings.value.includeIdentified,
        tabFolderStates: settings.value.tabFolderStates[league.value] || {}
      }))
      resetSingleSelections(snapshot.value)
      if (Array.isArray(snapshot.value.availableTabs)) {
        tabs.value = snapshot.value.availableTabs
        const available = new Set(tabs.value.filter((tab) => tab.supported).map((tab) => String(tab.id)))
        settings.value.selectedTabIds = settings.value.selectedTabIds.filter((id) => available.has(String(id)))
      }
      const activeSetCount = snapshot.value.recipes?.[settings.value.activeRecipeId]?.fullSetCount || 0
      settings.value.targetSetCount = Math.min(
        Math.max(1, settings.value.targetSetCount),
        Math.max(1, activeSetCount)
      )
      save()
      if (settings.value.enabled) await syncRuntime()
      return snapshot.value
      })
      void reportDiagnosticRecovery('shop', 'refresh')
      return result
    } catch (error) {
      void reportDiagnosticFailure('shop', 'refresh', error, 'request_failed')
      throw error
    }
  }

  async function calibrate(type) {
    const result = unwrap(await electronApi.chaosRecipe.pickGridRegion())
    if (!result?.canceled) {
      interfaceDetectionStore.setStashGridCalibration(type, result)
      if (settings.value.enabled) await syncRuntime()
    }
    return result
  }

  async function previewOverlay() {
    return run(async () => unwrap(await electronApi.chaosRecipe.openOverlay(currentPlanRequest())))
  }

  async function startAutomation(runtime, { configurationGuideBypass = false } = {}) {
    if (!configurationGuideBypass) {
      const check = collectConfiguration(CONFIGURATION_ACTIONS.start)
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.shop,
          actionId: CONFIGURATION_ACTIONS.start,
          title: '完成商城配方取件配置',
          continueLabel: '完成',
          completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏打开仓库界面后再开始取件。',
          closeOnly: true,
          collect: () => collectConfiguration(CONFIGURATION_ACTIONS.start)
        })
      }
    }
    try {
      const result = await run(async () => {
      const result = unwrap(await electronApi.chaosRecipe.startAutomation({
        ...currentPlanRequest(),
        ...runtime
      }))
      automation.value = { ...automation.value, ...result }
      return result
      })
      void reportDiagnosticRecovery('shop', 'automation')
      return result
    } catch (error) {
      void reportDiagnosticFailure('shop', 'automation', error, 'automation_failed')
      throw error
    }
  }

  async function pauseAutomation() {
    automation.value = { ...automation.value, ...unwrap(await electronApi.chaosRecipe.pauseAutomation()) }
  }

  async function resumeAutomation() {
    automation.value = { ...automation.value, ...unwrap(await electronApi.chaosRecipe.resumeAutomation()) }
  }

  async function stopAutomation() {
    automation.value = { ...automation.value, ...unwrap(await electronApi.chaosRecipe.stopAutomation()) }
  }

  function commitSettings(buildCandidate) {
    const commit = async () => {
      try {
        const candidate = buildCandidate(settings.value)
        if (settings.value.enabled) await syncRuntime(candidate)
        settings.value = normalizeChaosRecipeSettings(candidate)
        runtimeRevision += 1
        save()
        setError(null)
        return { success: true, revision: runtimeRevision }
      } catch (reason) {
        setError(reason)
        return { success: false, error: reason.message || String(reason), revision: runtimeRevision }
      }
    }
    runtimeCommitQueue = runtimeCommitQueue.then(commit, commit)
    return runtimeCommitQueue
  }

  function updateSetting(key, value) {
    return commitSettings(current => ({
      ...current,
      [key]: value
    }))
  }

  function setActiveRecipe(recipeId) {
    return commitSettings(current => {
      const activeRecipeId = VENDOR_RECIPE_IDS.includes(String(recipeId)) ? String(recipeId) : 'chaos'
      const recipe = snapshot.value?.recipes?.[activeRecipeId]
      let targetSetCount = current.targetSetCount
      if (recipe?.kind === 'set') {
        targetSetCount = Math.min(
          Math.max(1, targetSetCount),
          Math.max(1, Number(recipe.fullSetCount) || 0)
        )
      }
      return { ...current, activeRecipeId, targetSetCount }
    })
  }

  function setSelectedItemIds(recipeId, itemIds) {
    if (!SINGLE_RECIPE_IDS.includes(String(recipeId))) return Promise.resolve({ success: false })
    const available = new Set((snapshot.value?.recipes?.[recipeId]?.candidates || []).map((item) => String(item.id)))
    singleSelections.value = {
      ...singleSelections.value,
      [recipeId]: [...new Set((Array.isArray(itemIds) ? itemIds : []).map(String))]
        .filter((id) => available.has(id))
    }
    const commit = async () => {
      try {
        if (settings.value.activeRecipeId === recipeId && settings.value.enabled) {
          await syncRuntime()
        }
        runtimeRevision += 1
        setError(null)
        return { success: true, revision: runtimeRevision }
      } catch (reason) {
        setError(reason)
        return { success: false, error: reason.message || String(reason), revision: runtimeRevision }
      }
    }
    runtimeCommitQueue = runtimeCommitQueue.then(commit, commit)
    return runtimeCommitQueue
  }

  function updateTabFolderState(tabId, inFolder) {
    const activeLeague = league.value
    if (!activeLeague || !tabId) return Promise.resolve({ success: false })
    const commit = async () => {
      try {
        const leagueStates = settings.value.tabFolderStates[activeLeague] || {}
        settings.value.tabFolderStates = {
          ...settings.value.tabFolderStates,
          [activeLeague]: {
            ...leagueStates,
            [tabId]: Boolean(inFolder)
          }
        }
        save()
        if (settings.value.selectedTabIds.includes(String(tabId))) {
          await refresh()
        } else if (settings.value.enabled) {
          await syncRuntime()
        }
        runtimeRevision += 1
        setError(null)
        return { success: true, revision: runtimeRevision }
      } catch (reason) {
        setError(reason)
        return { success: false, error: reason.message || String(reason), revision: runtimeRevision }
      }
    }
    runtimeCommitQueue = runtimeCommitQueue.then(commit, commit)
    return runtimeCommitQueue
  }

  let disposeAccountLeagueListener = null
  let disposeAccountStatusListener = null
  let wasAccountAuthenticated = auth.value.authenticated

  function bindAccountListeners() {
    if (!disposeAccountLeagueListener) {
      disposeAccountLeagueListener = accountStore.onLeagueChanged(async () => {
        if (settings.value.enabled) await setEnabled(false)
        settings.value.selectedTabIds = []
        tabs.value = []
        snapshot.value = null
        resetSingleSelections(null)
        save()
        if (accountStore.status.authenticated && league.value) await loadTabs()
      })
    }
    if (!disposeAccountStatusListener) {
      wasAccountAuthenticated = auth.value.authenticated
      disposeAccountStatusListener = accountStore.onStatusChanged(async (nextStatus) => {
        const becameAuthenticated = !wasAccountAuthenticated && nextStatus.authenticated
        wasAccountAuthenticated = nextStatus.authenticated
        if (becameAuthenticated && league.value) await loadTabs()
        if (nextStatus.authenticated) return
        if (settings.value.enabled) await setEnabled(false)
        tabs.value = []
        snapshot.value = null
        resetSingleSelections(null)
      })
    }
  }

  function disposeAccountListeners() {
    disposeAccountLeagueListener?.()
    disposeAccountLeagueListener = null
    disposeAccountStatusListener?.()
    disposeAccountStatusListener = null
  }

  let disposeAutomationListeners = null

  function listenAutomation() {
    if (disposeAutomationListeners) return disposeAutomationListeners
    bindAccountListeners()
    const disposeAutomation = electronApi.chaosRecipe.onAutomationEvent((event) => {
      automation.value = {
        ...automation.value,
        ...event,
        failureCode: event.failureCode || event.code || '',
        configurationIssueId: event.configurationIssueId || ''
      }
      if (event.event === 'error') void reportDiagnosticFailure('shop', 'automation', event, 'automation_failed')
      if (event.event === 'completed') void reportDiagnosticRecovery('shop', 'automation')
    })
    const disposeOffset = electronApi.chaosRecipe.onControlOffset((offset) => {
      const normalized = normalizeControlOffset(offset)
      if (!normalized) return
      settings.value.controlOverlayOffset = normalized
      save()
    })
    const disposeSnapshot = electronApi.chaosRecipe.onSnapshotUpdated((value) => {
      snapshot.value = value
      resetSingleSelections(value)
    })
    const disposeActiveRecipe = electronApi.chaosRecipe.onControlRecipeSelected((recipeId) =>
      settings.value.activeRecipeId === recipeId ? Promise.resolve() : setActiveRecipe(recipeId)
    )
    disposeAutomationListeners = () => {
      disposeAutomation?.()
      disposeOffset?.()
      disposeSnapshot?.()
      disposeActiveRecipe?.()
      disposeAccountListeners()
      disposeAutomationListeners = null
    }
    return disposeAutomationListeners
  }

  function dispose() {
    disposeAutomationListeners?.()
    disposeAccountListeners()
  }

  bindAccountListeners()

  return {
    auth, leagues, league, tabs, supportedTabs, selectedTabs, requiredCalibrations, missingCalibrations,
    missingCalibrationLabels, stashGridCalibration, snapshot, activeRecipe, activeSelectedItemIds,
    singleSelections, automation, settings, busy, error,
    save, setError, loadTabs, refresh, calibrate, previewOverlay,
    startAutomation, pauseAutomation, resumeAutomation, stopAutomation,
    updateSetting, setActiveRecipe, setSelectedItemIds, updateTabFolderState,
    listenAutomation, dispose, setEnabled, syncRuntime, initializeRuntime, resetControlOverlayOffset, collectConfiguration
  }
})
