import { EventEmitter } from 'node:events'
import { runStrictCleanup } from '../lifecycle/strictCleanup.js'
import { compareSemver, isPrereleaseVersion, parseSemver } from '../../../shared/semver.js'
import { isLocalOfflineNetworkError } from '../../../shared/runtimeErrorNoise.js'

export const UPDATE_MODE_MANUAL = 'manual'
export const UPDATE_MODE_AUTOMATIC = 'automatic'
export const UPDATE_MODES = new Set([UPDATE_MODE_MANUAL, UPDATE_MODE_AUTOMATIC])
export const UPDATE_SOURCE_CNB = 'cnb'
export const UPDATE_SOURCE_GITHUB = 'github'
export const UPDATE_SOURCES = new Set([UPDATE_SOURCE_CNB, UPDATE_SOURCE_GITHUB])
export const UPDATE_CHANNEL_STABLE = 'stable'
export const UPDATE_CHANNEL_BETA = 'beta'
export const UPDATE_CHANNELS = new Set([UPDATE_CHANNEL_STABLE, UPDATE_CHANNEL_BETA])

const UPDATE_SOURCE_URLS = Object.freeze({
  [UPDATE_CHANNEL_STABLE]: Object.freeze({
    [UPDATE_SOURCE_CNB]: 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download',
    [UPDATE_SOURCE_GITHUB]: 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'
  }),
  [UPDATE_CHANNEL_BETA]: Object.freeze({
    [UPDATE_SOURCE_CNB]: 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/beta',
    [UPDATE_SOURCE_GITHUB]: 'https://github.com/szb-66/POE-TOOL-MX/releases/download/beta'
  })
})

const UPDATER_CHANNEL_NAMES = Object.freeze({
  [UPDATE_CHANNEL_STABLE]: 'latest',
  [UPDATE_CHANNEL_BETA]: 'beta'
})

export const DEFAULT_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000
export const DEFAULT_CHECK_JITTER_MS = 10 * 60 * 1000
export const DEFAULT_RESUME_COOLDOWN_MS = 30 * 60 * 1000
export const DEFAULT_POWER_RESUME_DELAY_MS = 3 * 1000
export const UPDATE_CHECK_NO_CACHE_HEADERS = Object.freeze({
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache'
})

const EMPTY_UPDATE_INFO = Object.freeze({
  availableVersion: '',
  availableChannel: '',
  availableIsPrerelease: false,
  releaseName: '',
  releaseDate: '',
  releaseNotes: ''
})

function normalizedMode(mode) {
  return mode === UPDATE_MODE_AUTOMATIC ? UPDATE_MODE_AUTOMATIC : UPDATE_MODE_MANUAL
}

function normalizedSource(source) {
  return source === UPDATE_SOURCE_GITHUB ? UPDATE_SOURCE_GITHUB : UPDATE_SOURCE_CNB
}

export function alternateUpdateSource(source) {
  return normalizedSource(source) === UPDATE_SOURCE_GITHUB
    ? UPDATE_SOURCE_CNB
    : UPDATE_SOURCE_GITHUB
}

export function defaultUpdateChannelForVersion(version) {
  return isPrereleaseVersion(version) ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE
}

function normalizedChannel(channel, fallback = UPDATE_CHANNEL_STABLE) {
  if (channel === UPDATE_CHANNEL_BETA) return UPDATE_CHANNEL_BETA
  if (channel === UPDATE_CHANNEL_STABLE) return UPDATE_CHANNEL_STABLE
  return fallback === UPDATE_CHANNEL_BETA ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE
}

export function resolveUpdateFeedConfig(source, channel = UPDATE_CHANNEL_STABLE) {
  const resolvedSource = normalizedSource(source)
  const resolvedChannel = normalizedChannel(channel, UPDATE_CHANNEL_STABLE)
  return {
    source: resolvedSource,
    channel: resolvedChannel,
    url: UPDATE_SOURCE_URLS[resolvedChannel][resolvedSource],
    updaterChannel: UPDATER_CHANNEL_NAMES[resolvedChannel]
  }
}

export function isStableNewerVersion(candidate, current) {
  const next = parseSemver(candidate)
  const installed = parseSemver(current)
  if (!next || !installed || next.prerelease.length > 0) return false
  const compared = compareSemver(candidate, current)
  return compared !== null && compared > 0
}

export function isChannelNewerVersion(candidate, current, channel = UPDATE_CHANNEL_STABLE) {
  if (channel === UPDATE_CHANNEL_STABLE) {
    return isStableNewerVersion(candidate, current)
  }
  const next = parseSemver(candidate)
  const installed = parseSemver(current)
  if (!next || !installed) return false
  const compared = compareSemver(candidate, current)
  return compared !== null && compared > 0
}

