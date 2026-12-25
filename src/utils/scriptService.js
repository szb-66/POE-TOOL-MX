/**
 * Purpose: 脚本执行服务，负责快捷键注册、脚本生成和执行
 * Inputs: 配置对象、预设数据
 * Outputs: 执行结果、状态更新
 * Preconditions: Electron 环境已初始化，设置已加载
 * Edge cases: 快捷键注册失败时提示用户；脚本执行失败时清理状态
 * Errors: 执行失败时显示错误消息，不抛出异常
 */

import { validateCraftingConfig, validateMapRollingConfig, validateSpecializedCraftingConfig } from './validation.js'
import { electronApi } from '../api/electron.js'
import { usePresetStore } from '../stores/preset'
import { useSettingsStore } from '../domains/settings/settingsStore'
import { useScriptStore } from '../stores/script'
import { ElMessage } from 'element-plus'
import { executePortalAssist } from './combatService.js'
import { toggleMapMechanicRoller } from './mapMechanicRollerService.js'
import { useStoryStore } from '../stores/story'
import { useStoryTimerStore } from '../stores/storyTimer'
import { validateShortcuts } from './shortcutValidator.js'
import {
  createShortcutConflictNotifier,
  dispatchShortcutAction,
  formatShortcutFailureSummary,
  normalizeGlobalShortcutSettings,
  replaceShortcutWithSafeAlternative,
  resolveShortcutConflicts
} from './shortcutConfig.js'
import { isSuccessfulScriptStart } from './scriptStartResult.js'
import { usePriceCheckStore } from '../stores/priceCheck'
import { useMapMechanicRollerStore } from '../stores/mapMechanicRoller'
import { validateStashTabSelection } from '../../shared/stashTabSelection.js'
import { usePuzzleStore } from '../stores/puzzle.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from './diagnostics.js'
import { recordFeatureUsage } from './featureUsage.js'
import { recordOnboardingCompleted } from './onboardingTelemetry.js'
import { getActiveMapRollingConfig } from './mapPresetMigration.js'
import { isEmergencyCancellation } from './emergencyStopResult.js'
import { validateMapRecovery } from './craftingRecovery.js'
import { createItemCraftingRunPreset } from './itemPreset.js'
import { normalizeItemCraftingKind, specializedPresetToExecutionPreset } from './specializedCraftingPreset.js'
import { useBatchCraftingStore } from '../stores/batchCrafting.js'
import { useFeatureModulesStore } from '../stores/featureModules.js'
import { filterFeatureShortcuts, shortcutFeatureId } from '../features/featureCatalog.js'
import { buildAutoScanBatchConfiguration, freezeBatchConfiguration, restoreBatchConfiguration } from '../domains/items/batchCrafting.js'
import { runWithConfigurationGuide } from '../domains/configurationGuide/configurationGuideStore.js'
import { currentServer, canUseGameInput } from './serverContext.js'
import {
  collectCraftingConfigurationIssues,
  collectMapConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '../domains/configurationGuide/configurationIssues.js'
import {
  formatAutomationLockBusyDetail,
  isAutomationLockBusyResult,
  notifyGameShortcutFeedback
} from './gameShortcutFeedback.js'

// 监听器清理句柄
let disposeShortcutListener = null
let disposeShortcutScopeListener = null
let disposeScriptStatusListener = null
let disposeItemResultListener = null
let disposeEmergencyStopListener = null
let emergencyStopPromise = null
const shortcutConflictNotifier = createShortcutConflictNotifier()

export function disposeShortcuts() {
  disposeShortcutListener?.()
  disposeShortcutListener = null
  disposeShortcutScopeListener?.()
  disposeShortcutScopeListener = null
  disposeScriptStatusListener?.()
  disposeScriptStatusListener = null
  disposeItemResultListener?.()
  disposeItemResultListener = null
  disposeEmergencyStopListener?.()
  disposeEmergencyStopListener = null
  shortcutConflictNotifier.reset()
}

function formatShortcutError(result, globalShortcuts = {}) {
  return formatShortcutFailureSummary(result, globalShortcuts, { serverLabel: currentServer.label })
}

function notifyConfirmedShortcutConflicts(state, globalShortcuts = {}) {
  if (!state || state.retrying === true) return
  const conflicts = resolveShortcutConflicts(state, globalShortcuts, { serverLabel: currentServer.label })
  if (!conflicts.length) return
  const fresh = shortcutConflictNotifier.consumeNewConflicts(conflicts)
  if (!fresh.length) return
  const names = fresh.map(item => (item.key ? `${item.label} (${item.accelerator})` : item.accelerator)).join('、')
  const actionHint = fresh.some(item => item.allowClear) ? '改键或清空' : '更换快捷键'
  ElMessage.warning(`快捷键被其他程序占用：${names}。请前往「设置 → 快捷键设置」${actionHint}。`)
}

async function refreshDpiForAutomation(settingsStore) {
  const result = await settingsStore.refreshDpiScale()
  if (result.success || result.skipped) return
  const sourceText = result.source === 'history' ? '上次识别值' : '主屏倍率'
  ElMessage.warning(`未能识别游戏窗口 DPI，正在使用${sourceText} ${result.scaleFactor}`)
}

/**
 * 初始化快捷键注册
 */
export async function initShortcuts() {
  // 使用 electronApi 封装
  const settingsStore = useSettingsStore()
  useStoryTimerStore()

  // 同步“仅在游戏窗口前台生效”开关与当前前台状态
  try {
    const storedEnabled = settingsStore.shortcutScopeEnabled
    let scopeState = await electronApi.shortcut.getScopeState()
    if (scopeState && Boolean(scopeState.enabled) !== storedEnabled) {
      scopeState = await electronApi.shortcut.setScopeEnabled(storedEnabled)
    }
    if (scopeState) settingsStore.applyShortcutScopeState(scopeState)
  } catch {
    // 门禁状态同步失败不阻断快捷键初始化
  }
  if (!disposeShortcutScopeListener) {
    disposeShortcutScopeListener = electronApi.shortcut.onScopeChanged((state) => {
      if (!state) return
      settingsStore.applyShortcutScopeState(state)
      notifyConfirmedShortcutConflicts(state, settingsStore.globalShortcuts)
      // 前台/窗口 bounds 变化（含游戏内切换显示模式）时同步刷新显示模式与 DPI 状态
      void settingsStore.refreshGameDisplayMode({ force: Boolean(state.gameForeground) })
    }) || (() => {})
  }
  void settingsStore.refreshGameDisplayMode()

  const featureStore = useFeatureModulesStore()
  const shortcuts = settingsStore.globalShortcuts
  const registeredShortcuts = filterFeatureShortcuts(shortcuts, id => featureStore.isEnabled(id))
  if (!usePriceCheckStore().settings.enabled) delete registeredShortcuts.priceCheck
  if (!useMapMechanicRollerStore().config.enabled) {
    delete registeredShortcuts.mechanicRollStart
  }

  // 从设置中初始化快捷键
  try {
    const result = await electronApi.shortcut.initFromSettings(registeredShortcuts, {
      rollbackOnFailure: false,
    })
    settingsStore.applyShortcutScopeState(result)
    if (!result?.success) {
      const names = formatShortcutError(result, settingsStore.globalShortcuts)
      const conflicts = resolveShortcutConflicts(result, settingsStore.globalShortcuts, { serverLabel: currentServer.label })
      shortcutConflictNotifier.markNotified(conflicts)
      const health = settingsStore.shortcutHealth
      const message = health.status === 'attention'
        ? `部分快捷键被其他程序占用：${names}；其余快捷键可用，可在「设置 → 快捷键设置」中改键或清空`
        : `全局快捷键被其他程序占用：${names}，可在「设置 → 快捷键设置」中改键`
      if (health.status === 'attention') ElMessage.warning(message)
      else ElMessage.error(message)
      void reportDiagnosticFailure('shortcuts', 'shortcut_registration', result, 'shortcut_registration_failed')
    } else {
      void reportDiagnosticRecovery('shortcuts', 'shortcut_registration')
    }
  } catch (err) {
    settingsStore.updateShortcutHealth({ success: false, error: err.message })
    ElMessage.error(`全局快捷键初始化失败：${err.message}`)
    void reportDiagnosticFailure('shortcuts', 'shortcut_registration', err, 'shortcut_registration_failed')
  }

  // 监听快捷键触发事件
  if (!disposeShortcutListener) {
    disposeShortcutListener = electronApi.shortcut.onTriggered((accelerator, reportFailure) => {
      const featureId = shortcutFeatureId(accelerator)
      if (featureId && (!useFeatureModulesStore().isEnabled(featureId) || !canUseGameInput(featureId))) return
      dispatchShortcutAction(accelerator, {
        itemStart: () => startCrafting({ triggeredByHotkey: true }),
        mapStart: () => startMapRolling({ triggeredByHotkey: true }),
        end: emergencyStopAll,
        portal: () => executePortalAssist({ triggeredByHotkey: true }),
        mechanicRollStart: toggleMapMechanicRoller,
        storyPrevious: () => useStoryStore().previous(),
        storyNext: () => useStoryStore().next(),
        storyTimerToggle: () => {
          const story = useStoryStore()
          const result = useStoryTimerStore().toggle(story.currentStoryPreset)
          if (result?.reason === 'game-background') {
            ElMessage.warning('请切换到游戏前台后开始或继续计时')
            void notifyGameShortcutFeedback({
              tone: 'warning',
              badge: '未在前台',
              title: '剧情计时已拦截',
              detail: '请切换到游戏前台后开始或继续计时',
              durationMs: 2600
            })
          }
          if (result?.reason === 'feature-disabled') {
            ElMessage.warning('请先开启计时浮窗模块')
            void notifyGameShortcutFeedback({
              tone: 'warning',
              badge: '未启用',
              title: '剧情计时尚未开启',
              detail: '请切回流放助手开启「计时浮窗模块」后再使用计时快捷键',
              durationMs: 2800
            })
          }
        },
        priceCheck: () => startPriceCheck({ triggeredByHotkey: true }),
      }, reportFailure)
    }) || (() => {})
  }

  if (!disposeScriptStatusListener) {
    disposeScriptStatusListener = electronApi.script.onStatusChanged((status) => useScriptStore().applyStatus(status)) || (() => {})
  }

  if (!disposeItemResultListener) {
    disposeItemResultListener = electronApi.events.onUpdateOverlay((result) => useScriptStore().applyItemResult(result)) || (() => {})
  }

  if (!disposeEmergencyStopListener) {
    disposeEmergencyStopListener = electronApi.onEmergencyStopResult?.((result) => {
      if (!result || result.source !== 'shortcut') return
      const failed = Array.isArray(result.failed) ? result.failed : []
      const stopped = Array.isArray(result.stopped) ? result.stopped : []
      if (stopped.some(item => item?.id === 'script')) {
        useScriptStore().reset()
      }
      if (failed.length) {
        ElMessage.error(`紧急停止部分失败：${failed.map(item => item.label || item.id).join('、')}`)
      } else if (stopped.length) {
        ElMessage.success(`已紧急停止：${stopped.map(item => item.label || item.id).join('、')}`)
      } else {
        ElMessage.info('当前没有运行中的自动化')
      }
    }) || (() => {})
  }

  const currentStatus = await electronApi.script.getStatus()
  useScriptStore().applyStatus(currentStatus)

  // 注意：快捷键更新应该在设置页面手动触发，避免频繁注册
}

export async function startPriceCheck({ triggeredByHotkey = false } = {}) {
  try {
    await usePriceCheckStore().checkHoveredItem({ triggeredByHotkey })
  } catch (error) {
    if (error?.code === 'CANCELED') return
    ElMessage.error(error.message || '国服查价失败')
    if (triggeredByHotkey && (error?.code === 'PRICE_CHECK_DISABLED' || /尚未添加|尚未启用/.test(String(error?.message || '')))) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '未启用',
        title: '查价功能未启用',
        detail: `${error.message || '查价器尚未启用'}，请切回流放助手查看`,
        durationMs: 2800
      })
    }
  }
}

