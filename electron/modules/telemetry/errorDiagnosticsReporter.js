/**
 * Purpose: 统一承载「未匹配中文词缀行」与「全功能运行期报错」的脱敏、隐私硬拦截、去重聚合与静默批量上报。
 * Inputs: 业务采集点传入的未匹配中文行或运行期错误上下文，以及 FeedbackAuthClient、FEEDBACK_CONFIG、runtimeMode 等宿主依赖。
 * Outputs: 向 /api/client/v1/unmatched-cn-lines 与 /api/client/v1/runtime-error-reports 异步批量发送脱敏去重后的诊断记录。
 * Preconditions: 仅正式打包版（runtimeMode === 'packaged'）默认启用外发；所有出站载荷均经过严格隐私拦截与 32 KiB 字节上限分包。
 * Edge cases: 网络离线、401 令牌过期、5xx/429 限流、落盘权限异常或非合法字段均静默降级，绝不抛错或阻塞主链路。
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { FEEDBACK_CONFIG, feedbackApiUrl, isDailyUsageConfigured } from '../feedback/config.js'
import {
  containsForbiddenPrivacyText,
  deepContainsForbiddenPrivacy
} from '../affixPatch/telemetryReporter.js'
import {
  isBenignResizeObserverError,
  isLocalOfflineNetworkError
} from '../../../shared/runtimeErrorNoise.js'

export const MAX_TEXT_LENGTH = 240
export const MAX_BODY_BYTES = 32768
const MAX_ITEMS_PER_REQUEST = 50
const MAX_BATCHES_PER_FLUSH = 16
const MAX_PENDING_ENTRIES = 256
const MAX_DEDUP_ENTRIES = 512
const DEFAULT_DEDUP_RETENTION_MS = 24 * 60 * 60 * 1000
const DEFAULT_DEBOUNCE_MS = 30 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15 * 1000
const DEFAULT_RETRY_BASE_MS = 60 * 1000
const DEFAULT_RETRY_MAX_MS = 30 * 60 * 1000
const DEFAULT_MAX_RETRY_ATTEMPTS = 5

const ALLOWED_SERVER_MODES = new Set(['cn', 'international'])

export const ALLOWED_UNMATCHED_FEATURE_KEYS = new Set([
  'item_craft',
  'map_roll',
  'price_check',
  'bestiary',
  'faustus',
  'other'
])

export const ALLOWED_UNMATCHED_ERROR_CODES = new Set([
  'LOCALIZATION_UNRESOLVED',
  'LOCALIZATION_HEADER_UNRESOLVED',
  'LOCALIZATION_STATS_PARTIAL',
  'LOCALIZATION_LINES_IGNORED'
])

export const ALLOWED_RUNTIME_MODULE_KEYS = new Set([
  'dashboard_quick_session',
  'item_craft',
  'map_roll',
  'price_check',
  'faustus',
  'flask',
  'mechanics_roll',
  'bestiary',
  'pob',
  'challenges',
  'boss_profit',
  'stash_trade',
  'localization',
  'elevated_automation',
  'ipc_main',
  'renderer_runtime',
  'other'
])

const ERROR_CODE_RE = /^[A-Z0-9_.-]{1,64}$/

// 绝不允许以任何形式上报的敏感凭证、交易备注与乱码特征（不经过脱敏直接拒报）
const HARD_BLOCKED_SECRET_OR_NOTE_PATTERNS = [
  /\uFFFD/,
  /~(?:price|b\/o)\b/i,
  /(?:^|[\s"'`(])Note:\s/i,
  /\bPOESESSID\b/i,
  /(?:^|[\s;,])(?:Set-)?Cookie\s*[:=]/i,
  /(?:^|[\s;,])Authorization\s*:\s*\S+/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:token|access_token|refresh_token|id_token|session_id|session_token|auth_token|api_key|secret_key|password|passwd|cookie)\s*[:=]\s*[^\s,;'"&]{4,}/i,
  /[?&](?:token|access_token|refresh_token|session|session_id|key|secret|password|auth|code)=[^&\s]{4,}/i,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/
]

// 正常取消、预期业务提示与独立通道错误：不计入运行期报错
const IGNORED_RUNTIME_ERROR_CODES = new Set([
  'CANCELLED',
  'CANCELED',
  'ABORTED',
  'ABORT_ERR',
  'USER_STOPPED',
  'USER_CANCELLED',
  'USER_CANCELED',
  'SCAN_CANCELLED',
  'EMERGENCY_STOPPED',
  'MANUAL_STOP',
  'USER_MOUSE_MOVED',
  'USER',
  'SHORTCUT',
  'COMPLETED',
  'APPLICATION_EXIT',
  'DISABLED',
  'SHOP_FULL',
  'PRICE_CHECK_DISABLED',
  'SERVER_FEATURE_UNAVAILABLE',
  'SERVER_SWITCHING',
  'UNAUTHENTICATED',
  'TRADE_UNAUTHENTICATED',
  'AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'NEED_LOGIN',
  'LOGIN_REQUIRED',
  'NOT_LOGGED_IN',
  'NO_LEAGUE',
  'PLAYER_NOT_IN_LEAGUE',
  'HIDEOUT_TRAVEL_PRECONDITION',
  'LISTING_UNAVAILABLE',
  'LISTING_GONE',
  'MARKET_PRICE_UNAVAILABLE',
  'RATE_LIMITED',
  'TRADE_RATE_LIMITED',
  'STASH_NOT_FOUND',
  'CLIPBOARD_CAPTURE_EMPTY',
  'CONFIGURATION_REQUIRED',
  'GAME_NOT_FOREGROUND',
  'GAME_NOT_FOUND',
  'GAME_WINDOW_MINIMIZED',
  'PROCESS_NOT_WHITELISTED',
  'FOCUS_LOST',
  'WINDOW_NOT_FOUND',
  'BUSY',
  'LOCK_BUSY',
  'AUTOMATION_LOCK_BUSY',
  'AUTOMATION_RUNNING',
  'ALREADY_RUNNING',
  'LOCALIZATION_UNAVAILABLE',
  'LOCALIZATION_PRECONDITION',
  'LOCALIZATION_UNRESOLVED',
  'LOCALIZATION_HEADER_UNRESOLVED',
  'UNSUPPORTED_POE2_ITEM',
  'POE2_ITEM_UNSUPPORTED',
  'POE2_UNSUPPORTED',
  'UNSUPPORTED_POE2_GAME',
  'POE2_NOT_SUPPORTED',
  'GUIDE_OVERLAY_UNAVAILABLE',
  'AI_NOT_CONFIGURED',
  // BYOK 用户自配外部/本地 AI 接口报错（401/403 地区限制/404 模型名错误/网络不通等外部配置噪音）
  'AI_REQUEST_FAILED',
  'BUILD_NOT_LOADED',
  'INVALID_BUILD_INPUT',
  'POB_NOT_INSTALLED',
  'POB_VERSION_OUTDATED',
  'POB_ALREADY_RUNNING',
  'DEFAULT_BROWSER_NOT_FOUND',
  'PRIVATE_PROFILE',
  // 做装/洗图正常业务停机、通货/精华空槽与物品本身不可制作拦截（真实剪贴板锁死/读失败/OCR异常仍保留上报）
  'CURRENCY_DEPLETED',
  'CURRENCY_NOT_FOUND',
  'CURRENCY_TYPE_MISMATCH',
  'ESSENCE_NOT_FOUND',
  'ESSENCE_TYPE_MISMATCH',
  'CONFIGURATION_MISSING',
  'AFFIX_ITEM_LEVEL_INSUFFICIENT',
  'ITEM_LEGENDARY',
  'ITEM_CORRUPTED',
  'ITEM_UNMODIFIABLE',
  'ITEM_UNIDENTIFIED',
  'FRACTURED_ITEM_PREPARATION_UNSUPPORTED',
  'ELDRITCH_UNSUPPORTED_RARITY',
  'ELDRITCH_CORRUPTED',
  'ELDRITCH_UNMODIFIABLE',
  'ELDRITCH_UNSUPPORTED_BASE',
  'ELDRITCH_INFLUENCED',
  'BATCH_EMPTY',
  'BATCH_CONFIG_INVALID',
  'INVENTORY_GRID_INVALID',
  'MAP_SELECTION_COUNT_INVALID',
  'MAP_NOT_FOUND_IN_INVENTORY',
  // 做装模拟器手动编辑预期业务/输入校验（如前缀/后缀上限、互斥词缀组、底材/范围约束）
  'CRAFTING_VALIDATION_ERROR'
])

function trunc(value, maxLen = MAX_TEXT_LENGTH) {
  const str = String(value ?? '').trim()
  return str.length <= maxLen ? str : str.slice(0, maxLen)
}

export function containsHardBlockedSecretOrTradeNote(value) {
  if (typeof value !== 'string' || !value) return false
  return HARD_BLOCKED_SECRET_OR_NOTE_PATTERNS.some(re => re.test(value))
}

export function containsStrictPrivacyOrSecret(value) {
  if (typeof value !== 'string' || !value) return false
  return containsForbiddenPrivacyText(value) || containsHardBlockedSecretOrTradeNote(value)
}

export function deepContainsStrictPrivacy(node) {
  if (deepContainsForbiddenPrivacy(node)) return true
  if (typeof node === 'string') return containsStrictPrivacyOrSecret(node)
  if (Array.isArray(node)) return node.some(deepContainsStrictPrivacy)
  if (node && typeof node === 'object') {
    for (const val of Object.values(node)) {
      if (deepContainsStrictPrivacy(val)) return true
    }
  }
  return false
}

export function normalizeErrorCode(rawCode, fallback = 'RUNTIME_ERROR') {
  const raw = String(rawCode ?? '').trim().toUpperCase()
  if (!raw) return fallback
  const cleaned = raw.replace(/[^A-Z0-9_.]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64)
  if (!cleaned || !ERROR_CODE_RE.test(cleaned)) return fallback
  return cleaned
}

function replacePathsAndUrls(text) {
  return String(text || '')
    .replace(/file:\/\/\/?[^\s"'`<>)\]]+/gi, '<path>')
    .replace(/https?:\/\/[^\s"'`<>)\]]+/gi, '<url>')
    .replace(/(?<!\\)\\\\[^\s\\"'`<>|]+\\[^\s"'`<>|,;)\]]*/g, '<path>')
    .replace(/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s"'`<>|,;)\]]*/g, '<path>')
    .replace(/(?<![A-Za-z0-9_.-])\/(?:Users|home|var|tmp|opt|etc|Volumes|private)\/[^\s"'`<>|,;)\]]*/gi, '<path>')
    .replace(/[\\/]Users[\\/][^\s"'`<>|,;)\]]*/gi, '<path>')
}

function normalizeDynamicTokens(text) {
  return String(text || '')
    .replace(/[（(]\s*-?\d+(?:\.\d+)?\s*[-–—~～]\s*-?\d+(?:\.\d+)?\s*[）)]/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b(?:0x)?[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 脱敏并校验单条未匹配中文词缀行。
 * 含盘符/UNC 路径、Users、账号/Cookie/Token、~price/~b/o、Note:、U+FFFD 时直接硬拦截返回 null。
 */
export function sanitizeUnmatchedCnLine(rawLine) {
  const firstLine = String(rawLine ?? '').split(/\r?\n/)[0].trim()
  if (!firstLine) return null
  if (containsStrictPrivacyOrSecret(firstLine)) return null

  const sampleRawLine = trunc(
    firstLine
      .replace(/https?:\/\/[^\s"'`<>)\]]+/gi, '<url>')
      .replace(/\s+/g, ' ')
      .trim(),
    MAX_TEXT_LENGTH
  )
  if (!sampleRawLine || containsStrictPrivacyOrSecret(sampleRawLine)) return null

  const normalizedLine = trunc(normalizeDynamicTokens(sampleRawLine), MAX_TEXT_LENGTH)
  if (!normalizedLine || containsStrictPrivacyOrSecret(normalizedLine)) return null

  return { normalizedLine, sampleRawLine }
}

/**
 * 脱敏并归一化运行期错误文本。
 * 含 Cookie/Token/账号、~price/~b/o、Note:、U+FFFD 时直接硬拦截返回 null；
 * 路径、URL、UUID、长十六进制串与数字自动脱敏归一化，并经最终严格隐私门控确认无泄漏。
 */
export function sanitizeRuntimeErrorMessage(rawMessage) {
  const raw = String(rawMessage ?? '')
    .split(/\r?\n/)
    .map(part => part.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' | ')
    .trim()
  if (!raw) return null
  if (containsHardBlockedSecretOrTradeNote(raw)) return null

  const sampleMessage = trunc(
    replacePathsAndUrls(raw).replace(/\s+/g, ' ').trim(),
    MAX_TEXT_LENGTH
  )
  if (!sampleMessage || containsStrictPrivacyOrSecret(sampleMessage)) return null

  const normalizedMessage = trunc(normalizeDynamicTokens(sampleMessage), MAX_TEXT_LENGTH)
  if (!normalizedMessage || containsStrictPrivacyOrSecret(normalizedMessage)) return null

  return { normalizedMessage, sampleMessage }
}

export function shouldIgnoreRuntimeError({ error = null, errorCode = '', message = '', result = null } = {}) {
  if (error?.name === 'AbortError') return true
  if (error?.telemetryReported === true) return true
  if (result && typeof result === 'object') {
    if (result.telemetryReported === true) return true
    if (result.cancelled === true || result.canceled === true) return true
    if (result.configurationRequired === true) return true
    if (typeof result.configurationIssueId === 'string' && result.configurationIssueId.trim()) return true
    if (result.busy === true) return true
  }
  const code = normalizeErrorCode(errorCode || error?.code || '', '')
  if (code && IGNORED_RUNTIME_ERROR_CODES.has(code)) return true
  const lowerMsg = String(message || error?.message || '').trim().toLowerCase()
  if (lowerMsg === 'aborted' || lowerMsg === 'cancelled' || lowerMsg === 'canceled') return true
  if (isBenignResizeObserverError({ error, message })) return true
  if (isLocalOfflineNetworkError({ error, errorCode, message })) return true
  return false
}

export function resolveModuleKeyForIpcChannel(channel, args = []) {
  const name = String(channel || '')
  if (!name) return 'ipc_main'
  if (name === 'generate-and-execute-script') {
    return args[0]?.mode === 'map' ? 'map_roll' : 'item_craft'
  }
  if (/^faustus[:\-]/.test(name)) return 'faustus'
  if (/^boss-profit:/.test(name)) return 'boss_profit'
  if (/^challenges:/.test(name)) return 'challenges'
  if (/^pob-/.test(name)) return 'pob'
  if (/^(?:bestiary-|beast-market:)/.test(name)) return 'bestiary'
  if (/^combat-(?:.*-)?mechanic(?:-|$)/.test(name)) return 'mechanics_roll'
  if (/^combat-/.test(name)) return 'flask'
  if (/^price-check-/.test(name)) return 'price_check'
  if (/^localization:/.test(name)) return 'localization'
  if (/^(?:crafting-|batch-crafting-)/.test(name)) return 'item_craft'
  if (/^(?:map-tracker:|atlas-tree)/.test(name)) return 'map_roll'
  if (/^elevated-/.test(name)) return 'elevated_automation'
  if (/^(?:stash-|chaos-recipe-|valuable-bases:|start-bag-|bag-|junfeng-)/.test(name)) return 'stash_trade'
  return 'ipc_main'
}

/**
 * 统一包装 ipcMain.handle，自动采集核心业务 IPC 抛出异常与非预期业务失败，不影响原返回值/异常语义。
 */
export function installIpcErrorDiagnostics(ipcMain, getReporter) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return
  const baseHandle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => baseHandle(channel, (event, ...args) => {
    if (channel === 'telemetry:report-runtime-error') {
      return listener(event, ...args)
    }
    const reportFailure = ({ error = null, errorCode = '', message = '', result = null }) => {
      try {
        const reporter = typeof getReporter === 'function' ? getReporter() : getReporter
        if (!reporter || typeof reporter.recordRuntimeError !== 'function') return
        if (shouldIgnoreRuntimeError({ error, errorCode, message, result })) return
        const resolvedMessage = message || error?.message || ''
        if (!resolvedMessage) return
        const moduleKey = resolveModuleKeyForIpcChannel(channel, args)
        void reporter.recordRuntimeError({
          moduleKey,
          errorCode: errorCode || error?.code || 'IPC_ERROR',
          message: resolvedMessage,
          stage: `ipc:${channel}`
        })
      } catch {
        /* 遥测采集绝不影响业务 IPC */
      }
    }
    const observeResult = (value) => {
      if (!value || typeof value !== 'object') return
      if (value.success !== false && value.ok !== false) return
      const errObj = value.error && typeof value.error === 'object' ? value.error : null
      const code = errObj?.code || value.errorCode || value.code || value.failureCode || ''
      let message = errObj?.message || (typeof value.error === 'string' ? value.error : '') || value.message || ''
      if (!message) return
      const moduleKey = resolveModuleKeyForIpcChannel(channel, args)
      if (moduleKey === 'localization' && errObj && !message.includes('[')) {
        const safeToken = raw => (typeof raw === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(raw.trim()) ? raw.trim() : '')
        const reasonCode = safeToken(errObj.reasonCode)
        if (reasonCode === 'data_invalid' || reasonCode === 'unexpected_error') {
          const errorType = safeToken(errObj.errorType)
          const phase = safeToken(errObj.phase)
          const detailTag = `${reasonCode}${errorType ? `:${errorType}` : ''}${phase ? `@${phase}` : ''}`
          message = `${message} [${detailTag}]`
        }
      }
      reportFailure({ errorCode: code || 'IPC_FAILED', message, result: value })
    }
    try {
      const output = listener(event, ...args)
      if (output && typeof output.then === 'function') {
        return output.then(
          (value) => {
            observeResult(value)
            return value
          },
          (error) => {
            reportFailure({ error, errorCode: error?.code || 'IPC_EXCEPTION' })
            throw error
          }
        )
      }
      observeResult(output)
      return output
    } catch (error) {
      reportFailure({ error, errorCode: error?.code || 'IPC_EXCEPTION' })
      throw error
    }
  })
}

function normalizeServerMode(value) {
  return ALLOWED_SERVER_MODES.has(value) ? value : 'cn'
}

function normalizeRuleSeq(value) {
  const num = Number(value)
  return Number.isInteger(num) && num >= 0 && num <= 2147483647 ? num : 0
}

function normalizeIsoTimestamp(value, fallbackMs) {
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString()
  }
  return new Date(fallbackMs).toISOString()
}

function sanitizeStage(rawStage) {
  const cleaned = trunc(replacePathsAndUrls(String(rawStage ?? '')).replace(/\s+/g, ' '), 64)
  if (!cleaned || containsStrictPrivacyOrSecret(cleaned)) return ''
  return cleaned
}

function sanitizeCategory(rawCategory) {
  const cleaned = trunc(String(rawCategory ?? '').replace(/\s+/g, ' '), 64)
  if (!cleaned || containsStrictPrivacyOrSecret(cleaned)) return ''
  return cleaned
}

function fitItemsWithinByteLimit(envelopeBase, items) {
  const selected = []
  for (const item of items.slice(0, MAX_ITEMS_PER_REQUEST)) {
    const candidate = [...selected, item]
    const bytes = Buffer.byteLength(JSON.stringify({ ...envelopeBase, items: candidate }), 'utf8')
    if (bytes <= MAX_BODY_BYTES) {
      selected.push(item)
    } else {
      break
    }
  }
  return selected
}

async function writeFileAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.rename(tmpPath, filePath)
  } catch (error) {
    try { await fs.unlink(tmpPath) } catch { /* ignore cleanup */ }
    throw error
  }
}

export class ErrorDiagnosticsReporter {
  constructor({
    userDataPath = '',
    config = FEEDBACK_CONFIG,
    auth = null,
    fetchImpl = (...args) => fetch(...args),
    appVersion = '0.0.0',
    runtimeMode = 'development',
    allowUnpackaged = false,
    getServerMode = () => 'cn',
    getRuleSeq = () => 0,
    getGameVersion = () => '',
    debounceMs = DEFAULT_DEBOUNCE_MS,
    retryBaseMs = DEFAULT_RETRY_BASE_MS,
    retryMaxMs = DEFAULT_RETRY_MAX_MS,
    maxRetryAttempts = DEFAULT_MAX_RETRY_ATTEMPTS,
    dedupRetentionMs = DEFAULT_DEDUP_RETENTION_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    now = () => Date.now(),
    logger = null
  } = {}) {
    this.userDataPath = userDataPath ? path.resolve(userDataPath) : ''
    this.statePath = this.userDataPath
      ? path.join(this.userDataPath, 'feedback', 'error-diagnostics-state.json')
      : ''
    this.config = config
    this.auth = auth
    this.fetchImpl = fetchImpl
    this.clientVersion = trunc(appVersion || '0.0.0', 32) || '0.0.0'
    this.runtimeMode = String(runtimeMode || 'development')
    this.allowUnpackaged = Boolean(allowUnpackaged)
    this.getServerMode = typeof getServerMode === 'function' ? getServerMode : () => String(getServerMode || 'cn')
    this.getRuleSeq = typeof getRuleSeq === 'function' ? getRuleSeq : () => Number(getRuleSeq) || 0
    this.getGameVersion = typeof getGameVersion === 'function' ? getGameVersion : () => String(getGameVersion || '')
    this.debounceMs = Math.max(0, Number(debounceMs) || 0)
    this.retryBaseMs = Math.max(10, Number(retryBaseMs) || DEFAULT_RETRY_BASE_MS)
    this.retryMaxMs = Math.max(this.retryBaseMs, Number(retryMaxMs) || DEFAULT_RETRY_MAX_MS)
    this.maxRetryAttempts = Math.max(1, Number(maxRetryAttempts) || DEFAULT_MAX_RETRY_ATTEMPTS)
    this.dedupRetentionMs = Math.max(1000, Number(dedupRetentionMs) || DEFAULT_DEDUP_RETENTION_MS)
    this.requestTimeoutMs = Math.max(1000, Number(requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS)
    this.now = now
    this.logger = logger

    this.loaded = false
    this.loadPromise = null
    this.unmatchedSent = new Map() // dedupKey -> sentAtMs
    this.runtimeErrorSent = new Map() // dedupKey -> sentAtMs
    this.unmatchedPending = new Map() // dedupKey -> { meta, item }
    this.runtimeErrorPending = new Map() // dedupKey -> { meta, item }
    this.debounceTimer = null
    this.retryTimer = null
    this.retryAttempt = 0
    this.inFlight = null
    this.stopped = false
  }

  isEnabled() {
    if (this.stopped) return false
    if (!this.allowUnpackaged && this.runtimeMode !== 'packaged') return false
    if (!this.auth || typeof this.auth.getSession !== 'function') return false
    return isDailyUsageConfigured(this.config)
  }

  _resolveContext(overrides = {}) {
    let rawServerMode = overrides.serverMode
    if (!rawServerMode) {
      try { rawServerMode = this.getServerMode() } catch { rawServerMode = 'cn' }
    }
    let rawRuleSeq = overrides.ruleSeq
    if (rawRuleSeq === undefined || rawRuleSeq === null) {
      try { rawRuleSeq = this.getRuleSeq() } catch { rawRuleSeq = 0 }
    }
    let rawGameVersion = overrides.gameVersion
    if (rawGameVersion === undefined || rawGameVersion === null) {
      try { rawGameVersion = this.getGameVersion() } catch { rawGameVersion = '' }
    }
    const gameVersion = trunc(rawGameVersion || '', 32)
    return {
      serverMode: normalizeServerMode(rawServerMode),
      ruleSeq: normalizeRuleSeq(rawRuleSeq),
      gameVersion: containsStrictPrivacyOrSecret(gameVersion) ? '' : gameVersion
    }
  }

  unmatchedDedupKey({ serverMode, featureKey, ruleSeq, normalizedLine }) {
    return `${serverMode}|${featureKey}|${ruleSeq}|${normalizedLine}`
  }

  runtimeErrorDedupKey({ serverMode, moduleKey, errorCode, clientVersion, normalizedMessage }) {
    return `${serverMode}|${moduleKey}|${errorCode}|${clientVersion}|${normalizedMessage}`
  }

  _pruneSentMap(map, referenceNow = this.now()) {
    const cutoff = referenceNow - this.dedupRetentionMs
    for (const [key, sentAt] of map.entries()) {
      if (!Number.isFinite(sentAt) || sentAt < cutoff) {
        map.delete(key)
      }
    }
    if (map.size > MAX_DEDUP_ENTRIES) {
      const sorted = [...map.entries()].sort((a, b) => a[1] - b[1])
      const removeCount = sorted.length - MAX_DEDUP_ENTRIES
      for (let i = 0; i < removeCount; i += 1) {
        map.delete(sorted[i][0])
      }
    }
  }

  async ensureLoaded() {
    if (this.loaded) return
    if (!this.statePath) {
      this.loaded = true
      return
    }
    if (!this.loadPromise) {
      this.loadPromise = fs.readFile(this.statePath, 'utf8')
        .then((raw) => {
          const parsed = JSON.parse(raw)
          const loadInto = (src, dest) => {
            if (!src || typeof src !== 'object') return
            for (const [key, sentAt] of Object.entries(src)) {
              const ts = Number(sentAt)
              if (typeof key === 'string' && key && Number.isFinite(ts)) {
                dest.set(key, ts)
              }
            }
          }
          loadInto(parsed?.unmatchedSent, this.unmatchedSent)
          loadInto(parsed?.runtimeErrorSent, this.runtimeErrorSent)
          this._pruneSentMap(this.unmatchedSent)
          this._pruneSentMap(this.runtimeErrorSent)
        })
        .catch(() => { /* 状态文件不存在或损坏时从空集合开始 */ })
        .finally(() => {
          this.loaded = true
        })
    }
    await this.loadPromise
  }

  async persistState() {
    if (!this.statePath) return
    const nowMs = this.now()
    this._pruneSentMap(this.unmatchedSent, nowMs)
    this._pruneSentMap(this.runtimeErrorSent, nowMs)
    const payload = {
      schemaVersion: 1,
      updatedAt: new Date(nowMs).toISOString(),
      unmatchedSent: Object.fromEntries(this.unmatchedSent.entries()),
      runtimeErrorSent: Object.fromEntries(this.runtimeErrorSent.entries())
    }
    try {
      await writeFileAtomic(this.statePath, `${JSON.stringify(payload, null, 2)}\n`)
    } catch {
      /* 本地状态落盘失败不影响主流程 */
    }
  }

  async recordUnmatchedCnLines({
    lines = [],
    featureKey = 'other',
    itemCategory = '',
    errorCode = 'LOCALIZATION_UNRESOLVED',
    serverMode = null,
    ruleSeq = null,
    gameVersion = null
  } = {}) {
    try {
      if (this.stopped) return { queuedCount: 0, deduplicatedCount: 0, rejectedCount: 0, reason: 'stopped' }
      const rawLines = Array.isArray(lines) ? lines : [lines]
      if (!rawLines.length) return { queuedCount: 0, deduplicatedCount: 0, rejectedCount: 0 }

      await this.ensureLoaded()
      const nowMs = this.now()
      const nowIso = normalizeIsoTimestamp(null, nowMs)
      this._pruneSentMap(this.unmatchedSent, nowMs)

      const ctx = this._resolveContext({ serverMode, ruleSeq, gameVersion })
      const resolvedFeatureKey = ALLOWED_UNMATCHED_FEATURE_KEYS.has(featureKey) ? featureKey : 'other'
      const resolvedErrorCode = ALLOWED_UNMATCHED_ERROR_CODES.has(errorCode) ? errorCode : 'LOCALIZATION_UNRESOLVED'
      const resolvedCategory = sanitizeCategory(itemCategory)

      let queuedCount = 0
      let deduplicatedCount = 0
      let rejectedCount = 0

      for (const rawLine of rawLines) {
        const sanitized = sanitizeUnmatchedCnLine(rawLine)
        if (!sanitized) {
          rejectedCount += 1
          continue
        }
        const key = this.unmatchedDedupKey({
          serverMode: ctx.serverMode,
          featureKey: resolvedFeatureKey,
          ruleSeq: ctx.ruleSeq,
          normalizedLine: sanitized.normalizedLine
        })
        if (this.unmatchedSent.has(key)) {
          deduplicatedCount += 1
          continue
        }
        const existing = this.unmatchedPending.get(key)
        if (existing) {
          existing.item.hitCount += 1
          existing.item.lastSeenAt = nowIso
          if (!existing.item.itemCategory && resolvedCategory) {
            existing.item.itemCategory = resolvedCategory
          }
          queuedCount += 1
          continue
        }
        if (this.unmatchedPending.size >= MAX_PENDING_ENTRIES) {
          const oldestKey = this.unmatchedPending.keys().next().value
          this.unmatchedPending.delete(oldestKey)
        }
        this.unmatchedPending.set(key, {
          meta: ctx,
          item: {
            normalizedLine: sanitized.normalizedLine,
            sampleRawLine: sanitized.sampleRawLine,
            featureKey: resolvedFeatureKey,
            itemCategory: resolvedCategory,
            errorCode: resolvedErrorCode,
            hitCount: 1,
            firstSeenAt: nowIso,
            lastSeenAt: nowIso
          }
        })
        queuedCount += 1
      }

      if (queuedCount > 0 && this.isEnabled()) {
        this._scheduleDebounce()
      }

      return {
        queuedCount,
        deduplicatedCount,
        rejectedCount,
        scheduled: queuedCount > 0 && this.isEnabled()
      }
    } catch {
      return { queuedCount: 0, deduplicatedCount: 0, rejectedCount: 0, reason: 'internal_error' }
    }
  }

  async recordRuntimeError({
    moduleKey = 'other',
    errorCode = '',
    message = '',
    error = null,
    onDelivered = null,
    stage = '',
    serverMode = null,
    ruleSeq = null,
    gameVersion = null
  } = {}) {
    try {
      if (this.stopped) return { queued: false, reason: 'stopped' }
      const rawMessage = message || error?.message || (typeof error === 'string' ? error : '')
      const rawCode = errorCode || error?.code || (error?.name && error.name !== 'Error' ? error.name : '')
      if (shouldIgnoreRuntimeError({ error, errorCode: rawCode, message: rawMessage })) {
        return { queued: false, reason: 'ignored' }
      }

      const sanitized = sanitizeRuntimeErrorMessage(rawMessage)
      if (!sanitized) return { queued: false, reason: 'invalid_or_redacted' }

      await this.ensureLoaded()
      const nowMs = this.now()
      const nowIso = normalizeIsoTimestamp(null, nowMs)
      this._pruneSentMap(this.runtimeErrorSent, nowMs)

      const ctx = this._resolveContext({ serverMode, ruleSeq, gameVersion })
      const resolvedModuleKey = ALLOWED_RUNTIME_MODULE_KEYS.has(moduleKey) ? moduleKey : 'other'
      const resolvedErrorCode = normalizeErrorCode(rawCode, 'RUNTIME_ERROR')
      const resolvedStage = sanitizeStage(stage)

      const key = this.runtimeErrorDedupKey({
        serverMode: ctx.serverMode,
        moduleKey: resolvedModuleKey,
        errorCode: resolvedErrorCode,
        clientVersion: this.clientVersion,
        normalizedMessage: sanitized.normalizedMessage
      })

      if (this.runtimeErrorSent.has(key)) {
        return { queued: false, reason: 'deduplicated', key }
      }

      const existing = this.runtimeErrorPending.get(key)
      if (existing) {
        existing.item.hitCount += 1
        existing.item.lastSeenAt = nowIso
        if (!existing.item.stage && resolvedStage) {
          existing.item.stage = resolvedStage
        }
      } else {
        if (this.runtimeErrorPending.size >= MAX_PENDING_ENTRIES) {
          const oldestKey = this.runtimeErrorPending.keys().next().value
          this.runtimeErrorPending.delete(oldestKey)
        }
        this.runtimeErrorPending.set(key, {
          meta: ctx,
          item: {
            moduleKey: resolvedModuleKey,
            errorCode: resolvedErrorCode,
            normalizedMessage: sanitized.normalizedMessage,
            sampleMessage: sanitized.sampleMessage,
            stage: resolvedStage,
            hitCount: 1,
            firstSeenAt: nowIso,
            lastSeenAt: nowIso
          }
        })
      }

      if (typeof onDelivered === 'function') {
        const entry = this.runtimeErrorPending.get(key)
        entry.receipts ??= new Set()
        entry.receipts.add(onDelivered)
      }
      if (!this.isEnabled()) {
        return { queued: true, scheduled: false, reason: 'disabled', key }
      }

      this._scheduleDebounce()
      return { queued: true, scheduled: true, key }
    } catch {
      return { queued: false, reason: 'internal_error' }
    }
  }

  _hasPending() {
    return this.unmatchedPending.size > 0 || this.runtimeErrorPending.size > 0
  }

  _scheduleDebounce() {
    if (this.stopped || this.retryTimer) return
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.flush()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  _scheduleRetry() {
    if (this.stopped || !this._hasPending()) return
    if (this.retryTimer) return
    if (this.retryAttempt >= this.maxRetryAttempts) {
      // 超过重试上限后静默放弃本轮退避调度，不阻塞也不死循环
      this.retryAttempt = 0
      return
    }
    const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** Math.min(this.retryAttempt, 8)))
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.flush()
    }, delay)
    this.retryTimer.unref?.()
  }

  async flush() {
    if (this.inFlight) return this.inFlight
    this.inFlight = this._doFlush().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  async _doFlush() {
    await this.ensureLoaded()
    if (!this.isEnabled() || !this._hasPending()) {
      return { unmatchedSent: 0, runtimeErrorSent: 0, skipped: true }
    }

    const unmatched = await this._flushChannel({
      endpoint: '/unmatched-cn-lines',
      pendingMap: this.unmatchedPending,
      sentMap: this.unmatchedSent
    })

    const runtimeErrors = await this._flushChannel({
      endpoint: '/runtime-error-reports',
      pendingMap: this.runtimeErrorPending,
      sentMap: this.runtimeErrorSent
    })

    if (unmatched.sent > 0 || runtimeErrors.sent > 0) {
      await this.persistState()
    }

    if (unmatched.retryScheduled || runtimeErrors.retryScheduled) {
      this._scheduleRetry()
    } else {
      this.retryAttempt = 0
      if (this._hasPending()) {
        this._scheduleDebounce()
      }
    }

    return {
      unmatchedSent: unmatched.sent,
      unmatchedDropped: unmatched.dropped,
      runtimeErrorSent: runtimeErrors.sent,
      runtimeErrorDropped: runtimeErrors.dropped,
      retryScheduled: Boolean(unmatched.retryScheduled || runtimeErrors.retryScheduled)
    }
  }

  async _flushChannel({ endpoint, pendingMap, sentMap }) {
    let totalSent = 0
    let totalDropped = 0
    let retryScheduled = false
    let batches = 0

    while (pendingMap.size > 0 && batches < MAX_BATCHES_PER_FLUSH && !this.stopped) {
      batches += 1
      const allEntries = [...pendingMap.entries()]
      const firstMeta = allEntries[0][1].meta
      const groupEntries = allEntries.filter(([, entry]) => (
        entry.meta.serverMode === firstMeta.serverMode
        && entry.meta.ruleSeq === firstMeta.ruleSeq
        && entry.meta.gameVersion === firstMeta.gameVersion
      ))

      const envelopeBase = {
        runtimeMode: this.runtimeMode,
        clientVersion: this.clientVersion,
        gameVersion: firstMeta.gameVersion,
        serverMode: firstMeta.serverMode,
        ruleSeq: firstMeta.ruleSeq
      }

      const batchItems = fitItemsWithinByteLimit(
        envelopeBase,
        groupEntries.map(([, entry]) => entry.item)
      )
      if (batchItems.length === 0) {
        // 单条异常超限直接丢弃避免阻塞后续条目
        pendingMap.delete(groupEntries[0][0])
        totalDropped += 1
        continue
      }

      const batchKeys = groupEntries.slice(0, batchItems.length).map(([key]) => key)
      const bodyObject = { ...envelopeBase, items: batchItems }

      // 最终出站隐私硬拦截
      if (deepContainsStrictPrivacy(bodyObject)) {
        for (const key of batchKeys) pendingMap.delete(key)
        totalDropped += batchKeys.length
        continue
      }

      const outcome = await this._postJson(endpoint, bodyObject)
      if (outcome.ok) {
        const ts = this.now()
        for (const key of batchKeys) {
          for (const acknowledge of pendingMap.get(key)?.receipts || []) {
            try { acknowledge() } catch { /* optional local journal */ }
          }
          pendingMap.delete(key)
          sentMap.set(key, ts)
        }
        totalSent += batchKeys.length
        continue
      }

      if (outcome.status === 400 || outcome.status === 422) {
        for (const key of batchKeys) pendingMap.delete(key)
        totalDropped += batchKeys.length
        continue
      }

      retryScheduled = true
      break
    }

    return { sent: totalSent, dropped: totalDropped, retryScheduled }
  }

  async _postJson(endpoint, bodyObject) {
    const url = feedbackApiUrl(this.config, endpoint)
    const bodyText = JSON.stringify(bodyObject)

    const sendOnce = async (forceRefreshToken = false) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)
      timer.unref?.()
      try {
        if (forceRefreshToken) this.auth.invalidate?.()
        const session = await this.auth.getSession({ force: forceRefreshToken, signal: controller.signal })
        const accessToken = session?.accessToken
        if (!accessToken) throw new Error('missing_access_token')
        return await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          },
          body: bodyText,
          signal: controller.signal
        })
      } finally {
        clearTimeout(timer)
      }
    }

    try {
      let response = await sendOnce(false)
      if (response?.status === 401) {
        response = await sendOnce(true)
      }
      const status = Number(response?.status || 0)
      return { ok: status >= 200 && status < 300, status }
    } catch {
      return { ok: false, status: 0 }
    }
  }

  stop() {
    this.stopped = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}