export function isBetaChannelNotFoundError(error) {
  if (!error) return false
  if (error.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return true
  if (Number(error.statusCode) === 404 || Number(error.status) === 404) return true
  const text = String(error.message || error || '')
  return /ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find channel\s+["']?beta\.yml["']?|HttpError:\s*404\b|\b404\b/i.test(text)
}

export function normalizeReleaseNotes(notes) {
  if (Array.isArray(notes)) {
    return notes
      .map(note => typeof note === 'string' ? note : note?.note)
      .filter(Boolean)
      .join('\n\n')
      .trim()
  }
  return typeof notes === 'string' ? notes.trim() : ''
}

const UPDATE_NET_ERROR_TOKEN_RE = /\bnet::ERR_[A-Z0-9_]+\b/i
const UPDATE_HTTP_5XX_RE = /\b(?:HttpError|HTTP)\s*[: ]\s*(5\d{2})\b/i
const UPDATE_ERROR_CODE_RE = /^[A-Z0-9_.-]{1,64}$/
const UPDATE_DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME'])
const UPDATE_TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_TIMEOUT'
])
const UPDATE_PROXY_OR_REFUSED_CODES = new Set(['ECONNREFUSED', 'UND_ERR_PROXY_RESPONSE'])
const UPDATE_INTERRUPTED_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ESHUTDOWN',
  'ENOTCONN',
  'ERR_SOCKET_CLOSED',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
  'UND_ERR_ABORTED',
  'ERR_HTTP2_SESSION_ERROR',
  'ERR_HTTP2_STREAM_ERROR'
])
const UPDATE_UNREACHABLE_CODES = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN'])
const UPDATE_TLS_CODES = new Set([
  'EPROTO',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID'
])

function collectUpdateErrorNodes(error) {
  const nodes = []
  const visited = new Set()
  const walk = (item, depth) => {
    if (!item || typeof item !== 'object' || visited.has(item) || depth > 4) return
    visited.add(item)
    nodes.push(item)
    if (item.cause && typeof item.cause === 'object') walk(item.cause, depth + 1)
  }
  walk(error, 0)
  return nodes
}

function redactUpdateErrorText(raw) {
  return String(raw || '更新操作失败')
    .replace(/https?:\/\/[^\s?#]+(?:\?[^\s#]*)?/gi, '[update-source]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\r\n"']+/g, '[local-path]')
    .replace(/\b(token|authorization|bearer|password)=?\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
}

function inspectUpdateTransportError(error) {
  const nodes = collectUpdateErrorNodes(error)
  const codes = nodes
    .map(node => (typeof node.code === 'string' ? node.code.trim() : ''))
    .filter(Boolean)
  const names = nodes
    .map(node => (typeof node.name === 'string' ? node.name.trim() : ''))
    .filter(Boolean)
  const messages = nodes
    .map(node => (typeof node.message === 'string' ? node.message.trim() : ''))
    .filter(Boolean)
  if (!messages.length && typeof error === 'string' && error.trim()) {
    messages.push(error.trim())
  }
  const combined = [...codes, ...names, ...messages].join(' | ')

  for (const node of nodes) {
    const status = Number(node.statusCode ?? node.status)
    if (Number.isInteger(status) && status >= 500 && status < 600) {
      return { errorCode: 'UPSTREAM_UNAVAILABLE', kind: 'upstream', token: `HTTP ${status}` }
    }
  }
  const http5xx = combined.match(UPDATE_HTTP_5XX_RE)
  if (http5xx) {
    return { errorCode: 'UPSTREAM_UNAVAILABLE', kind: 'upstream', token: `HTTP ${http5xx[1]}` }
  }

  const netMatch = combined.match(UPDATE_NET_ERROR_TOKEN_RE)
  if (netMatch) {
    const token = netMatch[0]
    if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NETWORK_IO_SUSPENDED/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'offline', token }
    }
    if (/ERR_(?:CONNECTION_)?TIMED_OUT/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'timeout', token }
    }
    if (/ERR_NAME_NOT_RESOLVED|ERR_DNS_/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'dns', token }
    }
    if (/ERR_SSL_|ERR_CERT_/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'tls', token }
    }
    if (/ERR_PROXY_|ERR_MANDATORY_PROXY_|ERR_TUNNEL_|ERR_SOCKS_|ERR_CONNECTION_REFUSED/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'proxy', token }
    }
    if (/ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_EMPTY_RESPONSE|ERR_HTTP2_|ERR_INCOMPLETE_CHUNKED_ENCODING/i.test(token)) {
      return { errorCode: 'NETWORK_ERROR', kind: 'interrupted', token }
    }
    return { errorCode: 'NETWORK_ERROR', kind: 'generic', token }
  }

  for (const code of codes) {
    const upper = code.toUpperCase()
    if (UPDATE_TIMEOUT_CODES.has(upper)) return { errorCode: 'NETWORK_ERROR', kind: 'timeout', token: upper }
    if (UPDATE_DNS_CODES.has(upper) || upper.startsWith('ERR_DNS_')) return { errorCode: 'NETWORK_ERROR', kind: 'dns', token: upper }
    if (UPDATE_TLS_CODES.has(upper) || upper.startsWith('ERR_TLS_') || upper.startsWith('ERR_SSL_')) return { errorCode: 'NETWORK_ERROR', kind: 'tls', token: upper }
    if (UPDATE_PROXY_OR_REFUSED_CODES.has(upper)) return { errorCode: 'NETWORK_ERROR', kind: 'proxy', token: upper }
    if (UPDATE_INTERRUPTED_CODES.has(upper) || upper.startsWith('ERR_HTTP2_') || upper.startsWith('ERR_SOCKET_')) return { errorCode: 'NETWORK_ERROR', kind: 'interrupted', token: upper }
    if (UPDATE_UNREACHABLE_CODES.has(upper) || upper.startsWith('UND_ERR_')) return { errorCode: 'NETWORK_ERROR', kind: 'generic', token: upper }
  }

  for (const name of names) {
    if (name === 'TimeoutError' || name === 'ConnectTimeoutError' || name === 'HeadersTimeoutError' || name === 'BodyTimeoutError') {
      return { errorCode: 'NETWORK_ERROR', kind: 'timeout', token: name }
    }
    if (name === 'SocketError') {
      return { errorCode: 'NETWORK_ERROR', kind: 'interrupted', token: name }
    }
  }

  if (/before secure TLS connection|TLS connection|SSL routines|handshake failure/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'tls', token: 'TLS handshake failed' }
  }
  if (/getaddrinfo|dns lookup/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'dns', token: 'DNS lookup failed' }
  }
  if (/socket hang up|other side closed|connection reset|connection closed|premature close/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'interrupted', token: 'connection interrupted' }
  }
  if (/tunneling socket|proxy connection/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'proxy', token: 'proxy error' }
  }
  if (/timed?\s*out/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'timeout', token: 'timeout' }
  }
  if (/fetch failed|failed to fetch|\bnetwork\s+(?:error|failed)\b/i.test(combined)) {
    return { errorCode: 'NETWORK_ERROR', kind: 'generic', token: redactUpdateErrorText(messages[0] || 'network failed').slice(0, 60) }
  }

  return null
}

