import { feedbackApiUrl, isFeedbackConfigured } from './config.js'

export const ACTIVE_FEEDBACK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
export const SSE_BACKOFF_DELAYS_MS = Object.freeze([3_000, 6_000, 15_000, 30_000, 60_000])
const SUPPORTED_EVENT_TYPES = new Set(['feedback_reply', 'feedback_status'])

export function isActiveFeedbackConversation(item, now = Date.now()) {
  if (!item || typeof item !== 'object') return false
  const status = String(item.status || '').toLowerCase()
  if (status === 'closed') return false
  if (status === 'new' || status === 'in_progress') return true
  const timestamp = Date.parse(
    item.lastActivityAt || item.last_activity_at || item.lastMessageAt || item.createdAt || item.created_at || ''
  )
  if (!Number.isFinite(timestamp)) return false
  return (now - timestamp) <= ACTIVE_FEEDBACK_WINDOW_MS
}

export function hasActiveFeedbackConversation(items = [], now = Date.now()) {
  return Array.isArray(items) && items.some(item => isActiveFeedbackConversation(item, now))
}

function normalizeRealtimeEvent(eventName, rawData) {
  if (!SUPPORTED_EVENT_TYPES.has(eventName)) return null
  let payload = {}
  if (rawData) {
    try {
      const parsed = JSON.parse(rawData)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed
    } catch {
      return null
    }
  }
  return {
    type: eventName,
    feedbackId: String(payload.feedbackId || payload.feedback_id || payload.id || ''),
    ...(payload.feedbackCode || payload.feedback_code ? { feedbackCode: String(payload.feedbackCode || payload.feedback_code) } : {}),
    ...(payload.messageId || payload.message_id ? { messageId: String(payload.messageId || payload.message_id) } : {}),
    ...(payload.status ? { status: String(payload.status) } : {}),
    ...(payload.createdAt || payload.created_at ? { createdAt: String(payload.createdAt || payload.created_at) } : {}),
    ...(payload.updatedAt || payload.updated_at ? { updatedAt: String(payload.updatedAt || payload.updated_at) } : {})
  }
}

export function parseSseBlock(block) {
  const lines = String(block || '').split(/\r?\n/)
  let eventName = 'message'
  const dataLines = []
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue
    const separator = line.indexOf(':')
    const field = separator === -1 ? line : line.slice(0, separator)
    let value = separator === -1 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') eventName = value.trim() || 'message'
    else if (field === 'data') dataLines.push(value)
  }
  if (!dataLines.length) return null
  return { event: eventName, data: dataLines.join('\n') }
}

function parseRetryAfterMs(response) {
  const raw = response?.headers?.get?.('retry-after')
  if (!raw) return 0
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000)
  const dateMs = Date.parse(raw)
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now())
  return 0
}

