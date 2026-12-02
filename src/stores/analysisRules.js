import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../api/electron.js'

function initialStatus() {
  return {
    source: 'builtin',
    releaseId: '',
    ruleSeq: 0,
    gameVersion: '',
    minAppVersion: '',
    notes: '',
    publishedAt: '',
    builtinReleaseId: '',
    builtinRuleSeq: 0,
    status: 'idle',
    lastCheckedAt: '',
    lastError: '',
    fallbackReason: ''
  }
}

function unwrapStatusResult(result) {
  if (!result || typeof result !== 'object') return null
  if ('success' in result) {
    if (result.success === false) {
      throw new Error(result.error?.message || result.error || '物品分析规则操作失败')
    }
    if (result.data && typeof result.data === 'object') return result.data
    if (result.status && typeof result.status === 'object') return result.status
    return null
  }
  return result
}

export const useAnalysisRulesStore = defineStore('analysisRules', () => {
  const status = ref(initialStatus())
  const loading = ref(false)
  const checking = ref(false)
  const resetting = ref(false)
  const initialized = ref(false)
  let removeStatusListener = null

  const available = computed(() => typeof electronApi.analysisRules?.getStatus === 'function')
  const isCloud = computed(() => status.value.source === 'cloud')
  const isFallback = computed(() => Boolean(status.value.fallbackReason) || status.value.status === 'fallback')
  const busy = computed(() => (
    checking.value
    || resetting.value
    || status.value.status === 'checking'
    || status.value.status === 'downloading'
  ))

  function applyStatus(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return status.value
    status.value = {
      ...initialStatus(),
      ...status.value,
      ...snapshot
    }
    return status.value
  }

  function subscribe() {
    if (removeStatusListener) return dispose
    const register = electronApi.analysisRules?.onStatusChanged
    if (typeof register === 'function') {
      const unsubscribe = register((snapshot) => {
        applyStatus(snapshot)
      })
      if (typeof unsubscribe === 'function') {
        removeStatusListener = unsubscribe
      }
    }
    return dispose
  }

  function dispose() {
    if (typeof removeStatusListener === 'function') {
      try {
        removeStatusListener()
      } catch (error) {
        console.warn('[analysisRules] Failed to unsubscribe status listener:', error)
      }
    }
    removeStatusListener = null
    initialized.value = false
  }

  async function loadStatus() {
    subscribe()
    const getter = electronApi.analysisRules?.getStatus
    if (typeof getter !== 'function') {
      initialized.value = true
      return status.value
    }
    loading.value = true
    try {
      const next = unwrapStatusResult(await getter())
      if (next) applyStatus(next)
      initialized.value = true
      return status.value
    } catch (error) {
      applyStatus({
        lastError: error?.message || '读取规则状态失败'
      })
      return status.value
    } finally {
      loading.value = false
    }
  }

  async function checkUpdate() {
    subscribe()
    const checker = electronApi.analysisRules?.checkUpdate
    if (typeof checker !== 'function') {
      return status.value
    }
    if (checking.value) return status.value
    checking.value = true
    try {
      const next = unwrapStatusResult(await checker())
      if (next) applyStatus(next)
      initialized.value = true
      return status.value
    } catch (error) {
      applyStatus({
        status: 'error',
        lastError: error?.message || '检查规则更新失败'
      })
      throw error
    } finally {
      checking.value = false
    }
  }

  async function resetToBuiltin(options = undefined) {
    subscribe()
    const resetter = electronApi.analysisRules?.resetBuiltin
    if (typeof resetter !== 'function') {
      return status.value
    }
    if (resetting.value) return status.value
    resetting.value = true
    try {
      const next = unwrapStatusResult(options ? await resetter(options) : await resetter())
      if (next) applyStatus(next)
      initialized.value = true
      return status.value
    } catch (error) {
      applyStatus({
        status: 'error',
        lastError: error?.message || '切回内置规则失败'
      })
      throw error
    } finally {
      resetting.value = false
    }
  }

  return {
    status,
    loading,
    checking,
    resetting,
    initialized,
    available,
    isCloud,
    isFallback,
    busy,
    applyStatus,
    subscribe,
    dispose,
    loadStatus,
    checkUpdate,
    resetToBuiltin
  }
})
