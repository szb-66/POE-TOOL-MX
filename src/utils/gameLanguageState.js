/**
 * 前端全局响应式的当前游戏实际生效语言状态。
 *
 * 自动订阅国际服受管汉化状态（electronApi.localization.status / onState），
 * 当用户在「游戏汉化」页面切换简体、切换繁体或恢复原版时，无需重启即可实时联动。
 */

import { computed, onMounted, ref } from 'vue'
import { electronApi } from '../api/electron.js'
import { currentServer } from './serverContext.js'
import {
  gameLanguageLabel,
  resolveEffectiveGameLanguage
} from '../../shared/gameLanguage.js'

const serverIdRef = ref(globalThis.window?.electronAPI?.serverContext?.id || currentServer.id || 'cn')
const localizationStatusRef = ref(null)
const explicitLanguageRef = ref('')
const observedLanguageRef = ref('')
const initializedRef = ref(false)
let unsubscribeLocalization = null
let refreshPromise = null

export const effectiveGameLanguage = computed(() => resolveEffectiveGameLanguage({
  serverId: serverIdRef.value,
  localizationStatus: localizationStatusRef.value,
  explicitLanguage: explicitLanguageRef.value,
  observedLanguage: observedLanguageRef.value
}))

export const effectiveGameLanguageLabel = computed(() => gameLanguageLabel(effectiveGameLanguage.value))

export function getCurrentLocalizationStatus() {
  return serverIdRef.value === 'international' ? localizationStatusRef.value : null
}

export function applyLocalizationStatusSnapshot(nextStatus) {
  if (serverIdRef.value !== 'international') {
    localizationStatusRef.value = null
    initializedRef.value = true
    return 'zh-CN'
  }
  if (nextStatus && typeof nextStatus === 'object') {
    localizationStatusRef.value = nextStatus.data && typeof nextStatus.data === 'object'
      ? nextStatus.data
      : nextStatus
  } else {
    localizationStatusRef.value = null
  }
  initializedRef.value = true
  return effectiveGameLanguage.value
}

export function setGameLanguageContext({ serverId, localizationStatus, explicitLanguage, observedLanguage } = {}) {
  if (typeof serverId === 'string' && serverId.trim()) {
    serverIdRef.value = serverId.trim()
    if (serverIdRef.value !== 'international') {
      localizationStatusRef.value = null
      explicitLanguageRef.value = ''
      observedLanguageRef.value = ''
    }
  }
  if (explicitLanguage !== undefined) {
    explicitLanguageRef.value = serverIdRef.value === 'international' ? String(explicitLanguage || '').trim() : ''
  }
  if (observedLanguage !== undefined) {
    observedLanguageRef.value = serverIdRef.value === 'international' ? String(observedLanguage || '').trim() : ''
  }
  if (localizationStatus !== undefined) {
    applyLocalizationStatusSnapshot(localizationStatus)
  }
  return effectiveGameLanguage.value
}

export async function refreshGameLanguageStatus({ api = electronApi.localization } = {}) {
  const activeServerId = globalThis.window?.electronAPI?.serverContext?.id || serverIdRef.value || currentServer.id
  serverIdRef.value = activeServerId
  if (activeServerId !== 'international') {
    localizationStatusRef.value = null
    initializedRef.value = true
    return effectiveGameLanguage.value
  }
  if (!api?.status) {
    initializedRef.value = true
    return effectiveGameLanguage.value
  }
  if (refreshPromise) return refreshPromise
  refreshPromise = Promise.resolve()
    .then(() => api.status())
    .then(response => {
      if (response?.success && response.data) {
        applyLocalizationStatusSnapshot(response.data)
      } else if (response && typeof response === 'object' && ('mode' in response || 'mappingState' in response || 'scan' in response)) {
        applyLocalizationStatusSnapshot(response)
      } else {
        initializedRef.value = true
      }
      return effectiveGameLanguage.value
    })
    .catch(() => {
      initializedRef.value = true
      return effectiveGameLanguage.value
    })
    .finally(() => {
      refreshPromise = null
    })
  return refreshPromise
}

export function ensureGameLanguageSubscription({ api = electronApi.localization } = {}) {
  const activeServerId = globalThis.window?.electronAPI?.serverContext?.id || serverIdRef.value || currentServer.id
  serverIdRef.value = activeServerId
  if (activeServerId !== 'international') {
    initializedRef.value = true
    return
  }
  if (!unsubscribeLocalization && typeof api?.onState === 'function') {
    unsubscribeLocalization = api.onState(nextState => {
      applyLocalizationStatusSnapshot(nextState)
    }) || null
  }
  if (!initializedRef.value) {
    void refreshGameLanguageStatus({ api })
  }
}

export function disposeGameLanguageSubscription() {
  unsubscribeLocalization?.()
  unsubscribeLocalization = null
}

export function useGameLanguage() {
  onMounted(() => {
    ensureGameLanguageSubscription()
  })
  return {
    serverId: computed(() => serverIdRef.value),
    localizationStatus: localizationStatusRef,
    effectiveGameLanguage,
    effectiveGameLanguageLabel,
    initialized: initializedRef,
    refreshGameLanguageStatus
  }
}