export async function startPuzzleAnalysis() {
  const result = await usePuzzleStore().analyze()
  if (isEmergencyCancellation(result)) return result
  if (!result?.success && result?.error) ElMessage.error(result.error.message)
  return result
}

export function emergencyStopAll() {
  if (emergencyStopPromise) return emergencyStopPromise
  const run = async () => {
    try {
      const result = await electronApi.emergencyStopAll()
      if (!result) throw new Error('主进程未返回停止结果')
      const failed = Array.isArray(result.failed) ? result.failed : []
      const stopped = Array.isArray(result.stopped) ? result.stopped : []
      if (failed.length) {
        ElMessage.error(`紧急停止部分失败：${failed.map(item => item.label || item.id).join('、')}`)
      } else if (stopped.length) {
        ElMessage.success(`已紧急停止：${stopped.map(item => item.label || item.id).join('、')}`)
      } else {
        ElMessage.info('当前没有运行中的自动化')
      }
      return result
    } catch (error) {
      ElMessage.error(`紧急停止失败：${error.message || String(error)}`)
      return { success: false, stopped: [], failed: [{ id: 'emergency-stop', label: '紧急停止', error: error.message || String(error) }] }
    }
  }
  emergencyStopPromise = run().finally(() => {
    emergencyStopPromise = null
  })
  return emergencyStopPromise
}

