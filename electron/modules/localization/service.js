import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { LocalizationDownloader, writeJsonAtomic } from './downloader.js'
import { LocalizationHelperClient } from './helperClient.js'
import {
  assertGameClientWritable,
  detectGameClientKind,
  discoverGameClients,
  inspectGameClient,
  isTencentCnDirectory
} from './clientInstallation.js'
import {
  detectClientExecutablePath,
  detectClientProcessSessions
} from '../clientEvents/processDetection.js'
import { STEAM_POE_APP_ID } from './steam.js'
import { isExcludedPoe2ProcessName } from '../../../shared/gameWindowTitles.js'
import { isExcludedPoe2Path } from '../../../shared/gameServerMismatch.js'
import {
  createInstalledLocalizationVerifier,
  resolveInstalledLocalizationRoot,
  resolveInstalledLocalizationRootAsync
} from './installedState.js'
import { readConfigLanguage } from './configLanguage.js'
import {
  CLIENT_DICTIONARY_ALIGNER_VERSION,
  ClientDictionaryOverlayController,
  alignClientDictionaryWithReady,
  applyClientDictionaryOverlay,
  computeClientOverlayFingerprint,
  saveCachedClientOverlayAsync
} from './clientDictionaryAligner.js'

const SAFE_DIAGNOSTIC_TOKEN = /^[a-z0-9][a-z0-9._:-]{0,63}$/i
const VALID_CLIENT_KINDS = ['standalone', 'steam']
const STEAM_POE2_APP_ID = '2694490'

function isSteamCommonGameDirectory(candidateDir) {
  if (!candidateDir || !path.isAbsolute(candidateDir)) return false
  const gameRoot = path.resolve(candidateDir)
  const steamapps = path.resolve(gameRoot, '..', '..')
  return (
    path.basename(path.dirname(gameRoot)).toLowerCase() === 'common'
    && path.basename(steamapps).toLowerCase() === 'steamapps'
  )
}

function hasNonPoe1SteamAppIdFile(candidateDir) {
  try {
    const appIdPath = path.join(candidateDir, 'steam_appid.txt')
    if (!fs.existsSync(appIdPath)) return false
    const stat = fs.lstatSync(appIdPath)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64) return false
    const raw = fs.readFileSync(appIdPath, 'utf8').trim()
    if (!/^\d+$/.test(raw)) return false
    return raw === STEAM_POE2_APP_ID || raw !== STEAM_POE_APP_ID
  } catch {
    return false
  }
}

function isExcludedPoe2ClientTarget(candidateDir, executablePath = '') {
  const exePath = normalizeDirectory(executablePath)
  if (exePath) {
    const exeBase = path.win32.basename(exePath).toLowerCase()
    if (
      isExcludedPoe2ProcessName(exePath)
      || exeBase.includes('pathofexile_2')
      || isExcludedPoe2Path(exePath)
    ) {
      return true
    }
  }
  const dir = normalizeDirectory(candidateDir)
  if (dir && (isExcludedPoe2Path(dir) || hasNonPoe1SteamAppIdFile(dir))) {
    return true
  }
  return false
}

function normalizeClientKind(value) {
  return VALID_CLIENT_KINDS.includes(value) ? value : null
}

