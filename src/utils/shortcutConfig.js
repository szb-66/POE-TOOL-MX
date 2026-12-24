import { isReservedItemCopyAccelerator } from './shortcutValidator.js'
import { canonicalAcceleratorSignature, toElectronAccelerator } from '../../shared/electronAccelerator.js'

export const DEFAULT_GLOBAL_SHORTCUTS = Object.freeze({
  itemStart: '',
  mapStart: '',
  end: 'Alt+3',
  portal: '',
  mechanicRollStart: '',
  storyPrevious: '',
  storyNext: '',
  storyTimerToggle: '',
  priceCheck: '',
})

export const SHORTCUT_LABELS = Object.freeze({
  itemStart: '制作开始',
  mapStart: '地图开始',
  end: '全局紧急停止',
  portal: '一键回城',
  mechanicRollStart: '玩法洗词启停',
  storyPrevious: '剧情上一步',
  storyNext: '剧情下一步',
  storyTimerToggle: '剧情计时启停',
  priceCheck: '查价'
})

export const resolveShortcutLabel = (key, { serverLabel = '' } = {}) => {
  const normalized = String(key || '').trim()
  if (normalized === 'priceCheck' && serverLabel) return `${serverLabel}查价`
  return SHORTCUT_LABELS[normalized] || normalized || '快捷键'
}

export const normalizeGlobalShortcutValue = (value) => (
  typeof value === 'string' ? value.trim() : ''
)

export const normalizeGlobalShortcutSettings = (settings = {}) => {
  const normalized = {}
  for (const key of Object.keys(DEFAULT_GLOBAL_SHORTCUTS)) {
    normalized[key] = normalizeGlobalShortcutValue(settings?.[key])
  }
  return normalized
}

export const mergeGlobalShortcutSettings = (saved = {}) => {
  const merged = { ...DEFAULT_GLOBAL_SHORTCUTS }
  for (const key of Object.keys(DEFAULT_GLOBAL_SHORTCUTS)) {
    if (!Object.hasOwn(saved || {}, key)) continue
    const normalized = normalizeGlobalShortcutValue(saved[key])
    if (key === 'priceCheck' && isReservedItemCopyAccelerator(normalized)) {
      merged[key] = ''
      continue
    }
    merged[key] = key === 'end' && !normalized
      ? DEFAULT_GLOBAL_SHORTCUTS.end
      : normalized
  }
  return merged
}

export const dispatchShortcutAction = (id, handlers, reportFailure) => {
  const handler = handlers && Object.hasOwn(handlers, id) ? handlers[id] : null
  if (typeof handler !== 'function') {
    reportFailure?.('handler_missing')
    return false
  }
  // 业务结果（包括 false、失败对象和引导弹窗）不代表触发异常。仅观察逃出处理函数的异常。
  const onException = error => {
    if (error === 'cancel' || error === 'close' || error?.name === 'AbortError' ||
        error?.canceled || error?.cancelled || error?.success === false ||
        ['EMERGENCY_STOPPED', 'ERR_CANCELED', 'ABORT_ERR'].includes(error?.code || error?.error?.code)) return
    reportFailure?.('handler_exception')
  }
  try {
    const result = handler()
    if (result?.then) Promise.resolve(result).catch(onException)
  } catch (error) {
    onException(error)
  }
  return true
}

export const resolveShortcutScopeHealth = (state = {}) => {
  const failed = Array.isArray(state.failed)
    ? state.failed.map(value => String(value || '').trim()).filter(Boolean)
    : []
  if (!failed.length) return { status: 'ready', error: '', failed: [] }

  const names = failed.join('、')
  const registered = Array.isArray(state.registered) ? state.registered : []
  return state.partialFailure === true || registered.length > 0
    ? { status: 'attention', error: `部分快捷键注册失败：${names}；其余快捷键可用`, failed }
    : { status: 'error', error: `全局快捷键注册失败：${names}`, failed }
}

