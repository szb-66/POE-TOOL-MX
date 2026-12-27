import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  createDefaultBagSettings,
  normalizeBagBlacklist,
  normalizeBagSettings,
  normalizeBagSpeedMode,
  normalizeInventoryLayout
} from '../../shared/bagConfig.js'
import { useInterfaceDetectionStore } from './interfaceDetection.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from '@/utils/diagnostics.js'

const ALLFLAME_LEGACY_MIGRATION_KEY = 'allflameReceiverLegacyMigrated:v1'

const emptyStats = () => ({
  scannedSlots: 0,
  stashedSlots: 0,
  skippedOccupiedSlots: 0,
  blacklistedSlots: 0,
  emptySlots: 0,
  unreadableSlots: 0,
  progress: 0
})

export const useBagStore = defineStore('bag', () => {
  const defaults = createDefaultBagSettings()
  const interfaceDetectionStore = useInterfaceDetectionStore()
  const moduleEnabled = ref(defaults.moduleEnabled)
  const allflameReceiverEnabled = ref(defaults.allflameReceiverEnabled)
  const forceUniqueStash = ref(defaults.forceUniqueStash)
  const visualOccupancyEnabled = ref(defaults.visualOccupancyEnabled)
  const speedMode = ref(defaults.speedMode)
  const speedProfile = ref(null)
  const templates = computed(() => interfaceDetectionStore.templates)
  const matchThreshold = computed(() => interfaceDetectionStore.matchThreshold)
  const blacklist = ref(defaults.blacklist)
  const inventoryLayout = ref(defaults.inventoryLayout)
  const isDetecting = ref(false)
  const isReloading = ref(false)
  const isMatched = ref(false)
  const isGameForeground = ref(null)
  const isInventoryMatched = ref(false)
  const isStashMatched = ref(false)
  const isAllflameReceiverMatched = ref(false)
  const isStashing = ref(false)
  const stashProgress = ref(0)
  const stashStats = ref(emptyStats())
  const lastStopReason = ref('')
  const lastFailure = ref({ failureCode: '', configurationIssueId: '' })

  function saveSettings() {
    try {
      localStorage.setItem('bagSettings', JSON.stringify({
        moduleEnabled: moduleEnabled.value,
        allflameReceiverEnabled: allflameReceiverEnabled.value,
        forceUniqueStash: forceUniqueStash.value,
        visualOccupancyEnabled: visualOccupancyEnabled.value,
        speedMode: speedMode.value,
        blacklist: blacklist.value,
        inventoryLayout: inventoryLayout.value
      }))
    } catch (error) {
      console.error('保存背包设置失败:', error)
    }
  }

  function applySettings(raw) {
    const normalized = normalizeBagSettings(raw)
    moduleEnabled.value = normalized.moduleEnabled
    allflameReceiverEnabled.value = normalized.allflameReceiverEnabled
    forceUniqueStash.value = normalized.forceUniqueStash
    visualOccupancyEnabled.value = normalized.visualOccupancyEnabled
    speedMode.value = normalized.speedMode
    blacklist.value = normalized.blacklist
    inventoryLayout.value = normalized.inventoryLayout
  }

  function loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem('bagSettings') || '{}')
      applySettings(raw)
      // 永火接收舱已迁入过期赛季统一管理：首次升级默认关闭开关，保留已有模板配置。
      if (!localStorage.getItem(ALLFLAME_LEGACY_MIGRATION_KEY)) {
        if (allflameReceiverEnabled.value) {
          allflameReceiverEnabled.value = false
        }
        localStorage.setItem(ALLFLAME_LEGACY_MIGRATION_KEY, '1')
      }
    } catch (error) {
      applySettings({})
      console.error('加载背包设置失败:', error)
    }
  }

  function setModuleEnabled(enabled) { moduleEnabled.value = Boolean(enabled); saveSettings() }
  function setAllflameReceiverEnabled(enabled) { allflameReceiverEnabled.value = Boolean(enabled); saveSettings() }
  function setForceUniqueStash(enabled) { forceUniqueStash.value = Boolean(enabled); saveSettings() }
  function setVisualOccupancyEnabled(enabled) { visualOccupancyEnabled.value = Boolean(enabled); saveSettings() }
  function setSpeedMode(mode) { speedMode.value = normalizeBagSpeedMode(mode); saveSettings() }
  function setSpeedProfile(profile) { speedProfile.value = profile && typeof profile === 'object' ? { ...profile } : null }
  function clearCaptureMetadata(type) { interfaceDetectionStore.clearCaptureMetadata(type) }
  function setTemplateRegion(type, region) {
    interfaceDetectionStore.setTemplateRegion(type, region)
  }
  function applyTemplateCapture(type, result) {
    interfaceDetectionStore.applyTemplateCapture(type, result)
  }
  function setMatchThreshold(value) { interfaceDetectionStore.setMatchThreshold(value) }
  function setBlacklist(rules) { blacklist.value = normalizeBagBlacklist(rules); saveSettings() }
  function setInventoryLayout(layout) {
    inventoryLayout.value = normalizeInventoryLayout({ ...inventoryLayout.value, ...layout })
    saveSettings()
  }
  function setDetectionStatus(status) { isDetecting.value = Boolean(status) }
  function setMatchedStatus(status, detail = {}) {
    isMatched.value = Boolean(status)
    isReloading.value = Boolean(detail.reloading)
    isGameForeground.value = typeof detail.foreground === 'boolean' ? detail.foreground : null
    isInventoryMatched.value = Boolean(detail.inventoryReady)
    isStashMatched.value = Boolean(detail.stashReady ?? detail.ready)
    isAllflameReceiverMatched.value = Boolean(detail.allflameReceiverReady)
  }
  function setStashingStatus(status, payload = {}) {
    isStashing.value = Boolean(status)
    if (typeof payload === 'number') stashProgress.value = payload
    else {
      stashStats.value = {
        scannedSlots: Number(payload.scannedSlots ?? stashStats.value.scannedSlots),
        stashedSlots: Number(payload.stashedSlots ?? stashStats.value.stashedSlots),
        skippedOccupiedSlots: Number(payload.skippedOccupiedSlots ?? stashStats.value.skippedOccupiedSlots),
        blacklistedSlots: Number(payload.blacklistedSlots ?? stashStats.value.blacklistedSlots),
        emptySlots: Number(payload.emptySlots ?? stashStats.value.emptySlots),
        unreadableSlots: Number(payload.unreadableSlots ?? stashStats.value.unreadableSlots),
        progress: Number(payload.progress ?? stashStats.value.progress)
      }
      stashProgress.value = Number(payload.progress ?? stashProgress.value)
    }
  }
  function setStopReason(reason = '', failure = {}, options = {}) {
    lastStopReason.value = String(reason)
    const hasExitCode = failure?.exitCode !== null && failure?.exitCode !== undefined && failure?.exitCode !== ''
    const exitCode = hasExitCode ? Number(failure.exitCode) : Number.NaN
    const errorCode = String(failure?.errorCode || failure?.code || failure?.failureCode || '').trim()
    const metadataEntries = {}
    if (Number.isFinite(exitCode)) metadataEntries.exitCode = exitCode
    if (errorCode) metadataEntries.errorCode = errorCode
    const metadata = Object.keys(metadataEntries).length > 0 ? metadataEntries : null
    lastFailure.value = {
      failureCode: String(failure?.failureCode || failure?.code || ''),
      configurationIssueId: String(failure?.configurationIssueId || ''),
      configurationIssues: Array.isArray(failure?.configurationIssues) ? failure.configurationIssues : []
    }
    if (['', 'user-stopped', 'process-ended'].includes(lastStopReason.value)) {
      lastFailure.value = { failureCode: '', configurationIssueId: '', configurationIssues: [] }
      if (options.reportDiagnostic !== false) {
        void reportDiagnosticRecovery('bag', options.operation || 'script_runtime')
      }
    } else if (options.reportDiagnostic !== false) {
      const operation = options.operation || 'script_runtime'
      const fallbackReason = options.fallbackReason || (operation === 'script_start' ? 'process_start_failed' : 'process_exit')
      const diagnosticError = {
        code: failure?.code || failure?.errorCode || failure?.failureCode || '',
        errorCode: failure?.errorCode || '',
        failureCode: failure?.failureCode || '',
        message: String(failure?.error || failure?.message || lastStopReason.value || '')
      }
      void reportDiagnosticFailure('bag', operation, diagnosticError, fallbackReason, metadata)
    }
  }
  function resetRunStats() {
    stashProgress.value = 0
    stashStats.value = emptyStats()
    lastStopReason.value = ''
    lastFailure.value = { failureCode: '', configurationIssueId: '' }
  }
  function resetStates() {
    isDetecting.value = false
    isReloading.value = false
    isMatched.value = false
    isGameForeground.value = null
    isInventoryMatched.value = false
    isStashMatched.value = false
    isAllflameReceiverMatched.value = false
    isStashing.value = false
    resetRunStats()
  }
  function resetSettings() { applySettings(defaults); resetStates(); saveSettings() }

  loadSettings()

  return {
    moduleEnabled, allflameReceiverEnabled, forceUniqueStash, visualOccupancyEnabled, speedMode, speedProfile, templates, matchThreshold, blacklist, inventoryLayout,
    isDetecting, isReloading, isMatched, isGameForeground, isInventoryMatched, isStashMatched, isAllflameReceiverMatched, isStashing, stashProgress, stashStats, lastStopReason, lastFailure,
    setModuleEnabled, setAllflameReceiverEnabled, setForceUniqueStash, setVisualOccupancyEnabled, setSpeedMode, setSpeedProfile,
    setTemplateRegion, applyTemplateCapture, clearCaptureMetadata, setMatchThreshold, setBlacklist, setInventoryLayout,
    setDetectionStatus, setMatchedStatus, setStashingStatus, setStopReason,
    resetRunStats, resetStates, saveSettings, loadSettings, resetSettings
  }
})
