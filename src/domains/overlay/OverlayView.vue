<template>
  <div class="overlay-view-wrapper">
    <OverlayContent 
      :item-info="itemInfo"
      :settings="settings"
      :logs="recentOperations"
      :operation-log-expanded="operationLogExpanded"
      :currency-usage="currencyUsage"
      :is-completed="isCompleted"
      :is-stopped="isStopped"
      :is-restarting="isRestarting"
      :can-retry="canRetry"
      :can-resume-batch="canResumeBatch"
      :can-rescan="canRescan"
      :can-relocate="canRelocate"
      :stop-reason="stopReason"
      :stop-error-code="stopErrorCode"
      :show-builtin-localization-hint="showBuiltinLocalizationHint"
      :failure-detail="failureDetail"
      :allow-drag="true"
      :map-stats="mapStats"
      :batch-progress="batchProgress"
      :emergency-stop-shortcut="emergencyStopShortcut"
      @confirm="handleConfirmCompletion"
      @restart="handleRestart"
      @retry="handleRetry"
      @resume-batch="handleBatchResume"
      @rescan="handleBatchRescan"
      @relocate="handleRelocate"
      @open-localization="handleOpenLocalization"
      @toggle-operation-log="operationLogExpanded = !operationLogExpanded"
      @close="handleClose"
    />
  </div>
</template>

<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { usePresetStore } from '@/stores/preset'
import { startCrafting, startMapRolling } from '@/utils/scriptService'
import { restartCraftingWithLatestConfig, retryAutomationWithLatestConfig } from '@/utils/craftingRestart'
import OverlayContent from './components/OverlayContent.vue'
import { normalizeCurrencyUsage } from '../../../shared/craftingCurrencyCatalog.js'
import { isCorrectableConfigurationFailure } from '@/domains/configurationGuide/configurationFailures.js'
import {
  appendCraftingOperation,
  createCraftingOperationState,
  visibleCraftingOperations
} from './craftingOperationLog.js'
import { extractFailureDetail, resolveRetryFailureState } from './overlayRetryState.js'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { resolveCraftingOverlayLogHeights } from '../../../shared/overlayFontScale.js'
import { currentServer } from '@/utils/serverContext.js'
import { shouldShowBuiltinLocalizationHint } from '../../../shared/localizationCompatibilityHint.js'

const settingsStore = useSettingsStore()
const presetStore = usePresetStore()
useOverlayFontScale('crafting', {
  onChange: (factor) => {
    if (typeof document === 'undefined') return
    const heights = resolveCraftingOverlayLogHeights(factor)
    document.documentElement.style.setProperty('--overlay-log-collapsed-height', `${heights.collapsed}px`)
    document.documentElement.style.setProperty('--overlay-log-expanded-height', `${heights.expanded}px`)
  }
})
// 使用本地 ref 存储设置，以便响应 IPC 更新
const settings = ref({ ...settingsStore.overlaySettings })
const emergencyStopShortcut = computed(() => settingsStore.globalShortcuts?.end || 'Alt+3')