/**
 * 开始制作
 */
export async function startCrafting(options = {}) {
  const triggeredByHotkey = Boolean(options?.triggeredByHotkey)
  if (!canUseGameInput('items')) {
    const error = '当前服务器暂未开放物品制作'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '暂未开放',
        title: '物品制作暂不可用',
        detail: error,
        durationMs: 2600
      })
    }
    return { success: false, error }
  }
  const presetStore = usePresetStore()
  const craftingKind = normalizeItemCraftingKind(options.craftingKind || presetStore.itemCraftingKind)
  return craftingKind === 'general'
    ? startGeneralCrafting({ ...options, craftingKind })
    : startSpecializedCrafting(craftingKind, options)
}

async function startSpecializedCrafting(craftingKind, {
  forceInitialCheck = false,
  usageSessionId = null,
  continueCurrencyUsage = false,
  triggeredByHotkey = false
} = {}) {
  const scriptStore = useScriptStore()
  const presetStore = usePresetStore()
  const settingsStore = useSettingsStore()
  const endShortcut = settingsStore.globalShortcuts?.end || 'Alt+3'
  scriptStore.resetItemRuntime()

  const status = await electronApi.script.getStatus()
  scriptStore.applyStatus(status)
  if (status.isRunning) {
    const error = '脚本已在运行中'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '运行中',
        title: '制作脚本已在运行中',
        detail: `请稍候或按 ${endShortcut} 急停`,
        durationMs: 2600
      })
    }
    return { success: false, error }
  }

  const sourcePreset = craftingKind === 'essence' ? presetStore.currentEssencePreset : presetStore.currentHarvestPreset
  const itemPosition = craftingKind === 'essence' ? settingsStore.essenceItemPosition : settingsStore.harvestItemPosition
  const actionPosition = craftingKind === 'essence' ? sourcePreset?.essencePosition : settingsStore.harvestCraftButtonPosition
  const validation = validateSpecializedCraftingConfig({ kind: craftingKind, preset: sourcePreset, itemPosition, actionPosition })
  if (!validation.isValid) {
    const error = validation.errors[0]
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '缺少配置',
        title: '物品制作尚未完成前置配置',
        detail: `${error}，请切回流放助手查看`,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  const checkInitialItem = forceInitialCheck || presetStore.craftingInitialChecks[craftingKind]
  const effectivePreset = specializedPresetToExecutionPreset(sourcePreset, checkInitialItem)
  try {
    await refreshDpiForAutomation(settingsStore)
    const filePaths = await electronApi.file.getPaths()
    const generationConfig = {
      globalShortcuts: settingsStore.globalShortcuts,
      currencyPositions: {},
      timingMode: settingsStore.timingMode,
      operationDelayMs: settingsStore.operationDelayMs,
      fixedTiming: settingsStore.fixedTiming,
      itemPosition,
      actionPosition,
      craftingKind,
      dpiScale: settingsStore.dpiScale,
      preset: effectivePreset,
      filePaths
    }
    const requestedUsageSessionId = usageSessionId || globalThis.crypto.randomUUID()
    const result = await electronApi.script.generateAndExecute({
      generationConfig: JSON.parse(JSON.stringify(generationConfig)),
      preset: effectivePreset,
      mode: 'items',
      craftingKind,
      usageSessionId: requestedUsageSessionId,
      continueCurrencyUsage,
      alreadyInGameForeground: (settingsStore.gameForeground ?? settingsStore.shortcutScope?.gameForeground) === true,
      requiresStashTabOcr: false
    })
    if (!isSuccessfulScriptStart(result)) {
      const error = result?.error || '后台进程未返回有效进程标识'
      ElMessage.error('脚本执行失败: ' + error)
      if (triggeredByHotkey) {
        if (isAutomationLockBusyResult(result)) {
          void notifyGameShortcutFeedback({
            tone: 'warning',
            badge: '任务繁忙',
            title: '无法启动物品制作',
            detail: formatAutomationLockBusyDetail(result, endShortcut),
            durationMs: 2800
          })
        } else {
          void notifyGameShortcutFeedback({
            tone: 'error',
            badge: '启动失败',
            title: '物品制作启动失败',
            detail: error,
            durationMs: 3000
          })
        }
      }
      return { ...(result || {}), success: false, error }
    }
    scriptStore.applyStatus({ status: 'running', ...result, craftingKind })
    recordFeatureUsage(craftingKind === 'essence' ? 'item_craft_essence' : 'item_craft_harvest')
    ElMessage.success(craftingKind === 'essence' ? '精华制作已启动' : '花园工艺已启动')
    return { ...result, success: true, craftingKind }
  } catch (error) {
    ElMessage.error('启动制作失败: ' + error.message)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'error',
        badge: '启动失败',
        title: '物品制作启动失败',
        detail: error.message || String(error),
        durationMs: 3000
      })
    }
    return { success: false, error: error.message || String(error) }
  }
}

