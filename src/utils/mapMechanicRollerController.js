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
  syncShortcuts = null,
  notifier = null,
  ensureLanguage = () => {}
} = {}) {
  let removeStatusListener = null
  let unsubscribeStore = null
  let unsubscribeSettings = null
  let syncTimer = null
  let stoppedEventEpoch = 0

  function getSettingsSyncSignature(settings = null) {
    const s = settings || {}
    return JSON.stringify({
      end: String(s?.globalShortcuts?.end || '').trim(),
      operationDelayMs: s?.operationDelayMs ?? null,
      fixedTiming: s?.fixedTiming ?? null
    })
  }

  function buildRuntimeSyncPayload() {
    const store = getStore()
    const settings = getSettings?.() || {}
    const config = store?.config || {}
    const preset = getActiveMechanicPreset(config)
    const allowed = Boolean(canUseGameInput('combat'))
    return {
      enabled: Boolean(config.enabled) && allowed,
      autoDetectCardButton: config.autoDetectCardButton !== false,
      config: JSON.parse(JSON.stringify(config)),
      preset: preset ? JSON.parse(JSON.stringify(preset)) : null,
      emergencyStopShortcut: String(settings?.globalShortcuts?.end || '').trim() || 'Alt+3',
      automationTiming: {
        operationDelayMs: settings?.operationDelayMs,
        fixedTiming: settings?.fixedTiming
      }
    }
  }

  function syncMapMechanicRollerRuntime() {
    if (typeof combatApi?.syncMechanicRollerRuntime !== 'function') {
      return Promise.resolve({ success: false, watchEnabled: false })
    }
    try {
      return Promise.resolve(combatApi.syncMechanicRollerRuntime(buildRuntimeSyncPayload())).catch(() => ({
        success: false,
        watchEnabled: false
      }))
    } catch {
      return Promise.resolve({ success: false, watchEnabled: false })
    }
  }

  function scheduleRuntimeSync() {
    if (syncTimer !== null) clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
      syncTimer = null
      void syncMapMechanicRollerRuntime()
    }, 60)
  }

  function prewarmMapMechanicRoller(options = {}) {
    const store = getStore()
    const wantsWorker = options?.prewarmWorker !== false
    if (wantsWorker && store?.config?.enabled && !store.workerReady) {
      store.setWorkerWarming?.(true)
    }
    try {
      return Promise.resolve(combatApi?.prewarmMechanicRoller?.(options))
        .then(result => {
          if (wantsWorker && (!result?.success || result?.skipped || result?.prewarmed === false || !store?.config?.enabled)) {
            if (!store?.workerReady) store?.setWorkerWarming?.(false)
          }
          return result
        })
        .catch(() => {
          if (wantsWorker && !store?.workerReady) store?.setWorkerWarming?.(false)
          return null
        })
    } catch {
      if (wantsWorker && !store?.workerReady) store?.setWorkerWarming?.(false)
      return Promise.resolve(null)
    }
  }

  async function shutdownMapMechanicRoller() {
    const store = getStore()
    store?.setWorkerWarming?.(false)
    try {
      const result = await combatApi?.shutdownMechanicRoller?.()
      if (result?.status) {
        store?.applyStatus?.(result.status)
      } else {
        store?.applyStatus?.({
          status: 'idle',
          workerReady: false,
          workerWarming: false,
          event: 'shutdown'
        })
      }
      return result || { success: true }
    } catch (error) {
      store?.applyStatus?.({
        status: 'idle',
        workerReady: false,
        workerWarming: false,
        event: 'shutdown'
      })
      return { success: false, error: error?.message || String(error) }
    }
  }

  async function setMapMechanicRollerEnabled(nextEnabled, { silent = false, notifier: overrideNotifier = notifier } = {}) {
    const enabled = Boolean(nextEnabled)
    const store = getStore()
    if (enabled && !canUseGameInput('combat')) {
      if (!silent) overrideNotifier?.warning?.('当前服务器暂未开放玩法洗词')
      return false
    }
    if (typeof store.setEnabled === 'function') {
      store.setEnabled(enabled)
    } else {
      store.config.enabled = enabled
      store.persist?.()
    }
    if (typeof syncShortcuts === 'function') {
      try {
        await syncShortcuts()
      } catch (error) {
        if (enabled && !silent) {
          overrideNotifier?.warning?.(`玩法洗词已开启，但全局快捷键刷新失败：${error?.message || error}`)
        }
      }
    }
    if (enabled) {
      void syncMapMechanicRollerRuntime()
      void prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: true })
      if (!silent) overrideNotifier?.success?.('玩法洗词已开启，正在后台常驻加载识别模型')
      return true
    }
    void syncMapMechanicRollerRuntime()
    await shutdownMapMechanicRoller()
    if (!silent) overrideNotifier?.info?.('玩法洗词已关闭，已释放识别模型并停用热键')
    return true
  }

  async function setMapMechanicCardButtonEnabled(nextEnabled, { silent = false, notifier: overrideNotifier = notifier } = {}) {
    const enabled = Boolean(nextEnabled)
    const store = getStore()
    if (typeof store.setAutoDetectCardButton === 'function') {
      store.setAutoDetectCardButton(enabled)
    } else {
      store.config.autoDetectCardButton = enabled
      store.persist?.()
    }
    await syncMapMechanicRollerRuntime()
    if (enabled && store?.config?.enabled && canUseGameInput('combat') && !store.workerReady) {
      void prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: true })
    }
    if (!silent) {
      overrideNotifier?.info?.(
        enabled
          ? '已开启游戏内卡片悬浮按钮（玩法洗词总开关开启时生效）'
          : '已关闭游戏内卡片悬浮按钮（快捷键洗词仍可正常使用）'
      )
    }
    return enabled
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
    if (!unsubscribeStore && typeof store?.$subscribe === 'function') {
      unsubscribeStore = store.$subscribe(() => {
        scheduleRuntimeSync()
      })
    }
    const settings = getSettings?.()
    if (!unsubscribeSettings && typeof settings?.$subscribe === 'function') {
      let lastSettingsSig = getSettingsSyncSignature(settings)
      unsubscribeSettings = settings.$subscribe(() => {
        const nextSig = getSettingsSyncSignature(getSettings?.())
        if (nextSig !== lastSettingsSig) {
          lastSettingsSig = nextSig
          scheduleRuntimeSync()
        }
      })
    }
    try {
      const current = await combatApi?.getMechanicRollerStatus?.()
      if (current) store.applyStatus(current)
    } catch {
      // 非 Electron 或初始化阶段忽略
    }
    void syncMapMechanicRollerRuntime()
    const shouldPrewarmWorker = Boolean(store?.config?.enabled) && canUseGameInput('combat')
    void prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: shouldPrewarmWorker })
  }

  function disposeMapMechanicRoller() {
    if (syncTimer !== null) {
      clearTimeout(syncTimer)
      syncTimer = null
    }
    unsubscribeStore?.()
    unsubscribeStore = null
    unsubscribeSettings?.()
    unsubscribeSettings = null
    removeStatusListener?.()
    removeStatusListener = null
  }

  async function startMapMechanicRoller({
    silent = false,
    notifier: overrideNotifier = notifier,
    triggerSource = '',
    anchor = null,
    cardRegion = null,
    slotIndex = null
  } = {}) {
    if (!canUseGameInput('combat')) {
      if (!silent) overrideNotifier?.warning?.('当前服务器暂未开放玩法洗词')
      return false
    }
    const store = getStore()
    if (!store?.config?.enabled) {
      if (!silent) overrideNotifier?.warning?.('请先开启玩法洗词功能')
      return false
    }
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
      ...(triggerSource ? { triggerSource } : {}),
      ...(anchor ? { anchor } : {}),
      ...(cardRegion ? { cardRegion } : {}),
      ...(Number.isInteger(slotIndex) ? { slotIndex } : {}),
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
    if (!store?.config?.enabled) {
      notifier?.warning?.('请先开启玩法洗词功能')
      return false
    }
    return startMapMechanicRoller()
  }

  async function probeMapMechanicCard({ silent = false, notifier: overrideNotifier = notifier } = {}) {
    if (!canUseGameInput('combat')) {
      if (!silent) overrideNotifier?.warning?.('当前服务器暂未开放玩法洗词')
      return false
    }
    const store = getStore()
    if (!store?.config?.enabled) {
      if (!silent) overrideNotifier?.warning?.('请先开启玩法洗词功能')
      return false
    }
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
    shutdownMapMechanicRoller,
    setMapMechanicRollerEnabled,
    setMapMechanicCardButtonEnabled,
    syncMapMechanicRollerRuntime,
    disposeMapMechanicRoller,
    startMapMechanicRoller,
    stopMapMechanicRoller,
    toggleMapMechanicRoller,
    probeMapMechanicCard
  }
}
