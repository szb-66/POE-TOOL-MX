import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  MAP_MECHANIC_ROLLER_STORAGE_KEY,
  createDefaultMechanicRollerConfig,
  createDefaultMechanicRollerPresets,
  getActiveMechanicPreset,
  normalizeMechanicRollerConfig,
  normalizeMechanicPreset,
  normalizeMechanicTargetGroup,
  validateMechanicRollerConfig
} from '../../shared/mapMechanicRoller.js'
import { serverStorage } from '../../shared/serverStorage.js'
import { effectiveGameLanguage } from '../utils/gameLanguageState.js'
import { mergeMissingBuiltinPresets } from '../utils/builtinCommunityPresets.js'

export const MAX_RECOGNITION_HISTORY = 10

function cloneSnapshot(value) {
  if (value === null || value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return value
  }
}

function buildObservationSignature(observation) {
  if (!observation || typeof observation !== 'object') return ''
  try {
    return JSON.stringify(observation)
  } catch {
    return ''
  }
}

function loadStoredConfig(language = effectiveGameLanguage.value) {
  try {
    const raw = serverStorage.getItem(MAP_MECHANIC_ROLLER_STORAGE_KEY)
    if (!raw) {
      return {
        config: createDefaultMechanicRollerConfig(language),
        fromStorage: false
      }
    }
    return {
      config: normalizeMechanicRollerConfig(JSON.parse(raw), language),
      fromStorage: true
    }
  } catch {
    return {
      config: createDefaultMechanicRollerConfig(language),
      fromStorage: false
    }
  }
}