const itemInfo = ref(null)
const usageSessionId = ref(null)
const currencyUsage = ref({})
const operationLogState = ref(createCraftingOperationState())
const activeOperationMode = ref('items')
const operationLogExpanded = ref(false)
const recentOperations = computed(() => visibleCraftingOperations(operationLogState.value, activeOperationMode.value))
const isCompleted = ref(false) // 是否制作完成
const isStopped = ref(false) // 是否已停止
const isRestarting = ref(false) // 是否正在重新启动制作
const stopReason = ref('') // 结构化运行失败原因
const stopErrorCode = ref('')
const ownLocalizationApplied = ref(null)
const stopMode = ref(null)
const stopCraftingKind = ref(null)
const stopTermination = ref(null)
const failureDetail = ref(null)
const recoveryCheckpoint = ref(null)
const mapStats = ref(null) // 地图统计信息
const activeBatchMode = ref(null)
const batchProgress = ref(null)
const batchRecoveryCheckpoint = ref(null)
const batchRecoveryChecked = ref(false)
let outputLineBuffer = ''
let overlayRunResetCount = 0
let overlayFailureEventCount = 0
const isMapCategory = (category) => category === '异界地图' || category === '地图' || ['契约', '蓝图'].includes(category)
const isAutoScanBatch = computed(() => activeBatchMode.value === 'auto-scan' || batchProgress.value?.mode === 'auto-scan')
const isSnapshotBatch = computed(() => Boolean(batchRecoveryCheckpoint.value) || activeBatchMode.value === 'snapshot' || (Boolean(batchProgress.value) && !isAutoScanBatch.value))
const canResumeBatch = computed(() => isStopped.value && !isCompleted.value && stopTermination.value === 'abnormal' && Boolean(batchRecoveryCheckpoint.value?.recoverable))
const canRetry = computed(() => isStopped.value && !isCompleted.value && stopTermination.value === 'abnormal' && batchRecoveryChecked.value && !batchRecoveryCheckpoint.value && !isSnapshotBatch.value)
const canRescan = computed(() => isStopped.value && !isCompleted.value && stopTermination.value === 'abnormal' && isSnapshotBatch.value && !canRetry.value)
const canRelocate = computed(() => canRetry.value && isCorrectableConfigurationFailure({
  moduleId: stopMode.value === 'map' ? 'map' : 'items',
  actionId: 'start',
  ...failureDetail.value
}))
const showBuiltinLocalizationHint = computed(() => (
  ownLocalizationApplied.value === false
  && shouldShowBuiltinLocalizationHint({
    serverId: currentServer.id,
    ownLocalizationApplied: false,
    errorCode: stopErrorCode.value || failureDetail.value?.failureCode || ''
  })
))

function mergeMapStats(previousStats, incomingStats) {
  if (!incomingStats) {
    return previousStats
  }

  return {
    processedCount: Math.max(previousStats?.processedCount || 0, incomingStats.processedCount || 0),
    qualifiedCount: Math.max(previousStats?.qualifiedCount || 0, incomingStats.qualifiedCount || 0),
    blacklistStats: {
      ...(previousStats?.blacklistStats || {}),
      ...(incomingStats.blacklistStats || {})
    },
    whitelistStats: {
      ...(previousStats?.whitelistStats || {}),
      ...(incomingStats.whitelistStats || {})
    }
  }
}

function resetOverlayState({ resetCurrencyUsage = true, resetOutputBuffer = true, preserveBatchState = false } = {}) {
  electronApi.window.disarmOverlayOutsideClickClose()
  itemInfo.value = null
  operationLogExpanded.value = false
  if (resetCurrencyUsage) {
    usageSessionId.value = null
    currencyUsage.value = {}
  }
  isCompleted.value = false
  isStopped.value = false
  stopReason.value = ''
  stopErrorCode.value = ''
  ownLocalizationApplied.value = null
  stopMode.value = null
  stopCraftingKind.value = null
  stopTermination.value = null
  recoveryCheckpoint.value = null
  failureDetail.value = null
  mapStats.value = null
  if (!preserveBatchState) {
    activeBatchMode.value = null
    batchProgress.value = null
    batchRecoveryCheckpoint.value = null
    batchRecoveryChecked.value = false
  }
  if (resetOutputBuffer) outputLineBuffer = ''
}

function applyBatchProgressEvent(event) {
  const mode = event.batchMode === 'auto-scan' ? 'auto-scan' : (batchProgress.value?.mode || activeBatchMode.value || 'snapshot')
  activeBatchMode.value = mode
  const skippedItems = Array.isArray(event.skippedItems)
    ? event.skippedItems
    : (event.event === 'crafting-batch-item-skipped' && event.currentItem
        ? [...(batchProgress.value?.skippedItems || []), {
            id: event.currentItem.id || '',
            displayName: event.currentItem.displayName || event.currentItem.baseType || '未知物品',
            x: Number(event.currentItem.x || 0),
            y: Number(event.currentItem.y || 0),
            reason: String(event.reason || '已跳过'),
            code: String(event.code || '')
          }]
        : (batchProgress.value?.skippedItems || []))
  batchProgress.value = {
    mode,
    total: event.total,
    completed: event.completed,
    skipped: Number(event.skipped ?? skippedItems.length ?? 0),
    remaining: event.remaining,
    currentItem: event.currentItem || null,
    skippedItems
  }
}

