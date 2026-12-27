import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useCombatStore } from '@/stores/combat'
import {
  hasEnabledLoopItem,
  hasEnabledPotionEngineTask,
  hasEnabledPotionResource,
  validateCombatAssist,
  validateLoopAssist,
  validatePotionAssist,
  validatePotionEngineConfig
} from './combatConfig.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from './diagnostics.js'
import { recordFeatureUsage } from './featureUsage.js'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import { canUseGameInput } from './serverContext.js'
import { serverStorage } from '../../shared/serverStorage.js'
import {
  collectCombatConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '@/domains/configurationGuide/configurationIssues.js'
import {
  formatAutomationLockBusyDetail,
  isAutomationLockBusyResult,
  notifyGameShortcutFeedback
} from './gameShortcutFeedback.js'

const COMBAT_RUNTIME_STORAGE_KEY = 'combatAssistRuntime'
let removeStatusListener = null

function trackCombatPotionUsage() {
  if (typeof recordFeatureUsage === 'function') recordFeatureUsage('combat_potion')
}

function loadCombatRuntimeState() {
  try {
    const raw = JSON.parse(serverStorage.getItem(COMBAT_RUNTIME_STORAGE_KEY) || '{}')
    return {
      potionRunning: Boolean(raw?.potionRunning),
      loopRunning: Boolean(raw?.loopRunning)
    }
  } catch {
    return { potionRunning: false, loopRunning: false }
  }
}

function saveCombatRuntimeState(patch = {}) {
  try {
    const next = { ...loadCombatRuntimeState(), ...patch }
    serverStorage.setItem(COMBAT_RUNTIME_STORAGE_KEY, JSON.stringify({
      potionRunning: Boolean(next.potionRunning),
      loopRunning: Boolean(next.loopRunning)
    }))
  } catch (error) {
    console.error('保存战斗辅助运行状态失败:', error)
  }
}

function combatInputAllowed(silent = false) {
  if (canUseGameInput('combat')) return true
  if (!silent) ElMessage.warning('当前服务器暂未开放战斗辅助')
  return false
}

export async function initCombatAssist({ restoreEnabled = true } = {}) {
  const store = useCombatStore()
  const settings = useSettingsStore()
  if (!removeStatusListener) removeStatusListener = electronApi.combat.onStatus(status => store.applyStatus(status))
  const [potionStatus, loopStatus] = await Promise.all([
    electronApi.combat.getPotionStatus(),
    electronApi.combat.getLoopStatus()
  ])
  const areaGate = potionStatus?.areaGate || loopStatus?.areaGate
  store.applyStatus({ ...potionStatus, event: potionStatus.running ? 'running' : 'stopped', areaGate })
  store.applyStatus({ ...loopStatus, origin: 'loop', event: loopStatus.running ? 'running' : 'stopped', areaGate })
  if (settings?.combatAssist?.autoPauseInSafeZone === false) {
    const synced = await electronApi.combat.updatePotionConfig?.(JSON.parse(JSON.stringify(settings.combatAssist)))
    if (synced?.areaGate) store.applyStatus({ event: 'area-gate', areaGate: synced.areaGate })
  }
  if (!restoreEnabled || !canUseGameInput('combat')) return
  const saved = loadCombatRuntimeState()
  if (saved.potionRunning && !potionStatus?.running) {
    await startPotionAssist({ configurationGuideBypass: true, silent: true })
  }
  if (saved.loopRunning && !loopStatus?.running) {
    await startLoopAssist({ configurationGuideBypass: true, silent: true })
  }
}

function collectCombatConfiguration(actionId) {
  return collectCombatConfigurationIssues({
    actionId,
    config: useSettingsStore().combatAssist
  })
}

export function disposeCombatAssist() {
  removeStatusListener?.()
  removeStatusListener = null
}

export async function startPotionAssist({ configurationGuideBypass = false, silent = false } = {}) {
  if (!combatInputAllowed(silent)) return false
  const settings = useSettingsStore()
  const store = useCombatStore()
  if (!configurationGuideBypass) {
    const check = collectCombatConfiguration(CONFIGURATION_ACTIONS.potion)
    if (!check.ok) {
      return runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.combat,
        actionId: CONFIGURATION_ACTIONS.potion,
        title: '完成自动喝药配置',
        actionLabel: '开始',
        collect: () => collectCombatConfiguration(CONFIGURATION_ACTIONS.potion),
        execute: () => startPotionAssist({ configurationGuideBypass: true })
      })
    }
  }
  const validateEngine = typeof validatePotionEngineConfig === 'function' ? validatePotionEngineConfig : validatePotionAssist
  const validation = validateEngine(settings.combatAssist)
  if (!validation.isValid) {
    if (!silent) ElMessage.warning(validation.errors[0])
    return false
  }
  const result = await electronApi.combat.startPotion({
    config: JSON.parse(JSON.stringify(settings.combatAssist)),
    automationTiming: {
      timingMode: settings.timingMode,
      operationDelayMs: settings.operationDelayMs,
      fixedTiming: settings.fixedTiming
    }
  })
  if (!result?.success) {
    store.applyStatus({
      running: false,
      event: 'error',
      error: result?.error || '启动自动喝药失败',
      failureCode: result?.failureCode || '',
      configurationIssueId: result?.configurationIssueId || ''
    })
    if (!silent) ElMessage.error(result?.error || '启动自动喝药失败')
    void reportDiagnosticFailure('combat', 'script_start', result, 'process_start_failed')
    return false
  }
  store.applyStatus({ running: true, processId: result.processId, event: 'starting', areaGate: result.areaGate })
  saveCombatRuntimeState({ potionRunning: true })
  if (!silent && !result.alreadyRunning) {
    ElMessage.success('自动喝药已启动')
    trackCombatPotionUsage()
  }
  void reportDiagnosticRecovery('combat', 'script_start')
  return true
}

