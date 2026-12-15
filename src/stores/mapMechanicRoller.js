import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  MAP_MECHANIC_ROLLER_STORAGE_KEY,
  createDefaultMechanicRollerConfig,
  createDefaultMechanicRollerPresets,
  getActiveMechanicPreset,
  normalizeMechanicRollerConfig,
  normalizeMechanicPreset,
  validateMechanicRollerConfig
} from '../../shared/mapMechanicRoller.js'
import { serverStorage } from '../../shared/serverStorage.js'
import { currentServer } from '../utils/serverContext.js'

function loadStoredConfig(serverId = currentServer.id) {
  try {
    const raw = serverStorage.getItem(MAP_MECHANIC_ROLLER_STORAGE_KEY)
    if (!raw) return createDefaultMechanicRollerConfig(serverId)
    return normalizeMechanicRollerConfig(JSON.parse(raw), serverId)
  } catch {
    return createDefaultMechanicRollerConfig(serverId)
  }
}

export const useMapMechanicRollerStore = defineStore('mapMechanicRoller', () => {
  const config = ref(loadStoredConfig())
  const status = ref('idle') // idle | starting | running | stopping
  const workerReady = ref(false)
  const operations = ref(0)
  const maxOperations = ref(config.value.maxOperations)
  const lastStopCode = ref('')
  const lastStopReason = ref('')
  const lastError = ref('')
  const lastObservation = ref(null)
  const lastDecision = ref(null)
  const lastEventMessage = ref('')
  const probing = ref(false)

  const running = computed(() => status.value === 'running' || status.value === 'starting')
  const activePreset = computed(() => getActiveMechanicPreset(config.value))
  const validation = computed(() => validateMechanicRollerConfig(config.value))

  function persist() {
    try {
      const normalized = normalizeMechanicRollerConfig(config.value, currentServer.id)
      config.value = normalized
      serverStorage.setItem(MAP_MECHANIC_ROLLER_STORAGE_KEY, JSON.stringify(normalized))
    } catch (error) {
      console.error('保存玩法洗词配置失败:', error)
    }
  }

  function updateConfig(nextConfig) {
    config.value = normalizeMechanicRollerConfig(nextConfig, currentServer.id)
    maxOperations.value = config.value.maxOperations
    persist()
  }

  function selectPreset(presetId) {
    if (!config.value.presets.some(item => item.id === presetId)) return
    config.value.activePresetId = presetId
    persist()
  }

  function createPreset(name = '') {
    const trimmed = String(name || '').trim() || `自定义方案 ${config.value.presets.length + 1}`
    const created = normalizeMechanicPreset({
      id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      strategy: 'chaos',
      smartAugment: true,
      matchMode: 'any',
      minMatches: 1,
      targets: [
        {
          id: `rule-${Date.now().toString(36)}`,
          enabled: true,
          keyword: '',
          operator: 'none',
          value: 0
        }
      ],
      blacklist: []
    }, config.value.presets.length)
    config.value.presets.push(created)
    config.value.activePresetId = created.id
    persist()
    return created
  }

  function duplicatePreset(presetId) {
    const source = config.value.presets.find(item => item.id === presetId)
    if (!source) return null
    const copy = normalizeMechanicPreset({
      ...JSON.parse(JSON.stringify(source)),
      id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${source.name} 副本`
    }, config.value.presets.length)
    config.value.presets.push(copy)
    config.value.activePresetId = copy.id
    persist()
    return copy
  }

  function renamePreset(presetId, nextName) {
    const trimmed = String(nextName || '').trim().slice(0, 40)
    if (!trimmed) return false
    const target = config.value.presets.find(item => item.id === presetId)
    if (!target) return false
    target.name = trimmed
    persist()
    return true
  }

  function deletePreset(presetId) {
    if (config.value.presets.length <= 1) return false
    const idx = config.value.presets.findIndex(item => item.id === presetId)
    if (idx < 0) return false
    config.value.presets.splice(idx, 1)
    if (config.value.activePresetId === presetId) {
      config.value.activePresetId = config.value.presets[Math.max(0, idx - 1)].id
    }
    persist()
    return true
  }

  function resetToDefaultPresets() {
    const defaults = createDefaultMechanicRollerPresets(currentServer.id)
    config.value.presets = defaults
    config.value.activePresetId = defaults[0].id
    persist()
  }

  function addTargetRule(presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset) return
    preset.targets.push({
      id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      enabled: true,
      keyword: '',
      operator: 'none',
      value: 0
    })
    persist()
  }

  function removeTargetRule(ruleIndex, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || ruleIndex < 0 || ruleIndex >= preset.targets.length) return
    preset.targets.splice(ruleIndex, 1)
    persist()
  }

  function addBlacklistRule(presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset) return
    preset.blacklist.push({
      id: `ban-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      enabled: true,
      keyword: ''
    })
    persist()
  }

  function removeBlacklistRule(ruleIndex, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || ruleIndex < 0 || ruleIndex >= preset.blacklist.length) return
    preset.blacklist.splice(ruleIndex, 1)
    persist()
  }

  function applyStatus(payload = {}) {
    if (!payload || typeof payload !== 'object') return
    if (typeof payload.status === 'string') status.value = payload.status
    if (typeof payload.workerReady === 'boolean') workerReady.value = payload.workerReady
    if (Number.isFinite(Number(payload.operations))) operations.value = Number(payload.operations)
    if (Number.isFinite(Number(payload.maxOperations))) maxOperations.value = Number(payload.maxOperations)
    if (payload.lastStopCode !== undefined) lastStopCode.value = String(payload.lastStopCode || '')
    if (payload.lastStopReason !== undefined) lastStopReason.value = String(payload.lastStopReason || '')
    if (payload.lastError !== undefined) lastError.value = String(payload.lastError || '')
    if (payload.lastObservation !== undefined) lastObservation.value = payload.lastObservation
    if (payload.lastDecision !== undefined) lastDecision.value = payload.lastDecision
    if (payload.observation !== undefined) lastObservation.value = payload.observation
    if (payload.decision !== undefined) lastDecision.value = payload.decision
    if (typeof payload.message === 'string') lastEventMessage.value = payload.message
    if (payload.event === 'error' && payload.error) {
      lastError.value = String(payload.error)
    }
    if (payload.event === 'starting' || payload.event === 'started') {
      lastError.value = ''
      lastStopCode.value = ''
      lastStopReason.value = ''
    }
  }

  function applyProbeResult(result = {}) {
    if (result?.observation) lastObservation.value = result.observation
    if (result?.decision) lastDecision.value = result.decision
    if (result?.success === false && result?.error) {
      lastError.value = String(result.error)
    } else if (result?.success) {
      lastError.value = ''
    }
  }

  return {
    config,
    status,
    running,
    workerReady,
    operations,
    maxOperations,
    lastStopCode,
    lastStopReason,
    lastError,
    lastObservation,
    lastDecision,
    lastEventMessage,
    probing,
    activePreset,
    validation,
    persist,
    updateConfig,
    selectPreset,
    createPreset,
    duplicatePreset,
    renamePreset,
    deletePreset,
    resetToDefaultPresets,
    addTargetRule,
    removeTargetRule,
    addBlacklistRule,
    removeBlacklistRule,
    applyStatus,
    applyProbeResult
  }
})