export const useMapMechanicRollerStore = defineStore('mapMechanicRoller', () => {
  const initialLoaded = loadStoredConfig()
  const config = ref(initialLoaded.config)
  let usingUntouchedDefaults = !initialLoaded.fromStorage
  const status = ref('idle') // idle | starting | running | stopping
  const lastStatusSeq = ref(0)
  const workerReady = ref(false)
  const workerWarming = ref(false)
  const operations = ref(0)
  const maxOperations = ref(config.value.maxOperations)
  const rollsPerSecond = ref(0)
  const avgRoundMs = ref(0)
  const lastStopCode = ref('')
  const lastStopReason = ref('')
  const lastError = ref('')
  const lastObservation = ref(null)
  const lastDecision = ref(null)
  const recognitionHistory = ref([])
  const lastEventMessage = ref('')
  const probing = ref(false)
  let recognitionSeqCounter = 0

  const enabled = computed(() => Boolean(config.value.enabled))
  const running = computed(() => status.value === 'running' || status.value === 'starting')
  const activePreset = computed(() => getActiveMechanicPreset(config.value))
  const validation = computed(() => validateMechanicRollerConfig(config.value))

  watch(effectiveGameLanguage, nextLanguage => {
    if (!usingUntouchedDefaults) return
    const activeId = config.value.activePresetId
    const defaults = createDefaultMechanicRollerPresets(nextLanguage)
    config.value.presets = defaults
    config.value.activePresetId = defaults.some(item => item.id === activeId)
      ? activeId
      : defaults[0].id
  })

  function persist() {
    try {
      usingUntouchedDefaults = false
      const normalized = normalizeMechanicRollerConfig(config.value, effectiveGameLanguage.value)
      config.value = normalized
      serverStorage.setItem(MAP_MECHANIC_ROLLER_STORAGE_KEY, JSON.stringify(normalized))
    } catch (error) {
      console.error('保存玩法洗词配置失败:', error)
    }
  }

  function updateConfig(nextConfig) {
    usingUntouchedDefaults = false
    config.value = normalizeMechanicRollerConfig(nextConfig, effectiveGameLanguage.value)
    maxOperations.value = config.value.maxOperations
    persist()
  }

  function setEnabled(nextEnabled) {
    usingUntouchedDefaults = false
    config.value.enabled = Boolean(nextEnabled)
    persist()
    return config.value.enabled
  }

  function setWorkerWarming(nextWarming) {
    workerWarming.value = Boolean(nextWarming)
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
      applyRegalOnMatch: false,
      applyVaalOnMatch: false,
      autoTriggerOnMatch: false,
      targetGroups: [
        {
          id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: '组合 1',
          enabled: true,
          matchMode: 'all',
          minMatches: 1,
          rules: [
            {
              id: `rule-${Date.now().toString(36)}`,
              enabled: true,
              keyword: '',
              operator: 'none',
              value: 0
            }
          ]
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

  function resetToDefaultPresets(language = effectiveGameLanguage.value) {
    const defaults = createDefaultMechanicRollerPresets(language)
    config.value.presets = defaults
    config.value.activePresetId = defaults[0].id
    persist()
  }

  function importBuiltinPresets(language = effectiveGameLanguage.value) {
    const defaults = createDefaultMechanicRollerPresets(language)
    const merged = mergeMissingBuiltinPresets(config.value.presets, defaults)
    if (merged.addedCount > 0) {
      config.value.presets = merged.presets
      persist()
    }
    return merged
  }

  function addTargetGroup(presetId = config.value.activePresetId, name = '') {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset) return null
    if (!Array.isArray(preset.targetGroups)) preset.targetGroups = []
    const nextIndex = preset.targetGroups.length
    const group = normalizeMechanicTargetGroup({
      id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: String(name || '').trim() || `组合 ${nextIndex + 1}`,
      enabled: true,
      matchMode: 'all',
      minMatches: 1,
      rules: [
        {
          id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          enabled: true,
          keyword: '',
          operator: 'none',
          value: 0
        }
      ]
    }, nextIndex)
    preset.targetGroups.push(group)
    persist()
    return group
  }

  function duplicateTargetGroup(groupId, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || !Array.isArray(preset.targetGroups)) return null
    const idx = preset.targetGroups.findIndex(item => item.id === groupId)
    if (idx < 0) return null
    const source = preset.targetGroups[idx]
    const rawCopy = JSON.parse(JSON.stringify(source))
    const copy = normalizeMechanicTargetGroup({
      ...rawCopy,
      id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${source.name} 副本`,
      rules: (rawCopy.rules || []).map((rule, rIdx) => ({
        ...rule,
        id: `rule-${Date.now().toString(36)}-${rIdx}-${Math.random().toString(36).slice(2, 6)}`
      }))
    }, preset.targetGroups.length)
    preset.targetGroups.splice(idx + 1, 0, copy)
    persist()
    return copy
  }

  function removeTargetGroup(groupIndex, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || !Array.isArray(preset.targetGroups)) return false
    if (preset.targetGroups.length <= 1 || groupIndex < 0 || groupIndex >= preset.targetGroups.length) return false
    preset.targetGroups.splice(groupIndex, 1)
    persist()
    return true
  }

  function addRuleToGroup(groupId, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || !Array.isArray(preset.targetGroups)) return null
    const group = preset.targetGroups.find(item => item.id === groupId)
    if (!group) return null
    const rule = {
      id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      enabled: true,
      keyword: '',
      operator: 'none',
      value: 0
    }
    group.rules.push(rule)
    persist()
    return rule
  }

  function removeRuleFromGroup(groupId, ruleIndex, presetId = config.value.activePresetId) {
    const preset = config.value.presets.find(item => item.id === presetId)
    if (!preset || !Array.isArray(preset.targetGroups)) return false
    const group = preset.targetGroups.find(item => item.id === groupId)
    if (!group || ruleIndex < 0 || ruleIndex >= group.rules.length) return false
    group.rules.splice(ruleIndex, 1)
    persist()
    return true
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

  function recordRecognition({
    observation,
    decision = null,
    source = 'roll',
    timestamp = Date.now(),
    observationSeq = 0,
    requestId = ''
  } = {}) {
    if (!observation || typeof observation !== 'object') return false
    const normalizedSeq = Number.isInteger(Number(observationSeq)) && Number(observationSeq) > 0
      ? Number(observationSeq)
      : 0
    const normalizedReqId = String(requestId || '').trim()
    if (normalizedSeq > 0) {
      const existing = recognitionHistory.value.find(item => item.observationSeq === normalizedSeq)
      if (existing) {
        if (decision) existing.decision = cloneSnapshot(decision)
        return false
      }
    }
    if (normalizedReqId) {
      const existing = recognitionHistory.value.find(item => item.requestId === normalizedReqId)
      if (existing) {
        if (decision) existing.decision = cloneSnapshot(decision)
        return false
      }
    }
    recognitionSeqCounter += 1
    const entry = {
      id: `rec-${recognitionSeqCounter}-${timestamp}`,
      seq: recognitionSeqCounter,
      timestamp: Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now(),
      source: source === 'probe' ? 'probe' : 'roll',
      observationSeq: normalizedSeq,
      requestId: normalizedReqId,
      observation: cloneSnapshot(observation),
      decision: cloneSnapshot(decision)
    }
    recognitionHistory.value = [entry, ...recognitionHistory.value].slice(0, MAX_RECOGNITION_HISTORY)
    return true
  }

  function applyStatus(payload = {}) {
    if (!payload || typeof payload !== 'object') return false
    const incomingSeq = Number(payload.statusSeq)
    if (payload.statusSeq !== undefined && Number.isFinite(incomingSeq)) {
      if (incomingSeq < lastStatusSeq.value) return false
      lastStatusSeq.value = incomingSeq
    }
    if (typeof payload.status === 'string') status.value = payload.status
    if (typeof payload.workerReady === 'boolean') {
      workerReady.value = payload.workerReady
      if (payload.workerReady) workerWarming.value = false
    }
    if (typeof payload.workerWarming === 'boolean') {
      workerWarming.value = payload.workerWarming
    } else if (['ready', 'worker_exited', 'shutdown', 'error', 'started'].includes(payload.event)) {
      workerWarming.value = false
    } else if (payload.event === 'warming') {
      workerWarming.value = !workerReady.value
    }
    if (Number.isFinite(Number(payload.operations))) operations.value = Number(payload.operations)
    if (Number.isFinite(Number(payload.maxOperations))) maxOperations.value = Number(payload.maxOperations)
    if (payload.rollsPerSecond !== undefined && Number.isFinite(Number(payload.rollsPerSecond))) {
      rollsPerSecond.value = Number(payload.rollsPerSecond)
    } else if (payload.event === 'starting' || payload.event === 'started') {
      rollsPerSecond.value = 0
    }
    if (payload.avgRoundMs !== undefined && Number.isFinite(Number(payload.avgRoundMs))) {
      avgRoundMs.value = Number(payload.avgRoundMs)
    } else if (payload.event === 'starting' || payload.event === 'started') {
      avgRoundMs.value = 0
    }
    if (payload.lastStopCode !== undefined) lastStopCode.value = String(payload.lastStopCode || '')
    if (payload.lastStopReason !== undefined) lastStopReason.value = String(payload.lastStopReason || '')
    if (payload.lastError !== undefined) lastError.value = String(payload.lastError || '')
    if (payload.lastObservation !== undefined) lastObservation.value = payload.lastObservation
    if (payload.lastDecision !== undefined) lastDecision.value = payload.lastDecision
    if (payload.observation !== undefined) lastObservation.value = payload.observation
    if (payload.decision !== undefined) lastDecision.value = payload.decision

    const incomingObs = payload.observation ?? payload.lastObservation ?? null
    const incomingDec = payload.decision ?? payload.lastDecision ?? null
    const incomingObsSeq = Number(payload.observationSeq)
    const hasObsSeq = Number.isInteger(incomingObsSeq) && incomingObsSeq > 0
    const eventName = String(payload.event || '')
    if (incomingObs && typeof incomingObs === 'object') {
      if (hasObsSeq) {
        recordRecognition({
          observation: incomingObs,
          decision: incomingDec,
          source: eventName === 'probe_result' ? 'probe' : 'roll',
          observationSeq: incomingObsSeq,
          requestId: payload.requestId
        })
      } else if (eventName === 'progress' || eventName === 'probe_result') {
        recordRecognition({
          observation: incomingObs,
          decision: incomingDec,
          source: eventName === 'probe_result' ? 'probe' : 'roll',
          requestId: payload.requestId
        })
      } else if (eventName === 'stopped') {
        const latest = recognitionHistory.value[0]
        const latestSig = buildObservationSignature(latest?.observation)
        const nextSig = buildObservationSignature(incomingObs)
        if (!latest || (nextSig && nextSig !== latestSig)) {
          recordRecognition({
            observation: incomingObs,
            decision: incomingDec,
            source: 'roll'
          })
        } else if (incomingDec) {
          latest.decision = cloneSnapshot(incomingDec)
        }
      } else if (payload.observation && !['clicked', 'triggered', 'ready', 'warming', 'started', 'starting', 'shutdown', 'worker_exited'].includes(eventName)) {
        recordRecognition({
          observation: incomingObs,
          decision: incomingDec,
          source: 'roll'
        })
      } else if (!eventName && recognitionHistory.value.length === 0) {
        recordRecognition({
          observation: incomingObs,
          decision: incomingDec,
          source: 'roll'
        })
      }
    }

    if (typeof payload.message === 'string') lastEventMessage.value = payload.message
    if (payload.event === 'error' && payload.error) {
      lastError.value = String(payload.error)
    }
    if (payload.event === 'starting' || payload.event === 'started') {
      lastError.value = ''
      lastStopCode.value = ''
      lastStopReason.value = ''
    }
    return true
  }

  function applyProbeResult(result = {}) {
    if (result?.observation) lastObservation.value = result.observation
    if (result?.decision) lastDecision.value = result.decision
    if (result?.observation) {
      recordRecognition({
        observation: result.observation,
        decision: result.decision || null,
        source: 'probe',
        observationSeq: result.observationSeq,
        requestId: result.requestId
      })
    }
    if (result?.success === false && result?.error) {
      lastError.value = String(result.error)
    } else if (result?.success) {
      lastError.value = ''
    }
  }

  return {
    config,
    enabled,
    status,
    lastStatusSeq,
    running,
    workerReady,
    workerWarming,
    operations,
    maxOperations,
    rollsPerSecond,
    avgRoundMs,
    lastStopCode,
    lastStopReason,
    lastError,
    lastObservation,
    lastDecision,
    recognitionHistory,
    lastEventMessage,
    probing,
    activePreset,
    validation,
    persist,
    updateConfig,
    setEnabled,
    setWorkerWarming,
    selectPreset,
    createPreset,
    duplicatePreset,
    renamePreset,
    deletePreset,
    resetToDefaultPresets,
    importBuiltinPresets,
    addTargetGroup,
    duplicateTargetGroup,
    removeTargetGroup,
    addRuleToGroup,
    removeRuleFromGroup,
    addBlacklistRule,
    removeBlacklistRule,
    applyStatus,
    applyProbeResult
  }
})