export function classifyUpdateErrorCode(error, fallback = 'UPDATE_CHECK_FAILED') {
  const transport = inspectUpdateTransportError(error)
  if (transport?.errorCode) return transport.errorCode
  const rawCode = typeof error?.code === 'string' ? error.code.trim().toUpperCase() : ''
  if (rawCode && UPDATE_ERROR_CODE_RE.test(rawCode)) return rawCode
  return fallback
}

export function isFallbackEligibleUpdateError(error) {
  if (!error || isLocalOfflineNetworkError(error)) return false
  const transport = inspectUpdateTransportError(error)
  if (!transport) return false
  return transport.errorCode === 'UPSTREAM_UNAVAILABLE' ||
    (transport.errorCode === 'NETWORK_ERROR' && transport.kind !== 'offline')
}

export function sanitizeUpdateError(error) {
  const sanitized = redactUpdateErrorText(error?.message || error || '更新操作失败')
  const transport = inspectUpdateTransportError(error)
  if (transport && !/[\u4e00-\u9fff]/.test(sanitized)) {
    const token = redactUpdateErrorText(transport.token).slice(0, 64)
    const suffix = token ? `（${token}）` : ''
    let formatted = ''
    switch (transport.kind) {
      case 'offline':
        formatted = `网络连接已断开，请检查本机网络后重试${suffix}`
        break
      case 'upstream':
        formatted = `更新源服务暂时不可用，请稍后重试或切换下载源${suffix}`
        break
      case 'timeout':
        formatted = `连接更新源超时，请检查网络代理 / 加速器或切换下载源后重试${suffix}`
        break
      case 'dns':
        formatted = `无法解析更新源域名，请检查网络设置或切换下载源后重试${suffix}`
        break
      case 'tls':
        formatted = `更新源安全连接握手失败，请检查网络代理 / 加速器或切换下载源后重试${suffix}`
        break
      case 'proxy':
        formatted = `连接更新源被拒绝或代理异常，请检查网络代理 / 加速器或切换下载源后重试${suffix}`
        break
      case 'interrupted':
        formatted = `连接更新源中断，请检查网络代理 / 加速器或切换下载源后重试${suffix}`
        break
      default:
        formatted = `连接更新源失败，请检查网络或切换下载源后重试${suffix}`
        break
    }
    return formatted.slice(0, 240)
  }
  return sanitized.slice(0, 240) || '更新操作失败'
}

function updateInfo(info = {}, feedChannel = '') {
  const availableVersion = String(info.version || '')
  const availableIsPrerelease = isPrereleaseVersion(availableVersion)
  const availableChannel = availableVersion
    ? (feedChannel === UPDATE_CHANNEL_BETA || feedChannel === UPDATE_CHANNEL_STABLE
      ? feedChannel
      : (availableIsPrerelease ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE))
    : ''
  return {
    availableVersion,
    availableChannel,
    availableIsPrerelease,
    releaseName: String(info.releaseName || ''),
    releaseDate: String(info.releaseDate || ''),
    releaseNotes: normalizeReleaseNotes(info.releaseNotes)
  }
}

function defaultScheduler() {
  return { setTimeout, clearTimeout, setInterval, clearInterval }
}

