import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ENGINE_API_VERSION,
  createEmptyServerCatalogPatch,
  decodeRulesBundle,
  verifyRulesEnvelope
} from '../../../shared/analysisRulesProtocol.js'
import { sanitizePythonRulesSnapshot } from '../../../shared/currencyIdentityRules.js'
import {
  createEmptyPobExportPatchSnapshot,
  sanitizePobExportPatchSnapshot
} from '../../../shared/pobExportPatchRules.js'
import {
  createEmptyPobAdvisorPatchSnapshot,
  sanitizePobAdvisorPatchSnapshot
} from '../../../shared/pobAdvisorPatchRules.js'
import { compareSemverLoose } from '../../../shared/semver.js'
import * as defaultBuiltinEngine from './engineEntry.js'
import defaultBuiltinMeta from './builtinMeta.json' with { type: 'json' }
import { loadSandboxedAnalysisEngine, runEngineSmokeCheck } from './sandbox.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PUBLIC_KEY_PATH = path.resolve(__dirname, '..', '..', 'assets', 'analysis-rules-public-key.pem')
const DEFAULT_BASE_URL = 'https://api.poetool.cn'
const DEFAULT_REQUEST_TIMEOUT_MS = 15000
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_RETRY_DELAY_MS = 300
// 当沙箱超时策略升级（例如全量词典构建获得独立批处理超时上限）时递增，
// 启动时自动清理上一策略因过短超时误伤的历史熔断记录。
const SANDBOX_POLICY_VERSION = 2
const TIMEOUT_FALLBACK_RE = /Script execution timed out|ERR_SCRIPT_EXECUTION_TIMEOUT/i
const NET_ERROR_TOKEN_RE = /\bnet::ERR_[A-Z0-9_]+\b/
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
  'ANALYSIS_RULES_REQUEST_TIMEOUT'
])
const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ANALYSIS_RULES_REQUEST_TIMEOUT',
  'net::ERR_TIMED_OUT',
  'net::ERR_CONNECTION_TIMED_OUT'
])
const TLS_ERROR_RE = /TLS|SSL|CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_SSL|ERR_CERT/i
const DNS_ERROR_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'net::ERR_NAME_NOT_RESOLVED'])
const PROXY_ERROR_CODES = new Set(['net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_TUNNEL_CONNECTION_FAILED'])
const REFUSED_ERROR_CODES = new Set(['ECONNREFUSED', 'net::ERR_CONNECTION_REFUSED'])
const RESET_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
  'net::ERR_CONNECTION_RESET',
  'net::ERR_CONNECTION_CLOSED',
  'net::ERR_CONNECTION_ABORTED'
])

const SYSTEM_ERROR_NAMES = new Set([
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'InternalError'
])

function readDefaultPublicKey() {
  try {
    return fs.readFileSync(DEFAULT_PUBLIC_KEY_PATH, 'utf8')
  } catch {
    return ''
  }
}

function normalizeBaseUrl(raw) {
  const value = String(raw || process.env.ANALYSIS_RULES_BASE_URL || DEFAULT_BASE_URL).trim()
  return (value || DEFAULT_BASE_URL).replace(/\/+$/, '')
}

export function compareAppVersions(left, right) {
  return compareSemverLoose(left, right)
}

function writeFileAtomicSync(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, data)
  try {
    fs.renameSync(tmpPath, targetPath)
  } catch (error) {
    try { fs.unlinkSync(tmpPath) } catch { /* ignore cleanup error */ }
    throw error
  }
}

function writeJsonAtomicSync(targetPath, value) {
  writeFileAtomicSync(targetPath, `${JSON.stringify(value, null, 2)}\n`)
}

