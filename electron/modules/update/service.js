import { EventEmitter } from 'node:events'
import { runStrictCleanup } from '../lifecycle/strictCleanup.js'

export const UPDATE_MODE_MANUAL = 'manual'
export const UPDATE_MODE_AUTOMATIC = 'automatic'
export const UPDATE_MODES = new Set([UPDATE_MODE_MANUAL, UPDATE_MODE_AUTOMATIC])
export const UPDATE_SOURCE_CNB = 'cnb'
export const UPDATE_SOURCE_GITHUB = 'github'
export const UPDATE_SOURCES = new Set([UPDATE_SOURCE_CNB, UPDATE_SOURCE_GITHUB])

const UPDATE_SOURCE_URLS = {
  [UPDATE_SOURCE_CNB]: 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download',
  [UPDATE_SOURCE_GITHUB]: 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'
}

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

function versionParts(version) {
  const match = String(version || '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!match) return null
  return { numbers: match.slice(1, 4).map(Number), prerelease: match[4] || '' }
}

export function isStableNewerVersion(candidate, current) {
  const next = versionParts(candidate)
  const installed = versionParts(current)
  if (!next || !installed || next.prerelease) return false
  for (let index = 0; index < 3; index += 1) {
    if (next.numbers[index] !== installed.numbers[index]) {
      return next.numbers[index] > installed.numbers[index]
    }
  }
  return false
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

export function sanitizeUpdateError(error) {
  let message = String(error?.message || error || '更新操作失败')
  message = message
    .replace(/https?:\/\/[^\s?#]+(?:\?[^\s#]*)?/gi, '[update-source]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\r\n"']+/g, '[local-path]')
    .replace(/\b(token|authorization|bearer|password)=?\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  return message.slice(0, 240) || '更新操作失败'
}

function updateInfo(info = {}) {
  return {
    availableVersion: String(info.version || ''),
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
    this.activeCheckContext = null
    this.lastCheckedAt = 0
    this.installing = false
    this.downloadReady = false
    this.disposed = false
    this.windowDetacher = null
    this.powerMonitorDetacher = null
    this.state = {
      mode: UPDATE_MODE_MANUAL,
      source: UPDATE_SOURCE_CNB,
      currentVersion: String(currentVersion || ''),
      status: 'idle',
      availableVersion: '',
      releaseName: '',
      releaseDate: '',
      releaseNotes: '',
      progress: null,
      error: '',
      supported: Boolean(isPackaged),
      installedUpdate: installedUpdate || null
    }

    // 铁律：运行期与启动自动检查仅提示新版本，绝不后台自动下载或退出自动安装。
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.allowDowngrade = false
    this.updater.allowPrerelease = false
    this.bindUpdaterEvents()
  }

  bindUpdaterEvents() {
    this.listeners = {
      checking: () => {
        if (this.activeCheckContext?.automatic) return
        this.patch({ status: 'checking', error: '' })
      },
      available: info => {
        if (!isStableNewerVersion(info?.version, this.state.currentVersion)) {
          this.operation = null
          this.patch({ status: 'not-available', ...EMPTY_UPDATE_INFO, progress: null, error: '' })
          return
        }
        // 只更新为可用状态，绝不自动进入下载流程。
        this.operation = null
        this.patch({ status: 'available', ...updateInfo(info), progress: null, error: '' })
      },
      notAvailable: () => {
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
        const downloadedInfo = updateInfo(info)
        this.patch({
          status: 'downloaded',
          availableVersion: downloadedInfo.availableVersion || this.state.availableVersion,
          releaseName: downloadedInfo.releaseName || this.state.releaseName,
          releaseDate: downloadedInfo.releaseDate || this.state.releaseDate,
          releaseNotes: downloadedInfo.releaseNotes || this.state.releaseNotes,
          progress: { ...(this.state.progress || {}), percent: 100 },
          error: ''
        })
      },
      error: error => {
        const failedOperation = this.operation
        const silentBackgroundCheck = failedOperation === 'check' && Boolean(this.activeCheckContext?.automatic)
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

  configure(input = {}) {
    const mode = normalizedMode(input.mode)
    const source = normalizedSource(input.source)
    if (source !== this.state.source && (this.operation || this.installing)) {
      throw new Error('更新操作进行中，无法切换下载源')
    }
    if (source !== this.state.source) {
      this.updater.setFeedURL({ provider: 'generic', url: UPDATE_SOURCE_URLS[source] })
      this.downloadReady = false
      this.lastCheckedAt = 0
      this.updater.downloadedUpdateHelper?.clear()?.catch?.(() => {})
      this.state = {
        ...this.state,
        source,
        status: 'idle',
        ...EMPTY_UPDATE_INFO,
        progress: null,
        error: ''
      }
    }
    this.configured = true
    this.state.mode = mode
    // 始终保持关闭自动下载，仅由用户主动确认后下载。
    this.updater.autoDownload = false
    this.clearSchedule()
    if (this.state.supported && !this.disposed) this.schedulePeriodicChecks()
    return this.patch({ mode, source })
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
      try {
        await this.updater.checkForUpdates()
        this.lastCheckedAt = Number(this.now()) || this.lastCheckedAt
        return { success: true, state: this.snapshot() }
      } catch (error) {
        this.lastCheckedAt = Number(this.now()) || this.lastCheckedAt
        this.operation = null
        if (automatic) {
          return { success: false, silent: true, error: sanitizeUpdateError(error), state: this.snapshot() }
        }
        return { success: false, state: this.patch({ status: 'error', error: sanitizeUpdateError(error) }) }
      } finally {
        if (hadOwnHeaders) this.updater.requestHeaders = previousHeaders
        else delete this.updater.requestHeaders
        if (this.operation === 'check') this.operation = null
        this.activeCheckContext = null
        this.inFlightCheckPromise = null
      }
    })()

    this.inFlightCheckPromise = runCheck
    return runCheck
  }

  async download() {
    if (!this.state.supported) return { success: false, state: this.snapshot() }
    if (this.operation || this.installing) return { success: false, busy: true, state: this.snapshot() }
    if (this.state.status !== 'available') return { success: false, state: this.snapshot() }
    this.operation = 'download'
    this.patch({ status: 'downloading', error: '', progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } })
    try {
      await this.updater.downloadUpdate()
      return { success: true, state: this.snapshot() }
    } catch (error) {
      this.operation = null
      return { success: false, state: this.patch({ status: 'available', error: sanitizeUpdateError(error) }) }
    }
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
