/**
 * Purpose: 快捷键注册失败的会话级遥测去重、诊断防刷屏与瞬时失败延迟重试自愈协调器。
 * Inputs: shortcuts (manager), onboardingTelemetry, diagnosticEvents, getMainWindow, timer helpers
 * Outputs: 会话级失败上报器与瞬时失败延迟重试控制器
 * Edge cases:
 *  - 同一会话对同一 (key, accelerator) 仅首次确认失败时记录 1 次 SHORTCUT_FAILED
 *  - 前台切换或休眠/锁屏恢复时的瞬时失败在短暂延迟后自动重试，自愈成功则不报错且不记 SHORTCUT_FAILED
 *  - 游戏离开前台、进入快捷键录制、修改配置或应用退出时自动取消待执行重试，防止陈旧回调污染状态
 */

import { isDefaultShortcutAccelerator } from '../onboardingTelemetry/shortcutRegistration.js'

function normalizeFailureDetails(result = {}) {
  if (Array.isArray(result?.failedDetails) && result.failedDetails.length > 0) {
    return result.failedDetails
      .map(item => ({
        key: String(item?.key || '').trim(),
        accelerator: String(item?.accelerator || '').trim(),
        reason: String(item?.reason || 'occupied').trim() || 'occupied'
      }))
      .filter(item => item.accelerator)
  }
  if (Array.isArray(result?.failed) && result.failed.length > 0) {
    return result.failed
      .map(item => {
        if (typeof item === 'string') {
          return { key: '', accelerator: item.trim(), reason: 'occupied' }
        }
        return {
          key: String(item?.key || '').trim(),
          accelerator: String(item?.accelerator || '').trim(),
          reason: String(item?.reason || 'occupied').trim() || 'occupied'
        }
      })
      .filter(item => item.accelerator)
  }
  return []
}

export function shortcutFailureSignature(detail = {}) {
  const key = String(detail?.key || '').trim()
  const accelerator = String(detail?.accelerator || '').trim().toLowerCase()
  if (!accelerator) return ''
  return `${key}::${accelerator}`
}

/**
 * 会话级快捷键失败上报协调器：
 * 对同一 (feature/key, accelerator) 仅在首次确认失败时记 1 次 SHORTCUT_FAILED 与诊断事件，
 * 消除 Alt+Tab 反复切屏导致的失真计数。
 */
export function createShortcutFailureTracker({
  onboardingTelemetry = null,
  diagnosticEvents = null
} = {}) {
  const reportedTelemetry = new Set()
  const reportedDiagnostics = new Set()

  function hasReportedAll(result) {
    const details = normalizeFailureDetails(result)
    if (!details.length) return true
    return details.every(item => reportedTelemetry.has(shortcutFailureSignature(item)))
  }

  function recordConfirmedFailure(result, { operation = 'shortcut_scope', recordDiagnostics = true } = {}) {
    const details = normalizeFailureDetails(result)
    if (!details.length) return { recordedTelemetry: false, recordedDiagnostics: false, newDetails: [] }

    const newTelemetryDetails = []
    for (const item of details) {
      const sig = shortcutFailureSignature(item)
      if (!sig || reportedTelemetry.has(sig)) continue
      reportedTelemetry.add(sig)
      newTelemetryDetails.push(item)
    }

    let recordedTelemetry = false
    if (newTelemetryDetails.length > 0) {
      try {
        onboardingTelemetry?.recordError?.('SHORTCUT_FAILED')
        recordedTelemetry = true
      } catch {
        /* ignore telemetry failure */
      }
      for (const item of newTelemetryDetails) {
        try {
          onboardingTelemetry?.recordShortcutRegistrationFailure?.({
            featureKey: item.key,
            reason: item.reason,
            isDefaultKey: isDefaultShortcutAccelerator(item.key, item.accelerator)
          })
        } catch {
          /* ignore telemetry failure */
        }
      }
    }

    let recordedDiagnostics = false
    if (recordDiagnostics && diagnosticEvents?.record) {
      const newDiagDetails = []
      for (const item of details) {
        const sig = `${operation}::${shortcutFailureSignature(item)}`
        if (reportedDiagnostics.has(sig)) continue
        reportedDiagnostics.add(sig)
        newDiagDetails.push(item)
      }
      if (newDiagDetails.length > 0) {
        recordedDiagnostics = true
        void diagnosticEvents.record({
          area: 'shortcuts',
          operation,
          outcome: 'failed',
          reasonCode: 'shortcut_registration_failed',
          metadata: { failed: newDiagDetails.map(item => item.accelerator) }
        })
      }
    }

    return {
      recordedTelemetry,
      recordedDiagnostics,
      newDetails: newTelemetryDetails
    }
  }

  return {
    hasReportedAll,
    recordConfirmedFailure,
    getReportedSignatures: () => [...reportedTelemetry]
  }
}

