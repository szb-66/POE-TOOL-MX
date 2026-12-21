import { electronApi } from '../api/electron.js'

const DEFAULT_END_SHORTCUT = 'Alt+3'

export function isAutomationLockBusyResult(result) {
  if (!result || typeof result !== 'object') return false
  if (result.busy === true || result.code === 'AUTOMATION_LOCK_BUSY') return true
  return /另一项自动化正在运行/.test(String(result.error || ''))
}

export function formatAutomationLockBusyDetail(result, emergencyStopShortcut = DEFAULT_END_SHORTCUT) {
  const stopKey = String(emergencyStopShortcut || DEFAULT_END_SHORTCUT).trim() || DEFAULT_END_SHORTCUT
  const owner = String(result?.lockOwner || '').trim()
  if (owner) {
    return `当前正在执行${owner}，请稍候或按 ${stopKey} 急停`
  }
  const rawError = String(result?.error || '').trim()
  const match = rawError.match(/另一项自动化正在运行[:：]\s*(.+)$/)
  if (match?.[1]) {
    return `当前正在执行${match[1].trim()}，请稍候或按 ${stopKey} 急停`
  }
  if (rawError) {
    return `${rawError}，请稍候或按 ${stopKey} 急停`
  }
  return `当前有其他自动化任务正在运行，请稍候或按 ${stopKey} 急停`
}

export function buildPriceCheckConfigMissingDetail(issues = []) {
  const list = Array.isArray(issues) ? issues : []
  const hasAuthOrLeague = list.length === 0 || list.some(item => {
    const id = String(item?.id || '').toLowerCase()
    const title = String(item?.title || '')
    return /auth|login|account|session|cookie|league/.test(id) || /登录|账号|赛季/.test(title)
  })
  if (hasAuthOrLeague) {
    return '查价尚未完成登录或赛季配置，请切回流放助手查看'
  }
  const firstTitle = String(list[0]?.title || '').trim()
  return firstTitle
    ? `${firstTitle}，请切回流放助手完成配置`
    : '查价尚未完成前置配置，请切回流放助手查看'
}

export function notifyGameShortcutFeedback({
  tone = 'warning',
  badge = '提示',
  title = '',
  detail = '',
  durationMs = 2800,
  force = false
} = {}, { showGameFeedback = electronApi?.shortcut?.showGameFeedback } = {}) {
  const normalizedTitle = String(title || '').trim()
  const normalizedDetail = String(detail || '').trim()
  if (!normalizedTitle && !normalizedDetail) return Promise.resolve({ shown: false })
  if (typeof showGameFeedback !== 'function') return Promise.resolve({ shown: false })
  return Promise.resolve(showGameFeedback({
    tone,
    badge,
    title: normalizedTitle || normalizedDetail,
    detail: normalizedDetail,
    durationMs,
    force: Boolean(force)
  })).catch(() => ({ shown: false }))
}
