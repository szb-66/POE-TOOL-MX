import { getActiveMechanicPreset, validateMechanicPreset } from '../../shared/mapMechanicRoller.js'

export function resolveMechanicStopToast(payload = {}) {
  const stopCode = String(payload?.lastStopCode || payload?.stopCode || '').trim()
  const reason = String(payload?.lastStopReason || payload?.reason || payload?.error || '').trim()
  if (stopCode === 'matched') {
    return { type: 'success', message: reason || '玩法洗词已完成：已洗出目标词条' }
  }
  if (
    stopCode === 'missing_currency'
    || stopCode === 'corrupted'
    || stopCode === 'unique_card'
    || stopCode === 'max_operations'
    || stopCode === 'card_lost'
    || stopCode === 'stagnant'
    || stopCode === 'focus_lost'
  ) {
    return { type: 'warning', message: reason || '玩法自动洗词已停止' }
  }
  if (stopCode === 'user_stopped' || stopCode === 'mouse_moved') {
    return { type: 'info', message: reason || '玩法自动洗词已停止' }
  }
  if (stopCode) {
    return { type: 'error', message: reason || '玩法自动洗词异常停止' }
  }
  return { type: 'info', message: reason || '玩法自动洗词已停止' }
}

export function notifyMechanicRollerStopped(payload = {}, notifier = null) {
  const toast = resolveMechanicStopToast(payload)
  const handler = notifier?.[toast.type] || notifier?.info
  if (typeof handler === 'function') handler(toast.message)
  return toast
}

export function createMapMechanicRollerController({
  combatApi,
  getStore,
  getSettings,
  canUseGameInput = () => true,
  notifier = null,
  ensureLanguage = () => {}
} = {}) {
  let removeStatusListener = null
  let stoppedEventEpoch = 0

  function prewarmMapMechanicRoller(options = {}) {
    try {
      return Promise.resolve(combatApi?.prewarmMechanicRoller?.(options)).catch(() => null)
    } catch {
      return Promise.resolve(null)
    }
  }

  async function initMapMechanicRoller({ notifier: overrideNotifier = notifier } = {}) {
    ensureLanguage()
    const store = getStore()
    if (!removeStatusListener) {
      removeStatusListener = combatApi?.onMechanicRollerStatus?.(payload => {
        const applied = store.applyStatus(payload)
        if (applied !== false && payload?.event === 'stopped') {
          stoppedEventEpoch += 1
          notifyMechanicRollerStopped(payload, overrideNotifier)
        }
      }) || null
    }
    try {
      const current = await combatApi?.getMechanicRollerStatus?.()
      if (current) store.applyStatus(current)
    } catch {
      // 非 Electron 或初始化阶段忽略
    }
    void prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: false })
  }

  function disposeMapMechanicRoller() {
    removeStatusListener?.()
    removeStatusListener = null
  }

  async function startMapMechanicRoller({ silent = false, notifier: overrideNotifier = notifier } = {}) {
    if (!canUseGameInput('combat')) {
      if (!silent) overrideNotifier?.warning?.('当前服务器暂未开放玩法洗词')
      return false
    }
    const store = getStore()
    const settings = getSettings()
    const preset = getActiveMechanicPreset(store.config)
    const check = validateMechanicPreset(preset)
    if (!check.isValid) {
      if (!silent) overrideNotifier?.warning?.(check.errors[0])
      return false
    }
    const stopEpochBeforeStart = stoppedEventEpoch
    const emergencyStopShortcut = String(settings?.globalShortcuts?.end || '').trim() || 'Alt+3'
    const result = await combatApi.startMechanicRoller({
      config: JSON.parse(JSON.stringify(store.config)),
      preset: JSON.parse(JSON.stringify(preset)),
      emergencyStopShortcut,
      automationTiming: {
        operationDelayMs: settings?.operationDelayMs,
        fixedTiming: settings?.fixedTiming
      }
    })
    if (!result?.success) {
      const msg = result?.error?.message || result?.error || '启动玩法洗词失败'
      store.applyStatus({ status: 'idle', event: 'error', error: msg })
      if (!silent) overrideNotifier?.error?.(msg)
      return false
    }
    // 防止启动期间已先到达的 stopped 事件被旧的 result.status（starting）覆盖清空
    const stoppedDuringStart = stoppedEventEpoch !== stopEpochBeforeStart
    if (!stoppedDuringStart && result.status) {
      store.applyStatus(result.status)
    }
    if (!silent && !stoppedDuringStart) overrideNotifier?.success?.('玩法自动洗词已启动')
    return true
  }

  async function stopMapMechanicRoller({ silent = false, notifier: overrideNotifier = notifier } = {}) {
    const store = getStore()
    const stopEpochBeforeStop = stoppedEventEpoch
    const result = await combatApi.stopMechanicRoller()
    if (!result?.success) {
      const msg = result?.error?.message || result?.error || '停止玩法洗词失败'
      if (!silent) overrideNotifier?.error?.(msg)
      return false
    }
    const alreadyNotified = stoppedEventEpoch !== stopEpochBeforeStop
    if (!alreadyNotified) {
      store.applyStatus({
        status: 'idle',
        event: 'stopped',
        lastStopCode: 'user_stopped',
        lastStopReason: '已手动停止'
      })
      if (!silent && result.stopped) overrideNotifier?.info?.('玩法自动洗词已停止')
    }
    return true
  }

  async function toggleMapMechanicRoller() {
    const store = getStore()
    if (store.running) {
      return stopMapMechanicRoller()
    }
    return startMapMechanicRoller()
  }

  async function probeMapMechanicCard({ silent = false, notifier: overrideNotifier = notifier } = {}) {
    const store = getStore()
    if (store.probing) return false
    store.probing = true
    try {
      const preset = getActiveMechanicPreset(store.config)
      const result = await combatApi.probeMechanicRoller({
        config: JSON.parse(JSON.stringify(store.config)),
        preset: JSON.parse(JSON.stringify(preset || {}))
      })
      store.applyProbeResult(result)
      if (!result?.success) {
        const msg = result?.error?.message || result?.error || '单次识别失败'
        if (!silent) overrideNotifier?.warning?.(msg)
        return false
      }
      if (!silent) {
        if (result.observation?.found) {
          overrideNotifier?.success?.('已完成单次识别，结果已更新到下方回显区')
        } else {
          overrideNotifier?.warning?.('未在当前画面检测到地图玩法卡片')
        }
      }
      return true
    } catch (error) {
      if (!silent) overrideNotifier?.error?.(`单次识别异常：${error?.message || error}`)
      return false
    } finally {
      store.probing = false
    }
  }

  return {
    initMapMechanicRoller,
    prewarmMapMechanicRoller,
    disposeMapMechanicRoller,
    startMapMechanicRoller,
    stopMapMechanicRoller,
    toggleMapMechanicRoller,
    probeMapMechanicCard
  }
}
