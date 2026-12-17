import {
  ACT1_START_AREA_ID,
  ACT1_START_MAX_LEVEL,
  ACT10_FINALE_AREA_IDS,
  ACT10_FINISH_AREA_IDS,
  getStoryAreaAct,
  normalizeStoryAreaId
} from '../../shared/storyAreaCatalog.js'

export const STORY_TIMER_STORAGE_KEY = 'storyTimer:v1'
export const STORY_TIMER_VERSION = 1
export const STORY_TIMER_HISTORY_LIMIT = 100

export const STORY_TIMER_STATUS = Object.freeze({
  idle: 'idle',
  running: 'running',
  paused: 'paused'
})

export const STORY_TIMER_PAUSE_REASON = Object.freeze({
  manual: 'manual',
  background: 'background',
  featureDisabled: 'feature-disabled',
  restart: 'restart',
  completed: 'completed'
})

export const STORY_TIMER_PAGE_ACTION = Object.freeze({
  start: 'start',
  pause: 'pause',
  waitForForeground: 'wait-for-foreground',
  cancelForegroundWait: 'cancel-foreground-wait'
})

const finiteNonNegative = value => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0
}

const normalizePreset = value => {
  if (!value || typeof value !== 'object') return null
  const id = String(value.id || '').trim()
  const name = String(value.name || '').trim()
  return id || name ? { id, name: name || '未命名剧情预设' } : null
}

const normalizeActNumber = value => {
  const act = Number(value)
  return Number.isInteger(act) && act >= 1 && act <= 10 ? act : 0
}

export function normalizeStoryTimerSplits(splits) {
  if (!Array.isArray(splits)) return []
  const byAct = new Map()
  for (const item of splits) {
    const act = normalizeActNumber(item?.act)
    if (!act || byAct.has(act)) continue
    const cumulativeMs = finiteNonNegative(item?.cumulativeMs)
    const splitMs = finiteNonNegative(item?.splitMs)
    byAct.set(act, { act, cumulativeMs, splitMs })
  }
  return [...byAct.values()].sort((a, b) => a.act - b.act)
}

export function createEmptyStoryTimerState() {
  return {
    version: STORY_TIMER_VERSION,
    status: STORY_TIMER_STATUS.idle,
    pauseReason: '',
    elapsedMs: 0,
    runningSince: null,
    activePreset: null,
    currentAct: 0,
    maxActReached: 0,
    visitedAct10Finale: false,
    splits: [],
    completedArchived: false,
    history: []
  }
}

export function normalizeStoryTimerHistory(history) {
  if (!Array.isArray(history)) return []
  return history
    .map(item => ({
      id: String(item?.id || '').trim(),
      presetId: String(item?.presetId || '').trim(),
      presetName: String(item?.presetName || '').trim() || '未命名剧情预设',
      completedAt: finiteNonNegative(item?.completedAt),
      durationMs: finiteNonNegative(item?.durationMs),
      splits: normalizeStoryTimerSplits(item?.splits)
    }))
    .filter(item => item.id && item.completedAt > 0 && item.durationMs > 0)
    .sort((a, b) => b.completedAt - a.completedAt)
    .slice(0, STORY_TIMER_HISTORY_LIMIT)
}

export function normalizeStoryTimerState(value = {}) {
  const base = createEmptyStoryTimerState()
  if (!value || Number(value.version) !== STORY_TIMER_VERSION) return base
  const status = Object.values(STORY_TIMER_STATUS).includes(value.status)
    ? value.status
    : STORY_TIMER_STATUS.idle
  const splits = normalizeStoryTimerSplits(value.splits)
  const highestSplitAct = splits.length ? splits[splits.length - 1].act : 0
  const maxActReached = Math.max(normalizeActNumber(value.maxActReached), normalizeActNumber(value.currentAct), highestSplitAct)
  const currentAct = normalizeActNumber(value.currentAct) || maxActReached
  return {
    ...base,
    status,
    pauseReason: typeof value.pauseReason === 'string' ? value.pauseReason : '',
    elapsedMs: finiteNonNegative(value.elapsedMs),
    runningSince: status === STORY_TIMER_STATUS.running ? finiteNonNegative(value.runningSince) || null : null,
    activePreset: normalizePreset(value.activePreset),
    currentAct: status === STORY_TIMER_STATUS.idle ? 0 : currentAct,
    maxActReached: status === STORY_TIMER_STATUS.idle ? 0 : maxActReached,
    visitedAct10Finale: status !== STORY_TIMER_STATUS.idle && value.visitedAct10Finale === true,
    splits: status === STORY_TIMER_STATUS.idle ? [] : splits,
    completedArchived: status !== STORY_TIMER_STATUS.idle && value.completedArchived === true,
    history: normalizeStoryTimerHistory(value.history)
  }
}

