import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { extractForegroundDiagnosticFields } from '../../../shared/foregroundDiagnostic.js'
import { redactDiagnosticText, sanitizeDiagnosticValue } from './diagnostics.js'

const DEFAULT_MAX_LOG_READ_BYTES = 512 * 1024
const DEFAULT_PROBE_TIMEOUT_MS = 2500
const DEFAULT_RESOLVE_PROXY_TIMEOUT_MS = 1500

const NETWORK_PROBE_TARGETS = Object.freeze([
  { target: 'poe.game.qq.com', url: 'https://poe.game.qq.com/' },
  { target: 'www.pathofexile.com', url: 'https://www.pathofexile.com/' },
  { target: 'api.poetool.cn', url: 'https://api.poetool.cn/' }
])

const ENV_PROXY_KEYS = Object.freeze([
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'
])

function safeErrorCode(error) {
  const code = error?.cause?.code || error?.code || error?.name || 'UNKNOWN_ERROR'
  const normalized = String(code).trim()
  if (!normalized) return 'UNKNOWN_ERROR'
  if (normalized === 'AbortError' || normalized === 'TimeoutError') return 'ETIMEDOUT'
  return normalized.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 64)
}

async function readTailText(filePath, { fileSystem = fs, maxBytes = DEFAULT_MAX_LOG_READ_BYTES } = {}) {
  try {
    if (typeof fileSystem.stat === 'function' && typeof fileSystem.open === 'function') {
      const info = await fileSystem.stat(filePath)
      const size = Number(info?.size) || 0
      if (size <= 0) return ''
      if (size > maxBytes) {
        const handle = await fileSystem.open(filePath, 'r')
        try {
          const buffer = Buffer.allocUnsafe(maxBytes)
          const { bytesRead } = await handle.read(buffer, 0, maxBytes, size - maxBytes)
          const text = buffer.subarray(0, bytesRead).toString('utf8')
          const firstNewline = text.indexOf('\n')
          return firstNewline >= 0 ? text.slice(firstNewline + 1) : text
        } finally {
          await handle.close()
        }
      }
    }
    return await fileSystem.readFile(filePath, 'utf8')
  } catch {
    return ''
  }
}

function parseStartupLogLines(text, homeDirectory) {
  if (!text) return []
  const entries = []
  for (const rawLine of String(text).split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const sanitized = sanitizeDiagnosticValue(parsed, homeDirectory)
      entries.push({
        timestamp: typeof sanitized.timestamp === 'string' ? sanitized.timestamp : null,
        sessionId: typeof sanitized.sessionId === 'string' ? sanitized.sessionId.slice(0, 64) : null,
        phase: typeof sanitized.phase === 'string' ? sanitized.phase.slice(0, 64) : 'unknown',
        outcome: typeof sanitized.outcome === 'string' ? sanitized.outcome.slice(0, 32) : 'info',
        reasonCode: typeof sanitized.reasonCode === 'string' ? sanitized.reasonCode.slice(0, 80) : 'none',
        message: typeof sanitized.message === 'string' ? sanitized.message.slice(0, 1000) : ''
      })
    } catch {
      // Skip partial or malformed JSONL lines safely.
    }
  }
  return entries
}

export async function collectStartupLogTail(userDataPath, {
  maxEntries = 200,
  fileSystem = fs,
  homeDirectory = os.homedir(),
  maxReadBytes = DEFAULT_MAX_LOG_READ_BYTES
} = {}) {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(maxEntries) || 200)))
  if (!userDataPath) return []
  const logDir = path.join(String(userDataPath), 'logs')
  const currentPath = path.join(logDir, 'startup.log')
  const previousPath = path.join(logDir, 'startup.prev.log')

  const currentText = await readTailText(currentPath, { fileSystem, maxBytes: maxReadBytes })
  let entries = parseStartupLogLines(currentText, homeDirectory)
  if (entries.length < limit) {
    const previousText = await readTailText(previousPath, { fileSystem, maxBytes: maxReadBytes })
    if (previousText) {
      const previousEntries = parseStartupLogLines(previousText, homeDirectory)
      entries = [...previousEntries, ...entries]
    }
  }
  return entries.slice(-limit)
}

