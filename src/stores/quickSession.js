import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { useFeatureModulesStore } from './featureModules.js'
import { reportRuntimeError } from '../utils/runtimeErrorReporter.js'

export const QUICK_SESSION_STORAGE_KEY = 'quickSession:v1'
export const QUICK_SESSION_STORAGE_VERSION = 1

export const QUICK_SESSION_CATALOG = Object.freeze([
  Object.freeze({
    id: 'combat',
    featureId: 'combat',
    label: '战斗喝药',
    description: '被动血蓝药、自动喝药与主动触发按键',
    route: '/combat'
  }),
  Object.freeze({
    id: 'bag',
    featureId: 'bag',
    label: '背包入库',
    description: '开仓一键极速存包',
    route: '/bag'
  }),
  Object.freeze({
    id: 'mapTracker',
    featureId: 'map-tracker',
    label: '地图追踪',
    description: '自动记录每张地图耗时、掉落与收益',
    route: '/'
  }),
  Object.freeze({
    id: 'priceCheck',
    featureId: 'price-check',
    label: '悬停查价',
    description: '游戏内一键查询市集挂单',
    route: '/price-check'
  })
])

export const DEFAULT_QUICK_SESSION_IDS = Object.freeze(QUICK_SESSION_CATALOG.map(item => item.id))

const VALID_ID_SET = new Set(DEFAULT_QUICK_SESSION_IDS)

