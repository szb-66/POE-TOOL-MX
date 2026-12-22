/**
 * Purpose: 统一浮窗异常重试时的失败详情提取与回退决策，防止新一轮预检失败被旧失败快照覆盖。
 * Inputs: 重试前的 stoppedSnapshot、新一轮启动返回 result、以及浮窗在等待期间是否已收到新运行/新失败事件。
 * Outputs: 规范化后的 failureDetail 与用于 restoreStoppedState 的安全快照和停止原因。
 */

function normalizePosition(position) {
  if (!position || typeof position !== 'object') return null
  const x = Number(position.x)
  const y = Number(position.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

export function extractFailureDetail(payload = null) {
  if (!payload || typeof payload !== 'object') return null
  const configurationIssueId = String(payload.configurationIssueId || '').trim()
  if (!configurationIssueId) return null
  return {
    failureCode: String(payload.failureCode || payload.errorCode || payload.code || '').trim(),
    configurationIssueId,
    currency: String(payload.currency || '').trim(),
    expected: String(payload.expected || '').trim(),
    actual: String(payload.actual || '').trim(),
    position: normalizePosition(payload.position)
  }
}

export function resolveRetryFailureState({
  snapshot,
  result = null,
  currentFailureDetail = null,
  currentStopReason = '',
  receivedNewReset = false,
  receivedNewFailure = false
} = {}) {
  const errorMessage = String(result?.error?.message || result?.error || '').trim()
  const resultFailureDetail = extractFailureDetail(result) || extractFailureDetail(result?.error)
  const hasFreshRunOutcome = Boolean(resultFailureDetail || receivedNewFailure || receivedNewReset)

  if (!hasFreshRunOutcome) {
    return {
      snapshot,
      stopReason: errorMessage || snapshot?.reason || '重新启动制作失败'
    }
  }

  const nextFailureDetail = resultFailureDetail || (receivedNewFailure ? currentFailureDetail : null)
  const nextStopReason = errorMessage || (receivedNewFailure ? String(currentStopReason || '').trim() : '') || '重新启动制作失败'

  return {
    snapshot: {
      ...snapshot,
      failureDetail: nextFailureDetail,
      reason: nextStopReason
    },
    stopReason: nextStopReason
  }
}