export async function collectCrashDumpSummary(userDataPath, {
  maxFiles = 10,
  fileSystem = fs
} = {}) {
  const limit = Math.max(1, Math.min(50, Math.floor(Number(maxFiles) || 10)))
  if (!userDataPath) return { count: 0, latestAt: null, files: [] }
  const crashDir = path.join(String(userDataPath), 'crashes')
  let names = []
  try {
    names = await fileSystem.readdir(crashDir)
  } catch {
    return { count: 0, latestAt: null, files: [] }
  }

  const dmpNames = (Array.isArray(names) ? names : [])
    .map(entry => (typeof entry === 'string' ? entry : entry?.name))
    .filter(name => typeof name === 'string' && /\.dmp$/i.test(name))

  const stats = await Promise.all(dmpNames.map(async (name) => {
    try {
      const info = await fileSystem.stat(path.join(crashDir, name))
      if (typeof info?.isFile === 'function' && !info.isFile()) return null
      const mtimeMs = Number.isFinite(Number(info?.mtimeMs))
        ? Number(info.mtimeMs)
        : (info?.mtime instanceof Date ? info.mtime.getTime() : 0)
      return {
        name: path.basename(name),
        size: Math.max(0, Math.floor(Number(info?.size) || 0)),
        mtimeMs,
        mtime: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : null
      }
    } catch {
      return null
    }
  }))

  const valid = stats.filter(Boolean).sort((left, right) => right.mtimeMs - left.mtimeMs || left.name.localeCompare(right.name))
  const files = valid.slice(0, limit).map(({ name, size, mtime }) => ({ name, size, mtime }))
  return {
    count: valid.length,
    latestAt: valid[0]?.mtime || null,
    files
  }
}

export function createPythonLogBuffer({
  maxLines = 100,
  now = () => Date.now(),
  homeDirectory = os.homedir()
} = {}) {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(maxLines) || 100)))
  const entries = []

  const push = (source, chunk) => {
    if (chunk === null || chunk === undefined) return
    const safeSource = String(source || 'python').trim().slice(0, 64) || 'python'
    const lines = String(chunk).split(/\r?\n/)
    for (const rawLine of lines) {
      const trimmed = rawLine.trim()
      if (!trimmed) continue
      const timestamp = new Date(now()).toISOString()
      const line = redactDiagnosticText(trimmed, homeDirectory).slice(0, 1000)
      entries.push({ timestamp, source: safeSource, line })
      if (entries.length > limit) {
        entries.splice(0, entries.length - limit)
      }
    }
  }

  return {
    push,
    snapshot: () => entries.map(entry => ({ ...entry })),
    clear: () => { entries.length = 0 },
    size: () => entries.length
  }
}

let sharedPythonLogBuffer = createPythonLogBuffer({ maxLines: 100 })

export function getSharedPythonLogBuffer() {
  return sharedPythonLogBuffer
}

export function setSharedPythonLogBuffer(buffer) {
  if (buffer && typeof buffer.push === 'function' && typeof buffer.snapshot === 'function') {
    sharedPythonLogBuffer = buffer
  }
  return sharedPythonLogBuffer
}

function countActiveInterfaces(interfaces) {
  return Object.values(interfaces || {})
    .flat()
    .filter(entry => entry && !entry.internal && ['IPv4', 'IPv6', 4, 6].includes(entry.family))
    .length
}

