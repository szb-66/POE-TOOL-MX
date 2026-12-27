/**
 * Purpose: 管理员权限游戏下的冷启动高权限热键宿主自动保障器。
 * Inputs: broker（ElevatedAutomationBroker）、shortcuts（shortcutManager）、showToast（游戏内非抢焦轻提示回调）、isShuttingDown。
 * Outputs: 单飞 ensureForForeground() 保障方法与状态查询/清理接口。
 * Preconditions: 仅在主进程非管理员、存在已配置全局快捷键且游戏窗口位于前台时触发按需探测与提权连接。
 * Edge cases: 用户在 UAC 取消（1223 / USER_CANCELLED）后按游戏 PID 静默抑制自动重弹并仅提示一次，直到游戏重启更换新 PID 或用户手动建立连接。
 * Errors: 提权失败/取消不抛未捕获异常，统一返回结构化结果。
 */

export const UAC_CANCELLED_GAME_NOTICE =
  '游戏以管理员权限运行，未授权提权时部分全局快捷键与自动操作会被系统拦截；重新点击功能并在弹窗中点“是”，或以管理员身份运行流放助手即可恢复'

export function isUacCancelledError(error) {
  if (!error) return false
  if (error.code === 'ELEVATION_CANCELLED') return true
  if (error.details?.reason === 'USER_CANCELLED') return true
  if (Number(error.details?.winError) === 1223) return true
  if (Number(error.code ?? error.errno) === 1223) return true
  return false
}

function normalizePid(value) {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0
}

function resolveIntendedCount(shortcuts, scope) {
  if (Array.isArray(scope?.intended)) return scope.intended.length
  const intended = shortcuts?.getIntendedShortcuts?.()
  if (intended && typeof intended.size === 'number') return intended.size
  return 0
}

