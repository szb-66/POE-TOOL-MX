export const FOREGROUND_FAILURE_BRANCHES = Object.freeze(new Set([
  'no_foreground_window',
  'title_mismatch',
  'no_pid',
  'poe2_process_excluded',
  'process_name_mismatch',
  'process_name_empty',
  'unknown'
]))

export const FOREGROUND_FAILURE_STAGES = Object.freeze(new Set([
  'check',
  'copy',
  'copy_retry',
  'unknown'
]))

export const FOREGROUND_WINDOW_KINDS = Object.freeze(new Set([
  'game',
  'helper_overlay',
  'other',
  'unknown'
]))

export const FOREGROUND_COPY_CHANNELS = Object.freeze(new Set([
  'local-resident',
  'local-oneshot',
  'elevated-resident',
  'elevated-oneshot'
]))

function pickEnum(value, allowedSet, fallback = '') {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return allowedSet.has(trimmed) ? trimmed : fallback
}

/**
 * 清洗物品读取前台校验失败当刻的最小脱敏诊断字段。
 * 仅保留受控枚举字段，严格丢弃窗口标题、路径、进程名或任意自由文本。
 */
export function sanitizeForegroundDiagnostic(raw = null, { fallbackStage = 'unknown', fallbackChannel = '' } = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const foregroundBranch = pickEnum(
    input.foregroundBranch ?? input.branch,
    FOREGROUND_FAILURE_BRANCHES,
    'unknown'
  )
  const foregroundStage = pickEnum(
    input.foregroundStage ?? input.stage,
    FOREGROUND_FAILURE_STAGES,
    pickEnum(fallbackStage, FOREGROUND_FAILURE_STAGES, 'unknown')
  )
  const foregroundWindowKind = pickEnum(
    input.foregroundWindowKind ?? input.windowKind,
    FOREGROUND_WINDOW_KINDS,
    'unknown'
  )
  const copyChannel = pickEnum(
    input.copyChannel ?? input.channel,
    FOREGROUND_COPY_CHANNELS,
    pickEnum(fallbackChannel, FOREGROUND_COPY_CHANNELS, '')
  )
  return {
    foregroundBranch,
    foregroundStage,
    foregroundWindowKind,
    ...(copyChannel ? { copyChannel } : {})
  }
}

export function extractForegroundDiagnosticFields(raw = null) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  const branch = pickEnum(raw.foregroundBranch ?? raw.branch, FOREGROUND_FAILURE_BRANCHES, '')
  const stage = pickEnum(raw.foregroundStage ?? raw.stage, FOREGROUND_FAILURE_STAGES, '')
  const windowKind = pickEnum(raw.foregroundWindowKind ?? raw.windowKind, FOREGROUND_WINDOW_KINDS, '')
  const copyChannel = pickEnum(raw.copyChannel ?? raw.channel, FOREGROUND_COPY_CHANNELS, '')
  if (branch) out.foregroundBranch = branch
  if (stage) out.foregroundStage = stage
  if (windowKind) out.foregroundWindowKind = windowKind
  if (copyChannel) out.copyChannel = copyChannel
  return out
}