async function startGeneralCrafting({
  craftingKind = 'general',
  forceInitialCheck = false,
  usageSessionId = null,
  continueCurrencyUsage = false,
  configurationGuideBypass = false,
  singleItemOnly = false,
  batchRecovery = null,
  triggeredByHotkey = false
} = {}) {
  const scriptStore = useScriptStore()
  const presetStore = usePresetStore()
  const settingsStore = useSettingsStore()
  const batchStore = useBatchCraftingStore()
  const endShortcut = settingsStore.globalShortcuts?.end || 'Alt+3'
  scriptStore.resetItemRuntime()

  // 检查是否已有脚本在运行
  const status = await electronApi.script.getStatus()
  scriptStore.applyStatus(status)
  if (status.isRunning) {
    const error = '脚本已在运行中'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '运行中',
        title: '制作脚本已在运行中',
        detail: `请稍候或按 ${endShortcut} 急停`,
        durationMs: 2600
      })
    }
    return { success: false, error }
  }

  // 检查是否有启用的模块
  const currentPreset = presetStore.currentItemPreset
  const effectivePreset = createItemCraftingRunPreset(currentPreset, { forceInitialCheck, singleItemOnly })
  effectivePreset.checkInitialItem = forceInitialCheck || presetStore.craftingInitialChecks.general
  if (batchRecovery) {
    effectivePreset.batchCrafting = {
      enabled: true,
      categoryIds: [...new Set((batchRecovery.targets || []).map(target => String(target.categoryId || '')).filter(Boolean))]
    }
  }

  const collectBatchPrerequisites = () => {
    const latestPreset = JSON.parse(JSON.stringify(usePresetStore().currentItemPreset))
    const latestSettings = useSettingsStore()
    return collectCraftingConfigurationIssues({
      itemPosition: latestSettings.itemPosition,
      inventory: latestSettings.inventory,
      currencyPositions: latestSettings.currencyPositions,
      stashTabSelection: latestSettings.stashTabSelection,
      preset: latestPreset,
      batchSnapshot: batchStore.hasActiveSnapshot ? batchStore.snapshot : null,
      batchSnapshotConsumed: batchStore.snapshotConsumed,
      batchCandidateCount: batchStore.candidates.length
    })
  }
  if (!batchRecovery && effectivePreset.batchCrafting?.enabled && !configurationGuideBypass) {
    const prerequisites = collectBatchPrerequisites()
    if (!prerequisites.ok) {
      if (triggeredByHotkey) {
        void notifyGameShortcutFeedback({
          tone: 'warning',
          badge: '缺少配置',
          title: '背包批量制作尚未完成配置',
          detail: '请切回流放助手完成背包或通货校准后再按快捷键',
          durationMs: 3000
        })
      }
      return runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.items,
        actionId: CONFIGURATION_ACTIONS.start,
        title: '完成背包批量制作配置',
        continueLabel: '完成',
        completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏准备好背包与通货页后再开始制作。',
        closeOnly: true,
        collect: collectBatchPrerequisites
      })
    }
  }

  let batchConfig = null
  let effectiveItemPosition = settingsStore.itemPosition
  if (effectivePreset.batchCrafting?.enabled) {
    try {
      const buildResult = batchRecovery
        ? restoreBatchConfiguration({ checkpoint: batchRecovery, preset: effectivePreset, inventory: settingsStore.inventory })
        : (batchStore.hasActiveSnapshot
            ? freezeBatchConfiguration({
                snapshot: batchStore.snapshot,
                categoryIds: effectivePreset.batchCrafting.categoryIds,
                excludedItemIds: batchStore.excludedItemIds,
                preset: effectivePreset,
                inventory: settingsStore.inventory
              })
            : buildAutoScanBatchConfiguration({
                categoryIds: effectivePreset.batchCrafting.categoryIds,
                preset: effectivePreset,
                inventory: settingsStore.inventory
              }))
      if (!buildResult.valid) throw new Error(buildResult.error)
      batchConfig = buildResult.config
      if (batchConfig.mode !== 'auto-scan') {
        const handled = new Set([...(batchConfig.completedIds || []), ...(batchConfig.skippedIds || [])])
        effectiveItemPosition = batchConfig.targets.find(target => !handled.has(target.id))?.position || settingsStore.itemPosition
      } else {
        effectiveItemPosition = settingsStore.inventory?.startPos || settingsStore.itemPosition
      }
    } catch (caught) {
      const error = caught?.message || '批量制作启动检查失败'
      ElMessage.error(error)
      if (triggeredByHotkey) {
        void notifyGameShortcutFeedback({
          tone: 'warning',
          badge: '启动拦截',
          title: '批量制作无法启动',
          detail: error,
          durationMs: 2800
        })
      }
      return { success: false, error }
    }
  }

  const collectConfiguration = () => {
    const latestPreset = createItemCraftingRunPreset(
      usePresetStore().currentItemPreset,
      { forceInitialCheck, singleItemOnly }
    )
    if (batchRecovery) latestPreset.batchCrafting = { ...effectivePreset.batchCrafting }
    const latestSettings = useSettingsStore()
    return collectCraftingConfigurationIssues({
      itemPosition: effectivePreset.batchCrafting?.enabled ? effectiveItemPosition : latestSettings.itemPosition,
      currencyPositions: latestSettings.currencyPositions,
      stashTabSelection: latestSettings.stashTabSelection,
      inventory: latestSettings.inventory,
      preset: latestPreset,
      batchSnapshot: batchRecovery ? { scanId: batchRecovery.scanId } : (batchStore.hasActiveSnapshot ? batchStore.snapshot : null),
      batchSnapshotConsumed: batchRecovery ? false : batchStore.snapshotConsumed,
      batchCandidateCount: batchRecovery
        ? Math.max(0, (batchRecovery.targets || []).length - (batchRecovery.completedIds || []).length - (batchRecovery.skippedIds || []).length)
        : batchStore.candidates.length
    })
  }
  const configurationCheck = collectConfiguration()
  if (!configurationGuideBypass && !configurationCheck.ok) {
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '缺少配置',
        title: '物品制作尚未完成前置配置',
        detail: '请切回流放助手完成装备或通货配置后再按快捷键',
        durationMs: 3000
      })
    }
    return runWithConfigurationGuide({
      moduleId: CONFIGURATION_MODULES.items,
      actionId: CONFIGURATION_ACTIONS.start,
      title: '完成物品制作配置',
      continueLabel: '完成',
      completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏准备好装备与通货页后再开始制作。',
      closeOnly: true,
      collect: collectConfiguration
    })
  }

  // 验证配置
  const validation = validateCraftingConfig({
    itemPosition: effectiveItemPosition,
    inventory: settingsStore.inventory,
    currencyPositions: settingsStore.currencyPositions,
    stashTabSelection: settingsStore.stashTabSelection,
    preset: effectivePreset,
    batchSnapshot: batchRecovery ? { scanId: batchRecovery.scanId } : (batchStore.hasActiveSnapshot ? batchStore.snapshot : null),
    batchSnapshotConsumed: batchRecovery ? false : batchStore.snapshotConsumed,
    batchCandidateCount: batchRecovery
      ? Math.max(0, (batchRecovery.targets || []).length - (batchRecovery.completedIds || []).length - (batchRecovery.skippedIds || []).length)
      : batchStore.candidates.length
  })

  if (!validation.isValid) {
    const error = validation.errors[0]
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '物品制作无法启动',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  const stashValidation = validateStashTabSelection(settingsStore.stashTabSelection)
  if (!stashValidation.valid) {
    const error = stashValidation.error
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '物品制作无法启动',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  try {
    await refreshDpiForAutomation(settingsStore)
    // 获取文件路径
    const filePaths = await electronApi.file.getPaths()

    // 生成脚本参数（最终脚本由主进程可信模板生成，避免渲染进程重复拼接与大数据 IPC 传输）
    const generationConfig = {
      globalShortcuts: settingsStore.globalShortcuts,
      currencyPositions: settingsStore.currencyPositions,
      timingMode: settingsStore.timingMode,
      operationDelayMs: settingsStore.operationDelayMs,
      fixedTiming: settingsStore.fixedTiming,
      itemPosition: effectiveItemPosition,
      dpiScale: settingsStore.dpiScale,
      stashTabSelection: stashValidation.config,
      preset: effectivePreset,
      batchConfig,
      filePaths
    }

    // Pinia 的数据是 Proxy，需要转换为普通对象才能通过 IPC 传递
    const plainPreset = effectivePreset
    const requestedUsageSessionId = batchRecovery?.usageSessionId || usageSessionId || globalThis.crypto.randomUUID()
    if (batchConfig) scriptStore.beginBatch(batchConfig, requestedUsageSessionId)

    // 生成并执行脚本
    const result = await electronApi.script.generateAndExecute({
      generationConfig: JSON.parse(JSON.stringify(generationConfig)),
      preset: plainPreset,
      mode: 'items',
      craftingKind,
      usageSessionId: requestedUsageSessionId,
      continueCurrencyUsage,
      alreadyInGameForeground: (settingsStore.gameForeground ?? settingsStore.shortcutScope?.gameForeground) === true,
      batchRecoveryContext: batchConfig && batchConfig.mode !== 'auto-scan' ? batchConfig : null,
      requiresStashTabOcr: stashValidation.config.enabled
    })

    if (isSuccessfulScriptStart(result)) {
      scriptStore.applyStatus({ status: 'running', ...result })
      recordFeatureUsage('item_craft_general')
      ElMessage.success('脚本执行成功')
      void reportDiagnosticRecovery('items', 'script_start')
      return { ...result, success: true, craftingKind }
    } else {
      const error = result?.error || '后台进程未返回有效进程标识'
      ElMessage.error('脚本执行失败: ' + error)
      if (triggeredByHotkey) {
        if (isAutomationLockBusyResult(result)) {
          void notifyGameShortcutFeedback({
            tone: 'warning',
            badge: '任务繁忙',
            title: '无法启动物品制作',
            detail: formatAutomationLockBusyDetail(result, endShortcut),
            durationMs: 2800
          })
        } else {
          void notifyGameShortcutFeedback({
            tone: 'error',
            badge: '启动失败',
            title: '物品制作启动失败',
            detail: error,
            durationMs: 3000
          })
        }
      }
      void reportDiagnosticFailure('items', 'script_start', result, 'process_start_failed')
      return { ...(result || {}), success: false, error }
    }
  } catch (error) {
    ElMessage.error('启动制作失败: ' + error.message)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'error',
        badge: '启动失败',
        title: '物品制作启动失败',
        detail: error.message || String(error),
        durationMs: 3000
      })
    }
    void reportDiagnosticFailure('items', 'script_start', error, 'process_start_failed')
    return { success: false, error: error.message || String(error) }
  }
}