export function createElevatedHotkeyEnsurer({
  broker = null,
  shortcuts = null,
  showToast = null,
  onElevationBlocked = null,
  isShuttingDown = () => false,
  getGamePid = null
} = {}) {
  let inFlightPromise = null
  let lastObservedGamePid = 0
  let suppressedPidKey = null
  let suppressedReason = ''

  const onBrokerConnected = () => {
    suppressedPidKey = null
    suppressedReason = ''
  }
  if (typeof broker?.on === 'function') {
    broker.on('connected', onBrokerConnected)
  }

  function resolvePidKey(rawPid) {
    return rawPid > 0 ? `pid:${rawPid}` : 'unknown'
  }

  function ensureForForeground({ gameForeground = undefined, gamePid = undefined, source = 'foreground' } = {}) {
    if (isShuttingDown?.()) {
      return Promise.resolve({ action: 'skipped', reason: 'shutting_down', source })
    }
    if (!broker || typeof broker.shouldUseElevatedHost !== 'function' || typeof broker.ensureConnected !== 'function') {
      return Promise.resolve({ action: 'skipped', reason: 'no_broker', source })
    }
    if (broker.hasActiveConnection?.()) {
      return Promise.resolve({ action: 'skipped', reason: 'already_connected', source })
    }

    const scope = shortcuts?.getScopeState?.() || {}
    const effectiveForeground = typeof gameForeground === 'boolean'
      ? gameForeground
      : Boolean(scope.gameForeground)
    if (!effectiveForeground) {
      return Promise.resolve({ action: 'skipped', reason: 'not_foreground', source })
    }
    if (scope.captureSuspended) {
      return Promise.resolve({ action: 'skipped', reason: 'capture_suspended', source })
    }
    if (resolveIntendedCount(shortcuts, scope) <= 0) {
      return Promise.resolve({ action: 'skipped', reason: 'no_shortcuts', source })
    }

    const rawPid = normalizePid(gamePid ?? scope.processId ?? getGamePid?.() ?? 0)
    if (rawPid > 0 && lastObservedGamePid > 0 && rawPid !== lastObservedGamePid) {
      broker.clearStandardGameElevationCache?.()
    }
    if (rawPid > 0) {
      lastObservedGamePid = rawPid
    }

    const pidKey = resolvePidKey(rawPid)
    if (suppressedPidKey && suppressedPidKey === pidKey) {
      return Promise.resolve({
        action: 'suppressed',
        reason: suppressedReason || 'uac_cancelled_for_pid',
        gamePid: rawPid,
        source
      })
    }

    if (inFlightPromise) {
      return inFlightPromise
    }

    const task = (async () => {
      try {
        if (typeof broker.isCurrentProcessElevated === 'function' && await broker.isCurrentProcessElevated()) {
          return { action: 'skipped', reason: 'already_elevated', gamePid: rawPid, source }
        }
        if (isShuttingDown?.()) {
          return { action: 'skipped', reason: 'shutting_down', gamePid: rawPid, source }
        }
        if (broker.hasActiveConnection?.()) {
          return { action: 'skipped', reason: 'already_connected', gamePid: rawPid, source }
        }

        const needsElevated = await broker.shouldUseElevatedHost()
        if (!needsElevated) {
          return { action: 'skipped', reason: 'standard_game', gamePid: rawPid, source }
        }

        if (isShuttingDown?.()) {
          return { action: 'skipped', reason: 'shutting_down', gamePid: rawPid, source }
        }
        if (broker.hasActiveConnection?.()) {
          return { action: 'skipped', reason: 'already_connected', gamePid: rawPid, source }
        }

        const latestScope = shortcuts?.getScopeState?.()
        if (latestScope) {
          if (latestScope.gameForeground === false) {
            return { action: 'skipped', reason: 'left_foreground', gamePid: rawPid, source }
          }
          if (latestScope.captureSuspended === true) {
            return { action: 'skipped', reason: 'capture_suspended', gamePid: rawPid, source }
          }
          if (resolveIntendedCount(shortcuts, latestScope) <= 0) {
            return { action: 'skipped', reason: 'no_shortcuts', gamePid: rawPid, source }
          }
        }

        if (suppressedPidKey && suppressedPidKey === pidKey) {
          return {
            action: 'suppressed',
            reason: suppressedReason || 'uac_cancelled_for_pid',
            gamePid: rawPid,
            source
          }
        }

        await broker.ensureConnected()
        suppressedPidKey = null
        suppressedReason = ''
        return { action: 'connected', gamePid: rawPid, source }
      } catch (error) {
        if (isUacCancelledError(error)) {
          suppressedPidKey = pidKey
          suppressedReason = 'uac_cancelled_for_pid'
          try {
            showToast?.({
              tone: 'warning',
              badge: '权限受限',
              title: '未授权高权限热键宿主',
              detail: UAC_CANCELLED_GAME_NOTICE,
              durationMs: 4500
            })
          } catch { /* 游戏内提示失败不影响主流程 */ }
          return { action: 'cancelled', reason: 'uac_cancelled', gamePid: rawPid, source }
        }
        if (error?.code === 'ELEVATION_BLOCKED_BY_AV') {
          suppressedPidKey = pidKey
          suppressedReason = 'elevation_blocked_for_pid'
          try { onElevationBlocked?.('av_blocked') } catch { /* ignore telemetry failure */ }
          return { action: 'blocked', reason: 'elevation_blocked_by_av', gamePid: rawPid, source }
        }
        if (['ELEVATED_BROKER_CLOSED', 'ELEVATED_RUNTIME_UNAVAILABLE'].includes(error?.code)) {
          try { onElevationBlocked?.(error.code) } catch { /* ignore telemetry failure */ }
        }
        return {
          action: 'failed',
          reason: String(error?.code || 'ensure_failed'),
          error: String(error?.message || error || ''),
          gamePid: rawPid,
          source
        }
      }
    })().finally(() => {
      if (inFlightPromise === task) inFlightPromise = null
    })

    inFlightPromise = task
    return task
  }

  function getState() {
    return {
      inFlight: Boolean(inFlightPromise),
      lastObservedGamePid,
      suppressedPidKey,
      suppressedReason
    }
  }

  function resetSuppression() {
    suppressedPidKey = null
    suppressedReason = ''
  }

  function dispose() {
    if (typeof broker?.removeListener === 'function') {
      broker.removeListener('connected', onBrokerConnected)
    }
  }

  return {
    ensureForForeground,
    getState,
    resetSuppression,
    dispose
  }
}
