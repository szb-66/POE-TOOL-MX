import { createEventLineParser } from '../python/pythonEventProcess.js'
import { hasEnabledBagBlacklistRules } from '../../../shared/bagConfig.js'

export { createEventLineParser }

export class BagSessionController {
  constructor() {
    this.ready = false
    this.foreground = false
    this.stashing = false
  }

  setReady(ready, foreground = true) {
    this.ready = Boolean(ready)
    this.foreground = Boolean(foreground)
  }

  beginManual() {
    if (!this.ready) return { success: false, error: '入库目标和背包尚未同时识别成功' }
    if (!this.foreground) return { success: false, error: '游戏窗口当前不在前台' }
    if (this.stashing) return { success: false, error: '入库正在进行中' }
    this.stashing = true
    return { success: true }
  }

  finishStash() {
    this.stashing = false
  }

  reset() {
    this.ready = false
    this.foreground = false
    this.stashing = false
  }
}

export const describeDetectionExit = ({ code, terminalReason = '', stderr = '', spawnError = '' } = {}) => {
  const detail = String(terminalReason || spawnError || stderr || '').trim()
  if (detail) return detail
  if (code === 0) return 'process-ended'
  return Number.isInteger(code) ? `检测进程异常退出（退出码 ${code}）` : '检测进程异常退出'
}

export const DETECTION_STARTUP_TIMEOUT_CODE = 'DETECTION_STARTUP_TIMEOUT'

export const waitForDetectionStartup = (
  child,
  {
    timeoutMs = 8000,
    progressTimeoutMs = null,
    getFailureReason = () => ''
  } = {}
) => {
  return new Promise((resolve, reject) => {
    if ((child.exitCode !== null && child.exitCode !== undefined) || child.signalCode) {
      reject(new Error(getFailureReason(child.exitCode) || describeDetectionExit({ code: child.exitCode })))
      return
    }
    const baseTimeoutMs = Math.max(1, Number(timeoutMs) || 8000)
    const effectiveProgressTimeoutMs = (
      progressTimeoutMs !== null && Number.isFinite(Number(progressTimeoutMs))
    )
      ? Math.max(baseTimeoutMs, Number(progressTimeoutMs))
      : (baseTimeoutMs >= 1000 ? Math.max(baseTimeoutMs, 15000) : baseTimeoutMs)
    const maxStallCompensationMs = Math.min(Math.max(baseTimeoutMs, 5000), 10000)
    let settled = false
    let timer = null
    let drainImmediate = null
    let progressExtended = false
    let stallCompensatedMs = 0

    const clearPendingTimers = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (drainImmediate) {
        clearImmediate(drainImmediate)
        drainImmediate = null
      }
    }

    const finish = (error) => {
      if (settled) return
      settled = true
      clearPendingTimers()
      child.stdout?.removeListener('data', parseStartupEvent)
      child.removeListener('error', handleError)
      child.removeListener('close', handleClose)
      if (error) reject(error)
      else resolve()
    }

    const armTimer = (delayMs) => {
      clearPendingTimers()
      const waitMs = Math.max(1, Math.round(delayMs))
      const expectedAt = Date.now() + waitMs
      timer = setTimeout(() => {
        timer = null
        const lagMs = Math.max(0, Date.now() - expectedAt)
        // libuv 先执行 Timers 再执行 Poll；让出一个 check 轮次，确保已到达 stdout 管道的
        // detection-state / detection-error 或 close 事件先被消费，避免主线程卡顿后误杀健康进程。
        drainImmediate = setImmediate(() => {
          drainImmediate = null
          if (settled) return
          const stallThresholdMs = Math.max(50, Math.min(250, Math.floor(baseTimeoutMs / 2)))
          if (lagMs >= stallThresholdMs && stallCompensatedMs < maxStallCompensationMs) {
            const grantMs = Math.min(lagMs, maxStallCompensationMs - stallCompensatedMs)
            stallCompensatedMs += grantMs
            armTimer(grantMs)
            return
          }
          finish(Object.assign(
            new Error('检测进程启动超时，未收到运行状态'),
            { code: DETECTION_STARTUP_TIMEOUT_CODE }
          ))
        })
      }, waitMs)
    }

    const parser = createEventLineParser((event) => {
      if (event.event === 'detection-state') finish()
      else if (event.event === 'detection-error') {
        const failureCode = String(event.failureCode || event.code || '').trim()
        const configurationIssueId = String(event.configurationIssueId || '').trim()
        finish(Object.assign(
          new Error(event.reason || '检测器启动失败'),
          failureCode ? { code: failureCode, failureCode } : {},
          configurationIssueId ? { configurationIssueId } : {}
        ))
      } else if (event.event === 'detection-starting' && !progressExtended) {
        progressExtended = true
        if (effectiveProgressTimeoutMs > baseTimeoutMs) {
          armTimer(effectiveProgressTimeoutMs)
        }
      }
    })
    const parseStartupEvent = (chunk) => parser(chunk)
    const handleError = (error) => finish(new Error(error?.message || '检测进程启动失败'))
    const handleClose = (code) => finish(new Error(getFailureReason(code) || describeDetectionExit({ code })))

    armTimer(baseTimeoutMs)
    child.stdout?.on('data', parseStartupEvent)
    child.once('error', handleError)
    child.once('close', handleClose)
  })
}


export const hasEnabledBlacklistRules = (blacklist = []) => hasEnabledBagBlacklistRules(blacklist)

export const DEFAULT_EMPTY_SLOT_THRESHOLD = 0.98
export const DEFAULT_TAIL_EMPTY_SLOT_THRESHOLD = 0.85

export const buildStashRunSnapshot = (latestConfig = {}, {
  localizationSnapshot = null,
  itemFootprints = {},
  emptySlotWeightsPath = '',
  emptySlotThreshold = DEFAULT_EMPTY_SLOT_THRESHOLD,
  tailEmptySlotThreshold = DEFAULT_TAIL_EMPTY_SLOT_THRESHOLD,
  statisticsCollectionActive = false,
  environmentKey = 'default',
  adaptiveProfile = null
} = {}) => {
  const frozen = structuredClone(latestConfig || {})
  const speedMode = frozen.speed_mode === 'fixed' ? 'fixed' : 'adaptive'
  frozen.speed_mode = speedMode
  frozen.visual_occupancy_enabled = Boolean(frozen.visual_occupancy_enabled ?? frozen.visualOccupancyEnabled)
  frozen.statistics_collection_active = Boolean(statisticsCollectionActive)
  frozen.environment_key = String(environmentKey || 'default')
  frozen.adaptive_profile = adaptiveProfile && typeof adaptiveProfile === 'object' ? structuredClone(adaptiveProfile) : null
  frozen.localizationSnapshot = localizationSnapshot
  frozen.inventory = {
    ...(frozen.inventory || {}),
    itemFootprints
  }
  const threshold = Number.isFinite(Number(emptySlotThreshold)) ? Number(emptySlotThreshold) : DEFAULT_EMPTY_SLOT_THRESHOLD
  const tailThreshold = Number.isFinite(Number(tailEmptySlotThreshold)) ? Number(tailEmptySlotThreshold) : DEFAULT_TAIL_EMPTY_SLOT_THRESHOLD
  frozen.emptySlotModel = emptySlotWeightsPath
    ? { weightsPath: String(emptySlotWeightsPath), threshold, tailThreshold }
    : { weightsPath: '', threshold, tailThreshold }
  return frozen
}
