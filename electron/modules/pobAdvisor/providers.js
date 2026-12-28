import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ADVISOR_ERROR_CODES, ONLINE_STAGE_LABEL_MAP } from '../../../shared/pobAdvisor.js'
import { isTransientNetworkError } from './onlineClient.js'
import { PobAdvisorError } from './runtime.js'
import {
  buildSanitizedOnlineBuildContext,
  sanitizeConfigOverrides,
  sanitizePatchesForOnline,
  sanitizeRawItemText
} from './sanitizer.js'

const DEFAULT_POLL_INTERVAL_MS = 3_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000
const DEFAULT_DISCONNECT_GRACE_MS = 300_000
const DEFAULT_MAX_TRADE_BATCH_SIZE = 20

function sleepAbortable(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '计算已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '计算已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function makeIdempotencyKey(prefix = 'job') {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 12)}`
}

export class LocalPobProvider {
  constructor({ runtime }) {
    this.mode = 'local'
    this.runtime = runtime
  }

  async inspectStatus() {
    const env = await this.runtime.inspectEnvironment()
    return {
      mode: 'local',
      available: Boolean(env.ready),
      pobInstalled: Boolean(env.pobInstalled),
      pobDir: env.pobDir || '',
      pobRuntimeDir: env.pobRuntimeDir || env.pobDir || '',
      pobInstallKind: env.pobInstallKind || 'none',
      pobVersion: env.pobVersion || '',
      pythonReady: Boolean(env.pythonReady),
      ready: Boolean(env.ready),
      directory: env.directory || ''
    }
  }

  async syncRulePatches(fingerprint, patch, { signal } = {}) {
    const targetFp = fingerprint || 'builtin:empty'
    const syncedFp = this.runtime?.syncedRulePatchFingerprint || ''
    if (syncedFp === targetFp) return false
    if (!syncedFp && targetFp === 'builtin:empty') {
      if (this.runtime) this.runtime.syncedRulePatchFingerprint = 'builtin:empty'
      return false
    }
    if (typeof this.runtime?.call !== 'function') return false
    await this.runtime.call('applyRulePatches', {
      fingerprint: targetFp,
      patch
    }, { signal })
    if (this.runtime) {
      this.runtime.syncedRulePatchFingerprint = targetFp
    }
    return true
  }

  async call(method, params = {}, options = {}) {
    return await this.runtime.call(method, params, options)
  }

  async loadBuildXml(params, options = {}) {
    return await this.runtime.call('loadBuildXml', params, options)
  }

  async evaluatePatches(params, options = {}) {
    return await this.runtime.call('evaluatePatches', params, options)
  }

  async evaluateCandidateItems(params, options = {}) {
    return await this.runtime.call('evaluateCandidateItems', params, options)
  }

  async screenSlotUniques(params, options = {}) {
    return await this.runtime.call('screenSlotUniques', params, options)
  }

  async evaluateReferenceDiffBatch(params, options = {}) {
    return await this.runtime.call('evaluateReferenceDiffBatch', params, options)
  }

  async evaluateMultiPatchBundles(params, options = {}) {
    return await this.runtime.call('evaluateMultiPatchBundles', params, options)
  }

  async cancelActiveJob() {
    // Local cancellation is driven by AbortSignal on PobAdvisorService controllers.
    return { cancelled: true }
  }

  async dispose() {
    this.runtime?.dispose?.()
  }
}

export class OnlinePobProvider {
  constructor({
    client,
    userData = '',
    serverId = 'cn',
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    disconnectGraceMs = DEFAULT_DISCONNECT_GRACE_MS,
    maxTradeBatchSize = DEFAULT_MAX_TRADE_BATCH_SIZE,
    now = () => Date.now()
  }) {
    this.mode = 'online'
    this.client = client
    this.userData = userData
    this.serverId = String(serverId || 'cn').replace(/[^a-z0-9_-]/gi, '')
    this.pollIntervalMs = pollIntervalMs
    this.heartbeatIntervalMs = heartbeatIntervalMs
    this.disconnectGraceMs = disconnectGraceMs
    this.maxTradeBatchSize = Math.min(20, Math.max(1, Number(maxTradeBatchSize) || DEFAULT_MAX_TRADE_BATCH_SIZE))
    this.now = now

    this.lastServiceStatus = null
    this.activeJob = null
  }

  activeJobFilePath() {
    if (!this.userData) return ''
    return path.join(this.userData, `pob-advisor-online-job.${this.serverId}.json`)
  }

  async persistActiveJob(record) {
    const file = this.activeJobFilePath()
    if (!file || !record?.jobId || !record?.jobToken) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      await fs.writeFile(temp, JSON.stringify({
        schemaVersion: 1,
        savedAt: new Date(this.now()).toISOString(),
        ...record
      }), 'utf8')
      await fs.rename(temp, file)
    } catch { /* ignore persistence failure */ }
  }

  async readPersistedActiveJob() {
    const file = this.activeJobFilePath()
    if (!file) return null
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'))
      if (raw?.jobId && raw?.jobToken) return raw
    } catch { /* no persisted active job */ }
    return null
  }

  async clearPersistedActiveJob(expectedJobId = '') {
    const file = this.activeJobFilePath()
    if (!file) return
    if (expectedJobId) {
      const current = await this.readPersistedActiveJob()
      if (current?.jobId && current.jobId !== expectedJobId) {
        return
      }
    }
    try {
      await fs.rm(file, { force: true })
    } catch { /* ignore */ }
  }

  applyLimitsFromStatus(statusPayload) {
    const limits = statusPayload?.limits
    if (!limits || typeof limits !== 'object') return
    const pollSec = Number(limits.pollIntervalSeconds)
    if (Number.isFinite(pollSec) && pollSec >= 1 && pollSec <= 30) {
      this.pollIntervalMs = Math.round(pollSec * 1000)
    }
    const hbSec = Number(limits.heartbeatIntervalSeconds)
    if (Number.isFinite(hbSec) && hbSec >= 5 && hbSec <= 120) {
      this.heartbeatIntervalMs = Math.round(hbSec * 1000)
    }
    const timeoutSec = Number(limits.heartbeatTimeoutSeconds)
    if (Number.isFinite(timeoutSec) && timeoutSec >= 30) {
      this.disconnectGraceMs = Math.round(timeoutSec * 1000)
    }
    const maxBatch = Number(limits.maxTradeBatchSize)
    if (Number.isFinite(maxBatch) && maxBatch >= 1) {
      this.maxTradeBatchSize = Math.min(20, Math.floor(maxBatch))
    }
  }

  async inspectStatus({ signal } = {}) {
    if (!this.client) {
      return {
        mode: 'online',
        available: false,
        reachable: false,
        state: 'offline',
        reason: '在线 PoB 客户端未初始化',
        pobVersion: '',
        bridgeVersion: '',
        queue: null,
        limits: null,
        device: null,
        checkedAt: new Date(this.now()).toISOString()
      }
    }
    try {
      const data = await this.client.getStatus({ signal })
      this.applyLimitsFromStatus(data)
      const serviceState = String(data?.service?.state || 'offline')
      const accepting = Boolean(data?.service?.enabled && data?.service?.acceptingJobs)
      const summary = {
        mode: 'online',
        available: accepting && (serviceState === 'healthy' || serviceState === 'degraded'),
        reachable: true,
        enabled: Boolean(data?.service?.enabled),
        acceptingJobs: accepting,
        state: serviceState,
        workerState: data?.service?.workerState || '',
        reason: data?.service?.reason || null,
        apiVersion: data?.apiVersion || 1,
        pobVersion: data?.version?.pobVersion || '',
        bridgeVersion: data?.version?.bridgeVersion || '',
        rulePatchFingerprint: data?.version?.rulePatchFingerprint || '',
        queue: data?.queue || null,
        limits: data?.limits || null,
        device: data?.device || null,
        serverTime: data?.serverTime || '',
        checkedAt: new Date(this.now()).toISOString()
      }
      this.lastServiceStatus = summary
      return summary
    } catch (error) {
      const summary = {
        mode: 'online',
        available: false,
        reachable: false,
        enabled: false,
        acceptingJobs: false,
        state: error?.code === ADVISOR_ERROR_CODES.ONLINE_PAUSED ? 'paused' : 'offline',
        workerState: '',
        reason: error?.message || '无法连接在线 PoB 计算服务',
        errorCode: error?.code || ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE,
        pobVersion: this.lastServiceStatus?.pobVersion || '',
        bridgeVersion: this.lastServiceStatus?.bridgeVersion || '',
        queue: null,
        limits: null,
        device: null,
        checkedAt: new Date(this.now()).toISOString()
      }
      this.lastServiceStatus = summary
      return summary
    }
  }

  async resolveLockedPobVersion(expectedPobVersion, { signal } = {}) {
    const explicit = String(expectedPobVersion || '').trim()
    if (explicit) return explicit
    if (this.lastServiceStatus?.pobVersion) {
      return this.lastServiceStatus.pobVersion
    }
    const status = await this.inspectStatus({ signal })
    if (status?.pobVersion) return status.pobVersion
    throw new PobAdvisorError(
      ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE,
      status?.reason || '无法获取在线 PoB 版本，请检查网络连接后重试'
    )
  }

  buildProgressEvent(job, {
    jobId,
    jobType,
    taskKind,
    batchInfo = null,
    reconnecting = false,
    disconnectedSeconds = 0,
    recovered = false,
    messageOverride = ''
  } = {}) {
    const status = String(job?.status || 'queued')
    const queue = job?.queue || null
    const progress = job?.progress || null
    const stage = status === 'queued'
      ? 'queued'
      : (progress?.stage || (status === 'completed' ? 'done' : 'running'))
    const completedStages = Array.isArray(progress?.completedStages) ? progress.completedStages : []
    const defaultMessage = status === 'queued'
      ? (queue?.aheadCount > 0
          ? `排队中：前方还有 ${queue.aheadCount} 个任务（含运行中）…`
          : '已进入计算队列，即将开始计算…')
      : (progress?.message || (ONLINE_STAGE_LABEL_MAP[stage] ? `正在执行：${ONLINE_STAGE_LABEL_MAP[stage]}…` : '在线 PoB 正在计算…'))

    return {
      mode: 'online',
      jobId,
      jobType,
      taskKind,
      jobStatus: status,
      phase: stage,
      stage,
      stageIndex: Number(progress?.stageIndex) || 0,
      stageTotal: Number(progress?.stageTotal) || (jobType === 'full_analysis' ? 6 : 1),
      percent: typeof progress?.percent === 'number' ? progress.percent : (status === 'queued' ? 0 : 10),
      message: messageOverride || defaultMessage,
      completedStages,
      stageResultsAvailable: Boolean(progress?.stageResultsAvailable),
      queue,
      version: job?.version || null,
      batch: batchInfo || null,
      reconnecting: Boolean(reconnecting),
      disconnectedSeconds: Math.max(0, Math.round(disconnectedSeconds)),
      recovered: Boolean(recovered),
      pollIntervalSeconds: Number(job?.pollIntervalSeconds) || Math.round(this.pollIntervalMs / 1000),
      leaseExpiresAt: job?.leaseExpiresAt || '',
      timestamp: this.now()
    }
  }

  async attachAndWaitForJob({
    jobId,
    jobToken,
    jobType,
    taskKind = 'analyze',
    initialJob = null,
    batchInfo = null,
    recovered = false,
    persistContext = null,
    onProgress = null,
    onStageResult = null,
    signal = null
  }) {
    const handle = {
      jobId,
      jobToken,
      jobType,
      taskKind,
      startedAt: initialJob?.createdAt || new Date(this.now()).toISOString(),
      pobVersion: initialJob?.version?.pobVersion || '',
      batchInfo
    }
    this.activeJob = handle

    await this.persistActiveJob({
      jobId,
      jobToken,
      jobType,
      taskKind,
      pobVersion: handle.pobVersion,
      startedAt: handle.startedAt,
      ...(persistContext ? { context: persistContext } : {})
    })

    let lastJob = initialJob
    let lastFetchedStage = ''
    let lastHeartbeatAt = this.now()
    let disconnectedSince = 0
    let skipNextPollSleep = false
    const pollMs = Number(initialJob?.pollIntervalSeconds) > 0
      ? Math.round(Number(initialJob.pollIntervalSeconds) * 1000)
      : this.pollIntervalMs

    if (lastJob) {
      onProgress?.(this.buildProgressEvent(lastJob, {
        jobId,
        jobType,
        taskKind,
        batchInfo,
        recovered
      }))
    }

    const cancelOnAbort = async () => {
      try {
        await this.client.cancelJob(jobId, jobToken, { timeoutMs: 2500 })
      } catch { /* best-effort release on cancel */ }
      if (this.activeJob?.jobId === jobId) {
        this.activeJob = null
      }
      await this.clearPersistedActiveJob(jobId)
    }

    try {
      while (true) {
        if (signal?.aborted) {
          await cancelOnAbort()
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
        }

        // Wait poll interval when we already have an initial non-terminal snapshot (skip after reconnect backoff sleep)
        if (skipNextPollSleep) {
          skipNextPollSleep = false
        } else if (lastJob && ['queued', 'running'].includes(lastJob.status)) {
          await sleepAbortable(pollMs, signal)
        }

        if (signal?.aborted) {
          await cancelOnAbort()
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
        }

        let currentJob
        try {
          currentJob = await this.client.getJob(jobId, jobToken, { signal })
          disconnectedSince = 0
        } catch (err) {
          if (signal?.aborted || err?.code === ADVISOR_ERROR_CODES.CANCELLED) {
            await cancelOnAbort()
            throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
          }
          if (isTransientNetworkError(err)) {
            if (!disconnectedSince) disconnectedSince = this.now()
            const elapsedMs = this.now() - disconnectedSince
            if (elapsedMs < this.disconnectGraceMs) {
              const retrySec = Number(err?.details?.retryAfter)
              const waitMs = Number.isFinite(retrySec) && retrySec > 0
                ? Math.min(30_000, Math.round(retrySec * 1000))
                : pollMs
              onProgress?.(this.buildProgressEvent(lastJob || { status: 'queued' }, {
                jobId,
                jobType,
                taskKind,
                batchInfo,
                reconnecting: true,
                disconnectedSeconds: elapsedMs / 1000,
                messageOverride: `网络连接暂时中断（任务服务端保留 5 分钟），正在尝试重连恢复…`
              }))
              await sleepAbortable(waitMs, signal)
              skipNextPollSleep = true
              continue
            }
          }
          throw err
        }

        if (signal?.aborted) {
          await cancelOnAbort()
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
        }

        lastJob = currentJob
        if (currentJob?.version?.pobVersion) {
          handle.pobVersion = currentJob.version.pobVersion
        }

        // Optional explicit heartbeat on configured cadence while job is active
        if (
          ['queued', 'running'].includes(currentJob.status) &&
          this.heartbeatIntervalMs > 0 &&
          (this.now() - lastHeartbeatAt) >= this.heartbeatIntervalMs
        ) {
          lastHeartbeatAt = this.now()
          void this.client.heartbeatJob(jobId, jobToken, { signal }).catch(() => {})
        }

        onProgress?.(this.buildProgressEvent(currentJob, {
          jobId,
          jobType,
          taskKind,
          batchInfo,
          recovered
        }))

        // Stream partial stage results for full_analysis whenever new stages finish
        if (
          jobType === 'full_analysis' &&
          typeof onStageResult === 'function' &&
          currentJob.status === 'running' &&
          currentJob.progress?.stageResultsAvailable
        ) {
          const completed = Array.isArray(currentJob.progress?.completedStages)
            ? currentJob.progress.completedStages
            : []
          const latestStage = completed.length ? completed[completed.length - 1] : ''
          if (latestStage && latestStage !== lastFetchedStage) {
            try {
              const partial = await this.client.getJobResult(jobId, jobToken, {
                mode: 'partial',
                afterStage: lastFetchedStage,
                signal
              })
              if (!partial?.pending) {
                const stagesObj = partial?.result?.stages || partial?.stages || {}
                if (Object.keys(stagesObj).length > 0) {
                  lastFetchedStage = latestStage
                  await onStageResult({
                    jobId,
                    version: partial?.version || currentJob.version || null,
                    completedStages: partial?.completedStages || completed,
                    stages: stagesObj
                  })
                }
              }
            } catch (partialErr) {
              if (signal?.aborted || partialErr?.code === ADVISOR_ERROR_CODES.CANCELLED) {
                await cancelOnAbort()
                throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
              }
              // Non-fatal: partial fetch blip will be covered by next poll or final fetch
            }
          }
        }

        if (currentJob.status === 'completed') {
          let finalPayload = null
          while (true) {
            try {
              finalPayload = await this.client.getJobResult(jobId, jobToken, { mode: 'final', signal })
              if (finalPayload?.pending) {
                await sleepAbortable(1000, signal)
                continue
              }
              break
            } catch (resErr) {
              if (signal?.aborted || resErr?.code === ADVISOR_ERROR_CODES.CANCELLED) {
                await cancelOnAbort()
                throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
              }
              if (isTransientNetworkError(resErr)) {
                if (!disconnectedSince) disconnectedSince = this.now()
                const elapsedMs = this.now() - disconnectedSince
                if (elapsedMs < this.disconnectGraceMs) {
                  const retrySec = Number(resErr?.details?.retryAfter)
                  const waitMs = Number.isFinite(retrySec) && retrySec > 0
                    ? Math.min(30_000, Math.round(retrySec * 1000))
                    : pollMs
                  onProgress?.(this.buildProgressEvent(currentJob, {
                    jobId,
                    jobType,
                    taskKind,
                    batchInfo,
                    reconnecting: true,
                    disconnectedSeconds: elapsedMs / 1000,
                    messageOverride: '拉取在线计算结果时网络暂时中断（结果服务端保留 5 分钟），正在重连…'
                  }))
                  await sleepAbortable(waitMs, signal)
                  continue
                }
              }
              throw resErr
            }
          }
          if (this.activeJob?.jobId === jobId) this.activeJob = null
          await this.clearPersistedActiveJob(jobId)
          return finalPayload
        }

        if (currentJob.status === 'failed') {
          if (this.activeJob?.jobId === jobId) this.activeJob = null
          await this.clearPersistedActiveJob(jobId)
          const errInfo = currentJob.error || {}
          throw new PobAdvisorError(
            errInfo.code || ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
            errInfo.message || '在线 PoB 计算失败',
            errInfo.details || {}
          )
        }

        if (currentJob.status === 'cancelled') {
          if (this.activeJob?.jobId === jobId) this.activeJob = null
          await this.clearPersistedActiveJob(jobId)
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
        }

        if (currentJob.status === 'expired') {
          if (this.activeJob?.jobId === jobId) this.activeJob = null
          await this.clearPersistedActiveJob(jobId)
          throw new PobAdvisorError(
            ADVISOR_ERROR_CODES.ONLINE_RESULT_EXPIRED,
            '在线计算任务超时或超过 5 分钟未续期已自动释放，请重新发起'
          )
        }
      }
    } catch (error) {
      if (this.activeJob?.jobId === jobId) {
        this.activeJob = null
      }
      if (!isTransientNetworkError(error)) {
        await this.clearPersistedActiveJob(jobId)
      }
      throw error
    }
  }

  isUnsupportedSkillPartServerError(error) {
    if (!error || typeof error !== 'object') return false
    const status = Number(error?.details?.status ?? error?.status ?? 0)
    const code = String(error?.code || '').toUpperCase()
    const msg = `${error?.message || ''} ${error?.details?.message || ''} ${error?.details?.field || ''} ${error?.details?.reason || ''}`
    if (/mainSkillPart/i.test(msg)) return true
    if (code === 'POB_INVALID_PAYLOAD' || code === 'VALIDATION_ERROR' || code === 'INVALID_REQUEST' || code === 'BAD_REQUEST') {
      return true
    }
    if ((status === 400 || status === 422) && !/VERSION|COMPLEXITY|LIMIT|DECOMPRESS|AUTH|UNAUTHORIZED|RATE/i.test(code)) {
      return true
    }
    return false
  }

  async submitAndWait({
    jobType,
    buildContext,
    params = {},
    expectedPobVersion = null,
    taskKind = 'analyze',
    batchInfo = null,
    persistContext = null,
    onProgress = null,
    onStageResult = null,
    signal = null,
    maxCreateRetries = 3
  }) {
    let idempotencyKey = makeIdempotencyKey(jobType)
    let activeBuildContext = buildContext
    let activePersistContext = persistContext
    let skillPartFallbackApplied = false
    const makeBody = () => ({
      jobType,
      idempotencyKey,
      expectedPobVersion: expectedPobVersion || null,
      buildContext: activeBuildContext,
      params
    })

    let created = null
    let attempt = 0
    const maxAttempts = Math.max(1, 1 + Math.max(0, Number(maxCreateRetries) || 0))
    while (true) {
      if (signal?.aborted) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
      }
      attempt += 1
      try {
        created = await this.client.createJob(makeBody(), { idempotencyKey, signal })
        break
      } catch (err) {
        if (signal?.aborted || err?.code === ADVISOR_ERROR_CODES.CANCELLED) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
        }
        if (
          !skillPartFallbackApplied &&
          activeBuildContext &&
          Object.prototype.hasOwnProperty.call(activeBuildContext, 'mainSkillPart') &&
          this.isUnsupportedSkillPartServerError(err)
        ) {
          skillPartFallbackApplied = true
          const { mainSkillPart: _omitted, ...compatBuildContext } = activeBuildContext
          activeBuildContext = compatBuildContext
          if (activePersistContext && typeof activePersistContext === 'object') {
            activePersistContext = {
              ...activePersistContext,
              manualMainSkillPart: null,
              manualMainSkillPartBinding: null,
              skillPartUnsupportedByServer: true
            }
          }
          idempotencyKey = makeIdempotencyKey(jobType)
          attempt = Math.max(0, attempt - 1)
          onProgress?.({
            mode: 'online',
            jobType,
            taskKind,
            jobStatus: 'queued',
            phase: 'queued',
            stage: 'queued',
            percent: 5,
            message: '当前在线 PoB 服务端暂不支持技能形态切换，已自动回退默认形态继续计算…',
            timestamp: this.now()
          })
          continue
        }
        if (!isTransientNetworkError(err) || attempt >= maxAttempts) {
          throw err
        }
        const retrySec = Number(err?.details?.retryAfter)
        const backoffMs = Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(15_000, Math.round(retrySec * 1000))
          : Math.min(8_000, Math.max(100, Math.round(this.pollIntervalMs * Math.pow(1.5, attempt - 1))))
        onProgress?.({
          mode: 'online',
          jobType,
          taskKind,
          jobStatus: 'queued',
          phase: 'queued',
          stage: 'queued',
          percent: 4,
          reconnecting: true,
          batch: batchInfo || null,
          message: `提交任务遇网络抖动，正在复用同幂等键重试（第 ${attempt}/${maxAttempts - 1} 次）…`,
          timestamp: this.now()
        })
        await sleepAbortable(backoffMs, signal)
      }
    }

    const result = await this.attachAndWaitForJob({
      jobId: created.jobId,
      jobToken: created.jobToken,
      jobType,
      taskKind,
      initialJob: created,
      batchInfo,
      persistContext: activePersistContext,
      onProgress,
      onStageResult,
      signal
    })
    if (skillPartFallbackApplied && result && typeof result === 'object') {
      return { ...result, skillPartUnsupportedByServer: true }
    }
    return result
  }

  async runFullAnalysis({
    xml,
    configOverrides = {},
    activateUtilityFlasks = null,
    autoSelectMainSkill = false,
    mainSocketGroup = null,
    mainActiveSkill = null,
    mainSkillPart = null,
    skillOverrides = [],
    fullDpsGroupIndices = null,
    minionConfig = null,
    mercenaryConfig = null,
    objective = 'balanced',
    stages = ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'],
    smartConfig = null,
    limits = { anoints: 12, passives: 8 },
    expectedPobVersion = null,
    taskKind = 'analyze',
    persistContext = null,
    onProgress = null,
    onStageResult = null,
    signal = null
  }) {
    const buildContext = buildSanitizedOnlineBuildContext({
      xml,
      configOverrides,
      activateUtilityFlasks,
      autoSelectMainSkill,
      mainSocketGroup,
      mainActiveSkill,
      mainSkillPart,
      skillOverrides,
      fullDpsGroupIndices,
      minionConfig,
      mercenaryConfig
    })

    const sanitizedSmartConfig = smartConfig && typeof smartConfig === 'object'
      ? {
          ...smartConfig,
          userOverrides: sanitizeConfigOverrides(smartConfig.userOverrides || {})
        }
      : null

    const finalPayload = await this.submitAndWait({
      jobType: 'full_analysis',
      buildContext,
      expectedPobVersion,
      taskKind,
      persistContext,
      params: {
        objective,
        stages,
        ...(sanitizedSmartConfig ? { smartConfig: sanitizedSmartConfig } : {}),
        ...(limits ? { limits } : {})
      },
      onProgress,
      onStageResult,
      signal
    })

    return {
      stages: finalPayload?.result?.stages || {},
      version: finalPayload?.version || null,
      metrics: finalPayload?.metrics || null,
      completedStages: finalPayload?.completedStages || [],
      ...(finalPayload?.skillPartUnsupportedByServer ? { skillPartUnsupportedByServer: true } : {})
    }
  }

  async loadBuildXml(params, { expectedPobVersion = null, onProgress = null, signal = null } = {}) {
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const finalPayload = await this.submitAndWait({
      jobType: 'load_build',
      buildContext,
      expectedPobVersion: expectedPobVersion || null,
      taskKind: 'reference',
      params: {},
      onProgress,
      signal
    })
    return finalPayload?.result
  }

  async evaluatePatches(params, { expectedPobVersion = null, persistContext = null, onProgress = null, signal = null } = {}) {
    const lockedVersion = await this.resolveLockedPobVersion(expectedPobVersion, { signal })
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const patches = sanitizePatchesForOnline(params?.patches || [], { maxCount: 32 })
    if (!patches.length) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '请至少选择 1 项优化方案进行组合试算')
    }
    const finalPayload = await this.submitAndWait({
      jobType: 'evaluate_patches',
      buildContext,
      expectedPobVersion: lockedVersion,
      taskKind: 'bundle',
      persistContext,
      params: {
        patches,
        includeXml: Boolean(params?.includeXml)
      },
      onProgress,
      signal
    })
    return finalPayload?.result
  }

  async screenSlotUniques(params, { expectedPobVersion = null, onProgress = null, signal = null } = {}) {
    const lockedVersion = await this.resolveLockedPobVersion(expectedPobVersion, { signal })
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const limit = Math.min(10, Math.max(1, Math.floor(Number(params?.limit) || 3)))
    const finalPayload = await this.submitAndWait({
      jobType: 'screen_slot_uniques',
      buildContext,
      expectedPobVersion: lockedVersion,
      taskKind: 'trade',
      params: {
        slotName: String(params?.slotName || '').trim(),
        objective: params?.objective || 'balanced',
        limit
      },
      onProgress,
      signal
    })
    return finalPayload?.result
  }

  async evaluateCandidateItems(params, {
    expectedPobVersion = null,
    taskKind = 'trade',
    onProgress = null,
    signal = null
  } = {}) {
    const lockedVersion = await this.resolveLockedPobVersion(expectedPobVersion, { signal })
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const rawCandidates = Array.isArray(params?.candidates) ? params.candidates : []
    if (!rawCandidates.length) {
      return { before: null, results: [] }
    }

    // Anonymize candidate IDs and sanitize rawText (never send seller info or Unique IDs)
    const sanitizedEntries = []
    const skippedResults = []
    for (let i = 0; i < rawCandidates.length; i++) {
      const cand = rawCandidates[i]
      const origId = String(cand?.id ?? `item_${i}`)
      try {
        const cleanRawText = sanitizeRawItemText(cand?.rawText)
        sanitizedEntries.push({
          origId,
          anonId: `c_${i}`,
          slotName: cand?.slotName || undefined,
          addNodeId: cand?.addNodeId != null ? Number(cand.addNodeId) : undefined,
          rawText: cleanRawText
        })
      } catch (err) {
        skippedResults.push({
          id: origId,
          slotName: cand?.slotName || params?.slotName || '',
          ok: false,
          error: err?.message || '物品文本超出在线计算大小上限'
        })
      }
    }

    if (!sanitizedEntries.length) {
      return { before: null, results: skippedResults }
    }

    const batchSize = Math.min(20, Math.max(1, this.maxTradeBatchSize))
    const batches = []
    for (let offset = 0; offset < sanitizedEntries.length; offset += batchSize) {
      batches.push(sanitizedEntries.slice(offset, offset + batchSize))
    }

    const allResults = [...skippedResults]
    let baseBefore = null
    let processedItems = 0
    const totalItems = sanitizedEntries.length

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      if (signal?.aborted) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '在线计算已取消')
      }
      const batchEntries = batches[bIdx]
      const origIdByAnon = new Map(batchEntries.map(e => [e.anonId, e.origId]))
      const batchInfo = {
        current: bIdx + 1,
        total: batches.length,
        batchSize: batchEntries.length,
        processedItems,
        totalItems,
        waitingNextBatch: bIdx > 0
      }

      if (bIdx > 0) {
        onProgress?.({
          mode: 'online',
          jobType: 'evaluate_candidates',
          taskKind,
          jobStatus: 'queued',
          phase: 'trade-batch-wait',
          stage: 'queued',
          percent: Math.round((processedItems / totalItems) * 100),
          message: `第 ${bIdx}/${batches.length} 批试算完成，正在将第 ${bIdx + 1}/${batches.length} 批提交至队列末尾等待…`,
          batch: batchInfo,
          timestamp: this.now()
        })
      }

      const finalPayload = await this.submitAndWait({
        jobType: 'evaluate_candidates',
        buildContext,
        expectedPobVersion: lockedVersion,
        taskKind,
        batchInfo,
        params: {
          ...(params?.slotName ? { slotName: String(params.slotName) } : {}),
          ...(params?.addNodeId != null ? { addNodeId: Number(params.addNodeId) } : {}),
          batchIndex: bIdx + 1,
          batchTotal: batches.length,
          candidates: batchEntries.map(e => ({
            id: e.anonId,
            rawText: e.rawText,
            ...(e.slotName ? { slotName: e.slotName } : {}),
            ...(Number.isFinite(e.addNodeId) ? { addNodeId: e.addNodeId } : {})
          }))
        },
        onProgress,
        signal
      })

      const resObj = finalPayload?.result || {}
      if (!baseBefore && resObj.before) baseBefore = resObj.before
      for (const item of resObj.results || []) {
        allResults.push({
          ...item,
          id: origIdByAnon.get(item.id) ?? item.id
        })
      }
      processedItems += batchEntries.length
    }

    return { before: baseBefore, results: allResults }
  }

  async evaluateReferenceDiffBatch(params, { expectedPobVersion = null, onProgress = null, signal = null } = {}) {
    const lockedVersion = await this.resolveLockedPobVersion(expectedPobVersion, { signal })
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const slotCandidates = []
    for (const c of (Array.isArray(params?.slotCandidates) ? params.slotCandidates : []).slice(0, 30)) {
      try {
        slotCandidates.push({
          id: String(c.id || ''),
          slotName: String(c.slotName || ''),
          rawText: sanitizeRawItemText(c.rawText),
          ...(typeof c.activate === 'boolean' ? { activate: c.activate } : {})
        })
      } catch {
        // Skip individual oversized or empty reference item rather than aborting entire reference diff
      }
    }
    const jewelDiffs = []
    for (const j of (Array.isArray(params?.jewelDiffs) ? params.jewelDiffs : []).slice(0, 25)) {
      try {
        jewelDiffs.push({
          id: String(j.id || ''),
          slotName: String(j.slotName || ''),
          ...(j.socketNodeId != null ? { socketNodeId: Number(j.socketNodeId) } : {}),
          rawText: sanitizeRawItemText(j.rawText)
        })
      } catch {
        // Skip individual oversized or empty reference jewel rather than aborting entire reference diff
      }
    }
    const gemUpgrades = (Array.isArray(params?.gemUpgrades) ? params.gemUpgrades : [])
      .slice(0, 20)

    const finalPayload = await this.submitAndWait({
      jobType: 'evaluate_reference_diff',
      buildContext,
      expectedPobVersion: lockedVersion,
      taskKind: 'reference',
      params: {
        objective: params?.objective || 'balanced',
        slotCandidates,
        jewelDiffs,
        mainSupportSwap: params?.mainSupportSwap || null,
        anointNodeName: params?.anointNodeName || '',
        gemUpgrades
      },
      onProgress,
      signal
    })
    return finalPayload?.result
  }

  async evaluateMultiPatchBundles(params, { expectedPobVersion = null, onProgress = null, signal = null } = {}) {
    const lockedVersion = await this.resolveLockedPobVersion(expectedPobVersion, { signal })
    const buildContext = buildSanitizedOnlineBuildContext(params)
    const bundles = (Array.isArray(params?.bundles) ? params.bundles : [])
      .slice(0, 20)
      .map(b => ({
        id: String(b.id || ''),
        patches: sanitizePatchesForOnline(b.patches || [], { maxCount: 6 })
      }))
      .filter(b => b.id && b.patches.length > 0)
    if (!bundles.length) {
      return { results: [], elapsedMs: 0 }
    }
    const finalPayload = await this.submitAndWait({
      jobType: 'evaluate_multi_bundles',
      buildContext,
      expectedPobVersion: lockedVersion,
      taskKind: 'reference',
      params: {
        objective: params?.objective || 'balanced',
        bundles
      },
      onProgress,
      signal
    })
    return finalPayload?.result
  }

  async cancelActiveJob({ timeoutMs = 2500, expectedJobId = '' } = {}) {
    const current = this.activeJob || await this.readPersistedActiveJob()
    const targetJobId = expectedJobId || current?.jobId || ''
    if (this.activeJob && (!targetJobId || this.activeJob.jobId === targetJobId)) {
      this.activeJob = null
    }
    await this.clearPersistedActiveJob(targetJobId)
    if (!current?.jobId || !current?.jobToken || !this.client) {
      return { cancelled: false }
    }
    if (expectedJobId && current.jobId !== expectedJobId) {
      return { cancelled: false }
    }
    try {
      await this.client.cancelJob(current.jobId, current.jobToken, { timeoutMs })
      return { cancelled: true, jobId: current.jobId }
    } catch {
      return { cancelled: false, jobId: current.jobId }
    }
  }

  async dispose() {
    await this.cancelActiveJob({ timeoutMs: 2500 })
  }
}