export class ApplicationUpdateService extends EventEmitter {
  constructor({
    updater,
    currentVersion,
    isPackaged,
    cleanup,
    prepareCleanup,
    scheduler = defaultScheduler(),
    now = () => Date.now(),
    random = () => Math.random(),
    checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
    checkJitterMs = DEFAULT_CHECK_JITTER_MS,
    resumeCooldownMs = DEFAULT_RESUME_COOLDOWN_MS,
    powerResumeDelayMs = DEFAULT_POWER_RESUME_DELAY_MS,
    waitForConfigure = false,
    cleanupTimeoutMs = 8000,
    markCleanupComplete = () => {},
    requestShutdown = () => {},
    exitDiagnostics,
    installedUpdateRepository = null,
    installedUpdate = null
  }) {
    super()
    this.updater = updater
    this.cleanup = cleanup
    this.prepareCleanup = prepareCleanup
    this.scheduler = scheduler
    this.now = now
    this.random = random
    this.checkIntervalMs = checkIntervalMs
    this.checkJitterMs = checkJitterMs
    this.resumeCooldownMs = resumeCooldownMs
    this.powerResumeDelayMs = powerResumeDelayMs
    this.waitForConfigure = Boolean(waitForConfigure)
    this.configured = !this.waitForConfigure
    this.cleanupTimeoutMs = cleanupTimeoutMs
    this.markCleanupComplete = markCleanupComplete
    this.requestShutdown = requestShutdown
    this.exitDiagnostics = exitDiagnostics
    this.installedUpdateRepository = installedUpdateRepository
    this.periodicTimer = null
    this.resumeTimer = null
    this.operation = null
    this.inFlightCheckPromise = null
    this.inFlightDownloadPromise = null
    this.activeDownloadAutomatic = false
    this.activeCheckContext = null
    this.activeProbe = null
    this.suppressUpdaterErrorEvent = false
    this.suppressedUpdaterError = null
    this.lastCheckedAt = 0
    this.installing = false
    this.downloadReady = false
    this.downloadedVersion = ''
    this.autoDownloadFailedKey = ''
    this.disposed = false
    this.windowDetacher = null
    this.powerMonitorDetacher = null
    this.feedConfigured = false
    this.activeFeedSource = UPDATE_SOURCE_CNB
    this.defaultChannel = defaultUpdateChannelForVersion(currentVersion)
    this.activeFeedChannel = this.defaultChannel
    this.selectedUpdateFeedChannel = null
    this.state = {
      mode: UPDATE_MODE_MANUAL,
      source: UPDATE_SOURCE_CNB,
      channel: this.defaultChannel,
      autoDownload: false,
      currentVersion: String(currentVersion || ''),
      currentIsPrerelease: isPrereleaseVersion(currentVersion),
      status: 'idle',
      ...EMPTY_UPDATE_INFO,
      progress: null,
      error: '',
      supported: Boolean(isPackaged),
      installedUpdate: installedUpdate || null
    }

    // 始终关闭 electron-updater 内置自动下载、退出自动安装与降级；自动下载仅在用户勾选后由本服务受控触发。
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.allowDowngrade = false
    this.updater.allowPrerelease = this.defaultChannel === UPDATE_CHANNEL_BETA
    this.bindUpdaterEvents()
  }

  applyUpdaterFeed(source, feedChannel) {
    const feed = resolveUpdateFeedConfig(source, feedChannel)
    this.updater.setFeedURL({ provider: 'generic', url: feed.url })
    this.updater.channel = feed.updaterChannel
    // electron-updater 的 channel setter 会偷偷将 allowDowngrade 置为 true，必须立即显式复位为 false。
    this.updater.allowDowngrade = false
    this.updater.allowPrerelease = feed.channel === UPDATE_CHANNEL_BETA
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.activeFeedSource = feed.source
    this.activeFeedChannel = feed.channel
    this.feedConfigured = true
  }