/**
 * 开始地图洗练
 */
export async function startMapRolling({
  targetKind: requestedTargetKind = null,
  recovery = null,
  usageSessionId = null,
  continueCurrencyUsage = false,
  configurationGuideBypass = false,
  triggeredByHotkey = false
} = {}) {
  if (!canUseGameInput('map')) {
    const error = '当前服务器暂未开放地图制作'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '暂未开放',
        title: '地图制作暂不可用',
        detail: error,
        durationMs: 2600
      })
    }
    return { success: false, error }
  }
  const scriptStore = useScriptStore()
  const presetStore = usePresetStore()
  const settingsStore = useSettingsStore()
  const endShortcut = settingsStore.globalShortcuts?.end || 'Alt+3'

  // 检查是否已有脚本在运行
  const status = await electronApi.script.getStatus()
  scriptStore.applyStatus(status)
  if (status.isRunning) {
    const error = '脚本已在运行中'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '运行中',
        title: '制作脚本已在运行中',
        detail: `请稍候或按 ${endShortcut} 急停`,
        durationMs: 2600
      })
    }
    return { success: false, error }
  }

  // 获取当前预设和配置（优先使用显式传入或恢复点携带的目标类型，避免与地图页 tab 互相覆盖）
  const explicitTargetKind = ['atlas', 'chart', 'heist'].includes(requestedTargetKind)
    ? requestedTargetKind
    : ['atlas', 'chart', 'heist'].includes(recovery?.targetKind)
      ? recovery.targetKind
      : null
  const targetKind = explicitTargetKind || presetStore.mapRollingKind
  if (currentServer.id === 'international' && targetKind === 'chart') {
    const error = '国际服本赛季不适配海图制作，请选择异界地图或契约蓝图；已有预设保留'
    ElMessage.warning(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '暂未开放',
        title: '地图制作暂不可用',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }
  const currentPreset = targetKind === 'heist' ? presetStore.currentHeistPreset : targetKind === 'chart'
    ? presetStore.currentChartPreset
    : presetStore.currentMapPreset
  const storedMapConfig = targetKind === 'heist' ? currentPreset.heist : targetKind === 'chart'
    ? currentPreset.chart
    : currentPreset.map

  const mapConfig = storedMapConfig
    ? getActiveMapRollingConfig(
      targetKind === 'chart' ? {} : storedMapConfig,
      targetKind === 'chart' ? storedMapConfig : null,
      targetKind,
      currentServer.id
    )
    : null

  const collectConfiguration = () => {
    const latestPresets = usePresetStore()
    const latestSettings = useSettingsStore()
    const latestKind = explicitTargetKind || latestPresets.mapRollingKind
    const latestPreset = latestKind === 'heist' ? latestPresets.currentHeistPreset : latestKind === 'chart'
      ? latestPresets.currentChartPreset
      : latestPresets.currentMapPreset
    const latestStored = latestKind === 'heist' ? latestPreset.heist : latestKind === 'chart' ? latestPreset.chart : latestPreset.map
    const latestMapConfig = latestStored
      ? getActiveMapRollingConfig(
        latestKind === 'chart' ? {} : latestStored,
        latestKind === 'chart' ? latestStored : null,
        latestKind,
        currentServer.id
      )
      : null
    return collectMapConfigurationIssues({
      inventory: latestSettings.inventory,
      currencyPositions: latestSettings.currencyPositions,
      stashTabSelection: latestSettings.stashTabSelection,
      mapConfig: latestMapConfig
    })
  }
  const configurationCheck = collectConfiguration()
  if (!configurationGuideBypass && !configurationCheck.ok) {
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '缺少配置',
        title: '地图制作尚未完成前置配置',
        detail: '请切回流放助手完成背包或通货配置后再按快捷键',
        durationMs: 3000
      })
    }
    return runWithConfigurationGuide({
      moduleId: CONFIGURATION_MODULES.map,
      actionId: CONFIGURATION_ACTIONS.start,
      title: targetKind === 'heist' ? '完成契约蓝图配置' : targetKind === 'chart' ? '完成航海海图配置' : '完成地图制作配置',
      continueLabel: '完成',
      completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏准备好背包与通货页后再开始制作。',
      closeOnly: true,
      collect: collectConfiguration
    })
  }
  if (!mapConfig) {
    const error = '当前预设未包含地图配置'
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '地图制作无法启动',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  // 验证背包首格坐标（从全局设置中读取）
  const validation = validateMapRollingConfig({
    inventory: settingsStore.inventory,
    currencyPositions: settingsStore.currencyPositions,
    mapConfig
  })

  if (!validation.isValid) {
    const error = validation.errors[0]
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '地图制作无法启动',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  const stashValidation = validateStashTabSelection(settingsStore.stashTabSelection)
  if (!stashValidation.valid) {
    const error = stashValidation.error
    ElMessage.error(error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '地图制作无法启动',
        detail: error,
        durationMs: 2800
      })
    }
    return { success: false, error }
  }

  const recoveryValidation = validateMapRecovery(recovery, {
    targetKind,
    rows: mapConfig.grid?.rows || 5,
    cols: mapConfig.grid?.cols || 12
  })
  if (!recoveryValidation.valid) {
    ElMessage.error(recoveryValidation.error)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '配置无效',
        title: '地图制作无法启动',
        detail: recoveryValidation.error,
        durationMs: 2800
      })
    }
    return { success: false, error: recoveryValidation.error }
  }

  try {
    await refreshDpiForAutomation(settingsStore)
    // 获取文件路径
    const filePaths = await electronApi.file.getPaths()

    // 生成脚本参数
    const generationConfig = {
      globalShortcuts: settingsStore.globalShortcuts,
      currencyPositions: settingsStore.currencyPositions,
      inventory: settingsStore.inventory,
      timingMode: settingsStore.timingMode,
      operationDelayMs: settingsStore.operationDelayMs,
      fixedTiming: settingsStore.fixedTiming,
      mapConfig: mapConfig,
      recovery: recoveryValidation.value,
      dpiScale: settingsStore.dpiScale,
      stashTabSelection: stashValidation.config,
      filePaths
    }

    // Pinia 的数据是 Proxy，需要转换为普通对象才能通过 IPC 传递
    const plainPreset = JSON.parse(JSON.stringify({
      id: currentPreset.id,
      name: currentPreset.name,
      map: mapConfig
    }))
    const requestedUsageSessionId = usageSessionId || globalThis.crypto.randomUUID()

    // 生成并执行脚本
    const result = await electronApi.script.generateAndExecute({
      generationConfig: JSON.parse(JSON.stringify(generationConfig)),
      preset: plainPreset,
      mode: 'map',
      usageSessionId: requestedUsageSessionId,
      continueCurrencyUsage,
      alreadyInGameForeground: (settingsStore.gameForeground ?? settingsStore.shortcutScope?.gameForeground) === true,
      requiresStashTabOcr: stashValidation.config.enabled
    })

    if (isSuccessfulScriptStart(result)) {
      scriptStore.applyStatus({ status: 'running', ...result })
      const featureId = targetKind === 'heist'
        ? 'map_roll_heist'
        : targetKind === 'chart'
          ? 'legacy_league'
          : 'map_roll_atlas'
      recordFeatureUsage(featureId)
      ElMessage.success('地图洗练脚本执行成功')
      void reportDiagnosticRecovery('map', 'script_start')
      return { ...result, success: true }
    } else {
      const error = result?.error || '后台进程未返回有效进程标识'
      ElMessage.error('脚本执行失败: ' + error)
      if (triggeredByHotkey) {
        if (isAutomationLockBusyResult(result)) {
          void notifyGameShortcutFeedback({
            tone: 'warning',
            badge: '任务繁忙',
            title: '无法启动地图制作',
            detail: formatAutomationLockBusyDetail(result, endShortcut),
            durationMs: 2800
          })
        } else {
          void notifyGameShortcutFeedback({
            tone: 'error',
            badge: '启动失败',
            title: '地图制作启动失败',
            detail: error,
            durationMs: 3000
          })
        }
      }
      void reportDiagnosticFailure('map', 'script_start', result, 'process_start_failed')
      return { ...(result || {}), success: false, error }
    }
  } catch (error) {
    ElMessage.error('启动制作失败: ' + error.message)
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'error',
        badge: '启动失败',
        title: '地图制作启动失败',
        detail: error.message || String(error),
        durationMs: 3000
      })
    }
    void reportDiagnosticFailure('map', 'script_start', error, 'process_start_failed')
    return { success: false, error: error.message || String(error) }
  }
}