function applyBatchRecoveryCheckpoint(checkpoint) {
  batchRecoveryCheckpoint.value = checkpoint?.recoverable ? checkpoint : null
  if (!batchRecoveryCheckpoint.value) return
  const completedIds = new Set(batchRecoveryCheckpoint.value.completedIds || [])
  const skippedIds = new Set(batchRecoveryCheckpoint.value.skippedIds || [])
  const handledIds = new Set([...completedIds, ...skippedIds])
  const currentItem = batchRecoveryCheckpoint.value.targets.find(target => target.id === batchRecoveryCheckpoint.value.currentItemId && !handledIds.has(target.id))
    || batchRecoveryCheckpoint.value.targets.find(target => !handledIds.has(target.id))
    || null
  batchProgress.value = {
    mode: 'snapshot',
    total: batchRecoveryCheckpoint.value.targets.length,
    completed: completedIds.size,
    skipped: skippedIds.size,
    remaining: Math.max(0, batchRecoveryCheckpoint.value.targets.length - handledIds.size),
    currentItem,
    skippedItems: batchProgress.value?.skippedItems || []
  }
}

async function refreshBatchRecovery() {
  try {
    const result = await electronApi.batchCrafting.getRecovery()
    if (!result?.success) {
      batchRecoveryChecked.value = false
      return undefined
    }
    applyBatchRecoveryCheckpoint(result.checkpoint)
    batchRecoveryChecked.value = true
    return batchRecoveryCheckpoint.value
  } catch {
    batchRecoveryChecked.value = false
    return undefined
  }
}

function applyCurrencyUsageSnapshot(data) {
  if (Object.prototype.hasOwnProperty.call(data || {}, 'usageSessionId')) {
    usageSessionId.value = typeof data.usageSessionId === 'string' ? data.usageSessionId : null
  }
  if (Object.prototype.hasOwnProperty.call(data || {}, 'currencyUsage')) {
    currencyUsage.value = normalizeCurrencyUsage(data.currencyUsage)
  }
}

function applyStructuredScriptEvent(line) {
  const text = String(line || '').trim()
  if (!text.startsWith('EVENT ')) return
  try {
    const event = JSON.parse(text.slice(6))
    if (event.event === 'crafting-operation') {
      activeOperationMode.value = event.mode === 'map' ? 'map' : 'items'
      if (event.phase === 'session' && event.action === 'start') {
        operationLogExpanded.value = false
      }
      operationLogState.value = appendCraftingOperation(operationLogState.value, event)
      return
    }
    if (event.event === 'crafting-recovery-checkpoint') {
      recoveryCheckpoint.value = event.recovery || recoveryCheckpoint.value
      if (event.recovery) {
        mapStats.value = mergeMapStats(mapStats.value, {
          processedCount: event.recovery.processedCount,
          qualifiedCount: event.recovery.qualifiedCount,
          blacklistStats: event.recovery.blacklistStats,
          whitelistStats: event.recovery.whitelistStats
        })
      }
      return
    }
    if (event.event === 'crafting-manual-stopped') {
      stopMode.value = event.mode || stopMode.value
      stopCraftingKind.value = event.craftingKind || stopCraftingKind.value
      stopTermination.value = 'manual'
      stopReason.value = event.reason || '用户主动停止制作'
      stopErrorCode.value = ''
      isStopped.value = true
      isCompleted.value = false
      batchRecoveryCheckpoint.value = null
      batchRecoveryChecked.value = true
      return
    }
    if (event.event === 'crafting-completed') {
      stopMode.value = event.mode || stopMode.value
      stopCraftingKind.value = event.craftingKind || stopCraftingKind.value
      stopTermination.value = 'completed'
      batchRecoveryCheckpoint.value = null
      batchRecoveryChecked.value = true
      isCompleted.value = true
      isStopped.value = false
      return
    }
    if (event.event?.startsWith('crafting-batch-')) {
      applyBatchProgressEvent(event)
      if (event.event === 'crafting-batch-completed') {
        stopTermination.value = 'completed'
        isCompleted.value = true
        isStopped.value = false
        batchRecoveryCheckpoint.value = null
        batchRecoveryChecked.value = true
      }
      if (event.event !== 'crafting-batch-preflight-failed') return
    }
    if (!['crafting-startup-failed', 'crafting-runtime-stopped', 'currency-preflight-failed', 'stash-tab-selection-failed', 'crafting-batch-preflight-failed'].includes(event.event)) return
    stopMode.value = event.mode || stopMode.value
    stopCraftingKind.value = event.craftingKind || stopCraftingKind.value
    stopTermination.value = 'abnormal'
    recoveryCheckpoint.value = event.recovery || recoveryCheckpoint.value
    failureDetail.value = extractFailureDetail(event)
    stopErrorCode.value = String(event.errorCode || event.failureCode || event.code || stopErrorCode.value || '').trim()
    if (typeof event.ownLocalizationApplied === 'boolean') {
      ownLocalizationApplied.value = event.ownLocalizationApplied
    }
    stopReason.value = event.reason || (event.event === 'stash-tab-selection-failed'
      ? '仓库页自动选择失败'
      : event.event === 'currency-preflight-failed'
        ? '通货启动预检失败'
        : event.event === 'crafting-runtime-stopped'
          ? '游戏窗口运行中失去前台'
          : '制作脚本启动失败')
    overlayFailureEventCount += 1
    isStopped.value = true
    isCompleted.value = false
    batchRecoveryChecked.value = false
    void refreshBatchRecovery()
  } catch {
    // 非完整或非 JSON 日志继续按普通文本展示
  }
}

