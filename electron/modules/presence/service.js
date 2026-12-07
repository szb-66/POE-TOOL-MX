import {
  FEEDBACK_CONFIG,
  feedbackApiUrl,
  isDailyUsageConfigured
} from '../feedback/config.js'

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 5 * 60_000
export const DEFAULT_JITTER_RATIO = 0.15
export const DEFAULT_INITIAL_DELAY_MIN_MS = 3_000
export const DEFAULT_INITIAL_DELAY_MAX_MS = 12_000
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
export const DEFAULT_OFFLINE_TIMEOUT_MS = 800

const ONLINE_PAYLOAD = JSON.stringify({ runtime_mode: 'packaged', status: 'online' })
const OFFLINE_PAYLOAD = JSON.stringify({ runtime_mode: 'packaged', status: 'offline' })

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegativeNumber(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

export class PresenceService {
  constructor({
    config = FEEDBACK_CONFIG,
    auth,
    runtimeMode,
    fetchImpl = globalThis.fetch,
    scheduler = globalThis,
    timers = globalThis,
    random = Math.random,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    jitterRatio = DEFAULT_JITTER_RATIO,
    initialDelayMinMs = DEFAULT_INITIAL_DELAY_MIN_MS,
    initialDelayMaxMs = DEFAULT_INITIAL_DELAY_MAX_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    offlineTimeoutMs = DEFAULT_OFFLINE_TIMEOUT_MS
  }) {
    this.config = config
    this.auth = auth
    this.runtimeMode = runtimeMode
    this.fetch = fetchImpl
    this.scheduler = scheduler
    this.timers = timers
    this.random = random
    this.heartbeatIntervalMs = positiveNumber(heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS)
    this.jitterRatio = Math.min(0.5, nonNegativeNumber(jitterRatio, DEFAULT_JITTER_RATIO))
    this.initialDelayMinMs = nonNegativeNumber(initialDelayMinMs, DEFAULT_INITIAL_DELAY_MIN_MS)
    this.initialDelayMaxMs = Math.max(this.initialDelayMinMs, nonNegativeNumber(initialDelayMaxMs, DEFAULT_INITIAL_DELAY_MAX_MS))
    this.requestTimeoutMs = positiveNumber(requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS)
    this.offlineTimeoutMs = positiveNumber(offlineTimeoutMs, DEFAULT_OFFLINE_TIMEOUT_MS)

    this.started = false
    this.hasSentOnline = false
    this.lastAccessToken = null
    this.heartbeatTimer = null
    this.activeController = null
    this.inFlight = null
  }

  isEnabled() {
    return this.runtimeMode === 'packaged' && isDailyUsageConfigured(this.config)
  }

  nextInitialDelayMs() {
    const span = this.initialDelayMaxMs - this.initialDelayMinMs
    return Math.round(this.initialDelayMinMs + span * this.clampRandom())
  }

  nextIntervalDelayMs() {
    const factor = 1 + (this.clampRandom() * 2 - 1) * this.jitterRatio
    return Math.max(1_000, Math.round(this.heartbeatIntervalMs * factor))
  }

  clampRandom() {
    const value = Number(this.random())
    if (!Number.isFinite(value)) return 0.5
    return Math.min(1, Math.max(0, value))
  }

  start() {
    if (this.started) return true
    if (!this.isEnabled()) return false
    this.started = true
    this.scheduleNext(this.nextInitialDelayMs())
    return true
  }

  scheduleNext(delayMs) {
    if (!this.started) return
    if (this.heartbeatTimer !== null) {
      this.scheduler.clearTimeout(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.heartbeatTimer = this.scheduler.setTimeout(() => {
      this.heartbeatTimer = null
      if (!this.started) return
      void this.beat().finally(() => {
        if (this.started) this.scheduleNext(this.nextIntervalDelayMs())
      })
    }, delayMs)
    this.heartbeatTimer?.unref?.()
  }

  beat() {
    if (!this.isEnabled()) return Promise.resolve(false)
    if (this.inFlight) return this.inFlight
    this.inFlight = this.performOnlineHeartbeat()
      .catch(() => false)
      .finally(() => {
        this.inFlight = null
      })
    return this.inFlight
  }

  async performOnlineHeartbeat() {
    const controller = new AbortController()
    this.activeController = controller
    let timeout = null
    const timeoutPromise = new Promise(resolve => {
      timeout = this.timers.setTimeout(() => {
        controller.abort()
        resolve(false)
      }, this.requestTimeoutMs)
      timeout?.unref?.()
    })
    try {
      return await Promise.race([
        this.sendOnlineAttempt(controller.signal),
        timeoutPromise
      ])
    } finally {
      if (timeout !== null) this.timers.clearTimeout(timeout)
      if (this.activeController === controller) this.activeController = null
    }
  }

  async sendOnlineAttempt(signal) {
    let session = await this.auth.getSession({ signal })
    if (signal.aborted) return false
    let response = await this.postPresence(session.accessToken, ONLINE_PAYLOAD, signal)
    if (response.status === 401) {
      this.auth.invalidate()
      session = await this.auth.getSession({ force: true, signal })
      if (signal.aborted) return false
      response = await this.postPresence(session.accessToken, ONLINE_PAYLOAD, signal)
    }
    if (!response.ok) return false
    this.hasSentOnline = true
    this.lastAccessToken = session.accessToken
    return true
  }

  async stop() {
    this.started = false
    if (this.heartbeatTimer !== null) {
      this.scheduler.clearTimeout(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.activeController) {
      this.activeController.abort()
      this.activeController = null
    }
    const shouldNotifyOffline = this.hasSentOnline
    const cachedToken = this.auth?.session?.accessToken || this.lastAccessToken
    this.hasSentOnline = false
    this.lastAccessToken = null
    if (!shouldNotifyOffline || !this.isEnabled()) return false
    const accessToken = cachedToken
    if (typeof accessToken !== 'string' || !accessToken) return false
    return this.sendOfflineBestEffort(accessToken)
  }

  async sendOfflineBestEffort(accessToken) {
    const controller = new AbortController()
    let timeout = null
    const timeoutPromise = new Promise(resolve => {
      timeout = this.timers.setTimeout(() => {
        controller.abort()
        resolve(false)
      }, this.offlineTimeoutMs)
      timeout?.unref?.()
    })
    try {
      return await Promise.race([
        this.postPresence(accessToken, OFFLINE_PAYLOAD, controller.signal)
          .then(response => Boolean(response?.ok))
          .catch(() => false),
        timeoutPromise
      ])
    } catch {
      return false
    } finally {
      if (timeout !== null) this.timers.clearTimeout(timeout)
    }
  }

  postPresence(accessToken, body, signal) {
    return this.fetch(
      feedbackApiUrl(this.config, '/presence'),
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body
      }
    )
  }
}