/**
 * 停止制作
 */
export async function stopCrafting() {
  const scriptStore = useScriptStore()

  try {
    const atlasStatus = await electronApi.puzzle.getAutoPlacementStatus?.()
    if (['validating', 'running'].includes(atlasStatus?.status)) {
      await electronApi.puzzle.stopAutoPlacement('shortcut')
    }
    const result = await electronApi.script.stop()
    if (result.success) {
      scriptStore.reset()
      await electronApi.file.watcher.stop()
      ElMessage.success('脚本已停止')
    }
  } catch (error) {
    ElMessage.error('停止脚本失败: ' + error.message)
  }
}

/**
 * 更新快捷键注册
 */
export async function updateShortcuts(candidateShortcuts = null, { targetKey = '', rollbackOnFailure = true, silentOnFailure = false } = {}) {
  const settingsStore = useSettingsStore()
  const shortcuts = normalizeGlobalShortcutSettings(candidateShortcuts || settingsStore.globalShortcuts)

  const validation = validateShortcuts(shortcuts, { requiredKeys: ['end'] })
  if (!validation.isValid) throw new Error(validation.error)

  // 从设置中重新初始化快捷键
  const featureStore = useFeatureModulesStore()
  const registeredShortcuts = filterFeatureShortcuts(shortcuts, id => featureStore.isEnabled(id))
  if (!usePriceCheckStore().settings.enabled) delete registeredShortcuts.priceCheck
  if (!useMapMechanicRollerStore().config.enabled) {
    delete registeredShortcuts.mechanicRollStart
  }
  const initOptions = {}
  if (targetKey) initOptions.targetKey = targetKey
  if (rollbackOnFailure === false) initOptions.rollbackOnFailure = false
  if (silentOnFailure) initOptions.silent = true
  const hasInitOptions = Object.keys(initOptions).length > 0
  const result = hasInitOptions
    ? await electronApi.shortcut.initFromSettings(registeredShortcuts, initOptions)
    : await electronApi.shortcut.initFromSettings(registeredShortcuts)
  if (!result?.success) {
    const names = formatShortcutError(result, shortcuts)
    if ((targetKey && result?.rolledBack === false) || (rollbackOnFailure === false && result?.rolledBack !== true)) {
      settingsStore.applyShortcutScopeState(result)
      return result
    }
    if (!silentOnFailure) {
      settingsStore.updateShortcutHealth({ ...result, error: `注册失败：${names}` })
    }
    throw new Error(`全局快捷键注册失败（可能被其他程序占用）：${names}`)
  }
  settingsStore.applyShortcutScopeState(result)
  return result
}

