import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { feedbackApiUrl, feedbackBaseUrl } from './config.js'

const DEFAULT_AUTH_TIMEOUT_MS = 15_000

export class FeedbackCloudError extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.name = 'FeedbackCloudError'
    this.code = code
    this.status = status
  }
}

export async function responsePayload(response) {
  const text = await response.text()
  if (!text) return {}
  try { return JSON.parse(text) } catch { return {} }
}

export function safeCloudError(payload, status) {
  const code = String(payload?.code || `HTTP_${status}`)
  const messages = {
    UNAUTHORIZED: '反馈身份已失效，请检查本机身份文件；为保护原会话不会自动创建新身份',
    AUTH_REQUIRED: '反馈身份已失效，请检查本机身份文件；为保护原会话不会自动创建新身份',
    IDENTITY_INVALID: '本机反馈身份文件无效，请恢复原身份文件',
    FEEDBACK_INVALID_INPUT: '反馈内容格式有误，请检查标题、描述与联系方式后重试',
    FEEDBACK_CATEGORY_INVALID: '反馈类型无效，请重新选择',
    FEEDBACK_TITLE_INVALID: '标题不能为空且不能超过 80 个字符',
    FEEDBACK_DESCRIPTION_INVALID: '详细描述不能为空且不能超过 2000 个字符',
    FEEDBACK_CONTACT_INVALID: '联系方式不能超过 200 个字符',
    FEEDBACK_REPLY_INVALID: '回复内容需为 1–2000 个字符',
    FEEDBACK_NOT_FOUND: '反馈不存在或无权访问',
    FEEDBACK_ATTACHMENT_INVALID: '附件信息无效，请重新选择后重试',
    FEEDBACK_ATTACHMENT_TOO_LARGE: '单个附件不能超过 10MB',
    FEEDBACK_ATTACHMENT_COUNT: '附件数量超过上限，请减少附件后重试',
    FEEDBACK_ATTACHMENT_TYPE: '不支持该类型的附件格式',
    FEEDBACK_ATTACHMENT_UNSAFE: '不允许上传可执行文件或脚本',
    FEEDBACK_ATTACHMENT_TOTAL: '附件合计大小超过 30MB 上限',
    FEEDBACK_ATTACHMENT_NOT_FOUND: '附件尚未上传或已过期，请重新提交',
    FEEDBACK_RATE_LIMITED: '反馈提交过于频繁，请稍后重试',
    FEEDBACK_REPLY_RATE_LIMITED: '追问发送过于频繁，请稍后重试',
    RATE_LIMITED: '请求过于频繁，请稍后重试',
    PAYLOAD_TOO_LARGE: '提交内容或附件体积超出限制',
    SERVICE_UNAVAILABLE: '反馈服务正在维护或暂不可用，请稍后重试',
    DATABASE_BUSY: '反馈服务当前繁忙，请稍后重试',
    TOO_MANY_CONNECTIONS: '实时通知连接数已达上限，将自动重试'
  }
  const statusFallbacks = {
    413: '提交内容或附件体积超出限制',
    429: '操作过于频繁，请稍后重试',
    503: '反馈服务正在维护或暂不可用，请稍后重试'
  }
  return new FeedbackCloudError(code, messages[code] || statusFallbacks[status] || '反馈服务请求失败，请稍后重试', status)
}

function validIdentity(value) {
  return typeof value?.uid === 'string' && /^[0-9a-f-]{36}$/i.test(value.uid) &&
    typeof value.accessToken === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(value.accessToken)
}

function createAbortError(reason) {
  if (reason instanceof Error) return reason
  return Object.assign(new Error('反馈身份请求已取消'), { name: 'AbortError' })
}

export class FeedbackAuthClient {
  constructor({ config, userDataPath, fetchImpl = globalThis.fetch, requestTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS }) {
    this.config = config
    this.fetch = fetchImpl
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
      ? requestTimeoutMs
      : DEFAULT_AUTH_TIMEOUT_MS
    const originHash = createHash('sha256').update(feedbackBaseUrl(config)).digest('hex').slice(0, 16)
    this.directory = path.join(userDataPath, 'feedback')
    this.filePath = path.join(this.directory, `identity-aliyun-v1-${originHash}.json`)
    this.session = null
    this.pending = null
  }