function isBusinessError(error) {
  if (!error || typeof error !== 'object') return false
  if (error.isBusinessError === true) return true
  if (error.name === 'ChaosRecipeError') return true
  const code = typeof error.code === 'string' ? error.code : ''
  if (!code) return false
  if (code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return false
  if (code.startsWith('LOCALIZATION_') || code.startsWith('CHAOS_') || code.startsWith('PRICE_CHECK_')) {
    return true
  }
  return !code.startsWith('ERR_') && !SYSTEM_ERROR_NAMES.has(error.name)
}

function shouldTripCircuitBreaker(error) {
  if (!error || typeof error !== 'object') return true
  if (isBusinessError(error)) return false
  if (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return true
  if (SYSTEM_ERROR_NAMES.has(error.name)) return true
  return false
}

function wait(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

function createRequestTimeoutError(timeoutMs, cause = undefined) {
  const err = new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`, cause ? { cause } : undefined)
  err.name = 'TimeoutError'
  err.code = 'ANALYSIS_RULES_REQUEST_TIMEOUT'
  err.timeoutMs = timeoutMs
  err.retryable = true
  return err
}

function createHttpStatusError(stage, status, url) {
  const message = stage === 'bundle'
    ? `下载规则包对象失败：HTTP ${status}`
    : `检查规则更新失败：HTTP ${status}`
  const err = new Error(message)
  err.code = 'ANALYSIS_RULES_HTTP_ERROR'
  err.status = status
  err.stage = stage
  err.url = url
  err.retryable = status >= 500 && status < 600
  return err
}

function extractNetErrorToken(text) {
  const match = String(text || '').match(NET_ERROR_TOKEN_RE)
  return match ? match[0] : ''
}

function extractErrorDiagnostics(error) {
  const name = typeof error?.name === 'string' ? error.name : ''
  const message = typeof error?.message === 'string' ? error.message : String(error || '')
  const topCode = (typeof error?.code === 'string' && error.code.trim()) || extractNetErrorToken(message)

  const causes = []
  const visited = new Set([error])
  let current = error?.cause
  let depth = 0
  while (current && depth < 4 && !visited.has(current)) {
    visited.add(current)
    const cMsg = typeof current?.message === 'string' ? current.message : (typeof current === 'string' ? current : '')
    const cCode = (typeof current?.code === 'string' && current.code.trim()) || extractNetErrorToken(cMsg)
    causes.push({
      name: typeof current?.name === 'string' ? current.name : null,
      code: cCode || null,
      message: cMsg || null,
      syscall: typeof current?.syscall === 'string' ? current.syscall : null,
      errno: typeof current?.errno === 'number' || typeof current?.errno === 'string' ? current.errno : null
    })
    current = typeof current === 'object' ? current.cause : null
    depth += 1
  }

  const firstCauseWithCode = causes.find((item) => item.code)
  const firstCauseWithMsg = causes.find((item) => item.message)
  const causeCode = firstCauseWithCode?.code || ''
  const causeMessage = firstCauseWithMsg?.message || ''
  const code = topCode && topCode !== 'ANALYSIS_RULES_REQUEST_TIMEOUT'
    ? topCode
    : (causeCode || topCode)
  const combinedText = [name, message, topCode, ...causes.flatMap((c) => [c.name, c.code, c.message])]
    .filter(Boolean)
    .join(' | ')

  return {
    name,
    message,
    code,
    causeCode,
    causeMessage,
    causes,
    combinedText
  }
}

function isTimeoutFailure(error, diagnostics) {
  if (error?.code === 'ANALYSIS_RULES_REQUEST_TIMEOUT') return true
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return true
  if (TIMEOUT_ERROR_CODES.has(diagnostics.code) || TIMEOUT_ERROR_CODES.has(diagnostics.causeCode)) return true
  return /timed out|timeout|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT/i.test(diagnostics.combinedText)
}

function isRetryableTransportError(error, diagnostics) {
  if (!error) return false
  if (error.retryable === false) return false
  if (error.retryable === true) return true
  if (error instanceof SyntaxError) return false
  if (isTimeoutFailure(error, diagnostics)) return true
  if (/^fetch failed$/i.test(String(diagnostics.message || '').trim())) return true
  if (NET_ERROR_TOKEN_RE.test(diagnostics.combinedText)) return true
  if (RETRYABLE_NETWORK_CODES.has(diagnostics.code) || RETRYABLE_NETWORK_CODES.has(diagnostics.causeCode)) return true
  if (TLS_ERROR_RE.test(diagnostics.code) || TLS_ERROR_RE.test(diagnostics.causeCode)) return true
  return /socket hang up|network error|failed to fetch|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/i.test(diagnostics.combinedText)
}

function buildDiagnosticTag(error, diagnostics) {
  const candidates = [diagnostics.causeCode, diagnostics.code]
  for (const candidate of candidates) {
    if (candidate && candidate !== 'ANALYSIS_RULES_REQUEST_TIMEOUT' && candidate !== 'ANALYSIS_RULES_HTTP_ERROR') {
      return candidate
    }
  }
  if (diagnostics.causeMessage && !/^fetch failed$/i.test(diagnostics.causeMessage.trim())) {
    return diagnostics.causeMessage.trim().slice(0, 80)
  }
  if (error?.code === 'ANALYSIS_RULES_REQUEST_TIMEOUT' && Number.isFinite(error?.timeoutMs) && error.timeoutMs > 0) {
    return `超时 ${Math.max(1, Math.round(error.timeoutMs / 1000))}s`
  }
  return ''
}

function formatUpdateErrorMessage(error, diagnostics) {
  if (error?.code === 'ANALYSIS_RULES_HTTP_ERROR') {
    return error.message
  }
  if (!isRetryableTransportError(error, diagnostics) && !/^fetch failed$/i.test(String(diagnostics.message || '').trim())) {
    return diagnostics.message || String(error || '检查规则更新失败')
  }

  const tag = buildDiagnosticTag(error, diagnostics)
  const suffix = tag ? `（${tag}）` : ''
  const primaryCode = diagnostics.causeCode || diagnostics.code

  if (isTimeoutFailure(error, diagnostics)) {
    return `请求超时，请检查网络代理 / 加速器或稍后重试${suffix}`
  }
  if (PROXY_ERROR_CODES.has(primaryCode)) {
    return `代理连接失败，请检查网络代理 / 加速器设置后重试${suffix}`
  }
  if (DNS_ERROR_CODES.has(primaryCode)) {
    return `域名解析失败，请检查网络或网络代理 / 加速器设置后重试${suffix}`
  }
  if (TLS_ERROR_RE.test(diagnostics.combinedText)) {
    return `安全连接握手失败，请检查网络代理 / 加速器设置后重试${suffix}`
  }
  if (REFUSED_ERROR_CODES.has(primaryCode)) {
    return `连接被拒绝，请检查网络代理 / 加速器设置后重试${suffix}`
  }
  if (RESET_ERROR_CODES.has(primaryCode) || /socket hang up/i.test(diagnostics.combinedText)) {
    return `网络连接中断，请检查网络代理 / 加速器后重试${suffix}`
  }
  return `网络连接失败，请检查网络代理 / 加速器后重试${suffix}`
}

function createEmptyState() {
  return {
    activeReleaseId: null,
    etag: null,
    quarantinedReleases: [],
    lastCheckedAt: null,
    lastError: null,
    fallbackReason: null,
    sandboxPolicyVersion: SANDBOX_POLICY_VERSION
  }
}

export class AnalysisRulesManager extends EventEmitter {
  constructor({
    userDataDir = null,
    appVersion = '2.2.0',
    baseUrl = undefined,
    publicKeyPem = undefined,
    fetchImpl = undefined,
    builtinEngine = defaultBuiltinEngine,
    builtinMeta = defaultBuiltinMeta,
    timeoutMs = 1500,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    logger = console
  } = {}) {
    super()
    this.userDataDir = userDataDir ? path.resolve(userDataDir) : null
    this.storageDir = this.userDataDir ? path.join(this.userDataDir, 'analysis-rules') : null
    this.objectsDir = this.storageDir ? path.join(this.storageDir, 'objects') : null
    this.statePath = this.storageDir ? path.join(this.storageDir, 'state.json') : null
    this.envelopePath = this.storageDir ? path.join(this.storageDir, 'active-envelope.json') : null

    this.appVersion = String(appVersion || '2.2.0')
    this.baseUrl = normalizeBaseUrl(baseUrl)
    this.publicKeyPem = publicKeyPem !== undefined ? publicKeyPem : readDefaultPublicKey()
    this.fetchImpl = fetchImpl || globalThis.fetch?.bind(globalThis)
    this.builtinEngine = builtinEngine
    this.builtinMeta = {
      engineApiVersion: Number(builtinMeta?.engineApiVersion) || ENGINE_API_VERSION,
      releaseId: String(builtinMeta?.releaseId || 'builtin-2.2.0'),
      ruleSeq: Number(builtinMeta?.ruleSeq) || 0,
      gameVersion: String(builtinMeta?.gameVersion || '3.30.0')
    }
    this.timeoutMs = timeoutMs
    this.requestTimeoutMs = Math.max(100, Math.trunc(Number(requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS))
    this.maxRetries = Math.max(0, Math.trunc(Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : DEFAULT_MAX_RETRIES))
    this.retryDelayMs = Math.max(0, Math.trunc(Number.isFinite(Number(retryDelayMs)) ? Number(retryDelayMs) : DEFAULT_RETRY_DELAY_MS))
    this.logger = logger

    this.state = createEmptyState()
    this.activeSource = 'builtin'
    this.activeEngine = this.builtinEngine
    this.activeManifest = null
    this.activePatches = this.builtinEngine?.DEFAULT_CATALOG_PATCHES || {
      cn: createEmptyServerCatalogPatch(),
      international: createEmptyServerCatalogPatch()
    }
    this.status = 'idle'
    this._checkingPromise = null
    this._pobAdvisorPatchCache = null
    this._localizationDictCache = new WeakMap()
    this._localizationDictInFlight = new WeakMap()
    this._localizationDictActiveStates = new Set()
  }

  _resetLocalizationDictState() {
    for (const state of this._localizationDictActiveStates) {
      state.cancelled = true
    }
    this._localizationDictActiveStates.clear()
    this._localizationDictCache = new WeakMap()
    this._localizationDictInFlight = new WeakMap()
  }

  _loadStateFromDisk() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return createEmptyState()
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'))
      const parsedPolicyVersion = Number(parsed?.sandboxPolicyVersion)
      return {
        activeReleaseId: typeof parsed?.activeReleaseId === 'string' ? parsed.activeReleaseId : null,
        etag: typeof parsed?.etag === 'string' ? parsed.etag : null,
        quarantinedReleases: Array.isArray(parsed?.quarantinedReleases)
          ? [...new Set(parsed.quarantinedReleases.filter((item) => typeof item === 'string' && item))]
          : [],
        lastCheckedAt: typeof parsed?.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
        lastError: typeof parsed?.lastError === 'string' ? parsed.lastError : null,
        fallbackReason: typeof parsed?.fallbackReason === 'string' ? parsed.fallbackReason : null,
        sandboxPolicyVersion: Number.isFinite(parsedPolicyVersion) && parsedPolicyVersion > 0
          ? Math.trunc(parsedPolicyVersion)
          : 1
      }
    } catch {
      return createEmptyState()
    }
  }

  _persistState() {
    if (!this.statePath) return
    try {
      writeJsonAtomicSync(this.statePath, this.state)
    } catch (error) {
      this.logger?.warn?.('[analysis-rules] 持久化状态失败', { reason: error?.message })
    }
  }

  _removeActiveEnvelope() {
    if (!this.envelopePath) return
    try {
      if (fs.existsSync(this.envelopePath)) fs.unlinkSync(this.envelopePath)
    } catch {
      // ignore cleanup error
    }
  }

  _setBuiltinActive({ status = 'idle', fallbackReason = null, clearEtag = false } = {}) {
    this.activeSource = 'builtin'
    this.activeEngine = this.builtinEngine
    this.activeManifest = null
    this.activePatches = this.builtinEngine?.DEFAULT_CATALOG_PATCHES || {
      cn: createEmptyServerCatalogPatch(),
      international: createEmptyServerCatalogPatch()
    }
    this.status = status
    this.state.activeReleaseId = null
    this.state.fallbackReason = fallbackReason
    if (clearEtag) this.state.etag = null
    this._pobAdvisorPatchCache = null
    this._resetLocalizationDictState()
  }

  _activateCloudEngine(manifest, engine, catalogPatches, { status = 'updated', etag = undefined } = {}) {
    this.activeSource = 'cloud'
    this.activeEngine = engine
    this.activeManifest = manifest
    this.activePatches = catalogPatches
    this.status = status
    this.state.activeReleaseId = manifest.releaseId
    this.state.fallbackReason = null
    this.state.lastError = null
    if (etag !== undefined) this.state.etag = etag
    this._pobAdvisorPatchCache = null
    this._resetLocalizationDictState()
  }

  _migrateLegacyTimeoutFallback() {
    if ((this.state.sandboxPolicyVersion || 1) >= SANDBOX_POLICY_VERSION) return false
    this.state.sandboxPolicyVersion = SANDBOX_POLICY_VERSION
    const reasonText = `${this.state.fallbackReason || ''}\n${this.state.lastError || ''}`
    if (!TIMEOUT_FALLBACK_RE.test(reasonText)) return false

    const matchedRelease = String(this.state.fallbackReason || '').match(/云端规则\s+([^\s]+)\s+在执行/)
    if (matchedRelease?.[1]) {
      this.state.quarantinedReleases = this.state.quarantinedReleases.filter((id) => id !== matchedRelease[1])
    } else if (/createLocalizationDictionary/i.test(reasonText)) {
      this.state.quarantinedReleases = []
    }
    this.state.fallbackReason = null
    this.state.lastError = null
    this.state.etag = null
    this.logger?.info?.('[analysis-rules] 沙箱超时策略已升级，自动解除旧超时误熔断状态')
    return true
  }

  init() {
    this.state = this._loadStateFromDisk()
    const migrated = this._migrateLegacyTimeoutFallback()
    if (!this.storageDir || !this.state.activeReleaseId || !this.envelopePath || !fs.existsSync(this.envelopePath)) {
      this._setBuiltinActive({ status: 'idle', fallbackReason: this.state.fallbackReason })
      if (migrated) this._persistState()
      return this.getStatus()
    }

    try {
      if (!this.publicKeyPem) throw new Error('缺少规则验签公钥')
      const envelope = JSON.parse(fs.readFileSync(this.envelopePath, 'utf8'))
      const manifest = verifyRulesEnvelope(envelope, this.publicKeyPem, {
        engineApiVersion: this.builtinMeta.engineApiVersion
      })

      if (this.state.quarantinedReleases.includes(manifest.releaseId)) {
        this._removeActiveEnvelope()
        this._setBuiltinActive({ status: 'fallback', fallbackReason: `版本 ${manifest.releaseId} 位于熔断隔离黑名单` })
        this._persistState()
        return this.getStatus()
      }

      if (manifest.ruleSeq <= this.builtinMeta.ruleSeq) {
        this._removeActiveEnvelope()
        this._setBuiltinActive({ status: 'idle', fallbackReason: null })
        this._persistState()
        return this.getStatus()
      }

      if (compareAppVersions(this.appVersion, manifest.minAppVersion) < 0) {
        this._removeActiveEnvelope()
        this._setBuiltinActive({
          status: 'idle',
          fallbackReason: `客户端版本 ${this.appVersion} 低于规则要求最低版本 ${manifest.minAppVersion}`
        })
        this._persistState()
        return this.getStatus()
      }

      const objectPath = path.join(this.objectsDir, manifest.bundle.sha256)
      if (!fs.existsSync(objectPath)) {
        throw new Error('本地缓存规则包对象缺失')
      }
      const gzipBytes = fs.readFileSync(objectPath)
      const bundle = decodeRulesBundle(gzipBytes, manifest.bundle)
      const engine = loadSandboxedAnalysisEngine({
        code: bundle.code,
        catalogPatches: bundle.catalogPatches,
        timeoutMs: this.timeoutMs
      })
      runEngineSmokeCheck(engine)

      this._activateCloudEngine(manifest, engine, bundle.catalogPatches, { status: 'idle' })
      return this.getStatus()
    } catch (error) {
      this.logger?.warn?.('[analysis-rules] 本地云端规则初始化失败，已回退内置引擎', {
        reason: error?.message || String(error)
      })
      this._removeActiveEnvelope()
      this._setBuiltinActive({
        status: 'fallback',
        fallbackReason: error?.message || '本地云端规则包校验失败'
      })
      this._persistState()
      return this.getStatus()
    }
  }

  async checkForUpdates({ manual = false } = {}) {
    if (this._checkingPromise) return this._checkingPromise
    const task = this._performUpdateCheck({ manual })
    this._checkingPromise = task
    try {
      return await task
    } finally {
      if (this._checkingPromise === task) this._checkingPromise = null
    }
  }

  async _fetchWithRetry(url, {
    headers = undefined,
    stage = 'manifest',
    responseType = 'json',
    allowNotModified = false,
    allowNotFound = false
  } = {}) {
    let lastError = null
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(createRequestTimeoutError(this.requestTimeoutMs))
      }, this.requestTimeoutMs)
      timer.unref?.()

      try {
        const fetchOptions = { method: 'GET', signal: controller.signal }
        if (headers) fetchOptions.headers = headers
        const response = await this.fetchImpl(url, fetchOptions)

        if (allowNotModified && response.status === 304) {
          return { status: 304, headers: response.headers, data: null }
        }
        if (allowNotFound && response.status === 404) {
          return { status: 404, headers: response.headers, data: null }
        }
        if (!response.ok) {
          throw createHttpStatusError(stage, response.status, url)
        }

        const data = responseType === 'buffer'
          ? Buffer.from(await response.arrayBuffer())
          : await response.json()

        return { status: response.status, headers: response.headers, data }
      } catch (rawError) {
        const error = timedOut && rawError?.code !== 'ANALYSIS_RULES_REQUEST_TIMEOUT'
          ? createRequestTimeoutError(this.requestTimeoutMs, rawError)
          : rawError
        if (error && typeof error === 'object') {
          if (!error.stage) error.stage = stage
          if (!error.url) error.url = url
          error.attempts = attempt + 1
        }
        lastError = error
        const diagnostics = extractErrorDiagnostics(error)
        const canRetry = attempt < this.maxRetries && isRetryableTransportError(error, diagnostics)
        if (!canRetry) throw error
        await wait(this.retryDelayMs * (attempt + 1))
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError
  }

  async _performUpdateCheck({ manual = false } = {}) {
    const prevStatus = this.status
    this.status = 'checking'
    const nowIso = new Date().toISOString()

    try {
      if (typeof this.fetchImpl !== 'function') {
        throw new Error('当前环境不支持网络请求 (fetch 不可用)')
      }
      if (!this.publicKeyPem) {
        throw new Error('缺少规则验签公钥')
      }

      const channelUrl = `${this.baseUrl}/resources/rules/v${this.builtinMeta.engineApiVersion}/stable.json`
      const headers = { Accept: 'application/json' }
      const canUseEtag = Boolean(this.state.etag) && (this.activeSource === 'cloud' || !manual)
      if (canUseEtag) {
        headers['If-None-Match'] = this.state.etag
      }

      const manifestResult = await this._fetchWithRetry(channelUrl, {
        headers,
        stage: 'manifest',
        responseType: 'json',
        allowNotModified: true,
        allowNotFound: true
      })
      this.state.lastCheckedAt = nowIso

      if (manifestResult.status === 304 || manifestResult.status === 404) {
        this.state.lastError = null
        this.status = 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      const responseEtag = manifestResult.headers?.get?.('etag') || null
      const envelope = manifestResult.data
      const manifest = verifyRulesEnvelope(envelope, this.publicKeyPem, {
        engineApiVersion: this.builtinMeta.engineApiVersion
      })

      if (this.state.quarantinedReleases.includes(manifest.releaseId)) {
        this.state.lastError = `云端版本 ${manifest.releaseId} 已被本地熔断隔离，保持当前规则`
        this.status = prevStatus === 'fallback' ? 'fallback' : 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      if (compareAppVersions(this.appVersion, manifest.minAppVersion) < 0) {
        this.state.lastError = `云端规则 ${manifest.releaseId} 需要客户端 ${manifest.minAppVersion} 及以上版本`
        this.status = 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      if (manifest.ruleSeq <= this.builtinMeta.ruleSeq) {
        const wasCloud = this.activeSource === 'cloud'
        if (wasCloud) {
          this._removeActiveEnvelope()
          this._setBuiltinActive({ status: 'up-to-date', fallbackReason: null })
        } else {
          this.status = 'up-to-date'
        }
        this.state.etag = responseEtag
        this.state.lastError = null
        this._persistState()
        if (wasCloud) this.emit('updated', this.getStatus())
        return this.getStatus()
      }

      if (
        this.activeSource === 'cloud' &&
        this.activeManifest &&
        this.activeManifest.releaseId === manifest.releaseId &&
        this.activeManifest.bundle.sha256 === manifest.bundle.sha256
      ) {
        this.state.etag = responseEtag
        this.state.lastError = null
        this.status = 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      // Download or reuse immutable object
      let gzipBytes = null
      const cachedObjectPath = this.objectsDir ? path.join(this.objectsDir, manifest.bundle.sha256) : null
      if (cachedObjectPath && fs.existsSync(cachedObjectPath)) {
        try {
          const existing = fs.readFileSync(cachedObjectPath)
          decodeRulesBundle(existing, manifest.bundle)
          gzipBytes = existing
        } catch {
          gzipBytes = null
        }
      }

      if (!gzipBytes) {
        const objectUrl = `${this.baseUrl}/resources/rules/objects/${manifest.bundle.sha256}`
        const objResult = await this._fetchWithRetry(objectUrl, {
          stage: 'bundle',
          responseType: 'buffer'
        })
        gzipBytes = objResult.data
      }

      const bundle = decodeRulesBundle(gzipBytes, manifest.bundle)
      const sandboxedEngine = loadSandboxedAnalysisEngine({
        code: bundle.code,
        catalogPatches: bundle.catalogPatches,
        timeoutMs: this.timeoutMs
      })
      runEngineSmokeCheck(sandboxedEngine)

      if (this.storageDir) {
        writeFileAtomicSync(path.join(this.objectsDir, manifest.bundle.sha256), gzipBytes)
        writeJsonAtomicSync(this.envelopePath, envelope)
      }

      this._activateCloudEngine(manifest, sandboxedEngine, bundle.catalogPatches, {
        status: 'updated',
        etag: responseEtag
      })
      this._persistState()

      const snapshot = this.getStatus()
      this.emit('updated', snapshot)
      return snapshot
    } catch (error) {
      const diagnostics = extractErrorDiagnostics(error)
      this.state.lastCheckedAt = nowIso
      this.state.lastError = formatUpdateErrorMessage(error, diagnostics)
      this.status = 'error'
      this._persistState()
      this.logger?.warn?.('[analysis-rules] 检查更新失败', {
        reason: this.state.lastError,
        stage: error?.stage || null,
        url: error?.url || null,
        attempts: error?.attempts || 1,
        errorName: diagnostics.name || null,
        errorMessage: diagnostics.message || null,
        causeCode: diagnostics.causeCode || diagnostics.code || null,
        causeMessage: diagnostics.causeMessage || null,
        causes: diagnostics.causes
      })
      return this.getStatus()
    }
  }

  resetToBuiltin({ clearQuarantine = false } = {}) {
    this._removeActiveEnvelope()
    this._setBuiltinActive({ status: 'idle', fallbackReason: null, clearEtag: true })
    if (clearQuarantine) {
      this.state.quarantinedReleases = []
    }
    this.state.lastError = null
    this._persistState()
    const snapshot = this.getStatus()
    this.emit('updated', snapshot)
    return snapshot
  }

  getEngine() {
    return this.activeEngine
  }

  getCatalogPatch(serverMode = 'cn') {
    const key = serverMode === 'international' ? 'international' : 'cn'
    return this.activePatches?.[key] || createEmptyServerCatalogPatch()
  }

  tripCircuitBreaker(error, { methodName = '' } = {}) {
    const badReleaseId = this.activeManifest?.releaseId || this.state.activeReleaseId
    if (badReleaseId && !this.state.quarantinedReleases.includes(badReleaseId)) {
      this.state.quarantinedReleases.push(badReleaseId)
    }
    const reason = `云端规则 ${badReleaseId || 'unknown'} 在执行 ${methodName || '分析'} 时异常，已自动回退内置引擎：${error?.message || String(error)}`
    this._removeActiveEnvelope()
    this._setBuiltinActive({ status: 'fallback', fallbackReason: reason, clearEtag: false })
    this.state.lastError = null
    this._persistState()
    this.logger?.error?.('[analysis-rules] 触发运行期熔断', {
      releaseId: badReleaseId,
      methodName,
      reason: error?.message || String(error)
    })
    this.emit('updated', this.getStatus())
  }

  call(methodName, ...args) {
    if (
      methodName === 'createLocalizationDictionary'
      && args.length === 1
      && Array.isArray(args[0])
      && args[0].length >= 200
    ) {
      return this.getLocalizationDictionary(args[0])
    }
    return this._invokeEngineMethod(methodName, ...args)
  }

  _invokeEngineMethod(methodName, ...args) {
    const engine = this.activeEngine
    const fn = engine?.[methodName]
    if (typeof fn !== 'function') {
      const missingError = new TypeError(`分析引擎缺少方法：${methodName}`)
      if (this.activeSource === 'cloud') {
        this.tripCircuitBreaker(missingError, { methodName })
        return this.builtinEngine[methodName](...args)
      }
      throw missingError
    }

    try {
      return fn(...args)
    } catch (error) {
      if (this.activeSource === 'cloud' && shouldTripCircuitBreaker(error)) {
        this.tripCircuitBreaker(error, { methodName })
        return this.builtinEngine[methodName](...args)
      }
      throw error
    }
  }

  getLocalizationDictionary(entries = [], { revision = '' } = {}) {
    const list = Array.isArray(entries) ? entries : []
    const rev = String(revision || '')
    const canCache = list.length >= 200
    if (canCache) {
      const cached = this._localizationDictCache.get(list)
      if (
        cached
        && cached.engine === this.activeEngine
        && cached.length === list.length
        && (!rev || !cached.revision || cached.revision === rev)
      ) {
        if (rev && !cached.revision) cached.revision = rev
        return cached.dictionary
      }
      const inFlight = this._localizationDictInFlight.get(list)
      if (
        inFlight
        && !inFlight.cancelled
        && inFlight.engine === this.activeEngine
        && inFlight.length === list.length
        && typeof inFlight.finishSync === 'function'
      ) {
        return inFlight.finishSync(rev)
      }
    }
    const dictionary = this._invokeEngineMethod('createLocalizationDictionary', list)
    if (canCache) {
      this._localizationDictCache.set(list, {
        engine: this.activeEngine,
        length: list.length,
        revision: rev,
        dictionary
      })
    }
    return dictionary
  }

  async ensureLocalizationDictionaryAsync(entries = [], { revision = '', sliceItems = 800, yieldFn = null } = {}) {
    const list = Array.isArray(entries) ? entries : []
    const rev = String(revision || '')
    if (list.length < 200) {
      return this._invokeEngineMethod('createLocalizationDictionary', list)
    }
    const cached = this._localizationDictCache.get(list)
    if (
      cached
      && cached.engine === this.activeEngine
      && cached.length === list.length
      && (!rev || !cached.revision || cached.revision === rev)
    ) {
      if (rev && !cached.revision) cached.revision = rev
      return cached.dictionary
    }
    const existing = this._localizationDictInFlight.get(list)
    if (
      existing
      && !existing.cancelled
      && existing.engine === this.activeEngine
      && existing.length === list.length
    ) {
      return existing.promise
    }

    const engineAtStart = this.activeEngine
    if (typeof engineAtStart?.createLocalizationDictionaryBuilder !== 'function') {
      return this.getLocalizationDictionary(list, { revision: rev })
    }

    const yieldNextTick = typeof yieldFn === 'function'
      ? yieldFn
      : () => new Promise((resolve) => setImmediate(resolve))
    const stepLimit = Number.isFinite(sliceItems) && sliceItems > 0 ? Math.trunc(sliceItems) : 800

    let builder
    try {
      builder = this._invokeEngineMethod('createLocalizationDictionaryBuilder', list)
    } catch {
      return this.getLocalizationDictionary(list, { revision: rev })
    }
    // _invokeEngineMethod 可能触发熔断回退到 builtinEngine，因此以当前 activeEngine 为准
    const boundEngine = this.activeEngine
    const state = {
      engine: boundEngine,
      length: list.length,
      revision: rev,
      builder,
      cancelled: false,
      finished: false,
      dictionary: null,
      promise: null,
      finishSync: null
    }

    const commitDictionary = (dictionary, commitRevision = rev) => {
      state.finished = true
      state.dictionary = dictionary
      this._localizationDictActiveStates.delete(state)
      if (this._localizationDictInFlight.get(list) === state) {
        this._localizationDictInFlight.delete(list)
      }
      if (this.activeEngine === boundEngine) {
        this._localizationDictCache.set(list, {
          engine: boundEngine,
          length: list.length,
          revision: commitRevision || state.revision,
          dictionary
        })
      }
      return dictionary
    }

    state.finishSync = (syncRev = '') => {
      if (state.finished) return state.dictionary
      try {
        const dictionary = builder.finish()
        return commitDictionary(dictionary, syncRev || rev)
      } catch (error) {
        state.cancelled = true
        this._localizationDictActiveStates.delete(state)
        if (this._localizationDictInFlight.get(list) === state) {
          this._localizationDictInFlight.delete(list)
        }
        if (this.activeSource === 'cloud' && shouldTripCircuitBreaker(error)) {
          this.tripCircuitBreaker(error, { methodName: 'createLocalizationDictionaryBuilder' })
          return this.getLocalizationDictionary(list, { revision: syncRev || rev })
        }
        throw error
      }
    }

    let resolvePromise
    let rejectPromise
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve
      rejectPromise = reject
    })
    state.promise = promise
    this._localizationDictActiveStates.add(state)
    this._localizationDictInFlight.set(list, state)

    ;(async () => {
      try {
        let stepResult = { done: false }
        while (!stepResult.done) {
          if (state.finished) return state.dictionary
          if (state.cancelled || this.activeEngine !== boundEngine) {
            return this.ensureLocalizationDictionaryAsync(list, { revision: rev, sliceItems: stepLimit, yieldFn })
          }
          try {
            stepResult = builder.step(stepLimit)
          } catch (error) {
            if (this.activeSource === 'cloud' && shouldTripCircuitBreaker(error)) {
              this.tripCircuitBreaker(error, { methodName: 'createLocalizationDictionaryBuilder' })
              return this.ensureLocalizationDictionaryAsync(list, { revision: rev, sliceItems: stepLimit, yieldFn })
            }
            throw error
          }
          if (state.finished) return state.dictionary
          if (!stepResult.done) {
            await yieldNextTick()
          }
        }
        if (state.finished) return state.dictionary
        if (state.cancelled || this.activeEngine !== boundEngine) {
          return this.ensureLocalizationDictionaryAsync(list, { revision: rev, sliceItems: stepLimit, yieldFn })
        }
        return commitDictionary(stepResult.dictionary, rev)
      } finally {
        this._localizationDictActiveStates.delete(state)
        if (this._localizationDictInFlight.get(list) === state) {
          this._localizationDictInFlight.delete(list)
        }
      }
    })().then(resolvePromise, rejectPromise)

    return promise
  }

  callOptional(methodName, ...args) {
    const activeFn = this.activeEngine?.[methodName]
    if (typeof activeFn === 'function') {
      return this.call(methodName, ...args)
    }
    const builtinFn = this.builtinEngine?.[methodName]
    if (typeof builtinFn === 'function') {
      return builtinFn(...args)
    }
    throw new TypeError(`分析引擎缺少可选方法：${methodName}`)
  }

  getPythonRulesSnapshot() {
    try {
      return sanitizePythonRulesSnapshot(this.callOptional('getPythonRulesSnapshot'))
    } catch {
      return sanitizePythonRulesSnapshot(null)
    }
  }

  getPobExportPatchSnapshot() {
    try {
      const snapshot = sanitizePobExportPatchSnapshot(this.callOptional('getPobExportPatchSnapshot'))
      const meta = this.getVersionSummary()
      return {
        ...snapshot,
        ruleVersion: `${meta.source}:${meta.releaseId}:${meta.ruleSeq}`
      }
    } catch {
      return {
        ...createEmptyPobExportPatchSnapshot(),
        ruleVersion: 'builtin:fallback:0'
      }
    }
  }

  getPobAdvisorPatchSnapshot() {
    const meta = this.getVersionSummary()
    const cacheKey = `${meta.source}:${meta.releaseId}:${meta.ruleSeq}`
    if (this._pobAdvisorPatchCache && this._pobAdvisorPatchCache.key === cacheKey) {
      return this._pobAdvisorPatchCache.snapshot
    }
    try {
      const snapshot = sanitizePobAdvisorPatchSnapshot(this.callOptional('getPobAdvisorPatchSnapshot'))
      const withMeta = {
        ...snapshot,
        ruleVersion: cacheKey
      }
      this._pobAdvisorPatchCache = { key: cacheKey, snapshot: withMeta }
      return withMeta
    } catch {
      return {
        ...createEmptyPobAdvisorPatchSnapshot(),
        ruleVersion: 'builtin:fallback:0'
      }
    }
  }

  getStatus() {
    const isCloud = this.activeSource === 'cloud' && this.activeManifest
    return {
      source: isCloud ? 'cloud' : 'builtin',
      releaseId: isCloud ? this.activeManifest.releaseId : this.builtinMeta.releaseId,
      ruleSeq: isCloud ? this.activeManifest.ruleSeq : this.builtinMeta.ruleSeq,
      gameVersion: isCloud ? this.activeManifest.gameVersion : this.builtinMeta.gameVersion,
      minAppVersion: isCloud ? this.activeManifest.minAppVersion : this.appVersion,
      notes: isCloud ? this.activeManifest.notes : '',
      publishedAt: isCloud ? this.activeManifest.createdAt : null,
      builtinReleaseId: this.builtinMeta.releaseId,
      builtinRuleSeq: this.builtinMeta.ruleSeq,
      status: this.status,
      lastCheckedAt: this.state.lastCheckedAt,
      lastError: this.state.lastError,
      fallbackReason: this.state.fallbackReason,
      quarantinedReleases: [...this.state.quarantinedReleases]
    }
  }

  getVersionSummary() {
    const isCloud = this.activeSource === 'cloud' && this.activeManifest
    return {
      source: isCloud ? 'cloud' : 'builtin',
      releaseId: isCloud ? this.activeManifest.releaseId : this.builtinMeta.releaseId,
      ruleSeq: isCloud ? this.activeManifest.ruleSeq : this.builtinMeta.ruleSeq,
      gameVersion: isCloud ? this.activeManifest.gameVersion : this.builtinMeta.gameVersion
    }
  }
}