function findKeyByAccelerator(accelerator, globalShortcuts = {}) {
  const targetSig = canonicalAcceleratorSignature(accelerator)
  const targetNorm = String(toElectronAccelerator(accelerator) || accelerator || '').trim().toLowerCase()
  for (const [key, value] of Object.entries(globalShortcuts || {})) {
    if (typeof value !== 'string' || !value.trim()) continue
    if (
      canonicalAcceleratorSignature(value) === targetSig ||
      String(toElectronAccelerator(value) || value).trim().toLowerCase() === targetNorm
    ) {
      return key
    }
  }
  return ''
}

export const SAFE_ALTERNATIVE_SHORTCUT_POOLS = Object.freeze({
  end: Object.freeze(['Alt+4', 'Alt+5', 'Alt+Shift+3', 'F9', 'F10', 'Ctrl+Alt+3', 'Alt+6', 'F11']),
  priceCheck: Object.freeze(['Alt+D', 'Alt+G', 'Alt+Q', 'F6', 'F7', 'Alt+Shift+D', 'Ctrl+Alt+D']),
  itemStart: Object.freeze(['Alt+1', 'Alt+2', 'F7', 'F8', 'Alt+Shift+1', 'Ctrl+Alt+1']),
  mapStart: Object.freeze(['Alt+2', 'Alt+6', 'F8', 'F9', 'Alt+Shift+2', 'Ctrl+Alt+2']),
  portal: Object.freeze(['Alt+X', 'Alt+Z', 'Alt+C', 'F5', 'F6', 'Alt+Shift+X']),
  mechanicRollStart: Object.freeze(['Alt+R', 'Alt+T', 'F7', 'F8', 'Alt+Shift+R', 'Ctrl+Alt+R']),
  storyPrevious: Object.freeze(['Alt+Left', 'Alt+PageUp', 'F6', 'Ctrl+Alt+Left']),
  storyNext: Object.freeze(['Alt+Right', 'Alt+PageDown', 'F7', 'Ctrl+Alt+Right']),
  storyTimerToggle: Object.freeze(['Alt+0', 'Alt+9', 'F8', 'Alt+Shift+0'])
})

const FALLBACK_SAFE_SHORTCUT_POOL = Object.freeze(['Alt+7', 'Alt+8', 'Alt+9', 'F9', 'F10', 'F11'])

export function getSafeAlternativeShortcuts(featureKey, currentShortcuts = {}, failedAccelerators = []) {
  const key = String(featureKey || '').trim()
  const pool = SAFE_ALTERNATIVE_SHORTCUT_POOLS[key] || FALLBACK_SAFE_SHORTCUT_POOL
  const blockedSignatures = new Set()

  for (const [configuredKey, value] of Object.entries(currentShortcuts || {})) {
    if (typeof value !== 'string' || !value.trim()) continue
    const sig = canonicalAcceleratorSignature(value)
    if (sig) blockedSignatures.add(sig)
    if (configuredKey === key && sig) blockedSignatures.add(sig)
  }

  for (const failed of Array.isArray(failedAccelerators) ? failedAccelerators : []) {
    if (typeof failed !== 'string' || !failed.trim()) continue
    const sig = canonicalAcceleratorSignature(failed)
    if (sig) blockedSignatures.add(sig)
  }

  const candidates = []
  const seen = new Set()
  for (const candidate of pool) {
    if (key === 'priceCheck' && isReservedItemCopyAccelerator(candidate)) continue
    const sig = canonicalAcceleratorSignature(candidate)
    if (!sig || blockedSignatures.has(sig) || seen.has(sig)) continue
    seen.add(sig)
    candidates.push(candidate)
  }
  return candidates
}

export function pickSafeAlternativeShortcut(featureKey, currentShortcuts = {}, failedAccelerators = []) {
  return getSafeAlternativeShortcuts(featureKey, currentShortcuts, failedAccelerators)[0] || ''
}