function inspectEnvProxy(env = process.env) {
  let hasEnvProxy = false
  let proxyScheme = null
  for (const key of ENV_PROXY_KEYS) {
    const raw = env?.[key]
    if (typeof raw !== 'string' || !raw.trim()) continue
    hasEnvProxy = true
    if (!proxyScheme) {
      const match = raw.trim().match(/^([a-z0-9+.-]{2,16}):\/\//i)
      proxyScheme = match ? match[1].toLowerCase() : 'http'
    }
  }
  return { hasEnvProxy, proxyScheme }
}

function parseProxyResolution(resolution) {
  const raw = String(resolution || '').trim()
  if (!raw) return { proxyMode: 'unknown', proxyScheme: null }
  const directives = raw.split(';').map(part => part.trim()).filter(Boolean)
  if (!directives.length) return { proxyMode: 'unknown', proxyScheme: null }

  let hasDirect = false
  let hasProxy = false
  let scheme = null
  for (const directive of directives) {
    const keyword = directive.split(/\s+/)[0]?.toUpperCase() || ''
    if (keyword === 'DIRECT') {
      hasDirect = true
    } else if (keyword === 'PROXY' || keyword === 'HTTP') {
      hasProxy = true
      if (!scheme) scheme = 'http'
    } else if (keyword === 'HTTPS') {
      hasProxy = true
      if (!scheme) scheme = 'https'
    } else if (keyword === 'SOCKS5') {
      hasProxy = true
      if (!scheme) scheme = 'socks5'
    } else if (keyword === 'SOCKS4') {
      hasProxy = true
      if (!scheme) scheme = 'socks4'
    } else if (keyword === 'SOCKS') {
      hasProxy = true
      if (!scheme) scheme = 'socks'
    }
  }
  if (hasProxy && hasDirect) return { proxyMode: 'mixed', proxyScheme: scheme }
  if (hasProxy) return { proxyMode: 'proxy', proxyScheme: scheme }
  if (hasDirect) return { proxyMode: 'direct', proxyScheme: null }
  return { proxyMode: 'unknown', proxyScheme: null }
}

async function resolveProxySafe(session, url, timeoutMs = DEFAULT_RESOLVE_PROXY_TIMEOUT_MS) {
  if (!session || typeof session.resolveProxy !== 'function') {
    return { proxyMode: 'unknown', proxyScheme: null }
  }
  let timer = null
  try {
    const result = await Promise.race([
      Promise.resolve(session.resolveProxy(url)),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(''), timeoutMs)
        timer.unref?.()
      })
    ])
    return parseProxyResolution(result)
  } catch {
    return { proxyMode: 'unknown', proxyScheme: null }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function probeTarget({ target, url, session, fetchImpl, timeoutMs, now }) {
  const startedAt = now()
  const proxyInfo = await resolveProxySafe(session, url)
  if (typeof fetchImpl !== 'function') {
    return {
      target,
      reachable: false,
      statusCode: null,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      errorCode: 'FETCH_UNAVAILABLE',
      proxyMode: proxyInfo.proxyMode
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchImpl(url, {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      signal: controller.signal
    })
    return {
      target,
      reachable: true,
      statusCode: Number.isFinite(Number(response?.status)) ? Number(response.status) : null,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      errorCode: null,
      proxyMode: proxyInfo.proxyMode
    }
  } catch (error) {
    return {
      target,
      reachable: false,
      statusCode: null,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      errorCode: safeErrorCode(error),
      proxyMode: proxyInfo.proxyMode
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function collectNetworkDiagnostics({
  session = null,
  serverMode = null,
  includeProbes = false,
  networkInterfaces = os.networkInterfaces(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  now = () => Date.now()
} = {}) {
  const activeInterfaces = countActiveInterfaces(networkInterfaces)
  const envProxy = inspectEnvProxy(env)
  const clampedTimeout = Math.max(200, Math.min(DEFAULT_PROBE_TIMEOUT_MS, Math.floor(Number(probeTimeoutMs) || DEFAULT_PROBE_TIMEOUT_MS)))

  const primaryUrl = serverMode === 'international'
    ? 'https://www.pathofexile.com/'
    : 'https://poe.game.qq.com/'
  const primaryProxy = await resolveProxySafe(session, primaryUrl)
  const proxyMode = primaryProxy.proxyMode !== 'unknown'
    ? primaryProxy.proxyMode
    : (envProxy.hasEnvProxy ? 'proxy' : 'unknown')
  const proxyScheme = primaryProxy.proxyScheme || envProxy.proxyScheme || null

  const summary = {
    activeInterfaces,
    proxyMode,
    proxyScheme,
    hasEnvProxy: envProxy.hasEnvProxy
  }

  if (!includeProbes) {
    return { summary, probes: [] }
  }

  const probes = await Promise.all(
    NETWORK_PROBE_TARGETS.map(entry => probeTarget({
      ...entry,
      session,
      fetchImpl,
      timeoutMs: clampedTimeout,
      now
    }))
  )

  return { summary, probes }
}

async function safeReadProvider(provider, methodNames = ['getStatus', 'getState', 'snapshot']) {
  if (!provider) return null
  try {
    if (typeof provider === 'function') {
      return await provider()
    }
    for (const methodName of methodNames) {
      if (typeof provider[methodName] === 'function') {
        return await provider[methodName]()
      }
    }
    if (typeof provider === 'object') return provider
    return null
  } catch {
    return null
  }
}

export async function collectSubsystemStatuses(providers = {}, { homeDirectory = os.homedir() } = {}) {
  const input = providers && typeof providers === 'object' ? providers : {}
  const [
    rulesRaw,
    localizationRaw,
    marketRaw,
    priceCheckRaw,
    shortcutsRaw,
    detectionRaw,
    clientEventsRaw,
    mapTrackerRaw
  ] = await Promise.all([
    safeReadProvider(input.analysisRules, ['getStatus']),
    safeReadProvider(input.localization, ['getStatus']),
    safeReadProvider(input.marketLocalization, ['getStatus']),
    safeReadProvider(input.priceCheck, ['getStatus']),
    safeReadProvider(input.shortcuts, ['getScopeState', 'getStatus']),
    safeReadProvider(input.interfaceDetection, ['getState', 'getStatus']),
    safeReadProvider(input.clientEvents, ['snapshot', 'getStatus']),
    safeReadProvider(input.mapTracker, ['getDiagnostics', 'snapshot'])
  ])

  const result = {
    analysisRules: rulesRaw ? {
      source: rulesRaw.source ?? null,
      releaseId: rulesRaw.releaseId ?? null,
      ruleSeq: rulesRaw.ruleSeq ?? null,
      gameVersion: rulesRaw.gameVersion ?? null,
      status: rulesRaw.status ?? null,
      fallbackReason: rulesRaw.fallbackReason ?? null,
      lastCheckedAt: rulesRaw.lastCheckedAt ?? null,
      lastError: rulesRaw.lastError ?? null,
      quarantinedCount: Array.isArray(rulesRaw.quarantinedReleases)
        ? rulesRaw.quarantinedReleases.length
        : (Number(rulesRaw.quarantinedCount) || 0)
    } : null,
    localization: localizationRaw ? {
      serverId: localizationRaw.serverId ?? null,
      mode: localizationRaw.mode ?? null,
      mappingState: localizationRaw.mappingState ?? null,
      helperAvailable: typeof localizationRaw.helperAvailable === 'boolean' ? localizationRaw.helperAvailable : null,
      resourceVersion: localizationRaw.resourceVersion ?? null,
      readyVersion: localizationRaw.readyVersion ?? null,
      sourceGameVersion: localizationRaw.sourceGameVersion ?? null,
      entryCount: Number(localizationRaw.entryCount) || 0,
      busy: Boolean(localizationRaw.busy),
      error: localizationRaw.error || null,
      lastPhase: localizationRaw.lastPhase || null,
      lastErrorCode: localizationRaw.lastErrorCode || null,
      lastErrorReasonCode: localizationRaw.lastErrorReasonCode || null,
      lastErrorType: localizationRaw.lastErrorType || null,
      lastErrorAt: localizationRaw.lastErrorAt || null
    } : null,
    marketLocalization: marketRaw ? {
      supported: typeof marketRaw.supported === 'boolean' ? marketRaw.supported : null,
      enabled: Boolean(marketRaw.enabled),
      helperAvailable: typeof marketRaw.helperAvailable === 'boolean' ? marketRaw.helperAvailable : null,
      status: marketRaw.status || marketRaw.state || marketRaw.phase || null,
      error: marketRaw.error || marketRaw.reason || null
    } : null,
    priceCheck: priceCheckRaw ? {
      enabled: typeof priceCheckRaw.enabled === 'boolean' ? priceCheckRaw.enabled : null,
      league: priceCheckRaw.league || null,
      authenticated: typeof priceCheckRaw.authenticated === 'boolean'
        ? priceCheckRaw.authenticated
        : (typeof priceCheckRaw.auth?.authenticated === 'boolean' ? priceCheckRaw.auth.authenticated : null),
      catalogProvider: priceCheckRaw.catalogProvider || priceCheckRaw.catalog?.provider || null,
      catalogGameVersion: priceCheckRaw.catalogGameVersion || priceCheckRaw.catalog?.gameVersion || null,
      catalogDegraded: typeof priceCheckRaw.catalogDegraded === 'boolean'
        ? priceCheckRaw.catalogDegraded
        : Boolean(priceCheckRaw.catalog?.degraded),
      catalogStale: typeof priceCheckRaw.catalogStale === 'boolean'
        ? priceCheckRaw.catalogStale
        : Boolean(priceCheckRaw.catalog?.stale),
      catalogLoading: typeof priceCheckRaw.catalogLoading === 'boolean'
        ? priceCheckRaw.catalogLoading
        : Boolean(priceCheckRaw.catalog?.loading),
      catalogWarning: priceCheckRaw.catalogWarning || priceCheckRaw.catalog?.warning || null,
      localizationRevision: priceCheckRaw.localizationRevision || null,
      errorCount: Number(priceCheckRaw.errorCount) || 0,
      ...(priceCheckRaw.lastForegroundFailure && typeof priceCheckRaw.lastForegroundFailure === 'object' ? (() => {
        const safeFields = extractForegroundDiagnosticFields(priceCheckRaw.lastForegroundFailure)
        const ts = typeof priceCheckRaw.lastForegroundFailure.timestamp === 'string'
          ? priceCheckRaw.lastForegroundFailure.timestamp
          : null
        return Object.keys(safeFields).length
          ? { lastForegroundFailure: { ...safeFields, ...(ts ? { timestamp: ts } : {}) } }
          : {}
      })() : {})
    } : null,
    shortcuts: shortcutsRaw ? {
      enabled: typeof shortcutsRaw.enabled === 'boolean' ? shortcutsRaw.enabled : null,
      available: typeof shortcutsRaw.available === 'boolean' ? shortcutsRaw.available : null,
      gameForeground: typeof shortcutsRaw.gameForeground === 'boolean' ? shortcutsRaw.gameForeground : null,
      reason: shortcutsRaw.reason || null,
      registeredCount: Array.isArray(shortcutsRaw.registered)
        ? shortcutsRaw.registered.length
        : (Number(shortcutsRaw.registeredCount) || 0),
      intendedCount: Array.isArray(shortcutsRaw.intended)
        ? shortcutsRaw.intended.length
        : (Number(shortcutsRaw.intendedCount) || 0),
      failedCount: Array.isArray(shortcutsRaw.failed)
        ? shortcutsRaw.failed.length
        : (Number(shortcutsRaw.failedCount) || 0),
      partialFailure: Boolean(shortcutsRaw.partialFailure)
    } : null,
    interfaceDetection: detectionRaw ? {
      running: Boolean(detectionRaw.running),
      reloading: Boolean(detectionRaw.reloading),
      ready: Boolean(detectionRaw.ready),
      foreground: Boolean(detectionRaw.foreground),
      consumers: Array.isArray(detectionRaw.consumers) ? detectionRaw.consumers : [],
      reason: detectionRaw.reason || null,
      exitCode: detectionRaw.exitCode ?? null,
      failureCode: detectionRaw.failureCode || null,
      configurationIssueId: detectionRaw.configurationIssueId || null
    } : null,
    clientEvents: clientEventsRaw ? {
      enabled: Boolean(clientEventsRaw.enabled),
      state: clientEventsRaw.state || null,
      gameState: clientEventsRaw.gameState || null,
      gameStateReason: clientEventsRaw.gameStateReason || null,
      processProbeState: clientEventsRaw.processProbeState || null,
      hasLogPath: typeof clientEventsRaw.hasLogPath === 'boolean'
        ? clientEventsRaw.hasLogPath
        : Boolean(clientEventsRaw.logPath),
      error: clientEventsRaw.error || null
    } : null,
    ...(mapTrackerRaw ? {
      mapTracker: {
        initializationState: mapTrackerRaw.initializationState || mapTrackerRaw.diagnostics?.initializationState || null,
        enabled: typeof mapTrackerRaw.enabled === 'boolean'
          ? mapTrackerRaw.enabled
          : Boolean(mapTrackerRaw.settings?.enabled),
        paused: typeof mapTrackerRaw.paused === 'boolean'
          ? mapTrackerRaw.paused
          : Boolean(mapTrackerRaw.settings?.paused),
        errorCount: Number.isFinite(Number(mapTrackerRaw.errorCount))
          ? Number(mapTrackerRaw.errorCount)
          : (Array.isArray(mapTrackerRaw.errors) ? mapTrackerRaw.errors.length : 0),
        lastFailureStage: mapTrackerRaw.lastFailureStage || mapTrackerRaw.diagnostics?.lastFailureStage || null,
        lastFailureReasonCode: mapTrackerRaw.lastFailureReasonCode || mapTrackerRaw.diagnostics?.lastFailureReasonCode || null,
        lastFailureErrorCode: mapTrackerRaw.lastFailureErrorCode || mapTrackerRaw.diagnostics?.lastFailureErrorCode || null,
        lastFailureMessage: mapTrackerRaw.lastFailureMessage || mapTrackerRaw.diagnostics?.lastFailureMessage || null,
        lastFailureAt: mapTrackerRaw.lastFailureAt || mapTrackerRaw.diagnostics?.lastFailureAt || null,
        recoveredAt: mapTrackerRaw.recoveredAt || mapTrackerRaw.diagnostics?.recoveredAt || null
      }
    } : {})
  }

  return sanitizeDiagnosticValue(result, homeDirectory)
}

export async function collectElevatedAutomationStatus(provider, { platform = process.platform } = {}) {
  if (!provider) return null
  try {
    if (typeof provider === 'function') {
      const value = await provider()
      return value && typeof value === 'object' ? value : null
    }
    if (typeof provider.getStatus === 'function') {
      return await provider.getStatus()
    }
    return {
      supported: (provider.platform || platform) === 'win32',
      connected: Boolean(provider.connection && provider.connection.closed !== true),
      accepting: typeof provider.accepting === 'boolean' ? provider.accepting : null,
      activeCount: provider.active && typeof provider.active.size === 'number'
        ? provider.active.size
        : (Number(provider.activeCount) || 0)
    }
  } catch {
    return null
  }
}

export async function collectUpdateStatus(provider, { homeDirectory = os.homedir() } = {}) {
  if (!provider) return null
  try {
    const raw = typeof provider === 'function'
      ? await provider()
      : (typeof provider.getState === 'function'
          ? await provider.getState()
          : (provider.state && typeof provider.state === 'object' ? provider.state : provider))
    if (!raw || typeof raw !== 'object') return null
    return sanitizeDiagnosticValue({
      status: raw.status || null,
      mode: raw.mode || null,
      source: raw.source || null,
      channel: raw.channel || null,
      supported: typeof raw.supported === 'boolean' ? raw.supported : null,
      availableVersion: raw.availableVersion || null,
      availableChannel: raw.availableChannel || null,
      availableIsPrerelease: typeof raw.availableIsPrerelease === 'boolean' ? raw.availableIsPrerelease : null,
      error: raw.error || null
    }, homeDirectory)
  } catch {
    return null
  }
}

export async function collectRecentPriceCheckErrors(priceCheckService, {
  limit = 5,
  homeDirectory = os.homedir()
} = {}) {
  const maxItems = Math.max(1, Math.min(20, Math.floor(Number(limit) || 5)))
  if (!priceCheckService) return []
  try {
    const snapshot = typeof priceCheckService === 'function'
      ? await priceCheckService()
      : (typeof priceCheckService.getErrorLog === 'function'
          ? await priceCheckService.getErrorLog()
          : (typeof priceCheckService.errorLog?.snapshot === 'function'
              ? await priceCheckService.errorLog.snapshot()
              : null))
    const entries = Array.isArray(snapshot)
      ? snapshot
      : (Array.isArray(snapshot?.entries) ? snapshot.entries : [])
    return entries.slice(-maxItems).map(entry => sanitizeDiagnosticValue({
      id: entry?.id || null,
      timestamp: entry?.timestamp || null,
      stage: entry?.stage || 'unknown',
      stageLabel: entry?.stageLabel || null,
      code: entry?.code || 'PRICE_CHECK_FAILED',
      message: typeof entry?.message === 'string' ? entry.message.slice(0, 1000) : '',
      failureCode: entry?.failureCode || null,
      configurationIssueId: entry?.configurationIssueId || null,
      league: entry?.league || null,
      source: entry?.source || null,
      repeatCount: Math.max(1, Number(entry?.repeatCount) || 1),
      itemName: entry?.itemName || null,
      itemRarity: entry?.itemRarity || null,
      itemCategory: entry?.itemCategory || null,
      itemBaseType: entry?.itemBaseType || null,
      itemText: typeof entry?.itemText === 'string' ? entry.itemText.slice(0, 4000) : null,
      catalog: entry?.catalog || null,
      rules: entry?.rules || null,
      ...(entry?.details && typeof entry.details === 'object' ? (() => {
        const safeDetails = extractForegroundDiagnosticFields(entry.details)
        for (const k of ['exitCode', 'status', 'elapsedMs', 'timeoutMs', 'retryCount', 'consecutiveCount', 'feedbackOccurrenceCount']) {
          const val = Number(entry.details[k])
          if (entry.details[k] !== null && entry.details[k] !== undefined && entry.details[k] !== '' && typeof entry.details[k] !== 'boolean' && Number.isFinite(val)) {
            safeDetails[k] = val
          }
        }
        if (entry.details.clipboardState === 'sentinel' || entry.details.clipboardState === 'empty') {
          safeDetails.clipboardState = entry.details.clipboardState
        }
        return Object.keys(safeDetails).length ? { details: safeDetails } : {}
      })() : {}),
      query: entry?.query || null
    }, homeDirectory))
  } catch {
    return []
  }
}

function sanitizeSafeOptions(options) {
  if (!options || typeof options !== 'object') return null
  const safe = {}
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      safe[key] = value
    } else if (typeof value === 'string' && value.length <= 64) {
      safe[key] = value
    }
  }
  return Object.keys(safe).length ? safe : null
}

export async function collectRedactedSettingsSnapshot(providers = {}, {
  server = null,
  gameWindowTitles = null,
  homeDirectory = os.homedir()
} = {}) {
  const input = providers && typeof providers === 'object' ? providers : {}
  const [priceCheckRaw, locRaw, marketRaw, shortcutsRaw, clientEventsRaw, updateRaw] = await Promise.all([
    safeReadProvider(input.priceCheck, ['getStatus']),
    safeReadProvider(input.localization, ['getStatus']),
    safeReadProvider(input.marketLocalization, ['getStatus']),
    safeReadProvider(input.shortcuts, ['getScopeState', 'getStatus']),
    safeReadProvider(input.clientEvents, ['snapshot', 'getStatus']),
    collectUpdateStatus(input.applicationUpdate, { homeDirectory })
  ])

  const windowRegistry = gameWindowTitles || input.gameWindowTitles || null
  let titleCount = null
  let processNameCount = null
  try {
    const titles = windowRegistry?.getTitles?.()
    if (Array.isArray(titles)) titleCount = titles.length
    const processNames = windowRegistry?.getProcessNames?.()
    if (Array.isArray(processNames)) processNameCount = processNames.length
  } catch {
    // Ignore registry read failures.
  }

  const snapshot = {
    serverMode: server?.mode || server?.id || input.serverMode?.mode || null,
    priceCheck: priceCheckRaw ? {
      enabled: typeof priceCheckRaw.enabled === 'boolean' ? priceCheckRaw.enabled : null,
      league: priceCheckRaw.league || null,
      hasShortcut: Boolean(priceCheckRaw.shortcut),
      options: sanitizeSafeOptions(priceCheckRaw.options)
    } : null,
    localization: locRaw ? {
      mode: locRaw.mode || null,
      mappingState: locRaw.mappingState || null
    } : null,
    marketLocalization: marketRaw ? {
      supported: typeof marketRaw.supported === 'boolean' ? marketRaw.supported : null,
      enabled: Boolean(marketRaw.enabled)
    } : null,
    shortcuts: shortcutsRaw ? {
      scopeEnabled: typeof shortcutsRaw.enabled === 'boolean' ? shortcutsRaw.enabled : null
    } : null,
    clientEvents: clientEventsRaw ? {
      enabled: Boolean(clientEventsRaw.enabled),
      hasLogPath: Boolean(clientEventsRaw.logPath || clientEventsRaw.hasLogPath)
    } : null,
    update: updateRaw ? {
      mode: updateRaw.mode || null,
      source: updateRaw.source || null,
      supported: updateRaw.supported
    } : null,
    gameWindow: (titleCount !== null || processNameCount !== null)
      ? { titleCount, processNameCount }
      : null
  }

  return sanitizeDiagnosticValue(snapshot, homeDirectory)
}
