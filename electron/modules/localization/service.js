import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { LocalizationDownloader, writeJsonAtomic } from './downloader.js'
import { LocalizationHelperClient } from './helperClient.js'
import { assertGameClientWritable, discoverGameClients, inspectGameClient } from './clientInstallation.js'
import { createInstalledLocalizationVerifier } from './installedState.js'

const SAFE_DIAGNOSTIC_TOKEN = /^[a-z0-9][a-z0-9._:-]{0,63}$/i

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
  if (phase === 'apply' || phase === 'restore') return 'persistence'
  return 'unknown'
}

export class LocalizationService extends EventEmitter {
  constructor({ storageRoot, executable, configPath, serverId = 'cn', downloader, helper, discover = discoverGameClients, inspect = inspectGameClient, assertWritable = assertGameClientWritable, verifyInstalled = createInstalledLocalizationVerifier(), diagnosticEvents = null, logger = null, now = () => new Date(), ...options } = {}) {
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
    this.diagnosticEvents = diagnosticEvents
    this.logger = logger
    this.now = now
    const startupObjects = new Map()
    this.activeCandidate = serverId === 'international' ? this.downloader.load('active.json', startupObjects) : null
    this.active = null
    this.ready = serverId === 'international' ? this.downloader.load('ready.json', startupObjects) : null
    this.pending = null
    this.state = { supported: serverId === 'international', busy: false, closing: false, phase: '', mode: null, preferredMode: null, targetMode: null, gameDirectory: '', clientKind: null, games: [], scan: null, update: null, progress: null, error: '', lastPhase: null, lastErrorCode: null, lastErrorReasonCode: null, lastErrorType: null, lastErrorAt: null, resourceWarning: '', mappingState: 'none', mappingWarning: '' }
    let settings = {}
    try { settings = JSON.parse(fs.readFileSync(path.join(storageRoot, 'settings.json'), 'utf8')) } catch { /* 首次使用不扫描、不联网 */ }
    this.state.gameDirectory = String(settings.gameDirectory || '')
    this.legacyGameDirectory = String(settings.legacyGameDirectory ?? this.state.gameDirectory)
    if (['simplified', 'traditional'].includes(settings.preferredMode)) this.state.preferredMode = settings.preferredMode
    else if (settings.preferredMode === undefined && serverId === 'international') {
      // Legacy transactions retain the user's choice even when their Steam build is no longer active.
      try {
        const previous = JSON.parse(fs.readFileSync(path.join(storageRoot, 'transaction-active.json'), 'utf8'))
        if (previous.version === 1 && (previous.mode === undefined || ['simplified', 'traditional'].includes(previous.mode))) this.state.preferredMode = previous.mode || 'simplified'
      } catch { /* 没有历史选择 */ }
    }
    this.refreshActiveValidation()
  }
  refreshActiveValidation() {
    if (this.serverId !== 'international') { this.active = null; return }
    const candidate = this.activeCandidate
    const verification = this.verifyInstalled({ storageRoot: this.storageRoot, gameDirectory: this.state.gameDirectory, releaseId: candidate?.manifest.releaseId, allowTraditional: true })
    if (!candidate && !this.state.mode && !verification.mode) return
    this.active = verification.ready && candidate && (!verification.resourceVersion || verification.resourceVersion === candidate.manifest.releaseId) ? candidate : null
    if (verification.clientKind) this.state.clientKind = verification.clientKind
    Object.assign(this.state, { mode: verification.ready ? verification.mode || this.state.mode || (candidate ? 'simplified' : null) : null,
      mappingState: verification.ready ? this.active ? 'active' : 'none' : 'unavailable', mappingWarning: verification.ready ? '' : verification.reason })
  }
  getActiveEntries() { this.refreshActiveValidation(); return this.active?.entries || [] }
  getActiveRevision() { this.refreshActiveValidation(); return this.active?.manifest.releaseId || '' }
  /**
   * 查价翻译可以复用上次已应用或已下载的已签名词库：即使当前“中文映射”被停用，
   * 游戏里仍可能保留旧的汉化文本。这里只把词库用于文本翻译，不会重新应用或修改游戏。
   */
  priceCheckFallbackBundle() {
    if (this.active?.entries?.length) return this.active
    if (this.activeCandidate?.entries?.length) return this.activeCandidate
    if (this.ready?.entries?.length) return this.ready
    if (this.priceCheckHistoryBundle === undefined) {
      this.priceCheckHistoryBundle = this.downloader?.loadCachedHistory?.() || null
    }
    return this.priceCheckHistoryBundle?.entries?.length ? this.priceCheckHistoryBundle : null
  }
  getPriceCheckEntries() {
    this.refreshActiveValidation()
    return this.priceCheckFallbackBundle()?.entries || []
  }
  getPriceCheckRevision() {
    this.refreshActiveValidation()
    return this.priceCheckFallbackBundle()?.manifest.releaseId || ''
  }
  getStatus() {
    this.refreshActiveValidation()
    return structuredClone({ ...this.state, serverId: this.serverId, helperAvailable: this.helper.available(), resourceVersion: this.getActiveRevision(), readyVersion: this.ready?.manifest.releaseId || '', sourceGameVersion: this.active?.manifest.gameVersion || this.ready?.manifest.gameVersion || '', entryCount: this.active?.entries.length || 0 })
  }
  publish(patch = {}) { Object.assign(this.state, patch); const state = this.getStatus(); this.emit('state', state); return state }
  requireInternational() { if (this.serverId !== 'international') throw new Error('游戏汉化仅适用于国际服客户端') }
  recordOperationSuccess(completedPhase) {
    const safePhase = safeDiagnosticToken(completedPhase)
    this.publish({
      lastPhase: safePhase,
      lastErrorCode: null,
      lastErrorReasonCode: null,
      lastErrorType: null,
      lastErrorAt: null
    })
    if (this.diagnosticEvents?.record) {
      void Promise.resolve(this.diagnosticEvents.record({
        area: 'localization',
        operation: 'localization_sync',
        outcome: 'recovered',
        stageCode: mapLocalizationDiagnosticStage(safePhase)
      })).catch(() => { /* 诊断落盘失败不影响汉化主流程 */ })
    }
  }
  recordOperationFailure(fallbackPhase, error) {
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
    })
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
  }
  async perform(phase, action) {
    this.requireInternational()
    if (this.state.closing) throw new Error('助手正在退出或重启，暂不接受新的汉化操作')
    if (this.state.busy) throw new Error('已有汉化操作正在执行，请等待完成')
    this.state.busy = true
    const pending = Promise.resolve().then(async () => {
      try {
        this.publish({ phase, progress: null, error: '' })
        await action()
        this.recordOperationSuccess(this.state.phase || phase)
      } catch (error) { this.recordOperationFailure(phase, error); throw error }
      finally { this.publish({ busy: false, phase: '', targetMode: null }) }
      return this.getStatus()
    })
    this.pending = pending
    try { return await pending }
    finally { if (this.pending === pending) this.pending = null }
  }
  async shutdown() {
    this.publish({ closing: true })
    // Finish native commit and signed-dictionary activation before closing its pipes.
    await this.pending?.catch(() => { /* 等待前序任务收尾，原异常已由触发方处理 */ })
    await this.helper.waitForIdle?.()
  }
  progress = value => this.publish({ progress: value })
  saveSettings() {
    writeJsonAtomic(path.join(this.storageRoot, 'settings.json'), { gameDirectory: this.state.gameDirectory,
      legacyGameDirectory: this.legacyGameDirectory, preferredMode: this.state.preferredMode })
  }
  selectedGame(input) {
    const directory = String(input?.gameDirectory || this.state.gameDirectory || '')
    const game = this.inspect(directory)
    this.state.gameDirectory = game.gameDirectory
    this.state.clientKind = game.clientKind || (game.ggpkPath ? 'standalone' : 'steam')
    this.saveSettings()
    return game
  }
  helperInput(game, bundle = this.ready || this.active) {
    return {
      gameDirectory: game.gameDirectory, storageRoot: this.storageRoot, configPath: this.configPath,
      legacyGameDirectory: this.legacyGameDirectory,
      entries: bundle?.entries || [], manifest: bundle?.manifest || null
    }
  }
  clearActive() {
    this.active = null
    this.activeCandidate = null
    this.state.mode = null
    const file = path.join(this.storageRoot, 'active.json')
    if (fs.existsSync(file)) fs.unlinkSync(file)
  }
  reconcileApplied(scan) {
    if (scan?.clientKind) this.state.clientKind = scan.clientKind
    if (scan?.applied === false) {
      this.clearActive()
      Object.assign(this.state, { mappingState: 'none', mappingWarning: '' })
      return
    }
    if (scan?.applied !== true) return
    this.state.mode = scan.mode || 'simplified'
    const revision = scan.resourceVersion
    const bundle = [this.activeCandidate, this.ready].find(value => value && value.manifest.releaseId === revision) || this.downloader.loadRevision?.(revision)
    if (!bundle) {
      this.clearActive()
      if (scan.mode === 'traditional') Object.assign(this.state, { mode: 'traditional', mappingState: 'none', mappingWarning: '' })
      else Object.assign(this.state, { mappingState: 'unavailable', mappingWarning: '已应用汉化与本地可验证词库不匹配，中文物品查价暂不可用；请重新切简体' })
      return
    }
    this.downloader.activate(bundle.envelope)
    this.activeCandidate = bundle
    this.active = bundle
    Object.assign(this.state, { mappingState: 'active', mappingWarning: '' })
  }
  async scanGame(input, writable = false) {
    this.state.games = await this.discover()
    const directory = typeof input.gameDirectory === 'string' ? input.gameDirectory : this.state.gameDirectory
    if (!directory) {
      if (this.state.games.length !== 1) throw new Error(this.state.games.length ? '检测到多个国际服游戏目录，请先选择要汉化的目录' : '未检测到国际服游戏，请先选择游戏安装目录')
      input = { ...input, gameDirectory: this.state.games[0].gameDirectory }
    } else input = { ...input, gameDirectory: directory }
    let game = this.selectedGame(input)
    if (writable) game = await this.assertWritable(game.gameDirectory)
    const scan = await this.helper.run('scan', this.helperInput(game, null), this.progress)
    this.reconcileApplied(scan)
    this.publish({ scan })
    return game
  }
  async scan(input = {}) {
    return this.perform('scan', () => this.scanGame(input))
  }
  async check() {
    return this.perform('check', async () => this.publish({ update: await this.downloader.check() }))
  }
  async download() {
    return this.perform('download', async () => {
      const result = await this.downloader.download(this.progress)
      this.ready = this.downloader.load('ready.json')
      if (!this.ready) throw new Error('下载的翻译资源校验失败，未更改活动资源')
      return this.publish({ download: result, update: { ...(this.state.update || {}), downloadBytes: 0, missingObjects: 0 } })
    })
  }
  async apply(input = {}) {
    const mode = input?.mode === undefined ? this.state.preferredMode || 'simplified' : input.mode
    if (!['simplified', 'traditional'].includes(mode)) throw new Error('请选择简体或繁体模式')
    return this.perform('scan', async () => {
      const cachedReleaseIds = [...new Set([this.ready, this.activeCandidate].filter(Boolean).map(value => value.manifest.releaseId))]
      this.publish({ targetMode: mode, resourceWarning: '' })
      let game = await this.scanGame(input, true)
      if (this.state.scan?.recoveryNeeded) {
        this.publish({ phase: 'restore', progress: null })
        const restored = await this.helper.run('restore', this.helperInput(game, null), this.progress)
        if (restored?.applied !== false || restored.recoveryNeeded) throw new Error('上次汉化尚未恢复完成，未检查或下载新资源；请点击恢复原版后重试')
        this.reconcileApplied(restored)
        this.publish({ scan: restored })
      }
      const gameVersion = this.state.scan?.gameVersion
      let bundle = gameVersion && !['unknown', 'unverified'].includes(gameVersion) ? [this.ready, this.active].find(value => value && value.manifest.gameVersion === gameVersion) || null : null
      if (mode === 'simplified') {
        this.publish({ phase: 'check', progress: null })
        try {
          const update = await this.downloader.check()
          this.publish({ update })
          if (update.missingObjects > 0) this.publish({ phase: 'download', progress: null })
          // A fully cached release still needs signature/object checks and a ready.json commit.
          const download = await this.downloader.download(this.progress)
          this.ready = this.downloader.load('ready.json')
          if (!this.ready || this.ready.manifest.releaseId !== update.releaseId) throw new Error('下载的翻译资源校验失败，未应用汉化')
          bundle = this.ready
          this.publish({ download, update: { ...update, downloadBytes: 0, missingObjects: 0 } })
        } catch (error) {
          if (error.code !== 'LOCALIZATION_RESOURCE_UNAVAILABLE') throw error
          // Reload signed data from disk; a remembered in-memory bundle is not proof that its cache is intact.
          bundle = this.downloader.load('ready.json') || this.downloader.load()
          for (const releaseId of cachedReleaseIds) {
            if (bundle) break
            bundle = this.downloader.loadRevision?.(releaseId)
          }
          bundle ||= this.downloader.loadCachedHistory?.()
          if (!bundle) throw error
          this.ready = bundle
          this.publish({ resourceWarning: `资源服务暂不可用，已复用本地 ${bundle.manifest.gameVersion} 词库；仅应用与当前游戏匹配的译文，未匹配内容保留繁体或英文。`, download: { releaseId: bundle.manifest.releaseId, downloadedBytes: 0, downloadedObjects: 0 }, update: null })
        }
        if (!this.state.resourceWarning && gameVersion && !['unknown', 'unverified', bundle.manifest.gameVersion].includes(gameVersion)) {
          this.publish({ resourceWarning: `已复用 ${bundle.manifest.gameVersion} 词库；仅应用与当前游戏匹配的译文，未匹配内容保留繁体或英文。` })
        }
      }
      this.publish({ phase: 'apply', progress: null })
      // Steam or the game may have started while resources were downloading.
      game = await this.assertWritable(game.gameDirectory)
      const scan = await this.helper.run('apply', { ...this.helperInput(game, bundle), mode, ...(mode === 'traditional' ? { entries: [] } : {}) }, this.progress)
      if (scan?.applied !== true) throw new Error('汉化组件未确认应用完成，请重试切换游戏语言以确认状态')
      // The helper journal is authoritative after a crash between native commit and cache activation.
      if ((scan.mode || 'simplified') !== mode || (bundle && scan.resourceVersion !== bundle.manifest.releaseId)) {
        this.reconcileApplied(scan)
        this.publish({ scan })
        throw new Error('游戏已应用的语言模式或资源版本与本次请求不一致，请重试切换游戏语言以确认状态')
      }
      this.reconcileApplied(scan)
      this.state.preferredMode = mode
      this.saveSettings()
      return this.publish({ scan })
    })
  }
  async restore(input = {}) {
    return this.perform('restore', async () => {
      const game = await this.assertWritable(this.selectedGame(input).gameDirectory)
      const scan = await this.helper.run('restore', this.helperInput(game, null), this.progress)
      if (scan?.restored !== true && scan?.applied !== false) throw new Error('汉化组件未确认原版恢复完成，请重试恢复原版以确认状态')
      this.clearActive()
      this.state.preferredMode = null
      this.saveSettings()
      Object.assign(this.state, { mappingState: 'none', mappingWarning: '', resourceWarning: '' })
      return this.publish({ scan })
    })
  }
}
