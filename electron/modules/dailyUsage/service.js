import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  FEEDBACK_CONFIG,
  FEEDBACK_SERVICE_ID,
  feedbackApiUrl,
  feedbackBaseUrl,
  isDailyUsageConfigured
} from '../feedback/config.js'

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_RETRY_DELAYS_MS = Object.freeze([15 * 60_000, 60 * 60_000, 6 * 60 * 60_000])
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function dailyUsageOriginHash(config = FEEDBACK_CONFIG) {
  let source = ''
  try {
    source = feedbackBaseUrl(config)
  } catch {
    source = String(config?.baseUrl || '').trim()
  }
  return createHash('sha256').update(source).digest('hex').slice(0, 16)
}

export function beijingDate(now = Date.now()) {
  return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

export function millisecondsUntilNextBeijingReport(now = Date.now()) {
  const shifted = new Date(now + BEIJING_OFFSET_MS)
  const nextReportShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1,
    0,
    5
  )
  return Math.max(1, nextReportShifted - BEIJING_OFFSET_MS - now)
}

export class DailyUsageDateStore {
  constructor({ userDataPath, config = FEEDBACK_CONFIG, fs = { mkdir, readFile, rename, writeFile, rm } }) {
    this.directory = path.join(userDataPath, 'feedback')
    const originHash = dailyUsageOriginHash(config)
    this.filePath = path.join(this.directory, `daily-usage-date-${FEEDBACK_SERVICE_ID}-${originHash}`)
    this.fs = fs
  }

  async read() {
    try {
      const value = (await this.fs.readFile(this.filePath, 'utf8')).trim()
      return DATE_PATTERN.test(value) ? value : null
    } catch {
      return null
    }
  }

