import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { probeGameProcesses } from '../localization/steam.js'
import { inspectGameClient } from '../localization/clientInstallation.js'
import { writeJsonAtomicAsync } from '../localization/downloader.js'
import { validateMarketCatalogSource, validateMarketStructureProfile } from '../../../shared/marketCompatibilityProfile.js'

const unavailable = message => Object.assign(new Error(message), { code: 'MARKET_UNAVAILABLE' })
const preconditionError = (code, message) => Object.assign(new Error(message), { code })
const REQUIRED_RUNTIME_FILES = ['MarketLocalizationHook.dll', 'market-dependencies.json', 'market-compatibility.json']
const require = createRequire(import.meta.url)

export const DEFAULT_ACTIVE_POLL_MS = 1000
export const DEFAULT_IDLE_POLL_MIN_MS = 5000
export const DEFAULT_IDLE_POLL_MAX_MS = 10000
export const DEFAULT_EVENT_TRIGGER_MIN_INTERVAL_MS = 1000

function isTargetPoe1ProcessName(processName) {
  const folded = String(processName || '').trim().toLowerCase()
  if (!folded) return true
  if (!folded.startsWith('pathofexile')) return false
  if (folded.startsWith('pathofexile2') || folded.includes('pathofexile_2')) return false
  return true
}

function formatPidSignature(processes) {
  if (!Array.isArray(processes) || processes.length === 0) return ''
  return [...processes].sort((a, b) => a - b).join(',')
}

function loadOriginalFsPromises() {
  try {
    return require('original-fs')?.promises || null
  } catch {
    return null
  }
}

const originalFsp = loadOriginalFsPromises()

export function splitAsarArchivePath(file) {
  if (typeof file !== 'string' || !file) return null
  const match = /^((?:.*?[/\\])?[^/\\]+\.asar)[/\\]+(.+)$/i.exec(file)
  if (!match) return null
  const archivePath = match[1]
  const innerPath = match[2].replace(/\\/g, '/').replace(/^\/+/, '')
  if (!innerPath) return null
  return { archivePath, innerPath }
}