// 日志只更新运行状态；通货账单只接受主进程的规范化快照。
const handleScriptOutput = (data) => {
  if (data.type === 'stdout' && data.data) {
    outputLineBuffer += data.data
    const completeLines = outputLineBuffer.split(/\r?\n/)
    outputLineBuffer = completeLines.pop() || ''
    for (const line of completeLines) {
      // 流程事件与文本按行处理，物品阶段的“[完成]”只作为日志。
      if (line.trim().startsWith('EVENT ')) {
        applyStructuredScriptEvent(line)
        continue
      }
      if (line.includes('[开始]') && !stopReason.value) {
        resetOverlayState({ resetCurrencyUsage: false, resetOutputBuffer: false, preserveBatchState: true })
      }
      const isMapMode = mapStats.value !== null || isMapCategory(itemInfo.value?.category)
      if (isMapMode && line.includes('[完成]') && line.includes('地图洗练结束')) {
        isCompleted.value = true
      }
    }
  }
}

function handleConfirmCompletion() {
  // 确认完成，关闭覆盖层
  electronApi.window.closeOverlay()
}

// 完成或停止态（含 Alt+3 急停与报错停止）均布防"点击外部自动关闭"，避免透明置顶窗长期空挂在游戏上方；
// 重新开始/重新运行时解除布防，防止游戏窗口抢焦点误关浮窗
watch([isCompleted, isStopped], ([completed, stopped]) => {
  if (completed || stopped) electronApi.window.armOverlayOutsideClickClose()
  else electronApi.window.disarmOverlayOutsideClickClose()
})

function restoreCompletedState(snapshot, error) {
  itemInfo.value = snapshot.itemInfo
  usageSessionId.value = snapshot.usageSessionId
  currencyUsage.value = snapshot.currencyUsage
  mapStats.value = snapshot.mapStats
  isCompleted.value = true
  isStopped.value = false
  stopReason.value = error || '重新开始物品制作失败'
  electronApi.window.armOverlayOutsideClickClose()
}

function stoppedSnapshot() {
  return {
    itemInfo: itemInfo.value,
    usageSessionId: usageSessionId.value,
    currencyUsage: { ...currencyUsage.value },
    mapStats: mapStats.value,
    stopMode: stopMode.value,
    stopCraftingKind: stopCraftingKind.value,
    stopTermination: stopTermination.value,
    recovery: recoveryCheckpoint.value,
    activeBatchMode: activeBatchMode.value,
    batchRecovery: batchRecoveryCheckpoint.value,
    batchProgress: batchProgress.value,
    failureDetail: failureDetail.value ? { ...failureDetail.value } : null,
    errorCode: stopErrorCode.value,
    ownLocalizationApplied: ownLocalizationApplied.value,
    reason: stopReason.value
  }
}