  async write(value) {
    if (!DATE_PATTERN.test(value)) throw new TypeError('Invalid daily usage date')
    await this.fs.mkdir(this.directory, { recursive: true })
    const temporaryPath = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`
    try {
      await this.fs.writeFile(temporaryPath, `${value}\n`, { encoding: 'utf8', mode: 0o600 })
      await this.fs.rename(temporaryPath, this.filePath)
    } catch (error) {
      await this.fs.rm?.(temporaryPath, { force: true }).catch(() => { /* 清理临时文件失败不影响写入错误传播 */ })
      throw error
    }
  }
}

async function safeResponseCode(response) {
  try {
    const payload = await response.json()
    return String(payload?.code || payload?.error || `HTTP_${response.status}`)
  } catch {
    return `HTTP_${response.status}`
  }
}

async function extractServerDate(response) {
  try {
    const payload = await response.json()
    return typeof payload?.serverDate === 'string' && DATE_PATTERN.test(payload.serverDate)
      ? payload.serverDate
      : null
  } catch {
    return null
  }
}

export class DailyUsageError extends Error {
  constructor(code, status = 0) {
    super('每日使用状态上报失败')
    this.name = 'DailyUsageError'
    this.code = code
    this.status = status
  }
}

export class DailyUsageService {
  constructor({
    config,
    auth,
    appVersion,
    runtimeMode,
    userDataPath,
    dateStore = new DailyUsageDateStore({ userDataPath, config }),
    platform = process.platform,
    arch = process.arch,
    getServerMode = null,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    scheduler = globalThis,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    timers = globalThis
  }) {
    this.config = config
    this.auth = auth
    this.runtimeMode = runtimeMode
    this.dateStore = dateStore
    this.fetch = fetchImpl
    this.now = now
    this.scheduler = scheduler
    this.retryDelaysMs = [...retryDelaysMs]
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
      ? requestTimeoutMs
      : DEFAULT_REQUEST_TIMEOUT_MS
    this.timers = timers
    this.getServerMode = typeof getServerMode === 'function' ? getServerMode : null
    this.payload = Object.freeze({
      app_version: String(appVersion || ''),
      platform: String(platform || ''),
      arch: String(arch || ''),
      runtime_mode: 'packaged'
    })
    this.started = false
    this.successfulDate = null
    this.retryDate = null
    this.retryIndex = 0
    this.rolloverTimer = null
    this.retryTimer = null
    this.inFlight = null
  }

  start() {
    if (this.started) return true
    if (this.runtimeMode !== 'packaged' || !isDailyUsageConfigured(this.config)) return false
    this.started = true
    this.scheduleRollover()
    void this.initialize()
    return true
  }

  async initialize() {
    const storedDate = await this.dateStore.read()
    if (!this.started) return
    const today = beijingDate(this.now())
    if (storedDate && storedDate >= today) {
      this.successfulDate = storedDate
      return
    }
    this.runScheduledReport()
  }

  stop() {
    if (this.rolloverTimer !== null) this.scheduler.clearTimeout(this.rolloverTimer)
    if (this.retryTimer !== null) this.scheduler.clearTimeout(this.retryTimer)
    this.rolloverTimer = null
    this.retryTimer = null
    this.started = false
  }

  scheduleRollover() {
    if (!this.started) return
    if (this.rolloverTimer !== null) this.scheduler.clearTimeout(this.rolloverTimer)
    this.rolloverTimer = this.scheduler.setTimeout(() => {
      this.rolloverTimer = null
      if (!this.started) return
      if (this.retryTimer !== null) this.scheduler.clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retryDate = beijingDate(this.now())
      this.retryIndex = 0
      this.scheduleRollover()
      this.runScheduledReport()
    }, millisecondsUntilNextBeijingReport(this.now()))
    this.rolloverTimer?.unref?.()
  }

  runScheduledReport() {
    if (!this.started) return
    const reportDate = beijingDate(this.now())
    void this.report().then(
      () => {
        // 客户端时钟快于服务端午夜时，服务端落盘日期为前一天；需要继续按重试策略补报当天。
        if (this.started && (!this.successfulDate || this.successfulDate < reportDate)) {
          this.scheduleRetry(reportDate)
        }
      },
      () => this.scheduleRetry(reportDate)
    )
  }

  scheduleRetry(reportDate) {
    if (!this.started || (this.successfulDate && this.successfulDate >= reportDate)) return
    const currentDate = beijingDate(this.now())
    if (this.retryDate !== currentDate) {
      this.retryDate = currentDate
      this.retryIndex = 0
    }
    if (this.retryIndex >= this.retryDelaysMs.length || this.retryTimer !== null) return
    const delay = this.retryDelaysMs[this.retryIndex]
    this.retryIndex += 1
    this.retryTimer = this.scheduler.setTimeout(() => {
      this.retryTimer = null
      this.runScheduledReport()
    }, delay)
    this.retryTimer?.unref?.()
  }

  report() {
    if (this.runtimeMode !== 'packaged' || !isDailyUsageConfigured(this.config)) return Promise.resolve(false)
    const reportDate = beijingDate(this.now())
    if (this.successfulDate && this.successfulDate >= reportDate) return Promise.resolve(false)
    if (this.inFlight) return this.inFlight
    this.inFlight = this.performReport().then(async ({ serverDate }) => {
      const authoritativeDate = serverDate || reportDate
      this.successfulDate = authoritativeDate
      if (authoritativeDate >= reportDate) {
        this.retryDate = authoritativeDate
        this.retryIndex = 0
        if (this.retryTimer !== null) this.scheduler.clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      try { await this.dateStore.write(authoritativeDate) } catch { /* remote success is authoritative */ }
      return true
    }).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  async performReport() {
    const controller = new AbortController()
    let timeout = null
    const timeoutResult = new Promise((resolve, reject) => {
      timeout = this.timers.setTimeout(() => {
        reject(new DailyUsageError('DAILY_USAGE_TIMEOUT'))
        controller.abort()
      }, this.requestTimeoutMs)
      timeout?.unref?.()
    })
    try {
      return await Promise.race([this.performReportAttempt(controller.signal), timeoutResult])
    } finally {
      if (timeout !== null) this.timers.clearTimeout(timeout)
    }
  }

  async performReportAttempt(signal) {
    let session
    try {
      session = await this.auth.getSession({ signal })
    } catch (error) {
      if (signal.aborted) throw new DailyUsageError('DAILY_USAGE_TIMEOUT')
      throw error
    }
    if (signal.aborted) throw new DailyUsageError('DAILY_USAGE_TIMEOUT')
    let response = await this.send(session, signal)
    if (response.status === 401) {
      this.auth.invalidate()
      try {
        session = await this.auth.getSession({ force: true, signal })
      } catch (error) {
        if (signal.aborted) throw new DailyUsageError('DAILY_USAGE_TIMEOUT')
        throw error
      }
      if (signal.aborted) throw new DailyUsageError('DAILY_USAGE_TIMEOUT')
      response = await this.send(session, signal)
    }
    if (!response.ok) throw new DailyUsageError(await safeResponseCode(response), response.status)
    return { serverDate: await extractServerDate(response) }
  }

  buildPayload() {
    if (typeof this.getServerMode !== 'function') return this.payload
    try {
      const serverMode = String(this.getServerMode() || '').trim().toLowerCase()
      if (serverMode === 'cn' || serverMode === 'international') {
        return { ...this.payload, server_mode: serverMode }
      }
    } catch {
      // 忽略区服读取异常，回退默认载荷
    }
    return this.payload
  }

  send(session, signal) {
    return this.fetch(
      feedbackApiUrl(this.config, '/usage'),
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(this.buildPayload())
      }
    )
  }
}