export class FeedbackEventStreamClient {
  constructor({
    config,
    auth,
    onEvent = () => {},
    fetchImpl = globalThis.fetch,
    logger = console,
    scheduler = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout },
    random = Math.random,
    backoffDelaysMs = SSE_BACKOFF_DELAYS_MS
  }) {
    this.config = config
    this.auth = auth
    this.onEvent = onEvent
    this.fetch = fetchImpl
    this.logger = logger
    this.scheduler = scheduler
    this.random = random
    this.backoffDelaysMs = Array.isArray(backoffDelaysMs) && backoffDelaysMs.length
      ? backoffDelaysMs
      : SSE_BACKOFF_DELAYS_MS
    this.active = false
    this.disposed = false
    this.connecting = false
    this.connected = false
    this.retryAttempt = 0
    this.controller = null
    this.reconnectTimer = null
    this.generation = 0
  }

  get state() {
    return {
      active: this.active,
      connected: this.connected,
      connecting: this.connecting,
      disposed: this.disposed
    }
  }

  syncActiveState(hasActive) {
    if (this.disposed) return false
    const shouldConnect = Boolean(hasActive) && isFeedbackConfigured(this.config)
    if (!shouldConnect) {
      this.disconnect()
      return false
    }
    if (this.active && (this.connecting || this.connected || this.reconnectTimer)) {
      return true
    }
    this.active = true
    this.retryAttempt = 0
    this.generation += 1
    void this.connect(this.generation)
    return true
  }

  disconnect() {
    this.active = false
    this.connecting = false
    this.connected = false
    this.generation += 1
    this.clearReconnectTimer()
    if (this.controller) {
      try { this.controller.abort() } catch { /* 忽略取消异常 */ }
      this.controller = null
    }
  }

  stop() {
    this.disposed = true
    this.disconnect()
  }

  dispose() {
    this.stop()
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      this.scheduler.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  nextBackoffDelayMs(minDelayMs = 0) {
    const index = Math.min(this.retryAttempt, this.backoffDelaysMs.length - 1)
    const base = this.backoffDelaysMs[index]
    this.retryAttempt += 1
    const jitterFactor = 0.85 + (Math.max(0, Math.min(1, Number(this.random()) || 0)) * 0.3)
    return Math.max(minDelayMs, Math.round(base * jitterFactor))
  }

  scheduleReconnect(generation, minDelayMs = 0) {
    if (this.disposed || !this.active || generation !== this.generation) return
    this.clearReconnectTimer()
    const delay = this.nextBackoffDelayMs(minDelayMs)
    const timer = this.scheduler.setTimeout(() => {
      if (this.reconnectTimer === timer) this.reconnectTimer = null
      if (this.disposed || !this.active || generation !== this.generation) return
      void this.connect(generation)
    }, delay)
    timer?.unref?.()
    this.reconnectTimer = timer
  }

  async openStream(signal) {
    const requestStream = (session) => this.fetch(feedbackApiUrl(this.config, '/events'), {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache'
      }
    })
    let session = await this.auth.getSession({ signal })
    let response = await requestStream(session)
    if (response.status === 401) {
      this.auth.invalidate?.()
      session = await this.auth.getSession({ force: true, signal })
      response = await requestStream(session)
    }
    return response
  }

  async consumeStream(body, generation) {
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    const processChunk = (text) => {
      buffer += text
      let boundary = buffer.search(/\r?\n\r?\n/)
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        const match = buffer.slice(boundary).match(/^\r?\n\r?\n/)
        buffer = buffer.slice(boundary + (match ? match[0].length : 2))
        const parsed = parseSseBlock(block)
        if (parsed) {
          const normalized = normalizeRealtimeEvent(parsed.event, parsed.data)
          if (normalized && this.active && !this.disposed && generation === this.generation) {
            try {
              this.onEvent(normalized)
            } catch (error) {
              this.logger.warn?.('feedback realtime event handler failed', {
                reasonCode: String(error?.code || 'SSE_HANDLER_FAILED')
              })
            }
          }
        }
        boundary = buffer.search(/\r?\n\r?\n/)
      }
    }

    if (typeof body?.getReader === 'function') {
      const reader = body.getReader()
      try {
        while (this.active && !this.disposed && generation === this.generation) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) processChunk(decoder.decode(value, { stream: true }))
        }
      } finally {
        try { reader.releaseLock?.() } catch { /* 忽略释放锁异常 */ }
      }
      return
    }

    if (body && typeof body[Symbol.asyncIterator] === 'function') {
      for await (const chunk of body) {
        if (!this.active || this.disposed || generation !== this.generation) break
        if (typeof chunk === 'string') processChunk(chunk)
        else processChunk(decoder.decode(chunk, { stream: true }))
      }
    }
  }

  async connect(generation) {
    if (this.disposed || !this.active || generation !== this.generation) return
    const controller = new AbortController()
    this.controller = controller
    this.connecting = true
    this.connected = false
    let minRetryDelayMs = 0
    try {
      const response = await this.openStream(controller.signal)
      if (this.disposed || !this.active || generation !== this.generation) return
      if (!response?.ok) {
        minRetryDelayMs = parseRetryAfterMs(response)
        throw Object.assign(new Error(`SSE HTTP ${response?.status || 0}`), {
          code: `HTTP_${response?.status || 0}`,
          status: response?.status || 0
        })
      }
      this.connecting = false
      this.connected = true
      this.retryAttempt = 0
      if (response.body) {
        await this.consumeStream(response.body, generation)
      }
    } catch (error) {
      if (controller.signal.aborted || this.disposed || !this.active || generation !== this.generation) {
        return
      }
      this.logger.warn?.('feedback realtime stream disconnected', {
        reasonCode: String(error?.code || error?.name || 'SSE_DISCONNECTED')
      })
    } finally {
      if (this.controller === controller) this.controller = null
      if (generation === this.generation) {
        this.connecting = false
        this.connected = false
      }
    }
    this.scheduleReconnect(generation, minRetryDelayMs)
  }
}
