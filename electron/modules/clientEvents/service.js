import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { open, stat } from 'node:fs/promises'
import { ClientLogTailer } from './tailer.js'
import { parseClientLogLine } from './parser.js'
import { ProcessProbeError } from './processDetection.js'
import { buildAtlasPassivesSnapshot, parseLatestAtlasPassivesFromLogText } from '../../../shared/atlasPassivesParser.js'

export const DEFAULT_PROCESS_POLL_INTERVAL_MS = 4000
export const ATLAS_PASSIVES_FLUSH_DEBOUNCE_MS = 200
export const ATLAS_PASSIVES_SCAN_MAX_BYTES = 4 * 1024 * 1024

function parseClientLogTimeMs(logTime) {
  const raw = String(logTime || '').trim()
  if (!raw) return null
  const m = raw.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/)
  if (m) {
    const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(raw.replaceAll('/', '-').replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}

function compareClientLogTimes(left, right) {
  const a = String(left || '').trim()
  const b = String(right || '').trim()
  if (!a || !b) return null
  const aMs = parseClientLogTimeMs(a)
  const bMs = parseClientLogTimeMs(b)
  if (aMs !== null && bMs !== null) {
    if (aMs === bMs) return 0
    return aMs > bMs ? 1 : -1
  }
  if (a === b) return 0
  return a > b ? 1 : -1
}

function emptyAtlasPassivesAwardState() {
  return {
    pendingAwardPoints: 0,
    lastAwardAt: null,
    lastAwardLogTime: null,
    eventsCount: 0
  }
}

export class ClientEventsService {
  constructor({ settings, selectFile, detectPath = async () => '', processProvider = null, processPresenceProvider = async () => null, onStop = null, Tailer = ClientLogTailer, now = () => new Date().toISOString(), trace = null, logger = null, detectRetryIntervalMs = 5000, processPollIntervalMs = DEFAULT_PROCESS_POLL_INTERVAL_MS } = {}) {
    this.settings = settings
    this.selectFile = selectFile
    this.detectPath = detectPath
    this.Tailer = Tailer
    this.now = now
    this.processProvider = processProvider
    this.processPresenceProvider = processPresenceProvider
    this.onStop = typeof onStop === 'function' ? onStop : null
    this.trace = trace
    this.logger = logger
    this.detectRetryIntervalMs = Math.max(20, Number(detectRetryIntervalMs) || 5000)
    this.processPollIntervalMs = Math.max(20, Number(processPollIntervalMs) || DEFAULT_PROCESS_POLL_INTERVAL_MS)
    this.probeErrors = new Map()
    this.probeDiagnostics = new Map()
    this.initializationPromise = null
    this.settingsPending = null
    this.ensurePending = null
    this.settingsWrites = Promise.resolve()
    this.processProbe = null
    this.processTimer = null
    this.processPoll = null
    this.detectTimer = null
    this.detectPoll = null
    this.detectRequest = null
    this.processId = null
    this.generation = 0
    this.tailer = null
    this.processSessions = new Map()
    this.fallbackSession = randomUUID()
    this.context = null
    this.seen = new Set()
    this.sequence = 0
    this.events = []
    this.status = { enabled: false, logPath: '', state: 'stopped', gameState: 'unknown', gameStateReason: null, processProbeState: 'unknown', error: '', events: [] }
    this.listeners = new Set()
    this.eventListeners = new Set()
    this.atlasPassivesBuffer = null
    this.atlasPassivesTimer = null
    this.atlasPassivesRevision = 0
    this.latestAtlasPassives = null
    this.atlasPassivesAwardState = emptyAtlasPassivesAwardState()
  }
  getAtlasPassivesRevision() {
    return this.atlasPassivesRevision
  }
  getAtlasPassivesCache() {
    return {
      latestSnapshot: this.latestAtlasPassives ? structuredClone(this.latestAtlasPassives) : null,
      pendingAwardPoints: this.atlasPassivesAwardState.pendingAwardPoints,
      lastAwardAt: this.atlasPassivesAwardState.lastAwardAt,
      lastAwardLogTime: this.atlasPassivesAwardState.lastAwardLogTime,
      eventsCount: this.atlasPassivesAwardState.eventsCount,
      revision: this.atlasPassivesRevision,
      gameState: this.status.gameState,
      logState: this.status.state,
      logPath: this.status.logPath
    }
  }
  clearAtlasPassivesBuffer() {
    if (this.atlasPassivesTimer) clearTimeout(this.atlasPassivesTimer)
    this.atlasPassivesTimer = null
    this.atlasPassivesBuffer = null
  }
  flushAtlasPassivesBuffer() {
    if (this.atlasPassivesTimer) clearTimeout(this.atlasPassivesTimer)
    this.atlasPassivesTimer = null
    const buffered = this.atlasPassivesBuffer
    this.atlasPassivesBuffer = null
    if (!buffered || !buffered.items?.length) return null
    const snapshot = buildAtlasPassivesSnapshot(buffered.items)
    if (!snapshot) return null
    this.atlasPassivesRevision += 1
    const receivedAt = this.now()
    const snapshotLogTime = String(snapshot.logTime || '')
    this.latestAtlasPassives = {
      data: structuredClone(snapshot),
      logTime: snapshotLogTime,
      receivedAt,
      revision: this.atlasPassivesRevision
    }
    const awardCmp = compareClientLogTimes(snapshotLogTime, this.atlasPassivesAwardState.lastAwardLogTime)
    if (!this.atlasPassivesAwardState.lastAwardLogTime || awardCmp === null || awardCmp >= 0) {
      this.atlasPassivesAwardState = emptyAtlasPassivesAwardState()
    }
    const payload = {
      type: 'atlas-passives',
      logTime: snapshot.logTime,
      data: snapshot,
      revision: this.atlasPassivesRevision,
      receivedAt,
      ...buffered.details
    }
    this.push(payload)
    return payload
  }
  acceptAtlasPassivesLine(atlasLine, details = {}) {
    if (!atlasLine) return
    if (atlasLine.kind === 'header') {
      this.flushAtlasPassivesBuffer()
      this.atlasPassivesBuffer = {
        pid: atlasLine.pid ?? null,
        items: [atlasLine],
        details
      }
    } else if (this.atlasPassivesBuffer) {
      const samePid =
        this.atlasPassivesBuffer.pid === null ||
        atlasLine.pid === null ||
        this.atlasPassivesBuffer.pid === atlasLine.pid
      if (!samePid) {
        this.flushAtlasPassivesBuffer()
        return
      }
      this.atlasPassivesBuffer.items.push(atlasLine)
    } else {
      return
    }
    if (this.atlasPassivesTimer) clearTimeout(this.atlasPassivesTimer)
    this.atlasPassivesTimer = setTimeout(() => {
      this.flushAtlasPassivesBuffer()
    }, ATLAS_PASSIVES_FLUSH_DEBOUNCE_MS)
    this.atlasPassivesTimer.unref?.()
  }
  async scanLatestAtlasPassives({ maxBytes = ATLAS_PASSIVES_SCAN_MAX_BYTES } = {}) {
    let targetPath = await this.validateLogFile(this.status.logPath)
    if (!targetPath && this.settings?.get) {
      try {
        const stored = await this.settings.get()
        targetPath = await this.validateLogFile(stored?.logPath)
      } catch {
        targetPath = ''
      }
    }
    if (!targetPath && typeof this.detectPath === 'function') {
      try {
        targetPath = await this.validateLogFile(await this.detectPath())
      } catch {
        targetPath = ''
      }
    }
    if (!targetPath) {
      return {
        ok: false,
        code: 'LOG_NOT_FOUND',
        message: '未定位到游戏 Client.txt 日志文件，请先启动游戏或在设置中选择 Client.txt'
      }
    }
    const safeMax = Math.max(64 * 1024, Math.min(16 * 1024 * 1024, Number(maxBytes) || ATLAS_PASSIVES_SCAN_MAX_BYTES))
    let fh = null
    try {
      const info = await stat(targetPath)
      const readLen = Math.min(info.size, safeMax)
      const startPos = Math.max(0, info.size - readLen)
      fh = await open(targetPath, 'r')
      const buf = Buffer.alloc(readLen)
      const { bytesRead } = await fh.read(buf, 0, readLen, startPos)
      const rawText = buf.subarray(0, bytesRead).toString('utf8')
      const parsed = parseLatestAtlasPassivesFromLogText(rawText)
      if (!parsed) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          logPath: targetPath,
          message: '未在日志末尾找到 /atlaspassives 记录，请在游戏聊天框输入 /atlaspassives 后重试'
        }
      }
      return {
        ok: true,
        logPath: targetPath,
        data: parsed,
        scannedAt: this.now()
      }
    } catch (error) {
      return {
        ok: false,
        code: 'READ_FAILED',
        logPath: targetPath,
        message: `读取游戏日志失败：${error?.message || '无法访问 Client.txt'}`
      }
    } finally {
      try { await fh?.close?.() } catch { /* ignore */ }
    }
  }
  snapshot() { return structuredClone({ ...this.status, events: this.events }) }
  publish() { const value = this.snapshot(); for (const listener of this.listeners) listener(value); return value }
  onSnapshot(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  onEvent(listener) { this.eventListeners.add(listener); return () => this.eventListeners.delete(listener) }
  currentContext() { return this.status.gameState === 'in-game' && this.context ? structuredClone(this.context) : null }
  ensureStarted() {
    if (!this.ensurePending) {
      const pending = this.ensureListening()
      this.ensurePending = pending
      void pending.then(() => { if (this.ensurePending === pending) this.ensurePending = null }, () => { if (this.ensurePending === pending) this.ensurePending = null })
    }
    return this.ensurePending
  }
  async ensureListening() {
    const generation = this.generation
    await (this.settingsPending || this.initializationPromise)
    if (generation !== this.generation) throw new Error('日志初始化已取消')
    if (this.status.enabled && this.tailer && this.status.state === 'started') return this.snapshot()
    const status = await this.updateSettings({ enabled: true })
    if (!status.logPath || !['started', 'resyncing'].includes(status.state)) throw new Error(status.error || '无法自动定位 Client.txt，请选择日志文件')
    return status
  }
  async ensureCurrentContext(processId, signal) {
    await this.ensureStarted()
    signal?.throwIfAborted()
    if (this.status.state !== 'started' || this.status.gameState === 'loading') return this.currentContext()
    if (this.context && this.context.processId !== processId) throw new Error('游戏日志与前台游戏进程不一致，请核对 Client.txt')
    const stamp = this.processStamp(), tailer = this.tailer
    // Do not use a poll that began before this manual verification request.
    if (this.processProbe) await this.processProbe
    signal?.throwIfAborted()
    const result = await this.probeProcesses()
    signal?.throwIfAborted()
    if (stamp !== this.processStamp() || tailer !== this.tailer) throw new Error('游戏区域或会话在核验期间变化，请重新开始')
    if (!Array.isArray(result)) {
      this.setProbeState('unavailable')
      throw this.probeErrors.get('sessions') || new ProcessProbeError()
    }
    const session = result.find(entry => entry?.id === processId)
    if (!session) {
      const exists = await this.probePresence(processId)
      signal?.throwIfAborted()
      if (stamp !== this.processStamp()) throw new Error('游戏区域或会话在核验期间变化，请重新开始')
      if (exists === null) {
        this.setProbeState('unavailable')
        throw this.probeErrors.get('presence') || new ProcessProbeError()
      }
      if (exists === false) {
        this.processSessions.delete(processId); this.processId = null
        this.setGameState('disconnected', 'process-exit')
        throw new Error('已确认游戏进程退出，当前区域记录已失效')
      }
    }
    if (!session || !Number.isFinite(Date.parse(session.startedAt))) {
      this.setProbeState('session-unavailable')
      throw new Error('尚未取得当前游戏进程的启动时间，无法核验区域会话，请稍后重新开始')
    }
    const previous = this.processSessions.get(processId)
    if (previous && Date.parse(previous) !== Date.parse(session.startedAt)) this.setGameState('unknown', 'process-session-changed')
    this.rememberProcesses([session])
    this.setProbeState('available')
    if (this.currentContext()?.processId === processId) return this.currentContext()
    const generation = this.generation, recoveryStamp = this.processStamp()
    const entries = await tailer.readCurrentEntries()
    signal?.throwIfAborted()
    if (generation !== this.generation || tailer !== this.tailer) throw new Error('游戏日志恢复已取消')
    if (recoveryStamp !== this.processStamp()) throw new Error('游戏区域或会话在恢复期间变化，请重新开始')
    if (!entries) throw new Error('游戏日志在核验期间变化，请稍后重新开始')
    await this.recover(entries, [session], generation)
    signal?.throwIfAborted()
    return this.currentContext()
  }
  rememberProcesses(processes) {
    if (!Array.isArray(processes)) return null
    for (const entry of processes) if (entry && typeof entry === 'object' && Number.isFinite(Date.parse(entry.startedAt))) this.processSessions.set(entry.id, entry.startedAt)
    return processes.map(entry => typeof entry === 'number' ? entry : entry.id)
  }
  probeProcesses(diagnostic = false) {
    if (!this.processProbe) {
      const generation = this.generation
      const operation = async () => {
        const result = await this.runProbe('sessions', () => this.processProvider?.(), Array.isArray, generation)
        if (result === null && this.processProvider && generation === this.generation) throw this.probeErrors.get('sessions') || new ProcessProbeError()
        return result
      }
      const pending = (diagnostic && this.trace ? this.trace.measure('client-process-probe', operation) : Promise.resolve().then(operation)).catch(() => null)
      this.processProbe = pending
      void pending.then(() => { if (this.processProbe === pending) this.processProbe = null })
    }
    return this.processProbe
  }
  async runProbe(kind, provider, valid, generation = this.generation) {
    if (generation !== this.generation) return null
    const started = performance.now()
    try {
      const result = await provider()
      if (!valid(result)) throw new ProcessProbeError('unknown', { elapsedMs: Math.round(performance.now() - started) })
      if (generation === this.generation) {
        this.probeErrors.delete(kind)
        if (this.probeDiagnostics.has(kind)) {
          this.recordProbe(kind, 'recovered', null, Math.round(performance.now() - started))
          this.probeDiagnostics.delete(kind)
        }
      }
      return result
    } catch (error) {
      const failure = error instanceof ProcessProbeError ? error : new ProcessProbeError('unknown', { elapsedMs: Math.round(performance.now() - started) })
      if (generation === this.generation) {
        this.probeErrors.set(kind, failure)
        const previous = this.probeDiagnostics.get(kind), now = Date.now()
        if (!previous || previous.code !== failure.code || now - previous.at >= 60000) {
          this.recordProbe(kind, 'failed', failure, failure.elapsedMs)
          this.probeDiagnostics.set(kind, { code: failure.code, at: now })
        }
      }
      return null
    }
  }
  recordProbe(kind, outcome, error, elapsedMs) {
    try {
      this.logger?.record({ phase: `client-process-${kind}`, outcome, reasonCode: error?.code || 'none',
        message: JSON.stringify({ elapsedMs, exitCode: error?.exitCode ?? null, signal: error?.signal ?? null }) })
    } catch { /* Diagnostics must not interrupt game state tracking. */ }
  }
  probePresence(processId) {
    return this.runProbe('presence', () => this.processPresenceProvider(processId), value => typeof value === 'boolean')
  }
  scheduleProcessPoll(generation) {
    if (generation !== this.generation || !this.status.enabled) return
    this.processTimer = setTimeout(async () => {
      if (generation !== this.generation) return
      this.processTimer = null
      try { await this.pollProcess() }
      finally { this.scheduleProcessPoll(generation) }
    }, this.processPollIntervalMs)
    this.processTimer.unref?.()
  }
  async recover(entries, processes, generation = this.generation) {
    const result = processes === undefined ? await this.probeProcesses() : await processes
    if (generation !== this.generation) return
    // Recovery requires fresh creation-time evidence, never a cached session.
    const sessions = Array.isArray(result) ? result.filter(entry => entry && Number.isInteger(entry.id) && Number.isFinite(Date.parse(entry.startedAt))) : null
    const ids = this.rememberProcesses(sessions)
    if (!Array.isArray(ids)) return
    let context = null, lastState = null
    for (const entry of entries) {
      const pid = Number(entry.line.match(/\[(?:INFO|DEBUG) Client (\d+)\]/)?.[1])
      if (!ids.includes(pid) || !this.processSessions.has(pid)) continue
      const event = parseClientLogLine(entry.line)
      if (!event) continue
      const loggedAt = Date.parse(String(event.logTime).replaceAll('/', '-').replace(' ', 'T'))
      if (!Number.isFinite(loggedAt) || loggedAt + 1000 < Date.parse(this.processSessions.get(pid))) continue
      const metadata = this.eventMetadata(entry, pid)
      if (event.type === 'area-entered') { context = { ...event, ...metadata }; lastState = null }
      if (event.type === 'game-state' && (!context || context.processId === pid)
        && (event.state === 'disconnected' || event.reason === 'area-loading')) lastState = event
      if (event.type === 'game-state' && context?.processId === pid) {
        if (event.state === 'disconnected' || event.reason === 'area-loading') context = null
        else if (context) context.loading = event.state !== 'in-game'
      }
    }
    if (!context) { if (lastState) this.setGameState(lastState.state, lastState.reason); return }
    this.context = context; this.processId = context.processId
    this.status.gameState = context.loading ? 'loading' : 'in-game'
    // Only a recovered state is published, never historical statistic events.
    this.push({ ...context, recovered: true })
  }
  eventMetadata(entry, pid) {
    const sessionKey = createHash('sha256').update(`${entry.sourceId || ''}:${pid}:${this.processSessions.get(pid) || this.fallbackSession}`).digest('hex')
    const eventId = `${entry.fileId || entry.sourceId}:${entry.generation || 0}:${entry.offset}`
    return { sourceId: entry.sourceId, eventId, sessionKey, processId: pid }
  }
  push(event) {
    if (event.type === 'area-entered') { this.context = structuredClone(event); this.status.gameState = event.loading ? 'loading' : 'in-game'; this.status.gameStateReason = event.loading ? 'area-loading' : 'area-ready' }
    if (event.type === 'game-state') { this.status.gameState = event.state; this.status.gameStateReason = event.reason || null; if (this.context) this.context.loading = event.state !== 'in-game'; if (event.state === 'disconnected' || event.state === 'unknown') this.context = null }
    const published = { sequence: ++this.sequence, receivedAt: this.now(), ...event }
    this.events.push(published)
    if (this.events.length > 50) this.events.splice(0, this.events.length - 50)
    for (const listener of this.eventListeners) listener(structuredClone(published))
    this.publish()
  }
  setState(value) {
    if (this.status.state === value.state && this.status.error === String(value.error || '')) return this.snapshot()
    this.status = { ...this.status, state: value.state, error: String(value.error || '') }
    // Publish the cause before invalidation subscribers inspect the status.
    if (value.state !== 'started') this.setGameState('unknown', 'log-unavailable')
    this.push({ type: 'client-state', logTime: null, state: value.state })
  }
  setGameState(state, reason) {
    if (this.status.gameState !== state || this.status.gameStateReason !== reason) this.push({ type: 'game-state', logTime: null, state, reason })
  }
  acceptLine(line, metadata = {}) {
    const event = parseClientLogLine(line)
    if (!event) return
    const pid = String(line).match(/\[(?:INFO|DEBUG) Client (\d+)\]/)?.[1]
    // A completion belongs only to an existing region from this same client.
    if (event.type === 'game-state' && event.state === 'in-game'
      && (!pid || !this.context || this.context.processId !== Number(pid))) return
    const parsedPid = pid ? Number(pid) : null
    const pidChangedOrUnknown = Boolean(
      parsedPid && (parsedPid !== this.processId || !this.processSessions.has(parsedPid))
    )
    if (parsedPid) this.processId = parsedPid
    const details = metadata.sourceId ? this.eventMetadata(metadata, parsedPid || this.processId) : { processId: parsedPid || null }
    if (details.eventId && this.seen.has(details.eventId)) return
    if (details.eventId) { this.seen.add(details.eventId); if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value) }
    if (event.type === 'atlas-passives-line') {
      this.acceptAtlasPassivesLine(event.atlasLine, details)
      return
    }
    if (event.type === 'atlas-passives-awarded') {
      const awardPoints = Math.max(0, Math.trunc(Number(event.points) || 0))
      const awardCmp = compareClientLogTimes(event.logTime, this.latestAtlasPassives?.logTime)
      const receivedAt = this.now()
      if (awardPoints > 0 && (!this.latestAtlasPassives?.logTime || awardCmp === null || awardCmp >= 0)) {
        this.atlasPassivesAwardState = {
          pendingAwardPoints: this.atlasPassivesAwardState.pendingAwardPoints + awardPoints,
          lastAwardAt: receivedAt,
          lastAwardLogTime: event.logTime || this.atlasPassivesAwardState.lastAwardLogTime,
          eventsCount: this.atlasPassivesAwardState.eventsCount + 1
        }
      }
      this.push({
        ...event,
        ...details,
        receivedAt,
        pendingAwardPoints: this.atlasPassivesAwardState.pendingAwardPoints,
        lastAwardAt: this.atlasPassivesAwardState.lastAwardAt,
        lastAwardLogTime: this.atlasPassivesAwardState.lastAwardLogTime
      })
      return
    }
    if (event.type === 'game-state' && event.reason === 'area-loading') this.context = null
    this.push({ ...event, ...details })
    // Client.txt 出现新进程或未知会话 PID 时立即触发轻量进程核验，无需等待常规轮询周期
    if (pidChangedOrUnknown && this.processProvider && this.status.enabled && this.tailer) {
      void this.pollProcess()
    }
  }
  async pollProcess(processes) {
    if (!this.processProvider || !this.status.enabled) return
    if (this.processPoll) return this.processPoll
    const stamp = this.processStamp(), processId = this.processId, startedAt = this.processSessions.get(processId)
    const pending = (async () => {
      const result = await (processes === undefined ? this.probeProcesses() : processes)
      if (stamp !== this.processStamp()) return
      if (!Array.isArray(result)) { this.setProbeState('unavailable'); return }
      const ids = result.map(entry => typeof entry === 'number' ? entry : entry.id)
      if (processId != null && !ids.includes(processId)) {
        const exists = await this.probePresence(processId)
        if (stamp !== this.processStamp()) return
        this.setProbeState(exists === null ? 'unavailable' : 'available')
        if (exists === false) {
          this.processSessions.delete(processId)
          this.processId = null
          this.setGameState('disconnected', 'process-exit')
        }
        return
      }
      const entry = result.find(entry => entry?.id === processId)
      if (startedAt && entry?.startedAt && Date.parse(startedAt) !== Date.parse(entry.startedAt)) {
        this.rememberProcesses(result)
        this.setGameState('unknown', 'process-session-changed')
        return
      }
      this.rememberProcesses(result)
      this.setProbeState(entry && !entry.startedAt ? 'session-unavailable' : 'available')
      if (this.processId == null && ids.length === 1) this.processId = ids[0]
    })()
    this.processPoll = pending
    try { await pending } finally { if (this.processPoll === pending) this.processPoll = null }
  }
  processStamp() { return JSON.stringify([this.generation, this.processId, this.processSessions.get(this.processId), this.context?.eventId, this.context?.sessionKey, this.status.gameState, this.status.gameStateReason]) }
  setProbeState(state) { if (this.status.processProbeState !== state) { this.status.processProbeState = state; this.publish() } }
  samePath(left, right) {
    if (!left || !right) return false
    const a = path.resolve(String(left))
    const b = path.resolve(String(right))
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  }
  async validateLogFile(candidate) {
    const raw = String(candidate || '').trim()
    if (!raw || path.basename(raw).toLowerCase() !== 'client.txt') return ''
    const resolved = path.resolve(raw)
    try {
      return (await stat(resolved)).isFile() ? resolved : ''
    } catch {
      return ''
    }
  }
  async resolvePath(saved) {
    const normalizedSaved = saved && path.basename(String(saved)).toLowerCase() === 'client.txt'
      ? path.resolve(String(saved))
      : ''
    if (normalizedSaved) {
      if (await this.validateLogFile(normalizedSaved)) {
        return { logPath: normalizedSaved, accessible: true, detected: false }
      }
      // 已保存路径暂不可访问：先尝试探测有效新路径，仅在校验成功时替换，未命中时保留原路径等待恢复
      let detected = ''
      try {
        detected = await this.validateLogFile(await this.detectPath?.())
      } catch {
        detected = ''
      }
      if (detected) return { logPath: detected, accessible: true, detected: true }
      return { logPath: normalizedSaved, accessible: false, detected: false }
    }
    const rawDetected = await this.detectPath?.() || ''
    const validated = await this.validateLogFile(rawDetected)
    if (validated) return { logPath: validated, accessible: true, detected: true }
    if (
      this.Tailer !== ClientLogTailer
      && rawDetected
      && path.basename(String(rawDetected)).toLowerCase() === 'client.txt'
    ) {
      return { logPath: String(rawDetected), accessible: true, detected: true }
    }
    return { logPath: '', accessible: false, detected: false }
  }
  saveSettings(patch, generation) {
    const pending = this.settingsWrites.then(() => generation === this.generation ? this.settings.save(patch) : null)
    this.settingsWrites = pending.catch(() => {})
    return pending
  }
  updateSettings(patch = {}) {
    this.stop(false)
    const generation = this.generation
    const pending = this.saveSettings(patch, generation).then(stored => {
      if (generation !== this.generation || !stored) return this.snapshot()
      return this.startSettings(stored, generation)
    })
    this.settingsPending = pending
    this.initializationPromise ||= pending
    void pending.then(() => { if (this.settingsPending === pending) this.settingsPending = null }, () => { if (this.settingsPending === pending) this.settingsPending = null })
    return pending
  }
  clearDetectTimer() {
    if (this.detectTimer) clearTimeout(this.detectTimer)
    this.detectTimer = null
  }
  scheduleDetectPoll(generation) {
    if (generation !== this.generation || !this.status.enabled || this.tailer || this.detectTimer) return
    this.detectTimer = setTimeout(async () => {
      this.detectTimer = null
      if (generation !== this.generation || !this.status.enabled || this.tailer) return
      try {
        await this.pollDetectPath(generation)
      } catch {
        // 后台重探测异常不破坏 waiting 状态，等待下次重探测
      } finally {
        if (generation === this.generation && this.status.enabled && !this.tailer) {
          this.scheduleDetectPoll(generation)
        }
      }
    }, this.detectRetryIntervalMs)
    this.detectTimer.unref?.()
  }
  async pollDetectPath(generation = this.generation) {
    if (generation !== this.generation || !this.status.enabled || this.tailer) return false
    if (this.detectPoll) return this.detectPoll
    const pending = (async () => {
      // 优先检查已保存但暂不可访问的原路径是否已恢复可读，避免覆盖用户手动指定路径
      let resolved = await this.validateLogFile(this.status.logPath)
      let fromDetection = false
      if (!resolved) {
        let detected = ''
        try {
          detected = await this.detectPath?.() || ''
        } catch {
          return false
        }
        if (generation !== this.generation || !this.status.enabled || this.tailer) return false
        resolved = await this.validateLogFile(detected)
        fromDetection = Boolean(resolved)
      }
      if (!resolved || generation !== this.generation || !this.status.enabled || this.tailer) return false
      let logPath = resolved
      if (fromDetection && this.settings?.save && !this.samePath(this.status.logPath, resolved)) {
        const saved = await this.saveSettings({ logPath: resolved }, generation)
        if (generation !== this.generation || !this.status.enabled || this.tailer) return false
        if (saved?.logPath) logPath = saved.logPath
      }
      this.status = { ...this.status, enabled: true, logPath, error: '' }
      await this.attachTailer(logPath, generation)
      if (generation !== this.generation) return false
      this.publish()
      return true
    })()
    this.detectPoll = pending
    try {
      return await pending
    } finally {
      if (this.detectPoll === pending) this.detectPoll = null
    }
  }
  async attachTailer(logPath, generation) {
    this.clearDetectTimer()
    // Keep this promise for the entire first recovery/poll even after it resolves.
    const processes = this.probeProcesses(true)
    let starting = true
    let rolledBack = false
    const isActive = () => !rolledBack && generation === this.generation
    const tailer = new this.Tailer({ filePath: logPath, intervalMs: 150,
      onLine: (line, metadata) => { if (isActive()) this.acceptLine(line, metadata) },
      onRecovery: entries => {
        if (!isActive()) return
        const operation = () => this.recover(entries, starting ? processes : undefined, generation)
        return starting && this.trace ? this.trace.measure('client-log-recovery', operation) : operation()
      },
      onState: state => { if (isActive()) this.setState(state) }
    })
    this.tailer = tailer
    try {
      await tailer.start()
    } catch (error) {
      rolledBack = true
      if (this.tailer === tailer) this.tailer = null
      try { tailer.stop?.() } catch { /* ignore tailer stop failure during rollback */ }
      throw error
    }
    if (generation !== this.generation) {
      rolledBack = true
      if (this.tailer === tailer) this.tailer = null
      try { tailer.stop?.() } catch { /* ignore tailer stop failure on superseded generation */ }
      return false
    }
    if (this.processProvider) {
      await this.pollProcess(processes)
      if (generation !== this.generation) return false
      this.scheduleProcessPoll(generation)
    }
    starting = false
    return true
  }
  async startSettings(stored, generation) {
    this.status = { ...this.status, enabled: stored.enabled, state: 'initializing', error: '' }
    this.publish()
    const resolved = stored.enabled
      ? await this.resolvePath(stored.logPath)
      : { logPath: stored.logPath, accessible: false, detected: false }
    if (generation !== this.generation) return this.snapshot()
    let logPath = resolved.logPath
    // 仅在检测到新的有效路径时覆盖持久化配置；未命中或原路径暂不可访问时不清空已有路径
    if (stored.enabled && resolved.detected && logPath && !this.samePath(logPath, stored.logPath)) {
      stored = await this.saveSettings({ logPath }, generation)
      if (generation !== this.generation || !stored) return this.snapshot()
      logPath = stored.logPath
    }
    this.status = { ...this.status, enabled: stored.enabled, logPath, error: '' }
    if (stored.enabled && logPath && resolved.accessible) {
      const attached = await this.attachTailer(logPath, generation)
      if (!attached || generation !== this.generation) return this.snapshot()
    } else {
      this.status.state = stored.enabled ? 'waiting' : 'stopped'
      if (stored.enabled) this.scheduleDetectPoll(generation)
      else this.clearDetectTimer()
    }
    return this.publish()
  }
  detectLogPath(options = {}) {
    if (!this.detectRequest) {
      const pending = this.runDetectLogPath(options)
      this.detectRequest = pending
      void pending.then(
        () => { if (this.detectRequest === pending) this.detectRequest = null },
        () => { if (this.detectRequest === pending) this.detectRequest = null }
      )
    }
    return this.detectRequest
  }
  async runDetectLogPath({ enable = true } = {}) {
    const generation = this.generation
    const supersededResult = (preservedPrevious = false) => ({
      detected: false,
      changed: false,
      preservedPrevious,
      reason: 'superseded',
      status: this.snapshot()
    })
    await (this.settingsPending || this.initializationPromise || Promise.resolve()).catch(() => {})
    while (this.settingsPending) {
      await this.settingsPending.catch(() => {})
    }
    if (generation !== this.generation) return supersededResult(false)
    const current = this.settings?.get
      ? await this.settings.get()
      : { enabled: this.status.enabled, logPath: this.status.logPath }
    if (generation !== this.generation) return supersededResult(false)
    const previousPath = current.logPath || ''
    const shouldEnable = enable === true || current.enabled === true

    let detected = ''
    try {
      detected = await this.validateLogFile(await this.detectPath?.())
    } catch {
      detected = ''
    }
    if (generation !== this.generation) return supersededResult(Boolean(previousPath))

    if (detected) {
      const alreadyListeningSame = Boolean(
        this.tailer
        && this.status.enabled
        && ['started', 'resyncing'].includes(this.status.state)
        && this.samePath(this.status.logPath, detected)
      )
      if (alreadyListeningSame) {
        return {
          detected: true,
          changed: false,
          preservedPrevious: false,
          reason: 'already-listening',
          status: this.snapshot()
        }
      }
      const status = await this.updateSettings({
        ...(shouldEnable ? { enabled: true } : {}),
        logPath: detected
      })
      return {
        detected: true,
        changed: !this.samePath(previousPath, detected),
        preservedPrevious: false,
        reason: 'detected',
        status
      }
    }

    // 探测未命中：绝不清空已有路径；若原路径可用则保留/复挂，若暂不可访问或无路径则保持 waiting 等待游戏启动自动继续
    if (previousPath) {
      const previousAccessible = Boolean(await this.validateLogFile(previousPath))
      if (generation !== this.generation) return supersededResult(true)
      const alreadyListeningPrevious = Boolean(
        previousAccessible
        && this.tailer
        && this.status.enabled
        && ['started', 'resyncing'].includes(this.status.state)
        && this.samePath(this.status.logPath, previousPath)
      )
      if (alreadyListeningPrevious) {
        return {
          detected: false,
          changed: false,
          preservedPrevious: true,
          reason: 'not-found-kept-existing',
          status: this.snapshot()
        }
      }
      if (shouldEnable) {
        const alreadyWaitingSame = !previousAccessible
          && this.status.enabled
          && !this.tailer
          && this.status.state === 'waiting'
          && this.samePath(this.status.logPath, previousPath)
        const status = alreadyWaitingSame
          ? (this.scheduleDetectPoll(generation), this.snapshot())
          : await this.updateSettings({ enabled: true })
        return {
          detected: false,
          changed: false,
          preservedPrevious: true,
          reason: previousAccessible ? 'not-found-kept-existing' : 'not-found-existing-unavailable',
          status
        }
      }
      return {
        detected: false,
        changed: false,
        preservedPrevious: true,
        reason: previousAccessible ? 'not-found-kept-existing' : 'not-found-existing-unavailable',
        status: this.snapshot()
      }
    }

    if (shouldEnable) {
      const alreadyWaitingEmpty = this.status.enabled
        && !this.tailer
        && this.status.state === 'waiting'
        && !this.status.logPath
      const status = alreadyWaitingEmpty
        ? (this.scheduleDetectPoll(generation), this.snapshot())
        : await this.updateSettings({ enabled: true })
      return {
        detected: false,
        changed: false,
        preservedPrevious: false,
        reason: 'not-found',
        status
      }
    }
    return {
      detected: false,
      changed: false,
      preservedPrevious: false,
      reason: 'not-found',
      status: this.snapshot()
    }
  }
  initialize() {
    if (!this.initializationPromise) {
      const generation = this.generation
      this.status.state = 'initializing'
      const settings = this.settingsWrites.then(() => generation === this.generation ? this.settings.get() : null)
      this.settingsWrites = settings.catch(() => {})
      const pending = (async () => {
        const stored = await settings
        if (generation !== this.generation) return this.snapshot()
        await this.startSettings(stored, generation)
        if (generation !== this.generation) return this.snapshot()
        if (this.status.state === 'error') throw new Error('日志初始化失败')
        this.events = []; this.sequence = 0
        return this.publish()
      })().catch(error => {
        if (generation === this.generation) this.setState({ state: 'error', error: '日志初始化失败' })
        if (this.initializationPromise === pending) this.initializationPromise = null
        throw error
      })
      this.initializationPromise = pending
    }
    return this.initializationPromise
  }
  async whenReady() {
    await (this.settingsPending || this.initialize())
    // A settings change can supersede startup while it is awaiting I/O.
    while (this.settingsPending) await this.settingsPending
    return this.snapshot()
  }
  async selectLogFile() {
    const selected = await this.selectFile()
    if (!selected) return this.snapshot()
    if (path.basename(selected).toLowerCase() !== 'client.txt') throw new Error('只能选择名为 Client.txt 的文件')
    const info = await stat(selected)
    if (!info.isFile()) throw new Error('Client.txt 必须是普通文件')
    const resolved = path.resolve(selected)
    if (
      this.tailer
      && this.status.enabled
      && ['started', 'resyncing'].includes(this.status.state)
      && this.samePath(this.status.logPath, resolved)
    ) {
      return this.snapshot()
    }
    return this.updateSettings({ logPath: resolved })
  }
  async getStatus() { return this.snapshot() }
  async stop(publish = true) {
    this.generation++
    this.ensurePending = null
    this.processProbe = null; this.processPoll = null
    this.detectPoll = null
    this.detectRequest = null
    this.probeErrors.clear()
    this.clearDetectTimer()
    this.clearAtlasPassivesBuffer()
    if (this.processTimer) clearTimeout(this.processTimer)
    this.processTimer = null; this.processId = null
    this.tailer?.stop(); this.tailer = null
    try { this.onStop?.() } catch { /* 停止探测辅助进程失败不影响状态切换 */ }
    this.setState({ state: 'stopped' })
    if (publish) return this.publish()
  }
}
