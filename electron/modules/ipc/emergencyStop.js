/** 全局紧急停止 IPC：组合所有会产生游戏输入的自动化停止入口。 */

import { ipcMain } from 'electron'
import { EmergencyStopCoordinator } from '../automation/emergencyStop.js'
import { stopCurrentScript } from './python.js'
import { stopBagStashAutomation, stopBatchInventoryScan } from './bag.js'
import { stopPotionAutomation, stopLoopAutomation, stopPortalAutomation, stopMechanicRollerAutomation } from './combat.js'
import { getElevatedAutomation } from '../elevatedAutomation/index.js'

function managerAction(id, label, manager, activeStatuses = ['running']) {
  return {
    id,
    label,
    stop: async reason => {
      const status = manager?.getStatus?.()?.status
      if (!activeStatuses.includes(status)) return { success: true, stopped: false }
      const result = await manager.stop(reason)
      if (result?.success === false) return result
      return { success: true, stopped: true }
    }
  }
}

export function createEmergencyStopCoordinator({
  chaosRecipe,
  stashPickup,
  junfeng,
  bestiary,
  faustus,
  mapTracker,
  sanctum,
  includeResidentElevated = false,
  preserveResidentOperationIds = []
}) {
  const stopElevatedHost = () => {
    const broker = getElevatedAutomation()
    if (!broker) return { success: true, stopped: false }
    const excludeOperationIds = Array.isArray(preserveResidentOperationIds)
      ? preserveResidentOperationIds.filter(Boolean)
      : []
    if (includeResidentElevated) {
      return broker.stopAll?.({
        includeResident: true,
        ...(excludeOperationIds.length > 0 ? { excludeOperationIds } : {})
      }) || { success: true, stopped: false }
    }
    if (typeof broker.stopNonResident === 'function') {
      return broker.stopNonResident()
    }
    return broker.stopAll?.({ includeResident: false }) || { success: true, stopped: false }
  }
  return new EmergencyStopCoordinator([
    { id: 'script', label: '制作/地图', stop: stopCurrentScript },
    { id: 'bag-stash', label: '自动入库', stop: stopBagStashAutomation },
    { id: 'batch-inventory-scan', label: '批量背包扫描', stop: stopBatchInventoryScan },
    managerAction('stash-pickup', '仓库取件', stashPickup),
    managerAction('junfeng', '君锋镇取件', junfeng),
    managerAction('bestiary', '魔物园取件', bestiary),
    {
      id: 'faustus',
      label: '浮士德市集改价',
      stop: async reason => {
        const active = typeof faustus?.isAnyTaskActive === 'function'
          ? faustus.isAnyTaskActive()
          : ['preparing', 'running'].includes(faustus?.getStatus?.()?.status)
        if (!active) return { success: true, stopped: false }
        const result = await faustus.stop(reason)
        if (result?.success === false) return result
        return { success: true, stopped: true }
      }
    },
    managerAction('chaos-recipe', '混沌配方取件', chaosRecipe?.automation, ['running', 'paused']),
    { id: 'potion', label: '自动喝药', stop: stopPotionAutomation },
    { id: 'combat-loop', label: '主动触发', stop: stopLoopAutomation },
    { id: 'portal', label: '一键回城', stop: stopPortalAutomation },
    { id: 'mechanic-roller', label: '玩法洗词', stop: stopMechanicRollerAutomation },
    { id: 'sanctum', label: '圣所', stop: () => sanctum?.emergencyStop?.() || { success: true, stopped: false } }
  ], [
    { id: 'elevated-host', label: '高权限自动化 Host', stop: stopElevatedHost }
  ])
}

function assertMainWindowSender(event, getMainWindow) {
  const mainWindow = getMainWindow?.()
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('全局紧急停止只允许主窗口调用')
  }
}

export function triggerEmergencyStopFromShortcut({
  emergencyStop,
  shortcut = null,
  getMainWindow = null,
  mechanicFeedbackOverlay = null,
  reason = 'shortcut'
} = {}) {
  const broadcastResult = (payload) => {
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed?.() && !mainWindow.webContents?.isDestroyed?.()) {
      try {
        mainWindow.webContents.send('emergency-stop-result', payload)
      } catch {
        /* 窗口正在关闭时忽略广播异常 */
      }
    }
  }

  const isGameForeground = () => Boolean(shortcut?.getScopeState?.()?.gameForeground === true)

  const promise = Promise.resolve(emergencyStop.stopAll(reason)).then(
    (result) => {
      const normalized = {
        source: reason,
        success: result?.success !== false,
        stopped: Array.isArray(result?.stopped) ? result.stopped : [],
        failed: Array.isArray(result?.failed) ? result.failed : []
      }
      broadcastResult(normalized)
      if (isGameForeground()) {
        if (normalized.failed.length > 0) {
          const names = normalized.failed.map(item => item?.label || item?.id).filter(Boolean).join('、')
          mechanicFeedbackOverlay?.showGameNotice?.({
            tone: 'error',
            badge: '急停异常',
            title: '紧急停止部分失败',
            detail: names ? `未能停止：${names}` : '部分自动化任务未能正常停止',
            durationMs: 3200
          })
        } else if (normalized.stopped.length > 0) {
          const names = normalized.stopped.map(item => item?.label || item?.id).filter(Boolean).join('、')
          mechanicFeedbackOverlay?.showGameNotice?.({
            tone: 'info',
            badge: '已急停',
            title: '已执行紧急停止',
            detail: names ? `已停止：${names}` : '运行中的自动化任务已全部停止',
            durationMs: 2400
          })
        } else {
          mechanicFeedbackOverlay?.showGameNotice?.({
            tone: 'info',
            badge: '已急停',
            title: '已执行紧急停止',
            detail: '当前没有运行中的自动化任务',
            durationMs: 2000
          })
        }
      }
      return normalized
    },
    (error) => {
      const message = error?.message || String(error || '紧急停止失败')
      const normalized = {
        source: reason,
        success: false,
        stopped: [],
        failed: [{ id: 'emergency-stop', label: '紧急停止', error: message }]
      }
      broadcastResult(normalized)
      if (isGameForeground()) {
        mechanicFeedbackOverlay?.showGameNotice?.({
          tone: 'error',
          badge: '急停失败',
          title: '紧急停止执行失败',
          detail: message,
          durationMs: 3200
        })
      }
      throw error
    }
  )

  return { handled: true, promise }
}

export function registerEmergencyStopHandlers({ getMainWindow, ...dependencies }) {
  const coordinator = createEmergencyStopCoordinator(dependencies)
  ipcMain.handle('emergency-stop-all', (event) => {
    assertMainWindowSender(event, getMainWindow)
    return coordinator.stopAll('shortcut')
  })
  return coordinator
}
