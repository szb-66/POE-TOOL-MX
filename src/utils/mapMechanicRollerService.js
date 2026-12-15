import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { canUseGameInput } from './serverContext.js'
import { ensureGameLanguageSubscription } from './gameLanguageState.js'
import { getActiveMechanicPreset, validateMechanicPreset } from '../../shared/mapMechanicRoller.js'

let removeMechanicStatusListener = null

export async function initMapMechanicRoller() {
  ensureGameLanguageSubscription()
  const store = useMapMechanicRollerStore()
  if (!removeMechanicStatusListener) {
    removeMechanicStatusListener = electronApi.combat.onMechanicRollerStatus?.(payload => {
      store.applyStatus(payload)
    }) || null
  }
  try {
    const current = await electronApi.combat.getMechanicRollerStatus?.()
    if (current) store.applyStatus(current)
  } catch {
    // 非 Electron 或初始化阶段忽略
  }
}

export function disposeMapMechanicRoller() {
  removeMechanicStatusListener?.()
  removeMechanicStatusListener = null
}

export async function startMapMechanicRoller({ silent = false } = {}) {
  if (!canUseGameInput('combat')) {
    if (!silent) ElMessage.warning('当前服务器暂未开放玩法洗词')
    return false
  }
  const store = useMapMechanicRollerStore()
  const settings = useSettingsStore()
  const preset = getActiveMechanicPreset(store.config)
  const check = validateMechanicPreset(preset)
  if (!check.isValid) {
    if (!silent) ElMessage.warning(check.errors[0])
    return false
  }
  const result = await electronApi.combat.startMechanicRoller({
    config: JSON.parse(JSON.stringify(store.config)),
    preset: JSON.parse(JSON.stringify(preset)),
    automationTiming: {
      operationDelayMs: settings.operationDelayMs,
      fixedTiming: settings.fixedTiming
    }
  })
  if (!result?.success) {
    const msg = result?.error?.message || result?.error || '启动玩法洗词失败'
    store.applyStatus({ status: 'idle', event: 'error', error: msg })
    if (!silent) ElMessage.error(msg)
    return false
  }
  if (result.status) store.applyStatus(result.status)
  if (!silent) ElMessage.success('玩法自动洗词已启动')
  return true
}

export async function stopMapMechanicRoller({ silent = false } = {}) {
  const store = useMapMechanicRollerStore()
  const result = await electronApi.combat.stopMechanicRoller()
  if (!result?.success) {
    const msg = result?.error?.message || result?.error || '停止玩法洗词失败'
    if (!silent) ElMessage.error(msg)
    return false
  }
  store.applyStatus({ status: 'idle', event: 'stopped', lastStopCode: 'user_stopped', lastStopReason: '已手动停止' })
  if (!silent && result.stopped) ElMessage.info('玩法自动洗词已停止')
  return true
}

export async function toggleMapMechanicRoller() {
  const store = useMapMechanicRollerStore()
  if (store.running) {
    return stopMapMechanicRoller()
  }
  return startMapMechanicRoller()
}

export async function probeMapMechanicCard({ silent = false } = {}) {
  const store = useMapMechanicRollerStore()
  if (store.probing) return false
  store.probing = true
  try {
    const preset = getActiveMechanicPreset(store.config)
    const result = await electronApi.combat.probeMechanicRoller({
      config: JSON.parse(JSON.stringify(store.config)),
      preset: JSON.parse(JSON.stringify(preset || {}))
    })
    store.applyProbeResult(result)
    if (!result?.success) {
      const msg = result?.error?.message || result?.error || '单次识别失败'
      if (!silent) ElMessage.warning(msg)
      return false
    }
    if (!silent) {
      if (result.observation?.found) {
        ElMessage.success('已完成单次识别，结果已更新到下方回显区')
      } else {
        ElMessage.warning('未在当前画面检测到地图玩法卡片')
      }
    }
    return true
  } catch (error) {
    if (!silent) ElMessage.error(`单次识别异常：${error?.message || error}`)
    return false
  } finally {
    store.probing = false
  }
}