  bindUpdaterEvents() {
    this.listeners = {
      checking: () => {
        if (this.activeProbe) return
        if (this.activeCheckContext?.automatic) return
        this.patch({ status: 'checking', error: '' })
      },
      available: info => {
        if (this.activeProbe) {
          this.activeProbe.event = 'available'
          this.activeProbe.info = info
          return
        }
        const effectiveChannel = this.activeFeedChannel || this.state.channel
        if (!isChannelNewerVersion(info?.version, this.state.currentVersion, effectiveChannel)) {
          this.selectedUpdateFeedChannel = null
          this.operation = null
          this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
          return
        }
        // 只更新为可用状态，绝不自动进入下载流程。
        this.selectedUpdateFeedChannel = effectiveChannel
        this.operation = null
        this.patch({ status: 'available', ...updateInfo(info, effectiveChannel), progress: null, error: '' })
      },
      notAvailable: info => {
        if (this.activeProbe) {
          this.activeProbe.event = 'not-available'
          this.activeProbe.info = info || null
          return
        }
        this.selectedUpdateFeedChannel = null
        this.operation = null
        this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
      },
      progress: progress => {
        this.operation = 'download'
        this.patch({
          status: 'downloading',
          progress: {
            percent: Math.max(0, Math.min(100, Number(progress?.percent) || 0)),
            transferred: Math.max(0, Number(progress?.transferred) || 0),
            total: Math.max(0, Number(progress?.total) || 0),
            bytesPerSecond: Math.max(0, Number(progress?.bytesPerSecond) || 0)
          },
          error: ''
        })
      },
      downloaded: info => {
        this.operation = null
        this.downloadReady = true
        const downloadedInfo = updateInfo(info, this.selectedUpdateFeedChannel || this.state.availableChannel)
        const availableVersion = downloadedInfo.availableVersion || this.state.availableVersion
        this.downloadedVersion = availableVersion
        this.autoDownloadFailedKey = ''
        const availableIsPrerelease = isPrereleaseVersion(availableVersion)
        const availableChannel = downloadedInfo.availableChannel
          || this.state.availableChannel
          || (availableVersion ? (availableIsPrerelease ? UPDATE_CHANNEL_BETA : UPDATE_CHANNEL_STABLE) : '')
        this.patch({
          status: 'downloaded',
          availableVersion,
          availableChannel,
          availableIsPrerelease,
          releaseName: downloadedInfo.releaseName || this.state.releaseName,
          releaseDate: downloadedInfo.releaseDate || this.state.releaseDate,
          releaseNotes: downloadedInfo.releaseNotes || this.state.releaseNotes,
          progress: { ...(this.state.progress || {}), percent: 100 },
          error: ''
        })
      },
      error: error => {
        if (this.activeProbe) {
          this.activeProbe.error = error
          return
        }
        if (this.suppressUpdaterErrorEvent) {
          this.suppressedUpdaterError = error
          return
        }
        const failedOperation = this.operation
        const silentBackgroundCheck = failedOperation === 'check' && Boolean(this.activeCheckContext?.automatic)
        if (failedOperation === 'download' && this.activeDownloadAutomatic) {
          this.recordAutoDownloadFailure()
        }
        this.operation = null
        if (silentBackgroundCheck) return
        this.patch({
          status: this.downloadReady ? 'downloaded' : failedOperation === 'download' ? 'available' : 'error',
          error: sanitizeUpdateError(error)
        })
      }
    }
    this.updater.on('checking-for-update', this.listeners.checking)
    this.updater.on('update-available', this.listeners.available)
    this.updater.on('update-not-available', this.listeners.notAvailable)
    this.updater.on('download-progress', this.listeners.progress)
    this.updater.on('update-downloaded', this.listeners.downloaded)
    this.updater.on('error', this.listeners.error)
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.state))
  }

  patch(patch) {
    this.state = { ...this.state, ...patch }
    const snapshot = this.snapshot()
    this.emit('state-changed', snapshot)
    return snapshot
  }

  currentAvailableTargetKey() {
    const version = String(this.state.availableVersion || '')
    if (!version) return ''
    const channel = this.selectedUpdateFeedChannel || this.state.availableChannel || this.state.channel
    return `${this.state.source}|${channel}|${version}`
  }

  recordAutoDownloadFailure() {
    const key = this.currentAvailableTargetKey()
    if (key) this.autoDownloadFailedKey = key
  }

  shouldAutoDownload() {
    if (this.disposed || !this.state.supported || this.state.autoDownload !== true) return false
    if (this.state.status !== 'available' || !this.state.availableVersion) return false
    if (this.inFlightDownloadPromise || this.operation || this.installing) return false
    if (this.downloadReady && this.downloadedVersion && this.downloadedVersion === this.state.availableVersion) return false
    const targetKey = this.currentAvailableTargetKey()
    if (targetKey && this.autoDownloadFailedKey === targetKey) return false
    return true
  }

  triggerAutoDownload() {
    if (!this.shouldAutoDownload()) return false
    void this.download({ automatic: true }).catch(() => {})
    return true
  }

  configure(input = {}) {
    const mode = normalizedMode(input.mode)
    const source = normalizedSource(input.source)
    const channel = input.channel === undefined
      ? this.state.channel
      : normalizedChannel(input.channel, this.defaultChannel)
    const previousAutoDownload = this.state.autoDownload === true
    const autoDownload = input.autoDownload === undefined
      ? previousAutoDownload
      : input.autoDownload === true
    const feedTargetChanged = source !== this.state.source || channel !== this.state.channel
    if (feedTargetChanged && (this.operation || this.installing)) {
      throw new Error('更新操作进行中，无法切换下载源或更新通道')
    }
    if (feedTargetChanged || !this.feedConfigured || this.activeFeedSource !== source || this.activeFeedChannel !== channel) {
      this.applyUpdaterFeed(source, channel)
    }
    if (feedTargetChanged) {
      this.downloadReady = false
      this.downloadedVersion = ''
      this.autoDownloadFailedKey = ''
      this.lastCheckedAt = 0
      this.selectedUpdateFeedChannel = null
      this.updater.downloadedUpdateHelper?.clear()?.catch?.(() => {})
      this.state = {
        ...this.state,
        source,
        channel,
        status: 'idle',
        ...EMPTY_UPDATE_INFO,
        progress: null,
        error: ''
      }
    }
    this.configured = true
    this.state.mode = mode
    this.state.channel = channel
    this.state.autoDownload = autoDownload
    // 始终关闭 electron-updater 内置自动下载、退出自动安装与降级；自动下载由服务自身在检查完成后受控调度。
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.allowDowngrade = false
    this.clearSchedule()
    if (this.state.supported && !this.disposed) this.schedulePeriodicChecks()
    const snapshot = this.patch({ mode, source, channel, autoDownload })
    if (!feedTargetChanged && autoDownload && !previousAutoDownload) {
      this.autoDownloadFailedKey = ''
      if (this.triggerAutoDownload()) {
        return this.snapshot()
      }
    }
    return snapshot
  }

  nextPeriodicDelayMs() {
    const base = Math.max(1, Number(this.checkIntervalMs) || DEFAULT_CHECK_INTERVAL_MS)
    const maxJitter = Math.max(0, Number(this.checkJitterMs) || 0)
    if (maxJitter <= 0) return base
    const ratio = Math.max(0, Math.min(1, Number(this.random()) || 0))
    return base + Math.floor(ratio * maxJitter)
  }

  schedulePeriodicChecks() {
    this.clearSchedule()
    if (this.disposed || !this.state.supported) return
    const delay = this.nextPeriodicDelayMs()
    const timer = this.scheduler.setTimeout(() => {
      this.periodicTimer = null
      if (this.disposed) return
      void this.check({ automatic: true, trigger: 'periodic' }).finally(() => {
        if (!this.disposed && this.state.supported) this.schedulePeriodicChecks()
      })
    }, delay)
    timer?.unref?.()
    this.periodicTimer = timer
  }

  clearSchedule() {
    if (this.periodicTimer != null) this.scheduler.clearTimeout(this.periodicTimer)
    this.periodicTimer = null
  }

  clearResumeTimer() {
    if (this.resumeTimer != null) this.scheduler.clearTimeout(this.resumeTimer)
    this.resumeTimer = null
  }

  attachMainWindow(window) {
    this.windowDetacher?.()
    this.windowDetacher = null
    if (!window || typeof window.on !== 'function') return () => {}

    const onShow = () => { void this.triggerActivityCheck('window-show') }
    const onRestore = () => { void this.triggerActivityCheck('window-restore') }
    const onFocus = () => { void this.triggerActivityCheck('window-focus') }
    const onClosed = () => {
      if (this.windowDetacher === detach) {
        detach()
        this.windowDetacher = null
      }
    }

    const detach = () => {
      window.removeListener?.('show', onShow)
      window.removeListener?.('restore', onRestore)
      window.removeListener?.('focus', onFocus)
      window.removeListener?.('closed', onClosed)
    }

    window.on('show', onShow)
    window.on('restore', onRestore)
    window.on('focus', onFocus)
    window.once?.('closed', onClosed)
    this.windowDetacher = detach
    return detach
  }

  attachPowerMonitor(powerMonitor) {
    this.powerMonitorDetacher?.()
    this.powerMonitorDetacher = null
    if (!powerMonitor || typeof powerMonitor.on !== 'function') return () => {}

    const onResume = () => {
      if (this.disposed) return
      this.clearResumeTimer()
      const delay = Math.max(0, Number(this.powerResumeDelayMs) || 0)
      if (delay <= 0) {
        void this.triggerActivityCheck('power-resume')
        return
      }
      const timer = this.scheduler.setTimeout(() => {
        this.resumeTimer = null
        if (this.disposed) return
        void this.triggerActivityCheck('power-resume')
      }, delay)
      timer?.unref?.()
      this.resumeTimer = timer
    }

    const detach = () => {
      this.clearResumeTimer()
      powerMonitor.removeListener?.('resume', onResume)
    }

    powerMonitor.on('resume', onResume)
    this.powerMonitorDetacher = detach
    return detach
  }

  triggerActivityCheck(trigger = 'window-focus') {
    if (this.disposed || !this.configured) {
      return Promise.resolve({ success: false, skipped: true, reason: 'not-ready', state: this.snapshot() })
    }
    return this.check({ automatic: true, respectCooldown: true, trigger })
  }

  isProtectedDownloadOrInstallState() {
    return Boolean(
      this.installing ||
      this.downloadReady ||
      this.operation === 'download' ||
      this.state.status === 'downloading' ||
      this.state.status === 'downloaded' ||
      this.state.status === 'installing'
    )
  }

  async probeFeed(source, feedChannel, { reuseFeed = false } = {}) {
    if (reuseFeed) {
      this.updater.allowDowngrade = false
      this.updater.allowPrerelease = feedChannel === UPDATE_CHANNEL_BETA
      this.updater.autoDownload = false
      this.updater.autoInstallOnAppQuit = false
    } else {
      this.applyUpdaterFeed(source, feedChannel)
    }
    const probe = {
      feedChannel,
      event: null,
      info: null,
      error: null
    }
    this.activeProbe = probe
    try {
      const result = await this.updater.checkForUpdates()
      if (!probe.event && result?.updateInfo?.version) {
        probe.info = result.updateInfo
        probe.event = result.isUpdateAvailable === false ? 'not-available' : 'available'
      }
    } catch (error) {
      probe.error = error
    } finally {
      this.activeProbe = null
    }
    return probe
  }

  async runStableChannelCheck(source = this.state.source) {
    const reuseFeed = this.feedConfigured
      && this.activeFeedSource === source
      && this.activeFeedChannel === UPDATE_CHANNEL_STABLE
    if (reuseFeed) {
      this.updater.allowDowngrade = false
      this.updater.allowPrerelease = false
      this.updater.autoDownload = false
      this.updater.autoInstallOnAppQuit = false
    } else {
      this.applyUpdaterFeed(source, UPDATE_CHANNEL_STABLE)
    }
    this.suppressUpdaterErrorEvent = true
    this.suppressedUpdaterError = null
    try {
      await this.updater.checkForUpdates()
      if (this.suppressedUpdaterError) {
        throw this.suppressedUpdaterError
      }
    } finally {
      this.suppressUpdaterErrorEvent = false
      this.suppressedUpdaterError = null
    }
  }

  async runBetaChannelCheck(source = this.state.source) {
    const currentVersion = this.state.currentVersion

    // 先检查稳定版源（latest.yml），再检查测试版源（beta.yml）：
    // - 常规测试版更新或无更新时，updater 自然停留在 beta feed 上；
    // - 若正式版 SemVer 更高（自动合流）或 beta.yml 404 降级到正式版，则将 updater 重新绑定回稳定版源。
    const stableProbe = await this.probeFeed(source, UPDATE_CHANNEL_STABLE)
    const betaProbe = await this.probeFeed(source, UPDATE_CHANNEL_BETA)

    const betaNotFound = Boolean(betaProbe.error && isBetaChannelNotFoundError(betaProbe.error))
    const stableCandidate = !stableProbe.error
      && stableProbe.event === 'available'
      && isStableNewerVersion(stableProbe.info?.version, currentVersion)
      ? { feedChannel: UPDATE_CHANNEL_STABLE, info: stableProbe.info }
      : null
    const betaCandidate = !betaProbe.error
      && betaProbe.event === 'available'
      && isChannelNewerVersion(betaProbe.info?.version, currentVersion, UPDATE_CHANNEL_BETA)
      ? { feedChannel: UPDATE_CHANNEL_BETA, info: betaProbe.info }
      : null

    let winner = null
    if (stableCandidate && betaCandidate) {
      const cmp = compareSemver(stableCandidate.info.version, betaCandidate.info.version)
      winner = cmp !== null && cmp >= 0 ? stableCandidate : betaCandidate
    } else {
      winner = betaCandidate || stableCandidate
    }

    if (winner) {
      if (winner.feedChannel === UPDATE_CHANNEL_STABLE) {
        const rebound = await this.probeFeed(source, UPDATE_CHANNEL_STABLE)
        if (rebound.error) throw rebound.error
        if (rebound.event === 'available' && isStableNewerVersion(rebound.info?.version, currentVersion)) {
          winner = { feedChannel: UPDATE_CHANNEL_STABLE, info: rebound.info }
        } else {
          this.selectedUpdateFeedChannel = null
          this.operation = null
          this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
          return
        }
      }
      this.selectedUpdateFeedChannel = winner.feedChannel
      this.operation = null
      this.patch({
        status: 'available',
        ...updateInfo(winner.info, winner.feedChannel),
        progress: null,
        error: ''
      })
      return
    }

    const betaFatalError = betaProbe.error && !betaNotFound ? betaProbe.error : null
    const stableError = stableProbe.error || null
    if (betaNotFound && !stableError) {
      this.selectedUpdateFeedChannel = null
      this.operation = null
      this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
      return
    }
    if (betaFatalError) throw betaFatalError
    if (betaNotFound && stableError) throw stableError

    this.selectedUpdateFeedChannel = null
    this.operation = null
    this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
  }

  async runCheckForSource(source) {
    if (this.state.channel === UPDATE_CHANNEL_BETA) {
      await this.runBetaChannelCheck(source)
      return
    }
    await this.runStableChannelCheck(source)
  }

  async check({ automatic = false, respectCooldown = false, trigger = automatic ? 'automatic' : 'manual' } = {}) {
    if (this.disposed) return { success: false, skipped: true, reason: 'disposed', state: this.snapshot() }
    if (!this.state.supported) {
      if (automatic) return { success: false, skipped: true, reason: 'unsupported', state: this.snapshot() }
      return this.patch({ status: 'idle', error: '更新检查仅在已安装的正式客户端中可用' })
    }
    if (automatic && this.isProtectedDownloadOrInstallState()) {
      return { success: false, skipped: true, reason: 'update-in-progress-or-ready', state: this.snapshot() }
    }
    if (!automatic && this.downloadReady && !this.operation && !this.installing) {
      return { success: false, skipped: true, reason: 'already-downloaded', state: this.snapshot() }
    }
    if (this.inFlightCheckPromise || this.operation || this.installing) {
      return { success: false, busy: true, deduped: Boolean(this.inFlightCheckPromise), state: this.snapshot() }
    }
    const nowMs = Number(this.now()) || 0
    if (automatic && respectCooldown && this.lastCheckedAt > 0) {
      const elapsed = nowMs - this.lastCheckedAt
      if (elapsed >= 0 && elapsed < this.resumeCooldownMs) {
        return { success: false, skipped: true, reason: 'cooldown', state: this.snapshot() }
      }
    }

    this.operation = 'check'
    this.lastCheckedAt = nowMs
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.allowDowngrade = false
    this.activeCheckContext = {
      automatic: Boolean(automatic),
      trigger
    }
    if (!automatic) this.patch({ status: 'checking', error: '' })

    const hadOwnHeaders = Object.prototype.hasOwnProperty.call(this.updater, 'requestHeaders')
    const previousHeaders = this.updater.requestHeaders
    this.updater.requestHeaders = {
      ...(previousHeaders && typeof previousHeaders === 'object' ? previousHeaders : {}),
      ...UPDATE_CHECK_NO_CACHE_HEADERS
    }

    const runCheck = (async () => {
      let result
      let fallbackSource = ''
      let fallbackAttempted = false
      try {
        const primarySource = this.state.source
        try {
          await this.runCheckForSource(primarySource)
        } catch (primaryError) {
          if (!this.disposed && isFallbackEligibleUpdateError(primaryError)) {
            const candidateFallback = alternateUpdateSource(primarySource)
            if (candidateFallback && candidateFallback !== primarySource) {
              fallbackAttempted = true
              try {
                await this.runCheckForSource(candidateFallback)
                fallbackSource = candidateFallback
              } catch {
                // 备用源同样失败时恢复首选源配置并保留主源原始错误，避免覆盖根因。
                this.applyUpdaterFeed(primarySource, this.state.channel)
                throw primaryError
              }
            } else {
              throw primaryError
            }
          } else {
            throw primaryError
          }
        }
        this.lastCheckedAt = Number(this.now()) || this.lastCheckedAt
        result = {
          success: true,
          ...(fallbackSource ? { fallbackSource } : {}),
          state: this.snapshot()
        }
      } catch (error) {
        this.lastCheckedAt = Number(this.now()) || this.lastCheckedAt
        this.operation = null
        const errorCode = classifyUpdateErrorCode(error, 'UPDATE_CHECK_FAILED')
        const safeError = sanitizeUpdateError(error)
        if (automatic) {
          result = {
            success: false,
            silent: true,
            code: errorCode,
            errorCode,
            error: safeError,
            ...(fallbackAttempted ? { fallbackAttempted: true } : {}),
            state: this.snapshot()
          }
        } else {
          result = {
            success: false,
            code: errorCode,
            errorCode,
            error: safeError,
            ...(fallbackAttempted ? { fallbackAttempted: true } : {}),
            state: this.patch({ status: 'error', error: safeError })
          }
        }
      } finally {
        if (hadOwnHeaders) this.updater.requestHeaders = previousHeaders
        else delete this.updater.requestHeaders
        if (this.operation === 'check') this.operation = null
        this.activeProbe = null
        this.suppressUpdaterErrorEvent = false
        this.suppressedUpdaterError = null
        this.activeCheckContext = null
        this.inFlightCheckPromise = null
      }
      if (result.success && this.triggerAutoDownload()) {
        result = { success: true, state: this.snapshot() }
      }
      return result
    })()

    this.inFlightCheckPromise = runCheck
    return runCheck
  }

  async download({ automatic = false } = {}) {
    if (this.disposed || !this.state.supported) return { success: false, state: this.snapshot() }
    if (this.inFlightDownloadPromise || this.operation || this.installing) return { success: false, busy: true, state: this.snapshot() }
    if (this.downloadReady && this.downloadedVersion && this.downloadedVersion === this.state.availableVersion) {
      return { success: false, skipped: true, reason: 'already-downloaded', state: this.snapshot() }
    }
    if (this.state.status !== 'available') return { success: false, state: this.snapshot() }
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.allowDowngrade = false
    this.operation = 'download'
    this.activeDownloadAutomatic = Boolean(automatic)
    this.patch({ status: 'downloading', error: '', progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } })
    const runDownload = (async () => {
      try {
        await this.updater.downloadUpdate()
        return { success: true, state: this.snapshot() }
      } catch (error) {
        if (automatic) this.recordAutoDownloadFailure()
        this.operation = null
        const errorCode = classifyUpdateErrorCode(error, 'UPDATE_DOWNLOAD_FAILED')
        const safeError = sanitizeUpdateError(error)
        return {
          success: false,
          code: errorCode,
          errorCode,
          error: safeError,
          state: this.patch({ status: 'available', error: safeError })
        }
      } finally {
        if (this.operation === 'download') this.operation = null
        this.activeDownloadAutomatic = false
        this.inFlightDownloadPromise = null
      }
    })()
    this.inFlightDownloadPromise = runDownload
    return runDownload
  }

  async restartAndInstall() {
    if (this.installing) return { success: false, busy: true, reason: 'install-in-progress', state: this.snapshot() }
    if (!this.downloadReady) return { success: false, reason: 'update-not-downloaded', state: this.snapshot() }
    this.installing = true
    this.patch({ status: 'installing', error: '' })
    try {
      await this.installedUpdateRepository?.save({
        targetVersion: this.state.availableVersion,
        releaseNotes: this.state.releaseNotes
      })
    } catch (error) {
      this.installing = false
      return {
        success: false,
        reason: 'update-record-failed',
        state: this.patch({ status: 'downloaded', error: sanitizeUpdateError(error) })
      }
    }
    try {
      this.exitDiagnostics?.request('update_install')
      if (this.prepareCleanup) await this.prepareCleanup()
      await runStrictCleanup(this.cleanup, this.cleanupTimeoutMs)
      this.markCleanupComplete()
      this.updater.quitAndInstall(false, true)
      return { success: true, state: this.snapshot() }
    } catch (error) {
      const reason = error?.name === 'StrictCleanupTimeoutError' ? 'cleanup-timeout' : 'cleanup-failed'
      const state = this.patch({ status: 'error', error: sanitizeUpdateError(error) })
      try {
        this.requestShutdown({ reason, error })
      } catch {
        // 退出请求本身失败时仍返回原始清理错误，避免覆盖根因。
      }
      return { success: false, reason, state }
    }
  }

  async acknowledgeInstalledUpdate() {
    if (!this.state.installedUpdate) return { success: true, acknowledged: false, state: this.snapshot() }
    try {
      const acknowledged = await this.installedUpdateRepository?.acknowledge(this.state.currentVersion)
      if (acknowledged) this.patch({ installedUpdate: null })
      return { success: true, acknowledged: Boolean(acknowledged), state: this.snapshot() }
    } catch (error) {
      return { success: false, acknowledged: false, state: this.patch({ error: sanitizeUpdateError(error) }) }
    }
  }

  dispose() {
    this.disposed = true
    this.clearSchedule()
    this.clearResumeTimer()
    this.windowDetacher?.()
    this.windowDetacher = null
    this.powerMonitorDetacher?.()
    this.powerMonitorDetacher = null
    if (this.listeners) {
      this.updater.removeListener('checking-for-update', this.listeners.checking)
      this.updater.removeListener('update-available', this.listeners.available)
      this.updater.removeListener('update-not-available', this.listeners.notAvailable)
      this.updater.removeListener('download-progress', this.listeners.progress)
      this.updater.removeListener('update-downloaded', this.listeners.downloaded)
      this.updater.removeListener('error', this.listeners.error)
    }
  }
}