export async function stopPotionAssist({ persist = true, silent = false } = {}) {
  const store = useCombatStore()
  const result = await electronApi.combat.stopPotion()
  if (!result?.success) {
    if (!silent) ElMessage.error(result?.error || '停止自动喝药失败')
    return false
  }
  store.applyStatus({ running: false, event: 'stopped' })
  if (persist) saveCombatRuntimeState({ potionRunning: false })
  if (!silent && !result.alreadyStopped) ElMessage.success('自动喝药已停止')
  return true
}

export async function startLoopAssist({ configurationGuideBypass = false, silent = false } = {}) {
  if (!combatInputAllowed(silent)) return false
  const settings = useSettingsStore()
  const store = useCombatStore()
  if (!configurationGuideBypass) {
    const check = collectCombatConfiguration(CONFIGURATION_ACTIONS.loop)
    if (!check.ok) {
      return runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.combat,
        actionId: CONFIGURATION_ACTIONS.loop,
        title: '完成主动触发配置',
        actionLabel: '开始',
        collect: () => collectCombatConfiguration(CONFIGURATION_ACTIONS.loop),
        execute: () => startLoopAssist({ configurationGuideBypass: true })
      })
    }
  }
  const validation = validateLoopAssist(settings.combatAssist)
  if (!validation.isValid) {
    if (!silent) ElMessage.warning(validation.errors[0])
    return false
  }
  const result = await electronApi.combat.startLoop({
    config: JSON.parse(JSON.stringify(settings.combatAssist)),
    automationTiming: {
      timingMode: settings.timingMode,
      operationDelayMs: settings.operationDelayMs,
      fixedTiming: settings.fixedTiming
    }
  })
  if (!result?.success) {
    store.applyStatus({
      running: false,
      origin: 'loop',
      event: 'error',
      error: result?.error || '启动主动触发失败',
      failureCode: result?.failureCode || '',
      configurationIssueId: result?.configurationIssueId || ''
    })
    if (!silent) ElMessage.error(result?.error || '启动主动触发失败')
    void reportDiagnosticFailure('combat', 'script_start', result, 'process_start_failed')
    return false
  }
  store.applyStatus({ running: true, origin: 'loop', processId: result.processId, event: 'starting', areaGate: result.areaGate })
  saveCombatRuntimeState({ loopRunning: true })
  if (!silent && !result.alreadyRunning) {
    ElMessage.success('主动触发已启动')
    trackCombatPotionUsage()
  }
  void reportDiagnosticRecovery('combat', 'script_start')
  return true
}

