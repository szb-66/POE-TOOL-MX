import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { electronApi } from '../api/electron.js'
import { useSettingsStore } from '../domains/settings/settingsStore.js'
import { usePoeAccountStore } from './poeAccount.js'
import { useFeatureModulesStore } from './featureModules.js'
import {
  DEFAULT_PRICE_CHECK_SETTINGS,
  normalizePriceCheckSettings
} from '../utils/priceCheckSettings.js'
import {
  classifyDiagnosticError,
  classifyDiagnosticStage,
  reportDiagnosticEvent,
  reportDiagnosticRecovery
} from '../utils/diagnostics.js'
import { runWithConfigurationGuide } from '../domains/configurationGuide/configurationGuideStore.js'
import {
  collectPriceCheckConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '../domains/configurationGuide/configurationIssues.js'
import {
  buildPriceCheckConfigMissingDetail,
  notifyGameShortcutFeedback
} from '../utils/gameShortcutFeedback.js'
import { extractForegroundDiagnosticFields } from '../../shared/foregroundDiagnostic.js'

const STORAGE_KEY = 'priceCheckSettings'

const PRICE_CHECK_LOCAL_CONFIG_ERROR_CODES = new Set([
  'LOCALIZATION_UNAVAILABLE',
  'LOCALIZATION_HELPER_UNAVAILABLE',
  'PRICE_CHECK_DISABLED',
  'SERVER_FEATURE_UNAVAILABLE'
])

const PRICE_CHECK_LOCAL_PARSE_ERROR_CODES = new Set([
  'UNSUPPORTED_POE2_ITEM',
  'UNSUPPORTED_ITEM',
  'LOCALIZATION_UNRESOLVED',
  'LOCALIZATION_HEADER_UNRESOLVED',
  'LOCALIZATION_AMBIGUOUS',
  'LOCALIZATION_TEMPLATE_INCOMPATIBLE',
  'IDENTITY_UNRESOLVED'
])

export function classifyPriceCheckDiagnosticFailure(error) {
  const code = String(error?.code || error?.failureCode || error?.errorCode || '').trim().toUpperCase()
  const status = Number(error?.status || error?.details?.status || error?.httpStatus)
  const metadata = {
    ...(code ? { errorCode: code } : {}),
    ...(Number.isFinite(status) && status > 0 ? { httpStatus: status } : {})
  }
  const optionalMetadata = Object.keys(metadata).length ? metadata : undefined

  if (PRICE_CHECK_LOCAL_CONFIG_ERROR_CODES.has(code) || error?.configurationIssueId) {
    return {
      reasonCode: 'invalid_configuration',
      stageCode: 'configuration',
      metadata: optionalMetadata
    }
  }
  if (PRICE_CHECK_LOCAL_PARSE_ERROR_CODES.has(code) || /^PARSE_|_PARSE_/.test(code)) {
    return {
      reasonCode: 'data_invalid',
      stageCode: 'parsing',
      metadata: optionalMetadata
    }
  }
  if (code === 'GAME_NOT_FOREGROUND') {
    const fgFields = extractForegroundDiagnosticFields(error?.details)
    const exitCode = Number(error?.details?.exitCode)
    const fgMetadata = {
      ...metadata,
      ...(Number.isFinite(exitCode) && exitCode > 0 ? { exitCode: Math.floor(exitCode) } : {}),
      ...fgFields
    }
    return {
      reasonCode: 'foreground_lost',
      stageCode: 'capture',
      metadata: Object.keys(fgMetadata).length ? fgMetadata : undefined
    }
  }
  if (code === 'CLIPBOARD_CAPTURE_EMPTY') {
    const elapsedMs = Number(error?.details?.elapsedMs)
    const retryCount = Number(error?.details?.retryCount)
    const timeoutMs = Number(error?.details?.timeoutMs)
    const captureMetadata = {
      ...metadata,
      ...(Number.isFinite(elapsedMs) && elapsedMs >= 0 ? { durationMs: Math.floor(elapsedMs) } : {}),
      ...(Number.isFinite(retryCount) && retryCount >= 0 ? { retryCount: Math.floor(retryCount) } : {}),
      ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs: Math.floor(timeoutMs) } : {})
    }
    return {
      reasonCode: 'clipboard_capture_empty',
      stageCode: 'capture',
      metadata: Object.keys(captureMetadata).length ? captureMetadata : undefined
    }
  }
  if (code === 'UNAUTHENTICATED') {
    return {
      reasonCode: 'authentication_required',
      stageCode: 'authentication',
      metadata: optionalMetadata
    }
  }
  if (code === 'API_INCOMPATIBLE' && !(status >= 400)) {
    return {
      reasonCode: 'response_parse_failed',
      stageCode: 'parsing',
      metadata: optionalMetadata
    }
  }
  if (code === 'INVALID_REQUEST' && !(status >= 400)) {
    if (Number(error?.details?.exitCode) === 24) {
      return {
        reasonCode: 'permission_denied',
        stageCode: 'capture',
        metadata: optionalMetadata
      }
    }
    return {
      reasonCode: 'data_invalid',
      stageCode: 'parsing',
      metadata: optionalMetadata
    }
  }
  return {
    reasonCode: classifyDiagnosticError(error, 'request_failed'),
    stageCode: status === 401 || status === 403 ? 'authentication' : classifyDiagnosticStage(error, 'query'),
    metadata: optionalMetadata
  }
}