function restoreStoppedState(snapshot, error) {
  itemInfo.value = snapshot.itemInfo
  usageSessionId.value = snapshot.usageSessionId
  currencyUsage.value = snapshot.currencyUsage
  mapStats.value = snapshot.mapStats
  stopMode.value = snapshot.stopMode
  stopCraftingKind.value = snapshot.stopCraftingKind
  stopTermination.value = snapshot.stopTermination
  recoveryCheckpoint.value = snapshot.recovery
  activeBatchMode.value = snapshot.activeBatchMode ?? null
  batchRecoveryCheckpoint.value = snapshot.batchRecovery
  batchProgress.value = snapshot.batchProgress
  batchRecoveryChecked.value = true
  failureDetail.value = snapshot.failureDetail
  stopErrorCode.value = String(snapshot.errorCode || '').trim()
  if (typeof snapshot.ownLocalizationApplied === 'boolean' || snapshot.ownLocalizationApplied === null) {
    ownLocalizationApplied.value = snapshot.ownLocalizationApplied
  }
  stopReason.value = error || snapshot.reason || '重新启动制作失败'
  isCompleted.value = false
  isStopped.value = true
  electronApi.window.armOverlayOutsideClickClose()
}

async function handleRestart() {
  if (isRestarting.value) return

  const completedSnapshot = {
    itemInfo: itemInfo.value,
    usageSessionId: usageSessionId.value,
    currencyUsage: { ...currencyUsage.value },
    mapStats: mapStats.value
  }

  isRestarting.value = true
  stopReason.value = ''
  electronApi.window.disarmOverlayOutsideClickClose()
  try {
    const result = await restartCraftingWithLatestConfig({ presetStore, settingsStore, startCrafting, craftingKind: stopCraftingKind.value })
    if (!result?.success) {
      restoreCompletedState(completedSnapshot, result?.error)
    }
  } catch (error) {
    restoreCompletedState(completedSnapshot, error?.message)
  } finally {
    isRestarting.value = false
  }
}

async function handleRetry() {
  if (isRestarting.value || !canRetry.value) return
  const snapshot = stoppedSnapshot()
  const resetCountBefore = overlayRunResetCount
  const failureCountBefore = overlayFailureEventCount
  isRestarting.value = true
  electronApi.window.disarmOverlayOutsideClickClose()
  try {
    const result = await retryAutomationWithLatestConfig({
          mode: stopMode.value === 'map' ? 'map' : 'items',
          craftingKind: stopCraftingKind.value,
          recovery: recoveryCheckpoint.value,
          preserveBatchMode: isAutoScanBatch.value,
          usageSessionId: usageSessionId.value,
          presetStore,
          settingsStore,
          startCrafting,
          startMapRolling
        })
    if (!result?.success) {
      const nextFailure = resolveRetryFailureState({
        snapshot,
        result,
        currentFailureDetail: failureDetail.value,
        currentStopReason: stopReason.value,
        receivedNewReset: overlayRunResetCount > resetCountBefore,
        receivedNewFailure: overlayFailureEventCount > failureCountBefore
      })
      const nextSnapshot = {
        ...nextFailure.snapshot,
        errorCode: String(result?.errorCode || result?.failureCode || result?.code || nextFailure.snapshot?.errorCode || '').trim(),
        ...(typeof result?.ownLocalizationApplied === 'boolean' ? { ownLocalizationApplied: result.ownLocalizationApplied } : {})
      }
      restoreStoppedState(nextSnapshot, nextFailure.stopReason)
      return
    }
    if (overlayFailureEventCount === failureCountBefore) {
      stopReason.value = ''
      stopErrorCode.value = ''
      stopTermination.value = null
      isStopped.value = false
    }
  } catch (error) {
    const nextFailure = resolveRetryFailureState({
      snapshot,
      result: { error },
      currentFailureDetail: failureDetail.value,
      currentStopReason: stopReason.value,
      receivedNewReset: overlayRunResetCount > resetCountBefore,
      receivedNewFailure: overlayFailureEventCount > failureCountBefore
    })
    restoreStoppedState(nextFailure.snapshot, nextFailure.stopReason)
  } finally {
    isRestarting.value = false
  }
}