function normalizeDirectory(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function directoryCacheKey(directory) {
  const trimmed = normalizeDirectory(directory)
  if (!trimmed) return ''
  return path.isAbsolute(trimmed) ? path.resolve(trimmed).toLowerCase() : trimmed.toLowerCase()
}

function otherClientKind(kind) {
  return kind === 'standalone' ? 'steam' : kind === 'steam' ? 'standalone' : null
}

function configurationRequiredError(message) {
  return Object.assign(new Error(message), { code: 'CONFIGURATION_REQUIRED' })
}

function clientKindMissingError(kind) {
  if (kind === 'standalone') return configurationRequiredError('未检测到官网版国际服游戏，请先选择官网版游戏安装目录')
  if (kind === 'steam') return configurationRequiredError('未检测到 Steam 版国际服游戏，请先选择 Steam 版游戏安装目录')
  return configurationRequiredError('未检测到国际服游戏，请先选择游戏安装目录')
}

function clientKindAmbiguousError(kind) {
  if (kind === 'standalone') return configurationRequiredError('检测到多个官网版国际服游戏目录，请先手动选择要汉化的目录')
  if (kind === 'steam') return configurationRequiredError('检测到多个 Steam 版国际服游戏目录，请先手动选择要汉化的目录')
  return configurationRequiredError('检测到多个国际服游戏目录，请先选择要汉化的目录')
}

function clientKindRequiredError(kind) {
  if (kind === 'standalone') return configurationRequiredError('请先选择官网版游戏安装目录')
  if (kind === 'steam') return configurationRequiredError('请先选择 Steam 版游戏安装目录')
  return configurationRequiredError('请先选择国际服游戏安装目录')
}

function clientKindMismatchError(requestedKind, actualKind) {
  if (requestedKind === 'standalone' && actualKind === 'steam') {
    return configurationRequiredError('当前选择的是官网版，所选目录为 Steam 版国际服；请切换到 Steam 版或重新选择官网版目录')
  }
  if (requestedKind === 'steam' && actualKind === 'standalone') {
    return configurationRequiredError('当前选择的是 Steam 版，所选目录为官网独立客户端；请切换到官网版或重新选择 Steam 版目录')
  }
  return configurationRequiredError('所选目录与当前选择的客户端版本不匹配')
}

function safeDiagnosticToken(value) {
  const token = typeof value === 'string' ? value.trim() : ''
  return SAFE_DIAGNOSTIC_TOKEN.test(token) ? token : null
}

function inferLocalizationReasonCode(errorCode) {
  switch (errorCode) {
    case 'CODEC_UNAVAILABLE': return 'codec_unavailable'
    case 'LOCALIZATION_HELPER_UNAVAILABLE': return 'helper_unavailable'
    case 'LOCALIZATION_RESOURCE_UNAVAILABLE': return 'resource_unavailable'
    case 'LOCALIZATION_HELPER_TIMEOUT': return 'helper_timeout'
    case 'LOCALIZATION_HELPER_SPAWN_FAILED': return 'helper_spawn_failed'
    default: return 'unknown_failure'
  }
}

function mapLocalizationDiagnosticReason(reasonCode, errorCode) {
  if (typeof reasonCode === 'string' && reasonCode.startsWith('ggpk_format_invalid:')) {
    return 'data_invalid'
  }
  switch (reasonCode) {
    case 'access_denied': return 'permission_denied'
    case 'read_only_filesystem':
    case 'unsupported_volume':
    case 'disk_full': return 'directory_unwritable'
    case 'io_error':
    case 'ggpk_locked':
    case 'file_locked': return 'write_failed'
    case 'dat_probe_mismatch':
    case 'dat_schema_mismatch':
    case 'bundle_format_invalid':
    case 'ggpk_format_invalid':
    case 'candidate_readback_mismatch':
    case 'data_invalid': return 'data_invalid'
    case 'codec_unavailable':
    case 'helper_unavailable':
    case 'helper_spawn_failed': return 'runtime_unavailable'
    case 'reparse_link_unsupported':
    case 'reparse_point_unsupported':
    case 'standalone_external_restored':
    case 'standalone_integrity_reverted':
    case 'game_running':
    case 'steam_updating':
    case 'legacy_patch_repair_required':
    case 'localization_user_error': return 'invalid_configuration'
    case 'resource_unavailable': return 'network_unavailable'
    case 'helper_timeout':
    case 'helper_no_result':
    case 'helper_protocol_error':
    case 'helper_incomplete_response':
    case 'helper_stdin_broken':
    case 'helper_response_too_large': return 'process_exit'
    default:
      if (errorCode === 'LOCALIZATION_RESOURCE_UNAVAILABLE') return 'network_unavailable'
      if (errorCode === 'CODEC_UNAVAILABLE' || errorCode === 'LOCALIZATION_HELPER_UNAVAILABLE') return 'runtime_unavailable'
      return 'unknown_failure'
  }
}

function mapLocalizationDiagnosticStage(phase) {
  if (phase === 'check' || phase === 'download') return 'network'
  if (phase === 'scan') return 'parsing'
  if (phase === 'apply' || phase === 'restore' || phase === 'reset') return 'persistence'
  return 'unknown'
}

export class LocalizationService extends EventEmitter {
  constructor({ storageRoot, executable, configPath, serverId = 'cn', downloader, helper, discover = discoverGameClients, inspect = inspectGameClient, assertWritable = assertGameClientWritable, verifyInstalled = createInstalledLocalizationVerifier(), probeClient = null, detectRunningGameExecutables = null, diagnosticEvents = null, onVersionEvent = null, logger = null, featureUsage = null, onClientKindDetected = null, affixPatchService = null, now = () => new Date(), priceCheckFetchCooldownMs = 60 * 1000, ...options } = {}) {
    super()
    this.storageRoot = storageRoot
    this.serverId = serverId
    this.configPath = configPath
    this.downloader = downloader || new LocalizationDownloader({ storageRoot, ...options })
    this.helper = helper || new LocalizationHelperClient({ executable })
    this.discover = discover
    this.inspect = inspect
    this.assertWritable = assertWritable
    this.verifyInstalled = verifyInstalled
    this.probeClient = probeClient || null
    this.detectRunningGameExecutables = typeof detectRunningGameExecutables === 'function'
      ? detectRunningGameExecutables
      : null
    this.diagnosticEvents = diagnosticEvents
    this.onVersionEvent = typeof onVersionEvent === 'function' ? onVersionEvent : null
    this.logger = logger
    this.featureUsage = featureUsage
    this.onClientKindDetected = typeof onClientKindDetected === 'function' ? onClientKindDetected : null
    this.affixPatchService = affixPatchService
    this.now = now
    const startupObjects = new Map()
    this.activeCandidate = serverId === 'international' ? this.downloader.load('active.json', startupObjects) : null
    this.active = null
    this.ready = serverId === 'international' ? this.downloader.load('ready.json', startupObjects) : null
    this.pending = null
    this.gameDirectories = { standalone: '', steam: '' }
    this.preferredModes = { standalone: null, steam: null }
    this.scanByDirectory = new Map()
    this.revisionCandidates = new Map()
    this.clearedClients = new Set()
    this.reconcileAttempted = new Set()
    this.reconcilePending = null
    this.downloaderQueue = Promise.resolve()
    this.priceCheckFetchPending = null
    this.priceCheckFetchFailedAt = 0
    this.priceCheckFetchLastError = null
    this.priceCheckFetchCooldownMs = Math.max(0, Number(priceCheckFetchCooldownMs) || 0)
    this.clientOverlayController = new ClientDictionaryOverlayController({
      storageRoot,
      helper: this.helper,
      configPath: this.configPath,
      logger: this.logger,
      ...(options.clientOverlayOptions || {})
    })
    this.clientOverlay = null
    this.clientDictionaryState = null
    this.clientOverlayPending = null
    this.clientOverlayPendingDir = ''
    this.mergedReadOnlyCache = null
    this.discoveredOnce = false
    this.selectionSeq = 0
    this.state = {
      supported: serverId === 'international',
      busy: false,
      closing: false,
      phase: '',
      mode: null,
      preferredMode: null,
      targetMode: null,
      gameDirectory: '',
      clientKind: null,
      gameDirectories: { standalone: '', steam: '' },
      games: [],
      scan: null,
      update: null,
      progress: null,
      error: '',
      lastPhase: null,
      lastErrorCode: null,
      lastErrorReasonCode: null,
      lastErrorType: null,
      lastErrorAt: null,
      resourceWarning: '',
      mappingState: 'none',
      mappingWarning: '',
      lastResetResult: null
    }
    let settings = {}
    try { settings = JSON.parse(fs.readFileSync(path.join(storageRoot, 'settings.json'), 'utf8')) } catch { /* 首次使用不扫描、不联网 */ }
    const savedDirectories = settings.gameDirectories && typeof settings.gameDirectories === 'object' ? settings.gameDirectories : null
    if (savedDirectories) {
      this.gameDirectories.standalone = normalizeDirectory(savedDirectories.standalone)
      this.gameDirectories.steam = normalizeDirectory(savedDirectories.steam)
    }
    const legacyDir = normalizeDirectory(settings.gameDirectory)
    const explicitKind = normalizeClientKind(settings.clientKind)
    let inferredLegacyKind = null
    if (legacyDir && (!savedDirectories || !explicitKind)) {
      inferredLegacyKind = this.inferClientKind(legacyDir) || explicitKind || 'steam'
    }
    if (legacyDir && !savedDirectories) {
      this.gameDirectories[inferredLegacyKind] = legacyDir
      const legacySibling = normalizeDirectory(settings.legacyGameDirectory)
      if (legacySibling && directoryCacheKey(legacySibling) !== directoryCacheKey(legacyDir)) {
        const siblingKind = this.inferClientKind(legacySibling)
        if (siblingKind && siblingKind !== inferredLegacyKind && !this.gameDirectories[siblingKind]) {
          this.gameDirectories[siblingKind] = legacySibling
        }
      }
    } else if (legacyDir && explicitKind && !this.gameDirectories[explicitKind]) {
      this.gameDirectories[explicitKind] = legacyDir
    }
    const activeKind = explicitKind
      || inferredLegacyKind
      || (this.gameDirectories.standalone ? 'standalone' : this.gameDirectories.steam ? 'steam' : null)
    this.state.clientKind = activeKind
    this.state.gameDirectories = { ...this.gameDirectories }
    this.state.gameDirectory = activeKind ? (this.gameDirectories[activeKind] || '') : legacyDir
    this.legacyGameDirectory = String(settings.legacyGameDirectory ?? legacyDir)
    const savedPreferredModes = settings.preferredModes && typeof settings.preferredModes === 'object' ? settings.preferredModes : null
    if (savedPreferredModes) {
      for (const kind of VALID_CLIENT_KINDS) {
        if (['simplified', 'traditional'].includes(savedPreferredModes[kind])) {
          this.preferredModes[kind] = savedPreferredModes[kind]
        }
      }
    } else if (['simplified', 'traditional'].includes(settings.preferredMode)) {
      if (activeKind) this.preferredModes[activeKind] = settings.preferredMode
      else this.state.preferredMode = settings.preferredMode
    } else if (settings.preferredMode === undefined && serverId === 'international') {
      // Legacy transactions retain the user's choice even when their Steam build is no longer active.
      try {
        const previous = JSON.parse(fs.readFileSync(path.join(storageRoot, 'transaction-active.json'), 'utf8'))
        if (previous.version === 1 && (previous.mode === undefined || ['simplified', 'traditional'].includes(previous.mode))) {
          const mode = previous.mode || 'simplified'
          const kind = normalizeClientKind(previous.clientKind)
            || (typeof previous.buildId === 'string' && previous.buildId.startsWith('ggpk-') ? 'standalone' : 'steam')
          if (kind) this.preferredModes[kind] = mode
          else this.state.preferredMode = mode
        }
      } catch { /* 没有历史选择 */ }
    }
    if (activeKind) this.state.preferredMode = this.preferredModes[activeKind] ?? null
    this.refreshActiveValidation()
    this.tryHydrateCachedClientOverlaySync()
  }
  inferClientKind(directory, { allowInspect = true } = {}) {
    const trimmed = normalizeDirectory(directory)
    if (!trimmed) return null
    const lower = trimmed.toLowerCase()
    const matched = Array.isArray(this.state.games)
      ? this.state.games.find(item => normalizeDirectory(item?.gameDirectory).toLowerCase() === lower)
      : null
    if (normalizeClientKind(matched?.clientKind)) return matched.clientKind
    if (allowInspect) {
      try {
        const inspected = this.inspect(trimmed)
        const kind = normalizeClientKind(inspected?.clientKind)
          || (inspected?.ggpkPath ? 'standalone' : (inspected?.manifestPath || inspected?.indexPath ? 'steam' : null))
        if (kind) return kind
      } catch { /* 目录当前可能不存在、已移动或为测试桩路径 */ }
    }
    try {
      const installationRoot = resolveInstalledLocalizationRoot(this.storageRoot, trimmed)
      const active = JSON.parse(fs.readFileSync(path.join(installationRoot, 'transaction-active.json'), 'utf8'))
      if (normalizeClientKind(active?.clientKind)) return active.clientKind
    } catch { /* 无事务记录 */ }
    if (/[\\/]+steamapps[\\/]+common[\\/]/i.test(trimmed)) return 'steam'
    return null
  }
  matchingGamesForKind(clientKind, { allowUntaggedSteamFallback = false } = {}) {
    const kind = normalizeClientKind(clientKind)
    if (!kind || !Array.isArray(this.state.games)) return []
    return this.state.games.filter(item => {
      const itemKind = normalizeClientKind(item?.clientKind)
        || (item?.ggpkPath ? 'standalone' : (item?.manifestPath || item?.indexPath ? 'steam' : null))
      if (itemKind) return itemKind === kind
      return allowUntaggedSteamFallback && kind === 'steam'
    })
  }
  rememberScan(directory, scan) {
    const key = directoryCacheKey(directory)
    if (!key) return
    if (scan && typeof scan === 'object') this.scanByDirectory.set(key, structuredClone(scan))
    else this.scanByDirectory.delete(key)
  }
  resolveVerificationCandidate(directory = this.state.gameDirectory) {
    if (directory) {
      try {
        const installationRoot = resolveInstalledLocalizationRoot(this.storageRoot, directory)
        const activeFile = path.join(installationRoot, 'transaction-active.json')
        if (fs.existsSync(activeFile)) {
          const active = JSON.parse(fs.readFileSync(activeFile, 'utf8'))
          const releaseId = typeof active?.releaseId === 'string' ? active.releaseId : ''
          if (releaseId) {
            if (this.active?.manifest?.releaseId === releaseId) return this.active
            if (this.activeCandidate?.manifest?.releaseId === releaseId) return this.activeCandidate
            if (this.ready?.manifest?.releaseId === releaseId) return this.ready
            if (this.revisionCandidates.has(releaseId)) return this.revisionCandidates.get(releaseId)
            const loaded = this.downloader.loadRevision?.(releaseId) || null
            if (loaded) {
              this.revisionCandidates.set(releaseId, loaded)
              return loaded
            }
            return null
          }
        }
      } catch {
        return this.activeCandidate || null
      }
    }
    return this.activeCandidate || null
  }
  hasOtherActiveSimplified() {
    const currentKind = normalizeClientKind(this.state.clientKind)
    const otherKind = otherClientKind(currentKind)
    const otherDir = otherKind ? this.gameDirectories[otherKind] : ''
    if (!otherDir) return false
    const otherCandidate = this.resolveVerificationCandidate(otherDir)
    if (!otherCandidate?.manifest?.releaseId) return false
    try {
      const verified = this.verifyInstalled({
        storageRoot: this.storageRoot,
        gameDirectory: otherDir,
        releaseId: otherCandidate.manifest.releaseId,
        allowTraditional: false
      })
      return Boolean(verified?.ready && verified.mode === 'simplified')
    } catch { return false }
  }
  async resolveVerificationCandidateAsync(directory = this.state.gameDirectory) {
    if (directory) {
      try {
        const installationRoot = await resolveInstalledLocalizationRootAsync(this.storageRoot, directory)
        const activeFile = path.join(installationRoot, 'transaction-active.json')
        if (fs.existsSync(activeFile)) {
          const active = JSON.parse(await fs.promises.readFile(activeFile, 'utf8'))
          const releaseId = typeof active?.releaseId === 'string' ? active.releaseId : ''
          if (releaseId) {
            if (this.active?.manifest?.releaseId === releaseId) return this.active
            if (this.activeCandidate?.manifest?.releaseId === releaseId) return this.activeCandidate
            if (this.ready?.manifest?.releaseId === releaseId) return this.ready
            if (this.revisionCandidates.has(releaseId)) return this.revisionCandidates.get(releaseId)
            const loaded = typeof this.downloader.loadRevisionAsync === 'function'
              ? await this.downloader.loadRevisionAsync(releaseId)
              : (this.downloader.loadRevision?.(releaseId) || null)
            if (loaded) {
              this.revisionCandidates.set(releaseId, loaded)
              return loaded
            }
            return null
          }
        }
      } catch {
        return this.activeCandidate || null
      }
    }
    return this.activeCandidate || null
  }
  async standaloneVerificationCandidateAsync() {
    const candidate = (await this.resolveVerificationCandidateAsync())
      || this.activeCandidate
      || this.ready
    if (candidate) return candidate
    if (typeof this.downloader?.loadCachedHistoryAsync === 'function') {
      return (await this.downloader.loadCachedHistoryAsync()) || null
    }
    return this.downloader?.loadCachedHistory?.() || null
  }
  standaloneVerificationCandidate() {
    return this.resolveVerificationCandidate()
      || this.activeCandidate
      || this.ready
      || this.downloader?.loadCachedHistory?.()
      || null
  }
  scheduleStandaloneReconcile(verification) {
    if (this.serverId !== 'international' || this.state.busy || this.state.closing || this.reconcilePending) return
    if (!verification?.needsStandaloneReconcile) return
    if (typeof this.helper?.run !== 'function' || !this.helper.available?.()) return
    const directory = this.state.gameDirectory
    if (!directory) return
    const attemptKey = `${directoryCacheKey(directory)}|${verification.currentIndexHash || ''}|${this.activeCandidate?.manifest?.releaseId || this.ready?.manifest?.releaseId || ''}`
    if (this.reconcileAttempted.has(attemptKey)) return
    this.reconcileAttempted.add(attemptKey)
    const run = (async () => {
      try {
        const candidate = await this.standaloneVerificationCandidateAsync()
        if (this.state.closing || this.state.busy) return
        const result = await this.helper.run('reconcile-standalone', this.helperInput({ gameDirectory: directory }, candidate), () => {})
        if (this.state.closing || this.state.busy) return
        if (result?.adopted === true && result?.scan?.applied === true &&
          directoryCacheKey(this.state.gameDirectory) === directoryCacheKey(directory)) {
          this.rememberScan(directory, result.scan)
          await this.reconcileAppliedAsync(result.scan)
          await this.publishAsync({ scan: result.scan })
        }
      } catch { /* 安全校验未通过或辅助进程暂不可用时绝不盲目接管，保持未就绪状态 */ }
    })()
    this.reconcilePending = run
    void run.finally(() => {
      if (this.reconcilePending === run) this.reconcilePending = null
    })
  }
  _applyActiveValidationResult(candidate, verification) {
    const externalReverted = Boolean(verification.externalRevertDetected)
    if (!verification.ready && (this.state.scan?.applied || externalReverted)) {
      const nextScan = {
        ...(this.state.scan || {}),
        ...(verification.clientKind ? { clientKind: verification.clientKind } : {}),
        applied: false,
        mode: null,
        resourceVersion: null,
        ...(externalReverted ? {
          externalRevertDetected: true,
          externalRevertCode: verification.externalRevertCode || 'standalone_integrity_reverted',
          externalRevertMessage: verification.reason || ''
        } : {})
      }
      this.state.scan = nextScan
      if (this.state.gameDirectory) this.rememberScan(this.state.gameDirectory, nextScan)
    }
    if (!verification.ready && verification.installed === false && this.state.gameDirectory) {
      this.active = null
      Object.assign(this.state, {
        mode: null,
        mappingState: 'none',
        mappingWarning: '',
        ...(externalReverted ? { resourceWarning: verification.reason || '' } : {})
      })
      return
    }
    if (!candidate && !this.state.mode && !verification.mode && !verification.hasActiveRecord && !externalReverted) return
    this.active = verification.ready && candidate && (!verification.resourceVersion || verification.resourceVersion === candidate.manifest.releaseId) ? candidate : null
    if (verification.clientKind && !this.state.clientKind) this.state.clientKind = verification.clientKind
    Object.assign(this.state, {
      mode: verification.ready ? verification.mode || this.state.mode || (candidate ? 'simplified' : null) : null,
      mappingState: verification.ready ? (this.active ? 'active' : 'none') : 'unavailable',
      mappingWarning: verification.ready ? '' : verification.reason
    })
    if (verification.needsStandaloneReconcile) {
      this.scheduleStandaloneReconcile(verification)
    }
  }
  refreshActiveValidation() {
    if (this.serverId !== 'international') { this.active = null; return }
    const currentKind = normalizeClientKind(this.state.clientKind)
    const otherKind = otherClientKind(currentKind)
    const hasOtherConfigured = Boolean(otherKind && this.gameDirectories[otherKind])
    if (!this.state.gameDirectory && hasOtherConfigured) {
      this.active = null
      Object.assign(this.state, { mode: null, mappingState: 'none', mappingWarning: '' })
      return
    }
    const candidate = this.resolveVerificationCandidate()
    const verification = this.verifyInstalled({
      storageRoot: this.storageRoot,
      gameDirectory: this.state.gameDirectory,
      releaseId: candidate?.manifest.releaseId,
      allowTraditional: true
    })
    this._applyActiveValidationResult(candidate, verification)
  }
  async refreshActiveValidationAsync() {
    if (this.serverId !== 'international') { this.active = null; return }
    const currentKind = normalizeClientKind(this.state.clientKind)
    const otherKind = otherClientKind(currentKind)
    const hasOtherConfigured = Boolean(otherKind && this.gameDirectories[otherKind])
    if (!this.state.gameDirectory && hasOtherConfigured) {
      this.active = null
      Object.assign(this.state, { mode: null, mappingState: 'none', mappingWarning: '' })
      return
    }
    const targetDir = this.state.gameDirectory
    const candidate = await this.resolveVerificationCandidateAsync(targetDir)
    const verifyParams = {
      storageRoot: this.storageRoot,
      gameDirectory: targetDir,
      releaseId: candidate?.manifest.releaseId,
      allowTraditional: true
    }
    const verification = typeof this.verifyInstalled?.verifyAsync === 'function'
      ? await this.verifyInstalled.verifyAsync(verifyParams)
      : this.verifyInstalled(verifyParams)
    if (this.state.gameDirectory !== targetDir) return
    this._applyActiveValidationResult(candidate, verification)
  }
  getActiveEntries() { this.refreshActiveValidation(); return this.active?.entries || [] }
  getActiveRevision() { this.refreshActiveValidation(); return this.active?.manifest.releaseId || '' }
  /**
   * 全站统一只读解析词库：优先返回当前已验签活跃受管词库，否则按
   * activeCandidate -> ready -> cachedHistory 降级复用本地已签名词库。
   * 纯只读本地缓存读取，绝不触发游戏目录探测、refreshActiveValidation 或修改 active.json。
   */
  readOnlyDictionaryBundle() {
    if (this.serverId !== 'international') return null
    if (this.active?.entries?.length) return this.active
    if (this.activeCandidate?.entries?.length) return this.activeCandidate
    if (this.ready?.entries?.length) return this.ready
    if (this.priceCheckHistoryBundle === undefined) {
      this.priceCheckHistoryBundle = this.downloader?.loadCachedHistory?.() || null
    }
    return this.priceCheckHistoryBundle?.entries?.length ? this.priceCheckHistoryBundle : null
  }
  async readOnlyDictionaryBundleAsync() {
    if (this.serverId !== 'international') return null
    if (this.active?.entries?.length) return this.active
    if (this.activeCandidate?.entries?.length) return this.activeCandidate
    if (this.ready?.entries?.length) return this.ready
    if (this.priceCheckHistoryBundle === undefined) {
      this.priceCheckHistoryBundle = typeof this.downloader?.loadCachedHistoryAsync === 'function'
        ? ((await this.downloader.loadCachedHistoryAsync()) || null)
        : (this.downloader?.loadCachedHistory?.() || null)
    }
    return this.priceCheckHistoryBundle?.entries?.length ? this.priceCheckHistoryBundle : null
  }
  tryHydrateCachedClientOverlaySync(directory = this.state?.gameDirectory) {
    if (this.serverId !== 'international') return false
    const targetDir = normalizeDirectory(directory)
    if (!targetDir) return false
    if (this.active && this.state?.mappingState === 'active' && this.state?.mode === 'simplified') return false
    const readyBundle = this.readOnlyDictionaryBundle()
    const readyReleaseId = String(readyBundle?.manifest?.releaseId || '')
    try {
      const cached = this.clientOverlayController?.tryLoadCachedSync?.({
        gameDirectory: targetDir,
        readyReleaseId
      })
      if (!cached?.ok) return false
      this._applyClientOverlayResult(cached)
      return true
    } catch {
      return false
    }
  }
  async tryHydrateCachedClientOverlayAsync(directory = this.state?.gameDirectory) {
    if (this.serverId !== 'international') return false
    const targetDir = normalizeDirectory(directory)
    if (!targetDir) return false
    if (this.active && this.state?.mappingState === 'active' && this.state?.mode === 'simplified') return false
    const readyBundle = await this.readOnlyDictionaryBundleAsync()
    const readyReleaseId = String(readyBundle?.manifest?.releaseId || '')
    try {
      const cached = typeof this.clientOverlayController?.tryLoadCachedAsync === 'function'
        ? await this.clientOverlayController.tryLoadCachedAsync({ gameDirectory: targetDir, readyReleaseId })
        : this.clientOverlayController?.tryLoadCachedSync?.({ gameDirectory: targetDir, readyReleaseId })
      if (!cached?.ok) return false
      this._applyClientOverlayResult(cached)
      return true
    } catch {
      return false
    }
  }
  _clearClientOverlayState() {
    this.clientOverlay = null
    this.clientDictionaryState = null
    this.mergedReadOnlyCache = null
  }
  _applyClientOverlayResult(result) {
    if (!result || !result.ok) return false
    const timestamp = this.now().toISOString()
    if (result.isEnglishOriginal) {
      this.clientOverlay = null
      this.mergedReadOnlyCache = null
      this.clientDictionaryState = {
        status: 'english_original',
        isEnglishOriginal: true,
        detectedSlot: result.detectedSlot || 'English',
        detectedLanguage: 'en',
        englishSlotHasCjk: false,
        indexHash: result.indexHash || '',
        configLanguage: result.configLanguage || 'missing',
        entryCount: 0,
        datAligned: 0,
        csdAligned: 0,
        skippedTables: Array.isArray(result.skippedTables) ? result.skippedTables : [],
        alignerVersion: Number(result.alignerVersion ?? result.overlay?.alignerVersion) || CLIENT_DICTIONARY_ALIGNER_VERSION,
        overlayFingerprint: result.fingerprint || '',
        fromCache: Boolean(result.fromCache),
        updatedAt: timestamp
      }
      return true
    }
    this.clientOverlay = result.overlay && result.overlay.entryCount > 0 ? result.overlay : null
    this.mergedReadOnlyCache = null
    this.clientDictionaryState = {
      status: this.clientOverlay ? 'ready' : 'detected',
      isEnglishOriginal: false,
      detectedSlot: result.detectedSlot || 'English',
      detectedLanguage: result.detectedGameLanguage || 'zh-CN',
      englishSlotHasCjk: Boolean(result.englishSlotHasCjk),
      indexHash: result.indexHash || '',
      configLanguage: result.configLanguage || 'missing',
      entryCount: Number(result.entryCount) || 0,
      datAligned: Number(result.stats?.datAligned) || 0,
      csdAligned: Number(result.stats?.csdAligned) || 0,
      skippedTables: Array.isArray(result.skippedTables) ? result.skippedTables : [],
      alignerVersion: Number(result.alignerVersion ?? result.overlay?.alignerVersion) || CLIENT_DICTIONARY_ALIGNER_VERSION,
      overlayFingerprint: result.fingerprint || '',
      fromCache: Boolean(result.fromCache),
      updatedAt: timestamp
    }
    return true
  }
  setProbeClient(probeClient) {
    this.probeClient = probeClient || null
  }
  async _detectRunningGameExecutablePaths() {
    const normalizeList = raw => {
      const items = typeof raw === 'string' ? [raw] : (Array.isArray(raw) ? raw : [])
      const paths = []
      const seen = new Set()
      for (const item of items) {
        const value = normalizeDirectory(typeof item === 'string' ? item : item?.executablePath)
        if (!value || !path.isAbsolute(value)) continue
        const key = directoryCacheKey(value)
        if (!key || seen.has(key)) continue
        seen.add(key)
        paths.push(value)
      }
      return paths
    }
    if (this.detectRunningGameExecutables) {
      try {
        return normalizeList(await this.detectRunningGameExecutables())
      } catch {
        return []
      }
    }
    try {
      const sessions = await detectClientProcessSessions({ probeClient: this.probeClient })
      if (Array.isArray(sessions)) {
        return normalizeList(sessions)
      }
    } catch { /* 会话探测暂不可用时回退单路径查询 */ }
    try {
      const exePath = await detectClientExecutablePath({ probeClient: this.probeClient })
      return normalizeList(exePath)
    } catch {
      return []
    }
  }
  _isSupportedInternationalClientDirectory(candidateDir, executablePath = '') {
    if (!candidateDir || !path.isAbsolute(candidateDir)) return false
    if (isExcludedPoe2ClientTarget(candidateDir, executablePath)) {
      return false
    }
    if (detectGameClientKind({ executablePath, gameDirectory: candidateDir }) === 'wegame_cn') {
      return false
    }
    if (isTencentCnDirectory(candidateDir)) {
      return false
    }
    try {
      const inspected = this.inspect(candidateDir)
      if (inspected && inspected.clientKind !== 'wegame_cn') {
        return true
      }
    } catch {
      if (isSteamCommonGameDirectory(candidateDir)) {
        return false
      }
      /* 便携版或非 Steam 清单目录回退只读核心容器检查 */
    }
    try {
      return (
        fs.existsSync(path.join(candidateDir, 'Bundles2', '_.index.bin'))
        || fs.existsSync(path.join(candidateDir, 'Content.ggpk'))
      )
    } catch {
      return false
    }
  }
  async _resolveRunningGameDirectory(discovered = []) {
    const executablePaths = await this._detectRunningGameExecutablePaths()
    if (!executablePaths.length) return ''

    const discoveredByDir = new Map()
    for (const item of Array.isArray(discovered) ? discovered : []) {
      const dir = normalizeDirectory(item?.gameDirectory)
      const key = directoryCacheKey(dir)
      if (dir && key && !discoveredByDir.has(key)) {
        discoveredByDir.set(key, dir)
      }
    }

    let fallbackValidDir = ''
    for (const exePath of executablePaths) {
      const candidateDir = path.dirname(path.resolve(exePath))
      if (!candidateDir) continue
      if (isExcludedPoe2ClientTarget(candidateDir, exePath)) continue
      if (detectGameClientKind({ executablePath: exePath, gameDirectory: candidateDir }) === 'wegame_cn') {
        continue
      }
      const candidateKey = directoryCacheKey(candidateDir)
      if (discoveredByDir.has(candidateKey)) {
        return discoveredByDir.get(candidateKey)
      }
      if (!fallbackValidDir && this._isSupportedInternationalClientDirectory(candidateDir, exePath)) {
        fallbackValidDir = candidateDir
      }
    }
    return fallbackValidDir
  }
  /**
   * 纯只读异步后台刷新客户端动态提取词典（层级 B）：
   * 命中指纹缓存 < 50ms 直接加载；未命中时在独立子进程提取并与 ready.json 按稳定 ID 联合对齐；
   * 遇国服、纯英文原版、文件锁、云游戏或异常时静默降级回层级 A，绝不阻塞主线程或弹窗报错。
   */
  async refreshClientDictionaryOverlay({
    gameDirectory = '',
    force = false,
    allowDiscover = false,
    autoEnsureReady = true
  } = {}) {
    if (this.serverId !== 'international') {
      return { ok: false, skipped: true, reason: 'non_international' }
    }
    if (this.state.closing || this.state.busy) {
      return { ok: false, skipped: true, reason: 'service_busy_or_closing' }
    }
    if (!force && this.active && this.state.mappingState === 'active' && this.state.mode === 'simplified') {
      return { ok: false, skipped: true, reason: 'managed_simplified_active' }
    }
    const requestedDir = normalizeDirectory(gameDirectory)
      || normalizeDirectory(this.state.gameDirectory)
      || normalizeDirectory(this.gameDirectories.steam)
      || normalizeDirectory(this.gameDirectories.standalone)
    const requestedDirKey = directoryCacheKey(requestedDir)
    if (this.clientOverlayPending && !force && requestedDirKey === this.clientOverlayPendingDir) {
      return this.clientOverlayPending
    }

    const startedWithConfiguredDir = Boolean(normalizeDirectory(this.state.gameDirectory))
    let task = null
    task = Promise.resolve().then(async () => {
      try {
        let targetDir = requestedDir
        if (!targetDir && allowDiscover) {
          let discovered = []
          try {
            discovered = Array.isArray(this.state.games) && this.state.games.length
              ? this.state.games
              : await this.discover()
            if (Array.isArray(discovered) && discovered.length === 1) {
              targetDir = normalizeDirectory(discovered[0]?.gameDirectory)
            }
          } catch { /* 自动发现失败后继续尝试运行中进程目录匹配 */ }
          if (!targetDir) {
            try {
              targetDir = await this._resolveRunningGameDirectory(Array.isArray(discovered) ? discovered : [])
            } catch { /* 运行中进程目录匹配失败静默降级层级 A */ }
          }
        }
        if (!targetDir) {
          return { ok: false, skipped: true, reason: 'missing_game_directory' }
        }
        const targetDirKey = directoryCacheKey(targetDir)
        if (this.clientOverlayPending === task) {
          this.clientOverlayPendingDir = targetDirKey
        }
        const isStaleTargetDir = () => {
          const currentDir = normalizeDirectory(this.state.gameDirectory)
          if (currentDir) return directoryCacheKey(currentDir) !== targetDirKey
          return startedWithConfiguredDir
        }
        const handleStaleDirectory = () => {
          const nextDir = normalizeDirectory(this.state.gameDirectory)
          if (nextDir && !this.state.closing && !this.state.busy && directoryCacheKey(nextDir) !== this.clientOverlayPendingDir) {
            void this.refreshClientDictionaryInBackground({ gameDirectory: nextDir, allowDiscover: false })
          }
          return { ok: false, skipped: true, reason: 'stale_game_directory' }
        }
        if (this.state.closing || this.state.busy) {
          return { ok: false, skipped: true, reason: 'service_busy_or_closing' }
        }
        if (isStaleTargetDir()) {
          return handleStaleDirectory()
        }

        const readyBundle = this.readOnlyDictionaryBundle()
        const resolved = await this.clientOverlayController.resolveOverlay({
          gameDirectory: targetDir,
          readyBundle,
          force
        })
        if (this.state.closing) {
          return { ok: false, skipped: true, reason: 'service_closing' }
        }
        if (isStaleTargetDir()) {
          return handleStaleDirectory()
        }
        if (!resolved?.ok) {
          return resolved || { ok: false, reason: 'extract_failed', fallbackToPhaseA: true }
        }

        if (resolved.isEnglishOriginal) {
          this._applyClientOverlayResult(resolved)
          this.publish()
          return resolved
        }

        // 已确认客户端非纯英文（如英文原位覆写第三方汉化）：先更新 detectedLanguage，再按需补齐 ready.json 完成联合对齐
        this._applyClientOverlayResult(resolved)
        this.publish()

        if (!resolved.overlay && resolved.rawExtracted && autoEnsureReady) {
          try {
            await this.ensureReadOnlyDictionary()
          } catch { /* 离线或拉取失败静默降级，不打断用户 */ }
          if (this.state.closing) {
            return { ok: false, skipped: true, reason: 'service_closing' }
          }
          if (isStaleTargetDir()) {
            return handleStaleDirectory()
          }
          const loadedReady = this.readOnlyDictionaryBundle()
          if (loadedReady?.entries?.length) {
            const aligned = alignClientDictionaryWithReady(resolved.rawExtracted, loadedReady.entries)
            const fingerprint = resolved.indexHash
              ? computeClientOverlayFingerprint({
                  gameDirectory: targetDir,
                  indexHash: resolved.indexHash,
                  configLanguage: resolved.configLanguage,
                  readyReleaseId: String(loadedReady.manifest?.releaseId || '')
                })
              : ''
            if (fingerprint) {
              await saveCachedClientOverlayAsync({
                storageRoot: this.storageRoot,
                fingerprint,
                overlay: aligned
              })
            }
            if (isStaleTargetDir()) {
              return handleStaleDirectory()
            }
            const finalized = {
              ...resolved,
              fingerprint,
              overlay: { ...aligned, fingerprint },
              rawExtracted: null,
              detectedGameLanguage: aligned.detectedGameLanguage,
              entryCount: aligned.entryCount,
              stats: aligned.stats
            }
            this._applyClientOverlayResult(finalized)
            this.publish()
            return finalized
          }
        }
        return resolved
      } catch (error) {
        try {
          this.logger?.warn?.('localization', `[client-overlay] refresh failed (fallback to Phase A): ${error?.message || error}`)
        } catch { /* ignore log failure */ }
        return { ok: false, reason: 'unexpected_error', fallbackToPhaseA: true }
      } finally {
        if (this.clientOverlayPending === task) {
          this.clientOverlayPending = null
          this.clientOverlayPendingDir = ''
        }
      }
    })

    this.clientOverlayPending = task
    this.clientOverlayPendingDir = requestedDirKey
    return task
  }
  refreshClientDictionaryInBackground(options = {}) {
    return this.refreshClientDictionaryOverlay(options).catch(() => ({
      ok: false,
      reason: 'background_failed',
      fallbackToPhaseA: true
    }))
  }
  _resolvedReadOnlyDictionary() {
    const base = this.readOnlyDictionaryBundle()
    if (!base?.entries?.length) {
      return { entries: [], revision: '' }
    }
    const baseRevision = String(base.manifest?.releaseId || '')
    if (this.active && this.state?.mappingState === 'active' && this.state?.mode === 'simplified') {
      return { entries: base.entries, revision: baseRevision }
    }
    const overlay = this.clientOverlay
    if (!overlay || overlay.isEnglishOriginal || !overlay.entryCount) {
      return { entries: base.entries, revision: baseRevision }
    }
    const overlayFingerprint = String(overlay.fingerprint || 'overlay')
    const cached = this.mergedReadOnlyCache
    if (cached && cached.baseRef === base.entries && cached.baseRevision === baseRevision && cached.overlayFingerprint === overlayFingerprint) {
      return { entries: cached.entries, revision: cached.revision }
    }
    const mergedEntries = applyClientDictionaryOverlay(base.entries, overlay)
    const mergedRevision = mergedEntries !== base.entries
      ? `${baseRevision}+client:${overlayFingerprint.slice(0, 12)}`
      : baseRevision
    this.mergedReadOnlyCache = {
      baseRef: base.entries,
      baseRevision,
      overlayFingerprint,
      entries: mergedEntries,
      revision: mergedRevision
    }
    return { entries: mergedEntries, revision: mergedRevision }
  }
  getReadOnlyEntries() {
    return this._resolvedReadOnlyDictionary().entries
  }
  getReadOnlyRevision() {
    return this._resolvedReadOnlyDictionary().revision
  }
  priceCheckFallbackBundle() {
    return this.readOnlyDictionaryBundle()
  }
  getPriceCheckEntries() {
    return this.getReadOnlyEntries()
  }
  getPriceCheckRevision() {
    return this.getReadOnlyRevision()
  }
  enqueueDownloaderTask(action) {
    const previous = this.downloaderQueue || Promise.resolve()
    const current = previous.catch(() => {}).then(() => action())
    this.downloaderQueue = current.catch(() => {})
    return current
  }
  nowMs() {
    const current = this.now()
    if (current instanceof Date) return current.getTime()
    const value = Number(current)
    return Number.isFinite(value) ? value : Date.now()
  }
  /**
   * 国际服全站通用只读词库拉取：当本地尚无任何已验证词库包时，静默按需拉取并验签官方词库包到只读缓存 ready.json。
   * 绝对不触发 refreshActiveValidation / inspect / helper / activate，不修改游戏客户端或 active.json，
   * 且与“游戏汉化”页手动检查/下载/应用共用同一串行下载互斥队列，避免并发写 ready.json 触发 EPERM。
   */
  ensureReadOnlyDictionary({ force = false } = {}) {
    if (this.serverId !== 'international') {
      return Promise.resolve({ ready: false, skipped: true, reason: 'non_international', revision: '', entryCount: 0 })
    }
    if (this.state.closing) {
      return Promise.reject(Object.assign(new Error('助手正在退出或重启，暂不拉取只读解析词库'), {
        code: 'LOCALIZATION_UNAVAILABLE',
        reasonCode: 'service_closing',
        priceCheckDictionaryFetchFailed: true
      }))
    }
    const existing = this.readOnlyDictionaryBundle()
    if (existing?.entries?.length) {
      this.priceCheckFetchFailedAt = 0
      this.priceCheckFetchLastError = null
      return Promise.resolve({
        ready: true,
        source: 'cache',
        revision: existing.manifest?.releaseId || '',
        gameVersion: existing.manifest?.gameVersion || '',
        entryCount: existing.entries.length
      })
    }
    if (this.priceCheckFetchPending) {
      return this.priceCheckFetchPending
    }
    const nowMs = this.nowMs()
    if (!force && this.priceCheckFetchFailedAt > 0 && this.priceCheckFetchCooldownMs > 0) {
      const elapsed = nowMs - this.priceCheckFetchFailedAt
      if (elapsed >= 0 && elapsed < this.priceCheckFetchCooldownMs) {
        const retryAfterMs = this.priceCheckFetchCooldownMs - elapsed
        const waitSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
        return Promise.reject(Object.assign(
          new Error(`自动拉取国际服只读解析词库刚刚失败，正在短暂冷却中（约 ${waitSeconds} 秒后自动重试）；此过程不会修改游戏文件，请检查网络连接后重试`),
          {
            code: 'LOCALIZATION_UNAVAILABLE',
            reasonCode: 'price_check_dictionary_cooldown',
            cooldownActive: true,
            retryAfterMs,
            priceCheckDictionaryFetchFailed: true,
            cause: this.priceCheckFetchLastError || undefined
          }
        ))
      }
    }
    if (typeof this.downloader?.check !== 'function' || typeof this.downloader?.download !== 'function') {
      return Promise.reject(Object.assign(
        new Error('当前环境未配置国际服只读解析词库下载器，无法解析中文物品'),
        {
          code: 'LOCALIZATION_UNAVAILABLE',
          reasonCode: 'downloader_unavailable',
          priceCheckDictionaryFetchFailed: true
        }
      ))
    }

    let task = null
    task = Promise.resolve().then(async () => {
      try {
        return await this.enqueueDownloaderTask(async () => {
          if (this.state.closing) {
            throw Object.assign(new Error('助手正在退出或重启，暂不拉取只读解析词库'), {
              code: 'LOCALIZATION_UNAVAILABLE',
              reasonCode: 'service_closing',
              priceCheckDictionaryFetchFailed: true
            })
          }
          const afterWait = this.readOnlyDictionaryBundle()
          if (afterWait?.entries?.length) {
            this.priceCheckFetchFailedAt = 0
            this.priceCheckFetchLastError = null
            return {
              ready: true,
              source: 'cache',
              revision: afterWait.manifest?.releaseId || '',
              gameVersion: afterWait.manifest?.gameVersion || '',
              entryCount: afterWait.entries.length
            }
          }
          const update = await this.downloader.check({ preservePending: true })
          const checkedEnvelope = this.downloader.lastCheckedEnvelope || null
          await this.downloader.download(() => {}, checkedEnvelope ? { envelope: checkedEnvelope } : undefined)
          const loaded = typeof this.downloader.loadAsync === 'function'
            ? await this.downloader.loadAsync('ready.json')
            : this.downloader.load?.('ready.json')
          if (!loaded?.entries?.length || (update?.releaseId && loaded.manifest?.releaseId !== update.releaseId)) {
            throw Object.assign(
              new Error('自动拉取的国际服只读解析词库校验未通过，未修改游戏文件；请稍后重试'),
              {
                code: 'LOCALIZATION_UNAVAILABLE',
                reasonCode: 'data_invalid',
                priceCheckDictionaryFetchFailed: true
              }
            )
          }
          this.ready = loaded
          this.priceCheckHistoryBundle = undefined
          this.priceCheckFetchFailedAt = 0
          this.priceCheckFetchLastError = null
          return {
            ready: true,
            source: 'downloaded',
            revision: loaded.manifest?.releaseId || '',
            gameVersion: loaded.manifest?.gameVersion || '',
            entryCount: loaded.entries.length
          }
        })
      } catch (error) {
        this.priceCheckFetchFailedAt = this.nowMs()
        this.priceCheckFetchLastError = error
        try {
          this.logger?.warn?.('localization', `[readonly-dict] failed: ${error?.code || 'ERROR'} ${error?.message || ''}`)
        } catch { /* 日志写入失败不影响错误返回 */ }
        if (error?.priceCheckDictionaryFetchFailed && error?.code === 'LOCALIZATION_UNAVAILABLE') {
          throw error
        }
        const detail = error?.code === 'LOCALIZATION_RESOURCE_UNAVAILABLE'
          ? '无法连接翻译资源服务，请检查网络连接'
          : (error?.message ? String(error.message) : '资源拉取或校验异常')
        throw Object.assign(
          new Error(`当前为国际服中文物品，自动拉取只读解析词库失败（${detail}）；此过程不会修改游戏文件，请检查网络连接后稍后重试`),
          {
            code: 'LOCALIZATION_UNAVAILABLE',
            reasonCode: safeDiagnosticToken(error?.reasonCode) || inferLocalizationReasonCode(error?.code),
            priceCheckDictionaryFetchFailed: true,
            cause: error
          }
        )
      } finally {
        if (this.priceCheckFetchPending === task) this.priceCheckFetchPending = null
      }
    })

    this.priceCheckFetchPending = task
    return task
  }
  ensurePriceCheckDictionary(options = {}) {
    return this.ensureReadOnlyDictionary(options)
  }
  getOtherActiveClientInfo() {
    const currentKind = normalizeClientKind(this.state.clientKind)
    const otherKind = otherClientKind(currentKind)
    const otherDir = otherKind ? this.gameDirectories[otherKind] : ''
    if (otherDir) {
      const otherCandidate = this.resolveVerificationCandidate(otherDir)
      try {
        const verified = this.verifyInstalled({
          storageRoot: this.storageRoot,
          gameDirectory: otherDir,
          releaseId: otherCandidate?.manifest?.releaseId,
          allowTraditional: true
        })
        if (verified?.ready) {
          return { active: true, clientKind: otherKind }
        }
      } catch { /* ignore sibling verify failure */ }
    }
    if (this.state.scan?.otherClientActive === true) {
      return { active: true, clientKind: otherKind }
    }
    return { active: false, clientKind: null }
  }
  async getOtherActiveClientInfoAsync() {
    const currentKind = normalizeClientKind(this.state.clientKind)
    const otherKind = otherClientKind(currentKind)
    const otherDir = otherKind ? this.gameDirectories[otherKind] : ''
    if (otherDir) {
      const otherCandidate = await this.resolveVerificationCandidateAsync(otherDir)
      try {
        const verifyParams = {
          storageRoot: this.storageRoot,
          gameDirectory: otherDir,
          releaseId: otherCandidate?.manifest?.releaseId,
          allowTraditional: true
        }
        const verified = typeof this.verifyInstalled?.verifyAsync === 'function'
          ? await this.verifyInstalled.verifyAsync(verifyParams)
          : this.verifyInstalled(verifyParams)
        if (verified?.ready) {
          return { active: true, clientKind: otherKind }
        }
      } catch { /* ignore sibling verify failure */ }
    }
    if (this.state.scan?.otherClientActive === true) {
      return { active: true, clientKind: otherKind }
    }
    return { active: false, clientKind: null }
  }
  _buildStatusPayload(otherActive) {
    const liveConfigLanguage = readConfigLanguage(this.configPath)
    const configLanguage = liveConfigLanguage ?? (typeof this.state.scan?.configLanguage === 'string' ? this.state.scan.configLanguage : null)
    const thirdPartyPatchSignals = Array.isArray(this.state.scan?.thirdPartyPatchSignals)
      ? this.state.scan.thirdPartyPatchSignals.filter(item => typeof item === 'string' && item.trim())
      : []
    const readOnlyBundle = this.readOnlyDictionaryBundle()
    return structuredClone({
      ...this.state,
      gameDirectories: { ...this.gameDirectories },
      serverId: this.serverId,
      helperAvailable: this.helper.available(),
      resourceVersion: this.active?.manifest.releaseId || '',
      readyVersion: this.ready?.manifest.releaseId || '',
      readOnlyRevision: this.getReadOnlyRevision(),
      readOnlyEntryCount: readOnlyBundle?.entries?.length || 0,
      sourceGameVersion: this.active?.manifest.gameVersion || this.ready?.manifest.gameVersion || '',
      entryCount: this.active?.entries.length || 0,
      configLanguage,
      thirdPartyPatchSignals,
      clientDictionary: this.clientDictionaryState ? { ...this.clientDictionaryState } : null,
      otherClientActive: otherActive.active,
      otherActiveClientKind: otherActive.clientKind
    })
  }
  getStatus({ skipValidation = false } = {}) {
    if (!skipValidation) {
      this.refreshActiveValidation()
    }
    const otherActive = skipValidation
      ? { active: this.state.scan?.otherClientActive === true, clientKind: this.state.scan?.otherClientActive === true ? otherClientKind(normalizeClientKind(this.state.clientKind)) : null }
      : this.getOtherActiveClientInfo()
    return this._buildStatusPayload(otherActive)
  }
  async getStatusAsync() {
    await this.refreshActiveValidationAsync()
    const [otherActive] = await Promise.all([
      this.getOtherActiveClientInfoAsync(),
      this.readOnlyDictionaryBundleAsync()
    ])
    return this._buildStatusPayload(otherActive)
  }
  publish(patch = {}, options = {}) { Object.assign(this.state, patch); const state = this.getStatus(options); this.emit('state', state); return state }
  async publishAsync(patch = {}) { Object.assign(this.state, patch); const state = await this.getStatusAsync(); this.emit('state', state); return state }
  requireInternational() { if (this.serverId !== 'international') throw new Error('游戏汉化仅适用于国际服客户端') }
  recordOperationSuccess(completedPhase, { skipValidation = false } = {}) {
    const safePhase = safeDiagnosticToken(completedPhase)
    this.publish({
      lastPhase: safePhase,
      lastErrorCode: null,
      lastErrorReasonCode: null,
      lastErrorType: null,
      lastErrorAt: null
    }, { skipValidation })
    if (this.diagnosticEvents?.record) {
      void Promise.resolve(this.diagnosticEvents.record({
        area: 'localization',
        operation: 'localization_sync',
        outcome: 'recovered',
        stageCode: mapLocalizationDiagnosticStage(safePhase)
      })).catch(() => { /* 诊断落盘失败不影响汉化主流程 */ })
    }
  }
  notifyVersionEvent(payload) {
    if (!this.onVersionEvent) return
    try {
      void Promise.resolve(this.onVersionEvent(payload)).catch(() => { /* 版本上报异常不影响汉化主流程 */ })
    } catch { /* 版本上报异常不影响汉化主流程 */ }
  }
  recordOperationFailure(fallbackPhase, error, { skipValidation = false } = {}) {
    const failedPhase = safeDiagnosticToken(error?.phase) || safeDiagnosticToken(this.state.phase) || safeDiagnosticToken(fallbackPhase) || 'unknown'
    const errorCode = safeDiagnosticToken(error?.code) || 'LOCALIZATION_FAILED'
    const reasonCode = safeDiagnosticToken(error?.reasonCode) || inferLocalizationReasonCode(errorCode)
    const errorType = safeDiagnosticToken(error?.errorType) || safeDiagnosticToken(error?.name) || 'Error'
    const timestamp = this.now().toISOString()
    this.publish({
      error: error.message,
      lastPhase: failedPhase,
      lastErrorCode: errorCode,
      lastErrorReasonCode: reasonCode,
      lastErrorType: errorType,
      lastErrorAt: timestamp
    }, { skipValidation })
    const summary = `[${failedPhase}] code=${errorCode} reasonCode=${reasonCode} errorType=${errorType}${error?.stderrSummary ? ` stderr=${error.stderrSummary}` : ''}`
    try {
      this.logger?.error?.('localization', summary, error)
    } catch { /* 日志写入失败不影响错误返回 */ }
    if (this.diagnosticEvents?.record) {
      void Promise.resolve(this.diagnosticEvents.record({
        area: 'localization',
        operation: 'localization_sync',
        outcome: 'failed',
        reasonCode: mapLocalizationDiagnosticReason(reasonCode, errorCode),
        stageCode: mapLocalizationDiagnosticStage(failedPhase),
        metadata: {
          errorCode: reasonCode || errorCode,
          ...(Number.isInteger(error?.exitCode) ? { exitCode: error.exitCode } : {})
        }
      })).catch(() => { /* 诊断落盘失败不影响错误返回 */ })
    }
    if (reasonCode === 'dat_schema_mismatch') {
      this.notifyVersionEvent({
        gameDirectory: this.state.gameDirectory,
        clientKind: this.state.clientKind,
        errorReasonCode: reasonCode,
        detectionSource: 'apply_scan'
      })
    }
  }
  async perform(phase, action) {
    this.requireInternational()
    if (this.state.closing) throw new Error('助手正在退出或重启，暂不接受新的汉化操作')
    if (this.state.busy) throw new Error('已有汉化操作正在执行，请等待完成')
    this.state.busy = true
    const pending = Promise.resolve().then(async () => {
      try {
        if (this.reconcilePending) {
          await this.reconcilePending.catch(() => { /* 等待只读核验结束再执行写事务 */ })
        }
        await this.publishAsync({ phase, progress: null, error: '' })
        await action()
        await this.refreshActiveValidationAsync()
        this.recordOperationSuccess(this.state.phase || phase, { skipValidation: true })
      } catch (error) {
        await this.refreshActiveValidationAsync().catch(() => {})
        this.recordOperationFailure(phase, error, { skipValidation: true })
        throw error
      }
      finally { await this.publishAsync({ busy: false, phase: '', targetMode: null }) }
      return this.getStatusAsync()
    })
    this.pending = pending
    try { return await pending }
    finally { if (this.pending === pending) this.pending = null }
  }
  async shutdown() {
    this.publish({ closing: true })
    // Finish native commit and signed-dictionary activation before closing its pipes.
    await this.reconcilePending?.catch(() => { /* 只读核验收尾 */ })
    await this.clientOverlayPending?.catch(() => { /* 客户端词典提取收尾 */ })
    await this.priceCheckFetchPending?.catch(() => { /* 只读查价词库拉取收尾 */ })
    await this.downloaderQueue?.catch(() => { /* 串行下载队列收尾 */ })
    await this.pending?.catch(() => { /* 等待前序任务收尾，原异常已由触发方处理 */ })
    await this.helper.waitForIdle?.()
  }
  progress = value => this.publish({ progress: value }, { skipValidation: true })
  saveSettings() {
    writeJsonAtomic(path.join(this.storageRoot, 'settings.json'), {
      gameDirectory: this.state.gameDirectory,
      clientKind: this.state.clientKind,
      gameDirectories: { ...this.gameDirectories },
      legacyGameDirectory: this.legacyGameDirectory,
      preferredMode: this.state.preferredMode,
      preferredModes: { ...this.preferredModes }
    })
  }
  async selectClient(input = {}) {
    this.requireInternational()
    if (this.state.closing) throw new Error('助手正在退出或重启，暂不接受新的汉化操作')
    if (this.state.busy) throw new Error('已有汉化操作正在执行，请等待完成')
    const clientKind = normalizeClientKind(input?.clientKind)
    if (!clientKind) throw new Error('请选择有效的国际服客户端版本（官网版或 Steam 版）')
    const seq = ++this.selectionSeq
    const hasExplicitDirectory = typeof input?.gameDirectory === 'string'
    let nextDirectory
    if (hasExplicitDirectory) {
      const trimmed = normalizeDirectory(input.gameDirectory)
      if (trimmed) {
        const detectedKind = this.inferClientKind(trimmed)
        if (detectedKind && detectedKind !== clientKind) {
          throw clientKindMismatchError(clientKind, detectedKind)
        }
        nextDirectory = path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed
        this.clearedClients.delete(clientKind)
      } else {
        nextDirectory = ''
        this.clearedClients.add(clientKind)
      }
      this.gameDirectories[clientKind] = nextDirectory
    } else {
      nextDirectory = this.gameDirectories[clientKind] || ''
      if (!nextDirectory && !this.clearedClients.has(clientKind)) {
        if (!this.discoveredOnce && !this.state.games.length) {
          try {
            const discovered = await this.discover()
            if (seq !== this.selectionSeq || this.state.busy || this.state.closing) return this.getStatus()
            this.state.games = Array.isArray(discovered) ? discovered : []
            this.discoveredOnce = true
          } catch { /* 自动探测失败不阻断版本切换，用户仍可手动选择目录 */ }
        }
        if (seq !== this.selectionSeq || this.state.busy || this.state.closing) return this.getStatus()
        const matching = this.matchingGamesForKind(clientKind)
        if (matching.length === 1) {
          nextDirectory = matching[0].gameDirectory
          this.gameDirectories[clientKind] = nextDirectory
        }
      }
    }
    if (seq !== this.selectionSeq || this.state.busy || this.state.closing) return this.getStatus()
    const cachedScan = nextDirectory ? (this.scanByDirectory.get(directoryCacheKey(nextDirectory)) || null) : null
    Object.assign(this.state, {
      clientKind,
      gameDirectory: nextDirectory,
      gameDirectories: { ...this.gameDirectories },
      preferredMode: this.preferredModes[clientKind] ?? null,
      scan: cachedScan,
      error: '',
      resourceWarning: '',
      lastResetResult: null,
      mode: null,
      mappingState: 'none',
      mappingWarning: ''
    })
    this._clearClientOverlayState()
    await this.refreshActiveValidationAsync()
    if (seq !== this.selectionSeq || this.state.busy || this.state.closing) return this.getStatus()
    await this.tryHydrateCachedClientOverlayAsync(nextDirectory)
    if (seq !== this.selectionSeq || this.state.busy || this.state.closing) return this.getStatus()
    this.saveSettings()
    if (clientKind) {
      try { this.onClientKindDetected?.(clientKind) } catch { /* ignore telemetry failure */ }
    }
    return this.publishAsync()
  }
  selectedGame(input = {}) {
    const requestedKind = normalizeClientKind(input?.clientKind) || this.state.clientKind
    const hasExplicitDirectory = typeof input?.gameDirectory === 'string'
    const directory = hasExplicitDirectory
      ? normalizeDirectory(input.gameDirectory)
      : (requestedKind ? this.gameDirectories[requestedKind] : this.state.gameDirectory)
    if (!directory) {
      throw clientKindRequiredError(requestedKind)
    }
    const game = this.inspect(directory)
    const actualKind = normalizeClientKind(game.clientKind)
      || (game.ggpkPath ? 'standalone' : (game.manifestPath || game.indexPath ? 'steam' : null))
    if (requestedKind && actualKind && actualKind !== requestedKind) {
      throw clientKindMismatchError(requestedKind, actualKind)
    }
    const resolvedKind = requestedKind || actualKind || 'steam'
    this.clearedClients.delete(resolvedKind)
    this.gameDirectories[resolvedKind] = game.gameDirectory
    this.state.clientKind = resolvedKind
    this.state.gameDirectory = game.gameDirectory
    this.state.gameDirectories = { ...this.gameDirectories }
    this.state.preferredMode = this.preferredModes[resolvedKind] ?? null
    this.saveSettings()
    if (resolvedKind) {
      try { this.onClientKindDetected?.(resolvedKind) } catch { /* ignore telemetry failure */ }
    }
    return { ...game, clientKind: resolvedKind }
  }
  helperInput(game, bundle = this.ready || this.active) {
    return {
      gameDirectory: game.gameDirectory, storageRoot: this.storageRoot, configPath: this.configPath,
      legacyGameDirectory: this.legacyGameDirectory,
      entries: bundle?.entries || [], manifest: bundle?.manifest || null
    }
  }
  clearActive({ keepSharedIfOtherActive = false } = {}) {
    this.active = null
    this.state.mode = null
    if (keepSharedIfOtherActive && this.hasOtherActiveSimplified()) return
    this.activeCandidate = null
    const file = path.join(this.storageRoot, 'active.json')
    if (fs.existsSync(file)) fs.unlinkSync(file)
  }
  reconcileApplied(scan) {
    if (scan?.clientKind && !this.state.clientKind) this.state.clientKind = scan.clientKind
    if (scan?.applied === false) {
      this.clearActive({ keepSharedIfOtherActive: true })
      Object.assign(this.state, {
        mappingState: 'none',
        mappingWarning: '',
        ...(scan.externalRevertDetected && scan.externalRevertMessage ? { resourceWarning: scan.externalRevertMessage } : {})
      })
      return
    }
    if (scan?.applied !== true) return
    this.state.mode = scan.mode || 'simplified'
    const revision = scan.resourceVersion
    const bundle = [this.active, this.activeCandidate, this.ready].find(value => value && value.manifest.releaseId === revision)
      || this.revisionCandidates.get(revision)
      || this.downloader.loadRevision?.(revision)
    if (!bundle) {
      this.clearActive({ keepSharedIfOtherActive: true })
      if (scan.mode === 'traditional') Object.assign(this.state, { mode: 'traditional', mappingState: 'none', mappingWarning: '' })
      else Object.assign(this.state, { mappingState: 'unavailable', mappingWarning: '已应用汉化与本地可验证词库不匹配，中文物品查价暂不可用；请重新切简体' })
      return
    }
    this.downloader.activate(bundle.envelope)
    this.revisionCandidates.set(bundle.manifest.releaseId, bundle)
    this.activeCandidate = bundle
    this.active = bundle
    Object.assign(this.state, { mappingState: 'active', mappingWarning: '' })
  }
  async reconcileAppliedAsync(scan) {
    if (scan?.clientKind && !this.state.clientKind) this.state.clientKind = scan.clientKind
    if (scan?.applied === false) {
      this.clearActive({ keepSharedIfOtherActive: true })
      Object.assign(this.state, {
        mappingState: 'none',
        mappingWarning: '',
        ...(scan.externalRevertDetected && scan.externalRevertMessage ? { resourceWarning: scan.externalRevertMessage } : {})
      })
      return
    }
    if (scan?.applied !== true) return
    this.state.mode = scan.mode || 'simplified'
    const revision = scan.resourceVersion
    let bundle = [this.active, this.activeCandidate, this.ready].find(value => value && value.manifest.releaseId === revision)
      || this.revisionCandidates.get(revision)
    if (!bundle) {
      bundle = typeof this.downloader.loadRevisionAsync === 'function'
        ? await this.downloader.loadRevisionAsync(revision)
        : this.downloader.loadRevision?.(revision)
    }
    if (!bundle) {
      this.clearActive({ keepSharedIfOtherActive: true })
      if (scan.mode === 'traditional') Object.assign(this.state, { mode: 'traditional', mappingState: 'none', mappingWarning: '' })
      else Object.assign(this.state, { mappingState: 'unavailable', mappingWarning: '已应用汉化与本地可验证词库不匹配，中文物品查价暂不可用；请重新切简体' })
      return
    }
    if (typeof this.downloader.activateAsync === 'function') {
      await this.downloader.activateAsync(bundle.envelope)
    } else {
      this.downloader.activate(bundle.envelope)
    }
    this.revisionCandidates.set(bundle.manifest.releaseId, bundle)
    this.activeCandidate = bundle
    this.active = bundle
    Object.assign(this.state, { mappingState: 'active', mappingWarning: '' })
  }
  async scanGame(input = {}, writable = false) {
    this.state.games = await this.discover()
    this.discoveredOnce = true
    const requestedKind = normalizeClientKind(input?.clientKind) || this.state.clientKind
    const hasExplicitDirectory = typeof input?.gameDirectory === 'string'
    let directory = hasExplicitDirectory
      ? normalizeDirectory(input.gameDirectory)
      : (requestedKind ? this.gameDirectories[requestedKind] : this.state.gameDirectory)
    if (!directory) {
      const candidates = requestedKind
        ? this.matchingGamesForKind(requestedKind, { allowUntaggedSteamFallback: true })
        : this.state.games
      if (candidates.length !== 1) {
        throw candidates.length
          ? clientKindAmbiguousError(requestedKind)
          : clientKindMissingError(requestedKind)
      }
      directory = candidates[0].gameDirectory
    }
    let game
    try {
      game = this.selectedGame({ ...input, clientKind: requestedKind, gameDirectory: directory })
    } catch (error) {
      const isStaleSteamManifest = (
        error?.reasonCode === 'steam_manifest_missing'
        && (!requestedKind || requestedKind === 'steam')
        && (
          !hasExplicitDirectory
          || (this.gameDirectories.steam && directoryCacheKey(directory) === directoryCacheKey(this.gameDirectories.steam))
        )
      )
      if (!isStaleSteamManifest) throw error
      const steamCandidates = this.matchingGamesForKind('steam', { allowUntaggedSteamFallback: true })
      const suggested = Array.isArray(error?.suggestedGameDirectories) ? error.suggestedGameDirectories : []
      const fallbackDir = steamCandidates.length === 1
        ? steamCandidates[0].gameDirectory
        : (steamCandidates.length === 0 && suggested.length === 1 ? suggested[0] : '')
      if (!fallbackDir || directoryCacheKey(fallbackDir) === directoryCacheKey(directory)) {
        throw error
      }
      game = this.selectedGame({ ...input, clientKind: 'steam', gameDirectory: fallbackDir })
    }
    if (writable) game = await this.assertWritable(game.gameDirectory)
    const scanPayload = {
      ...this.helperInput(game, null),
      ...(!writable && input?.diagnosticOnly === true ? { diagnosticOnly: true } : {})
    }
    const scan = await this.helper.run('scan', scanPayload, this.progress)
    this.rememberScan(game.gameDirectory, scan)
    await this.reconcileAppliedAsync(scan)
    const patch = { scan }
    if (this.state.lastResetResult && !writable) {
      const latestSignals = Array.isArray(scan?.thirdPartyPatchSignals) ? scan.thirdPartyPatchSignals : []
      patch.lastResetResult = {
        ...this.state.lastResetResult,
        configLanguage: typeof scan?.configLanguage === 'string' ? scan.configLanguage : this.state.lastResetResult.configLanguage,
        remainingThirdPartySignals: latestSignals
      }
    }
    await this.publishAsync(patch)
    this.notifyVersionEvent({
      gameDirectory: game.gameDirectory,
      clientKind: game.clientKind,
      scan,
      detectionSource: 'apply_scan'
    })
    return game
  }
  async scan(input = {}) {
    return this.perform('scan', () => this.scanGame(input))
  }
  async check() {
    return this.perform('check', async () => {
      const update = await this.enqueueDownloaderTask(() => this.downloader.check())
      const status = await this.publishAsync({ update })
      if (this.state.gameDirectory) {
        this.notifyVersionEvent({
          gameDirectory: this.state.gameDirectory,
          clientKind: this.state.clientKind,
          update,
          detectionSource: 'apply_scan'
        })
      }
      return status
    })
  }
  async download() {
    return this.perform('download', async () => {
      const result = await this.enqueueDownloaderTask(async () => {
        const downloaded = await this.downloader.download(this.progress)
        this.ready = typeof this.downloader.loadAsync === 'function'
          ? await this.downloader.loadAsync('ready.json')
          : this.downloader.load('ready.json')
        if (!this.ready) throw new Error('下载的翻译资源校验失败，未更改活动资源')
        return downloaded
      })
      return await this.publishAsync({ download: result, update: { ...(this.state.update || {}), downloadBytes: 0, missingObjects: 0 } })
    })
  }
  async apply(input = {}) {
    const requestedKind = normalizeClientKind(input?.clientKind) || this.state.clientKind
    const fallbackPreferredMode = requestedKind ? this.preferredModes[requestedKind] : this.state.preferredMode
    const mode = input?.mode === undefined ? fallbackPreferredMode || 'simplified' : input.mode
    if (!['simplified', 'traditional'].includes(mode)) throw new Error('请选择简体或繁体模式')
    return this.perform('scan', async () => {
      const cachedReleaseIds = [...new Set([this.ready, this.activeCandidate].filter(Boolean).map(value => value.manifest.releaseId))]
      this.publish({ targetMode: mode, resourceWarning: '' }, { skipValidation: true })
      let game = await this.scanGame(input, true)
      if (this.state.scan?.recoveryNeeded) {
        this.publish({ phase: 'restore', progress: null }, { skipValidation: true })
        const restored = await this.helper.run('restore', this.helperInput(game, null), this.progress)
        if (restored?.applied !== false || restored.recoveryNeeded) throw new Error('上次汉化尚未恢复完成，未检查或下载新资源；请点击恢复原版后重试')
        await this.reconcileAppliedAsync(restored)
        await this.publishAsync({ scan: restored })
      }
      // Clear any pre-apply scan notice (such as prior external restore) before checking/applying fresh resources.
      this.state.resourceWarning = ''
      const gameVersion = this.state.scan?.gameVersion
      let bundle = gameVersion && !['unknown', 'unverified'].includes(gameVersion) ? [this.ready, this.active].find(value => value && value.manifest.gameVersion === gameVersion) || null : null
      if (mode === 'simplified') {
        this.publish({ phase: 'check', progress: null }, { skipValidation: true })
        await this.enqueueDownloaderTask(async () => {
          try {
            const update = await this.downloader.check()
            const checkedEnvelope = this.downloader.lastCheckedEnvelope || null
            this.publish({ update }, { skipValidation: true })
            if (update.missingObjects > 0) this.publish({ phase: 'download', progress: null }, { skipValidation: true })
            // A fully cached release still needs signature/object checks and a ready.json commit.
            const download = await this.downloader.download(this.progress, checkedEnvelope ? { envelope: checkedEnvelope } : undefined)
            this.ready = typeof this.downloader.loadAsync === 'function'
              ? await this.downloader.loadAsync('ready.json')
              : this.downloader.load('ready.json')
            if (!this.ready || this.ready.manifest.releaseId !== update.releaseId) throw new Error('下载的翻译资源校验失败，未应用汉化')
            bundle = this.ready
            this.publish({ download, update: { ...update, downloadBytes: 0, missingObjects: 0 } }, { skipValidation: true })
          } catch (error) {
            if (error.code !== 'LOCALIZATION_RESOURCE_UNAVAILABLE') throw error
            // Reload signed data from disk; a remembered in-memory bundle is not proof that its cache is intact.
            const loadDiskBundle = async (file) => (
              typeof this.downloader.loadAsync === 'function'
                ? await this.downloader.loadAsync(file)
                : this.downloader.load(file)
            )
            bundle = (await loadDiskBundle('ready.json')) || (await loadDiskBundle())
            for (const releaseId of cachedReleaseIds) {
              if (bundle) break
              bundle = typeof this.downloader.loadRevisionAsync === 'function'
                ? await this.downloader.loadRevisionAsync(releaseId)
                : (this.downloader.loadRevision?.(releaseId) || null)
            }
            bundle ||= typeof this.downloader.loadCachedHistoryAsync === 'function'
              ? await this.downloader.loadCachedHistoryAsync()
              : (this.downloader.loadCachedHistory?.() || null)
            if (!bundle) throw error
            this.ready = bundle
            this.publish({ resourceWarning: `资源服务暂不可用，已复用本地 ${bundle.manifest.gameVersion} 词库；仅应用与当前游戏匹配的译文，未匹配内容保留繁体或英文。`, download: { releaseId: bundle.manifest.releaseId, downloadedBytes: 0, downloadedObjects: 0 }, update: null }, { skipValidation: true })
          }
        })
        if (!this.state.resourceWarning && gameVersion && !['unknown', 'unverified', bundle.manifest.gameVersion].includes(gameVersion)) {
          this.publish({ resourceWarning: `已复用 ${bundle.manifest.gameVersion} 词库；仅应用与当前游戏匹配的译文，未匹配内容保留繁体或英文。` }, { skipValidation: true })
        }
      }
      this.publish({ phase: 'apply', progress: null }, { skipValidation: true })
      // Steam or the game may have started while resources were downloading.
      game = await this.assertWritable(game.gameDirectory)
      const scan = await this.helper.run('apply', { ...this.helperInput(game, bundle), mode, ...(mode === 'traditional' ? { entries: [] } : {}) }, this.progress)
      if (scan?.applied !== true) throw new Error('汉化组件未确认应用完成，请重试切换游戏语言以确认状态')
      // The helper journal is authoritative after a crash between native commit and cache activation.
      if ((scan.mode || 'simplified') !== mode || (bundle && scan.resourceVersion !== bundle.manifest.releaseId)) {
        await this.reconcileAppliedAsync(scan)
        await this.publishAsync({ scan })
        throw new Error('游戏已应用的语言模式或资源版本与本次请求不一致，请重试切换游戏语言以确认状态')
      }
      this.rememberScan(game.gameDirectory, scan)
      await this.reconcileAppliedAsync(scan)
      this._clearClientOverlayState()
      const resolvedKind = normalizeClientKind(game.clientKind) || this.state.clientKind
      if (resolvedKind) this.preferredModes[resolvedKind] = mode
      this.state.preferredMode = mode
      this.saveSettings()
      this.notifyVersionEvent({
        gameDirectory: game.gameDirectory,
        clientKind: resolvedKind,
        scan,
        update: this.state.update,
        detectionSource: 'apply_scan'
      })
      try { this.featureUsage?.record?.({ featureId: 'game_localization' }) } catch { /* ignore telemetry failure */ }
      return await this.publishAsync({ scan })
    })
  }
  async restore(input = {}) {
    return this.perform('restore', async () => {
      const selected = this.selectedGame(input)
      const game = await this.assertWritable(selected.gameDirectory)
      const verifyBundle = game.clientKind === 'standalone' ? await this.standaloneVerificationCandidateAsync() : null
      const scan = await this.helper.run('restore', this.helperInput(game, verifyBundle), this.progress)
      if (scan?.restored !== true && scan?.applied !== false) throw new Error('汉化组件未确认原版恢复完成，请重试恢复原版以确认状态')
      this.rememberScan(game.gameDirectory, scan)
      this.clearActive({ keepSharedIfOtherActive: true })
      this._clearClientOverlayState()
      const resolvedKind = normalizeClientKind(selected.clientKind) || this.state.clientKind
      if (resolvedKind) this.preferredModes[resolvedKind] = null
      this.state.preferredMode = null
      this.saveSettings()
      Object.assign(this.state, { mappingState: 'none', mappingWarning: '', resourceWarning: '', lastResetResult: null })
      return await this.publishAsync({ scan })
    })
  }
  archiveSharedActiveFile() {
    const file = path.join(this.storageRoot, 'active.json')
    if (!fs.existsSync(file)) return false
    try {
      const archiveDir = path.join(this.storageRoot, 'reset-archive')
      fs.mkdirSync(archiveDir, { recursive: true })
      const stamp = this.now().toISOString().replace(/[:.]/g, '-')
      fs.copyFileSync(file, path.join(archiveDir, `${stamp}-active.json`))
    } catch { /* 归档失败不阻断清理 */ }
    fs.unlinkSync(file)
    return true
  }
  resolveDirectoryForOpen(input = {}) {
    const requestedKind = normalizeClientKind(input?.clientKind) || this.state.clientKind
    const hasExplicitDirectory = typeof input?.gameDirectory === 'string' && normalizeDirectory(input.gameDirectory).length > 0
    const directory = hasExplicitDirectory
      ? normalizeDirectory(input.gameDirectory)
      : (requestedKind ? this.gameDirectories[requestedKind] : this.state.gameDirectory)
    if (!directory) {
      throw clientKindRequiredError(requestedKind)
    }
    const resolved = path.resolve(directory)
    for (let current = resolved; ; current = path.dirname(current)) {
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
        throw new Error('游戏目录路径包含符号链接，已拒绝打开')
      }
      if (path.dirname(current) === current) break
    }
    const game = this.inspect(resolved)
    const actualKind = normalizeClientKind(game.clientKind)
      || (game.ggpkPath ? 'standalone' : (game.manifestPath || game.indexPath ? 'steam' : null))
    if (requestedKind && actualKind && actualKind !== requestedKind) {
      throw clientKindMismatchError(requestedKind, actualKind)
    }
    return { ...game, clientKind: actualKind || requestedKind || 'steam' }
  }
  async resetToEnglish(input = {}) {
    return this.perform('reset', async () => {
      const requestedKind = normalizeClientKind(input?.clientKind) || this.state.clientKind
      const hasExplicitDirectory = typeof input?.gameDirectory === 'string' && normalizeDirectory(input.gameDirectory).length > 0
      let directory = hasExplicitDirectory
        ? normalizeDirectory(input.gameDirectory)
        : (requestedKind ? this.gameDirectories[requestedKind] : this.state.gameDirectory)
      if (!directory) {
        this.state.games = await this.discover()
        this.discoveredOnce = true
        const candidates = requestedKind
          ? this.matchingGamesForKind(requestedKind, { allowUntaggedSteamFallback: true })
          : this.state.games
        if (candidates.length !== 1) {
          throw candidates.length
            ? clientKindAmbiguousError(requestedKind)
            : clientKindMissingError(requestedKind)
        }
        directory = candidates[0].gameDirectory
      }
      const selected = this.selectedGame({ ...input, clientKind: requestedKind, gameDirectory: directory })
      let game
      try {
        game = await this.assertWritable(selected.gameDirectory)
      } catch (error) {
        const message = String(error?.message || '')
        if (/退出流放之路|运行中|PackCheck/.test(message)) {
          throw Object.assign(
            new Error('请先完全关闭游戏（及官网更新器/PackCheck），否则游戏退出时会把旧语言写回配置文件'),
            { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'game_running', phase: 'reset', cause: error }
          )
        }
        throw error
      }
      const otherActiveBefore = await this.getOtherActiveClientInfoAsync()
      const verifyBundle = game.clientKind === 'standalone' ? await this.standaloneVerificationCandidateAsync() : null
      const result = await this.helper.run('reset-to-english', this.helperInput(game, verifyBundle), this.progress)
      if (result?.reset !== true) {
        throw new Error('汉化组件未确认重置完成，请重试以确认状态')
      }
      this.scanByDirectory.delete(directoryCacheKey(game.gameDirectory))
      this.reconcileAttempted.clear()
      this._clearClientOverlayState()
      this.active = null
      this.state.mode = null
      if (!this.hasOtherActiveSimplified()) {
        this.activeCandidate = null
        this.archiveSharedActiveFile()
      }
      const resolvedKind = normalizeClientKind(selected.clientKind) || this.state.clientKind
      if (resolvedKind) this.preferredModes[resolvedKind] = null
      this.state.preferredMode = null
      this.saveSettings()
      if (this.affixPatchService?.clearCacheForServer) {
        try {
          await this.affixPatchService.clearCacheForServer(this.serverId)
        } catch { /* 清理词缀补丁缓存失败不阻断汉化重置 */ }
      }
      const nextScan = result.scan && typeof result.scan === 'object'
        ? {
            ...result.scan,
            clientKind: result.scan.clientKind || resolvedKind || game.clientKind,
            configLanguage: typeof result.scan.configLanguage === 'string' ? result.scan.configLanguage : (result.configLanguage || 'en'),
            thirdPartyPatchSignals: Array.isArray(result.remainingThirdPartySignals)
              ? result.remainingThirdPartySignals
              : (Array.isArray(result.scan.thirdPartyPatchSignals) ? result.scan.thirdPartyPatchSignals : [])
          }
        : {
            clientKind: resolvedKind || game.clientKind,
            applied: false,
            configLanguage: result.configLanguage || 'en',
            thirdPartyPatchSignals: Array.isArray(result.remainingThirdPartySignals) ? result.remainingThirdPartySignals : []
          }
      this.rememberScan(game.gameDirectory, nextScan)
      const remainingThirdPartySignals = Array.isArray(result.remainingThirdPartySignals)
        ? result.remainingThirdPartySignals.filter(item => typeof item === 'string' && item.trim())
        : (Array.isArray(nextScan.thirdPartyPatchSignals) ? nextScan.thirdPartyPatchSignals : [])
      const lastResetResult = {
        reset: true,
        clientKind: resolvedKind || game.clientKind || 'steam',
        restoredManagedPatch: Boolean(result.restoredManagedPatch),
        previousConfigLanguage: typeof result.previousConfigLanguage === 'string' ? result.previousConfigLanguage : '',
        configLanguage: typeof result.configLanguage === 'string' ? result.configLanguage : 'en',
        collapsedDuplicateLanguageKeys: Boolean(result.collapsedDuplicateLanguageKeys),
        sharedConfigAffected: Boolean(result.sharedConfigAffected || otherActiveBefore.active),
        otherActiveClientKind: otherActiveBefore.clientKind,
        archivedLocalState: Boolean(result.archivedLocalState),
        remainingThirdPartySignals,
        completedAt: this.now().toISOString()
      }
      Object.assign(this.state, {
        mappingState: 'none',
        mappingWarning: '',
        resourceWarning: '',
        lastResetResult
      })
      return await this.publishAsync({ scan: nextScan, lastResetResult })
    })
  }
}
