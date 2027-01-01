import { ipcMain } from 'electron'
import { normalizeGameActivationErrorCode } from '../window/activation.js'

const ok = data => ({ success: true, data })
const invoke = handler => async (_event, ...args) => {
  try { return ok(await handler(...args)) } catch (error) {
    return { success: false, error: {
      code: error.code || 'JUNFENG_ERROR',
      message: error.message || String(error),
      failureCode: error.failureCode || '',
      configurationIssueId: error.configurationIssueId || '',
      configurationIssues: Array.isArray(error.configurationIssues) ? error.configurationIssues : []
    } }
  }
}

export function registerJunfengHandlers(manager, window, { interfaceDetection, featureUsage = null } = {}) {
  ipcMain.handle('junfeng-runtime-update', invoke(async runtime => {
    const candidate = { ...manager.runtime, ...(runtime || {}) }
    if (!candidate.enabled) {
      manager.setRuntime(candidate)
      interfaceDetection?.unregisterConsumer('junfeng-highlight')
      if (manager.getStatus().status === 'running') manager.stop('disabled')
      return manager.getStatus()
    }
    const templates = candidate.templates || {}
    if (!templates.junfengRewardTitle) {
      throw Object.assign(new Error('请先配置君锋镇奖励标题模板'), { code: 'CONFIGURATION_REQUIRED', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.junfeng-reward-title' })
    }
    if (!templates.inventoryTitle) {
      throw Object.assign(new Error('请先配置背包标题模板'), { code: 'CONFIGURATION_REQUIRED', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.inventory-title' })
    }
    await interfaceDetection?.registerConsumer('junfeng-highlight', {
      active_targets: ['inventory', 'reward'],
      templates: {
        inventory_title: String(templates.inventoryTitle),
        junfeng_reward_title: String(templates.junfengRewardTitle),
        inventory_region: templates.inventoryRegion || {},
        junfeng_reward_region: templates.junfengRewardRegion || {},
        ...(templates.inventoryCapture?.gameBounds ? { inventory_capture_game_bounds: templates.inventoryCapture.gameBounds } : {}),
        ...(templates.junfengRewardCapture?.gameBounds ? { junfeng_reward_capture_game_bounds: templates.junfengRewardCapture.gameBounds } : {})
      },
      match_threshold: Number(candidate.matchThreshold ?? 0.8)
    })
    manager.setRuntime(candidate)
    return manager.getStatus()
  }))
  ipcMain.handle('junfeng-preview', invoke(() => manager.preview()))
  ipcMain.handle('junfeng-start', invoke(async () => {
    const result = await manager.start()
    try { featureUsage?.record?.({ featureId: 'junfeng_pickup' }) } catch { /* ignore telemetry failure */ }
    return result
  }))
  ipcMain.handle('junfeng-stop', invoke(() => manager.stop('user')))
  ipcMain.handle('junfeng-status', invoke(() => manager.getStatus()))
  ipcMain.handle('junfeng-pick-grid-region', invoke(async () => {
    const result = await window.pickScreenRegion({
      purpose: 'junfeng-grid',
      title: '框选君锋镇异界冒险地图物品收获面板的 12×11 网格',
      hint: '请先打开君锋镇异界冒险的地图物品收获面板，贴近下方 12×11 收获网格外边框从左上角拖到右下角（共 132 格），按 Esc 取消',
      grid: { columns: 12, rows: 11 },
      minimumSize: { width: 200, height: 200 },
      captureImage: false
    })
    if (result?.canceled) return result
    if (result?.success === false) {
      const code = normalizeGameActivationErrorCode(result.error?.code || result.code)
      throw Object.assign(new Error(result.error?.message || '框选失败'), code ? { code } : {})
    }
    return { canceled: false, region: result.selectedRegion, displayId: result.displayId, scaleFactor: result.scaleFactor,
      displayPhysicalBounds: result.displayPhysicalBounds, capturedAt: new Date().toISOString() }
  }))
}
