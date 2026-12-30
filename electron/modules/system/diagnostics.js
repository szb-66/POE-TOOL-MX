import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  FOREGROUND_COPY_CHANNELS,
  FOREGROUND_FAILURE_BRANCHES,
  FOREGROUND_FAILURE_STAGES,
  FOREGROUND_WINDOW_KINDS,
  extractForegroundDiagnosticFields
} from '../../../shared/foregroundDiagnostic.js'

const execFileAsync = promisify(execFile)

export const DIAGNOSTICS_SCHEMA_VERSION = 4
export const DIAGNOSTIC_CAPTURE_DURATION_MS = 15 * 60 * 1000
export const DIAGNOSTIC_TIERS = new Set(['basic', 'detailed'])

export const DIAGNOSTIC_AREAS = new Set([
  'system', 'shortcuts', 'items', 'bag', 'map', 'combat', 'story', 'shop',
  'priceCheck', 'crafting', 'stashPickup', 'junfeng',
  'localization', 'marketLocalization', 'sanctum', 'mapTracker', 'faustus',
  'pobExport', 'pobAdvisor', 'stashValuation', 'pobLauncher', 'analysisRules',
  'clientEvents', 'update'
])
export const DIAGNOSTIC_OPERATIONS = new Set([
  'platform_check', 'user_data_check', 'administrator_check', 'display_check',
  'network_check', 'runtime_check', 'game_window_check', 'game_display_mode_check',
  'shortcut_registration', 'shortcut_scope',
  'module_state', 'script_start', 'script_runtime', 'detection', 'automation',
  'authentication', 'refresh', 'query', 'data_load', 'data_update', 'analysis',
  'auto_placement', 'pickup', 'region_capture',
  'network_probe', 'rule_update', 'localization_sync'
])
export const DIAGNOSTIC_REASON_CODES = new Set([
  'unknown_failure', 'unavailable', 'unsupported_platform', 'unsupported_arch',
  'directory_unwritable', 'runtime_unavailable', 'game_window_not_found',
  'unsupported_display_mode', 'server_mismatch',
  'permission_denied', 'invalid_configuration', 'shortcut_registration_failed',
  'shortcut_scope_paused', 'shortcut_scope_title_mismatch',
  'shortcut_scope_process_mismatch', 'shortcut_scope_no_foreground_window',
  'foreground_watcher_failed',
  'process_start_failed', 'process_exit', 'foreground_lost',
  'authentication_required', 'authentication_failed', 'network_unavailable',
  'request_failed', 'rate_limited', 'data_unavailable', 'catalog_degraded',
  'automation_failed', 'write_failed', 'event_store_corrupt', 'screen_capture_failed',
  'clipboard_capture_empty', 'target_read_failed', 'currency_depleted',
  'capture_source_not_found', 'picker_load_failed', 'ocr_failed',
  'template_match_failed', 'coordinate_failed', 'calibration_invalid',
  'network_timeout', 'response_parse_failed', 'data_invalid',
  'rule_fallback', 'network_probe_failed'
])

export const DIAGNOSTIC_SYMPTOMS = new Set([
  'cannot_start', 'wrong_result', 'stops_during_use', 'slow_or_stuck',
  'intermittent', 'crash_or_exit', 'other_unexpected'
])
export const DIAGNOSTIC_STAGE_CODES = new Set([
  'configuration', 'startup', 'runtime', 'capture', 'recognition', 'calibration',
  'authentication', 'network', 'parsing', 'automation', 'persistence', 'unknown'
])
export const DIAGNOSTIC_CAPTURE_STATUSES = new Set([
  'active', 'completed', 'canceled', 'timed_out', 'interrupted'
])

export const MODULE_IDS = new Set([
  'items', 'bag', 'map', 'combat', 'story', 'shop', 'priceCheck', 'crafting',
  'stashPickup', 'junfeng',
  'localization', 'marketLocalization', 'sanctum', 'mapTracker', 'faustus',
  'pobExport', 'pobAdvisor', 'stashValuation', 'pobLauncher', 'analysisRules',
  'clientEvents', 'update'
])
const MODULE_STATES = new Set(['running', 'ready', 'attention', 'error'])
const HEALTH_IDS = new Set([
  'platform', 'userData', 'administrator', 'displays', 'network', 'runtime', 'game',
  'gameDisplayMode', 'python', 'shortcuts', 'dpi', 'diagnosticEvents',
  'analysisRules', 'localization', 'priceCheck', 'interfaceDetection', 'clientEvents'
])
const HEALTH_STATES = new Set(['ready', 'attention', 'error', 'pending'])
const EVENT_OUTCOMES = new Set(['failed', 'recovered'])
const EVENT_METADATA_KEYS = new Set([
  'count', 'durationMs', 'exitCode', 'httpStatus', 'activeCount',
  'displayCount', 'sourceCount', 'usableSourceCount', 'matchedDisplayCount',
  'failed', 'errorCode', 'retryCount', 'timeoutMs', 'statusCode', 'latencyMs', 'ruleSeq',
  'foregroundBranch', 'foregroundStage', 'foregroundWindowKind', 'copyChannel'
])
const EVENT_METADATA_ENUMS = Object.freeze({
  foregroundBranch: FOREGROUND_FAILURE_BRANCHES,
  foregroundStage: FOREGROUND_FAILURE_STAGES,
  foregroundWindowKind: FOREGROUND_WINDOW_KINDS,
  copyChannel: FOREGROUND_COPY_CHANNELS
})
const VALID_CLIPBOARD_STATES = new Set(['sentinel', 'empty'])
const RUNTIME_SOURCES = new Set(['bundled', 'prepared', 'override', 'system', 'unavailable'])
const RUNTIME_MODULES = new Set(['cv2', 'mss', 'numpy', 'pynput', 'pyperclip'])
const VALID_DISPLAY_MODES = new Set(['windowed', 'borderless', 'fullscreen', 'exclusive', 'unknown'])
const VALID_SERVER_IDS = new Set(['cn', 'international'])
const SERVER_LABELS = Object.freeze({ cn: '国服', international: '国际服' })
const VALID_PROXY_MODES = new Set(['direct', 'proxy', 'mixed', 'unknown'])
const SAFE_SHORT_CODE = /^[A-Za-z0-9._:-]{1,64}$/

const COMMON_USERNAME_STOPLIST = new Set([
  'user', 'users', 'admin', 'administrator', 'guest', 'default', 'public',
  'system', 'root', 'owner', 'home', 'test', 'temp', 'local', 'desktop',
  'windows', 'client', 'server', 'game', 'player', 'office', 'work',
  'app', 'data', 'node', 'electron', 'python', 'path', 'exile', 'poe'
])