function unwrap(response) {
  if (response?.success) return response.data
  const error = new Error(response?.error?.message || '查价失败')
  error.code = response?.error?.code
  error.details = response?.error?.details
  error.failureCode = response?.error?.failureCode || error.code || ''
  error.configurationIssueId = response?.error?.configurationIssueId || ''
  throw error
}

function loadSettings() {
  try {
    return normalizePriceCheckSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'))
  } catch {
    return { ...DEFAULT_PRICE_CHECK_SETTINGS }
  }
}

export const usePriceCheckStore = defineStore('priceCheck', () => {
  const account = usePoeAccountStore()
  const appSettings = useSettingsStore()
  const status = ref(null)
  const settings = ref(loadSettings())
  const model = ref(null)
  const result = ref(null)
  const overlayState = ref(null)
  const loading = ref(false)
  const samplingDcRate = ref(false)
  const error = ref('')
  const failure = ref(null)
  const errorLog = ref({ startedAt: '', appVersion: '', server: '', count: 0, entries: [] })
  const errorLogLoading = ref(false)
  const habits = ref({ version: 1, learningEnabled: true, updatedAt: 0, totalPins: 0, totalActiveLearned: 0, scopes: [] })
  const habitsLoading = ref(false)
  let removeOverlayListener = null
  let removeSettingsListener = null
  let removeCatalogListener = null
  let removeHabitsListener = null
  let removeHotkeyResultListener = null
  let disposeOverlayListeners = null
  let settingsRevision = 0
  let settingsCommitQueue = Promise.resolve()

  const authenticated = computed(() => account.status.authenticated)
  const catalog = computed(() => status.value?.catalog || null)
  const dcRate = computed(() => status.value?.dcRate || null)
  const league = computed(() => account.settings.league)
  const errorCount = computed(() => Math.max(
    Number(status.value?.errorCount) || 0,
    Number(errorLog.value?.count) || 0
  ))
  const options = computed(() => ({
    status: settings.value.status,
    listed: settings.value.listed,
    currency: settings.value.currency,
    collapseListings: settings.value.collapseListings,
    autoLoadDistribution: settings.value.autoLoadDistribution,
    initialSelection: settings.value.initialSelection
  }))

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings.value))
  }

  function clearResults() {
    model.value = null
    result.value = null
    overlayState.value = null
  }

  async function refreshStatus() {
    const next = unwrap(await electronApi.priceCheck.getStatus())
    const prevDc = status.value?.dcRate
    const nextDcVal = Number(next?.dcRate?.value)
    const prevDcVal = Number(prevDc?.value)
    const keepPrevDc = !(Number.isFinite(nextDcVal) && nextDcVal > 0)
      && Number.isFinite(prevDcVal) && prevDcVal > 0
      && (!prevDc?.league || !next?.league || prevDc.league === next.league)
    status.value = keepPrevDc ? { ...next, dcRate: prevDc } : next
    return status.value
  }

  function applyErrorLog(snapshot) {
    const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : []
    const count = Number.isFinite(Number(snapshot?.count)) ? Number(snapshot.count) : entries.length
    errorLog.value = snapshot && typeof snapshot === 'object'
      ? { ...snapshot, count, entries }
      : { startedAt: '', appVersion: '', server: '', count: 0, entries: [] }
    if (status.value && typeof status.value === 'object') {
      status.value = { ...status.value, errorCount: errorLog.value.count }
    }
    return errorLog.value
  }

  async function refreshErrorLog() {
    errorLogLoading.value = true
    try {
      const snapshot = unwrap(await electronApi.priceCheck.getErrorLog())
      return applyErrorLog(snapshot)
    } finally {
      errorLogLoading.value = false
    }
  }

  async function deleteErrorLogEntry(id) {
    const snapshot = unwrap(await electronApi.priceCheck.deleteErrorLogEntry(id))
    return applyErrorLog(snapshot)
  }

  function applyHabitsSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return habits.value
    habits.value = {
      version: Number(snapshot.version) || 1,
      learningEnabled: snapshot.learningEnabled !== false,
      updatedAt: Number(snapshot.updatedAt) || 0,
      totalPins: Number(snapshot.totalPins) || 0,
      totalActiveLearned: Number(snapshot.totalActiveLearned) || 0,
      scopes: Array.isArray(snapshot.scopes) ? snapshot.scopes : []
    }
    return habits.value
  }

  async function refreshHabits() {
    habitsLoading.value = true
    try {
      const snapshot = unwrap(await electronApi.priceCheck.getHabits())
      return applyHabitsSnapshot(snapshot)
    } finally {
      habitsLoading.value = false
    }
  }

  async function setHabitLearningEnabled(enabled) {
    const snapshot = unwrap(await electronApi.priceCheck.setHabitLearningEnabled(Boolean(enabled)))
    return applyHabitsSnapshot(snapshot)
  }

  async function setHabitPin(payload) {
    const snapshot = unwrap(await electronApi.priceCheck.setHabitPin(payload))
    return applyHabitsSnapshot(snapshot)
  }

  async function removeHabitEntry(payload) {
    const snapshot = unwrap(await electronApi.priceCheck.removeHabit(payload))
    return applyHabitsSnapshot(snapshot)
  }

  async function resetHabits(payload = {}) {
    const snapshot = unwrap(await electronApi.priceCheck.resetHabits(payload))
    return applyHabitsSnapshot(snapshot)
  }

  async function sampleDcRate() {
    samplingDcRate.value = true
    try {
      const data = unwrap(await electronApi.priceCheck.sampleDcRate({ league: league.value }))
      if (data?.options) {
        settingsRevision = Math.max(settingsRevision, Number(data.settingsRevision) || settingsRevision + 1)
        settings.value = normalizePriceCheckSettings({ ...settings.value, ...data.options })
        saveSettings()
      }
      if (data?.dcRate !== undefined) {
        status.value = { ...(status.value || {}), dcRate: data.dcRate }
      }
      return data
    } finally {
      samplingDcRate.value = false
    }
  }

  async function retryCatalog() {
    loading.value = true
    try {
      const catalogStatus = unwrap(await electronApi.priceCheck.retryCatalog())
      status.value = { ...(status.value || {}), catalog: catalogStatus }
      return catalogStatus
    } finally {
      loading.value = false
    }
  }

  async function syncRuntime(overrides = {}) {
    const moduleEnabled = useFeatureModulesStore().isEnabled('price-check')
    const requested = {
      enabled: settings.value.enabled,
      league: league.value,
      queryImmediately: settings.value.queryImmediately,
      options: options.value,
      shortcut: appSettings.globalShortcuts.priceCheck,
      ...overrides
    }
    status.value = unwrap(await electronApi.priceCheck.updateRuntime({
      ...requested,
      enabled: moduleEnabled && Boolean(requested.enabled),
      shortcut: moduleEnabled ? requested.shortcut : ''
    }))
    const disabledFailure = failure.value?.failureCode === 'PRICE_CHECK_DISABLED'
      || /^(?:国服|国际服)?查价器尚未启用$/.test(error.value)
    if (status.value.enabled && disabledFailure) {
      error.value = ''
      failure.value = null
    }
    return status.value
  }

  function collectConfiguration(actionId) {
    return collectPriceCheckConfigurationIssues({
      actionId,
      authenticated: authenticated.value,
      league: league.value,
      shortcut: appSettings.globalShortcuts.priceCheck
    })
  }

  async function setEnabled(value, { configurationGuideBypass = false } = {}) {
    const enabled = Boolean(value)
    if (enabled && !useFeatureModulesStore().isEnabled('price-check')) {
      throw new Error('查价功能尚未添加，请先从侧边栏“更多”中添加')
    }
    if (enabled === settings.value.enabled) return enabled
    if (enabled && !configurationGuideBypass) {
      const check = collectConfiguration(CONFIGURATION_ACTIONS.enable)
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.priceCheck,
          actionId: CONFIGURATION_ACTIONS.enable,
          title: '完成查价配置',
          continueLabel: '完成',
          closeOnly: true,
          completeSubtitle: () => {
            const shortcut = appSettings.globalShortcuts.priceCheck || '查价快捷键'
            return `配置已完成，回到游戏将鼠标悬停在物品上按 ${shortcut} 即可查价。`
          },
          collect: () => collectConfiguration(CONFIGURATION_ACTIONS.enable),
          onComplete: async () => {
            await setEnabled(true, { configurationGuideBypass: true })
            const shortcut = appSettings.globalShortcuts.priceCheck || '查价快捷键'
            if (typeof globalThis.ElMessage?.success === 'function') {
              globalThis.ElMessage.success(`配置已完成，回到游戏将鼠标悬停在物品上按 ${shortcut} 即可查价`)
            }
          }
        })
      }
    }
    const shortcut = appSettings.globalShortcuts.priceCheck
    if (enabled) {
      await syncRuntime({ enabled: true })
      if (shortcut) {
        const registration = await electronApi.shortcut.register(shortcut, 'priceCheck')
        if (!registration?.success) {
          await electronApi.priceCheck.updateRuntime({ enabled: false })
          settings.value.enabled = false
          saveSettings()
          const detail = registration?.reason === 'invalid'
            ? `快捷键 ${shortcut} 格式无效，请重新设置查价快捷键`
            : `快捷键 ${shortcut} 可能被其他程序占用，查价器已保持关闭，请更换查价快捷键`
          throw new Error(detail)
        }
      }
      settings.value.enabled = true
    } else {
      if (shortcut) await electronApi.shortcut.unregister(shortcut)
      settings.value.enabled = false
      await syncRuntime({ enabled: false })
      clearResults()
    }
    saveSettings()
    return settings.value.enabled
  }

  async function updateSetting(key, value) {
    const commit = async () => {
      try {
        const candidate = normalizePriceCheckSettings({ ...settings.value, [key]: value })
        if (key === 'queryImmediately') {
          settings.value = candidate
          saveSettings()
          error.value = ''
          failure.value = null
          try {
            const snapshot = unwrap(await electronApi.priceCheck.updateSettings({ queryImmediately: candidate.queryImmediately }))
            if (snapshot?.settingsRevision) {
              settingsRevision = Math.max(settingsRevision, Number(snapshot.settingsRevision) || settingsRevision)
            }
          } catch { /* 主进程未连接时保留本地设置，下次 syncRuntime 同步 */ }
          return { success: true, revision: settingsRevision }
        }
        const snapshot = unwrap(await electronApi.priceCheck.updateSettings({ [key]: candidate[key] }))
        settingsRevision = Math.max(settingsRevision, Number(snapshot.settingsRevision) || settingsRevision + 1)
        settings.value = candidate
        if (snapshot?.dcRate !== undefined) {
          status.value = { ...(status.value || {}), dcRate: snapshot.dcRate }
        }
        saveSettings()
        error.value = ''
        failure.value = null
        return { success: true, revision: settingsRevision }
      } catch (reason) {
        error.value = reason.message
        failure.value = {
          failureCode: reason.failureCode || reason.code || '',
          configurationIssueId: reason.configurationIssueId || '',
          message: reason.message
        }
        return { success: false, error: reason.message, revision: settingsRevision }
      }
    }
    settingsCommitQueue = settingsCommitQueue.then(commit, commit)
    return settingsCommitQueue
  }

  async function checkHoveredItem({ configurationGuideBypass = false, triggeredByHotkey = false } = {}) {
    if (!useFeatureModulesStore().isEnabled('price-check')) {
      throw new Error('查价功能尚未添加，请先从侧边栏“更多”中添加')
    }
    if (!settings.value.enabled) throw Object.assign(new Error('查价器尚未启用'), { code: 'PRICE_CHECK_DISABLED' })
    if (!configurationGuideBypass) {
      const check = collectConfiguration(CONFIGURATION_ACTIONS.capture)
      if (!check.ok) {
        if (triggeredByHotkey) {
          void notifyGameShortcutFeedback({
            tone: 'warning',
            badge: '缺少配置',
            title: '查价尚未完成前置配置',
            detail: buildPriceCheckConfigMissingDetail(check.issues),
            durationMs: 3000
          })
        }
        return runWithConfigurationGuide({
          moduleId: CONFIGURATION_MODULES.priceCheck,
          actionId: CONFIGURATION_ACTIONS.capture,
          title: '完成查价配置',
          continueLabel: '完成',
          completeSubtitle: '配置已完成，点击“完成”关闭弹窗，回到游戏将鼠标悬停在物品上再按查价快捷键。',
          closeOnly: true,
          collect: () => collectConfiguration(CONFIGURATION_ACTIONS.capture),
          onComplete: () => {
            if (typeof globalThis.ElMessage?.success === 'function') {
              globalThis.ElMessage.success('查价配置已完成，请回到游戏悬停物品并按快捷键查价')
            }
          }
        })
      }
    }
    loading.value = true
    error.value = ''
    failure.value = null
    try {
      // 重启恢复尚未完成或恢复失败时，先同步后台开关再捕获物品。
      if (status.value?.enabled !== true) await syncRuntime()
      const data = unwrap(await electronApi.priceCheck.capture({
        league: league.value,
        queryImmediately: settings.value.queryImmediately,
        options: options.value
      }))
      model.value = data.model
      result.value = data.result
      if (data.result) void reportDiagnosticRecovery('priceCheck', 'query')
      failure.value = null
      return data
    } catch (reason) {
      if (reason?.code === 'CANCELED') throw reason
      error.value = reason.message
      failure.value = {
        failureCode: reason.failureCode || reason.code || '',
        configurationIssueId: reason.configurationIssueId || '',
        message: reason.message
      }
      const diagnostic = classifyPriceCheckDiagnosticFailure(reason)
      void reportDiagnosticEvent({
        area: 'priceCheck',
        operation: 'query',
        outcome: 'failed',
        reasonCode: diagnostic.reasonCode,
        stageCode: diagnostic.stageCode,
        ...(diagnostic.metadata ? { metadata: diagnostic.metadata } : {})
      })
      void refreshErrorLog().catch(() => {})
      throw reason
    } finally {
      loading.value = false
    }
  }

  async function rerun(nextModel = model.value, currentOptions = options.value) {
    const data = unwrap(await electronApi.priceCheck.rerun({
      league: league.value,
      model: nextModel,
      options: currentOptions
    }))
    model.value = data.model
    result.value = data.result
    return data
  }

  async function loadMore() {
    const data = unwrap(await electronApi.priceCheck.loadMore())
    result.value = data.result
    return data
  }

  async function loadDistribution() {
    const data = unwrap(await electronApi.priceCheck.loadDistribution())
    result.value = data.result
    return data
  }

  function listenOverlay() {
    if (disposeOverlayListeners) return disposeOverlayListeners
    removeOverlayListener = electronApi.priceCheck.onOverlayState((snapshot) => {
      overlayState.value = snapshot
      if (snapshot?.model) model.value = snapshot.model
      if (snapshot?.result) result.value = snapshot.result
      if (snapshot?.status === 'error') void refreshErrorLog().catch(() => {})
    })
    removeSettingsListener = electronApi.priceCheck.onSettingsChanged((snapshot) => {
      const revision = Number(snapshot?.settingsRevision) || 0
      if (snapshot?.dcRate !== undefined) {
        status.value = { ...(status.value || {}), dcRate: snapshot.dcRate }
      }
      if (revision < settingsRevision || !snapshot?.options) return
      settingsRevision = revision
      settings.value = normalizePriceCheckSettings({ ...settings.value, ...snapshot.options })
      saveSettings()
    })
    removeCatalogListener = electronApi.priceCheck.onCatalogUpdated(() => {
      void refreshStatus().catch(() => {})
    })
    removeHabitsListener = electronApi.priceCheck.onHabitsChanged((snapshot) => {
      applyHabitsSnapshot(snapshot)
    })
    removeHotkeyResultListener = electronApi.priceCheck.onHotkeyResult?.((payload) => {
      if (!payload || typeof payload !== 'object') return
      if (payload.canceled) return
      if (payload.ok && payload.data) {
        model.value = payload.data.model ?? model.value
        result.value = payload.data.result ?? null
        error.value = ''
        failure.value = null
        if (payload.data.result) void reportDiagnosticRecovery('priceCheck', 'query')
        return
      }
      if (payload.ok === false && payload.error) {
        const reason = Object.assign(new Error(payload.error.message || '查价失败'), {
          code: payload.error.code,
          details: payload.error.details,
          failureCode: payload.error.failureCode || payload.error.code || '',
          configurationIssueId: payload.error.configurationIssueId || ''
        })
        error.value = reason.message
        failure.value = {
          failureCode: reason.failureCode || '',
          configurationIssueId: reason.configurationIssueId || '',
          message: reason.message
        }
        const diagnostic = classifyPriceCheckDiagnosticFailure(reason)
        void reportDiagnosticEvent({
          area: 'priceCheck',
          operation: 'query',
          outcome: 'failed',
          reasonCode: diagnostic.reasonCode,
          stageCode: diagnostic.stageCode,
          ...(diagnostic.metadata ? { metadata: diagnostic.metadata } : {})
        })
        void refreshErrorLog().catch(() => {})
      }
    }) || null
    void electronApi.priceCheck.getOverlayState().then((response) => {
      if (response?.success) overlayState.value = response.data
    })
    disposeOverlayListeners = () => {
      removeOverlayListener?.()
      removeOverlayListener = null
      removeSettingsListener?.()
      removeSettingsListener = null
      removeCatalogListener?.()
      removeCatalogListener = null
      removeHabitsListener?.()
      removeHabitsListener = null
      removeHotkeyResultListener?.()
      removeHotkeyResultListener = null
      disposeOverlayListeners = null
    }
    return disposeOverlayListeners
  }

  account.onLeagueChanged(async () => {
    clearResults()
    await electronApi.priceCheck.closeOverlay()
    await syncRuntime()
  })
  account.onStatusChanged(async (nextStatus) => {
    if (nextStatus.authenticated) return
    clearResults()
    await electronApi.priceCheck.closeOverlay()
  })

  return {
    status, settings, model, result, overlayState, loading, samplingDcRate, error, failure,
    errorLog, errorLogLoading, errorCount,
    habits, habitsLoading,
    authenticated, catalog, dcRate, league, options,
    saveSettings, clearResults, refreshStatus, refreshErrorLog, deleteErrorLogEntry,
    refreshHabits, setHabitLearningEnabled, setHabitPin, removeHabitEntry, resetHabits,
    syncRuntime, collectConfiguration, setEnabled,
    updateSetting, sampleDcRate, retryCatalog, checkHoveredItem, rerun, loadMore, loadDistribution, listenOverlay
  }
})
