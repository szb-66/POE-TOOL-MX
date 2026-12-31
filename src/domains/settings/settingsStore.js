import { currentServer } from '../../utils/serverContext.js'
import { serverStorage as localStorage } from '../../../shared/serverStorage.js'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { COMBAT_POTION_RESPONSE_VERSION, createDefaultCombatAssist, migrateLegacyCombatAssist, normalizeCombatAssist } from '@/utils/combatConfig'
import {
  DEFAULT_GLOBAL_SHORTCUTS,
  mergeGlobalShortcutSettings,
  normalizeGlobalShortcutSettings,
  resolveShortcutConflicts,
  resolveShortcutScopeHealth
} from '@/utils/shortcutConfig'
import {
  DEFAULT_TIMING_MODE,
  FIXED_TIMING,
  OPERATION_DELAY,
  OPERATION_TIMING_VERSION,
  migrateAutomationTiming,
  normalizeAutomationTiming,
  normalizeFixedTiming,
  normalizeOperationDelay,
  normalizeTimingMode
} from '../../../shared/operationDelay.js'
import { normalizeEmptySlotThreshold, normalizeInventoryRegion } from '../../../shared/inventorySettings.js'
import {
  CURRENCY_POSITION_KEYS,
  createDefaultInventorySettings,
  createEmptyCurrencyPositions,
  createEmptyItemPosition
} from '@/utils/environmentDefaults'
import { createDefaultStashTabSelection, normalizeStashTabSelection } from '../../../shared/stashTabSelection.js'
import { addOverlayBackgroundHistory, normalizeOverlaySettings } from '../../../shared/overlayBackground.js'
import {
  OVERLAY_FONT_SCALE_DEFAULT,
  createDefaultOverlayFontScaleOverrides,
  isOverlayFontScaleTarget,
  normalizeOverlayFontScale,
  normalizeOverlayFontScaleConfig,
  normalizeOverlayFontScaleOverride,
  normalizeOverlayFontScaleOverrides,
  resolveOverlayFontScaleFactor,
  resolveOverlayFontScalePercent
} from '../../../shared/overlayFontScale.js'
import {
  DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY,
  DEFAULT_STORY_OVERLAY_WIDTH,
  DEFAULT_STORY_OVERLAY_OPACITY,
  DEFAULT_STORY_SHOW_SKILL_REQUIRED_LEVEL,
  migrateStoryOverlayLayout,
  normalizeStoryOverlayCurrentStepOnly,
  normalizeStoryOverlayOpacity,
  normalizeStoryOverlayWidth,
  normalizeStoryShowSkillRequiredLevel,
  STORY_OVERLAY_LAYOUT_VERSION
} from './storySkillSettings'
import {
  DPI_MODE_AUTO,
  DPI_MODE_MANUAL,
  loadDpiSettings,
  normalizeDpiScale,
  resolveEffectiveDpi
} from '@/utils/dpiSettings'
import {
  DEFAULT_GAME_WINDOW_PROCESS_NAMES,
  GAME_WINDOW_DEFAULTS_SCHEMA_VERSION,
  mergeBuiltinGameWindowProcessNames,
  mergeBuiltinGameWindowTitles,
  normalizeGameWindowProcessNames,
  normalizeGameWindowTitles,
  validateGameWindowProcessNames,
  validateGameWindowTitles
} from '../../../shared/gameWindowTitles.js'
import {
  DEFAULT_UPDATE_AUTO_DOWNLOAD,
  normalizeUpdateAutoDownload,
  normalizeUpdateChannel,
  normalizeUpdateMode,
  normalizeUpdateSource,
  resolveDefaultUpdateChannel,
  UPDATE_MODE_MANUAL,
  UPDATE_SOURCE_CNB
} from '@/utils/applicationUpdate'
import packageConfig from '../../../package.json'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { enableFeatureModule } from '@/features/featureRuntime'
import {
  WINDOW_CLOSE_BEHAVIOR_EXIT,
  normalizeWindowCloseBehavior
} from '../../../shared/windowCloseBehavior.js'
import { normalizeHudRelativeMeta } from '../../../shared/poeHudGeometry.js'

const VALID_CURRENCY_POSITION_KEYS = new Set(CURRENCY_POSITION_KEYS)

function normalizeStoredPosition(position = {}) {
  const normalized = {
    x: Number(position?.x) || 0,
    y: Number(position?.y) || 0
  }
  const relative = normalizeHudRelativeMeta(position?.relative)
  if (relative) normalized.relative = relative
  return normalized
}

function sanitizeCurrencyPositions(positions = {}) {
  return Object.fromEntries(
    Object.entries(positions || {})
      .filter(([key]) => VALID_CURRENCY_POSITION_KEYS.has(key))
      .map(([key, value]) => [key, normalizeStoredPosition(value)])
  )
}

