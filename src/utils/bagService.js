import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { currentServer } from './serverContext.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from './diagnostics.js'
import { useBagStore } from '@/stores/bag'
import { useFeatureModulesStore } from '@/stores/featureModules.js'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { buildBagRuntimeConfig, validateBagRuntimeConfig } from '../../shared/bagConfig.js'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import {
  collectBagConfigurationIssues,
  collectAllflameReceiverConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '@/domains/configurationGuide/configurationIssues.js'

let initialized = false
let disposers = []

function isFeatureEnabledSafe(id) {
  if (currentServer.capabilities?.[id]?.available === false) return false
  try {
    return useFeatureModulesStore().isEnabled(id)
  } catch {
    return true
  }
}

function effectiveAllflameReceiverEnabled(bagStore, overrides = {}) {
  if ('allflameReceiverEnabled' in overrides) {
    return Boolean(overrides.allflameReceiverEnabled) && isFeatureEnabledSafe('puzzle')
  }
  return Boolean(bagStore.allflameReceiverEnabled) && isFeatureEnabledSafe('puzzle')
}

function effectiveNormalBagEnabled(bagStore, overrides = {}) {
  if ('moduleEnabled' in overrides) {
    return Boolean(overrides.moduleEnabled) && isFeatureEnabledSafe('bag')
  }
  return Boolean(bagStore.moduleEnabled) && isFeatureEnabledSafe('bag')
}

function currentConfig(overrides = {}) {
  const bagStore = useBagStore()
  const settingsStore = useSettingsStore()
  const { inventory, timingMode, operationDelayMs, fixedTiming, ...bagOverrides } = overrides
  const effectiveTimingMode = timingMode
    ?? ('speedMode' in bagOverrides
      ? (bagOverrides.speedMode === 'fixed' ? 'manual' : 'auto')
      : settingsStore.timingMode)
  const effectiveSpeedMode = effectiveTimingMode === 'manual' ? 'fixed' : 'adaptive'
  return buildBagRuntimeConfig({
    forceUniqueStash: bagStore.forceUniqueStash,
    visualOccupancyEnabled: bagStore.visualOccupancyEnabled,
    templates: bagStore.templates,
    matchThreshold: bagStore.matchThreshold,
    blacklist: bagStore.blacklist,
    inventoryLayout: bagStore.inventoryLayout,
    ...bagOverrides,
    speedMode: effectiveSpeedMode,
    moduleEnabled: effectiveNormalBagEnabled(bagStore, bagOverrides),
    allflameReceiverEnabled: effectiveAllflameReceiverEnabled(bagStore, bagOverrides)
  }, {
    inventory: inventory || settingsStore.inventory,
    timingMode: effectiveTimingMode,
    operationDelayMs: operationDelayMs ?? settingsStore.operationDelayMs,
    fixedTiming: fixedTiming ?? settingsStore.fixedTiming
  })
}

let bagRuntimeQueue = Promise.resolve()

export function updateBagRuntimeConfig(patch = {}) {
  const bagStore = useBagStore()
  const commit = async () => {
    const candidate = currentConfig(patch)
    if (candidate.moduleEnabled || candidate.allflameReceiverEnabled) {
      const error = validateBagRuntimeConfig(candidate)
      if (error) return { success: false, error }
      const result = await electronApi.bag.updateRuntimeConfig(candidate)
      if (!result?.success) return { success: false, error: result?.error || '背包运行配置同步失败' }
    }
    const settingsStore = useSettingsStore()
    const nextTimingMode = 'timingMode' in patch
      ? patch.timingMode
      : ('speedMode' in patch ? (patch.speedMode === 'fixed' ? 'manual' : 'auto') : undefined)
    if (nextTimingMode !== undefined || ['operationDelayMs', 'fixedTiming'].some((key) => key in patch)) {
      const timingResult = await settingsStore.updateAutomationTiming({
        ...(nextTimingMode !== undefined ? { timingMode: nextTimingMode } : {}),
        ...('operationDelayMs' in patch ? { operationDelayMs: patch.operationDelayMs } : {}),
        ...('fixedTiming' in patch ? { fixedTiming: patch.fixedTiming } : {})
      })
      if (!timingResult.success) return timingResult
    }
    if ('blacklist' in patch) bagStore.setBlacklist(patch.blacklist)
    if ('inventoryLayout' in patch) bagStore.setInventoryLayout(patch.inventoryLayout)
    if ('forceUniqueStash' in patch) bagStore.setForceUniqueStash(patch.forceUniqueStash)
    if ('visualOccupancyEnabled' in patch) bagStore.setVisualOccupancyEnabled(patch.visualOccupancyEnabled)
    if (nextTimingMode !== undefined) {
      bagStore.setSpeedMode(nextTimingMode === 'manual' ? 'fixed' : 'adaptive')
    }
    if ('moduleEnabled' in patch) bagStore.setModuleEnabled(patch.moduleEnabled)
    if ('allflameReceiverEnabled' in patch) bagStore.setAllflameReceiverEnabled(patch.allflameReceiverEnabled)
    if ('inventory' in patch) settingsStore.updateInventorySettings(patch.inventory)
    return { success: true }
  }
  bagRuntimeQueue = bagRuntimeQueue.then(commit, commit)
  return bagRuntimeQueue
}

export async function startBagDetection({ silent = false, overrides = {} } = {}) {
  const bagStore = useBagStore()
  const config = currentConfig(overrides)
  const error = validateBagRuntimeConfig(config)
  if (error) {
    if (!silent) ElMessage.warning(error)
    return { success: false, error }
  }
  const result = await electronApi.bag.startDetection(config)
  if (result?.success) {
    bagStore.setDetectionStatus(true)
    bagStore.setStopReason('')
  } else {
    bagStore.setStopReason(result?.error || '未知错误', result || {}, {
      operation: 'script_start',
      fallbackReason: 'process_start_failed'
    })
    if (!silent) ElMessage.error(`启动背包检测失败：${result?.error || '未知错误'}`)
  }
  if (result?.success && result.warnings?.length && !silent) ElMessage.warning(result.warnings.join('；'))
  return result
}

export async function retryBagDetectionAfterTemplateChange() {
  const bagStore = useBagStore()
  const shouldRun = effectiveNormalBagEnabled(bagStore) || effectiveAllflameReceiverEnabled(bagStore)
  if (!shouldRun || bagStore.isDetecting) return { success: true, skipped: true }
  ensureBagAutomationListeners()
  return startBagDetection({ silent: true })
}

function collectBagConfiguration(actionId = CONFIGURATION_ACTIONS.enable, target = 'stash') {
  const interfaceStore = useInterfaceDetectionStore()
  const settingsStore = useSettingsStore()
  const collect = target === 'allflameReceiver'
    ? collectAllflameReceiverConfigurationIssues
    : collectBagConfigurationIssues
  return collect({
    actionId,
    templates: interfaceStore.templates,
    inventory: settingsStore.inventory
  })
}

export async function suspendBagTargetsRuntime({ disableNormal = false, disableAllflame = false, persistDisable = true } = {}) {
  const bagStore = useBagStore()
  const nextNormal = disableNormal ? false : effectiveNormalBagEnabled(bagStore)
  const nextAllflame = disableAllflame ? false : effectiveAllflameReceiverEnabled(bagStore)
  if (nextNormal || nextAllflame) {
    const candidate = currentConfig({
      moduleEnabled: nextNormal,
      allflameReceiverEnabled: nextAllflame
    })
    const result = await electronApi.bag.updateRuntimeConfig(candidate)
    if (persistDisable) {
      if (disableNormal) bagStore.setModuleEnabled(false)
      if (disableAllflame) bagStore.setAllflameReceiverEnabled(false)
    }
    if (result?.success) {
      bagStore.setMatchedStatus(
        (nextNormal && bagStore.isStashMatched) || (nextAllflame && bagStore.isAllflameReceiverMatched),
        {
          stashReady: nextNormal && bagStore.isStashMatched,
          ready: nextNormal && bagStore.isStashMatched,
          allflameReceiverReady: nextAllflame && bagStore.isAllflameReceiverMatched,
          foreground: bagStore.isGameForeground,
          inventoryReady: bagStore.isInventoryMatched,
          reloading: bagStore.isReloading
        }
      )
      return { success: true }
    }
    // 若剩余目标同样缺失配置导致更新失败，则彻底停止检测避免留下坏状态。
  }
  await electronApi.bag.stopStash()?.catch?.(() => {})
  await electronApi.bag.stopDetection()?.catch?.(() => {})
  if (persistDisable) {
    if (disableNormal) bagStore.setModuleEnabled(false)
    if (disableAllflame) bagStore.setAllflameReceiverEnabled(false)
  }
  bagStore.resetStates()
  return { success: true }
}

export async function suspendNormalBagRuntime({ persistDisable = false } = {}) {
  const bagStore = useBagStore()
  const keepAllflame = effectiveAllflameReceiverEnabled(bagStore)
  if (keepAllflame) {
    const candidate = currentConfig({ moduleEnabled: false })
    const result = await electronApi.bag.updateRuntimeConfig(candidate)
    if (!result?.success) return { success: false, error: result?.error || '更新入库检测状态失败' }
    if (persistDisable) bagStore.setModuleEnabled(false)
    bagStore.setMatchedStatus(bagStore.isAllflameReceiverMatched, {
      stashReady: false,
      ready: false,
      allflameReceiverReady: bagStore.isAllflameReceiverMatched,
      foreground: bagStore.isGameForeground,
      inventoryReady: bagStore.isInventoryMatched,
      reloading: bagStore.isReloading
    })
    return { success: true }
  }
  await electronApi.bag.stopStash()
  await electronApi.bag.stopDetection()
  if (persistDisable) bagStore.setModuleEnabled(false)
  bagStore.resetStates()
  return { success: true }
}

export async function suspendAllflameReceiverRuntime({ persistDisable = false } = {}) {
  const bagStore = useBagStore()
  const keepNormal = effectiveNormalBagEnabled(bagStore)
  if (keepNormal) {
    const candidate = currentConfig({ allflameReceiverEnabled: false })
    const result = await electronApi.bag.updateRuntimeConfig(candidate)
    if (!result?.success) return { success: false, error: result?.error || '更新永火接收舱检测状态失败' }
    if (persistDisable) bagStore.setAllflameReceiverEnabled(false)
    bagStore.setMatchedStatus(bagStore.isStashMatched, {
      stashReady: bagStore.isStashMatched,
      ready: bagStore.isStashMatched,
      allflameReceiverReady: false,
      foreground: bagStore.isGameForeground,
      inventoryReady: bagStore.isInventoryMatched,
      reloading: bagStore.isReloading
    })
    return { success: true }
  }
  await electronApi.bag.stopStash()
  await electronApi.bag.stopDetection()
  if (persistDisable) bagStore.setAllflameReceiverEnabled(false)
  bagStore.resetStates()
  return { success: true }
}

export async function setBagModuleEnabled(enabled, { configurationGuideBypass = false } = {}) {
  const bagStore = useBagStore()
  if (enabled) {
    if (!configurationGuideBypass) {
      const check = collectBagConfiguration()
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.bag,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成背包安全入库配置',
          actionLabel: '启用',
          collect: () => collectBagConfiguration(),
          execute: () => setBagModuleEnabled(true, { configurationGuideBypass: true })
        })
      }
    }
    ensureBagAutomationListeners()
    const result = await startBagDetection({ overrides: { moduleEnabled: true } })
    if (!result?.success) return false
    bagStore.setModuleEnabled(true)
    ElMessage.success('背包安全入库已启用')
    return true
  }
  const result = await suspendNormalBagRuntime({ persistDisable: true })
  if (!result.success) return false
  ElMessage.success('背包安全入库已关闭')
  return true
}