async function handleBatchResume() {
  if (isRestarting.value || !canResumeBatch.value) return
  const snapshot = stoppedSnapshot()
  const resetCountBefore = overlayRunResetCount
  const failureCountBefore = overlayFailureEventCount
  isRestarting.value = true
  electronApi.window.disarmOverlayOutsideClickClose()
  try {
    const checkpoint = await refreshBatchRecovery()
    if (checkpoint === undefined) {
      restoreStoppedState(snapshot, '无法读取批量恢复状态，请稍后重试')
      return
    }
    if (!checkpoint) {
      restoreStoppedState(snapshot, '批量恢复检查点已失效，请返回重新扫描')
      return
    }
    const result = await retryAutomationWithLatestConfig({
      mode: 'items',
      batchRecovery: checkpoint,
      usageSessionId: checkpoint.usageSessionId,
      presetStore,
      settingsStore,
      startCrafting,
      startMapRolling
    })
    if (!result?.success) {
      const nextFailure = resolveRetryFailureState({
        snapshot,
        result,
        currentFailureDetail: failureDetail.value,
        currentStopReason: stopReason.value,
        receivedNewReset: overlayRunResetCount > resetCountBefore,
        receivedNewFailure: overlayFailureEventCount > failureCountBefore
      })
      const nextSnapshot = {
        ...nextFailure.snapshot,
        errorCode: String(result?.errorCode || result?.failureCode || result?.code || nextFailure.snapshot?.errorCode || '').trim(),
        ...(typeof result?.ownLocalizationApplied === 'boolean' ? { ownLocalizationApplied: result.ownLocalizationApplied } : {})
      }
      restoreStoppedState(nextSnapshot, nextFailure.stopReason)
      return
    }
    batchRecoveryCheckpoint.value = null
    batchRecoveryChecked.value = false
    if (overlayFailureEventCount === failureCountBefore) {
      stopReason.value = ''
      stopErrorCode.value = ''
      stopTermination.value = null
      isStopped.value = false
    }
  } catch (error) {
    const nextFailure = resolveRetryFailureState({
      snapshot,
      result: { error },
      currentFailureDetail: failureDetail.value,
      currentStopReason: stopReason.value,
      receivedNewReset: overlayRunResetCount > resetCountBefore,
      receivedNewFailure: overlayFailureEventCount > failureCountBefore
    })
    restoreStoppedState(nextFailure.snapshot, nextFailure.stopReason)
  } finally {
    isRestarting.value = false
  }
}

async function handleBatchRescan() {
  if (isRestarting.value || !canRescan.value) return
  const result = await electronApi.batchCrafting.returnToScan()
  if (!result?.success) {
    stopReason.value = result?.error || '无法返回批量制作页'
    return
  }
  batchRecoveryCheckpoint.value = null
  batchRecoveryChecked.value = true
}

async function handleRelocate() {
  if (!canRelocate.value) return
  const response = await electronApi.configurationGuide.openFromOverlay({
    moduleId: stopMode.value === 'map' ? 'map' : 'items',
    actionId: 'start',
    focusIssueId: failureDetail.value.configurationIssueId,
    ...(failureDetail.value.failureCode ? { failureCode: failureDetail.value.failureCode } : {}),
    ...(failureDetail.value.expected ? { expected: failureDetail.value.expected } : {}),
    ...(failureDetail.value.actual ? { actual: failureDetail.value.actual } : {}),
    ...(stopReason.value ? { reason: stopReason.value } : {})
  })
  if (!response?.success) {
    stopReason.value = response?.error?.message || '无法打开重新定位引导'
  }
}

async function handleOpenLocalization() {
  const response = await electronApi.window.openOverlayMainRoute?.('localization')
  if (response && !response.success) {
    stopReason.value = response?.error?.message || '无法打开游戏汉化页面'
  }
}

function handleClose() {
  electronApi.window.closeOverlay()
}

let overlayUnmounted = false
const overlayDisposers = []

function registerOverlayListener(disposer) {
  if (typeof disposer === 'function') overlayDisposers.push(disposer)
}