export async function stopLoopAssist({ persist = true, silent = false } = {}) {
  const store = useCombatStore()
  const result = await electronApi.combat.stopLoop()
  if (!result?.success) {
    if (!silent) ElMessage.error(result?.error || '停止主动触发失败')
    return false
  }
  store.applyStatus({ running: false, origin: 'loop', event: 'stopped' })
  if (persist) saveCombatRuntimeState({ loopRunning: false })
  if (!silent && !result.alreadyStopped) ElMessage.success('主动触发已停止')
  return true
}

export async function startCombatAssist({ configurationGuideBypass = false, silent = false } = {}) {
  if (!combatInputAllowed(silent)) return false
  const settings = useSettingsStore()
  const store = useCombatStore()
  if (!configurationGuideBypass) {
    const check = collectCombatConfiguration(CONFIGURATION_ACTIONS.start)
    if (!check.ok) {
      return runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.combat,
        actionId: CONFIGURATION_ACTIONS.start,
        title: '完成战斗辅助配置',
        actionLabel: '开始',
        collect: () => collectCombatConfiguration(CONFIGURATION_ACTIONS.start),
        execute: () => startCombatAssist({ configurationGuideBypass: true })
      })
    }
  }
  const validation = validateCombatAssist(settings.combatAssist)
  if (!validation.isValid) {
    if (!silent) ElMessage.warning(validation.errors[0])
    return false
  }

  const needPotion = typeof hasEnabledPotionEngineTask === 'function'
    ? hasEnabledPotionEngineTask(settings.combatAssist)
    : hasEnabledPotionResource(settings.combatAssist)
  const needLoop = hasEnabledLoopItem(settings.combatAssist)
  const hadPotionRunning = Boolean(store.running)

  if (needPotion) {
    const startedPotion = await startPotionAssist({ configurationGuideBypass: true, silent: true })
    if (!startedPotion) {
      if (!silent) ElMessage.error(store.lastError || '启动战斗辅助失败')
      return false
    }
  } else if (store.running) {
    await stopPotionAssist({ persist: false, silent: true })
  }

  if (needLoop) {
    const startedLoop = await startLoopAssist({ configurationGuideBypass: true, silent: true })
    if (!startedLoop) {
      if (needPotion && !hadPotionRunning) {
        await stopPotionAssist({ persist: false, silent: true })
      }
      if (!silent) ElMessage.error(store.loopLastError || '启动战斗辅助失败')
      return false
    }
  } else if (store.loopRunning) {
    await stopLoopAssist({ persist: false, silent: true })
  }

  saveCombatRuntimeState({ potionRunning: needPotion, loopRunning: needLoop })
  if (needPotion || needLoop) trackCombatPotionUsage()
  if (!silent) ElMessage.success('战斗辅助已启动')
  return true
}

export async function stopCombatAssist({ persist = true, silent = false } = {}) {
  const store = useCombatStore()
  const wasRunning = Boolean(store.running || store.loopRunning)
  const [potionStopped, loopStopped] = await Promise.all([
    stopPotionAssist({ persist, silent: true }),
    stopLoopAssist({ persist, silent: true })
  ])
  if (!potionStopped || !loopStopped) {
    if (!silent) ElMessage.error('停止战斗辅助失败')
    return false
  }
  if (persist) saveCombatRuntimeState({ potionRunning: false, loopRunning: false })
  if (!silent && wasRunning) ElMessage.success('战斗辅助已停止')
  return true
}