export function restoreStoryTimerState(value = {}) {
  const state = normalizeStoryTimerState(value)
  if (state.status !== STORY_TIMER_STATUS.running) return state
  return {
    ...state,
    status: STORY_TIMER_STATUS.paused,
    pauseReason: STORY_TIMER_PAUSE_REASON.restart,
    runningSince: null
  }
}

export function storyTimerElapsed(state, now = Date.now()) {
  const elapsed = finiteNonNegative(state?.elapsedMs)
  if (state?.status !== STORY_TIMER_STATUS.running || !Number.isFinite(Number(state.runningSince))) return elapsed
  return elapsed + Math.max(0, Number(now) - Number(state.runningSince))
}

export function checkpointStoryTimer(state, now = Date.now()) {
  if (state?.status !== STORY_TIMER_STATUS.running) return { ...state }
  return {
    ...state,
    elapsedMs: storyTimerElapsed(state, now),
    runningSince: Number(now)
  }
}

export function getStoryTimerPageAction(state, canStart) {
  if (state?.status === STORY_TIMER_STATUS.running) return STORY_TIMER_PAGE_ACTION.pause
  if (state?.status === STORY_TIMER_STATUS.paused && state?.pauseReason === STORY_TIMER_PAUSE_REASON.background && !canStart) {
    return STORY_TIMER_PAGE_ACTION.cancelForegroundWait
  }
  return canStart ? STORY_TIMER_PAGE_ACTION.start : STORY_TIMER_PAGE_ACTION.waitForForeground
}

export function appendStoryTimerHistory(history, entry) {
  return normalizeStoryTimerHistory([entry, ...(Array.isArray(history) ? history : [])])
}

