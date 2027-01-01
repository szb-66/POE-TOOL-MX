import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '@/api/electron.js'
import { currentServer } from '@/utils/serverContext.js'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import { createConfigurationCheck, createConfigurationIssue } from '@/domains/configurationGuide/configurationIssues.js'
import { useFeatureModulesStore } from './featureModules.js'
import { usePoeAccountStore } from './poeAccount.js'

const initial = () => ({
  settings: {
    enabled: false,
    paused: false,
    lootInitialized: true,
    enhancements: { loot: true },
    overlay: { enabled: false, x: null, y: null },
    valuation: {
      league: '',
      displayUnit: 'divine',
      minUnitChaos: 0,
      defaultMapCostChaos: 0,
      manualChaosPerDivine: 0,
      overrides: {},
      excludedKeys: []
    },
    sessionStartedAt: null
  },
  activeRun: null,
  foreground: false,
  priceStatus: {
    serverId: currentServer.id,
    provider: currentServer.id === 'international' ? 'poe.ninja' : 'cn-price-db',
    available: true,
    reason: '',
    league: '',
    updatedAt: null,
    chaosPerDivine: 0,
    itemCount: 0,
    warnings: [],
    refreshing: false,
    lastError: ''
  },
  summary: {
    chaosPerDivine: 0,
    todayCount: 0,
    todayLoot: 0,
    averageDurationMs: 0,
    activeRunSummary: null,
    recentRunSummary: null,
    windows: {}
  },
  errors: []
})

const unwrap = (result) => {
  if (result?.success === false) throw new Error(result.error?.message || result.error || '地图跟踪操作失败')
  return result?.data ?? result
}