export async function setAllflameReceiverEnabled(enabled, { configurationGuideBypass = false } = {}) {
  const bagStore = useBagStore()
  if (enabled) {
    if (!isFeatureEnabledSafe('puzzle')) {
      ElMessage.warning('过期赛季模块未启用或当前服务器未适配')
      return false
    }
    if (!configurationGuideBypass) {
      const check = collectBagConfiguration(CONFIGURATION_ACTIONS.enable, 'allflameReceiver')
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.puzzle,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成永火接收舱一键入库配置',
          actionLabel: '启用',
          collect: () => collectBagConfiguration(CONFIGURATION_ACTIONS.enable, 'allflameReceiver'),
          execute: () => setAllflameReceiverEnabled(true, { configurationGuideBypass: true })
        })
      }
    }
    ensureBagAutomationListeners()
    const result = await startBagDetection({ overrides: { allflameReceiverEnabled: true } })
    if (!result?.success) return false
    bagStore.setAllflameReceiverEnabled(true)
    ElMessage.success('永火接收舱一键入库已启用')
    return true
  }
  const result = await suspendAllflameReceiverRuntime({ persistDisable: true })
  if (!result.success) return false
  ElMessage.success('永火接收舱一键入库已关闭')
  return true
}

export async function startBagStash({ configurationGuideBypass = false } = {}) {
  const bagStore = useBagStore()
  if (bagStore.isStashing) return { success: false, error: '入库正在进行中' }
  if (!configurationGuideBypass) {
    const target = effectiveAllflameReceiverEnabled(bagStore) && bagStore.isAllflameReceiverMatched && !bagStore.isStashMatched
      ? 'allflameReceiver'
      : 'stash'
    const check = collectBagConfiguration(CONFIGURATION_ACTIONS.start, target)
    if (!check.ok) {
      return runWithConfigurationGuide({
        moduleId: target === 'allflameReceiver' ? CONFIGURATION_MODULES.puzzle : CONFIGURATION_MODULES.bag,
        actionId: CONFIGURATION_ACTIONS.start,
        title: '完成背包入库配置',
        continueLabel: '完成',
        completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏打开仓库与背包后再触发入库。',
        closeOnly: true,
        collect: () => collectBagConfiguration(CONFIGURATION_ACTIONS.start, target)
      })
    }
  }
  try {
    const result = await electronApi.bag.startStash()
    if (!result?.success) {
      bagStore.setStopReason(result?.error || '未知错误', result || {}, { reportDiagnostic: false })
      if (!result?.configurationRequired) ElMessage.error(`启动入库失败：${result?.error || '未知错误'}`)
      void reportDiagnosticFailure('bag', 'automation', result, 'automation_failed')
      return result
    }
    bagStore.resetRunStats()
    bagStore.setStashingStatus(true)
    ElMessage.success('开始自动入库')
    void reportDiagnosticRecovery('bag', 'automation')
    return result
  } catch (error) {
    ElMessage.error(`启动入库失败：${error.message}`)
    void reportDiagnosticFailure('bag', 'automation', error, 'automation_failed')
    return { success: false, error: error.message }
  }
}

