/**
 * Purpose: 注册全局快捷键相关的 IPC 处理器，支持前台作用域门禁、结构化冲突明细透传与会话级遥测去重
 * Inputs: shortcut (object) - 快捷键管理模块，window (object) - 窗口管理模块
 * Outputs: 注册 IPC 处理器和事件监听器，无返回值
 * Preconditions: 窗口已创建
 * Edge cases: 快捷键注册失败时返回失败状态与 failedDetails；门禁开启且游戏未在前台时延迟注册；窗口不存在时静默处理
 * Errors: 快捷键注册失败时返回错误状态，不抛出异常
 */

import { ipcMain } from 'electron'
import { isDefaultShortcutAccelerator } from '../onboardingTelemetry/shortcutRegistration.js'

export function registerShortcutHandlers(
  shortcut,
  window,
  {
    onTriggered = null,
    onboardingTelemetry = null,
    shortcutFailureTracker = null,
    elevatedHotkeyEnsurer = null,
    mechanicFeedbackOverlay = null
  } = {}
) {
  const {
    registerConfiguredShortcut,
    unregisterConfiguredShortcut,
    setConfiguredShortcuts,
    setScopeEnabled,
    setCaptureSuspended,
    getScopeState,
    registerGlobalShortcut,
    unregisterGlobalShortcut,
    probeShortcutAvailability
  } = shortcut
  const { getMainWindow } = window
  let suspendedShortcuts = null
  let activeCaptureCleanup = null
  const localReportedFailures = new Map()

  const clearActiveCaptureWatch = () => {
    if (typeof activeCaptureCleanup === 'function') {
      const cleanup = activeCaptureCleanup
      activeCaptureCleanup = null
      try { cleanup() } catch { /* ignore */ }
    }
  }

  const releaseCaptureSuspension = ({ broadcast = false } = {}) => {
    clearActiveCaptureWatch()
    if (typeof setCaptureSuspended === 'function') {
      const wasSuspended = Boolean(getScopeState?.()?.captureSuspended)
      const result = setCaptureSuspended(false)
      if (result?.failed?.length > 0) {
        recordShortcutFailure(result, 'shortcut_scope')
      }
      if (broadcast && wasSuspended) broadcastScopeState()
      const response = {
        success: result?.success !== false,
        failed: Array.isArray(result?.failed) ? result.failed : [],
        failedDetails: Array.isArray(result?.failedDetails) ? result.failedDetails : []
      }
      if (Array.isArray(result?.deferred) && result.deferred.length > 0) {
        response.deferred = result.deferred
      }
      return response
    }
    if (!suspendedShortcuts) return { success: true, failed: [] }
    const toRestore = suspendedShortcuts
    suspendedShortcuts = null
    const scope = getScopeState?.() || {}
    const scopeEnabled = scope.enabled ?? scope.scopeEnabled
    const scopeAvailable = scope.available ?? scope.scopeAvailable
    const shouldRegisterNow = !scopeEnabled || !scopeAvailable || scope.gameForeground
    if (!shouldRegisterNow) {
      // 门禁开启且游戏未在前台时，绝不绕过前台门禁强行恢复全局注册
      return { success: true, failed: [], deferred: [...toRestore.keys()] }
    }
    const failed = []
    toRestore.forEach((callback, accelerator) => {
      if (!registerGlobalShortcut(accelerator, callback)) failed.push(accelerator)
    })
    if (failed.length > 0) {
      recordShortcutFailure({ failed }, 'shortcut_scope')
    }
    if (broadcast) broadcastScopeState()
    return { success: failed.length === 0, failed }
  }

  const watchCaptureSender = (sender) => {
    clearActiveCaptureWatch()
    if (!sender || typeof sender.once !== 'function') return
    const onSenderInterrupted = () => {
      releaseCaptureSuspension({ broadcast: true })
    }
    const events = ['did-start-loading', 'render-process-gone', 'destroyed']
    for (const eventName of events) {
      sender.once(eventName, onSenderInterrupted)
    }
    activeCaptureCleanup = () => {
      if (typeof sender.removeListener !== 'function') return
      for (const eventName of events) {
        try { sender.removeListener(eventName, onSenderInterrupted) } catch { /* ignore */ }
      }
    }
  }

  const broadcastScopeState = () => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed?.() && typeof getScopeState === 'function') {
      mainWindow.webContents?.send?.('shortcut-scope-changed', {
        ...getScopeState(),
        retrying: false
      })
    }
  }

  const maybeEnsureElevatedHotkeys = (source) => {
    if (!elevatedHotkeyEnsurer || typeof elevatedHotkeyEnsurer.ensureForForeground !== 'function') return
    const scope = getScopeState?.() || {}
    if (
      scope.gameForeground === true
      && !scope.captureSuspended
      && Array.isArray(scope.intended)
      && scope.intended.length > 0
    ) {
      void elevatedHotkeyEnsurer.ensureForForeground({
        gameForeground: true,
        gamePid: scope.processId,
        source
      })
    }
  }

  const recordShortcutFailure = (result, operation = 'shortcut_registration') => {
    if (shortcutFailureTracker && typeof shortcutFailureTracker.recordConfirmedFailure === 'function') {
      shortcutFailureTracker.recordConfirmedFailure(result, { operation, recordDiagnostics: false })
      return
    }
    const details = Array.isArray(result?.failedDetails) && result.failedDetails.length > 0
      ? result.failedDetails
      : (Array.isArray(result?.failed) ? result.failed.map(acc => ({ key: '', accelerator: acc })) : [])
    const normalized = details.length > 0
      ? details
      : [{ key: '', accelerator: String(result?.accelerator || 'unknown') }]
    const newItems = []
    for (const item of normalized) {
      const sig = `${String(item?.key || '')}::${String(item?.accelerator || '').toLowerCase()}`
      if (!localReportedFailures.has(sig)) {
        localReportedFailures.set(sig, true)
        newItems.push(item)
      }
    }
    if (newItems.length > 0) {
      try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
      for (const item of newItems) {
        const itemKey = String(item?.key || '').trim()
        try {
          onboardingTelemetry?.recordShortcutRegistrationFailure?.({
            featureKey: itemKey,
            reason: item?.reason || 'occupied',
            isDefaultKey: isDefaultShortcutAccelerator(itemKey, item?.accelerator)
          })
        } catch { /* ignore telemetry failure */ }
      }
    }
  }

  // 只在失败时回传序号和枚举。保留有限的最近分发记录，淘汰或缺少回执均不推断失败。
  const recentTriggers = new Map()
  let sequence = 0
  ipcMain.handle('diagnostic-shortcut-trigger', (event, id, reason) => {
    if (!['handler_missing', 'handler_exception', 'dispatch_failed'].includes(reason)) return
    const trigger = recentTriggers.get(id)
    if (!trigger) return
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) trigger(reason)
  })

  const sendTriggered = (key) => {
    const id = ++sequence
    let reported = false
    const fail = reason => {
      if (reported) return
      reported = true
      recentTriggers.delete(id)
      try { onboardingTelemetry?.recordShortcutTriggerFailure?.(key, reason) } catch { /* 不影响原有分发 */ }
    }
    const isCancellationError = (error) => (
      error === 'cancel'
      || error === 'close'
      || error?.name === 'AbortError'
      || error?.canceled === true
      || error?.cancelled === true
      || ['CANCELED', 'CANCELLED', 'EMERGENCY_STOPPED', 'ERR_CANCELED', 'ABORT_ERR'].includes(error?.code || error?.error?.code)
    )
    let handledInMain = false
    try {
      const hook = onTriggered?.(key)
      if (hook && typeof hook === 'object' && hook.handled === true) {
        handledInMain = true
        if (hook.error && !isCancellationError(hook.error)) {
          fail('dispatch_failed')
        } else if (hook.promise?.then) {
          Promise.resolve(hook.promise).catch((error) => {
            if (!isCancellationError(error)) fail('dispatch_failed')
          })
        }
      } else if (hook?.then) {
        Promise.resolve(hook).catch((error) => {
          if (!isCancellationError(error)) fail('dispatch_failed')
        })
      }
    } catch (error) {
      if (!isCancellationError(error)) fail('dispatch_failed')
    }
    if (handledInMain) return
    try {
      const mainWindow = getMainWindow()
      // Electron 窗口销毁后，仅访问 webContents 属性就可能抛错。
      const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null
      if (!target || target.isDestroyed?.() || target.isCrashed?.()) {
        fail('target_unavailable')
        return
      }
      if (!reported && onboardingTelemetry?.recordShortcutTriggerFailure) {
        if (recentTriggers.size >= 512) recentTriggers.delete(recentTriggers.keys().next().value)
        recentTriggers.set(id, fail)
      }
      target.send('shortcut-triggered', key, id)
    } catch { fail('dispatch_failed') }
  }

  // IPC: 注册全局快捷键
  ipcMain.handle('register-global-shortcut', async (_event, accelerator, callbackId) => {
    const key = callbackId || accelerator
    if (['itemContextMenu', 'mapTrackerKills', 'mechanicRollProbe'].includes(key)) return { success: false, error: '该快捷键功能已移除' }
    const rawResult = registerConfiguredShortcut(accelerator, key, () => sendTriggered(key))
    const result = rawResult?.pendingSync ? await rawResult.pendingSync : rawResult
    if (!result.success) {
      recordShortcutFailure({
        failed: result.failed || [result.accelerator || accelerator],
        failedDetails: result.failedDetails || [{ key, accelerator: result.accelerator || accelerator, reason: result.reason || 'occupied' }]
      })
    }
    broadcastScopeState()
    if (result.success) maybeEnsureElevatedHotkeys('register-shortcut')
    return {
      success: result.success,
      deferred: Boolean(result.deferred),
      error: result.error || '',
      reason: result.reason || '',
      failed: Array.isArray(result.failed) ? result.failed : (result.success ? [] : [result.accelerator || accelerator]),
      failedDetails: Array.isArray(result.failedDetails) ? result.failedDetails : []
    }
  })

  // IPC: 注销全局快捷键
  ipcMain.handle('unregister-global-shortcut', async (_event, accelerator) => {
    const result = unregisterConfiguredShortcut(accelerator)
    broadcastScopeState()
    if (result.success) maybeEnsureElevatedHotkeys('register-shortcut')
    return { success: result.success }
  })

  // IPC: 初始化快捷键（从设置中读取）
  ipcMain.handle('init-shortcuts-from-settings', async (_event, shortcuts, options = {}) => {
    // 渲染层重新初始化或提交快捷键配置时，清除可能因页面重载/HMR 残留的录制暂挂标记
    if (activeCaptureCleanup || getScopeState?.()?.captureSuspended) {
      releaseCaptureSuspension({ broadcast: false })
    }
    const entries = Object.entries(shortcuts || {})
      .filter(([key]) => !['itemContextMenu', 'mapTrackerKills', 'mechanicRollProbe'].includes(key))
      .filter(([, accelerator]) => Boolean(accelerator))
      .map(([key, accelerator]) => ({ key, accelerator, callback: () => sendTriggered(key) }))
    const rollbackOnFailure = options?.rollbackOnFailure !== false
    const silent = options?.silent === true
    const targetKey = typeof options?.targetKey === 'string' ? options.targetKey.trim() : ''
    const rawResult = targetKey
      ? setConfiguredShortcuts(entries, { rollbackOnFailure, targetKey })
      : setConfiguredShortcuts(entries, { rollbackOnFailure })
    const result = rawResult?.pendingSync ? await rawResult.pendingSync : rawResult
    if (!result.success && !silent) {
      recordShortcutFailure(result)
    }
    if (entries.length > 0) maybeEnsureElevatedHotkeys('init-shortcuts')
    return {
      ...getScopeState(),
      success: result.success,
      failed: result.failed,
      failedDetails: Array.isArray(result.failedDetails) ? result.failedDetails : [],
      deferred: result.deferred,
      rolledBack: result.rolledBack
    }
  })

  // IPC: 静默探测备选快捷键在当前 OS 的可用性（不记 SHORTCUT_FAILED 遥测，不改写冲突态）
  ipcMain.handle('shortcut-probe-availability', (_event, accelerator) => {
    if (typeof probeShortcutAvailability === 'function') {
      return probeShortcutAvailability(accelerator)
    }
    return { available: true, reason: '', accelerator: String(accelerator || '').trim() }
  })

  // IPC: 切换“仅在游戏窗口前台生效”开关
  ipcMain.handle('shortcut-set-scope-enabled', (_event, enabled) => {
    const result = setScopeEnabled(enabled)
    if (!result.success) {
      recordShortcutFailure(result, 'shortcut_scope')
    }
    return {
      ...getScopeState(),
      success: result.success,
      failed: result.failed,
      failedDetails: Array.isArray(result.failedDetails) ? result.failedDetails : []
    }
  })

  // IPC: 查询当前快捷键门禁状态
  ipcMain.handle('shortcut-get-scope-state', () => {
    return getScopeState()
  })

  ipcMain.handle('begin-shortcut-capture', (event) => {
    watchCaptureSender(event?.sender)
    if (typeof setCaptureSuspended === 'function') {
      setCaptureSuspended(true)
      return { success: true }
    }
    if (suspendedShortcuts) return { success: true }
    suspendedShortcuts = new Map(shortcut.getRegisteredShortcuts())
    suspendedShortcuts.forEach((_callback, accelerator) => unregisterGlobalShortcut(accelerator))
    return { success: true }
  })

  ipcMain.handle('end-shortcut-capture', () => {
    return releaseCaptureSuspension({ broadcast: false })
  })

  // IPC: 游戏前台热键拦截/报错的非抢焦游戏内轻提示（纯展示浮窗，绝不抢占游戏焦点）
  ipcMain.handle('shortcut-show-game-feedback', (_event, payload = {}) => {
    try {
      if (!mechanicFeedbackOverlay || typeof mechanicFeedbackOverlay.showGameNotice !== 'function') {
        return { shown: false, reason: 'overlay_unavailable' }
      }
      const scope = getScopeState?.() || {}
      const mainWindow = getMainWindow?.()
      const mainFocused = Boolean(mainWindow && !mainWindow.isDestroyed?.() && mainWindow.isFocused?.())
      const shouldShow = Boolean(
        payload?.force === true
        || scope.gameForeground === true
        || (scope.available === false && !mainFocused)
      )
      if (!shouldShow) {
        return { shown: false, reason: 'not_foreground' }
      }
      const badge = String(payload?.badge ?? '提示').slice(0, 32)
      const title = String(payload?.title || '').slice(0, 200)
      const detail = String(payload?.detail || '').slice(0, 400)
      const sessionId = mechanicFeedbackOverlay.showGameNotice({
        tone: payload?.tone || 'warning',
        badge,
        title,
        detail,
        durationMs: payload?.durationMs || 2800
      })
      return { shown: Boolean(sessionId), sessionId: sessionId || null }
    } catch {
      return { shown: false, reason: 'overlay_error' }
    }
  })
}