export const useMapTrackerStore = defineStore('mapTracker', () => {
  const snapshot = shallowRef(initial())
  const history = shallowRef({ items: [], total: 0, page: 1, pageSize: 25, errors: [], summary: null })
  const clientStatus = ref({ enabled: false, state: 'stopped', logPath: '', error: '' })
  const leagues = ref([])
  const busy = ref(false)
  const refreshingPrices = ref(false)
  const error = ref('')

  let unsubscribe = null
  let unsubscribeClient = null
  let pendingSnapshot = null
  let pendingNeedsWindowsRecovery = false
  let snapshotRafId = null
  let staleWindowsRecoveryPromise = null

  const hasNonEmptyWindows = (windows) => Boolean(windows && typeof windows === 'object' && Object.keys(windows).length > 0)

  const isInternational = computed(() => currentServer.id === 'international')
  const activeRun = computed(() => snapshot.value.activeRun)
  const enabled = computed(() => snapshot.value.settings?.enabled === true)
  const lootTrackingEnabled = computed(() => enabled.value)
  const stashCollectionActive = computed(() => enabled.value)
  const valuation = computed(() => snapshot.value.settings?.valuation || initial().settings.valuation)
  const priceStatus = computed(() => snapshot.value.priceStatus || initial().priceStatus)
  const displayUnit = computed(() => valuation.value.displayUnit === 'chaos' ? 'chaos' : 'divine')
  const chaosPerDivine = computed(() =>
    Number(snapshot.value.summary?.chaosPerDivine || priceStatus.value.chaosPerDivine || 0)
  )

  function cancelPendingSnapshot() {
    pendingSnapshot = null
    pendingNeedsWindowsRecovery = false
    if (snapshotRafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(snapshotRafId)
    }
    snapshotRafId = null
  }

  function recoverMissingWindows() {
    if (staleWindowsRecoveryPromise || typeof electronApi?.mapTracker?.getStatus !== 'function') return
    const pending = refresh()
      .catch(() => {})
      .finally(() => {
        if (staleWindowsRecoveryPromise === pending) staleWindowsRecoveryPromise = null
      })
    staleWindowsRecoveryPromise = pending
  }

  function apply(value, { allowRecovery = true } = {}) {
    if (!value) return
    const queuedNeedsRecovery = allowRecovery && pendingNeedsWindowsRecovery
    cancelPendingSnapshot()
    let nextValue = value
    let triggerRecovery = queuedNeedsRecovery
    const prevSummary = snapshot.value?.summary
    const nextSummary = value.summary
    const prevHasWindows = hasNonEmptyWindows(prevSummary?.windows)
    const nextHasWindows = hasNonEmptyWindows(nextSummary?.windows)
    const prevVersion = Number(prevSummary?.summaryVersion) || 0
    const nextVersion = Number(nextSummary?.summaryVersion) || 0
    const sameVersion = nextVersion > 0 && nextVersion === prevVersion

    if (nextSummary) {
      if (nextSummary.windowsUnchanged === true && !nextHasWindows) {
        const { windowsUnchanged: _ignored, ...restSummary } = nextSummary
        if (prevHasWindows && sameVersion) {
          nextValue = {
            ...value,
            summary: {
              ...restSummary,
              windows: prevSummary.windows
            }
          }
        } else {
          // 版本失配或本地无有效 windows：不得将旧数据/空对象标记为新版本号，保留旧版本号并触发防重入全量自愈
          nextValue = {
            ...value,
            summary: {
              ...restSummary,
              summaryVersion: prevVersion,
              windows: prevHasWindows ? prevSummary.windows : {}
            }
          }
          triggerRecovery = true
        }
      } else if (sameVersion && prevHasWindows) {
        const { windowsUnchanged: _ignored, ...restSummary } = nextSummary
        nextValue = {
          ...value,
          summary: {
            ...restSummary,
            windows: prevSummary.windows
          }
        }
      } else if (nextSummary.windowsUnchanged === true) {
        const { windowsUnchanged: _ignored, ...restSummary } = nextSummary
        nextValue = {
          ...value,
          summary: restSummary
        }
      }
    }

    snapshot.value = nextValue
    if (
      nextValue.initializationState === 'ready'
      && (!Array.isArray(nextValue.errors) || nextValue.errors.length === 0)
      && (error.value === '地图跟踪初始化失败' || error.value === '日志初始化失败')
    ) {
      error.value = ''
    }
    if (triggerRecovery && allowRecovery) {
      recoverMissingWindows()
    }
  }

  function mergePendingSnapshot(previous, incoming) {
    if (!previous) return { next: incoming, needsRecovery: false }
    const incomingSummary = incoming.summary
    const prevSummary = previous.summary
    const incomingMissingWindows = Boolean(
      incomingSummary?.windowsUnchanged === true && !hasNonEmptyWindows(incomingSummary?.windows)
    )
    if (incomingMissingWindows && hasNonEmptyWindows(prevSummary?.windows)) {
      const prevVersion = Number(prevSummary?.summaryVersion) || 0
      const incomingVersion = Number(incomingSummary?.summaryVersion) || 0
      const { windowsUnchanged: _ignored, ...restSummary } = incomingSummary
      if (incomingVersion > 0 && incomingVersion === prevVersion) {
        return {
          next: {
            ...incoming,
            summary: {
              ...restSummary,
              windows: prevSummary.windows
            }
          },
          needsRecovery: false
        }
      }
      // 跨版本缺失 windows：保留已到位的上一版 windows 与版本号，并标记在落盘后触发一次全量自愈
      return {
        next: {
          ...incoming,
          summary: {
            ...restSummary,
            summaryVersion: prevVersion,
            windows: prevSummary.windows
          }
        },
        needsRecovery: true
      }
    }
    return { next: incoming, needsRecovery: false }
  }

  function enqueueIncomingSnapshot(value) {
    if (!value) return
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      apply(value)
      return
    }
    const merged = mergePendingSnapshot(pendingSnapshot, value)
    pendingSnapshot = merged.next
    if (merged.needsRecovery) {
      pendingNeedsWindowsRecovery = true
    } else if (hasNonEmptyWindows(merged.next?.summary?.windows)) {
      pendingNeedsWindowsRecovery = false
    }
    if (snapshotRafId !== null) return
    snapshotRafId = globalThis.requestAnimationFrame(() => {
      snapshotRafId = null
      const latest = pendingSnapshot
      const needsRecovery = pendingNeedsWindowsRecovery
      pendingSnapshot = null
      pendingNeedsWindowsRecovery = false
      if (latest) {
        pendingNeedsWindowsRecovery = needsRecovery
        apply(latest)
      }
    })
  }

  async function refresh(options = undefined) {
    try {
      apply(unwrap(await electronApi.mapTracker.getStatus(options)), { allowRecovery: false })
      error.value = ''
    } catch (reason) {
      error.value = reason.message
    }
    return snapshot.value
  }

  async function refreshClient() {
    clientStatus.value = unwrap(await electronApi.clientEvents.getStatus())
    return clientStatus.value
  }

  function listen() {
    unsubscribe?.()
    unsubscribeClient?.()
    cancelPendingSnapshot()
    unsubscribe = electronApi.mapTracker.onSnapshot(enqueueIncomingSnapshot)
    unsubscribeClient = electronApi.clientEvents.onSnapshot((value) => { clientStatus.value = value })
    return () => {
      cancelPendingSnapshot()
      unsubscribe?.()
      unsubscribeClient?.()
      unsubscribe = null
      unsubscribeClient = null
    }
  }

  async function syncDefaultLeague() {
    const currentLeague = valuation.value.league
    if (currentLeague) return
    try {
      const accountStore = usePoeAccountStore()
      const accountLeague = String(accountStore.settings?.league || '').trim()
      if (accountLeague) {
        await commitSettings({ valuation: { league: accountLeague } }, { silentError: true })
      }
    } catch { /* ignore account store fallback */ }
  }

  async function initialize() {
    listen()
    await Promise.all([refresh(), refreshClient()])
    await syncDefaultLeague()
    return snapshot.value
  }

  function clientCheck() {
    const ready = clientStatus.value.enabled
      && clientStatus.value.logPath
      && ['started', 'resyncing'].includes(clientStatus.value.state)
    return createConfigurationCheck(ready ? [] : [
      createConfigurationIssue({
        id: 'map-tracker.client-log',
        moduleId: 'map-tracker',
        actionId: 'enable',
        kind: 'selection',
        title: 'Client.txt 日志监听',
        message: clientStatus.value.error || '请自动检测或选择 Client.txt，并启用监听',
        editorId: 'map-tracker.client-log'
      })
    ])
  }

  async function commitSettings(patch, { silentError = false } = {}) {
    busy.value = true
    try {
      apply(unwrap(await electronApi.mapTracker.updateSettings(patch)))
      error.value = ''
      return snapshot.value
    } catch (reason) {
      if (!silentError) error.value = reason.message
      throw reason
    } finally {
      busy.value = false
    }
  }

  async function setEnabled(value, { configurationGuideBypass = false } = {}) {
    if (value && !useFeatureModulesStore().isEnabled('map-tracker')) {
      throw new Error('地图追踪功能尚未添加')
    }
    if (value && !configurationGuideBypass) {
      busy.value = true
      try {
        await refreshClient()
        if (!clientCheck().ok) {
          try {
            if (typeof electronApi.clientEvents.detectLogPath === 'function') {
              unwrap(await electronApi.clientEvents.detectLogPath({ enable: true }))
            } else {
              unwrap(await electronApi.clientEvents.updateSettings({ enabled: true }))
            }
          } catch (reason) {
            error.value = reason.message
          }
          await refreshClient()
        }
      } finally {
        busy.value = false
      }
      const check = clientCheck()
      if (!check.ok) {
        return runWithConfigurationGuide({
          moduleId: 'map-tracker',
          actionId: 'enable',
          title: '完成地图追踪配置',
          actionLabel: '启用',
          collect: clientCheck,
          execute: async () => {
            await refreshClient()
            if (!clientCheck().ok) return { success: false, error: 'Client.txt 尚未就绪' }
            return setEnabled(true, { configurationGuideBypass: true })
          }
        })
      }
    }
    const result = await commitSettings({ enabled: value === true })
    if (value) {
      await syncDefaultLeague()
      const targetLeague = snapshot.value.settings?.valuation?.league || ''
      if ((targetLeague || !isInternational.value) && !snapshot.value.priceStatus?.updatedAt) {
        void refreshPrices({ league: targetLeague, force: false }).catch(() => {})
      }
    }
    return result
  }

  const setEnhancement = (key, value) => commitSettings({ enhancements: { [key]: value === true } })
  const updateValuation = (patch) => commitSettings({ valuation: patch })
  const setDisplayUnit = (unit) => updateValuation({ displayUnit: unit === 'chaos' ? 'chaos' : 'divine' })

  async function startNewSession() {
    busy.value = true
    try {
      apply(unwrap(await electronApi.mapTracker.startSession()))
      error.value = ''
      return snapshot.value
    } catch (reason) {
      error.value = reason.message
      throw reason
    } finally {
      busy.value = false
    }
  }

  async function refreshPrices({ league = '', force = false } = {}) {
    refreshingPrices.value = true
    try {
      const targetLeague = String(league || valuation.value.league || '').trim()
      const result = unwrap(await electronApi.mapTracker.refreshPrices({ league: targetLeague, force }))
      await refresh()
      return result
    } catch (reason) {
      error.value = reason.message
      throw reason
    } finally {
      refreshingPrices.value = false
    }
  }

  async function loadLeagues() {
    try {
      const list = unwrap(await electronApi.mapTracker.listLeagues())
      leagues.value = Array.isArray(list) ? list : []
      return leagues.value
    } catch {
      return leagues.value
    }
  }

  async function setOverride(valuationKey, chaosValue) {
    apply(unwrap(await electronApi.mapTracker.setOverride({ valuationKey, chaosValue })))
    return snapshot.value
  }

  async function setExcluded(valuationKey, excluded) {
    apply(unwrap(await electronApi.mapTracker.setExcluded({ valuationKey, excluded })))
    return snapshot.value
  }

  async function updateRunCost(runId, costChaos) {
    unwrap(await electronApi.mapTracker.edit(runId, { costChaos }))
    return snapshot.value
  }

  async function addManualLoot(runId, entry) {
    unwrap(await electronApi.mapTracker.addManualLoot(runId, entry))
    return snapshot.value
  }

  async function removeManualLoot(runId, entryId) {
    unwrap(await electronApi.mapTracker.removeManualLoot(runId, entryId))
    return snapshot.value
  }

  async function query(filters = {}) {
    history.value = unwrap(await electronApi.mapTracker.query(filters))
    return history.value
  }

  return {
    snapshot,
    history,
    clientStatus,
    leagues,
    busy,
    refreshingPrices,
    error,
    isInternational,
    activeRun,
    enabled,
    lootTrackingEnabled,
    stashCollectionActive,
    valuation,
    priceStatus,
    displayUnit,
    chaosPerDivine,
    initialize,
    listen,
    refresh,
    refreshClient,
    setEnabled,
    setEnhancement,
    commitSettings,
    updateValuation,
    setDisplayUnit,
    startNewSession,
    refreshPrices,
    loadLeagues,
    setOverride,
    setExcluded,
    updateRunCost,
    addManualLoot,
    removeManualLoot,
    query
  }
})
