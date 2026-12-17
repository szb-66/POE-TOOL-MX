/**
 * Purpose: 注册全局快捷键相关的 IPC 处理器，支持前台作用域门禁
 * Inputs: shortcut (object) - 快捷键管理模块，window (object) - 窗口管理模块
 * Outputs: 注册 IPC 处理器和事件监听器，无返回值
 * Preconditions: 窗口已创建
 * Edge cases: 快捷键注册失败时返回失败状态；门禁开启且游戏未在前台时延迟注册；窗口不存在时静默处理
 * Errors: 快捷键注册失败时返回错误状态，不抛出异常
 */

import { ipcMain } from 'electron'

export function registerShortcutHandlers(shortcut, window, { onTriggered = null, onboardingTelemetry = null } = {}) {
  const {
    registerConfiguredShortcut,
    unregisterConfiguredShortcut,
    setConfiguredShortcuts,
    setScopeEnabled,
    setCaptureSuspended,
    getScopeState,
    registerGlobalShortcut,
    unregisterGlobalShortcut
  } = shortcut
  const { getMainWindow } = window
  let suspendedShortcuts = null

  const sendTriggered = (key) => {
    try {
      onTriggered?.(key)
    } catch { /* 主进程即时钩子失败不阻断渲染层分发 */ }
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('shortcut-triggered', key)
    }
  }

  // IPC: 注册全局快捷键
  ipcMain.handle('register-global-shortcut', async (_event, accelerator, callbackId) => {
    const key = callbackId || accelerator
    if (['itemContextMenu', 'mapTrackerKills'].includes(key)) return { success: false, error: '该快捷键功能已移除' }
    const result = registerConfiguredShortcut(accelerator, key, () => sendTriggered(key))
    if (!result.success) {
      try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
    }
    return { success: result.success, deferred: Boolean(result.deferred), error: result.error || '' }
  })

  // IPC: 注销全局快捷键
  ipcMain.handle('unregister-global-shortcut', async (_event, accelerator) => {
    const result = unregisterConfiguredShortcut(accelerator)
    return { success: result.success }
  })

  // IPC: 初始化快捷键（从设置中读取）
  ipcMain.handle('init-shortcuts-from-settings', async (_event, shortcuts, options = {}) => {
    const entries = Object.entries(shortcuts || {})
      .filter(([key]) => !['itemContextMenu', 'mapTrackerKills'].includes(key))
      .filter(([, accelerator]) => Boolean(accelerator))
      .map(([key, accelerator]) => ({ key, accelerator, callback: () => sendTriggered(key) }))
    const rollbackOnFailure = options?.rollbackOnFailure !== false
    const result = setConfiguredShortcuts(entries, { rollbackOnFailure })
    if (!result.success) {
      try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
    }
    return {
      ...getScopeState(),
      success: result.success,
      failed: result.failed,
      deferred: result.deferred,
      rolledBack: result.rolledBack
    }
  })

  // IPC: 切换“仅在游戏窗口前台生效”开关
  ipcMain.handle('shortcut-set-scope-enabled', (_event, enabled) => {
    const result = setScopeEnabled(enabled)
    if (!result.success) {
      try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
    }
    return { success: result.success, failed: result.failed, ...getScopeState() }
  })

  // IPC: 查询当前快捷键门禁状态
  ipcMain.handle('shortcut-get-scope-state', () => {
    return getScopeState()
  })

  ipcMain.handle('begin-shortcut-capture', () => {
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
    if (typeof setCaptureSuspended === 'function') {
      const result = setCaptureSuspended(false)
      if (result?.failed?.length > 0) {
        try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
      }
      const response = {
        success: result?.success !== false,
        failed: Array.isArray(result?.failed) ? result.failed : []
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
      try { onboardingTelemetry?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
    }
    return { success: failed.length === 0, failed }
  })
}
