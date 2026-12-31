import { computed, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { currentServer } from '../../utils/serverContext.js'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { usePresetStore } from '@/stores/preset'
import { useScriptStore } from '@/stores/script'
import { useBagStore } from '@/stores/bag'
import { useStashPickupStore } from '@/stores/stashPickup'
import { useJunfengStore } from '@/stores/junfeng'
import { useCombatStore } from '@/stores/combat'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { usePoeAccountStore } from '@/stores/poeAccount'
import { useBatchCraftingStore } from '@/stores/batchCrafting'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { useMapTrackerStore } from '@/stores/mapTracker'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { useQuickSessionStore } from '@/stores/quickSession'
import { useConfigurationGuideStore } from '@/domains/configurationGuide/configurationGuideStore'
import { enableFeatureModule } from '@/features/featureRuntime'
import {
  collectBagConfigurationIssues,
  collectCombatConfigurationIssues,
  collectCraftingConfigurationIssues,
  collectMapConfigurationIssues,
  collectSpecializedCraftingConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES,
  createConfigurationCheck,
  createConfigurationIssue
} from '@/domains/configurationGuide/configurationIssues'
import { inventoryItemPosition, validateBatchInventoryLayout, validateBatchCategoryCompatibility } from '@/domains/items/batchCrafting'
import { validateCraftingConfig, validateMapRollingConfig, validateSpecializedCraftingConfig } from '@/utils/validation'
import { getActiveMapRollingConfig } from '@/utils/mapPresetMigration'
import { buildBagRuntimeConfig, validateBagRuntimeConfig } from '../../../shared/bagConfig.js'
import { validateCombatAssist, validatePotionAssist } from '@/utils/combatConfig'
import { startCrafting, startMapRolling, stopCrafting } from '@/utils/scriptService'
import { setBagModuleEnabled } from '@/utils/bagService'
import { startCombatAssist, stopCombatAssist, syncRunningCombatAssist } from '@/utils/combatService'
import { setMapMechanicRollerEnabled } from '@/utils/mapMechanicRollerService'
import { MECHANIC_STRATEGIES } from '../../../shared/mapMechanicRoller.js'
import { VENDOR_RECIPE_CATALOG } from '../../../electron/modules/chaosRecipe/engine.js'
import { buildVendorRecipeOptions } from './vendorRecipeOptions.js'
import { setRendererDiagnosticContext } from '@/utils/diagnosticContext'
import { settingsRoute } from '@/router/settingsNavigation'
import { collapseAttentionHealthItems, healthActionForItem } from './healthActions.js'
import { describeGameDisplayMode } from '../../../shared/gameDisplayMode.js'
import {
  evaluateBagStatus,
  evaluateCombatStatus,
  evaluateItemsStatus,
  evaluateMapStatus,
  evaluateMapTrackerStatus,
  evaluateMechanicRollerStatus,
  evaluatePriceCheckStatus,
  evaluateShortcutHealth,
  evaluateShopStatus,
  ITEM_CRAFTING_MODE_OPTIONS,
  MAP_ROLLING_METHOD_OPTIONS,
  RECOVERY_MODE_OPTIONS,
  summarizeModules
} from './dashboardStatus'

export function moduleDiagnosticReason(module, { scriptErrorReasonCode = null, mapTrackerReasonCode = null } = {}) {
  if (module?.state === 'attention') return 'invalid_configuration'
  if (module?.state === 'error' && (module.id === 'items' || module.id === 'map')) {
    return scriptErrorReasonCode || 'process_exit'
  }
  if (module?.state === 'error' && module.id === 'mapTracker') {
    return mapTrackerReasonCode || null
  }
  return null
}

function healthDiagnosticReason(item) {
  if (item?.status === 'ready') return null
  if (item?.id === 'shortcuts') {
    if (item?.status !== 'attention') return 'shortcut_registration_failed'
    if (item?.reason === 'window-title-mismatch') return 'shortcut_scope_title_mismatch'
    if (item?.reason === 'process-name-mismatch') return 'shortcut_scope_process_mismatch'
    if (item?.reason === 'no-foreground-window') return 'shortcut_scope_no_foreground_window'
    return 'shortcut_scope_paused'
  }
  if (item?.id === 'python') return 'runtime_unavailable'
  if (item?.id === 'dpi') return 'game_window_not_found'
  if (item?.id === 'network') return 'network_unavailable'
  if (item?.id === 'userData') return 'directory_unwritable'
  return 'unavailable'
}

// 健康状态提升到模块作用域：DashboardView 每次切回首页都会重新挂载，
// 若这些 ref 放在组件内，每次挂载都会重置为 pending/空列表，
// 导致系统环境面板展开又收起、页面跳动。模块级共享后只在首次初始化。
const pythonHealth = ref({ status: 'pending', text: '正在检测 Python 环境' })
const startupHealth = ref([])
const affixPatchHealth = ref(null)
const affixPatchChecking = ref(false)
let affixPatchUnsubscribe = null
let activeDashboardRefresh = null

function ensureAffixPatchListener() {
  if (affixPatchUnsubscribe) return
  if (typeof electronApi.system?.onAffixPatchChanged !== 'function') return
  affixPatchUnsubscribe = electronApi.system.onAffixPatchChanged((item) => {
    if (item && typeof item === 'object') {
      affixPatchHealth.value = item
    }
  })
}

export function useDashboard({ openHelp = () => {} } = {}) {
  const router = useRouter()
  const presetStore = usePresetStore()
  const scriptStore = useScriptStore()
  const settingsStore = useSettingsStore()
  const bagStore = useBagStore()
  const stashPickupStore = useStashPickupStore()
  const junfengStore = useJunfengStore()
  const combatStore = useCombatStore()
  const mechanicRollerStore = useMapMechanicRollerStore()
  const chaosRecipeStore = useChaosRecipeStore()
  const priceCheckStore = usePriceCheckStore()
  const accountStore = usePoeAccountStore()
  const batchCraftingStore = useBatchCraftingStore()
  const featureModulesStore = useFeatureModulesStore()
  const mapTrackerStore = useMapTrackerStore()
  const serverMismatchStore = useServerMismatchStore()
  const interfaceDetectionStore = useInterfaceDetectionStore()
  const quickSessionStore = useQuickSessionStore()
  const configurationGuideStore = useConfigurationGuideStore()
  const pending = reactive({})
  const refreshing = ref(false)
  let dashboardCombatQueue = Promise.resolve()

  const itemValidation = computed(() => {
    if (presetStore.itemCraftingKind !== 'general') {
      const kind = presetStore.itemCraftingKind
      const preset = kind === 'essence' ? presetStore.currentEssencePreset : presetStore.currentHarvestPreset
      return validateSpecializedCraftingConfig({
        kind,
        preset,
        itemPosition: kind === 'essence' ? settingsStore.essenceItemPosition : settingsStore.harvestItemPosition,
        actionPosition: kind === 'essence' ? preset?.essencePosition : settingsStore.harvestCraftButtonPosition
      })
    }
    const preset = presetStore.currentItemPreset
    if (!preset?.batchCrafting?.enabled) return validateCraftingConfig({
      itemPosition: settingsStore.itemPosition,
      currencyPositions: settingsStore.currencyPositions,
      stashTabSelection: settingsStore.stashTabSelection,
      preset
    })
    const hasActiveSnapshot = batchCraftingStore.hasActiveSnapshot
    const candidates = hasActiveSnapshot ? batchCraftingStore.candidates : []
    const first = candidates[0]
    const base = validateCraftingConfig({
      itemPosition: first ? inventoryItemPosition(first, settingsStore.inventory) : settingsStore.inventory?.startPos || { x: 0, y: 0 },
      inventory: settingsStore.inventory,
      currencyPositions: settingsStore.currencyPositions,
      stashTabSelection: settingsStore.stashTabSelection,
      preset,
      batchSnapshot: hasActiveSnapshot ? batchCraftingStore.snapshot : null,
      batchSnapshotConsumed: batchCraftingStore.snapshotConsumed,
      batchCandidateCount: candidates.length
    })
    const errors = [...base.errors]
    if (hasActiveSnapshot) {
      const layout = validateBatchInventoryLayout(candidates, settingsStore.inventory)
      if (!layout.valid && !errors.includes(layout.error)) errors.unshift(layout.error)
      const compatibility = validateBatchCategoryCompatibility(preset, candidates)
      if (!compatibility.valid && !errors.includes(compatibility.error)) errors.unshift(compatibility.error)
    } else if (preset.batchCrafting.categoryIds?.length) {
      const compatibility = validateBatchCategoryCompatibility(preset, preset.batchCrafting.categoryIds)
      if (!compatibility.valid && !errors.includes(compatibility.error)) errors.unshift(compatibility.error)
    }
    return { ...base, isValid: errors.length === 0, errors }
  })
  const activeMapConfig = computed(() => {
    const kind = presetStore.mapRollingKind === 'heist' ? 'heist' : 'atlas'
    const stored = kind === 'heist'
      ? (presetStore.currentHeistPreset?.heist || {})
      : (presetStore.currentMapPreset?.map || {})
    return getActiveMapRollingConfig(stored, null, kind, currentServer.id)
  })
  const mapValidation = computed(() => validateMapRollingConfig({
    inventory: settingsStore.inventory,
    currencyPositions: settingsStore.currencyPositions,
    mapConfig: activeMapConfig.value
  }))
  const bagValidationError = computed(() => validateBagRuntimeConfig(buildBagRuntimeConfig({
    moduleEnabled: bagStore.moduleEnabled,
    forceUniqueStash: bagStore.forceUniqueStash,
    visualOccupancyEnabled: bagStore.visualOccupancyEnabled,
    templates: bagStore.templates,
    matchThreshold: bagStore.matchThreshold,
    blacklist: bagStore.blacklist,
    inventoryLayout: bagStore.inventoryLayout
  }, settingsStore)))
  const combatValidation = computed(() => validateCombatAssist(settingsStore.combatAssist))
  const modules = computed(() => {
    const activeRecipeId = chaosRecipeStore.settings.activeRecipeId
    const activeRecipe = chaosRecipeStore.activeRecipe
    const activeRecipeDefinition = VENDOR_RECIPE_CATALOG[activeRecipeId] || {}
    const values = [
      evaluateItemsStatus({
        validation: itemValidation.value,
        scriptRunning: scriptStore.isRunning,
        scriptMode: scriptStore.mode,
        lastError: scriptStore.lastError,
        lastMode: scriptStore.lastMode,
        batchEnabled: presetStore.itemCraftingKind === 'general' && presetStore.currentItemPreset?.batchCrafting?.enabled,
        batchHasSnapshot: batchCraftingStore.hasActiveSnapshot,
        batchCount: batchCraftingStore.candidates.length,
        batchProgress: scriptStore.batchRuntime
      }),
      evaluateBagStatus({
        configError: bagValidationError.value,
        moduleEnabled: bagStore.moduleEnabled,
        isDetecting: bagStore.isDetecting,
        isMatched: bagStore.isStashMatched,
        isStashing: bagStore.isStashing,
        progress: bagStore.stashProgress,
        lastStopReason: bagStore.lastStopReason
      }),
      evaluateMapStatus({
        validation: mapValidation.value,
        targetLabel: activeMapConfig.value.targetKind === 'heist' ? '契约蓝图' : '异界地图',
        scriptRunning: scriptStore.isRunning,
        scriptMode: scriptStore.mode,
        lastError: scriptStore.lastError,
        lastMode: scriptStore.lastMode
      }),
      evaluateMapTrackerStatus({
        snapshot: mapTrackerStore.snapshot,
        clientReady: mapTrackerStore.clientStatus.enabled && ['started', 'resyncing'].includes(mapTrackerStore.clientStatus.state),
        error: mapTrackerStore.error
      }),
      evaluateCombatStatus({
        validation: combatValidation.value,
        running: combatStore.running,
        focused: combatStore.focused,
        protectedMode: combatStore.protectedMode,
        lastError: combatStore.lastError,
        passiveEnabled: Boolean(settingsStore.combatAssist.potion?.health?.enabled || settingsStore.combatAssist.potion?.mana?.enabled),
        autoFlaskEnabled: (settingsStore.combatAssist.autoFlask?.slots || []).some(slot => slot?.enabled),
        autoFlaskTriggers: combatStore.autoFlaskTriggers,
        loopRunning: combatStore.loopRunning,
        loopFocused: combatStore.loopFocused,
        loopTriggers: combatStore.loopTriggers,
        loopLastError: combatStore.loopLastError,
        healthTriggers: combatStore.healthTriggers,
        manaTriggers: combatStore.manaTriggers,
        areaGate: combatStore.areaGate
      }),
      evaluateMechanicRollerStatus({
        enabled: mechanicRollerStore.enabled,
        validation: mechanicRollerStore.validation,
        status: mechanicRollerStore.status,
        running: mechanicRollerStore.running,
        workerReady: mechanicRollerStore.workerReady,
        workerWarming: mechanicRollerStore.workerWarming,
        activePreset: mechanicRollerStore.activePreset,
        shortcut: settingsStore.globalShortcuts.mechanicRollStart,
        lastError: mechanicRollerStore.lastError,
        lastStopCode: mechanicRollerStore.lastStopCode,
        lastStopReason: mechanicRollerStore.lastStopReason
      }),
      evaluateShopStatus({
        authenticated: chaosRecipeStore.auth.authenticated,
        league: chaosRecipeStore.league,
        selectedTabCount: chaosRecipeStore.settings.selectedTabIds.length,
        snapshot: chaosRecipeStore.snapshot,
        enabled: chaosRecipeStore.settings.enabled,
        automationStatus: chaosRecipeStore.automation.status,
        automationEvent: chaosRecipeStore.automation.event,
        automationError: chaosRecipeStore.automation.reason,
        error: chaosRecipeStore.error?.message,
        activeRecipeLabel: activeRecipeDefinition.label,
        activeRecipeKind: activeRecipe?.kind || activeRecipeDefinition.kind,
        fullSetCount: activeRecipe?.fullSetCount,
        candidateCount: activeRecipe?.candidateCount,
        rewardTotal: activeRecipe?.rewardTotal
      }),
      evaluatePriceCheckStatus({
        serverLabel: currentServer.label,
        enabled: priceCheckStore.settings.enabled,
        authenticated: accountStore.status.authenticated,
        accountName: accountStore.status.accountName,
        league: accountStore.settings.league,
        shortcut: settingsStore.globalShortcuts.priceCheck,
        catalog: priceCheckStore.catalog,
        latest: priceCheckStore.status?.latest,
        error: priceCheckStore.error
      })
    ]

    const featureIdByDashboardId = {
      items: 'items', bag: 'bag', map: 'map', combat: 'combat', mechanicRoller: 'combat',
      shop: 'bag', priceCheck: 'price-check', mapTracker: 'map-tracker'
    }
    return values.map(module => {
      const featureId = featureIdByDashboardId[module.id]
      if (featureId && !featureModulesStore.isEnabled(featureId)) {
        return {
          ...module,
          featureId,
          featureDisabled: true,
          state: 'disabled',
          statusText: '未添加，请从侧边栏“更多”中添加',
          issues: [], metrics: [], controls: [], actions: [], pending: false, reasonCode: null
        }
      }
      const calibrationAction = buildCalibrationAction(module)
      const baseActions = actionsFor(module)
      return {
        ...module,
        featureId,
        reasonCode: moduleDiagnosticReason(module, {
          scriptErrorReasonCode: scriptStore.lastMode === module.id ? scriptStore.lastErrorReasonCode : null,
          mapTrackerReasonCode: module.id === 'mapTracker'
            ? (mapTrackerStore.snapshot?.diagnostics?.recoveredAt
                ? null
                : mapTrackerStore.snapshot?.diagnostics?.lastFailureReasonCode || null)
            : null
        }),
        pending: Boolean(pending[module.id]),
        controls: controlsFor(module, activeRecipeId),
        actions: calibrationAction ? [calibrationAction, ...baseActions] : baseActions
      }
    })
  })

  const enabledModules = computed(() => modules.value.filter(module => !module.featureDisabled))
  const disabledModules = computed(() => modules.value.filter(module => module.featureDisabled))
  const summary = computed(() => summarizeModules(modules.value))
  const hasSpecificGameDiagnostic = computed(() => Boolean(
    settingsStore.poe2Detected
    || ['poe2-unsupported', 'cloud-game-unsupported', 'process-not-whitelisted'].includes(settingsStore.gameDiagnosticReason)
  ))
  const healthItems = computed(() => {
    const shortcut = settingsStore.shortcutHealth
    const hasSpecificDiagnostic = hasSpecificGameDiagnostic.value
    const dpiStatus = serverMismatchStore.mismatch
      ? { status: 'attention', text: serverMismatchStore.message }
      : hasSpecificDiagnostic
        ? { status: 'attention', text: settingsStore.gameDiagnosticMessage || settingsStore.dpiDetectionError }
        : settingsStore.dpiMode === 'manual'
          ? { status: 'ready', text: `手动倍率 ${settingsStore.dpiScale}` }
          : settingsStore.dpiDetectionStatus === 'success'
            ? { status: 'ready', text: `已识别游戏窗口 · ${settingsStore.dpiScale}` }
            : ['idle', 'detecting'].includes(settingsStore.dpiDetectionStatus)
              ? { status: 'pending', text: '正在识别游戏窗口 DPI' }
              : { status: 'attention', text: settingsStore.dpiDetectionError || `使用回退倍率 ${settingsStore.dpiScale}` }
    const shortcutStatus = evaluateShortcutHealth({
      status: shortcut.status,
      error: shortcut.error,
      scopeEnabled: settingsStore.shortcutScopeEnabled,
      scopeAvailable: settingsStore.shortcutScopeAvailable,
      gameForeground: settingsStore.gameForeground
    })
    // 与 DPI 同源：跟随主窗口 focus 触发的 DPI 检测自动更新（显示模式探测与 DPI 模式无关）
    const waitingForGame = settingsStore.dpiDetectionStatus === 'idle'
      && !settingsStore.gameDisplayMode && !hasSpecificDiagnostic && !serverMismatchStore.mismatch
    const displayModeStatus = settingsStore.dpiDetectionStatus === 'detecting' || waitingForGame
      ? { status: 'pending', text: '正在识别游戏窗口' }
      : describeGameDisplayMode(settingsStore.gameDisplayMode)
        || (hasSpecificDiagnostic && settingsStore.gameDiagnosticMessage
          ? { status: 'attention', text: settingsStore.gameDiagnosticMessage }
          : serverMismatchStore.mismatch && serverMismatchStore.message
            ? { status: 'attention', text: serverMismatchStore.message }
            : { status: 'attention', text: '未检测到游戏窗口，无法判断显示模式' })
    const extraHealth = startupHealth.value.filter(item => (
      !['runtime', 'game', 'affixPatch'].includes(item.id) && !(displayModeStatus && item.id === 'gameDisplayMode')
    ))
    const resolvedAffixPatch = affixPatchHealth.value
      || startupHealth.value.find(item => item.id === 'affixPatch')
      || null
    return [
      { id: 'python', label: 'Python', ...pythonHealth.value },
      { id: 'shortcuts', label: '快捷键', ...shortcutStatus },
      { id: 'dpi', label: '游戏窗口 / DPI', ...dpiStatus },
      ...(displayModeStatus ? [{ id: 'gameDisplayMode', label: '游戏显示模式', ...displayModeStatus }] : []),
      ...extraHealth,
      ...(resolvedAffixPatch ? [resolvedAffixPatch] : [])
    ].map(item => ({ ...item, action: healthActionForItem(item) }))
  })
  const attentionHealthItems = computed(() => collapseAttentionHealthItems(healthItems.value, {
    gameDiagnosticReason: settingsStore.gameDiagnosticReason,
    hasSpecificDiagnostic: hasSpecificGameDiagnostic.value,
    serverMismatch: serverMismatchStore.mismatch,
    gameDisplayMode: settingsStore.gameDisplayMode
  }))
  const healthHasIssues = computed(() => attentionHealthItems.value.length > 0)

  watch(
    [modules, healthItems],
    ([nextModules, nextHealth]) => setRendererDiagnosticContext({
      modules: nextModules.map(({ id, state, reasonCode }) => ({ id, state, reasonCode })),
      rendererHealth: nextHealth
        .filter(item => ['python', 'shortcuts', 'dpi'].includes(item.id))
        .map(item => ({ id: item.id, status: item.status, reasonCode: healthDiagnosticReason(item) }))
    }),
    { immediate: true, deep: true }
  )

  watch(
    () => {
      const item = healthItems.value.find(entry => entry.id === 'shortcuts')
      if (!item) return ''
      return `${item.status}|${item.reason || ''}`
    },
    (signature) => {
      if (!signature) return
      const item = healthItems.value.find(entry => entry.id === 'shortcuts')
      if (!item || item.status === 'pending' || item.status === 'attention') return
      void electronApi.system.recordDiagnosticEvent({
        area: 'shortcuts',
        operation: 'shortcut_registration',
        outcome: item.status === 'error' ? 'failed' : 'recovered',
        reasonCode: healthDiagnosticReason(item)
      })
    },
    { immediate: true }
  )

  function sharedScriptOccupied(moduleId) {
    return scriptStore.isRunning && scriptStore.mode !== moduleId
  }

  function selectOptions(presets) {
    return presets.map(preset => ({ value: preset.id, label: preset.name }))
  }

  async function updateCombatResource(resourceKey, field, value) {
    const commit = async () => {
      const combatAssist = settingsStore.combatAssist
      const next = {
        ...combatAssist,
        potion: {
          ...combatAssist.potion,
          [resourceKey]: {
            ...combatAssist.potion[resourceKey],
            [field]: value
          }
        }
      }
      if ((combatStore.running || combatStore.loopRunning) && field === 'enabled' && value === true) {
        const validation = validatePotionAssist(next)
        if (!validation.isValid) {
          throw new Error(`${validation.errors[0]}，请先完成配置后再开启`)
        }
      }
      const result = await settingsStore.updateCombatAssist(next)
      if (!result.success) throw new Error(result.error)
      if (combatStore.running || combatStore.loopRunning) {
        await syncRunningCombatAssist()
      }
    }
    dashboardCombatQueue = dashboardCombatQueue.then(commit, commit)
    return dashboardCombatQueue
  }

  async function updateCombatAutoPause(value) {
    const commit = async () => {
      const result = await settingsStore.updateCombatAssist({
        ...settingsStore.combatAssist,
        autoPauseInSafeZone: Boolean(value)
      })
      if (!result.success) throw new Error(result.error)
    }
    dashboardCombatQueue = dashboardCombatQueue.then(commit, commit)
    return dashboardCombatQueue
  }

  function controlsFor(module, activeRecipeId) {
    const modulePending = Boolean(pending[module.id])
    if (module.id === 'bag') {
      return [
        {
          id: 'bag-stash-enabled',
          type: 'switch',
          label: '背包入库',
          value: bagStore.moduleEnabled,
          disabled: modulePending,
          run: value => setBagModuleEnabled(value)
        },
        {
          id: 'stash-pickup-enabled',
          type: 'switch',
          label: '仓库取件',
          value: stashPickupStore.settings.enabled,
          disabled: modulePending,
          run: value => stashPickupStore.setEnabled(value)
        },
        {
          id: 'junfeng-enabled',
          type: 'switch',
          label: '君锋镇取件',
          value: junfengStore.settings.enabled,
          disabled: modulePending,
          run: value => junfengStore.setEnabled(value)
        }
      ]
    }
    if (module.id === 'items') {
      const disabled = modulePending || (scriptStore.isRunning && scriptStore.mode === 'items')
      const kind = presetStore.itemCraftingKind
      const collection = kind === 'essence' ? presetStore.essencePresets : kind === 'harvest' ? presetStore.harvestPresets : presetStore.itemPresets
      const currentId = kind === 'essence' ? presetStore.currentEssencePresetId : kind === 'harvest' ? presetStore.currentHarvestPresetId : presetStore.currentItemPresetId
      const switchPreset = kind === 'essence' ? presetStore.switchEssencePreset : kind === 'harvest' ? presetStore.switchHarvestPreset : presetStore.switchItemPreset
      const controls = [
        {
          id: 'item-crafting-kind',
          type: 'select',
          label: '制作类型',
          value: kind,
          disabled,
          options: [
            { label: '通用', value: 'general' },
            { label: '精华', value: 'essence' },
            { label: '花园工艺', value: 'harvest' }
          ],
          run: value => presetStore.setItemCraftingKind(value)
        },
        {
          id: 'item-preset',
          type: 'select',
          label: kind === 'essence' ? '精华预设' : kind === 'harvest' ? '花园预设' : '通用预设',
          value: currentId,
          disabled,
          options: selectOptions(collection),
          run: switchPreset
        }
      ]
      if (kind === 'general') controls.push({
          id: 'item-mode',
          type: 'select',
          label: '制作方式',
          value: presetStore.currentItemPreset?.moduleTwo?.mode || 'alteration',
          disabled,
          options: ITEM_CRAFTING_MODE_OPTIONS,
          run: value => presetStore.updateCurrentItemPreset({
            moduleTwo: { ...presetStore.currentItemPreset.moduleTwo, mode: value }
          })
        })
      return controls
    }
    if (module.id === 'map') {
      const disabled = modulePending || (scriptStore.isRunning && scriptStore.mode === 'map')
      const isHeist = presetStore.mapRollingKind === 'heist'
      return [
        {
          id: 'map-preset',
          type: 'select',
          label: isHeist ? '契约蓝图预设' : '地图预设',
          value: isHeist ? presetStore.currentHeistPresetId : presetStore.currentMapPresetId,
          disabled,
          options: selectOptions(isHeist ? presetStore.heistPresets : presetStore.mapPresets),
          run: value => isHeist
            ? presetStore.switchHeistPreset(value)
            : presetStore.switchMapPreset(value)
        },
        {
          id: 'map-method',
          type: 'select',
          label: '洗图方式',
          value: activeMapConfig.value.method || 'alchemy',
          disabled,
          options: MAP_ROLLING_METHOD_OPTIONS,
          run: value => {
            if (isHeist) {
              return presetStore.updateCurrentHeistPreset({
                heist: { ...presetStore.currentHeistPreset.heist, method: value }
              })
            }
            return presetStore.updateCurrentMapPreset({
              map: { ...presetStore.currentMapPreset.map, method: value }
            })
          }
        }
      ]
    }
    if (module.id === 'combat') {
      const disabled = modulePending
      const potion = settingsStore.combatAssist.potion
      return [
        {
          id: 'health-mode',
          type: 'select',
          label: '生命回复',
          value: potion.health.recoveryMode,
          disabled,
          options: RECOVERY_MODE_OPTIONS,
          run: value => updateCombatResource('health', 'recoveryMode', value)
        },
        {
          id: 'health-enabled',
          type: 'switch',
          label: '生命药剂',
          value: potion.health.enabled,
          disabled,
          run: value => updateCombatResource('health', 'enabled', value)
        },
        {
          id: 'mana-mode',
          type: 'select',
          label: '魔力回复',
          value: potion.mana.recoveryMode,
          disabled,
          options: RECOVERY_MODE_OPTIONS,
          run: value => updateCombatResource('mana', 'recoveryMode', value)
        },
        {
          id: 'mana-enabled',
          type: 'switch',
          label: '魔力药剂',
          value: potion.mana.enabled,
          disabled,
          run: value => updateCombatResource('mana', 'enabled', value)
        },
        {
          id: 'auto-pause-safe-zone',
          type: 'switch',
          label: '安全区暂停',
          value: settingsStore.combatAssist.autoPauseInSafeZone !== false,
          disabled,
          run: value => updateCombatAutoPause(value)
        }
      ]
    }
    if (module.id === 'mechanicRoller') {
      const disabled = modulePending || mechanicRollerStore.running
      const activePreset = mechanicRollerStore.activePreset
      return [
        {
          id: 'mechanic-preset',
          type: 'select',
          label: '洗词方案',
          value: mechanicRollerStore.config.activePresetId,
          disabled,
          options: selectOptions(mechanicRollerStore.config.presets),
          run: value => mechanicRollerStore.selectPreset(value)
        },
        {
          id: 'mechanic-strategy',
          type: 'select',
          label: '洗词策略',
          value: activePreset?.strategy || 'chaos',
          disabled: disabled || !activePreset,
          options: MECHANIC_STRATEGIES.map(item => ({ value: item.id, label: item.label })),
          run: value => {
            const target = mechanicRollerStore.activePreset
            if (!target) return
            target.strategy = value
            mechanicRollerStore.persist()
          }
        },
        {
          id: 'mechanic-auto-trigger',
          type: 'switch',
          label: '洗出自动开启',
          value: Boolean(activePreset?.autoTriggerOnMatch),
          disabled: disabled || !activePreset,
          run: value => {
            const target = mechanicRollerStore.activePreset
            if (!target) return
            target.autoTriggerOnMatch = Boolean(value)
            mechanicRollerStore.persist()
          }
        }
      ]
    }
    if (module.id === 'shop') {
      return [{
        id: 'active-recipe',
        type: 'select',
        label: '自动取件配方',
        value: activeRecipeId,
        disabled: chaosRecipeStore.busy || modulePending,
        options: buildVendorRecipeOptions(chaosRecipeStore.snapshot),
        run: value => chaosRecipeStore.setActiveRecipe(value)
      }]
    }
    return []
  }

  function collectItemsGuideIssues() {
    if (presetStore.itemCraftingKind !== 'general') {
      const kind = presetStore.itemCraftingKind
      const preset = kind === 'essence' ? presetStore.currentEssencePreset : presetStore.currentHarvestPreset
      return collectSpecializedCraftingConfigurationIssues({
        kind,
        preset,
        itemPosition: kind === 'essence' ? settingsStore.essenceItemPosition : settingsStore.harvestItemPosition,
        actionPosition: kind === 'essence' ? preset?.essencePosition : settingsStore.harvestCraftButtonPosition
      })
    }
    const preset = presetStore.currentItemPreset
    const hasActiveSnapshot = batchCraftingStore.hasActiveSnapshot
    const candidates = hasActiveSnapshot ? batchCraftingStore.candidates : []
    const first = candidates[0]
    return collectCraftingConfigurationIssues({
      itemPosition: preset?.batchCrafting?.enabled
        ? (first ? inventoryItemPosition(first, settingsStore.inventory) : settingsStore.inventory?.startPos || { x: 0, y: 0 })
        : settingsStore.itemPosition,
      inventory: settingsStore.inventory,
      currencyPositions: settingsStore.currencyPositions,
      stashTabSelection: settingsStore.stashTabSelection,
      preset,
      batchSnapshot: hasActiveSnapshot ? batchCraftingStore.snapshot : null,
      batchSnapshotConsumed: batchCraftingStore.snapshotConsumed,
      batchCandidateCount: candidates.length
    })
  }

  function collectMapTrackerGuideIssues() {
    const ready = mapTrackerStore.clientStatus.enabled
      && mapTrackerStore.clientStatus.logPath
      && ['started', 'resyncing'].includes(mapTrackerStore.clientStatus.state)
    return createConfigurationCheck(ready ? [] : [
      createConfigurationIssue({
        id: 'map-tracker.client-log',
        moduleId: CONFIGURATION_MODULES.mapTracker,
        actionId: CONFIGURATION_ACTIONS.mapTrackerEnable,
        kind: 'selection',
        title: '游戏日志联动（Client.txt）',
        message: mapTrackerStore.clientStatus.error || '请自动检测或选择 Client.txt，并启用日志监听',
        editorId: 'map-tracker.client-log'
      })
    ])
  }

  function openModuleCalibration(moduleId) {
    if (moduleId === 'items') {
      const kind = presetStore.itemCraftingKind
      const check = collectItemsGuideIssues()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.items,
          actionId: CONFIGURATION_ACTIONS.start,
          title: kind === 'essence' ? '完成精华制作校准' : kind === 'harvest' ? '完成花园工艺校准' : '完成物品制作校准',
          continueLabel: '完成',
          completeSubtitle: '校准已完成，点击“完成”关闭弹窗，准备好游戏界面后再开始制作。',
          closeOnly: true,
          collect: collectItemsGuideIssues
        })
      }
      return router.push('/items')
    }
    if (moduleId === 'map') {
      const collect = () => collectMapConfigurationIssues({
        inventory: settingsStore.inventory,
        currencyPositions: settingsStore.currencyPositions,
        stashTabSelection: settingsStore.stashTabSelection,
        mapConfig: activeMapConfig.value
      })
      const check = collect()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.map,
          actionId: CONFIGURATION_ACTIONS.start,
          title: activeMapConfig.value.targetKind === 'heist' ? '完成契约蓝图校准' : '完成地图洗练校准',
          continueLabel: '完成',
          completeSubtitle: '校准已完成，点击“完成”关闭弹窗，准备好游戏界面后再开始洗练。',
          closeOnly: true,
          collect
        })
      }
      return router.push('/map')
    }
    if (moduleId === 'bag') {
      const collect = () => collectBagConfigurationIssues({
        actionId: CONFIGURATION_ACTIONS.enable,
        templates: interfaceDetectionStore.templates,
        inventory: settingsStore.inventory
      })
      const check = collect()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.bag,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成背包入库校准',
          actionLabel: '启用入库',
          collect,
          execute: () => setBagModuleEnabled(true, { configurationGuideBypass: true })
        })
      }
      return router.push('/bag')
    }
    if (moduleId === 'combat') {
      const collect = () => collectCombatConfigurationIssues({
        actionId: CONFIGURATION_ACTIONS.start,
        config: settingsStore.combatAssist
      })
      const check = collect()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.combat,
          actionId: CONFIGURATION_ACTIONS.start,
          title: '完成战斗辅助校准',
          actionLabel: '启动战斗辅助',
          collect,
          execute: () => startCombatAssist({ configurationGuideBypass: true })
        })
      }
      return router.push('/combat')
    }
    if (moduleId === 'mechanicRoller') {
      return router.push({ path: '/combat', query: { tab: 'mechanic' } })
    }
    if (moduleId === 'shop') {
      const collect = () => chaosRecipeStore.collectConfiguration(CONFIGURATION_ACTIONS.enable)
      const check = collect()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.shop,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成商店配方校准',
          actionLabel: '开启控制',
          collect,
          execute: () => chaosRecipeStore.setEnabled(true, { configurationGuideBypass: true })
        })
      }
      return router.push({ path: '/bag', query: { tab: 'pickup', section: 'recipe' } })
    }
    if (moduleId === 'priceCheck') {
      const collect = () => priceCheckStore.collectConfiguration(CONFIGURATION_ACTIONS.enable)
      const check = collect()
      if (!check.ok) {
        return configurationGuideStore.open({
          moduleId: CONFIGURATION_MODULES.priceCheck,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成查价配置',
          actionLabel: '启用查价',
          collect,
          execute: () => priceCheckStore.setEnabled(true, { configurationGuideBypass: true })
        })
      }
      return router.push('/price-check')
    }
    if (moduleId === 'mapTracker') {
      return configurationGuideStore.open({
        moduleId: CONFIGURATION_MODULES.mapTracker,
        actionId: CONFIGURATION_ACTIONS.mapTrackerEnable,
        title: '完成地图追踪日志配置',
        actionLabel: '启用地图追踪',
        collect: collectMapTrackerGuideIssues,
        execute: async () => {
          await mapTrackerStore.refreshClient()
          if (!collectMapTrackerGuideIssues().ok) return { success: false, error: '游戏日志监听尚未就绪' }
          return mapTrackerStore.setEnabled(true, { configurationGuideBypass: true })
        }
      })
    }
    return undefined
  }

  function buildCalibrationAction(module) {
    if (module?.state !== 'attention') return null
    if (currentServer.id === 'international') {
      const capability = currentServer.capabilities[String(module.route || '').split('?')[0].slice(1)]
      if (capability && !capability.available) return null
    }
    return {
      id: 'calibrate',
      label: '去校准',
      type: 'warning',
      plain: true,
      run: () => openModuleCalibration(module.id)
    }
  }

  quickSessionStore.registerAdapters({
    combat: {
      isRunning: () => Boolean(combatStore.running || combatStore.loopRunning),
      getIssueText: () => combatValidation.value.isValid ? '' : (combatValidation.value.errors[0] || '需要完成战斗辅助校准'),
      validate: () => collectCombatConfigurationIssues({
        actionId: CONFIGURATION_ACTIONS.start,
        config: settingsStore.combatAssist
      }),
      start: () => startCombatAssist({ configurationGuideBypass: true, silent: true }),
      stop: () => stopCombatAssist({ silent: true }),
      calibrate: () => openModuleCalibration('combat')
    },
    bag: {
      isRunning: () => Boolean(bagStore.moduleEnabled && (bagStore.isDetecting || bagStore.isStashing)),
      getIssueText: () => bagValidationError.value || '',
      validate: () => collectBagConfigurationIssues({
        actionId: CONFIGURATION_ACTIONS.enable,
        templates: interfaceDetectionStore.templates,
        inventory: settingsStore.inventory
      }),
      start: () => setBagModuleEnabled(true, { configurationGuideBypass: true }),
      stop: () => setBagModuleEnabled(false),
      calibrate: () => openModuleCalibration('bag')
    },
    mapTracker: {
      isRunning: () => Boolean(mapTrackerStore.enabled),
      getIssueText: () => collectMapTrackerGuideIssues().ok ? '' : '需要开启 Client.txt 日志联动',
      validate: async () => {
        await mapTrackerStore.refreshClient()
        if (collectMapTrackerGuideIssues().ok) return createConfigurationCheck([])
        try {
          await electronApi.clientEvents.updateSettings({ enabled: true })
          await mapTrackerStore.refreshClient()
        } catch { /* 自动启用失败时引导玩家手动选择日志 */ }
        return collectMapTrackerGuideIssues()
      },
      start: () => mapTrackerStore.setEnabled(true, { configurationGuideBypass: true }),
      stop: () => mapTrackerStore.setEnabled(false),
      calibrate: () => openModuleCalibration('mapTracker')
    },
    priceCheck: {
      isRunning: () => Boolean(priceCheckStore.settings.enabled),
      getIssueText: () => {
        if (!accountStore.status.authenticated) return `请先登录${currentServer.label}账号`
        if (!accountStore.settings.league) return '请先选择赛季'
        if (!settingsStore.globalShortcuts.priceCheck) return '请先设置查价快捷键'
        return ''
      },
      validate: () => priceCheckStore.collectConfiguration(CONFIGURATION_ACTIONS.enable),
      start: () => priceCheckStore.setEnabled(true, { configurationGuideBypass: true }),
      stop: async () => {
        await priceCheckStore.setEnabled(false)
        return { success: !priceCheckStore.settings.enabled }
      },
      calibrate: () => openModuleCalibration('priceCheck')
    }
  })

  function actionsFor(module) {
    if (currentServer.id === 'international') {
      const capability = currentServer.capabilities[String(module.route || '').split('?')[0].slice(1)]
      if (capability && !capability.available) return []
    }
    if (module.id === 'mapTracker') {
      return [{ id: 'toggle', label: mapTrackerStore.enabled ? '关闭' : '启用', type: mapTrackerStore.enabled ? 'danger' : 'primary', run: () => mapTrackerStore.setEnabled(!mapTrackerStore.enabled) }]
    }
    if (module.id === 'items') {
      return scriptStore.isRunning && scriptStore.mode === 'items'
        ? [{ id: 'stop', label: '停止', type: 'danger', run: stopCrafting }]
        : [{ id: 'start', label: '启动', type: 'primary', disabled: sharedScriptOccupied('items'), run: startCrafting }]
    }
    if (module.id === 'map') {
      return scriptStore.isRunning && scriptStore.mode === 'map'
        ? [{ id: 'stop', label: '停止', type: 'danger', run: stopCrafting }]
        : [{ id: 'start', label: '启动', type: 'primary', disabled: sharedScriptOccupied('map'), run: startMapRolling }]
    }
    if (module.id === 'combat') {
      return (combatStore.running || combatStore.loopRunning)
        ? [{ id: 'stop', label: '停止', type: 'danger', run: stopCombatAssist }]
        : [{ id: 'start', label: '启动', type: 'primary', run: startCombatAssist }]
    }
    if (module.id === 'mechanicRoller') {
      return [{
        id: 'toggle',
        label: mechanicRollerStore.enabled ? '关闭洗词' : '启用洗词',
        type: mechanicRollerStore.enabled ? 'danger' : 'primary',
        disabled: Boolean(pending.mechanicRoller),
        run: async () => {
          await setMapMechanicRollerEnabled(!mechanicRollerStore.enabled)
        }
      }]
    }
    if (module.id === 'mechanicRoller') {
      const disabled = modulePending || mechanicRollerStore.running
      const activePreset = mechanicRollerStore.activePreset
      return [
        {
          id: 'mechanic-preset',
          type: 'select',
          label: '洗词方案',
          value: mechanicRollerStore.config.activePresetId,
          disabled,
          options: selectOptions(mechanicRollerStore.config.presets),
          run: value => mechanicRollerStore.selectPreset(value)
        },
        {
          id: 'mechanic-strategy',
          type: 'select',
          label: '洗词策略',
          value: activePreset?.strategy || 'chaos',
          disabled: disabled || !activePreset,
          options: MECHANIC_STRATEGIES.map(item => ({ value: item.id, label: item.label })),
          run: value => {
            const target = mechanicRollerStore.activePreset
            if (!target) return
            target.strategy = value
            mechanicRollerStore.persist()
          }
        }
      ]
    }
    if (module.id === 'shop') {
      return [
        {
          id: 'refresh',
          label: '刷新仓库',
          type: 'default',
          disabled: chaosRecipeStore.busy ||
            !chaosRecipeStore.auth.authenticated ||
            !chaosRecipeStore.league ||
            !chaosRecipeStore.settings.selectedTabIds.length,
          run: async () => {
            await chaosRecipeStore.refresh()
            ElMessage.success('商店配方已刷新')
          }
        },
        {
          id: 'toggle',
          label: chaosRecipeStore.settings.enabled ? '关闭控制' : '开启控制',
          type: chaosRecipeStore.settings.enabled ? 'danger' : 'primary',
          disabled: chaosRecipeStore.busy,
          run: async () => {
            const enabled = !chaosRecipeStore.settings.enabled
            const result = await chaosRecipeStore.setEnabled(enabled)
            if (result?.configurationRequired) return
            ElMessage.success(enabled ? '商店配方游戏内控制已开启' : '商店配方游戏内控制已关闭')
          }
        }
      ]
    }
    if (module.id === 'priceCheck') {
      return [{
        id: 'toggle',
        label: priceCheckStore.settings.enabled ? '关闭查价' : '启用查价',
        type: priceCheckStore.settings.enabled ? 'danger' : 'primary',
        disabled: Boolean(pending.priceCheck),
        run: async () => {
          const enabled = !priceCheckStore.settings.enabled
          const result = await priceCheckStore.setEnabled(enabled)
          if (result?.configurationRequired) return
          ElMessage.success(enabled ? '查价器已启用' : '查价器已关闭')
        }
      }]
    }
    return []
  }

  async function runAction(module, action) {
    if (action.disabled || pending[module.id]) return
    pending[module.id] = true
    try {
      await action.run()
    } catch (error) {
      ElMessage.error(error?.message || '操作失败')
    } finally {
      pending[module.id] = false
    }
  }

  async function changeModuleControl(module, control, value) {
    if (!control || control.disabled || pending[module.id]) return
    try {
      await control.run(value)
    } catch (error) {
      ElMessage.error(error?.message || '切换失败')
    }
  }

  async function runDashboardRefresh() {
    try {
      const [scriptResult, combatResult, loopResult, mechanicResult, pythonResult, healthResult] = await Promise.allSettled([
        electronApi.script.getStatus(),
        electronApi.combat.getPotionStatus(),
        electronApi.combat.getLoopStatus(),
        electronApi.combat.getMechanicRollerStatus(),
        electronApi.script.detectPythonPath(),
        electronApi.system.getStartupHealth(),
        mapTrackerStore.refresh(),
        serverMismatchStore.refresh({ force: true }),
        settingsStore.refreshGameDisplayMode()
      ])
      if (scriptResult.status === 'fulfilled' && scriptResult.value) scriptStore.applyStatus(scriptResult.value)
      else if (scriptResult.status === 'rejected') scriptStore.applyStatus({ status: 'error', error: scriptResult.reason?.message || '脚本状态读取失败' })

      if (combatResult.status === 'fulfilled') {
        const combatStatus = combatResult.value || {}
        combatStore.applyStatus({ ...combatStatus, event: combatStatus?.running ? 'running' : 'stopped' })
      } else {
        combatStore.applyStatus({ running: false, event: 'error', error: combatResult.reason?.message || '战斗辅助状态读取失败' })
      }

      if (loopResult.status === 'fulfilled') {
        const loopStatus = loopResult.value || {}
        combatStore.applyStatus({ ...loopStatus, origin: 'loop', event: loopStatus?.running ? 'running' : 'stopped' })
      } else {
        combatStore.applyStatus({ running: false, origin: 'loop', event: 'error', error: loopResult.reason?.message || '主动触发状态读取失败' })
      }

      if (mechanicResult.status === 'fulfilled' && mechanicResult.value) {
        mechanicRollerStore.applyStatus(mechanicResult.value)
      }

      if (pythonResult.status === 'fulfilled' && (pythonResult.value?.ready || pythonResult.value?.found)) {
        const runtime = pythonResult.value
        const sourceLabel = {
          bundled: '内置运行时',
          prepared: '本地运行时',
          override: '指定运行时',
          system: '系统环境'
        }[runtime.source] || 'Python'
        pythonHealth.value = { status: 'ready', text: `${sourceLabel} · ${runtime.version || '版本未知'}` }
      } else {
        pythonHealth.value = {
          status: 'error',
          text: pythonResult.status === 'rejected'
            ? (pythonResult.reason?.message || 'Python 环境检查失败')
            : (pythonResult.value?.error || '未找到可用的 Python 3')
        }
      }

      startupHealth.value = healthResult.status === 'fulfilled' && Array.isArray(healthResult.value?.items)
        ? healthResult.value.items
        : []
      const patchFromHealth = startupHealth.value.find(item => item.id === 'affixPatch')
      if (patchFromHealth) {
        affixPatchHealth.value = patchFromHealth
      }
    } catch (error) {
      pythonHealth.value = { status: 'error', text: error?.message || '首页状态刷新失败' }
    }
  }

  async function refresh() {
    if (refreshing.value) return
    refreshing.value = true
    try {
      if (!activeDashboardRefresh) {
        activeDashboardRefresh = runDashboardRefresh().finally(() => {
          activeDashboardRefresh = null
        })
      }
      await activeDashboardRefresh
    } finally {
      refreshing.value = false
    }
  }

  const enableDisabledModule = async (module) => {
    if (!module?.featureId || pending[module.id]) return false
    pending[module.id] = true
    try {
      const result = await enableFeatureModule(module.featureId, { store: featureModulesStore })
      if (!result?.success) {
        ElMessage.error(`${module.title}添加失败：${(result?.warnings || []).join('；') || '请重试'}`)
        return false
      }
      if (result.warnings?.length) {
        ElMessage.warning(`${module.title}已添加；${result.warnings.join('；')}`)
      } else {
        ElMessage.success(`已添加「${module.title}」到工作区`)
      }
      return true
    } finally {
      pending[module.id] = false
    }
  }

  const openModule = module => {
    if (module.featureDisabled) {
      ElMessage.warning(`${module.title}尚未添加，请从侧边栏“更多”中添加后使用`)
      return undefined
    }
    return router.push(module.route)
  }
  const openHealthAction = action => {
    if (action?.type === 'settings') return router.push(settingsRoute(action.target))
    if (action?.type === 'help') return openHelp(action.target)
    return undefined
  }

  const recheckAffixPatch = async () => {
    if (affixPatchChecking.value) return null
    affixPatchChecking.value = true
    try {
      const nextItem = await electronApi.system.recheckAffixPatch?.()
      if (nextItem && typeof nextItem === 'object') {
        affixPatchHealth.value = nextItem
        if (nextItem.status === 'ready') {
          ElMessage.success(nextItem.text || '客户端词缀与画面检测正常')
        } else {
          ElMessage.warning(nextItem.text || '仍检测到未适配的词缀或画面修改')
        }
      }
      return nextItem
    } catch (error) {
      ElMessage.error(error?.message || '重新检测失败')
      return null
    } finally {
      affixPatchChecking.value = false
    }
  }

  const dismissAffixPatch = async () => {
    try {
      const result = await electronApi.system.dismissAffixPatch?.()
      if (result?.item) {
        affixPatchHealth.value = result.item
      }
      if (result?.dismissed) {
        ElMessage.info('已忽略当前补丁提醒；文件变化或手动重检后会自动恢复提醒')
      }
      return result
    } catch (error) {
      ElMessage.error(error?.message || '操作失败')
      return null
    }
  }

  onMounted(() => {
    electronApi.mapTracker.setSummaryVisible?.(true)
    ensureAffixPatchListener()
    void mapTrackerStore.initialize().finally(refresh)
  })

  onActivated(() => {
    electronApi.mapTracker.setSummaryVisible?.(true)
  })

  onDeactivated(() => {
    electronApi.mapTracker.setSummaryVisible?.(false)
  })

  onUnmounted(() => {
    electronApi.mapTracker.setSummaryVisible?.(false)
  })

  return {
    modules,
    enabledModules,
    disabledModules,
    summary,
    healthItems,
    attentionHealthItems,
    healthHasIssues,
    refreshing,
    affixPatchChecking,
    refresh,
    recheckAffixPatch,
    dismissAffixPatch,
    runAction,
    changeModuleControl,
    openModule,
    openModuleCalibration,
    enableDisabledModule,
    openHealthAction
  }
}
