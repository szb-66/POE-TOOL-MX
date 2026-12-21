import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { feedbackBaseUrl, FEEDBACK_CONFIG } from '../feedback/config.js'
import { PobAdvisorError } from './runtime.js'
import { assertPayloadCleanForOnline } from './sanitizer.js'

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000
const DEFAULT_CANCEL_TIMEOUT_MS = 2_500

const ONLINE_ERROR_MESSAGES = Object.freeze({
  POB_JOB_TYPE_NOT_ALLOWED: '当前客户端请求的计算类型不受在线服务支持，请检查客户端更新',
  POB_INVALID_PAYLOAD: '提交的构筑数据格式无效，请检查构筑内容后重试',
  POB_BATCH_LIMIT_EXCEEDED: '单批试算装备数量超出 20 件上限',
  POB_DECOMPRESS_LIMIT_EXCEEDED: '构筑数据解压失败或超出大小限制（512 KiB）',
  POB_COMPLEXITY_LIMIT_EXCEEDED: '构筑装备、技能组或补丁数量超出在线计算上限，请精简后重试',
  POB_VERSION_REQUIRED: '后续独立试算缺少锁定的在线 PoB 版本，请重新执行完整分析',
  UNAUTHORIZED: '本机匿名身份验证失败，请检查反馈身份文件后重试',
  AUTH_REQUIRED: '本机匿名身份验证失败，请检查反馈身份文件后重试',
  IDENTITY_INVALID: '本机匿名身份文件无效，无法连接在线计算服务',
  ORIGIN_DENIED: '在线计算请求被拒绝（非法来源头）',
  POB_JOB_CREDENTIAL_INVALID: '在线任务凭据已失效，请重新发起计算',
  POB_JOB_NOT_FOUND: '在线计算任务不存在或已过期释放',
  POB_DEVICE_BUSY: '当前设备已有正在排队或计算中的在线任务，请等待完成或先取消旧任务',
  POB_IDEMPOTENCY_CONFLICT: '重复提交参数冲突，请重新发起计算',
  POB_VERSION_MISMATCH: '在线 PoB 引擎版本已更新，请重新执行一次完整分析后再试算',
  POB_JOB_NOT_COMPLETED: '在线计算任务未完成或已被取消',
  POB_RESULT_ALREADY_DELIVERED: '该任务结果已领取并销毁',
  POB_RESULT_EXPIRED: '在线计算结果超过 5 分钟未领取已自动清除，请重新发起计算',
  BODY_TOO_LARGE: '在线计算请求体超过 1 MiB 上限，请精简构筑后重试',
  POB_PAYLOAD_TOO_LARGE: '在线计算请求体或构筑体积超出上限，请精简构筑后重试',
  POB_RATE_LIMITED: '在线计算请求过于频繁，请稍后再试',
  POB_ENGINE_FAILED: '在线 PoB 引擎计算异常，请稍后重试',
  POB_SERVICE_UNAVAILABLE: '在线 PoB 计算服务暂不可用或正在维护，请稍后重试',
  POB_SERVICE_PAUSED: '在线 PoB 计算服务当前维护暂停接单，请稍后重试或切换本地 PoB',
  POB_JOB_TIMEOUT: '在线 PoB 单任务计算超过 120 秒超时中止，建议精简构筑或切换本地 PoB'
})

function combineSignals(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return { signal: timeoutSignal, timeoutSignal }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([signal, timeoutSignal]), timeoutSignal }
  }
  const controller = new AbortController()
  const onAbort = () => {
    if (!controller.signal.aborted) controller.abort(signal.reason || timeoutSignal.reason)
  }
  if (signal.aborted || timeoutSignal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
    timeoutSignal.addEventListener('abort', onAbort, { once: true })
  }
  return { signal: controller.signal, timeoutSignal }
}