const SUGGESTED_CHECKS = Object.freeze({
  runtime_unavailable: 'check_runtime', process_start_failed: 'check_process_start',
  process_exit: 'check_process_exit', game_window_not_found: 'check_game_window',
  unsupported_display_mode: 'check_game_display_mode', server_mismatch: 'check_server_mode',
  foreground_lost: 'check_foreground_window', screen_capture_failed: 'check_screen_capture',
  clipboard_capture_empty: 'check_clipboard_capture',
  target_read_failed: 'check_clipboard_capture',
  currency_depleted: 'check_automation_stage',
  capture_source_not_found: 'check_capture_sources', picker_load_failed: 'check_picker_window',
  ocr_failed: 'check_ocr_inputs', template_match_failed: 'check_templates',
  coordinate_failed: 'check_coordinates', calibration_invalid: 'check_calibration',
  invalid_configuration: 'check_configuration', authentication_required: 'check_authentication',
  authentication_failed: 'check_authentication', network_unavailable: 'check_network',
  network_timeout: 'check_network_timeout', network_probe_failed: 'check_network',
  request_failed: 'check_request', rate_limited: 'check_rate_limit',
  response_parse_failed: 'check_response_format',
  data_unavailable: 'check_data_catalog', data_invalid: 'check_data_integrity',
  rule_fallback: 'check_analysis_rules',
  directory_unwritable: 'check_user_data_permissions', permission_denied: 'check_permissions',
  automation_failed: 'check_automation_stage', unknown_failure: 'collect_more_evidence'
})

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function safeFiniteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function safeNonNegativeInt(value) {
  const num = safeFiniteNumber(value)
  return num === null ? null : Math.max(0, Math.floor(num))
}

function safeShortString(value, maxLength = 240) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!text) return null
  return text.slice(0, maxLength)
}

function safeIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

export function normalizeDiagnosticTier(tier) {
  return tier === 'detailed' ? 'detailed' : 'basic'
}

function resolveRedactedUsernames(homeDirectory) {
  const candidates = new Set()
  const addCandidate = (raw) => {
    const trimmed = String(raw || '').trim()
    if (!trimmed) return
    const isAscii = /^[\x20-\x7E]+$/.test(trimmed)
    if (isAscii) {
      if (trimmed.length < 4) return
      if (COMMON_USERNAME_STOPLIST.has(trimmed.toLowerCase())) return
    } else if (trimmed.length < 2) {
      return
    }
    candidates.add(trimmed)
  }

  if (homeDirectory) {
    const cleaned = String(homeDirectory).replace(/[\\/]+$/, '')
    addCandidate(path.win32.basename(cleaned))
    addCandidate(path.posix.basename(cleaned))
  }

  try {
    const defaultHome = os.homedir()
    if (!homeDirectory || String(homeDirectory).toLowerCase() === String(defaultHome).toLowerCase()) {
      addCandidate(os.userInfo().username)
    }
  } catch {
    // Restricted environments may not provide os.userInfo().
  }

  return [...candidates]
}