  invalidate() { this.session = null }

  createRequestSignal(signal) {
    const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs)
    if (!signal) return timeoutSignal
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal])
    const controller = new AbortController()
    const forward = (source) => {
      if (!controller.signal.aborted) controller.abort(source.reason)
    }
    if (signal.aborted) forward(signal)
    else if (timeoutSignal.aborted) forward(timeoutSignal)
    else {
      signal.addEventListener('abort', () => forward(signal), { once: true })
      timeoutSignal.addEventListener('abort', () => forward(timeoutSignal), { once: true })
    }
    return controller.signal
  }

  getSession({ force = false, signal } = {}) {
    if (signal?.aborted) return Promise.reject(createAbortError(signal.reason))
    if (!force && this.session) return Promise.resolve(this.session)
    if (!this.pending) {
      const controller = new AbortController()
      const waiters = new Set()
      const entry = { controller, waiters, promise: null }
      entry.promise = this.loadSession(controller.signal).finally(() => {
        if (this.pending === entry) this.pending = null
      })
      // Prevent unhandled rejection when all external waiters abort before the underlying fetch settles.
      entry.promise.catch(() => { /* 预挂拒绝处理避免未捕获异常，由等待方独立处理取消/失败 */ })
      this.pending = entry
    }
    const current = this.pending
    const waiter = Symbol('auth-waiter')
    current.waiters.add(waiter)
    if (!signal) {
      return current.promise.finally(() => {
        current.waiters.delete(waiter)
      })
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        current.waiters.delete(waiter)
        signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        cleanup()
        if (current.waiters.size === 0 && !current.controller.signal.aborted) {
          current.controller.abort(signal.reason)
        }
        reject(createAbortError(signal.reason))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      current.promise.then(
        (value) => { cleanup(); resolve(value) },
        (error) => { cleanup(); reject(error) }
      )
    })
  }

  async loadSession(signal) {
    let identity
    try {
      identity = JSON.parse(await readFile(this.filePath, 'utf8'))
      if (!validIdentity(identity)) throw safeCloudError({ code: 'IDENTITY_INVALID' }, 401)
    } catch (error) {
      if (error.code !== 'ENOENT') throw safeCloudError({ code: 'IDENTITY_INVALID' }, 401)
    }
    if (identity) {
      const response = await this.fetch(feedbackApiUrl(this.config, '/session'), {
        headers: { Authorization: `Bearer ${identity.accessToken}` },
        redirect: 'error',
        signal: this.createRequestSignal(signal)
      })
      const payload = await responsePayload(response)
      if (!response.ok) throw safeCloudError(payload, response.status)
      if (payload.uid !== identity.uid) throw safeCloudError({ code: 'IDENTITY_INVALID' }, 401)
    } else {
      const response = await this.fetch(feedbackApiUrl(this.config, '/identity'), {
        method: 'POST',
        redirect: 'error',
        signal: this.createRequestSignal(signal)
      })
      const payload = await responsePayload(response)
      if (!response.ok) throw safeCloudError(payload, response.status)
      if (!validIdentity(payload)) throw safeCloudError({ code: 'IDENTITY_INVALID' }, 500)
      identity = { uid: payload.uid, accessToken: payload.accessToken }
      const temporary = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`
      try {
        await mkdir(this.directory, { recursive: true })
        await writeFile(temporary, `${JSON.stringify(identity)}\n`, { encoding: 'utf8', mode: 0o600 })
        await rename(temporary, this.filePath)
      } catch {
        try { await rm(temporary, { force: true }) } catch { /* 不回显本机身份路径或凭据。 */ }
        throw safeCloudError({ code: 'IDENTITY_INVALID' }, 500)
      }
    }
    this.session = Object.freeze(identity)
    return this.session
  }
}