export function formatStoryTimerDuration(value) {
  const totalSeconds = Math.floor(finiteNonNegative(value) / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return [hours, minutes, seconds].map(part => String(part).padStart(2, '0')).join(':')
}

export function formatCompactSplitDuration(value) {
  const totalSeconds = Math.floor(finiteNonNegative(value) / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function latestCumulativeBeforeAct(splits, act) {
  let latest = 0
  for (const item of splits) {
    if (item.act < act && item.cumulativeMs > latest) latest = item.cumulativeMs
  }
  return latest
}

/**
 * 防大号回剧情图误触开表：
 * 仅当计时浮窗开启 + 自动日志计时开启 + 当前处于 idle(elapsedMs === 0)
 * + 进入第一章绝望岩滩 (1_1_1) 且 areaLevel <= 3 时触发。
 */
export function shouldAutoStartStoryTimer({
  timerEnabled = false,
  autoStartEnabled = false,
  state = null,
  areaId = '',
  areaLevel = null
} = {}) {
  if (timerEnabled !== true || autoStartEnabled !== true) return false
  if (state?.status !== STORY_TIMER_STATUS.idle) return false
  if (finiteNonNegative(state?.elapsedMs) > 0) return false
  if (normalizeStoryAreaId(areaId) !== ACT1_START_AREA_ID) return false
  const level = Number(areaLevel)
  if (!Number.isFinite(level) || level < 1 || level > ACT1_START_MAX_LEVEL) return false
  return true
}

/**
 * 根据进图事件推进当前章号、记录 Act 1~10 分段（幂等不覆盖）及识别第十章完赛。
 */
export function applyStoryTimerAreaEvent(state, {
  areaId = '',
  now = Date.now(),
  canAutoComplete = true
} = {}) {
  const isActive = state?.status === STORY_TIMER_STATUS.running
    || (state?.status === STORY_TIMER_STATUS.paused && state?.pauseReason === STORY_TIMER_PAUSE_REASON.background)
  if (!isActive) {
    return { state, changed: false, splitRecorded: null, completedRun: false }
  }

  const normalizedId = normalizeStoryAreaId(areaId)
  const act = getStoryAreaAct(normalizedId)
  if (!act) {
    return { state, changed: false, splitRecorded: null, completedRun: false }
  }

  const splits = normalizeStoryTimerSplits(state.splits)
  let maxActReached = Math.max(normalizeActNumber(state.maxActReached), normalizeActNumber(state.currentAct))
  let currentAct = normalizeActNumber(state.currentAct) || maxActReached
  let visitedAct10Finale = state.visitedAct10Finale === true
  let splitRecorded = null
  let completedRun = false
  let changed = false

  const elapsed = storyTimerElapsed(state, now)

  if (ACT10_FINALE_AREA_IDS.includes(normalizedId)) {
    if (!visitedAct10Finale) {
      visitedAct10Finale = true
      changed = true
    }
  }

  // 第十章完赛检测：经过运河/食槽后返回奥瑞亚港或卡鲁海滩
  if (canAutoComplete && visitedAct10Finale && ACT10_FINISH_AREA_IDS.includes(normalizedId)) {
    if (!splits.some(item => item.act === 10)) {
      const prevCumulative = latestCumulativeBeforeAct(splits, 10)
      const finalElapsed = Math.max(elapsed, prevCumulative)
      const act10Split = {
        act: 10,
        cumulativeMs: finalElapsed,
        splitMs: Math.max(0, finalElapsed - prevCumulative)
      }
      splits.push(act10Split)
      splitRecorded = act10Split
      changed = true
    }
    maxActReached = 10
    currentAct = 10
    completedRun = true
    return {
      state: {
        ...state,
        currentAct,
        maxActReached,
        visitedAct10Finale,
        splits: normalizeStoryTimerSplits(splits)
      },
      changed: true,
      splitRecorded,
      completedRun
    }
  }

  // 常规章节推进与分段记录（仅处理第 1~10 章，回旧章不覆盖也不倒退章号）
  if (act >= 1 && act <= 10) {
    if (maxActReached === 0) {
      maxActReached = act
      currentAct = act
      changed = true
    } else if (act > maxActReached) {
      const completedAct = act - 1
      if (completedAct >= 1 && completedAct <= 9 && !splits.some(item => item.act === completedAct)) {
        const prevCumulative = latestCumulativeBeforeAct(splits, completedAct)
        const cumulativeMs = Math.max(elapsed, prevCumulative)
        const recorded = {
          act: completedAct,
          cumulativeMs,
          splitMs: Math.max(0, cumulativeMs - prevCumulative)
        }
        splits.push(recorded)
        splitRecorded = recorded
      }
      maxActReached = act
      currentAct = act
      changed = true
    }
  }

  if (!changed) {
    return { state, changed: false, splitRecorded: null, completedRun: false }
  }

  return {
    state: {
      ...state,
      currentAct,
      maxActReached,
      visitedAct10Finale,
      splits: normalizeStoryTimerSplits(splits)
    },
    changed: true,
    splitRecorded,
    completedRun
  }
}

export function getCurrentActElapsedMs(state, now = Date.now()) {
  const act = normalizeActNumber(state?.maxActReached) || normalizeActNumber(state?.currentAct)
  if (!act) return 0
  const splits = normalizeStoryTimerSplits(state?.splits)
  if (act === 10) {
    const act10 = splits.find(item => item.act === 10)
    if (act10) return act10.splitMs
  }
  const total = storyTimerElapsed(state, now)
  if (total <= 0) return 0
  const prevCumulative = latestCumulativeBeforeAct(splits, act)
  return Math.max(0, total - prevCumulative)
}
