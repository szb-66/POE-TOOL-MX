import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { recordFeatureUsage } from '@/utils/featureUsage'
import {
  STORY_TIMER_PAUSE_REASON,
  STORY_TIMER_PAGE_ACTION,
  STORY_TIMER_STATUS,
  STORY_TIMER_STORAGE_KEY,
  appendStoryTimerHistory,
  applyStoryTimerAreaEvent,
  checkpointStoryTimer,
  createEmptyStoryTimerState,
  createStoryTimerRunId,
  formatCompactSplitDuration,
  formatStoryTimerDuration,
  getCurrentActElapsedMs,
  getStoryTimerPageAction,
  normalizeStoryTimerSplits,
  restoreStoryTimerState,
  shouldAutoStartStoryTimer,
  storyTimerElapsed
} from '@/utils/storyTimer'

function readState() {
  try {
    return restoreStoryTimerState(JSON.parse(localStorage.getItem(STORY_TIMER_STORAGE_KEY) || '{}'))
  } catch {
    return createEmptyStoryTimerState()
  }
}

export const useStoryTimerStore = defineStore('storyTimer', () => {
  const settings = useSettingsStore()
  const initial = readState()
  const status = ref(initial.status)
  const pauseReason = ref(initial.pauseReason)
  const elapsedMs = ref(initial.elapsedMs)
  const runningSince = ref(initial.runningSince)
  const activePreset = ref(initial.activePreset)
  const runId = ref(initial.runId)
  const currentAct = ref(initial.currentAct)
  const maxActReached = ref(initial.maxActReached)
  const visitedAct10Finale = ref(initial.visitedAct10Finale)
  const splits = ref(initial.splits)
  const completedArchived = ref(initial.completedArchived)
  const history = ref(initial.history)
  const PERSIST_INTERVAL_MS = 30000
  const displayNow = ref(Date.now())
  let tickTimer = null
  let lastPersistedAt = 0
  let beforeUnloadBound = false

  const currentElapsedMs = computed(() => storyTimerElapsed({
    status: status.value,
    elapsedMs: elapsedMs.value,
    runningSince: runningSince.value
  }, displayNow.value))
  const formattedElapsed = computed(() => formatStoryTimerDuration(currentElapsedMs.value))
  const currentActElapsedMs = computed(() => getCurrentActElapsedMs({
    status: status.value,
    elapsedMs: elapsedMs.value,
    runningSince: runningSince.value,
    currentAct: currentAct.value,
    maxActReached: maxActReached.value,
    splits: splits.value
  }, displayNow.value))
  const formattedCurrentActElapsed = computed(() => formatCompactSplitDuration(currentActElapsedMs.value))
  const awaitingForeground = computed(() => (
    status.value === STORY_TIMER_STATUS.paused && pauseReason.value === STORY_TIMER_PAUSE_REASON.background
  ))
  const statusLabel = computed(() => {
    if (status.value === STORY_TIMER_STATUS.running) return '计时中'
    if (status.value === STORY_TIMER_STATUS.paused) {
      return pauseReason.value === STORY_TIMER_PAUSE_REASON.completed ? '已完成' : '已暂停'
    }
    return '未开始'
  })
  const foregroundWarning = computed(() => {
    if (!settings.storyTimerPauseInBackground) return ''
    if (!settings.shortcutScopeAvailable) return '无法检测游戏前台，后台停止暂不可用'
    if (!settings.gameForeground) return '请切换到游戏前台后开始或继续计时'
    return ''
  })

  function stateData() {
    return {
      version: 1,
      status: status.value,
      pauseReason: pauseReason.value,
      elapsedMs: elapsedMs.value,
      runningSince: runningSince.value,
      activePreset: activePreset.value,
      runId: runId.value,
      currentAct: currentAct.value,
      maxActReached: maxActReached.value,
      visitedAct10Finale: visitedAct10Finale.value,
      splits: splits.value,
      completedArchived: completedArchived.value,
      history: history.value
    }
  }

  function persist(now = Date.now()) {
    lastPersistedAt = now
    try { localStorage.setItem(STORY_TIMER_STORAGE_KEY, JSON.stringify(stateData())) } catch {}
  }

  function stopTicker() {
    if (tickTimer != null) clearInterval(tickTimer)
    tickTimer = null
  }

  function checkpoint(now = Date.now(), { save = true } = {}) {
    if (status.value !== STORY_TIMER_STATUS.running) return
    const next = checkpointStoryTimer(stateData(), now)
    elapsedMs.value = next.elapsedMs
    runningSince.value = next.runningSince
    displayNow.value = now
    if (save) persist(now)
  }

  function handleBeforeUnload() {
    if (status.value === STORY_TIMER_STATUS.running) {
      checkpoint(Date.now(), { save: true })
    }
  }

  function bindBeforeUnload() {
    if (beforeUnloadBound || typeof globalThis.window?.addEventListener !== 'function') return
    globalThis.window.addEventListener('beforeunload', handleBeforeUnload)
    beforeUnloadBound = true
  }

  function unbindBeforeUnload() {
    if (!beforeUnloadBound || typeof globalThis.window?.removeEventListener !== 'function') return
    globalThis.window.removeEventListener('beforeunload', handleBeforeUnload)
    beforeUnloadBound = false
  }

  function startTicker() {
    stopTicker()
    bindBeforeUnload()
    tickTimer = setInterval(() => {
      const now = Date.now()
      displayNow.value = now
      if (status.value === STORY_TIMER_STATUS.running && now - lastPersistedAt >= PERSIST_INTERVAL_MS) {
        checkpoint(now, { save: true })
      }
    }, 1000)
  }

  function canStart() {
    return !settings.storyTimerPauseInBackground || !settings.shortcutScopeAvailable || settings.gameForeground
  }

  function bindPreset(preset) {
    if (activePreset.value) return
    activePreset.value = {
      id: String(preset?.id || ''),
      name: String(preset?.name || '').trim() || '未命名剧情预设'
    }
  }

  function start(preset, { now = Date.now() } = {}) {
    if (status.value === STORY_TIMER_STATUS.running) return { success: true }
    if (!settings.storyTimerOverlayEnabled) return { success: false, reason: 'feature-disabled' }
    if (!canStart()) return { success: false, reason: 'game-background' }
    bindPreset(preset)
    if (!runId.value) runId.value = createStoryTimerRunId(now)
    if (pauseReason.value === STORY_TIMER_PAUSE_REASON.completed) {
      completedArchived.value = false
    }
    status.value = STORY_TIMER_STATUS.running
    pauseReason.value = ''
    runningSince.value = now
    displayNow.value = runningSince.value
    persist(now)
    startTicker()
    recordFeatureUsage('story_guide', { throttleMs: 30_000 })
    return { success: true }
  }

  function pause(reason = STORY_TIMER_PAUSE_REASON.manual, { now = Date.now() } = {}) {
    if (status.value !== STORY_TIMER_STATUS.running) return false
    checkpoint(now, { save: false })
    status.value = STORY_TIMER_STATUS.paused
    pauseReason.value = reason
    runningSince.value = null
    stopTicker()
    persist(now)
    return true
  }

  function toggle(preset) {
    if (status.value === STORY_TIMER_STATUS.running) {
      pause(STORY_TIMER_PAUSE_REASON.manual)
      return { success: true, running: false }
    }
    return { ...start(preset), running: status.value === STORY_TIMER_STATUS.running }
  }

  function toggleFromPage(preset) {
    if (!settings.storyTimerOverlayEnabled) return { success: false, reason: 'feature-disabled' }
    const action = getStoryTimerPageAction(stateData(), canStart())
    if (action === STORY_TIMER_PAGE_ACTION.pause) {
      pause(STORY_TIMER_PAUSE_REASON.manual)
      return { success: true, running: false }
    }
    if (action === STORY_TIMER_PAGE_ACTION.cancelForegroundWait) {
      pauseReason.value = STORY_TIMER_PAUSE_REASON.manual
      persist()
      return { success: true, running: false }
    }
    if (action === STORY_TIMER_PAGE_ACTION.waitForForeground) {
      bindPreset(preset)
      status.value = STORY_TIMER_STATUS.paused
      pauseReason.value = STORY_TIMER_PAUSE_REASON.background
      runningSince.value = null
      persist()
      recordFeatureUsage('story_guide', { throttleMs: 30_000 })
      return { success: true, running: false, queued: true, reason: 'game-background' }
    }
    return { ...start(preset), running: status.value === STORY_TIMER_STATUS.running }
  }

  function archiveCurrentRun(now = Date.now()) {
    const durationMs = elapsedMs.value
    if (durationMs <= 0 || completedArchived.value) return false
    const entryId = runId.value || createStoryTimerRunId(now)
    runId.value = entryId
    history.value = appendStoryTimerHistory(history.value, {
      id: entryId,
      presetId: activePreset.value?.id || '',
      presetName: activePreset.value?.name || '未命名剧情预设',
      completedAt: now,
      durationMs,
      splits: normalizeStoryTimerSplits(splits.value)
    })
    completedArchived.value = true
    return true
  }

  function clearActiveRunFields(now = Date.now()) {
    status.value = STORY_TIMER_STATUS.idle
    pauseReason.value = ''
    elapsedMs.value = 0
    runningSince.value = null
    activePreset.value = null
    runId.value = ''
    currentAct.value = 0
    maxActReached.value = 0
    visitedAct10Finale.value = false
    splits.value = []
    completedArchived.value = false
    displayNow.value = now
    stopTicker()
  }

  function handleAreaEntered({ areaId = '', areaLevel = null, preset = null, now = Date.now() } = {}) {
    if (shouldAutoStartStoryTimer({
      timerEnabled: settings.storyTimerOverlayEnabled,
      autoStartEnabled: settings.storyTimerAutoStartEnabled,
      state: stateData(),
      areaId,
      areaLevel
    })) {
      clearActiveRunFields(now)
      runId.value = createStoryTimerRunId(now)
      currentAct.value = 1
      maxActReached.value = 1
      const result = start(preset, { now })
      if (!result.success && result.reason === 'game-background') {
        bindPreset(preset)
        status.value = STORY_TIMER_STATUS.paused
        pauseReason.value = STORY_TIMER_PAUSE_REASON.background
        runningSince.value = null
        displayNow.value = now
        persist(now)
        return { started: true, queued: true, splitRecorded: null, completedRun: false }
      }
      return { started: result.success === true, splitRecorded: null, completedRun: false }
    }

    const canTrackSplits = settings.storyTimerAutoStartEnabled || settings.storyTimerAutoCompleteEnabled
    if (!canTrackSplits) {
      return { started: false, splitRecorded: null, completedRun: false }
    }

    const result = applyStoryTimerAreaEvent(stateData(), {
      areaId,
      now,
      canAutoComplete: settings.storyTimerAutoCompleteEnabled === true
    })
    if (!result.changed) {
      return { started: false, splitRecorded: null, completedRun: false }
    }

    // 分段打点或完赛前先 checkpoint，确保重启恢复后 elapsedMs 始终 >= split.cumulativeMs
    if (status.value === STORY_TIMER_STATUS.running) {
      checkpoint(now, { save: false })
    }

    currentAct.value = result.state.currentAct
    maxActReached.value = result.state.maxActReached
    splits.value = result.state.splits

    if (result.completedRun) {
      status.value = STORY_TIMER_STATUS.paused
      pauseReason.value = STORY_TIMER_PAUSE_REASON.completed
      runningSince.value = null
      stopTicker()
      completedArchived.value = false
      archiveCurrentRun(now)
    }

    persist(now)
    return {
      started: false,
      splitRecorded: result.splitRecorded,
      completedRun: result.completedRun
    }
  }

  function reset() {
    const now = Date.now()
    if (status.value === STORY_TIMER_STATUS.running) checkpoint(now, { save: false })
    archiveCurrentRun(now)
    clearActiveRunFields(now)
    persist(now)
  }

  function deleteHistory(id) {
    const index = history.value.findIndex(item => item.id === id)
    if (index < 0) return false
    history.value.splice(index, 1)
    persist()
    return true
  }

  watch(() => settings.storyTimerOverlayEnabled, enabled => {
    if (!enabled) pause(STORY_TIMER_PAUSE_REASON.featureDisabled)
  })

  watch([
    () => settings.gameForeground,
    () => settings.shortcutScopeAvailable,
    () => settings.storyTimerPauseInBackground,
    () => settings.storyTimerOverlayEnabled
  ], ([foreground, available, pauseInBackground, enabled]) => {
    if (!enabled) return
    if (!pauseInBackground || !available) {
      if (status.value === STORY_TIMER_STATUS.paused && pauseReason.value === STORY_TIMER_PAUSE_REASON.background) {
        start(activePreset.value)
      }
      return
    }
    if (!foreground && status.value === STORY_TIMER_STATUS.running) {
      pause(STORY_TIMER_PAUSE_REASON.background)
    } else if (foreground && status.value === STORY_TIMER_STATUS.paused && pauseReason.value === STORY_TIMER_PAUSE_REASON.background) {
      start(activePreset.value)
    }
  }, { immediate: true })

  function dispose() {
    if (status.value === STORY_TIMER_STATUS.running) {
      checkpoint(Date.now(), { save: true })
    }
    stopTicker()
    unbindBeforeUnload()
  }

  if (status.value === STORY_TIMER_STATUS.running) startTicker()

  return {
    status,
    pauseReason,
    elapsedMs,
    activePreset,
    runId,
    currentAct,
    maxActReached,
    visitedAct10Finale,
    splits,
    completedArchived,
    history,
    currentElapsedMs,
    formattedElapsed,
    currentActElapsedMs,
    formattedCurrentActElapsed,
    awaitingForeground,
    statusLabel,
    foregroundWarning,
    start,
    pause,
    toggle,
    toggleFromPage,
    handleAreaEntered,
    reset,
    deleteHistory,
    dispose
  }
})