async function hashFileAsync(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

export async function fileIdentityAsync(file, { statFn = fsp.stat, archiveStatFn = null } = {}) {
  const stat = await statFn(file, { bigint: true })
  if (!stat.isFile()) throw unavailable('市集组件或词库不是有效文件')
  const asar = splitAsarArchivePath(file)
  if (asar) {
    // Electron's ASAR fs shim assigns an auto-incrementing virtual inode (and undefined mtimeNs/ctimeNs)
    // on every stat call to both archive entries and the archive path itself. Bind ASAR-resident files to
    // the real host archive file via original-fs while still verifying the entry exists and keeps its size.
    const resolveArchiveStat = archiveStatFn || (statFn !== fsp.stat ? statFn : (originalFsp?.stat || fsp.stat))
    const archiveStat = await resolveArchiveStat(asar.archivePath, { bigint: true })
    if (archiveStat.isFile()) {
      return `${archiveStat.dev}:${archiveStat.ino}:${archiveStat.size}:${archiveStat.mtimeNs}:${archiveStat.ctimeNs}::${asar.innerPath}:${stat.size}`
    }
    if (stat.mtimeNs === undefined || stat.ctimeNs === undefined) {
      throw unavailable('市集组件或词库不是有效文件')
    }
  }
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
}

async function pathExistsAsync(target) {
  try {
    await fsp.access(target)
    return true
  } catch {
    return false
  }
}

// The market host keeps stdin open for the whole game session. Resource-file
// transactions continue using the separate one-request LocalizationHelperClient.
export class MarketHostClient {
  constructor({ executable, spawnImpl = spawn, timeoutMs = 20000 } = {}) {
    Object.assign(this, { executable, spawnImpl, timeoutMs })
    this.child = null
    this.pending = null
    this.queue = Promise.resolve()
    this.failure = null
    this.closing = false
    this.closed = null
  }
  request(operation, input = {}) {
    const task = this.queue.catch(() => {}).then(() => this.perform(operation, input))
    this.queue = task
    return task
  }
  start() {
    if (this.child) return
    const child = this.spawnImpl(this.executable, ['--market-host'], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.closed = new Promise(resolve => child.once('close', resolve))
    let buffer = ''
    const fail = error => {
      this.failure ||= error
      const pending = this.pending
      this.pending = null
      pending?.reject(this.failure)
      child.kill()
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) return fail(unavailable('市集组件响应过大，已停止本次会话'))
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        try {
          const message = JSON.parse(line)
          if (message.marketProtocolVersion !== 1 || message.type !== 'result' || typeof message.success !== 'boolean'
            || !message.data || typeof message.data !== 'object' || !this.pending) throw unavailable('市集组件协议不兼容，已停止本次会话')
          const pending = this.pending
          this.pending = null
          if (message.success) pending.resolve(message.data)
          else pending.reject(Object.assign(unavailable(message.error?.message || '市集组件操作失败'), {
            code: message.error?.code || 'MARKET_UNAVAILABLE',
            ...(message.error?.reasonCode ? { reasonCode: message.error.reasonCode } : {})
          }))
        } catch (error) { fail(error); return }
      }
    })
    child.stderr.resume()
    child.stdin.on('error', () => fail(unavailable('市集组件输入通道中断，已停止本次会话')))
    child.on('error', () => fail(unavailable('无法启动市集翻译组件')))
    child.on('close', () => {
      this.failure ||= unavailable(buffer.trim() ? '市集组件响应不完整' : '市集翻译组件已退出')
      const pending = this.pending
      this.pending = null
      pending?.reject(this.failure)
    })
  }
  perform(operation, input) {
    if (this.failure) return Promise.reject(this.failure)
    if (this.closing && operation !== 'disable') return Promise.reject(unavailable('市集翻译正在停止'))
    return new Promise((resolve, reject) => {
      let timer
      const finish = callback => value => { clearTimeout(timer); callback(value) }
      try {
        this.start()
        this.pending = { resolve: finish(resolve), reject: finish(reject) }
        timer = setTimeout(() => {
          this.failure = unavailable('市集组件连接或操作超时，已停止本次会话')
          const pending = this.pending
          this.pending = null
          pending?.reject(this.failure)
          this.child?.kill()
        }, this.timeoutMs)
        timer.unref?.()
        this.child.stdin.write(`${JSON.stringify({ ...input, marketProtocolVersion: 1, operation })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending = null
        this.failure = unavailable('无法与市集翻译组件通信')
        this.child?.kill()
        reject(this.failure)
      }
    })
  }
  close() {
    if (this.closeTask) return this.closeTask
    this.closing = true
    this.closeTask = (async () => {
      if (!this.child) return
      if (!this.failure) { try { await this.request('disable') } catch { /* Pipe closure also restores passthrough. */ } }
      this.child.stdin.end()
      let timer
      await Promise.race([this.closed, new Promise(resolve => {
        timer = setTimeout(() => { this.child.kill(); resolve() }, 3000)
        timer.unref?.()
      })]).finally(() => clearTimeout(timer))
    })()
    return this.closeTask
  }
}

export class MarketLocalizationService extends EventEmitter {
  constructor({ executable, catalogPath, sourceProfilePath = null, storageRoot, localization, serverId = 'cn', platform = process.platform,
    processProbe = null, probeClient = null, subscribeGameEvents = null, hostFactory = () => new MarketHostClient({ executable }),
    statFn = fsp.stat, archiveStatFn = null, featureUsage = null, onVersionCheck = null,
    versionCheckCooldownMs = 60_000, now = () => Date.now(),
    setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout,
    pollMs = DEFAULT_ACTIVE_POLL_MS,
    idlePollMinMs = DEFAULT_IDLE_POLL_MIN_MS,
    idlePollMaxMs = DEFAULT_IDLE_POLL_MAX_MS,
    eventTriggerMinIntervalMs = DEFAULT_EVENT_TRIGGER_MIN_INTERVAL_MS } = {}) {
    super()
    Object.assign(this, { executable, catalogPath, sourceProfilePath, storageRoot, localization, serverId, platform, hostFactory, statFn, archiveStatFn, featureUsage, setTimeoutFn, clearTimeoutFn })
    this.probeClient = probeClient || null
    this.customProcessProbe = typeof processProbe === 'function' ? processProbe : null
    this.processProbe = () => (
      this.customProcessProbe
        ? this.customProcessProbe()
        : probeGameProcesses({ platform: this.platform, probeClient: this.probeClient })
    )
    this.subscribeGameEvents = typeof subscribeGameEvents === 'function' ? subscribeGameEvents : null
    this.unsubscribeGameEvents = null
    const parsedPollMs = Number(pollMs)
    this.pollMs = Number.isFinite(parsedPollMs) && parsedPollMs > 0 ? parsedPollMs : DEFAULT_ACTIVE_POLL_MS
    const parsedIdleMin = Number(idlePollMinMs)
    this.idlePollMinMs = Number.isFinite(parsedIdleMin) && parsedIdleMin > 0
      ? parsedIdleMin
      : Math.max(this.pollMs, DEFAULT_IDLE_POLL_MIN_MS)
    const parsedIdleMax = Number(idlePollMaxMs)
    this.idlePollMaxMs = Number.isFinite(parsedIdleMax) && parsedIdleMax >= this.idlePollMinMs
      ? parsedIdleMax
      : Math.max(this.idlePollMinMs, DEFAULT_IDLE_POLL_MAX_MS)
    const parsedEventInterval = Number(eventTriggerMinIntervalMs)
    this.eventTriggerMinIntervalMs = Number.isFinite(parsedEventInterval) && parsedEventInterval >= 0
      ? parsedEventInterval
      : DEFAULT_EVENT_TRIGGER_MIN_INTERVAL_MS
    this.onVersionCheck = typeof onVersionCheck === 'function' ? onVersionCheck : null
    this.versionCheckCooldownMs = Math.max(0, Number(versionCheckCooldownMs) || 0)
    this.now = typeof now === 'function' ? now : () => Date.now()
    this.lastVersionCheckSignature = ''
    this.lastVersionCheckAt = 0
    this.settingsPath = path.join(storageRoot, 'market-settings.json')
    this.state = { state: 'disabled', autoEnabled: false, enabled: false, busy: false, closing: false, mode: null, pid: null, reason: '', restartRequired: false }
    this.helperAvailable = null
    this.blockedPids = new Set()
    this.resumePids = new Set()
    this.recordedActivePids = new Set()
    this.generation = 0
    this.host = null
    this.timer = null
    this.timerDueAt = 0
    this.timerGeneration = 0
    this.pollTask = null
    this.stopping = null
    this.enabling = null
    this.initializing = null
    this.idlePollStreak = 0
    this.lastProbeAt = 0
    this.lastObservedPidSignature = ''
    this.pendingActivityTrigger = false
  }
  setProbeClient(probeClient) {
    this.probeClient = probeClient || null
  }
  setGameEventSubscriber(subscribeGameEvents) {
    this.disposeEventSubscription()
    this.subscribeGameEvents = typeof subscribeGameEvents === 'function' ? subscribeGameEvents : null
    if (this.state.autoEnabled && !this.state.closing && !this.stopping) {
      this.ensureEventSubscription()
    }
  }
  ensureEventSubscription() {
    if (this.unsubscribeGameEvents || !this.subscribeGameEvents) return
    if (!this.state.autoEnabled || this.state.closing || this.stopping) return
    try {
      const unsubscribe = this.subscribeGameEvents(event => this.notifyGameActivity(event))
      if (typeof unsubscribe === 'function') {
        this.unsubscribeGameEvents = unsubscribe
      }
    } catch { /* 事件订阅失败不影响温和退避兜底轮询 */ }
  }
  disposeEventSubscription() {
    const unsubscribe = this.unsubscribeGameEvents
    this.unsubscribeGameEvents = null
    if (typeof unsubscribe === 'function') {
      try { unsubscribe() } catch { /* 忽略清理期回调异常 */ }
    }
  }
  clearScheduledTimer() {
    if (this.timer) {
      this.clearTimeoutFn(this.timer)
      this.timer = null
    }
    this.timerDueAt = 0
    this.timerGeneration = 0
  }
  notifyGameActivity(event = {}) {
    if (!this.state.autoEnabled || this.state.closing || this.stopping || this.enabling || this.host) return false
    if (event?.game === false) return false
    if (!isTargetPoe1ProcessName(event?.processName)) return false
    const rawPid = Number(event?.pid)
    const pid = Number.isSafeInteger(rawPid) && rawPid > 0 ? rawPid : 0
    if (pid > 0 && this.blockedPids.has(pid) && !this.resumePids.has(pid)) return false
    this.idlePollStreak = 0
    if (this.pollTask) {
      this.pendingActivityTrigger = true
      return true
    }
    const elapsed = this.lastProbeAt > 0
      ? Math.max(0, this.now() - this.lastProbeAt)
      : this.eventTriggerMinIntervalMs
    const delayMs = Math.max(0, this.eventTriggerMinIntervalMs - elapsed)
    this.schedule(this.generation, { delayMs, forceReschedule: true })
    return true
  }
  requireInternational() {
    if (this.serverId !== 'international' || this.platform !== 'win32') {
      throw preconditionError('SERVER_FEATURE_UNAVAILABLE', '市集翻译仅支持 Windows Steam 国际服')
    }
  }
  async checkHelperAvailable() {
    if (!this.executable || !this.catalogPath) {
      this.helperAvailable = false
      return false
    }
    const root = path.dirname(this.executable)
    const checks = [
      this.executable,
      this.catalogPath,
      ...REQUIRED_RUNTIME_FILES.map(name => path.join(root, name))
    ]
    const results = await Promise.all(checks.map(pathExistsAsync))
    this.helperAvailable = results.every(Boolean)
    return this.helperAvailable
  }
  getStatus() {
    return structuredClone({
      ...this.state,
      supported: this.serverId === 'international' && this.platform === 'win32',
      helperAvailable: this.helperAvailable === true
    })
  }
  publish(patch) {
    Object.assign(this.state, patch)
    const state = this.getStatus()
    this.emit('state', state)
    return state
  }
  managedState() {
    const state = this.localization.getStatus()
    if (state.busy || state.closing) throw preconditionError('BUSY', '游戏汉化操作正在进行，请完成后再启用市集翻译')
    let clientKind = state.clientKind || state.scan?.clientKind || null
    if (!clientKind && state.gameDirectory && path.isAbsolute(state.gameDirectory)) {
      try { clientKind = inspectGameClient(state.gameDirectory).clientKind } catch { /* fall through */ }
    }
    if (clientKind === 'standalone') throw preconditionError('CONFIGURATION_REQUIRED', '官网独立客户端暂不支持市集翻译，仅支持 Steam 版国际服')
    if (!['simplified', 'traditional'].includes(state.mode) || state.mappingState === 'unavailable'
      || !state.gameDirectory || !path.isAbsolute(state.gameDirectory)) {
      throw preconditionError('CONFIGURATION_REQUIRED', '请先完成简体或繁体游戏汉化，再启用市集翻译')
    }
    return { gameDirectory: state.gameDirectory, mode: state.mode, resourceVersion: state.resourceVersion || '' }
  }
  async fileIdentities() {
    const root = path.dirname(this.executable)
    const files = [this.catalogPath, ...REQUIRED_RUNTIME_FILES.map(name => path.join(root, name))]
    if (this.sourceProfilePath && await pathExistsAsync(this.sourceProfilePath)) files.push(this.sourceProfilePath)
    const statOptions = { statFn: this.statFn, archiveStatFn: this.archiveStatFn }
    return (await Promise.all(files.map(file => fileIdentityAsync(file, statOptions)))).join('|')
  }
  async verifyRuntime() {
    let profile
    let profileHash
    try {
      const root = path.dirname(this.executable)
      const metadataPath = path.join(root, 'market-dependencies.json')
      const profilePath = path.join(root, 'market-compatibility.json')
      const [metadataStat, profileStat] = await Promise.all([fsp.stat(metadataPath), fsp.stat(profilePath)])
      if (metadataStat.size > 65536 || profileStat.size > 256 * 1024) throw new Error('size')
      const [metadataRaw, profileRaw] = await Promise.all([
        fsp.readFile(metadataPath, 'utf8'),
        fsp.readFile(profilePath, 'utf8')
      ])
      const metadata = JSON.parse(metadataRaw)
      profile = JSON.parse(profileRaw)
      if (metadata.protocolVersion !== 1 || !/^[a-f0-9]{64}$/.test(metadata.dllSha256 || '') || !/^[a-f0-9]{64}$/.test(metadata.profileSha256 || '')) {
        throw new Error('identity')
      }
      const [dllHash, currentProfileHash] = await Promise.all([
        hashFileAsync(path.join(root, 'MarketLocalizationHook.dll')),
        hashFileAsync(profilePath)
      ])
      profileHash = currentProfileHash
      if (dllHash !== metadata.dllSha256 || profileHash !== metadata.profileSha256) throw new Error('identity')
      validateMarketStructureProfile(profile)
    } catch { throw unavailable('市集组件或兼容资料校验失败，请重新构建或安装完整桌面版') }

    if (this.sourceProfilePath && await pathExistsAsync(this.sourceProfilePath)) {
      let sourceHash
      let sourceProfile
      try {
        const sourceStat = await fsp.stat(this.sourceProfilePath)
        if (sourceStat.size > 256 * 1024) throw new Error('size')
        const [hash, raw] = await Promise.all([
          hashFileAsync(this.sourceProfilePath),
          fsp.readFile(this.sourceProfilePath, 'utf8')
        ])
        sourceHash = hash
        sourceProfile = JSON.parse(raw)
      } catch {
        throw unavailable('市集源码兼容基准读取失败，请检查仓库文件后重试')
      }
      if (sourceHash !== profileHash) {
        const runtimeLabel = [profile.gameVersion, profile.buildId].filter(Boolean).join('/') || '未知'
        const sourceLabel = [sourceProfile?.gameVersion, sourceProfile?.buildId].filter(Boolean).join('/') || '未知'
        throw unavailable(`市集运行组件与当前源码兼容基准不一致（运行组件 ${runtimeLabel}，源码基准 ${sourceLabel}），请重新执行 npm run localization:build`)
      }
    }
    return profile
  }
  initialize() {
    if (this.initializing) return this.initializing
    this.initializing = (async () => {
      await this.checkHelperAvailable()
      if (this.serverId === 'international' && this.platform === 'win32') {
        let autoEnabled = false
        try {
          const settingsStat = await fsp.stat(this.settingsPath)
          if (settingsStat.size <= 4096) {
            autoEnabled = JSON.parse(await fsp.readFile(this.settingsPath, 'utf8')).autoEnabled === true
          }
        } catch { /* 首次使用默认关闭。 */ }
        this.state.autoEnabled = autoEnabled
        if (autoEnabled && !this.state.closing && !this.stopping) {
          return this.enable({ persist: false }).catch(() => this.getStatus())
        }
      }
      return this.getStatus()
    })().finally(() => {
      this.initializing = null
    })
    return this.initializing
  }
  async prepareConfiguration() {
    const managed = this.managedState()
    if (!(await this.checkHelperAvailable())) throw unavailable('市集翻译组件或词库尚未安装，请先完成组件构建')
    const identity = await this.fileIdentities()
    if (this.rules && identity === this.identities && JSON.stringify(managed) === JSON.stringify(this.managed)) return
    if (this.host) throw unavailable('游戏汉化模式、组件或词库已变化，重启游戏后自动使用新设置')
    const profile = await this.verifyRuntime()
    const catalogStat = await fsp.stat(this.catalogPath)
    if (catalogStat.size > 16 * 1024 * 1024) throw unavailable('市集翻译词库过大')
    let catalog
    try { catalog = JSON.parse(await fsp.readFile(this.catalogPath, 'utf8')) }
    catch { throw unavailable('市集翻译词库读取失败，请重新安装完整词库') }
    // Build and release identify the verified sources. The host verifies the running game's structure,
    // and the DLL requires each dynamic rule's exact source before displaying or reversing its text.
    try { validateMarketCatalogSource(catalog, profile) }
    catch (error) { throw unavailable(error.message) }
    if (identity !== (await this.fileIdentities())) throw unavailable('校验期间市集组件或词库发生变化，请重新启用')
    this.rules = catalog.rules
    this.identities = identity
    this.managed = managed
  }
  enable({ persist = true } = {}) {
    if (this.enabling) return this.enabling
    if (this.state.enabled) return Promise.resolve(this.getStatus())
    this.requireInternational()
    if (this.state.closing || this.stopping) throw unavailable('市集翻译正在停止或助手正在退出')
    const generation = ++this.generation
    this.clearScheduledTimer()
    this.pendingActivityTrigger = false
    this.baselinePending = true
    this.publish({ busy: true, reason: '' })
    this.enabling = (async () => {
      try {
        const processes = await this.processProbe()
        this.lastProbeAt = this.now()
        if (generation !== this.generation) return this.getStatus()
        if (!Array.isArray(processes)) throw unavailable('无法确认游戏进程状态，请重试')
        this.blockedPids = new Set(processes)
        this.resumePids = new Set(processes)
        this.baselinePending = false
        this.idlePollStreak = 0
        this.lastObservedPidSignature = formatPidSignature(processes)
        await this.prepareConfiguration()
        if (generation !== this.generation) return this.getStatus()
        if (persist) await writeJsonAtomicAsync(this.settingsPath, { autoEnabled: true })
        this.publish({ state: 'waiting', autoEnabled: true, enabled: true, busy: false, mode: this.managed.mode, pid: null,
          restartRequired: processes.length > 0, reason: processes.length ? '重启游戏后生效' : '' })
      } catch (error) {
        if (generation === this.generation) this.publish({ state: 'error', enabled: false, busy: false, reason: error.message })
        throw error
      }
      return this.getStatus()
    })().finally(() => { this.enabling = null; this.schedule(generation) })
    return this.enabling
  }
  nextPollDelayMs() {
    if (this.host) return this.pollMs
    if (this.pendingActivityTrigger) {
      const elapsed = this.lastProbeAt > 0
        ? Math.max(0, this.now() - this.lastProbeAt)
        : this.eventTriggerMinIntervalMs
      return Math.max(0, this.eventTriggerMinIntervalMs - elapsed)
    }
    if (this.resumePids.size > 0) {
      return Math.min(this.pollMs, this.idlePollMinMs)
    }
    const factor = Math.pow(1.5, Math.min(this.idlePollStreak, 4))
    return Math.min(this.idlePollMaxMs, Math.round(this.idlePollMinMs * factor))
  }
  schedule(generation, { delayMs = null, forceReschedule = false } = {}) {
    if (!this.state.autoEnabled || this.state.closing || generation !== this.generation) return
    this.ensureEventSubscription()
    const nextDelay = Math.max(0, delayMs === null ? this.nextPollDelayMs() : delayMs)
    if (this.timer) {
      if (this.timerGeneration !== generation) {
        this.clearScheduledTimer()
      } else {
        if (!forceReschedule) return
        const nextDueAt = this.now() + nextDelay
        if (this.timerDueAt > 0 && nextDueAt >= this.timerDueAt) return
        this.clearScheduledTimer()
      }
    }
    this.timerGeneration = generation
    this.timerDueAt = this.now() + nextDelay
    this.timer = this.setTimeoutFn(() => {
      this.timer = null
      this.timerDueAt = 0
      this.timerGeneration = 0
      this.pendingActivityTrigger = false
      const task = this.tick(generation)
      this.pollTask = task
      void task.finally(() => { if (this.pollTask === task) this.pollTask = null })
    }, nextDelay)
    this.timer?.unref?.()
  }
  notifyVersionCheck(payload) {
    if (!this.onVersionCheck) return
    const dir = String(payload?.gameDirectory || '').trim().toLowerCase()
    const err = payload?.marketError
    const signature = [
      dir,
      err ? 'err' : 'active',
      String(err?.code || ''),
      String(err?.reasonCode || ''),
      String(err?.message || '')
    ].join('|')
    const nowMs = this.now()
    if (signature === this.lastVersionCheckSignature && (nowMs - this.lastVersionCheckAt) < this.versionCheckCooldownMs) {
      return
    }
    this.lastVersionCheckSignature = signature
    this.lastVersionCheckAt = nowMs
    try {
      void Promise.resolve(this.onVersionCheck(payload)).catch(() => { /* 版本上报异常不影响市集翻译主流程 */ })
    } catch { /* 版本上报异常不影响市集翻译主流程 */ }
  }
  async tick(generation) {
    let processes = []
    const prevState = this.state.state
    try {
      if (!this.state.autoEnabled || this.state.closing || generation !== this.generation) return
      if (!this.host) {
        processes = await this.processProbe()
        this.lastProbeAt = this.now()
        if (!this.state.autoEnabled || generation !== this.generation) return
        if (!Array.isArray(processes)) {
          this.idlePollStreak = Math.min(this.idlePollStreak + 1, 10)
          throw unavailable('无法确认游戏进程状态，市集翻译已停止')
        }
        const pidSignature = formatPidSignature(processes)
        if (pidSignature !== this.lastObservedPidSignature) {
          this.idlePollStreak = 0
          this.lastObservedPidSignature = pidSignature
        } else {
          this.idlePollStreak = Math.min(this.idlePollStreak + 1, 10)
        }
        if (this.baselinePending) {
          this.blockedPids = new Set(processes); this.resumePids = new Set(processes); this.baselinePending = false
        }
        this.blockedPids = new Set(processes.filter(pid => this.blockedPids.has(pid)))
        this.resumePids = new Set(processes.filter(pid => this.resumePids.has(pid)))
      }
      await this.prepareConfiguration()
      if (!this.state.autoEnabled || generation !== this.generation) return
      let snapshot
      if (!this.host) {
        const resuming = processes.length === 1 && this.resumePids.has(processes[0])
        if (!processes.length || (this.blockedPids.size && !resuming)) {
          if (processes.length && this.state.state === 'error') return
          this.publish({ state: 'waiting', enabled: true, busy: false, pid: null, mode: this.managed.mode,
            restartRequired: processes.length > 0, reason: processes.length ? '重启游戏后生效' : '' })
          return
        }
        if (resuming) this.resumePids.delete(processes[0])
        this.publish({ state: 'connecting', enabled: true, busy: true, restartRequired: true, reason: '' })
        this.host = this.hostFactory()
        snapshot = await this.host.request(resuming ? 'resume' : 'enable', { gameDirectory: this.managed.gameDirectory, storageRoot: this.storageRoot, mode: this.managed.mode, rules: this.rules })
        if (resuming && snapshot.pid !== processes[0]) throw unavailable('市集组件未确认原游戏会话，已停止恢复')
      } else snapshot = await this.host.request('status')
      if (!this.state.autoEnabled || generation !== this.generation) return
      if (snapshot.state === 'disabled') {
        await this.host.close(); this.host = null
        this.idlePollStreak = 0
        this.lastObservedPidSignature = ''
        this.publish({ state: 'waiting', enabled: true, busy: false, pid: null, reason: '', restartRequired: false })
      } else if (snapshot.state === 'active' && snapshot.mode === this.managed.mode && Number.isInteger(snapshot.pid) && snapshot.pid > 0) {
        this.idlePollStreak = 0
        this.pendingActivityTrigger = false
        if (!this.recordedActivePids.has(snapshot.pid)) {
          this.recordedActivePids.add(snapshot.pid)
          try { this.featureUsage?.record?.({ featureId: 'market_localization' }) } catch { /* ignore telemetry failure */ }
        }
        this.publish({ state: 'active', busy: false, pid: snapshot.pid, reason: '', restartRequired: true })
        if (prevState !== 'active' && this.managed?.gameDirectory) {
          this.notifyVersionCheck({
            gameDirectory: this.managed.gameDirectory,
            clientKind: 'steam',
            detectionSource: 'market_poll'
          })
        }
      } else throw unavailable(snapshot.reason || '市集组件未确认启用，已停止本次会话')
    } catch (error) {
      if (generation !== this.generation) return
      const targetDirectory = this.managed?.gameDirectory || this.localization?.getStatus?.()?.gameDirectory || ''
      for (const pid of processes || []) this.blockedPids.add(pid)
      if (this.state.pid) this.blockedPids.add(this.state.pid)
      if (this.host) { await this.host.close(); this.host = null }
      this.rules = null
      this.publish({ state: error.code === 'MARKET_RESUME_UNAVAILABLE' ? 'waiting' : 'error',
        enabled: error.code === 'MARKET_RESUME_UNAVAILABLE', busy: false, pid: null, reason: error.message,
        ...(error.code === 'MARKET_RESUME_UNAVAILABLE' ? { restartRequired: true } : {}) })
      if (error.code !== 'MARKET_RESUME_UNAVAILABLE' && targetDirectory) {
        this.notifyVersionCheck({
          gameDirectory: targetDirectory,
          clientKind: 'steam',
          detectionSource: 'market_poll',
          marketError: error
        })
      }
    } finally { this.schedule(generation) }
  }
  disable({ persist = true } = {}) {
    if (this.stopping) return this.stopping
    if (persist) {
      this.state.autoEnabled = false
    }
    ++this.generation
    this.clearScheduledTimer()
    this.disposeEventSubscription()
    this.pendingActivityTrigger = false
    this.idlePollStreak = 0
    this.publish({ enabled: false, busy: true })
    this.stopping = (async () => {
      if (persist) await writeJsonAtomicAsync(this.settingsPath, { autoEnabled: false })
      await this.initializing?.catch(() => {})
      await this.enabling?.catch(() => {})
      await this.pollTask?.catch(() => {})
      if (this.host) { await this.host.close(); this.host = null }
      this.rules = null
      return this.publish({ state: 'disabled', enabled: false, busy: false, pid: null,
        reason: this.state.restartRequired ? '已停止翻译；已加载的中文目录会保留到本次游戏退出，重启游戏后恢复原文' : '' })
    })().finally(() => { this.stopping = null })
    return this.stopping
  }
  shutdown() {
    if (this.shutdownTask) return this.shutdownTask
    this.publish({ closing: true })
    this.shutdownTask = this.disable({ persist: false })
    return this.shutdownTask
  }
}