/**
 * 瞬时失败延迟重试协调器：
 * 单队列防重入，在游戏前台切换或系统休眠/锁屏恢复后遭遇瞬时注册失败时延迟自动重试一次。
 */
export function createShortcutRetryController({
  shortcuts,
  failureTracker = null,
  getMainWindow = () => null,
  isShuttingDown = () => false,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  defaultRetryDelayMs = 800
} = {}) {
  let retryTimer = null
  let retryGeneration = 0

  function broadcastScopeState(extra = {}) {
    const mainWindow = getMainWindow?.()
    if (!mainWindow || mainWindow.isDestroyed?.()) return
    const state = shortcuts?.getScopeState?.() || {}
    mainWindow.webContents?.send?.('shortcut-scope-changed', {
      ...state,
      ...extra
    })
  }

  function isScopeStillActive(state) {
    if (!state || typeof state !== 'object') return false
    if (state.captureSuspended) return false
    return !state.enabled || !state.available || Boolean(state.gameForeground)
  }

  function cancelPendingRetry() {
    retryGeneration += 1
    if (retryTimer) {
      clearTimer(retryTimer)
      retryTimer = null
    }
  }

  function handleScopeAttemptResult(result, {
    retryDelayMs = defaultRetryDelayMs,
    operation = 'shortcut_scope',
    allowRetry = true
  } = {}) {
    cancelPendingRetry()
    const failedDetails = normalizeFailureDetails(result)
    if (result?.success !== false || failedDetails.length === 0) {
      broadcastScopeState({ retrying: false })
      return { status: 'succeeded', retrying: false }
    }

    // 已经在本会话确认过的冲突或本轮已为重试结果，不再反复等待重试，立即广播当前状态（去重器确保不重复记遥测）
    const alreadyKnown = Boolean(failureTracker?.hasReportedAll?.(result))
    const currentState = shortcuts?.getScopeState?.() || {}
    const shouldRetry = allowRetry && !result?.isRetry && !alreadyKnown && retryDelayMs > 0 && isScopeStillActive(currentState)

    if (!shouldRetry) {
      broadcastScopeState({ retrying: false })
      failureTracker?.recordConfirmedFailure?.(result, { operation })
      return { status: 'confirmed_failed', retrying: false }
    }

    // 瞬时失败保护：先标记 retrying: true 广播（渲染层不弹窗打扰，也不记 SHORTCUT_FAILED）
    broadcastScopeState({ retrying: true })
    const expectedGeneration = retryGeneration
    const expectedRevision = currentState.revision

    retryTimer = setTimer(() => {
      retryTimer = null
      if (isShuttingDown() || expectedGeneration !== retryGeneration) return
      const latestState = shortcuts?.getScopeState?.() || {}
      if (!isScopeStillActive(latestState)) return
      if (expectedRevision !== undefined && latestState.revision !== undefined && latestState.revision !== expectedRevision) {
        return
      }

      const retryResult = typeof shortcuts?.retryFailedShortcuts === 'function'
        ? shortcuts.retryFailedShortcuts()
        : (shortcuts?.reregisterActive?.() || { success: true, failed: [], failedDetails: [] })

      if (retryResult?.skipped) return
      if (retryResult?.pending) return
      broadcastScopeState({ retrying: false })
      if (retryResult?.success === false) {
        failureTracker?.recordConfirmedFailure?.(retryResult, { operation })
      }
    }, retryDelayMs)
    retryTimer?.unref?.()

    return { status: 'retrying', retrying: true }
  }

  return {
    cancelPendingRetry,
    broadcastScopeState,
    handleScopeAttemptResult
  }
}