export async function replaceShortcutWithSafeAlternative(
  featureKey,
  {
    currentShortcuts = {},
    failedAccelerators = [],
    serverLabel = '',
    probe = null,
    onExhausted = null,
    commit
  } = {}
) {
  const key = String(featureKey || '').trim()
  const label = resolveShortcutLabel(key, { serverLabel })
  if (!key || typeof commit !== 'function') {
    return { success: false, featureKey: key, label, exhausted: true, error: '未识别需要更换的快捷键功能' }
  }
  const knownFailed = new Set(
    (Array.isArray(failedAccelerators) ? failedAccelerators : [])
      .map(item => String(item || '').trim())
      .filter(Boolean)
  )
  if (currentShortcuts?.[key]) knownFailed.add(currentShortcuts[key])
  const candidates = getSafeAlternativeShortcuts(key, currentShortcuts, [...knownFailed])
  for (const candidate of candidates) {
    if (typeof probe === 'function') {
      try {
        const probeResult = await probe(candidate)
        if (!probeResult?.available) {
          knownFailed.add(candidate)
          continue
        }
      } catch {
        knownFailed.add(candidate)
        continue
      }
    }
    try {
      await commit(key, candidate, { silentOnFailure: true })
      return {
        success: true,
        featureKey: key,
        label,
        accelerator: candidate
      }
    } catch {
      knownFailed.add(candidate)
    }
  }
  if (typeof onExhausted === 'function') {
    try { await onExhausted() } catch { /* ignore state refresh error */ }
  }
  return {
    success: false,
    featureKey: key,
    label,
    exhausted: true,
    error: '备选快捷键均被占用，请在快捷键设置中手动录入'
  }
}

export function resolveShortcutConflicts(state = {}, globalShortcuts = {}, { serverLabel = '' } = {}) {
  const rawDetails = Array.isArray(state?.failedDetails) && state.failedDetails.length > 0
    ? state.failedDetails
    : (Array.isArray(state?.failed)
        ? state.failed.map(item => (
            typeof item === 'string'
              ? { key: '', accelerator: item, reason: 'occupied' }
              : item
          ))
        : [])

  const seen = new Set()
  const conflicts = []
  for (const entry of rawDetails) {
    const accelerator = String(entry?.accelerator || '').trim()
    if (!accelerator) continue
    const key = String(entry?.key || '').trim() || findKeyByAccelerator(accelerator, globalShortcuts)
    const sig = `${key}::${accelerator.toLowerCase()}`
    if (seen.has(sig)) continue
    seen.add(sig)
    const reason = String(entry?.reason || 'occupied').trim() || 'occupied'
    const allowClear = key !== 'end'
    const message = reason === 'invalid'
      ? (allowClear ? '快捷键格式无效，请重新录入或清空' : '快捷键格式无效，请重新录入')
      : reason === 'elevated_unavailable'
        ? '高权限热键暂不可用，请改键或重试'
        : (allowClear ? '热键被占用，请改键或清空' : '热键被占用，请改键')
    conflicts.push({
      key,
      label: resolveShortcutLabel(key, { serverLabel }),
      accelerator,
      reason,
      allowClear,
      message
    })
  }
  return conflicts
}

export function formatShortcutFailureSummary(result = {}, globalShortcuts = {}, { serverLabel = '' } = {}) {
  const conflicts = resolveShortcutConflicts(result, globalShortcuts, { serverLabel })
  if (!conflicts.length) return '未知快捷键'
  return conflicts
    .map(item => (item.key ? `${item.label} (${item.accelerator})` : item.accelerator))
    .join('、')
}

export function createShortcutConflictNotifier() {
  const notified = new Set()

  const signatureOf = (item) => `${String(item?.key || '')}::${String(item?.accelerator || '').toLowerCase()}`

  return {
    consumeNewConflicts(conflicts = []) {
      const fresh = []
      for (const item of conflicts) {
        if (!item?.accelerator) continue
        const sig = signatureOf(item)
        if (notified.has(sig)) continue
        notified.add(sig)
        fresh.push(item)
      }
      return fresh
    },
    markNotified(conflicts = []) {
      for (const item of conflicts) {
        if (!item?.accelerator) continue
        notified.add(signatureOf(item))
      }
    },
    reset() {
      notified.clear()
    }
  }
}