export function redactDiagnosticText(value, homeDirectory = os.homedir()) {
  let text = String(value ?? '')
  if (homeDirectory) {
    const variants = new Set([
      String(homeDirectory),
      String(homeDirectory).replaceAll('\\', '/'),
      String(homeDirectory).replaceAll('/', '\\')
    ])
    for (const variant of variants) {
      if (variant) text = text.replace(new RegExp(escapeRegExp(variant), 'gi'), '%USERPROFILE%')
    }
  }

  text = text
    .replace(/\b((?:https?|socks5h?|socks4a?|socks):\/\/)[^\s/"'<>,;]+@/gi, '$1[redacted]@')
    .replace(/\b(?:authorization)\s*["']?\s*[:=]\s*["']?bearer\s+[^"'\r\n,;}&]+/gi, 'authorization=[redacted]')
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(POESESSID|cookie|session[_-]?token|access[_-]?token|refresh[_-]?token|authorization|api[_-]?key|secret[_-]?key|client[_-]?secret|password|passwd)\s*["']?\s*[:=]\s*["']?[^"'\r\n,;}&]+/gi, '$1=[redacted]')
    .replace(/\b(token|secret)\s*["']?\s*[:=]\s*["']?[^"'\r\n,;}&\s]+/gi, '$1=[redacted]')
    .replace(/([?&](?:POESESSID|session[_-]?token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|token|key|secret|auth|password|passwd|pwd)=)[^&#\s"'<>]+/gi, '$1[redacted]')
    .replace(/\b(account(?:Id|Name)?|user(?:Id|Name)?)\s*["']?\s*[:=]\s*["']?[^"'\r\n,;}&\s]+/gi, '$1=[redacted]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    .replace(/(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/g, '[ip-address]')
    .replace(/(?<![A-F0-9:])(?:(?:[A-F0-9]{1,4}:){7}[A-F0-9]{1,4}|(?:[A-F0-9]{1,4}:){1,7}:|(?:[A-F0-9]{1,4}:){1,6}:[A-F0-9]{1,4}|(?:[A-F0-9]{1,4}:){1,5}(?::[A-F0-9]{1,4}){1,2}|(?:[A-F0-9]{1,4}:){1,4}(?::[A-F0-9]{1,4}){1,3}|(?:[A-F0-9]{1,4}:){1,3}(?::[A-F0-9]{1,4}){1,4}|(?:[A-F0-9]{1,4}:){1,2}(?::[A-F0-9]{1,4}){1,5}|[A-F0-9]{1,4}:(?:(?::[A-F0-9]{1,4}){1,6})|:(?:(?::[A-F0-9]{1,4}){1,7}|:))(?![A-F0-9:])/gi, '[ip-address]')
    .replace(/\\\\[^\\/\s]+[\\/][^\r\n,;]*/g, '[local-path]')
    .replace(/\b[A-Za-z]:[\\/](?:[^\r\n,;"']+)/g, '[local-path]')
    .replace(/([\\/]+Users[\\/]+)([^\\/\s"'<>]+)/gi, '$1[user]')

  for (const username of resolveRedactedUsernames(homeDirectory)) {
    const isAscii = /^[\x20-\x7E]+$/.test(username)
    const pattern = isAscii
      ? new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(username)}(?![A-Za-z0-9_])`, 'gi')
      : new RegExp(escapeRegExp(username), 'g')
    text = text.replace(pattern, '[user]')
  }

  return text
}

export function sanitizeDiagnosticValue(value, homeDirectory = os.homedir()) {
  if (typeof value === 'string') return redactDiagnosticText(value, homeDirectory)
  if (Array.isArray(value)) return value.map(item => sanitizeDiagnosticValue(item, homeDirectory))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => (
      [key, sanitizeDiagnosticValue(item, homeDirectory)]
    )))
  }
  return value
}

const ADMINISTRATOR_PROBE_COMMAND = '[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent() | ForEach-Object { $_.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }'

export function createAdministratorDetector({
  platform = process.platform,
  execFileAsyncFn = execFileAsync
} = {}) {
  let pending = null
  return () => {
    if (pending) return pending
    pending = platform !== 'win32'
      ? Promise.resolve(false)
      : execFileAsyncFn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command', ADMINISTRATOR_PROBE_COMMAND
        ], {
          encoding: 'utf8', windowsHide: true, timeout: 5000
        })
        .then(({ stdout }) => String(stdout).trim().toLowerCase() === 'true')
        .catch(() => null)
    return pending
  }
}

export const detectAdministrator = createAdministratorDetector()

function safeReasonCode(value) {
  return DIAGNOSTIC_REASON_CODES.has(value) ? value : null
}

export function sanitizeModuleStates(states = []) {
  const unique = new Map((Array.isArray(states) ? states : [])
    .filter(entry => MODULE_IDS.has(entry?.id) && MODULE_STATES.has(entry?.state))
    .map(entry => [entry.id, entry]))
  return [...unique.values()].map((entry) => ({
    id: entry.id,
    state: entry.state,
    ...(safeReasonCode(entry.reasonCode) ? { reasonCode: entry.reasonCode } : {})
  }))
}

export function sanitizeHealthStates(states = []) {
  const unique = new Map((Array.isArray(states) ? states : [])
    .filter(entry => HEALTH_IDS.has(entry?.id) && HEALTH_STATES.has(entry?.status))
    .map(entry => [entry.id, entry]))
  return [...unique.values()].map(entry => ({
    id: entry.id,
    status: entry.status,
    ...(safeReasonCode(entry.reasonCode) ? { reasonCode: entry.reasonCode } : {})
  }))
}

function sanitizeEventMetadata(rawMetadata) {
  const result = {}
  for (const [key, item] of Object.entries(rawMetadata || {})) {
    if (!EVENT_METADATA_KEYS.has(key)) continue
    if (key === 'errorCode') {
      if (typeof item === 'string' && SAFE_SHORT_CODE.test(item.trim())) {
        result[key] = item.trim()
      } else {
        const num = safeFiniteNumber(item)
        if (num !== null) result[key] = num
      }
      continue
    }
    if (EVENT_METADATA_ENUMS[key]) {
      if (typeof item === 'string' && EVENT_METADATA_ENUMS[key].has(item.trim())) {
        result[key] = item.trim()
      }
      continue
    }
    if (key === 'failed' && Array.isArray(item)) {
      result[key] = item.length
      continue
    }
    const num = safeFiniteNumber(item)
    if (num !== null) result[key] = num
  }
  return result
}

export function sanitizeDiagnosticEvent(event = {}) {
  if (!DIAGNOSTIC_AREAS.has(event.area) || !DIAGNOSTIC_OPERATIONS.has(event.operation) ||
      !EVENT_OUTCOMES.has(event.outcome)) return null
  const reasonCode = event.outcome === 'recovered' ? null : safeReasonCode(event.reasonCode) || 'unknown_failure'
  const metadata = sanitizeEventMetadata(event.metadata)
  const timestamp = safeIsoTimestamp(event.timestamp)
  if (!timestamp) return null
  return {
    timestamp,
    sessionId: typeof event.sessionId === 'string' && /^[a-f0-9-]{36}$/i.test(event.sessionId) ? event.sessionId : 'unknown',
    appVersion: String(event.appVersion || 'unknown'),
    ...(typeof event.captureId === 'string' && /^[a-f0-9-]{36}$/i.test(event.captureId)
      ? { captureId: event.captureId }
      : {}),
    area: event.area,
    operation: event.operation,
    outcome: event.outcome,
    ...(reasonCode ? { reasonCode } : {}),
    ...(DIAGNOSTIC_STAGE_CODES.has(event.stageCode) ? { stageCode: event.stageCode } : {}),
    repeatCount: Math.max(1, Math.floor(Number(event.repeatCount) || 1)),
    ...(Object.keys(metadata).length ? { metadata } : {})
  }
}

export function sanitizeDiagnosticContext(context = {}) {
  if (context?.mode !== 'capture') return { mode: 'snapshot' }
  const startedAt = safeIsoTimestamp(context.startedAt)
  const endedAt = safeIsoTimestamp(context.endedAt)
  if (!/^[a-f0-9-]{36}$/i.test(String(context.captureId || '')) ||
      !DIAGNOSTIC_AREAS.has(context.area) || !DIAGNOSTIC_SYMPTOMS.has(context.symptom) ||
      !DIAGNOSTIC_CAPTURE_STATUSES.has(context.status) || !startedAt) return { mode: 'snapshot' }
  return {
    mode: 'capture', captureId: context.captureId, area: context.area, symptom: context.symptom,
    status: context.status, startedAt, ...(endedAt ? { endedAt } : {})
  }
}

function safeGpuList(value) {
  return (Array.isArray(value) ? value : value ? [value] : [])
    .map(item => ({
      model: item?.model || item?.Name ? String(item.model || item.Name) : null,
      driverVersion: item?.driverVersion || item?.DriverVersion
        ? String(item.driverVersion || item.DriverVersion)
        : null
    }))
    .filter(item => item.model || item.driverVersion)
}

const GPU_PROBE_ARGS = [
  '-NoProfile', '-NonInteractive', '-Command',
  'Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress'
]
let cachedWindowsGpuInfo = null
let pendingWindowsGpuProbe = null

function parseGpuProbeResult(result) {
  const parsed = typeof result === 'string'
    ? JSON.parse(String(result).trim().replace(/^\uFEFF/, '') || '[]')
    : result
  return safeGpuList(parsed)
}

function formatDeviceInfo({ platform, release, version, cpus, totalMemoryBytes, gpus, gpuAvailable }) {
  const cpuList = Array.isArray(cpus) ? cpus : []
  const build = String(release || '').split('.').at(-1) || null
  const memoryBytes = safeNonNegativeInt(totalMemoryBytes)
  return {
    device: {
      windows: platform === 'win32' ? { name: String(version || 'Windows'), release: String(release), build } : null,
      cpu: cpuList.length ? { model: String(cpuList[0]?.model || 'unknown'), logicalCores: cpuList.length } : null,
      memory: memoryBytes !== null ? { totalBytes: memoryBytes } : null,
      gpus
    },
    availability: {
      windows: platform === 'win32', cpu: cpuList.length > 0,
      memory: memoryBytes !== null, gpu: gpuAvailable
    }
  }
}

export function collectDeviceInfo({
  platform = process.platform,
  release = os.release(),
  version = os.version(),
  cpus = os.cpus(),
  totalMemoryBytes = os.totalmem(),
  queryGpu = null
} = {}) {
  let gpus = []
  let gpuAvailable = platform !== 'win32'
  if (platform === 'win32') {
    if (!queryGpu && cachedWindowsGpuInfo) {
      gpus = cachedWindowsGpuInfo.gpus
      gpuAvailable = cachedWindowsGpuInfo.gpuAvailable
    } else {
      try {
        const result = queryGpu ? queryGpu() : execFileSync('powershell.exe', GPU_PROBE_ARGS, {
          encoding: 'utf8', windowsHide: true, timeout: 5000
        })
        gpus = parseGpuProbeResult(result)
        gpuAvailable = true
      } catch {
        gpuAvailable = false
      }
      if (!queryGpu) cachedWindowsGpuInfo = { gpus, gpuAvailable }
    }
  }
  return formatDeviceInfo({ platform, release, version, cpus, totalMemoryBytes, gpus, gpuAvailable })
}

export async function collectDeviceInfoAsync({
  platform = process.platform,
  release = os.release(),
  version = os.version(),
  cpus = os.cpus(),
  totalMemoryBytes = os.totalmem(),
  queryGpu = null,
  execFileAsyncFn = execFileAsync
} = {}) {
  let gpus = []
  let gpuAvailable = platform !== 'win32'
  if (platform === 'win32') {
    if (queryGpu) {
      try {
        gpus = parseGpuProbeResult(await queryGpu())
        gpuAvailable = true
      } catch {
        gpuAvailable = false
      }
    } else if (cachedWindowsGpuInfo) {
      gpus = cachedWindowsGpuInfo.gpus
      gpuAvailable = cachedWindowsGpuInfo.gpuAvailable
    } else {
      if (!pendingWindowsGpuProbe) {
        pendingWindowsGpuProbe = execFileAsyncFn('powershell.exe', GPU_PROBE_ARGS, {
          encoding: 'utf8', windowsHide: true, timeout: 5000
        })
          .then(({ stdout }) => ({ gpus: parseGpuProbeResult(stdout), gpuAvailable: true }))
          .catch(() => ({ gpus: [], gpuAvailable: false }))
          .then(result => {
            cachedWindowsGpuInfo = result
            return result
          })
          .finally(() => { pendingWindowsGpuProbe = null })
      }
      const probed = await pendingWindowsGpuProbe
      gpus = probed.gpus
      gpuAvailable = probed.gpuAvailable
    }
  }
  return formatDeviceInfo({ platform, release, version, cpus, totalMemoryBytes, gpus, gpuAvailable })
}

function createFindings({ context, health, modules, events }) {
  const selectedArea = context.mode === 'capture' ? context.area : null
  const groups = new Map()
  const orderedEvents = events
    .map((event, orderIndex) => ({ event, orderIndex, ts: Date.parse(event?.timestamp) }))
    .sort((left, right) => {
      const leftValid = Number.isFinite(left.ts)
      const rightValid = Number.isFinite(right.ts)
      if (leftValid && rightValid && left.ts !== right.ts) return left.ts - right.ts
      return left.orderIndex - right.orderIndex
    })
  orderedEvents.forEach(({ event, orderIndex }) => {
    const key = `${event.area}:${event.operation}`
    if (event.outcome === 'recovered') {
      for (const group of groups.values()) {
        if (group.area === event.area && group.operation === event.operation && group.status === 'active') {
          group.status = 'recovered'
        }
      }
      return
    }
    const fullKey = `${key}:${event.reasonCode}:${event.stageCode || 'unknown'}`
    const existing = groups.get(fullKey)
    const occurrenceCount = Math.max(1, event.repeatCount || 1)
    groups.set(fullKey, existing ? {
      ...existing,
      status: 'active',
      lastSeen: event.timestamp,
      occurrenceCount: existing.occurrenceCount + occurrenceCount,
      evidence: [...existing.evidence, `recentEvents[${event.evidenceIndex ?? orderIndex}]`]
    } : {
      area: event.area, operation: event.operation, reasonCode: event.reasonCode,
      stageCode: event.stageCode || 'unknown', status: 'active', confidence: 'direct',
      firstSeen: event.timestamp, lastSeen: event.timestamp, occurrenceCount,
      evidence: [`recentEvents[${event.evidenceIndex ?? orderIndex}]`]
    })
  })
  const stateFindings = [
    ...modules.filter(item => ['attention', 'error'].includes(item.state)).map(item => ({
      area: item.id, operation: 'module_state', reasonCode: item.reasonCode || 'unknown_failure',
      stageCode: item.state === 'attention' ? 'configuration' : 'unknown', status: 'active',
      confidence: 'derived', occurrenceCount: 1, evidence: [`modules.${item.id}`]
    })),
    ...health.filter(item => ['attention', 'error'].includes(item.status)).map(item => ({
      area: item.id === 'shortcuts' ? 'shortcuts' : 'system', operation: 'module_state',
      reasonCode: item.reasonCode || 'unavailable', stageCode: 'configuration', status: 'active',
      confidence: 'derived', occurrenceCount: 1, evidence: [`health.${item.id}`]
    }))
  ]
  for (const item of stateFindings) {
    const duplicate = [...groups.values()].some(existing => existing.area === item.area && existing.reasonCode === item.reasonCode)
    if (!duplicate) groups.set(`state:${item.area}:${item.reasonCode}`, item)
  }
  return [...groups.values()]
    .map(item => ({ ...item, suggestedCheckCode: SUGGESTED_CHECKS[item.reasonCode] || 'collect_more_evidence' }))
    .sort((left, right) => {
      const rank = item => (item.area === selectedArea ? 8 : 0) + (item.status === 'active' ? 4 : 0) +
        (item.confidence === 'direct' ? 2 : 0) + Math.min(1, item.occurrenceCount / 10)
      return rank(right) - rank(left) || String(right.lastSeen || '').localeCompare(String(left.lastSeen || ''))
    })
}

function sanitizeRuntime(runtime = {}) {
  return {
    ready: Boolean(runtime?.ready || runtime?.found),
    source: RUNTIME_SOURCES.has(runtime?.source) ? runtime.source : 'unavailable',
    version: runtime?.version ? String(runtime.version) : null,
    modules: Array.isArray(runtime?.modules)
      ? [...new Set(runtime.modules.map(String).filter(name => RUNTIME_MODULES.has(name)))].sort()
      : [],
    error: runtime?.error ? redactDiagnosticText(runtime.error) : null
  }
}

function sanitizeServerMismatch(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') {
    return { mismatch: value, currentServerId: null, detectedServerId: null }
  }
  if (typeof value !== 'object') return null
  return {
    mismatch: Boolean(value.mismatch),
    currentServerId: VALID_SERVER_IDS.has(value.currentServerId) ? value.currentServerId : null,
    detectedServerId: VALID_SERVER_IDS.has(value.detectedServerId) ? value.detectedServerId : null
  }
}

function sanitizeGameDpi(dpi = {}) {
  const displayMode = VALID_DISPLAY_MODES.has(dpi?.displayMode) ? dpi.displayMode : null
  const displayModeSupported = typeof dpi?.displayModeSupported === 'boolean'
    ? dpi.displayModeSupported
    : null
  return {
    found: Boolean(dpi?.found),
    dpi: safeFiniteNumber(dpi?.dpi),
    scaleFactor: safeFiniteNumber(dpi?.scaleFactor),
    primaryScaleFactor: safeFiniteNumber(dpi?.primaryScaleFactor),
    displayMode,
    displayModeSupported,
    serverMismatch: sanitizeServerMismatch(dpi?.serverMismatch),
    error: dpi?.error ? redactDiagnosticText(dpi.error) : null
  }
}

function sanitizeServer(server = null) {
  if (typeof server === 'string' && VALID_SERVER_IDS.has(server)) {
    return { mode: server, id: server, label: SERVER_LABELS[server] }
  }
  if (!server || typeof server !== 'object') {
    return { mode: null, id: null, label: null }
  }
  const mode = VALID_SERVER_IDS.has(server.mode)
    ? server.mode
    : (VALID_SERVER_IDS.has(server.id) ? server.id : null)
  const id = VALID_SERVER_IDS.has(server.id) ? server.id : mode
  const label = mode ? (safeShortString(server.label, 40) || SERVER_LABELS[mode]) : null
  return { mode, id, label }
}

function sanitizeUpdateStatus(updateStatus = null) {
  if (!updateStatus || typeof updateStatus !== 'object') return null
  return {
    status: safeShortString(updateStatus.status, 40),
    mode: safeShortString(updateStatus.mode, 40),
    source: safeShortString(updateStatus.source, 40),
    supported: typeof updateStatus.supported === 'boolean' ? updateStatus.supported : null,
    availableVersion: safeShortString(updateStatus.availableVersion, 40),
    error: updateStatus.error ? redactDiagnosticText(String(updateStatus.error)).slice(0, 240) : null
  }
}

function sanitizeElevatedAutomation(elevated = null) {
  if (!elevated || typeof elevated !== 'object') return null
  return {
    supported: typeof elevated.supported === 'boolean' ? elevated.supported : null,
    connected: Boolean(elevated.connected),
    accepting: typeof elevated.accepting === 'boolean' ? elevated.accepting : null,
    activeCount: safeNonNegativeInt(elevated.activeCount) ?? 0
  }
}

const SAFE_PATCH_SIGNAL_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

export function sanitizeClientDictionaryDiagnostic(raw) {
  if (!raw || typeof raw !== 'object') return null
  return {
    status: safeShortString(raw.status, 40),
    isEnglishOriginal: typeof raw.isEnglishOriginal === 'boolean' ? raw.isEnglishOriginal : null,
    detectedSlot: safeShortString(raw.detectedSlot, 40),
    detectedLanguage: safeShortString(raw.detectedLanguage, 40),
    englishSlotHasCjk: typeof raw.englishSlotHasCjk === 'boolean' ? raw.englishSlotHasCjk : null,
    configLanguage: safeShortString(raw.configLanguage, 40),
    entryCount: safeNonNegativeInt(raw.entryCount) ?? 0,
    datAligned: safeNonNegativeInt(raw.datAligned) ?? 0,
    csdAligned: safeNonNegativeInt(raw.csdAligned) ?? 0,
    skippedTableCount: Array.isArray(raw.skippedTables)
      ? raw.skippedTables.length
      : (safeNonNegativeInt(raw.skippedTableCount) ?? 0),
    alignerVersion: safeNonNegativeInt(raw.alignerVersion),
    fromCache: typeof raw.fromCache === 'boolean' ? raw.fromCache : null,
    updatedAt: safeIsoTimestamp(raw.updatedAt)
  }
}

export function sanitizeLocalizationDiagnosticStatus(loc) {
  if (!loc || typeof loc !== 'object') return null
  const rawSignals = Array.isArray(loc.thirdPartyPatchSignals)
    ? loc.thirdPartyPatchSignals
    : (Array.isArray(loc.scan?.thirdPartyPatchSignals) ? loc.scan.thirdPartyPatchSignals : [])
  const thirdPartyPatchSignals = [...new Set(
    rawSignals
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(item => item && SAFE_PATCH_SIGNAL_TOKEN_RE.test(item))
  )].slice(0, 16)
  return {
    serverId: VALID_SERVER_IDS.has(loc.serverId) ? loc.serverId : null,
    mode: safeShortString(loc.mode, 40),
    mappingState: safeShortString(loc.mappingState, 40),
    helperAvailable: typeof loc.helperAvailable === 'boolean' ? loc.helperAvailable : null,
    resourceVersion: safeShortString(loc.resourceVersion, 120),
    readyVersion: safeShortString(loc.readyVersion, 120),
    readOnlyRevision: safeShortString(loc.readOnlyRevision, 160),
    readOnlyEntryCount: safeNonNegativeInt(loc.readOnlyEntryCount) ?? 0,
    sourceGameVersion: safeShortString(loc.sourceGameVersion, 60),
    entryCount: safeNonNegativeInt(loc.entryCount) ?? 0,
    configLanguage: safeShortString(loc.configLanguage ?? loc.scan?.configLanguage, 40),
    thirdPartyPatchSignals,
    clientDictionary: sanitizeClientDictionaryDiagnostic(loc.clientDictionary),
    busy: Boolean(loc.busy),
    error: loc.error ? redactDiagnosticText(String(loc.error)).slice(0, 240) : null,
    lastPhase: safeShortString(loc.lastPhase, 40),
    lastErrorCode: safeShortString(loc.lastErrorCode, 80),
    lastErrorReasonCode: safeShortString(loc.lastErrorReasonCode, 80),
    lastErrorType: safeShortString(loc.lastErrorType, 80),
    lastErrorAt: safeIsoTimestamp(loc.lastErrorAt)
  }
}

function sanitizeSubsystems(subsystems = {}) {
  const input = subsystems && typeof subsystems === 'object' ? subsystems : {}
  const rules = input.analysisRules && typeof input.analysisRules === 'object' ? input.analysisRules : null
  const loc = input.localization && typeof input.localization === 'object' ? input.localization : null
  const market = input.marketLocalization && typeof input.marketLocalization === 'object' ? input.marketLocalization : null
  const priceCheck = input.priceCheck && typeof input.priceCheck === 'object' ? input.priceCheck : null
  const shortcuts = input.shortcuts && typeof input.shortcuts === 'object' ? input.shortcuts : null
  const detection = input.interfaceDetection && typeof input.interfaceDetection === 'object' ? input.interfaceDetection : null
  const clientEvents = input.clientEvents && typeof input.clientEvents === 'object' ? input.clientEvents : null
  const mapTracker = input.mapTracker && typeof input.mapTracker === 'object' ? input.mapTracker : null

  return {
    analysisRules: rules ? {
      source: ['cloud', 'builtin'].includes(rules.source) ? rules.source : null,
      releaseId: safeShortString(rules.releaseId, 120),
      ruleSeq: safeFiniteNumber(rules.ruleSeq),
      gameVersion: safeShortString(rules.gameVersion, 60),
      status: safeShortString(rules.status, 40),
      fallbackReason: safeShortString(rules.fallbackReason, 120),
      lastCheckedAt: safeIsoTimestamp(rules.lastCheckedAt),
      lastError: rules.lastError ? redactDiagnosticText(String(rules.lastError)).slice(0, 240) : null,
      quarantinedCount: safeNonNegativeInt(
        Array.isArray(rules.quarantinedReleases) ? rules.quarantinedReleases.length : rules.quarantinedCount
      ) ?? 0
    } : null,
    localization: sanitizeLocalizationDiagnosticStatus(loc),
    marketLocalization: market ? {
      supported: typeof market.supported === 'boolean' ? market.supported : null,
      enabled: Boolean(market.enabled),
      helperAvailable: typeof market.helperAvailable === 'boolean' ? market.helperAvailable : null,
      status: safeShortString(market.status || market.state || market.phase, 60),
      error: (market.error || market.reason) ? redactDiagnosticText(String(market.error || market.reason)).slice(0, 240) : null
    } : null,
    priceCheck: priceCheck ? {
      enabled: typeof priceCheck.enabled === 'boolean' ? priceCheck.enabled : null,
      league: safeShortString(priceCheck.league, 80),
      authenticated: typeof priceCheck.authenticated === 'boolean'
        ? priceCheck.authenticated
        : (typeof priceCheck.auth?.authenticated === 'boolean' ? priceCheck.auth.authenticated : null),
      catalogProvider: safeShortString(priceCheck.catalogProvider || priceCheck.catalog?.provider, 60),
      catalogGameVersion: safeShortString(priceCheck.catalogGameVersion || priceCheck.catalog?.gameVersion, 60),
      catalogDegraded: typeof priceCheck.catalogDegraded === 'boolean'
        ? priceCheck.catalogDegraded
        : Boolean(priceCheck.catalog?.degraded),
      catalogStale: typeof priceCheck.catalogStale === 'boolean'
        ? priceCheck.catalogStale
        : Boolean(priceCheck.catalog?.stale),
      catalogLoading: typeof priceCheck.catalogLoading === 'boolean'
        ? priceCheck.catalogLoading
        : Boolean(priceCheck.catalog?.loading),
      catalogWarning: (priceCheck.catalogWarning || priceCheck.catalog?.warning)
        ? redactDiagnosticText(String(priceCheck.catalogWarning || priceCheck.catalog?.warning)).slice(0, 240)
        : null,
      localizationRevision: safeShortString(priceCheck.localizationRevision, 120),
      errorCount: safeNonNegativeInt(priceCheck.errorCount) ?? 0,
      ...(priceCheck.lastForegroundFailure && typeof priceCheck.lastForegroundFailure === 'object' ? (() => {
        const safeFields = extractForegroundDiagnosticFields(priceCheck.lastForegroundFailure)
        const ts = safeIsoTimestamp(priceCheck.lastForegroundFailure.timestamp)
        return Object.keys(safeFields).length
          ? { lastForegroundFailure: { ...safeFields, ...(ts ? { timestamp: ts } : {}) } }
          : {}
      })() : {})
    } : null,
    shortcuts: shortcuts ? {
      enabled: typeof shortcuts.enabled === 'boolean' ? shortcuts.enabled : null,
      available: typeof shortcuts.available === 'boolean' ? shortcuts.available : null,
      gameForeground: typeof shortcuts.gameForeground === 'boolean' ? shortcuts.gameForeground : null,
      reason: safeShortString(shortcuts.reason, 80),
      registeredCount: safeNonNegativeInt(
        Array.isArray(shortcuts.registered) ? shortcuts.registered.length : shortcuts.registeredCount
      ) ?? 0,
      intendedCount: safeNonNegativeInt(
        Array.isArray(shortcuts.intended) ? shortcuts.intended.length : shortcuts.intendedCount
      ) ?? 0,
      failedCount: safeNonNegativeInt(
        Array.isArray(shortcuts.failed) ? shortcuts.failed.length : shortcuts.failedCount
      ) ?? 0,
      partialFailure: Boolean(shortcuts.partialFailure)
    } : null,
    interfaceDetection: detection ? {
      running: Boolean(detection.running),
      reloading: Boolean(detection.reloading),
      ready: Boolean(detection.ready),
      foreground: Boolean(detection.foreground),
      consumers: (Array.isArray(detection.consumers) ? detection.consumers : [])
        .map(item => String(item || '').trim())
        .filter(item => SAFE_SHORT_CODE.test(item))
        .slice(0, 16),
      reason: detection.reason ? redactDiagnosticText(String(detection.reason)).slice(0, 240) : null,
      exitCode: safeFiniteNumber(detection.exitCode),
      failureCode: safeShortString(detection.failureCode, 80),
      configurationIssueId: safeShortString(detection.configurationIssueId, 80)
    } : null,
    clientEvents: clientEvents ? {
      enabled: Boolean(clientEvents.enabled),
      state: safeShortString(clientEvents.state, 40),
      gameState: safeShortString(clientEvents.gameState, 40),
      gameStateReason: safeShortString(clientEvents.gameStateReason, 80),
      processProbeState: safeShortString(clientEvents.processProbeState, 40),
      hasLogPath: typeof clientEvents.hasLogPath === 'boolean'
        ? clientEvents.hasLogPath
        : Boolean(clientEvents.logPath),
      error: clientEvents.error ? redactDiagnosticText(String(clientEvents.error)).slice(0, 240) : null
    } : null,
    ...(mapTracker ? {
      mapTracker: {
        initializationState: safeShortString(mapTracker.initializationState, 40),
        enabled: typeof mapTracker.enabled === 'boolean' ? mapTracker.enabled : null,
        paused: typeof mapTracker.paused === 'boolean' ? mapTracker.paused : null,
        errorCount: safeNonNegativeInt(mapTracker.errorCount) ?? 0,
        lastFailureStage: safeShortString(mapTracker.lastFailureStage, 64),
        lastFailureReasonCode: safeReasonCode(mapTracker.lastFailureReasonCode),
        lastFailureErrorCode: safeShortString(mapTracker.lastFailureErrorCode, 64),
        lastFailureMessage: mapTracker.lastFailureMessage
          ? redactDiagnosticText(String(mapTracker.lastFailureMessage)).slice(0, 240)
          : null,
        lastFailureAt: safeIsoTimestamp(mapTracker.lastFailureAt),
        recoveredAt: safeIsoTimestamp(mapTracker.recoveredAt)
      }
    } : {})
  }
}

function sanitizeNetwork(network = null) {
  if (!network || typeof network !== 'object') {
    return {
      activeInterfaces: null,
      proxyMode: 'unknown',
      proxyScheme: null,
      hasEnvProxy: false
    }
  }
  const rawScheme = safeShortString(network.proxyScheme, 24)
  return {
    activeInterfaces: safeNonNegativeInt(network.activeInterfaces),
    proxyMode: VALID_PROXY_MODES.has(network.proxyMode) ? network.proxyMode : 'unknown',
    proxyScheme: rawScheme && /^[a-z0-9+.-]{1,16}$/i.test(rawScheme) ? rawScheme.toLowerCase() : null,
    hasEnvProxy: Boolean(network.hasEnvProxy)
  }
}

function sanitizeNetworkProbes(probes = []) {
  return (Array.isArray(probes) ? probes : [])
    .filter(item => item && typeof item === 'object' && item.target)
    .slice(0, 10)
    .map(item => ({
      target: safeShortString(item.target, 120),
      reachable: Boolean(item.reachable),
      statusCode: safeFiniteNumber(item.statusCode),
      durationMs: safeNonNegativeInt(item.durationMs),
      errorCode: safeShortString(item.errorCode, 64),
      proxyMode: VALID_PROXY_MODES.has(item.proxyMode) ? item.proxyMode : 'unknown'
    }))
}

function sanitizeLogs(logs = null) {
  const input = logs && typeof logs === 'object' ? logs : {}
  const startupLogTail = (Array.isArray(input.startupLogTail) ? input.startupLogTail : [])
    .filter(entry => entry && typeof entry === 'object')
    .slice(-200)
    .map(entry => ({
      timestamp: safeIsoTimestamp(entry.timestamp),
      sessionId: safeShortString(entry.sessionId, 64),
      phase: safeShortString(entry.phase, 64) || 'unknown',
      outcome: safeShortString(entry.outcome, 32) || 'info',
      reasonCode: safeShortString(entry.reasonCode, 80) || 'none',
      message: redactDiagnosticText(String(entry.message || '')).slice(0, 1000)
    }))
  const pythonStderrTail = (Array.isArray(input.pythonStderrTail) ? input.pythonStderrTail : [])
    .filter(entry => entry && typeof entry === 'object')
    .slice(-100)
    .map(entry => ({
      timestamp: safeIsoTimestamp(entry.timestamp),
      source: safeShortString(entry.source, 64) || 'python',
      line: redactDiagnosticText(String(entry.line || '')).slice(0, 1000)
    }))
  const rawDumps = input.crashDumps && typeof input.crashDumps === 'object' ? input.crashDumps : null
  const dumpFiles = (Array.isArray(rawDumps?.files) ? rawDumps.files : [])
    .filter(item => item && typeof item === 'object' && item.name)
    .slice(0, 10)
    .map(item => ({
      name: path.basename(String(item.name)).slice(0, 120),
      size: safeNonNegativeInt(item.size) ?? 0,
      mtime: safeIsoTimestamp(item.mtime)
    }))
  const crashDumps = {
    count: safeNonNegativeInt(rawDumps?.count) ?? dumpFiles.length,
    latestAt: safeIsoTimestamp(rawDumps?.latestAt) || dumpFiles[0]?.mtime || null,
    files: dumpFiles
  }
  return { startupLogTail, pythonStderrTail, crashDumps }
}

function sanitizePriceCheckErrors(errors = []) {
  return (Array.isArray(errors) ? errors : [])
    .filter(entry => entry && typeof entry === 'object')
    .slice(-5)
    .map(entry => ({
      id: safeShortString(entry.id, 80),
      timestamp: safeIsoTimestamp(entry.timestamp),
      stage: safeShortString(entry.stage, 40) || 'unknown',
      stageLabel: safeShortString(entry.stageLabel, 80),
      code: safeShortString(entry.code, 80) || 'PRICE_CHECK_FAILED',
      message: redactDiagnosticText(String(entry.message || '')).slice(0, 1000),
      failureCode: safeShortString(entry.failureCode, 80),
      configurationIssueId: safeShortString(entry.configurationIssueId, 80),
      league: safeShortString(entry.league, 80),
      source: safeShortString(entry.source, 32),
      repeatCount: Math.max(1, safeNonNegativeInt(entry.repeatCount) ?? 1),
      itemName: entry.itemName ? redactDiagnosticText(String(entry.itemName)).slice(0, 240) : null,
      itemRarity: safeShortString(entry.itemRarity, 40),
      itemCategory: safeShortString(entry.itemCategory, 80),
      itemBaseType: entry.itemBaseType ? redactDiagnosticText(String(entry.itemBaseType)).slice(0, 240) : null,
      itemText: entry.itemText ? redactDiagnosticText(String(entry.itemText)).slice(0, 4000) : null,
      catalog: entry.catalog && typeof entry.catalog === 'object' ? {
        provider: safeShortString(entry.catalog.provider, 60),
        gameVersion: safeShortString(entry.catalog.gameVersion, 60),
        degraded: Boolean(entry.catalog.degraded),
        stale: Boolean(entry.catalog.stale)
      } : null,
      rules: entry.rules && typeof entry.rules === 'object' ? {
        source: safeShortString(entry.rules.source, 40),
        releaseId: safeShortString(entry.rules.releaseId, 120),
        ruleSeq: safeFiniteNumber(entry.rules.ruleSeq),
        gameVersion: safeShortString(entry.rules.gameVersion, 60)
      } : null,
      ...(entry.details && typeof entry.details === 'object' ? (() => {
        const safeDetails = extractForegroundDiagnosticFields(entry.details)
        const numericKeys = ['exitCode', 'status', 'elapsedMs', 'timeoutMs', 'retryCount', 'consecutiveCount', 'feedbackOccurrenceCount']
        for (const k of numericKeys) {
          const val = safeFiniteNumber(entry.details[k])
          if (val !== null) safeDetails[k] = val
        }
        if (typeof entry.details.clipboardState === 'string' && VALID_CLIPBOARD_STATES.has(entry.details.clipboardState.trim())) {
          safeDetails.clipboardState = entry.details.clipboardState.trim()
        }
        return Object.keys(safeDetails).length ? { details: safeDetails } : {}
      })() : {}),
      query: entry.query && typeof entry.query === 'object' ? sanitizeDiagnosticValue(entry.query) : null
    }))
}

function createRecentEventSummary(events = []) {
  const byArea = {}
  const reasonCounts = new Map()
  let failedCount = 0
  let recoveredCount = 0
  for (const event of events) {
    const weight = Math.max(1, Number(event.repeatCount) || 1)
    byArea[event.area] = (byArea[event.area] || 0) + weight
    if (event.outcome === 'failed') {
      failedCount += weight
      if (event.reasonCode) {
        reasonCounts.set(event.reasonCode, (reasonCounts.get(event.reasonCode) || 0) + weight)
      }
    } else if (event.outcome === 'recovered') {
      recoveredCount += weight
    }
  }
  const topReasonCodes = [...reasonCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 5)
    .map(([code]) => code)
  return {
    totalCount: events.length,
    failedCount,
    recoveredCount,
    latestAt: events.at(-1)?.timestamp || null,
    byArea,
    topReasonCodes
  }
}

export function extractDiagnosticsSummary(snapshot = {}) {
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const schemaVersion = safeFiniteNumber(data.schemaVersion)
  const tier = DIAGNOSTIC_TIERS.has(data.tier)
    ? data.tier
    : (schemaVersion === 3 ? 'legacy' : 'basic')
  const serverMode = VALID_SERVER_IDS.has(data.server?.mode)
    ? data.server.mode
    : (VALID_SERVER_IDS.has(data.server?.id) ? data.server.id : null)
  const rules = data.subsystems?.analysisRules || null
  const localization = data.subsystems?.localization || null
  const priceCheck = data.subsystems?.priceCheck || null
  const gameVersion = safeShortString(
    rules?.gameVersion || priceCheck?.catalogGameVersion || localization?.sourceGameVersion,
    60
  )
  const findings = Array.isArray(data.findings) ? data.findings : []
  const topFindingCodes = [...new Set(
    findings.map(item => safeShortString(item?.reasonCode, 80)).filter(Boolean)
  )].slice(0, 5)

  const startupErrors = Array.isArray(data.logs?.startupLogTail)
    ? data.logs.startupLogTail.filter(entry => entry?.outcome === 'failed' || entry?.outcome === 'error').length
    : 0
  const pythonStderrCount = Array.isArray(data.logs?.pythonStderrTail)
    ? data.logs.pythonStderrTail.length
    : 0
  const errorLogCount = startupErrors + pythonStderrCount

  const priceCheckErrorCount = Array.isArray(data.priceCheckErrors)
    ? data.priceCheckErrors.length
    : (safeNonNegativeInt(priceCheck?.errorCount) ?? 0)
  const hasCrashDumps = Boolean(safeNonNegativeInt(data.logs?.crashDumps?.count) > 0)

  const rawMismatch = data.game?.serverMismatch
  const serverMismatch = typeof rawMismatch === 'boolean'
    ? rawMismatch
    : Boolean(rawMismatch?.mismatch)

  return {
    schemaVersion,
    tier,
    serverMode,
    gameVersion,
    ruleReleaseId: safeShortString(rules?.releaseId, 120),
    ruleSeq: safeFiniteNumber(rules?.ruleSeq),
    ruleSource: ['cloud', 'builtin'].includes(rules?.source) ? rules.source : null,
    ruleFallbackReason: safeShortString(rules?.fallbackReason, 120),
    localizationMode: safeShortString(localization?.mode, 40),
    administrator: typeof data.system?.administrator === 'boolean' ? data.system.administrator : null,
    gameFound: typeof data.game?.found === 'boolean' ? data.game.found : null,
    gameDisplayMode: VALID_DISPLAY_MODES.has(data.game?.displayMode) ? data.game.displayMode : null,
    serverMismatch,
    findingCount: findings.length,
    topFindingCodes,
    errorLogCount,
    priceCheckErrorCount,
    hasCrashDumps
  }
}

export function createDiagnosticsSnapshot({
  tier = 'basic',
  diagnosticId = randomUUID(),
  appVersion,
  electronVersion,
  chromiumVersion,
  nodeVersion,
  packaged = false,
  uptimeSeconds = process.uptime(),
  safeMode = false,
  disableGpu = false,
  updateStatus = null,
  server = null,
  platform = process.platform,
  release = os.release(),
  arch = process.arch,
  administrator = null,
  elevatedAutomation = null,
  displays = [],
  runtime = {},
  gameDpi = {},
  subsystems = {},
  network = null,
  health = [],
  modules = [],
  recentEvents = [],
  context = { mode: 'snapshot' },
  device = {},
  deviceAvailability = {},
  logs = null,
  priceCheckErrors = [],
  networkProbes = [],
  settingsSnapshot = null,
  generatedAt = new Date().toISOString()
} = {}) {
  const safeTier = normalizeDiagnosticTier(tier)
  const safeContext = sanitizeDiagnosticContext(context)
  const safeHealth = sanitizeHealthStates(health)
  const safeModules = sanitizeModuleStates(modules)
  const safeEvents = (Array.isArray(recentEvents) ? recentEvents : []).map(sanitizeDiagnosticEvent).filter(Boolean)
  const indexedEvents = safeEvents.map((event, evidenceIndex) => ({ ...event, evidenceIndex }))
  const findingEvents = safeContext.mode === 'capture'
    ? indexedEvents.filter(event => event.captureId === safeContext.captureId)
    : indexedEvents
  const safeSubsystems = sanitizeSubsystems(subsystems)
  const safeNetwork = sanitizeNetwork(network)
  const findings = createFindings({ context: safeContext, health: safeHealth, modules: safeModules, events: findingEvents })
  const recentEventSummary = createRecentEventSummary(safeEvents)

  const detailedFields = safeTier === 'detailed'
    ? {
        recentEvents: safeEvents,
        context: safeContext,
        logs: sanitizeLogs(logs),
        priceCheckErrors: sanitizePriceCheckErrors(priceCheckErrors),
        networkProbes: sanitizeNetworkProbes(networkProbes),
        settingsSnapshot: settingsSnapshot && typeof settingsSnapshot === 'object'
          ? sanitizeDiagnosticValue(settingsSnapshot)
          : null
      }
    : {}

  const snapshot = {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    tier: safeTier,
    diagnosticId: String(diagnosticId),
    generatedAt,
    application: {
      version: String(appVersion || 'unknown'),
      electron: String(electronVersion || 'unknown'),
      chromium: String(chromiumVersion || 'unknown'),
      node: String(nodeVersion || 'unknown'),
      packaged: Boolean(packaged),
      uptimeSeconds: Math.max(0, Math.floor(Number(uptimeSeconds) || 0)),
      safeMode: Boolean(safeMode),
      disableGpu: Boolean(disableGpu),
      updateStatus: sanitizeUpdateStatus(updateStatus)
    },
    server: sanitizeServer(server),
    system: {
      platform: String(platform),
      release: String(release),
      arch: String(arch),
      administrator: administrator === null ? null : Boolean(administrator),
      elevatedAutomation: sanitizeElevatedAutomation(elevatedAutomation)
    },
    device: {
      windows: device?.windows ? {
        name: String(device.windows.name || 'Windows'),
        release: String(device.windows.release || ''),
        build: device.windows.build == null ? null : String(device.windows.build)
      } : null,
      cpu: device?.cpu ? {
        model: String(device.cpu.model || 'unknown'),
        logicalCores: Math.max(0, Math.floor(Number(device.cpu.logicalCores) || 0))
      } : null,
      memory: device?.memory ? { totalBytes: Math.max(0, Math.floor(Number(device.memory.totalBytes) || 0)) } : null,
      gpus: safeGpuList(device?.gpus)
    },
    displays: (Array.isArray(displays) ? displays : []).map((display, index) => ({
      id: String(display?.id ?? index),
      primary: Boolean(display?.primary),
      bounds: {
        x: Number(display?.bounds?.x) || 0, y: Number(display?.bounds?.y) || 0,
        width: Number(display?.bounds?.width) || 0, height: Number(display?.bounds?.height) || 0
      },
      scaleFactor: Number(display?.scaleFactor) || 1,
      rotation: Number(display?.rotation) || 0
    })),
    runtime: sanitizeRuntime(runtime),
    game: sanitizeGameDpi(gameDpi),
    subsystems: safeSubsystems,
    network: safeNetwork,
    health: safeHealth,
    modules: safeModules,
    findings,
    recentEventSummary,
    ...detailedFields,
    coverage: {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      tier: safeTier,
      areas: [...DIAGNOSTIC_AREAS],
      operations: [...DIAGNOSTIC_OPERATIONS],
      probes: {
        windows: Boolean(deviceAvailability.windows),
        cpu: Boolean(deviceAvailability.cpu),
        memory: Boolean(deviceAvailability.memory),
        gpu: Boolean(deviceAvailability.gpu),
        runtime: Boolean(runtime?.ready || runtime?.found),
        display: Array.isArray(displays) && displays.length > 0,
        gameWindow: Boolean(gameDpi?.found),
        subsystems: Object.values(safeSubsystems).some(Boolean),
        network: safeNetwork.activeInterfaces !== null,
        ...(safeTier === 'detailed' ? {
          startupLog: Boolean(detailedFields.logs.startupLogTail.length),
          pythonStderr: Boolean(detailedFields.logs.pythonStderrTail.length),
          crashDumps: Boolean(detailedFields.logs.crashDumps.count),
          priceCheckErrors: Boolean(detailedFields.priceCheckErrors.length),
          networkProbes: Boolean(detailedFields.networkProbes.length),
          settingsSnapshot: Boolean(detailedFields.settingsSnapshot)
        } : {})
      }
    }
  }

  snapshot.summary = extractDiagnosticsSummary(snapshot)
  return sanitizeDiagnosticValue(snapshot)
}

export function diagnosticFileName(date = new Date()) {
  const value = date.toISOString().replace(/\.\d{3}Z$/, '').replaceAll(':', '').replace('T', '-')
  return `流放助手-诊断-${value}.json`
}

export function safeExportResult(filePath) {
  return { success: true, canceled: false, fileName: path.basename(filePath) }
}
