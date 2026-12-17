import { createEventLineParser } from '../python/pythonEventProcess.js'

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

export const waitForDetectionStartup = (child, { timeoutMs = 5000, getFailureReason = () => '' } = {}) => {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout?.removeListener('data', parseStartupEvent)
      child.removeListener('error', handleError)
      child.removeListener('close', handleClose)
      if (error) reject(error)
      else resolve()
    }
    const parser = createEventLineParser((event) => {
      if (event.event === 'detection-state') finish()
      else if (event.event === 'detection-error') finish(new Error(event.reason || '检测器启动失败'))
    })
    const parseStartupEvent = (chunk) => parser(chunk)
    const handleError = (error) => finish(new Error(error?.message || '检测进程启动失败'))
    const handleClose = (code) => finish(new Error(getFailureReason(code) || describeDetectionExit({ code })))
    const timer = setTimeout(() => finish(new Error('检测进程启动超时，未收到运行状态')), timeoutMs)

    child.stdout?.on('data', parseStartupEvent)
    child.once('error', handleError)
    child.once('close', handleClose)
  })
}


export const hasEnabledBlacklistRules = (blacklist = []) => {
  if (!Array.isArray(blacklist)) return false
  return blacklist.some((rule) => rule && rule.enabled !== false && String(rule.keyword || '').trim().length > 0)
}

export const canUseDirectClickStash = ({
  speedMode = 'adaptive',
  forceUniqueStash = false,
  blacklist = [],
  statisticsCollectionActive = false,
  emptySlotModelAvailable = false
} = {}) => (
  speedMode === 'adaptive' &&
  Boolean(emptySlotModelAvailable) &&
  !forceUniqueStash &&
  !statisticsCollectionActive &&
  !hasEnabledBlacklistRules(blacklist)
)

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
