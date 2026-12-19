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
import * as defaultBuiltinEngine from './engineEntry.js'
import defaultBuiltinMeta from './builtinMeta.json' with { type: 'json' }
import { loadSandboxedAnalysisEngine, runEngineSmokeCheck } from './sandbox.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PUBLIC_KEY_PATH = path.resolve(__dirname, '..', '..', 'assets', 'analysis-rules-public-key.pem')
const DEFAULT_BASE_URL = 'https://api.poetool.cn'
// 当沙箱超时策略升级（例如全量词典构建获得独立批处理超时上限）时递增，
// 启动时自动清理上一策略因过短超时误伤的历史熔断记录。
const SANDBOX_POLICY_VERSION = 2
const TIMEOUT_FALLBACK_RE = /Script execution timed out|ERR_SCRIPT_EXECUTION_TIMEOUT/i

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

function parseSemverParts(version) {
  const core = String(version || '').trim().replace(/^v/i, '').split(/[-+]/)[0]
  return core.split('.').map((part) => {
    const num = Number.parseInt(part, 10)
    return Number.isFinite(num) ? num : 0
  })
}

export function compareAppVersions(left, right) {
  const a = parseSemverParts(left)
  const b = parseSemverParts(right)
  const len = Math.max(a.length, b.length, 3)
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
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

      const response = await this.fetchImpl(channelUrl, { method: 'GET', headers })
      this.state.lastCheckedAt = nowIso

      if (response.status === 304) {
        this.state.lastError = null
        this.status = 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      if (response.status === 404) {
        this.state.lastError = null
        this.status = 'up-to-date'
        this._persistState()
        return this.getStatus()
      }

      if (!response.ok) {
        throw new Error(`检查规则更新失败：HTTP ${response.status}`)
      }

      const responseEtag = response.headers?.get?.('etag') || null
      const envelope = await response.json()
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
        const objResponse = await this.fetchImpl(objectUrl, { method: 'GET' })
        if (!objResponse.ok) {
          throw new Error(`下载规则包对象失败：HTTP ${objResponse.status}`)
        }
        const arrayBuffer = await objResponse.arrayBuffer()
        gzipBytes = Buffer.from(arrayBuffer)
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
      this.state.lastCheckedAt = nowIso
      this.state.lastError = error?.message || String(error)
      this.status = 'error'
      this._persistState()
      this.logger?.warn?.('[analysis-rules] 检查更新失败', { reason: this.state.lastError })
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