onMounted(async () => {
  overlayUnmounted = false
  // 监听主进程发来的物品更新事件（先同步绑定再 await，防止初始化期间丢失事件及卸载竞态）
  registerOverlayListener(electronApi.events.onUpdateOverlay((data) => {
    if (overlayUnmounted) return
    if (data.reset) {
      overlayRunResetCount += 1
      resetOverlayState()
      if (Object.prototype.hasOwnProperty.call(data, 'batchMode')) {
        activeBatchMode.value = data.batchMode || null
      }
      applyCurrencyUsageSnapshot(data)
      return
    }

    applyCurrencyUsageSnapshot(data)

    if (data.event?.startsWith('crafting-batch-')) {
      applyBatchProgressEvent(data)
      if (data.event === 'crafting-batch-completed') {
        stopTermination.value = 'completed'
        isCompleted.value = true
        isStopped.value = false
        batchRecoveryCheckpoint.value = null
        batchRecoveryChecked.value = true
      }
    }

    if (data.mapStats) {
      activeOperationMode.value = 'map'
      mapStats.value = mergeMapStats(mapStats.value, data.mapStats)
    }

    // 仅有 category/mapStats 的增量消息不能覆盖掉现有地图信息
    if (data.name || data.baseName) {
      itemInfo.value = {
        ...(itemInfo.value || {}),
        ...data,
        mapStats: mapStats.value || data.mapStats || itemInfo.value?.mapStats || null
      }
    } else if (data.category) {
      if (isMapCategory(data.category)) activeOperationMode.value = 'map'
      itemInfo.value = {
        ...(itemInfo.value || {}),
        category: data.category,
        mapStats: mapStats.value || data.mapStats || itemInfo.value?.mapStats || null
      }
    }

  }))

  // 监听脚本停止事件（用于获取最终的地图统计信息）
  if (electronApi.events.onScriptStopped) {
    registerOverlayListener(electronApi.events.onScriptStopped(async (data) => {
      if (overlayUnmounted) return
      applyCurrencyUsageSnapshot(data)
      await refreshBatchRecovery()
      if (overlayUnmounted) return
      // 判断是否是地图制作模式
      const isMapMode = data.mode === 'map' || mapStats.value !== null || isMapCategory(itemInfo.value?.category) || data.mapStats != null
      
      if (isMapMode) {
        // 地图制作模式：如果已完成，保持完成状态；如果未完成，标记为已停止
        if (isCompleted.value) {
          // 已完成，保持完成状态，不设置isStopped
          isStopped.value = false
        } else {
          // 未完成时停止，标记为已停止
          isStopped.value = true
          isCompleted.value = false
        }
      } else {
        // 单件匹配结果不能代表整个批次成功，以主进程的终止原因为准。
        isCompleted.value = data.termination === 'completed'
        isStopped.value = !isCompleted.value
      }
      
      if (data.mapStats) {
        mapStats.value = mergeMapStats(mapStats.value, data.mapStats)
        if (itemInfo.value) {
          itemInfo.value = {
            ...itemInfo.value,
            mapStats: mapStats.value
          }
        }
      }

      stopMode.value = data.mode || (isMapMode ? 'map' : 'items')
      stopCraftingKind.value = data.craftingKind || stopCraftingKind.value || 'general'
      if (Object.prototype.hasOwnProperty.call(data || {}, 'batchMode')) {
        activeBatchMode.value = data.batchMode || activeBatchMode.value
      }
      stopTermination.value = data.termination || 'abnormal'
      recoveryCheckpoint.value = data.recovery || recoveryCheckpoint.value
      const nextFailureDetail = extractFailureDetail(data)
      if (nextFailureDetail) {
        failureDetail.value = nextFailureDetail
      }
      if (typeof data.ownLocalizationApplied === 'boolean') {
        ownLocalizationApplied.value = data.ownLocalizationApplied
      }
      const nextStopErrorCode = String(data.errorCode || data.failureCode || '').trim()
      if (nextStopErrorCode) {
        stopErrorCode.value = nextStopErrorCode
      } else if (isCompleted.value || stopTermination.value !== 'abnormal') {
        stopErrorCode.value = ''
      }

      if (!isCompleted.value && (data.error || stopTermination.value === 'abnormal')) {
        overlayFailureEventCount += 1
        stopReason.value = data.error || stopReason.value || '制作异常停止，可重试'
        isStopped.value = true
        isCompleted.value = false
      }
    }))
  }

  // 监听设置更新
  if (electronApi.events.onUpdateOverlaySettings) {
    registerOverlayListener(electronApi.events.onUpdateOverlaySettings((newSettings) => {
      if (overlayUnmounted) return
      settings.value = { ...settings.value, ...newSettings }
    }))
  }

  // 监听脚本输出
  if (electronApi.events.onPythonOutput) {
    registerOverlayListener(electronApi.events.onPythonOutput((data) => {
      if (overlayUnmounted) return
      handleScriptOutput(data)
    }))
  }

  await refreshBatchRecovery()
})

onBeforeUnmount(() => {
  overlayUnmounted = true
  while (overlayDisposers.length) {
    try { overlayDisposers.pop()?.() } catch {}
  }
})
</script>

<style scoped>
.overlay-view-wrapper {
  width: 100%;
  height: 100vh;
  margin: 0;
  padding: 0;
  overflow: hidden;
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
}
</style>