export const useSettingsStore = defineStore('settings', () => {
  const globalShortcuts = ref({ ...DEFAULT_GLOBAL_SHORTCUTS })
  const shortcutHealth = ref({ status: 'pending', error: '', failed: [] })
  const shortcutConflicts = ref([])
  const shortcutConflictMap = computed(() => {
    const map = {}
    for (const conflict of shortcutConflicts.value) {
      if (conflict?.key) map[conflict.key] = conflict
    }
    return map
  })
  const shortcutScopeEnabled = ref(true)
  const shortcutScopeAvailable = ref(true)
  const gameForeground = ref(false)
  const shortcutScopeReason = ref('')
  const shortcutScopeWindowTitle = ref('')
  const shortcutScopeProcessName = ref('')

  const combatAssist = ref(createDefaultCombatAssist())
  let combatConfigRevision = 0
  let combatCommitQueue = Promise.resolve()
  const stashTabSelection = ref(createDefaultStashTabSelection())

  const currencyPositions = ref(createEmptyCurrencyPositions())

  // 背包设置
  const inventory = ref(createDefaultInventorySettings())

  const timingMode = ref(DEFAULT_TIMING_MODE)
  const operationDelayMs = ref(OPERATION_DELAY.default)
  const fixedTiming = ref({ ...FIXED_TIMING.defaults })
  const speedProfile = ref(null)
  const speedProfileEnvironmentKey = ref('default')
  const speedProfilesByOperation = ref({})
  const speedProfileTotalRuns = ref(0)
  let speedProfileListenerBound = false

  const itemPosition = ref(createEmptyItemPosition())
  const essenceItemPosition = ref(createEmptyItemPosition())
  const harvestItemPosition = ref(createEmptyItemPosition())
  const harvestCraftButtonPosition = ref(createEmptyItemPosition())

  const dpiMode = ref(DPI_MODE_AUTO)
  const manualDpiScale = ref(1)
  const lastDetectedDpiScale = ref(null)
  const detectedDpiScale = ref(null)
  const primaryDpiScale = ref(1)
  const dpiDetectionStatus = ref('idle')
  const dpiWindowTitle = ref('')
  const dpiDetectionError = ref('')
  const gameDisplayMode = ref(null)
  const gameDisplayModeSupported = ref(false)
  const gameDiagnosticReason = ref('')
  const gameDiagnosticMessage = ref('')
  const gameDiagnosticProcessName = ref('')
  const gameDiagnosticWindowTitle = ref('')
  const poe2Detected = ref(false)
  const effectiveDpi = computed(() => resolveEffectiveDpi({
    mode: dpiMode.value,
    manualScale: manualDpiScale.value,
    detectedScale: detectedDpiScale.value,
    lastDetectedScale: lastDetectedDpiScale.value,
    primaryScale: primaryDpiScale.value
  }))
  const dpiScale = computed(() => effectiveDpi.value.scaleFactor)
  const dpiSource = computed(() => effectiveDpi.value.source)
  const debugMode = ref(false)
  const batchScanConfirmationSuppressed = ref(false)
  const defaultUpdateChannel = resolveDefaultUpdateChannel(packageConfig.version)
  const updateMode = ref(UPDATE_MODE_MANUAL)
  const updateSource = ref(UPDATE_SOURCE_CNB)
  const updateChannel = ref(defaultUpdateChannel)
  const updateAutoDownload = ref(DEFAULT_UPDATE_AUTO_DOWNLOAD)
  const windowCloseBehavior = ref(WINDOW_CLOSE_BEHAVIOR_EXIT)
  const windowClosePromptSuppressed = ref(false)

  // 覆盖层设置
  const overlaySettings = ref(normalizeOverlaySettings())
  const overlayFontScale = ref(OVERLAY_FONT_SCALE_DEFAULT)
  const overlayFontScaleOverrides = ref(createDefaultOverlayFontScaleOverrides())
  const overlayFontScaleConfig = computed(() => ({
    global: overlayFontScale.value,
    overrides: { ...overlayFontScaleOverrides.value }
  }))
  const gameWindowTitles = ref([...currentServer.windowTitles])
  const gameWindowProcessNames = ref([...DEFAULT_GAME_WINDOW_PROCESS_NAMES])
  const storyOverlayWidth = ref(DEFAULT_STORY_OVERLAY_WIDTH)
  const storyOverlayLayoutVersion = ref(STORY_OVERLAY_LAYOUT_VERSION)
  const storyOverlayOpacity = ref(DEFAULT_STORY_OVERLAY_OPACITY)
  const storyShowSkillRequiredLevel = ref(DEFAULT_STORY_SHOW_SKILL_REQUIRED_LEVEL)
  const storyOverlayCurrentStepOnly = ref(DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY)
  const storyOverlayStoryEnabled = ref(true)
  const storyOverlaySkillsEnabled = ref(true)
  const storyTimerOverlayEnabled = ref(false)
  const storyTimerPauseInBackground = ref(true)
  const storyAutoAdvanceEnabled = ref(true)
  const storyTimerAutoStartEnabled = ref(true)
  const storyTimerAutoCompleteEnabled = ref(true)

  // 背景历史记录
  const backgroundHistory = ref([])

  function updateGlobalShortcuts(shortcuts) {
    const candidate = normalizeGlobalShortcutSettings({ ...globalShortcuts.value, ...shortcuts })
    if (!candidate.end) throw new Error('全局紧急停止快捷键不能为空')
    globalShortcuts.value = candidate
    saveSettings()
    return { ...candidate }
  }

  function updateCurrencyPosition(currency, position) {
    currencyPositions.value[currency] = normalizeStoredPosition(position)
    saveSettings()
  }

  function updateInventorySettings(settings) {
    const nextRegion = settings && Object.prototype.hasOwnProperty.call(settings, 'region')
      ? normalizeInventoryRegion(settings.region)
      : normalizeInventoryRegion(inventory.value.region)
    const next = {
      ...inventory.value,
      ...settings,
      emptySlotThreshold: normalizeEmptySlotThreshold(
        settings?.emptySlotThreshold ?? inventory.value.emptySlotThreshold
      )
    }
    if (nextRegion) next.region = nextRegion
    else delete next.region
    inventory.value = next
    saveSettings()
    if ('emptySlotThreshold' in (settings || {})) {
      electronApi.bag.updateEmptySlotThreshold(inventory.value.emptySlotThreshold)?.catch(error => {
        console.warn('[settingsStore] 同步空格阈值失败:', error)
      })
    }
    return inventory.value
  }

  function updateShortcutHealth(result = {}) {
    shortcutHealth.value = {
      status: ['ready', 'attention', 'error'].includes(result.status)
        ? result.status
        : result.success === true ? 'ready' : 'error',
      error: String(result.error || ''),
      failed: Array.isArray(result.failed) ? result.failed : []
    }
    if (Array.isArray(result.failedDetails) || Array.isArray(result.failed)) {
      shortcutConflicts.value = resolveShortcutConflicts(result, globalShortcuts.value, {
        serverLabel: currentServer.label
      })
    } else if (shortcutHealth.value.status === 'ready') {
      shortcutConflicts.value = []
    }
  }

  function applyShortcutScopeState(state = {}) {
    if (typeof state.enabled === 'boolean') shortcutScopeEnabled.value = state.enabled
    if (typeof state.available === 'boolean') shortcutScopeAvailable.value = state.available
    if (typeof state.gameForeground === 'boolean') gameForeground.value = state.gameForeground
    if (typeof state.reason === 'string') shortcutScopeReason.value = state.reason
    if (typeof state.windowTitle === 'string') shortcutScopeWindowTitle.value = state.windowTitle
    if (typeof state.processName === 'string') shortcutScopeProcessName.value = state.processName
    if (Array.isArray(state.failed)) {
      updateShortcutHealth(resolveShortcutScopeHealth(state))
      shortcutConflicts.value = resolveShortcutConflicts(state, globalShortcuts.value, {
        serverLabel: currentServer.label
      })
    } else if (Array.isArray(state.failedDetails)) {
      shortcutConflicts.value = resolveShortcutConflicts(state, globalShortcuts.value, {
        serverLabel: currentServer.label
      })
    }
    return { ...state }
  }

  async function setShortcutScopeEnabled(enabled) {
    const candidate = Boolean(enabled)
    const previous = shortcutScopeEnabled.value
    shortcutScopeEnabled.value = candidate
    try {
      const state = await electronApi.shortcut.setScopeEnabled(candidate)
      if (state?.success === false) throw new Error(state.error || '更新快捷键作用域失败')
      applyShortcutScopeState(state)
      saveSettings()
      return state || { success: true }
    } catch (error) {
      shortcutScopeEnabled.value = previous
      saveSettings()
      return { success: false, error: error?.message || '更新快捷键作用域失败' }
    }
  }

  let automationTimingQueue = Promise.resolve()

  function syncLegacyBagSpeedModeStorage(mode) {
    try {
      const raw = localStorage.getItem('bagSettings')
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      const targetSpeedMode = mode === 'manual' ? 'fixed' : 'adaptive'
      if (parsed.speedMode !== targetSpeedMode) {
        parsed.speedMode = targetSpeedMode
        localStorage.setItem('bagSettings', JSON.stringify(parsed))
      }
    } catch {
      /* 忽略旧背包配置同步异常 */
    }
  }

  function updateAutomationTiming(patch = {}) {
    const commit = async () => {
      const previous = normalizeAutomationTiming({
        timingMode: timingMode.value,
        operationDelayMs: operationDelayMs.value,
        fixedTiming: fixedTiming.value
      })
      const candidate = normalizeAutomationTiming({ ...previous, ...patch,
        fixedTiming: patch.fixedTiming ? { ...previous.fixedTiming, ...patch.fixedTiming } : previous.fixedTiming })
      try {
        const result = await electronApi.automationTiming.update(candidate)
        if (!result?.success) throw new Error(result?.error || '自动化时序同步失败')
        timingMode.value = candidate.timingMode
        operationDelayMs.value = candidate.operationDelayMs
        fixedTiming.value = candidate.fixedTiming
        saveSettings()
        syncLegacyBagSpeedModeStorage(candidate.timingMode)
        return { success: true, timing: candidate }
      } catch (error) {
        return { success: false, error: error?.message || '自动化时序同步失败', timing: previous }
      }
    }
    automationTimingQueue = automationTimingQueue.then(commit, commit)
    return automationTimingQueue
  }

  function updateTimingMode(mode) {
    return updateAutomationTiming({ timingMode: normalizeTimingMode(mode) })
  }

  function updateOperationDelay(value) {
    return updateAutomationTiming({ operationDelayMs: normalizeOperationDelay(value) })
  }

  function updateFixedTiming(patch = {}) {
    return updateAutomationTiming({ fixedTiming: normalizeFixedTiming({ ...fixedTiming.value, ...patch }) })
  }

  function resetManualTimingDefaults() {
    return updateAutomationTiming({
      operationDelayMs: OPERATION_DELAY.default,
      fixedTiming: { ...FIXED_TIMING.defaults }
    })
  }

  function applySpeedProfileSnapshot(snapshot = null) {
    if (!snapshot || typeof snapshot !== 'object') return
    if (typeof snapshot.environmentKey === 'string' && snapshot.environmentKey) {
      speedProfileEnvironmentKey.value = snapshot.environmentKey
    }
    speedProfile.value = snapshot.profile && typeof snapshot.profile === 'object'
      ? { ...snapshot.profile }
      : null
    if (snapshot.profilesByOperation && typeof snapshot.profilesByOperation === 'object') {
      speedProfilesByOperation.value = { ...snapshot.profilesByOperation }
    } else if (!speedProfile.value) {
      speedProfilesByOperation.value = {}
    }
    if (Number.isFinite(Number(snapshot.totalSampleRuns))) {
      speedProfileTotalRuns.value = Math.max(0, Math.trunc(Number(snapshot.totalSampleRuns)))
    } else if (!speedProfile.value) {
      speedProfileTotalRuns.value = 0
    }
  }

  function bindSpeedProfileListener() {
    if (speedProfileListenerBound) return
    if (typeof electronApi?.automationTiming?.onSpeedProfileUpdated === 'function') {
      speedProfileListenerBound = true
      electronApi.automationTiming.onSpeedProfileUpdated((snapshot) => {
        applySpeedProfileSnapshot(snapshot)
      })
    }
  }

  async function refreshSpeedProfile() {
    bindSpeedProfileListener()
    try {
      const result = await electronApi?.automationTiming?.getSpeedProfile?.()
      if (result?.success) applySpeedProfileSnapshot(result)
      return result || { success: false }
    } catch (error) {
      return { success: false, error: error?.message || '读取本机速度画像失败' }
    }
  }

  async function resetSpeedProfile() {
    try {
      const result = await electronApi?.automationTiming?.resetSpeedProfile?.()
      if (result?.success) applySpeedProfileSnapshot(result)
      return result || { success: false }
    } catch (error) {
      return { success: false, error: error?.message || '重置本机速度画像失败' }
    }
  }

  function updateCombatAssist(config, { immediateLocalPersist = false } = {}) {
    const candidate = normalizeCombatAssist(config)
    const previousSnapshot = immediateLocalPersist ? normalizeCombatAssist(combatAssist.value) : null
    if (immediateLocalPersist) {
      // 校准/对齐记录变更时立即同步落盘，杜绝刚对齐完即关闭或重启应用导致的异步 IPC 窗口丢配置
      combatAssist.value = candidate
      saveSettings()
    }
    const commit = async () => {
      try {
        const potionResult = await electronApi.combat.updatePotionConfig(candidate)
        if (!potionResult?.success) throw new Error(potionResult?.error?.message || potionResult?.error || '战斗辅助配置同步失败')
        const loopResult = await electronApi.combat.updateLoopConfig(candidate)
        if (!loopResult?.success) {
          await electronApi.combat.updatePotionConfig(previousSnapshot || combatAssist.value)?.catch(rollbackError => {
            console.warn('[settingsStore] 回滚战斗药剂配置失败:', rollbackError)
          })
          throw new Error(loopResult?.error?.message || loopResult?.error || '主动触发配置同步失败')
        }
        const revision = Number(potionResult.revision) || 0
        if (revision >= combatConfigRevision) {
          combatConfigRevision = revision
          combatAssist.value = normalizeCombatAssist(potionResult.config || candidate)
          saveSettings()
        }
        return { success: true, config: JSON.parse(JSON.stringify(combatAssist.value)), revision }
      } catch (error) {
        if (immediateLocalPersist && previousSnapshot) {
          combatAssist.value = previousSnapshot
          saveSettings()
        }
        return { success: false, error: error?.message || '战斗辅助配置同步失败' }
      }
    }
    combatCommitQueue = combatCommitQueue.then(commit, commit)
    return combatCommitQueue
  }

  function updateStashTabSelection(config) {
    stashTabSelection.value = normalizeStashTabSelection({
      ...stashTabSelection.value,
      ...config,
      names: { ...stashTabSelection.value.names, ...(config?.names || {}) }
    })
    saveSettings()
    return stashTabSelection.value
  }

  function updateItemPosition(position) {
    itemPosition.value = normalizeStoredPosition(position)
    saveSettings()
  }

  function updateManualDpiScale(scale) {
    manualDpiScale.value = normalizeDpiScale(scale, manualDpiScale.value)
    saveSettings()
  }

  async function updateGameWindowTitles(value) {
    const validation = validateGameWindowTitles(value)
    if (!validation.valid) return { success: false, error: validation.error }
    try {
      const result = await electronApi.system.updateGameWindowTitles(validation.titles)
      if (!result?.success) return { success: false, error: result?.error || '更新游戏窗口名称失败' }
      gameWindowTitles.value = normalizeGameWindowTitles(result.titles)
      saveSettings()
      return { success: true, titles: [...gameWindowTitles.value] }
    } catch (error) {
      return { success: false, error: error?.message || '更新游戏窗口名称失败' }
    }
  }

  function syncGameWindowTitles() {
    return updateGameWindowTitles(gameWindowTitles.value)
  }

  async function updateGameWindowProcessNames(value) {
    const validation = validateGameWindowProcessNames(value)
    if (!validation.valid) return { success: false, error: validation.error }
    try {
      const result = await electronApi.system.updateGameWindowProcessNames(validation.processNames)
      if (!result?.success) return { success: false, error: result?.error || '更新游戏客户端进程名失败' }
      gameWindowProcessNames.value = normalizeGameWindowProcessNames(result.processNames)
      saveSettings()
      return { success: true, processNames: [...gameWindowProcessNames.value] }
    } catch (error) {
      return { success: false, error: error?.message || '更新游戏客户端进程名失败' }
    }
  }

  function syncGameWindowProcessNames() {
    return updateGameWindowProcessNames(gameWindowProcessNames.value)
  }

  function updateDpiMode(mode) {
    dpiMode.value = mode === DPI_MODE_MANUAL ? DPI_MODE_MANUAL : DPI_MODE_AUTO
    if (dpiMode.value === DPI_MODE_MANUAL) {
      detectedDpiScale.value = null
      dpiDetectionStatus.value = 'idle'
      dpiDetectionError.value = ''
    }
    saveSettings()
  }

  function applyGameDisplayMode(result) {
    const found = Boolean(result?.found)
    gameDisplayMode.value = found ? (result.displayMode || null) : null
    gameDisplayModeSupported.value = found && Boolean(result.displayModeSupported)
    if (!result || typeof result !== 'object') {
      gameDiagnosticReason.value = ''
      gameDiagnosticMessage.value = ''
      gameDiagnosticProcessName.value = ''
      gameDiagnosticWindowTitle.value = ''
      poe2Detected.value = false
      return
    }
    if (found) {
      const hasMismatch = Boolean(result?.serverMismatch?.mismatch)
      gameDiagnosticReason.value = hasMismatch ? 'server-mismatch' : ''
      gameDiagnosticMessage.value = hasMismatch ? String(result.serverMismatch.message || '') : ''
      gameDiagnosticProcessName.value = ''
      gameDiagnosticWindowTitle.value = String(result.windowTitle || '')
      poe2Detected.value = false
      return
    }
    const reason = String(
      result.diagnosticReason
      || (result.poe2Detected ? 'poe2-unsupported' : (result?.serverMismatch?.mismatch ? 'server-mismatch' : ''))
    )
    gameDiagnosticReason.value = reason
    gameDiagnosticMessage.value = String(result.error || result?.serverMismatch?.message || '')
    gameDiagnosticProcessName.value = String(result.diagnosticProcessName || '')
    gameDiagnosticWindowTitle.value = String(result.diagnosticWindowTitle || result?.serverMismatch?.windowTitle || '')
    poe2Detected.value = Boolean(result.poe2Detected || reason === 'poe2-unsupported')
  }

  function applyDpiStateFromDetection(result) {
    if (dpiMode.value !== DPI_MODE_AUTO || !result || typeof result !== 'object') return false
    primaryDpiScale.value = normalizeDpiScale(result?.primaryScaleFactor, primaryDpiScale.value)
    const detected = result?.found ? normalizeDpiScale(result.scaleFactor, null) : null
    if (detected != null) {
      detectedDpiScale.value = detected
      lastDetectedDpiScale.value = detected
      dpiWindowTitle.value = String(result.windowTitle || '')
      dpiDetectionStatus.value = 'success'
      dpiDetectionError.value = ''
      return true
    }
    detectedDpiScale.value = null
    dpiWindowTitle.value = ''
    dpiDetectionStatus.value = 'error'
    dpiDetectionError.value = result?.error || '未检测到运行中的《流放之路 1》客户端，请先启动游戏进入画面后再试'
    return false
  }

  async function refreshDpiScale({ force = false, silent = false } = {}) {
    if (dpiMode.value !== DPI_MODE_AUTO) {
      return { success: true, skipped: true, scaleFactor: dpiScale.value, source: dpiSource.value }
    }
    if (!silent) {
      dpiDetectionStatus.value = 'detecting'
      dpiDetectionError.value = ''
    }
    try {
      const result = await electronApi.system.detectGameDpi(force ? { force: true } : undefined)
      applyGameDisplayMode(result)
      const matched = applyDpiStateFromDetection(result)
      if (matched) {
        saveSettings()
        return {
          success: true,
          scaleFactor: dpiScale.value,
          source: dpiSource.value,
          windowTitle: dpiWindowTitle.value,
          result
        }
      }
      saveSettings()
      return {
        success: false,
        scaleFactor: dpiScale.value,
        source: dpiSource.value,
        error: dpiDetectionError.value,
        result
      }
    } catch (error) {
      applyGameDisplayMode(null)
      detectedDpiScale.value = null
      dpiWindowTitle.value = ''
      dpiDetectionStatus.value = 'error'
      dpiDetectionError.value = error?.message || '识别游戏 DPI 失败'
      saveSettings()
      return { success: false, scaleFactor: dpiScale.value, source: dpiSource.value, error: dpiDetectionError.value }
    }
  }

  async function refreshGameDisplayMode({ force = false } = {}) {
    try {
      const result = await electronApi.system.detectGameDpi(force ? { force: true } : undefined)
      applyGameDisplayMode(result)
      if (dpiMode.value === DPI_MODE_AUTO) {
        applyDpiStateFromDetection(result)
      }
      return result
    } catch (error) {
      // 游戏未运行或检测不可用时重置显示模式状态
      console.warn('[settingsStore] 刷新游戏显示模式失败:', error)
      applyGameDisplayMode(null)
      return null
    }
  }

  function syncOverlayFontScale() {
    const payload = normalizeOverlayFontScaleConfig({
      global: overlayFontScale.value,
      overrides: overlayFontScaleOverrides.value
    })
    return electronApi.overlayFontScale?.update?.(payload)?.catch((error) => {
      console.warn('[settingsStore] 同步悬浮窗字号失败:', error)
    })
  }

  function getOverlayFontScale(target = null) {
    return resolveOverlayFontScalePercent(overlayFontScaleConfig.value, target)
  }

  function getOverlayFontScaleFactor(target = null) {
    return resolveOverlayFontScaleFactor(overlayFontScaleConfig.value, target)
  }

  function updateOverlayFontScale(value) {
    const next = normalizeOverlayFontScale(value, overlayFontScale.value)
    if (next === overlayFontScale.value) return next
    overlayFontScale.value = next
    saveSettings()
    void syncOverlayFontScale()
    return next
  }

  function updateOverlayFontScaleOverride(target, value) {
    if (!isOverlayFontScaleTarget(target)) return null
    const next = normalizeOverlayFontScaleOverride(value)
    if (overlayFontScaleOverrides.value[target] === next) return next
    overlayFontScaleOverrides.value = {
      ...overlayFontScaleOverrides.value,
      [target]: next
    }
    saveSettings()
    void syncOverlayFontScale()
    return next
  }

  function applyOverlayFontScaleConfig(nextConfig, { persist = false } = {}) {
    const normalized = normalizeOverlayFontScaleConfig(nextConfig)
    const changed = normalized.global !== overlayFontScale.value
      || Object.keys(normalized.overrides).some(key => normalized.overrides[key] !== overlayFontScaleOverrides.value[key])
    if (!changed) return false
    overlayFontScale.value = normalized.global
    overlayFontScaleOverrides.value = normalized.overrides
    if (persist) saveSettings()
    return true
  }

  function updateOverlaySettings(settings) {
    // 早期版本可能只有当前文件，没有历史记录。改用纯色时仍可在历史中找回。
    if (settings?.backgroundMode === 'none' && overlaySettings.value.backgroundPath) {
      addToHistory({ path: overlaySettings.value.backgroundPath })
    }
    overlaySettings.value = normalizeOverlaySettings({ ...overlaySettings.value, ...settings })
    
    // Add to history if path is valid and not already at the top
    if (overlaySettings.value.backgroundMode === 'custom' && overlaySettings.value.backgroundPath) {
      addToHistory({
        path: overlaySettings.value.backgroundPath
      })
    }

    saveSettings()
    // 通知 Overlay 窗口更新
    if (electronApi && electronApi.overlay && electronApi.overlay.updateSettings) {
      // 使用 JSON.parse(JSON.stringify()) 去除 Proxy 包装，确保 IPC 通信正常
      electronApi.overlay.updateSettings(JSON.parse(JSON.stringify(overlaySettings.value)))
    }
  }

  function updateEssenceItemPosition(position) {
    essenceItemPosition.value = normalizeStoredPosition(position)
    saveSettings()
  }

  function updateHarvestItemPosition(position) {
    harvestItemPosition.value = normalizeStoredPosition(position)
    saveSettings()
  }

  function updateHarvestCraftButtonPosition(position) {
    harvestCraftButtonPosition.value = normalizeStoredPosition(position)
    saveSettings()
  }

  function updateBatchScanConfirmationSuppressed(suppressed) {
    batchScanConfirmationSuppressed.value = Boolean(suppressed)
    saveSettings()
    return batchScanConfirmationSuppressed.value
  }

  function addToHistory(item) {
    backgroundHistory.value = addOverlayBackgroundHistory(backgroundHistory.value, item?.path)
  }

  function removeHistoryItem(index) {
    backgroundHistory.value.splice(index, 1)
    saveSettings()
  }

  function saveSettings() {
    try {
      localStorage.setItem('settings', JSON.stringify({
        globalShortcuts: globalShortcuts.value,
        shortcutScopeEnabled: shortcutScopeEnabled.value,
        currencyPositions: sanitizeCurrencyPositions(currencyPositions.value),
        inventory: inventory.value,
        timingMode: timingMode.value,
        operationDelayMs: operationDelayMs.value,
        operationTimingVersion: OPERATION_TIMING_VERSION,
        fixedTiming: fixedTiming.value,
        itemPosition: itemPosition.value,
        essenceItemPosition: essenceItemPosition.value,
        harvestItemPosition: harvestItemPosition.value,
        harvestCraftButtonPosition: harvestCraftButtonPosition.value,
        gameWindowTitles: gameWindowTitles.value,
        gameWindowProcessNames: gameWindowProcessNames.value,
        gameWindowDefaultsVersion: GAME_WINDOW_DEFAULTS_SCHEMA_VERSION,
        dpiScale: dpiScale.value,
        dpiMode: dpiMode.value,
        manualDpiScale: manualDpiScale.value,
        lastDetectedDpiScale: lastDetectedDpiScale.value,
        debugMode: debugMode.value,
        batchScanConfirmationSuppressed: batchScanConfirmationSuppressed.value,
        updateMode: updateMode.value,
        updateSource: updateSource.value,
        updateChannel: updateChannel.value,
        updateAutoDownload: updateAutoDownload.value,
        windowCloseBehavior: windowCloseBehavior.value,
        windowClosePromptSuppressed: windowClosePromptSuppressed.value,
        overlaySettings: overlaySettings.value,
        overlayFontScale: overlayFontScale.value,
        overlayFontScaleOverrides: overlayFontScaleOverrides.value,
        storyOverlayWidth: storyOverlayWidth.value,
        storyOverlayLayoutVersion: storyOverlayLayoutVersion.value,
        storyOverlayOpacity: storyOverlayOpacity.value,
        storyShowSkillRequiredLevel: storyShowSkillRequiredLevel.value,
        storyOverlayCurrentStepOnly: storyOverlayCurrentStepOnly.value,
        storyOverlayStoryEnabled: storyOverlayStoryEnabled.value,
        storyOverlaySkillsEnabled: storyOverlaySkillsEnabled.value,
        storyTimerOverlayEnabled: storyTimerOverlayEnabled.value,
        storyTimerPauseInBackground: storyTimerPauseInBackground.value,
        storyAutoAdvanceEnabled: storyAutoAdvanceEnabled.value,
        storyTimerAutoStartEnabled: storyTimerAutoStartEnabled.value,
        storyTimerAutoCompleteEnabled: storyTimerAutoCompleteEnabled.value,
        backgroundHistory: backgroundHistory.value,
        combatAssist: combatAssist.value,
        stashTabSelection: stashTabSelection.value
      }))
    } catch (error) {
      console.warn('[settingsStore] 保存设置失败:', error)
    }
  }

  function loadSettings() {
    try {
      const saved = localStorage.getItem('settings')
      const data = saved ? JSON.parse(saved) : {}
      let legacyBagSettings = {}
      try { legacyBagSettings = JSON.parse(localStorage.getItem('bagSettings') || '{}') } catch (_error) { /* ignore invalid legacy data */ }
      const migratedTiming = migrateAutomationTiming(data, legacyBagSettings)
      const operationTimingMigrated = data.operationTimingVersion !== OPERATION_TIMING_VERSION || migratedTiming.migrated
      timingMode.value = migratedTiming.timingMode
      operationDelayMs.value = migratedTiming.operationDelayMs
      fixedTiming.value = migratedTiming.fixedTiming
      if (saved) {
        let shortcutSettingsMigrated = false
        if (typeof data.shortcutScopeEnabled === 'boolean') {
          shortcutScopeEnabled.value = data.shortcutScopeEnabled
        }
        if (data.globalShortcuts) {
          const mergedShortcuts = mergeGlobalShortcutSettings(data.globalShortcuts)
          shortcutSettingsMigrated = Object.keys(data.globalShortcuts).some(key => (
            !Object.hasOwn(DEFAULT_GLOBAL_SHORTCUTS, key)
          )) || Object.keys(DEFAULT_GLOBAL_SHORTCUTS).some(key => (
            Object.hasOwn(data.globalShortcuts, key) && data.globalShortcuts[key] !== mergedShortcuts[key]
          ))
          globalShortcuts.value = mergedShortcuts
        } else {
          globalShortcuts.value = mergeGlobalShortcutSettings()
        }
        if (data.currencyPositions) {
          currencyPositions.value = {
            ...currencyPositions.value,
            ...sanitizeCurrencyPositions(data.currencyPositions)
          }
        } else {
          currencyPositions.value = sanitizeCurrencyPositions(currencyPositions.value)
        }
        if (data.inventory) {
          const loadedRegion = normalizeInventoryRegion(data.inventory.region)
          const loadedInventory = {
            ...inventory.value,
            ...data.inventory,
            emptySlotThreshold: normalizeEmptySlotThreshold(data.inventory.emptySlotThreshold)
          }
          if (loadedRegion) loadedInventory.region = loadedRegion
          else delete loadedInventory.region
          inventory.value = loadedInventory
        }
        if (data.itemPosition) {
          itemPosition.value = normalizeStoredPosition(data.itemPosition)
        }
        if (data.essenceItemPosition) essenceItemPosition.value = normalizeStoredPosition(data.essenceItemPosition)
        if (data.harvestItemPosition) harvestItemPosition.value = normalizeStoredPosition(data.harvestItemPosition)
        if (data.harvestCraftButtonPosition) harvestCraftButtonPosition.value = normalizeStoredPosition(data.harvestCraftButtonPosition)
        const storedWindowDefaultsVersion = Number(data.gameWindowDefaultsVersion) || 0
        const mergedWindowTitles = mergeBuiltinGameWindowTitles(
          normalizeGameWindowTitles(data.gameWindowTitles || currentServer.windowTitles),
          { defaults: currentServer.windowTitles, schemaVersion: storedWindowDefaultsVersion }
        )
        gameWindowTitles.value = mergedWindowTitles.titles
        const mergedWindowProcessNames = mergeBuiltinGameWindowProcessNames(
          normalizeGameWindowProcessNames(data.gameWindowProcessNames),
          { defaults: DEFAULT_GAME_WINDOW_PROCESS_NAMES, schemaVersion: storedWindowDefaultsVersion }
        )
        gameWindowProcessNames.value = mergedWindowProcessNames.processNames
        const gameWindowDefaultsMigrated = mergedWindowTitles.migrated || mergedWindowProcessNames.migrated
        const dpiSettings = loadDpiSettings(data)
        dpiMode.value = dpiSettings.mode
        manualDpiScale.value = dpiSettings.manualScale
        lastDetectedDpiScale.value = dpiSettings.lastDetectedScale
        if (typeof data.debugMode === 'boolean') {
          debugMode.value = data.debugMode
        }
        batchScanConfirmationSuppressed.value = data.batchScanConfirmationSuppressed === true
        updateMode.value = normalizeUpdateMode(data.updateMode)
        updateSource.value = normalizeUpdateSource(data.updateSource)
        updateChannel.value = normalizeUpdateChannel(data.updateChannel, defaultUpdateChannel)
        updateAutoDownload.value = normalizeUpdateAutoDownload(data.updateAutoDownload)
        windowCloseBehavior.value = normalizeWindowCloseBehavior(data.windowCloseBehavior)
        windowClosePromptSuppressed.value = data.windowClosePromptSuppressed === true
        if (data.overlaySettings) {
          overlaySettings.value = normalizeOverlaySettings(data.overlaySettings)
        }
        overlayFontScale.value = normalizeOverlayFontScale(data.overlayFontScale, OVERLAY_FONT_SCALE_DEFAULT)
        overlayFontScaleOverrides.value = normalizeOverlayFontScaleOverrides(data.overlayFontScaleOverrides)
        if (data.backgroundHistory) {
          backgroundHistory.value = data.backgroundHistory
        }
        const storyOverlayLayout = migrateStoryOverlayLayout({
          width: data.storyOverlayWidth,
          layoutVersion: data.storyOverlayLayoutVersion
        })
        storyOverlayWidth.value = storyOverlayLayout.width
        storyOverlayLayoutVersion.value = storyOverlayLayout.layoutVersion
        storyOverlayOpacity.value = normalizeStoryOverlayOpacity(data.storyOverlayOpacity)
        storyShowSkillRequiredLevel.value = normalizeStoryShowSkillRequiredLevel(data.storyShowSkillRequiredLevel)
        storyOverlayCurrentStepOnly.value = normalizeStoryOverlayCurrentStepOnly(data.storyOverlayCurrentStepOnly)
        storyOverlayStoryEnabled.value = data.storyOverlayStoryEnabled !== false
        storyOverlaySkillsEnabled.value = data.storyOverlaySkillsEnabled !== false
        storyTimerOverlayEnabled.value = data.storyTimerOverlayEnabled === true
        storyTimerPauseInBackground.value = data.storyTimerPauseInBackground !== false
        storyAutoAdvanceEnabled.value = data.storyAutoAdvanceEnabled !== false
        storyTimerAutoStartEnabled.value = data.storyTimerAutoStartEnabled !== false
        storyTimerAutoCompleteEnabled.value = data.storyTimerAutoCompleteEnabled !== false
        const combatAssistMigrated = Boolean(
          data.combatAssist && typeof data.combatAssist === 'object' && (
            !Object.hasOwn(data.combatAssist, 'autoPauseInSafeZone') ||
            Number(data.combatAssist.potionResponseVersion) !== COMBAT_POTION_RESPONSE_VERSION ||
            Boolean(data.combatAssist.autoFlask?.calibration && !data.combatAssist.autoFlask?.calibrationsByServer)
          )
        )
        combatAssist.value = migrateLegacyCombatAssist(data.combatAssist)
        stashTabSelection.value = normalizeStashTabSelection(data.stashTabSelection)
        if (operationTimingMigrated || storyOverlayLayout.migrated || shortcutSettingsMigrated || combatAssistMigrated || gameWindowDefaultsMigrated) saveSettings()
      }
    } catch (error) {
      console.warn('[settingsStore] 加载设置失败:', error)
    }
  }

  // 默认值（用于重置）
  const defaultGlobalShortcuts = DEFAULT_GLOBAL_SHORTCUTS

  const updateStoryOverlayWidth = (width) => {
    storyOverlayWidth.value = normalizeStoryOverlayWidth(width)
    saveSettings()
    electronApi.storyOverlay.resize({ width: storyOverlayWidth.value })
  }

  const updateStoryShowSkillRequiredLevel = (visible) => {
    storyShowSkillRequiredLevel.value = Boolean(visible)
    saveSettings()
  }

  const updateStoryOverlayCurrentStepOnly = (enabled) => {
    storyOverlayCurrentStepOnly.value = Boolean(enabled)
    saveSettings()
  }

  const updateStoryOverlayOpacity = (opacity) => {
    storyOverlayOpacity.value = normalizeStoryOverlayOpacity(opacity)
    saveSettings()
    electronApi.storyOverlay.setOpacity(storyOverlayOpacity.value)
  }

  const updateStoryOverlayModule = (module, enabled) => {
    const target = {
      story: storyOverlayStoryEnabled,
      skills: storyOverlaySkillsEnabled,
      timer: storyTimerOverlayEnabled
    }[module]
    if (!target) return false
    target.value = Boolean(enabled)
    saveSettings()
    return true
  }

  const updateStoryTimerPauseInBackground = (enabled) => {
    storyTimerPauseInBackground.value = Boolean(enabled)
    saveSettings()
  }

  const updateStoryAutoAdvanceEnabled = (enabled) => {
    storyAutoAdvanceEnabled.value = Boolean(enabled)
    saveSettings()
  }

  const updateStoryTimerAutoStartEnabled = (enabled) => {
    storyTimerAutoStartEnabled.value = Boolean(enabled)
    saveSettings()
  }

  const updateStoryTimerAutoCompleteEnabled = (enabled) => {
    storyTimerAutoCompleteEnabled.value = Boolean(enabled)
    saveSettings()
  }

  const defaultOverlaySettings = normalizeOverlaySettings()

  function resetSettings() {
    globalShortcuts.value = { ...defaultGlobalShortcuts }
    shortcutHealth.value = { status: 'pending', error: '', failed: [] }
    shortcutConflicts.value = []
    shortcutScopeEnabled.value = true
    shortcutScopeAvailable.value = true
    gameForeground.value = false
    shortcutScopeReason.value = ''
    shortcutScopeWindowTitle.value = ''
    shortcutScopeProcessName.value = ''
    currencyPositions.value = createEmptyCurrencyPositions()
    inventory.value = createDefaultInventorySettings()
    timingMode.value = DEFAULT_TIMING_MODE
    operationDelayMs.value = OPERATION_DELAY.default
    fixedTiming.value = { ...FIXED_TIMING.defaults }
    itemPosition.value = createEmptyItemPosition()
    essenceItemPosition.value = createEmptyItemPosition()
    harvestItemPosition.value = createEmptyItemPosition()
    harvestCraftButtonPosition.value = createEmptyItemPosition()
    gameWindowTitles.value = [...currentServer.windowTitles]
    gameWindowProcessNames.value = [...DEFAULT_GAME_WINDOW_PROCESS_NAMES]
    dpiMode.value = DPI_MODE_AUTO
    manualDpiScale.value = 1
    lastDetectedDpiScale.value = null
    detectedDpiScale.value = null
    primaryDpiScale.value = 1
    dpiDetectionStatus.value = 'idle'
    dpiWindowTitle.value = ''
    dpiDetectionError.value = ''
    gameDisplayMode.value = null
    gameDisplayModeSupported.value = false
    gameDiagnosticReason.value = ''
    gameDiagnosticMessage.value = ''
    gameDiagnosticProcessName.value = ''
    gameDiagnosticWindowTitle.value = ''
    poe2Detected.value = false
    debugMode.value = false
    batchScanConfirmationSuppressed.value = false
    updateMode.value = UPDATE_MODE_MANUAL
    updateSource.value = UPDATE_SOURCE_CNB
    updateChannel.value = defaultUpdateChannel
    updateAutoDownload.value = DEFAULT_UPDATE_AUTO_DOWNLOAD
    windowCloseBehavior.value = WINDOW_CLOSE_BEHAVIOR_EXIT
    windowClosePromptSuppressed.value = false
    overlaySettings.value = { ...defaultOverlaySettings }
    overlayFontScale.value = OVERLAY_FONT_SCALE_DEFAULT
    overlayFontScaleOverrides.value = createDefaultOverlayFontScaleOverrides()
    storyOverlayWidth.value = DEFAULT_STORY_OVERLAY_WIDTH
    storyOverlayLayoutVersion.value = STORY_OVERLAY_LAYOUT_VERSION
    storyOverlayOpacity.value = DEFAULT_STORY_OVERLAY_OPACITY
    storyShowSkillRequiredLevel.value = DEFAULT_STORY_SHOW_SKILL_REQUIRED_LEVEL
    storyOverlayCurrentStepOnly.value = DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY
    storyOverlayStoryEnabled.value = true
    storyOverlaySkillsEnabled.value = true
    storyTimerOverlayEnabled.value = false
    storyTimerPauseInBackground.value = true
    storyAutoAdvanceEnabled.value = true
    storyTimerAutoStartEnabled.value = true
    storyTimerAutoCompleteEnabled.value = true
    backgroundHistory.value = []
    combatAssist.value = createDefaultCombatAssist()
    stashTabSelection.value = createDefaultStashTabSelection()
    const featureStore = useFeatureModulesStore()
    const disabledFeatureIds = [...featureStore.disabledFeatureIds]
    featureStore.reset()
    const featureRecovery = Promise.all(disabledFeatureIds.map(id => enableFeatureModule(id, { store: featureStore })))
    saveSettings()
    const warnResetSync = (label) => (error) => {
      console.warn(`[settingsStore] 重置后同步${label}失败:`, error)
    }
    electronApi.automationTiming.update(normalizeAutomationTiming({
      timingMode: timingMode.value,
      operationDelayMs: operationDelayMs.value,
      fixedTiming: fixedTiming.value
    }))?.catch(warnResetSync('自动化时序'))
    electronApi.bag.updateEmptySlotThreshold(inventory.value.emptySlotThreshold)?.catch(warnResetSync('空格阈值'))
    electronApi.system.updateGameWindowTitles(gameWindowTitles.value)?.catch(warnResetSync('游戏窗口名称'))
    electronApi.system.updateGameWindowProcessNames(gameWindowProcessNames.value)?.catch(warnResetSync('游戏进程名称'))
    // 重置后把门禁开关同步回主进程，避免渲染端与主进程状态分叉
    electronApi.shortcut.setScopeEnabled(true)
      .then((state) => { if (state) applyShortcutScopeState(state) })
      .catch(warnResetSync('快捷键作用域'))
    // 同步重置后的设置
    if (electronApi && electronApi.overlay && electronApi.overlay.updateSettings) {
      // 使用 JSON.parse(JSON.stringify()) 去除 Proxy 包装，确保 IPC 通信正常
      electronApi.overlay.updateSettings(JSON.parse(JSON.stringify(overlaySettings.value)))
    }
    electronApi.overlayFontScale?.update?.(normalizeOverlayFontScaleConfig({
      global: overlayFontScale.value,
      overrides: overlayFontScaleOverrides.value
    }))?.catch(warnResetSync('悬浮窗字号'))
    electronApi.window.setDevToolsVisible(false)
    electronApi.update.configure({ mode: updateMode.value, source: updateSource.value, channel: updateChannel.value, autoDownload: updateAutoDownload.value }).catch(warnResetSync('更新配置'))
    electronApi.window.setCloseBehavior({
      behavior: windowCloseBehavior.value,
      promptSuppressed: windowClosePromptSuppressed.value
    })?.catch(warnResetSync('关闭行为'))
    return featureRecovery.then(results => ({
      warnings: results.flatMap((result, index) => (result?.warnings || []).map(message => ({
        id: `feature:${disabledFeatureIds[index]}`,
        message
      })))
    }))
  }

  function updateDebugMode(enabled) {
    debugMode.value = Boolean(enabled)
    saveSettings()
  }

  async function updateApplicationUpdateMode(mode) {
    const previous = updateMode.value
    updateMode.value = normalizeUpdateMode(mode)
    saveSettings()
    try {
      const state = await electronApi.update.configure({ mode: updateMode.value, source: updateSource.value, channel: updateChannel.value, autoDownload: updateAutoDownload.value })
      return { success: true, state }
    } catch (error) {
      updateMode.value = previous
      saveSettings()
      return { success: false, error: error?.message || '更新模式同步失败' }
    }
  }

  async function updateApplicationUpdateSource(source) {
    const previous = updateSource.value
    updateSource.value = normalizeUpdateSource(source)
    saveSettings()
    try {
      const state = await electronApi.update.configure({ mode: updateMode.value, source: updateSource.value, channel: updateChannel.value, autoDownload: updateAutoDownload.value })
      return { success: true, state }
    } catch (error) {
      updateSource.value = previous
      saveSettings()
      return { success: false, error: error?.message || '更新来源同步失败' }
    }
  }

  async function updateApplicationUpdateChannel(channel) {
    const previous = updateChannel.value
    updateChannel.value = normalizeUpdateChannel(channel, defaultUpdateChannel)
    saveSettings()
    try {
      const state = await electronApi.update.configure({ mode: updateMode.value, source: updateSource.value, channel: updateChannel.value, autoDownload: updateAutoDownload.value })
      return { success: true, state }
    } catch (error) {
      updateChannel.value = previous
      saveSettings()
      return { success: false, error: error?.message || '更新通道同步失败' }
    }
  }

  async function updateApplicationUpdateAutoDownload(enabled) {
    const previous = updateAutoDownload.value
    updateAutoDownload.value = normalizeUpdateAutoDownload(enabled)
    saveSettings()
    try {
      const state = await electronApi.update.configure({ mode: updateMode.value, source: updateSource.value, channel: updateChannel.value, autoDownload: updateAutoDownload.value })
      return { success: true, state }
    } catch (error) {
      updateAutoDownload.value = previous
      saveSettings()
      return { success: false, error: error?.message || '自动下载设置同步失败' }
    }
  }

  async function updateWindowCloseBehavior(value) {
    const previous = windowCloseBehavior.value
    const previousPromptSuppressed = windowClosePromptSuppressed.value
    const candidate = normalizeWindowCloseBehavior(value)
    try {
      const result = await electronApi.window.setCloseBehavior({ behavior: candidate, promptSuppressed: true })
      if (!result?.success) throw new Error(result?.error || '窗口关闭行为同步失败')
      windowCloseBehavior.value = candidate
      windowClosePromptSuppressed.value = true
      saveSettings()
      return { success: true, behavior: candidate }
    } catch (error) {
      windowCloseBehavior.value = previous
      windowClosePromptSuppressed.value = previousPromptSuppressed
      return { success: false, error: error?.message || '窗口关闭行为同步失败' }
    }
  }

  function rememberWindowCloseChoice(value) {
    windowCloseBehavior.value = normalizeWindowCloseBehavior(value)
    windowClosePromptSuppressed.value = true
    saveSettings()
    return windowCloseBehavior.value
  }

  // 初始化时加载
  loadSettings()

  return {
    globalShortcuts,
    shortcutHealth,
    shortcutConflicts,
    shortcutConflictMap,
    shortcutScopeEnabled,
    shortcutScopeAvailable,
    gameForeground,
    shortcutScopeReason,
    shortcutScopeWindowTitle,
    shortcutScopeProcessName,
    combatAssist,
    stashTabSelection,
    currencyPositions,
    inventory,
    timingMode,
    operationDelayMs,
    fixedTiming,
    speedProfile,
    speedProfileEnvironmentKey,
    speedProfilesByOperation,
    speedProfileTotalRuns,
    itemPosition,
    essenceItemPosition,
    harvestItemPosition,
    harvestCraftButtonPosition,
    gameWindowTitles,
    gameWindowProcessNames,
    dpiScale,
    dpiMode,
    manualDpiScale,
    lastDetectedDpiScale,
    detectedDpiScale,
    primaryDpiScale,
    dpiSource,
    dpiDetectionStatus,
    dpiWindowTitle,
    dpiDetectionError,
    gameDisplayMode,
    gameDisplayModeSupported,
    gameDiagnosticReason,
    gameDiagnosticMessage,
    gameDiagnosticProcessName,
    gameDiagnosticWindowTitle,
    poe2Detected,
    refreshGameDisplayMode,
    debugMode,
    batchScanConfirmationSuppressed,
    updateMode,
    updateSource,
    updateChannel,
    updateAutoDownload,
    windowCloseBehavior,
    windowClosePromptSuppressed,
    overlaySettings,
    overlayFontScale,
    overlayFontScaleOverrides,
    overlayFontScaleConfig,
    storyOverlayWidth,
    storyOverlayOpacity,
    storyShowSkillRequiredLevel,
    storyOverlayCurrentStepOnly,
    storyOverlayStoryEnabled,
    storyOverlaySkillsEnabled,
    storyTimerOverlayEnabled,
    storyTimerPauseInBackground,
    storyAutoAdvanceEnabled,
    storyTimerAutoStartEnabled,
    storyTimerAutoCompleteEnabled,
    backgroundHistory,
    updateGlobalShortcuts,
    updateShortcutHealth,
    applyShortcutScopeState,
    setShortcutScopeEnabled,
    updateCombatAssist,
    updateStashTabSelection,
    updateCurrencyPosition,
    updateInventorySettings,
    updateTimingMode,
    updateOperationDelay,
    updateAutomationTiming,
    updateFixedTiming,
    resetManualTimingDefaults,
    refreshSpeedProfile,
    resetSpeedProfile,
    updateItemPosition,
    updateEssenceItemPosition,
    updateHarvestItemPosition,
    updateHarvestCraftButtonPosition,
    updateGameWindowTitles,
    syncGameWindowTitles,
    updateGameWindowProcessNames,
    syncGameWindowProcessNames,
    updateManualDpiScale,
    updateDpiMode,
    refreshDpiScale,
    updateDebugMode,
    updateBatchScanConfirmationSuppressed,
    updateApplicationUpdateMode,
    updateApplicationUpdateSource,
    updateApplicationUpdateChannel,
    updateApplicationUpdateAutoDownload,
    updateWindowCloseBehavior,
    rememberWindowCloseChoice,
    updateOverlaySettings,
    getOverlayFontScale,
    getOverlayFontScaleFactor,
    updateOverlayFontScale,
    updateOverlayFontScaleOverride,
    applyOverlayFontScaleConfig,
    syncOverlayFontScale,
    updateStoryOverlayWidth,
    updateStoryOverlayOpacity,
    updateStoryShowSkillRequiredLevel,
    updateStoryOverlayCurrentStepOnly,
    updateStoryOverlayModule,
    updateStoryTimerPauseInBackground,
    updateStoryAutoAdvanceEnabled,
    updateStoryTimerAutoStartEnabled,
    updateStoryTimerAutoCompleteEnabled,
    removeHistoryItem,
    saveSettings,
    loadSettings,
    resetSettings
  }
})