async function parseJsonSafe(response) {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

export function isTransientNetworkError(error) {
  if (!error) return false
  const status = Number(error?.details?.status || error?.status || 0)
  if (error instanceof PobAdvisorError) {
    if (error.code === ADVISOR_ERROR_CODES.ONLINE_RATE_LIMITED) return true
    if (status === 429 || status === 502 || status === 503 || status === 504) {
      return error.code !== ADVISOR_ERROR_CODES.ONLINE_PAUSED
    }
    return Boolean(error.details?.transientNetwork)
  }
  if (status === 429 || status === 502 || status === 503 || status === 504) {
    return error?.code !== ADVISOR_ERROR_CODES.ONLINE_PAUSED
  }
  const name = String(error?.name || '')
  const msg = String(error?.message || '')
  return name === 'TimeoutError' ||
    /fetch failed|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION/i.test(msg)
}

export function resolveOnlinePobBaseUrl({ config = FEEDBACK_CONFIG, baseUrlOverride = '', env = process.env } = {}) {
  const override = String(baseUrlOverride || env?.POB_ONLINE_API_BASE_URL || '').trim()
  if (override) {
    const allowLoopback = config?.allowLoopbackHttp === true || env?.FEEDBACK_ALLOW_LOOPBACK_HTTP === '1' || env?.POB_ONLINE_ALLOW_LOOPBACK_HTTP === '1'
    return feedbackBaseUrl({ baseUrl: override, allowLoopbackHttp: allowLoopback })
  }
  return feedbackBaseUrl(config)
}

export class OnlinePobClient {
  constructor({
    config = FEEDBACK_CONFIG,
    auth = null,
    fetchImpl = globalThis.fetch,
    appVersion = '',
    baseUrlOverride = '',
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  } = {}) {
    this.config = config
    this.auth = auth
    this.fetch = fetchImpl
    this.appVersion = String(appVersion || '').trim()
    this.baseUrlOverride = String(baseUrlOverride || '').trim()
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
      ? requestTimeoutMs
      : DEFAULT_REQUEST_TIMEOUT_MS
  }

  resolveOrigin() {
    return resolveOnlinePobBaseUrl({
      config: this.config,
      baseUrlOverride: this.baseUrlOverride
    })
  }

  buildUrl(pathname) {
    return `${this.resolveOrigin()}${pathname}`
  }

  buildError(payload, status, response = null) {
    const rawCode = String(payload?.code || '').trim()
    const retryAfterHeader = response?.headers?.get?.('retry-after')
    const retryAfter = Number(retryAfterHeader)
    let code = rawCode || (status === 429
      ? ADVISOR_ERROR_CODES.ONLINE_RATE_LIMITED
      : status === 413
        ? ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE
        : status === 503
          ? ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE
          : status === 504
            ? ADVISOR_ERROR_CODES.ONLINE_JOB_TIMEOUT
            : ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)

    let message = ONLINE_ERROR_MESSAGES[code] || String(payload?.error || '').trim() || `在线计算服务请求失败（HTTP ${status}）`
    if (code === ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH) {
      const exp = payload?.details?.expectedPobVersion || ''
      const act = payload?.details?.activePobVersion || ''
      if (exp && act) {
        message = `在线 PoB 引擎已升级（${exp} → ${act}），请重新执行一次完整分析后再进行试算`
      }
    }
    return new PobAdvisorError(code, message, {
      ...(payload?.details && typeof payload.details === 'object' ? payload.details : {}),
      status,
      ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {})
    })
  }

  async authenticatedFetch(pathname, {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = this.requestTimeoutMs,
    signal = null
  } = {}) {
    if (!this.auth || typeof this.auth.getSession !== 'function') {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE, '在线计算匿名身份模块未初始化')
    }
    if (body !== undefined) {
      assertPayloadCleanForOnline(body)
    }

    const doRequest = async (session) => {
      const { signal: reqSignal, timeoutSignal } = combineSignals(signal, timeoutMs)
      const reqHeaders = {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'application/json',
        ...(this.appVersion ? { 'X-App-Version': this.appVersion } : {}),
        'X-Client-Platform': process.platform,
        ...headers
      }
      // Explicitly never attach Origin header (server rejects with 403 ORIGIN_DENIED)
      delete reqHeaders.Origin
      delete reqHeaders.origin
      if (body !== undefined) {
        reqHeaders['Content-Type'] = 'application/json; charset=utf-8'
      }
      try {
        return await this.fetch(this.buildUrl(pathname), {
          method,
          redirect: 'error',
          signal: reqSignal,
          headers: reqHeaders,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        })
      } catch (error) {
        if (signal?.aborted) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消')
        }
        const isTimeout = error?.name === 'TimeoutError' || timeoutSignal.aborted
        throw new PobAdvisorError(
          ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE,
          isTimeout ? '连接在线 PoB 服务超时，请检查网络或代理设置' : '无法连接到在线 PoB 计算服务，请检查网络状态',
          { transientNetwork: true, causeMessage: error?.message || '' }
        )
      }
    }

    let session
    try {
      session = await this.auth.getSession({ signal })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消')
      }
      if (error instanceof PobAdvisorError) throw error
      throw new PobAdvisorError(
        error?.code || ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE,
        error?.message || '获取在线计算匿名身份失败，请检查网络连接',
        { transientNetwork: isTransientNetworkError(error), status: error?.status || 0 }
      )
    }

    let response = await doRequest(session)
    if (response.status === 401) {
      this.auth.invalidate?.()
      try {
        session = await this.auth.getSession({ force: true, signal })
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消')
        }
        throw new PobAdvisorError(
          error?.code || 'UNAUTHORIZED',
          error?.message || ONLINE_ERROR_MESSAGES.UNAUTHORIZED,
          { status: 401 }
        )
      }
      response = await doRequest(session)
    }

    return response
  }

  async getStatus({ signal } = {}) {
    const response = await this.authenticatedFetch('/api/pob/status', {
      method: 'GET',
      timeoutMs: Math.min(this.requestTimeoutMs, 10_000),
      signal
    })
    const payload = await parseJsonSafe(response)
    if (!response.ok) throw this.buildError(payload, response.status, response)
    return payload
  }

  async createJob(body, { idempotencyKey = '', signal } = {}) {
    const headers = idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey) } : {}
    const payloadBody = idempotencyKey && !body.idempotencyKey
      ? { ...body, idempotencyKey: String(idempotencyKey) }
      : body
    const response = await this.authenticatedFetch('/api/pob/jobs', {
      method: 'POST',
      headers,
      body: payloadBody,
      timeoutMs: Math.max(this.requestTimeoutMs, 25_000),
      signal
    })
    const payload = await parseJsonSafe(response)
    if (!response.ok) throw this.buildError(payload, response.status, response)
    return payload
  }

  async getJob(jobId, jobToken, { signal } = {}) {
    const response = await this.authenticatedFetch(`/api/pob/jobs/${encodeURIComponent(jobId)}`, {
      method: 'GET',
      headers: { 'X-Pob-Job-Token': String(jobToken || '') },
      timeoutMs: Math.min(this.requestTimeoutMs, 12_000),
      signal
    })
    const payload = await parseJsonSafe(response)
    if (!response.ok) throw this.buildError(payload, response.status, response)
    return payload
  }

  async heartbeatJob(jobId, jobToken, { signal } = {}) {
    const response = await this.authenticatedFetch(`/api/pob/jobs/${encodeURIComponent(jobId)}/heartbeat`, {
      method: 'POST',
      headers: { 'X-Pob-Job-Token': String(jobToken || '') },
      body: {},
      timeoutMs: Math.min(this.requestTimeoutMs, 10_000),
      signal
    })
    const payload = await parseJsonSafe(response)
    if (!response.ok) throw this.buildError(payload, response.status, response)
    return payload
  }

  async getJobResult(jobId, jobToken, { mode = 'final', afterStage = '', signal } = {}) {
    const params = new URLSearchParams()
    if (mode) params.set('mode', mode)
    if (afterStage) params.set('afterStage', afterStage)
    const qs = params.toString()
    const response = await this.authenticatedFetch(
      `/api/pob/jobs/${encodeURIComponent(jobId)}/result${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        headers: { 'X-Pob-Job-Token': String(jobToken || '') },
        timeoutMs: Math.max(this.requestTimeoutMs, 25_000),
        signal
      }
    )
    const payload = await parseJsonSafe(response)
    if (response.status === 202) {
      return { pending: true, ...payload }
    }
    if (!response.ok) throw this.buildError(payload, response.status, response)
    return { pending: false, ...payload }
  }

  async cancelJob(jobId, jobToken, { signal, timeoutMs = DEFAULT_CANCEL_TIMEOUT_MS } = {}) {
    const response = await this.authenticatedFetch(`/api/pob/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      headers: { 'X-Pob-Job-Token': String(jobToken || '') },
      timeoutMs,
      signal
    })
    const payload = await parseJsonSafe(response)
    if (response.status === 404) {
      return { ok: true, alreadyGone: true, ...payload }
    }
    if (!response.ok) {
      throw this.buildError(payload, response.status, response)
    }
    return { ok: true, ...payload }
  }
}
