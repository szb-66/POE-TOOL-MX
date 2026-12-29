import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '@/api/electron'
import { useInterfaceDetectionStore } from './interfaceDetection'
import { useFeatureModulesStore } from './featureModules.js'
import { useBagStore } from './bag.js'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import {
  normalizeBestiaryClickPoint,
  normalizeBestiaryMode,
  normalizeBestiarySettings,
  validateBestiaryConfiguration
} from '../../shared/bestiaryConfig.js'

const STORAGE_KEY = 'bestiaryWithdrawSettings'

function load() {
  try {
    return normalizeBestiarySettings(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'))
  } catch {
    return normalizeBestiarySettings()
  }
}

function unwrap(response) {
  if (response?.success) return response.data
  throw Object.assign(new Error(response?.error?.message || '魔物园取件操作失败'), {
    code: response?.error?.code || 'BESTIARY_OPERATION_FAILED',
    failureCode: response?.error?.failureCode || '',
    configurationIssueId: response?.error?.configurationIssueId || ''
  })
}

export const useBestiaryStore = defineStore('bestiary', () => {
  const interfaceStore = useInterfaceDetectionStore()
  const bagStore = useBagStore()
  const settings = ref(load())
  const state = ref({
    status: 'idle',
    mode: 'withdraw',
    withdrawnCount: 0,
    droppedCount: 0,
    emptySlotsCount: 0,
    remainingSlots: 0,
    reason: '',
    failureCode: '',
    configurationIssueId: ''
  })
  const running = computed(() => state.value.status === 'running')

  function runtime(overrides = {}) {
    const general = useSettingsStore()
    return {
      ...JSON.parse(JSON.stringify(settings.value)),
      templates: JSON.parse(JSON.stringify(interfaceStore.templates)),
      matchThreshold: interfaceStore.matchThreshold,
      inventory: JSON.parse(JSON.stringify(general.inventory || {})),
      excludedSlots: JSON.parse(JSON.stringify(bagStore.inventoryLayout?.excludedSlots || [])),
      emergencyStopShortcut: String(general.globalShortcuts?.end || '').trim(),
      timingMode: general.timingMode,
      operationDelayMs: general.operationDelayMs,
      fixedTiming: general.fixedTiming,
      ...overrides
    }
  }

  function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings.value))
  }

  function checkConfiguration(overrides = {}, { mode = 'withdraw' } = {}) {
    const general = useSettingsStore()
    return validateBestiaryConfiguration({
      settings: { ...settings.value, ...overrides },
      inventory: general.inventory,
      templates: interfaceStore.templates,
      mode
    })
  }

  async function sync(overrides = {}) {
    const requested = runtime(overrides)
    requested.enabled = useFeatureModulesStore().isEnabled('bag') && Boolean(requested.enabled)
    const result = unwrap(await electronApi.bestiary.updateRuntime(requested))
    state.value = { ...state.value, ...result }
    return state.value
  }

  async function setEnabled(value) {
    const enabled = Boolean(value)
    if (enabled) {
      const check = checkConfiguration({ enabled: true }, { mode: 'drop-all' })
      if (!check.ready) {
        throw Object.assign(new Error(check.reason), {
          failureCode: check.failureCode,
          configurationIssueId: check.configurationIssueId
        })
      }
    }
    await sync({ enabled })
    settings.value = normalizeBestiarySettings({ ...settings.value, enabled })
    persist()
  }

  async function setDetectionMode(mode) {
    if (running.value) {
      throw Object.assign(new Error('魔物园自动取件正在运行，请先停止任务后再切换界面识别方式'), {
        code: 'BESTIARY_RUNNING'
      })
    }
    const nextMode = mode === 'custom' ? 'custom' : 'default'
    const wasEnabled = Boolean(settings.value.enabled)
    const check = checkConfiguration({ detectionMode: nextMode }, { mode: 'drop-all' })
    if (wasEnabled && !check.ready) {
      settings.value = normalizeBestiarySettings({
        ...settings.value,
        enabled: false,
        detectionMode: nextMode
      })
      persist()
      await sync({ enabled: false, detectionMode: nextMode })
      return { disabledForConfiguration: true, reason: check.reason }
    }
    settings.value = normalizeBestiarySettings({ ...settings.value, detectionMode: nextMode })
    persist()
    if (settings.value.enabled) {
      await sync()
    }
    return { disabledForConfiguration: false, reason: '' }
  }

  async function setCustomClickPoint(point) {
    const normalized = normalizeBestiaryClickPoint(point)
    if (!normalized) throw new Error('执行坐标无效，请重新拾取')
    settings.value = normalizeBestiarySettings({
      ...settings.value,
      clickPointMode: 'custom',
      customClickPoint: normalized
    })
    persist()
    if (settings.value.enabled) await sync()
    return normalized
  }

  async function resetClickPointToDefault() {
    settings.value = normalizeBestiarySettings({
      ...settings.value,
      clickPointMode: 'default',
      customClickPoint: null
    })
    persist()
    if (settings.value.enabled) await sync()
  }

  async function resetOverlayPosition() {
    unwrap(await electronApi.bestiary.resetOverlayPosition())
  }

  async function start(options = {}) {
    const mode = normalizeBestiaryMode(typeof options === 'string' ? options : options?.mode)
    const check = checkConfiguration({}, { mode })
    if (!check.ready) {
      throw Object.assign(new Error(check.reason), {
        failureCode: check.failureCode,
        configurationIssueId: check.configurationIssueId
      })
    }
    await sync()
    state.value = { ...state.value, ...unwrap(await electronApi.bestiary.start({ mode })) }
    return state.value
  }

  async function stop() {
    state.value = { ...state.value, ...unwrap(await electronApi.bestiary.stop()) }
    return state.value
  }

  function listen() {
    return electronApi.bestiary.onEvent(event => {
      state.value = { ...state.value, ...event }
    })
  }

  async function initializeRuntime({ preserveEnabledOnFailure = false, restoreEnabled = true } = {}) {
    if (!restoreEnabled) settings.value.enabled = false
    try {
      await sync()
      return { success: true }
    } catch (error) {
      if (!preserveEnabledOnFailure) {
        settings.value = normalizeBestiarySettings({ ...settings.value, enabled: false })
        persist()
        try {
          await electronApi.bestiary.updateRuntime(runtime({ enabled: false }))
        } catch {}
      }
      return { success: false, error: error?.message || String(error) }
    }
  }

  return {
    settings,
    state,
    running,
    checkConfiguration,
    persist,
    sync,
    setEnabled,
    setDetectionMode,
    setCustomClickPoint,
    resetClickPointToDefault,
    resetOverlayPosition,
    start,
    stop,
    listen,
    initializeRuntime
  }
})