export async function stopBagStash() {
  const result = await electronApi.bag.stopStash()
  if (result?.success) useBagStore().setStashingStatus(false)
  return result
}

export async function refreshBagSpeedProfile() {
  try {
    const result = await electronApi.bag.getSpeedProfile?.()
    if (result?.success) {
      useBagStore().setSpeedProfile(result.profile || null)
      return result
    }
    return result || { success: false }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

export async function resetBagSpeedProfile() {
  try {
    const result = await electronApi.bag.resetSpeedProfile?.()
    if (result?.success) {
      useBagStore().setSpeedProfile(null)
    }
    return result || { success: false }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

export function ensureBagAutomationListeners() {
  if (initialized) return
  initialized = true
  const bagStore = useBagStore()
  disposers = [
    electronApi.events.onBagDetectionMatch((data) => {
      bagStore.setMatchedStatus(Boolean(data.matched), data)
    }),
    electronApi.events.onBagDetectionStopped((data) => {
      bagStore.setDetectionStatus(false)
      bagStore.setMatchedStatus(false)
      if (data?.reason && data.reason !== 'process-ended') bagStore.setStopReason(data.reason, data)
    }),
    electronApi.events.onBagStashProgress((data) => {
      if (data.progress === 0) bagStore.resetRunStats()
      bagStore.setStashingStatus(true, data)
    }),
    electronApi.events.onBagStashCompleted((data) => {
      bagStore.setStashingStatus(false, data)
      if ('speedProfile' in (data || {})) bagStore.setSpeedProfile(data.speedProfile)
      bagStore.setStopReason('')
      if (data.statisticsError) ElMessage.warning('入库已完成，统计保存失败')
      else ElMessage.success(`自动入库完成：入库 ${data.stashedSlots || 0} 格，黑名单保留 ${data.blacklistedSlots || 0} 格`)
    }),
    electronApi.events.onBagStashStopped((data) => {
      if (data.statisticsError) ElMessage.warning('入库已停止，统计保存失败')
      bagStore.setStashingStatus(false, data)
      bagStore.setStopReason(data?.reason || '未知原因', data)
      if (data?.reason && data.reason !== 'user-stopped' && data.reason !== 'process-ended') {
        ElMessage.warning(`入库已停止：${formatBagStopReason(data.reason)}`)
      }
    })
  ].filter(Boolean)
}

export async function initBagAutomation({ restoreEnabled = true } = {}) {
  const bagStore = useBagStore()
  ensureBagAutomationListeners()
  if (!restoreEnabled) {
    // 国际服每次启动须由用户手动启用；不重写保存的配置。
    bagStore.moduleEnabled = false
    bagStore.allflameReceiverEnabled = false
    return { success: true }
  }

  if (bagStore.moduleEnabled) {
    try {
      const result = await startBagDetection({ silent: true })
      if (result?.success === false) {
        return { success: false, error: result?.error || '背包检测恢复失败' }
      }
      return { success: true }
    } catch (error) {
      bagStore.setDetectionStatus(false)
      bagStore.setStopReason(error.message, error, { reportDiagnostic: false })
      void reportDiagnosticFailure('bag', 'detection', error, 'automation_failed')
      return { success: false, error: error?.message || String(error) }
    }
  }
  return { success: true }
}

export function disposeBagAutomation() {
  disposers.forEach((dispose) => dispose?.())
  disposers = []
  initialized = false
}

export function formatBagStopReason(reason) {
  const labels = {
    'game-not-foreground': '游戏窗口不在前台',
    'interface-lost': '仓库或背包界面已关闭',
    'transfer-unconfirmed': '无法确认物品已转移，已安全停止',
    'user-stopped': '用户停止',
    'process-exited': '进程异常退出',
    'process-ended': '进程已结束'
  }
  return labels[reason] || String(reason || '未知原因')
}