export async function commitGlobalShortcut(key, value, { silentOnFailure = false } = {}) {
  const settingsStore = useSettingsStore()
  const previous = normalizeGlobalShortcutSettings(settingsStore.globalShortcuts)
  const candidate = normalizeGlobalShortcutSettings({ ...settingsStore.globalShortcuts, [key]: value })
  await updateShortcuts(candidate, { targetKey: key, silentOnFailure })
  settingsStore.updateGlobalShortcuts({ [key]: candidate[key] })
  try {
    if (key === 'priceCheck' && useFeatureModulesStore().isEnabled('price-check')) {
      await usePriceCheckStore().syncRuntime({ shortcut: candidate[key] })
    }
  } catch (error) {
    settingsStore.updateGlobalShortcuts({ [key]: previous[key] })
    try {
      await updateShortcuts(previous, { rollbackOnFailure: false })
      if (useFeatureModulesStore().isEnabled('price-check')) {
        await usePriceCheckStore().syncRuntime({ shortcut: previous[key] })
      }
    } catch (rollbackError) {
      throw new Error(`${error.message}；恢复原快捷键失败：${rollbackError.message}`, { cause: error })
    }
    throw error
  }
  recordOnboardingCompleted()
  return candidate[key]
}

export async function replaceConflictingShortcutWithSafeAlternative(
  featureKey,
  {
    failedAccelerators = [],
    probe = null,
    commit = commitGlobalShortcut,
    settingsStore = null
  } = {}
) {
  const store = settingsStore || useSettingsStore()
  const key = String(featureKey || '').trim()
  const knownFailed = [
    ...(Array.isArray(failedAccelerators) ? failedAccelerators : []),
    store?.shortcutConflictMap?.[key]?.accelerator || ''
  ].filter(Boolean)
  const useDefaultCommit = commit === commitGlobalShortcut
  const effectiveProbe = typeof probe === 'function'
    ? probe
    : (useDefaultCommit && typeof electronApi.shortcut?.probeAvailability === 'function'
        ? (acc) => electronApi.shortcut.probeAvailability(acc)
        : null)
  return replaceShortcutWithSafeAlternative(key, {
    currentShortcuts: store?.globalShortcuts || {},
    failedAccelerators: knownFailed,
    serverLabel: currentServer.label,
    probe: effectiveProbe,
    onExhausted: async () => {
      if (!useDefaultCommit || typeof electronApi.shortcut?.getScopeState !== 'function') return
      const scopeState = await electronApi.shortcut.getScopeState()
      if (scopeState) store?.applyShortcutScopeState?.(scopeState)
    },
    commit: useDefaultCommit
      ? (targetKey, accelerator) => commitGlobalShortcut(targetKey, accelerator, { silentOnFailure: true })
      : commit
  })
}