export function normalizeQuickSessionIds(ids) {
  if (!Array.isArray(ids)) return [...DEFAULT_QUICK_SESSION_IDS]
  const seen = new Set()
  const result = []
  for (const raw of ids) {
    const id = String(raw || '')
    if (!VALID_ID_SET.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

export function loadQuickSessionIds(storage = localStorage) {
  try {
    const raw = storage?.getItem?.(QUICK_SESSION_STORAGE_KEY)
    if (!raw) return [...DEFAULT_QUICK_SESSION_IDS]
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return normalizeQuickSessionIds(parsed)
    if (Array.isArray(parsed?.memberIds)) return normalizeQuickSessionIds(parsed.memberIds)
    return [...DEFAULT_QUICK_SESSION_IDS]
  } catch {
    return [...DEFAULT_QUICK_SESSION_IDS]
  }
}

export function saveQuickSessionIds(memberIds, storage = localStorage) {
  const normalized = normalizeQuickSessionIds(memberIds)
  try {
    storage?.setItem?.(QUICK_SESSION_STORAGE_KEY, JSON.stringify({
      version: QUICK_SESSION_STORAGE_VERSION,
      memberIds: normalized
    }))
  } catch (error) {
    console.warn('[quickSession] 保存一键开刷组合失败:', error)
  }
  return normalized
}

export async function runQuickSessionStart({ selectedIds = [], adapters = {} } = {}) {
  const started = []
  const alreadyRunning = []
  const needsCalibration = []
  const failed = []

  for (const id of normalizeQuickSessionIds(selectedIds)) {
    const adapter = adapters[id]
    if (!adapter || adapter.enabled === false) continue

    const label = adapter.label || QUICK_SESSION_CATALOG.find(item => item.id === id)?.label || id
    if (adapter.isRunning?.()) {
      alreadyRunning.push({ id, label })
      continue
    }

    let check = { ok: true, errors: [] }
    if (typeof adapter.validate === 'function') {
      try {
        check = await adapter.validate()
      } catch (error) {
        check = { ok: false, errors: [error?.message || '配置校验失败'] }
      }
    }

    if (check && check.ok === false) {
      needsCalibration.push({
        id,
        label,
        reason: String(check.errors?.[0] || '需要先完成基础校准').trim(),
        issues: Array.isArray(check.issues) ? check.issues : [],
        calibrate: typeof adapter.calibrate === 'function' ? adapter.calibrate : null
      })
      continue
    }

    try {
      const outcome = await adapter.start?.()
      if (outcome?.configurationRequired) {
        needsCalibration.push({
          id,
          label,
          reason: String(outcome.issues?.[0]?.message || '需要先完成基础校准').trim(),
          issues: Array.isArray(outcome.issues) ? outcome.issues : [],
          calibrate: typeof adapter.calibrate === 'function' ? adapter.calibrate : null
        })
      } else if (outcome === false || outcome?.success === false) {
        const errMsg = String(outcome?.error?.message || outcome?.error || '启动失败').trim()
        failed.push({
          id,
          label,
          error: errMsg
        })
        reportRuntimeError({
          moduleKey: 'dashboard_quick_session',
          errorCode: outcome?.error?.code || 'QUICK_SESSION_START_FAILED',
          message: `${id}: ${errMsg}`,
          stage: `start:${id}`
        })
      } else {
        started.push({ id, label })
      }
    } catch (error) {
      const errMsg = String(error?.message || error || '启动失败').trim()
      failed.push({
        id,
        label,
        error: errMsg
      })
      reportRuntimeError({
        moduleKey: 'dashboard_quick_session',
        errorCode: error?.code || 'QUICK_SESSION_START_FAILED',
        error,
        message: `${id}: ${errMsg}`,
        stage: `start:${id}`
      })
    }
  }

  return {
    started,
    alreadyRunning,
    needsCalibration,
    failed,
    totalHandled: started.length + alreadyRunning.length + needsCalibration.length + failed.length
  }
}

export async function runQuickSessionStop({ selectedIds = [], adapters = {} } = {}) {
  const stopped = []
  const failed = []

  for (const id of normalizeQuickSessionIds(selectedIds)) {
    const adapter = adapters[id]
    if (!adapter || adapter.enabled === false) continue
    if (!adapter.isRunning?.()) continue

    const label = adapter.label || QUICK_SESSION_CATALOG.find(item => item.id === id)?.label || id
    try {
      const outcome = await adapter.stop?.()
      if (outcome === false || outcome?.success === false) {
        const errMsg = String(outcome?.error?.message || outcome?.error || '停止失败').trim()
        failed.push({
          id,
          label,
          error: errMsg
        })
        reportRuntimeError({
          moduleKey: 'dashboard_quick_session',
          errorCode: outcome?.error?.code || 'QUICK_SESSION_STOP_FAILED',
          message: `${id}: ${errMsg}`,
          stage: `stop:${id}`
        })
      } else {
        stopped.push({ id, label })
      }
    } catch (error) {
      const errMsg = String(error?.message || error || '停止失败').trim()
      failed.push({
        id,
        label,
        error: errMsg
      })
      reportRuntimeError({
        moduleKey: 'dashboard_quick_session',
        errorCode: error?.code || 'QUICK_SESSION_STOP_FAILED',
        error,
        message: `${id}: ${errMsg}`,
        stage: `stop:${id}`
      })
    }
  }

  return { stopped, failed }
}

export const useQuickSessionStore = defineStore('quickSession', () => {
  const featureModulesStore = useFeatureModulesStore()
  const selectedIds = ref(loadQuickSessionIds(localStorage))
  const adapters = shallowRef({})
  const stateVersion = ref(0)
  const busy = ref(false)
  const lastReport = ref(null)

  const selectedSet = computed(() => new Set(selectedIds.value))

  function registerAdapters(map = {}) {
    adapters.value = { ...adapters.value, ...map }
    stateVersion.value += 1
  }

  const availableItems = computed(() => {
    void stateVersion.value
    return QUICK_SESSION_CATALOG
      .filter(item => featureModulesStore.isEnabled(item.featureId))
      .map(item => {
        const adapter = adapters.value[item.id]
        const running = Boolean(adapter?.isRunning?.())
        const issueText = String(adapter?.getIssueText?.() || '').trim()
        return {
          ...item,
          selected: selectedSet.value.has(item.id),
          running,
          needsCalibration: !running && Boolean(issueText),
          issueText
        }
      })
  })

  const selectedItems = computed(() => availableItems.value.filter(item => item.selected))
  const runningCount = computed(() => selectedItems.value.filter(item => item.running).length)
  const hasRunning = computed(() => runningCount.value > 0)
  const allSelectedRunning = computed(() => (
    selectedItems.value.length > 0 && selectedItems.value.every(item => item.running)
  ))

  function setSelectedIds(nextIds) {
    selectedIds.value = saveQuickSessionIds(nextIds, localStorage)
    return selectedIds.value
  }

  function toggleItem(id) {
    if (!VALID_ID_SET.has(id)) return selectedIds.value
    const next = selectedSet.value.has(id)
      ? selectedIds.value.filter(item => item !== id)
      : [...selectedIds.value, id]
    return setSelectedIds(next)
  }

  function clearReport() {
    lastReport.value = null
  }

  function activeAdaptersForSession() {
    const enabledById = new Map(availableItems.value.map(item => [item.id, item]))
    const result = {}
    for (const [id, item] of enabledById.entries()) {
      const adapter = adapters.value[id]
      if (!adapter) continue
      result[id] = {
        ...adapter,
        label: adapter.label || item.label,
        enabled: true
      }
    }
    return result
  }

  async function startSession() {
    if (busy.value) return null
    busy.value = true
    try {
      const report = await runQuickSessionStart({
        selectedIds: selectedIds.value,
        adapters: activeAdaptersForSession()
      })
      lastReport.value = report
      stateVersion.value += 1
      return report
    } finally {
      busy.value = false
    }
  }

  async function stopSession() {
    if (busy.value) return null
    busy.value = true
    try {
      const report = await runQuickSessionStop({
        selectedIds: selectedIds.value,
        adapters: activeAdaptersForSession()
      })
      lastReport.value = null
      stateVersion.value += 1
      return report
    } finally {
      busy.value = false
    }
  }

  function calibrateItem(id) {
    const adapter = adapters.value[id]
    if (typeof adapter?.calibrate !== 'function') return null
    return adapter.calibrate()
  }

  return {
    selectedIds,
    availableItems,
    selectedItems,
    runningCount,
    hasRunning,
    allSelectedRunning,
    busy,
    lastReport,
    registerAdapters,
    setSelectedIds,
    toggleItem,
    clearReport,
    startSession,
    stopSession,
    calibrateItem
  }
})