export async function syncRunningCombatAssist({ silent = false } = {}) {
  const store = useCombatStore()
  if (!store.running && !store.loopRunning) return { ok: true, stopped: false }
  const settings = useSettingsStore()
  const config = settings.combatAssist
  const needPotion = typeof hasEnabledPotionEngineTask === 'function'
    ? hasEnabledPotionEngineTask(config)
    : hasEnabledPotionResource(config)
  const needLoop = hasEnabledLoopItem(config)

  if (!needPotion && !needLoop) {
    await stopCombatAssist({ persist: true, silent: true })
    if (!silent) ElMessage.info('所有战斗辅助子项已关闭，战斗辅助已自动停止')
    return { ok: true, stopped: true }
  }

  if (needPotion && !store.running) {
    const started = await startPotionAssist({ configurationGuideBypass: true, silent: true })
    if (!started) {
      if (!silent) ElMessage.error(store.lastError || '启动被动喝药失败')
      return { ok: false, stopped: false }
    }
  } else if (!needPotion && store.running) {
    await stopPotionAssist({ persist: true, silent: true })
  }

  if (needLoop && !store.loopRunning) {
    const started = await startLoopAssist({ configurationGuideBypass: true, silent: true })
    if (!started) {
      if (!silent) ElMessage.error(store.loopLastError || '启动主动触发失败')
      return { ok: false, stopped: false }
    }
  } else if (!needLoop && store.loopRunning) {
    await stopLoopAssist({ persist: true, silent: true })
  }

  saveCombatRuntimeState({
    potionRunning: Boolean(needPotion && store.running),
    loopRunning: Boolean(needLoop && store.loopRunning)
  })
  return { ok: true, stopped: false }
}

export async function sampleCombatPixel(point) {
  return electronApi.combat.samplePixel({
    point: { x: Number(point?.x) || 0, y: Number(point?.y) || 0 }
  })
}

export async function executePortalAssist({ configurationGuideBypass = false, triggeredByHotkey = false } = {}) {
  if (!combatInputAllowed()) {
    if (triggeredByHotkey) {
      void notifyGameShortcutFeedback({
        tone: 'warning',
        badge: '暂未开放',
        title: '一键回城暂不可用',
        detail: '当前服务器暂未开放战斗辅助',
        durationMs: 2600
      })
    }
    return false
  }
  const settings = useSettingsStore()
  const store = useCombatStore()
  const endShortcut = settings.globalShortcuts?.end || 'Alt+3'
  if (!configurationGuideBypass) {
    const check = collectCombatConfiguration(CONFIGURATION_ACTIONS.portal)
    if (!check.ok) {
      if (triggeredByHotkey) {
        void notifyGameShortcutFeedback({
          tone: 'warning',
          badge: '缺少配置',
          title: '一键回城尚未完成配置',
          detail: '请切回流放助手完成传送门坐标或按键配置',
          durationMs: 2800
        })
      }
      return runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.combat,
        actionId: CONFIGURATION_ACTIONS.portal,
        title: '完成一键回城配置',
        continueLabel: '完成',
        completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏后按快捷键触发一键回城。',
        closeOnly: true,
        collect: () => collectCombatConfiguration(CONFIGURATION_ACTIONS.portal)
      })
    }
  }
  const result = await electronApi.combat.executePortal({
    config: { portal: JSON.parse(JSON.stringify(settings.combatAssist.portal)) },
    automationTiming: {
      timingMode: settings.timingMode,
      operationDelayMs: settings.operationDelayMs,
      fixedTiming: settings.fixedTiming
    }
  })
  if (!result?.success) {
    store.applyPortalFailure(result)
    ElMessage.error(result?.error || '一键回城执行失败')
    if (triggeredByHotkey) {
      if (isAutomationLockBusyResult(result)) {
        void notifyGameShortcutFeedback({
          tone: 'warning',
          badge: '任务繁忙',
          title: '无法执行一键回城',
          detail: formatAutomationLockBusyDetail(result, endShortcut),
          durationMs: 2800
        })
      } else {
        void notifyGameShortcutFeedback({
          tone: 'error',
          badge: '执行失败',
          title: '一键回城执行失败',
          detail: result?.error || '一键回城执行失败',
          durationMs: 2800
        })
      }
    }
    void reportDiagnosticFailure('combat', 'automation', result, 'automation_failed')
    return false
  }
  store.applyPortalFailure(null)
  if (result?.skipped && result?.reason === 'safe-zone') {
    return false
  }
  ElMessage.success('回城流程已执行')
  void reportDiagnosticRecovery('combat', 'automation')
  return true
}
