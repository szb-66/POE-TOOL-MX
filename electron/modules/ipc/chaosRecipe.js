import { ipcMain } from 'electron'
import { CHAOS_ERROR_CODES, ChaosRecipeError, serializeChaosError } from '../chaosRecipe/errors.js'
import { resolveStashGridLayout } from '../chaosRecipe/layout.js'
import { selectAllSingleRecipeItems } from '../chaosRecipe/engine.js'

const ok = (data = {}) => ({ success: true, data })
const runtimePlanRequest = (runtime = {}) => ({
  recipeId: runtime.activeRecipeId || runtime.recipeId || 'chaos',
  setCount: runtime.targetSetCount ?? runtime.setCount ?? 1,
  itemIds: runtime.selectedItemIds || runtime.itemIds || [],
  calibration: runtime.calibration
})
const planMessage = (plan) => plan.kind === 'single'
  ? `${plan.selectedItemCount} 件 · 预计 ${plan.rewardTotal} ${plan.recipeLabel}`
  : `${plan.setCount} 套 · 预计 ${plan.rewardTotal} ${plan.recipeLabel}`

export function registerChaosRecipeHandlers(service, window, shared = {}) {
  const interfaceDetection = shared.interfaceDetection
  const featureUsage = shared.featureUsage || null
  const onboardingTelemetry = shared.onboardingTelemetry || null
  const control = service.control
  const recordChaosRecipeUsage = () => {
    try { featureUsage?.record?.({ featureId: 'chaos_recipe' }) } catch { /* ignore telemetry failure */ }
  }
  const invoke = (handler) => async (_event, ...args) => {
    try {
      return ok(await handler(...args))
    } catch (error) {
      if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
        try { onboardingTelemetry?.recordError?.('RATE_LIMITED') } catch { /* ignore telemetry failure */ }
      }
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
        await service.expireSession().catch(() => service.clear())
      }
      return { success: false, error: serializeChaosError(error) }
    }
  }

  ipcMain.handle('chaos-recipe-list-tabs', invoke((league) => service.listTabs(league)))
  ipcMain.handle('chaos-recipe-refresh', invoke(async (request) => {
    const result = await service.refresh(request || {})
    recordChaosRecipeUsage()
    return result
  }))
  ipcMain.handle('chaos-recipe-get-snapshot', invoke(() => service.getSnapshot()))

  ipcMain.handle('chaos-recipe-pick-grid-region', invoke(async () => {
    const result = await window.pickScreenRegion({
      purpose: 'chaos-recipe-grid',
      title: '框选完整的仓库网格区域',
      hint: '贴近目标仓库网格外边框，从左上角拖到右下角，包含全部格子，按 Esc 取消',
      minimumSize: { width: 200, height: 200 },
      captureImage: false
    })
    if (result?.canceled) return result
    if (result?.success === false) throw Object.assign(new Error(result.error?.message || '框选失败'), { code: result.error?.code })
    return {
      canceled: false,
      region: result.selectedRegion,
      displayId: result.displayId,
      scaleFactor: result.scaleFactor,
      displayPhysicalBounds: result.displayPhysicalBounds,
      capturedAt: new Date().toISOString()
    }
  }))

  ipcMain.handle('chaos-recipe-open-overlay', invoke((request, legacyCalibration) => {
    const plan = service.createPlan(
      typeof request === 'object' ? request : { setCount: request, calibration: legacyCalibration }
    )
    const tab = plan.tabs[0]
    const calibration = typeof request === 'object' ? request.calibration : legacyCalibration
    const { region } = resolveStashGridLayout(tab, calibration)
    service.overlay.create({
      region,
      tabId: tab.tabId,
      tabName: tab.tabName,
      columns: tab.columns,
      items: tab.items,
      status: 'preview',
      recipeId: plan.recipeId,
      recipeLabel: plan.recipeLabel,
      message: planMessage(plan)
    })
    return plan
  }))
  ipcMain.handle('chaos-recipe-close-overlay', invoke(() => {
    service.overlay.close()
    return { closed: true }
  }))
  ipcMain.handle('chaos-recipe-overlay-state', invoke(() => service.overlay.getState()))

  ipcMain.handle('chaos-recipe-automation-start', invoke(async (request = {}) => {
    const plan = service.createPlan(request)
    const result = await service.automation.start(plan, {
      calibration: request.calibration,
      templates: request.templates,
      matchThreshold: request.matchThreshold,
      timingMode: request.timingMode,
      operationDelayMs: request.operationDelayMs,
      fixedTiming: request.fixedTiming
    })
    recordChaosRecipeUsage()
    return result
  }))
  ipcMain.handle('chaos-recipe-automation-pause', invoke(() => service.automation.pause()))
  ipcMain.handle('chaos-recipe-automation-resume', invoke(() => service.automation.resume()))
  ipcMain.handle('chaos-recipe-automation-stop', invoke(() => service.automation.stop()))
  ipcMain.handle('chaos-recipe-automation-status', invoke(() => service.automation.getStatus()))

  ipcMain.handle('chaos-recipe-runtime-update', invoke(async (runtime = {}) => {
    if (!runtime.enabled) {
      interfaceDetection?.unregisterConsumer('chaos-recipe')
      return control?.setRuntime({ ...runtime, enabled: false }) || { enabled: false }
    }
    const templates = runtime.templates || {}
    if (!templates.stashTitle || !templates.inventoryTitle) {
      throw new Error('请先在设置页配置仓库和背包标题模板')
    }
    if (!interfaceDetection) throw new Error('公共界面检测服务未初始化')
    const detectionConfig = {
      active_targets: ['inventory', 'stash'],
      templates: {
        stash_title: String(templates.stashTitle),
        inventory_title: String(templates.inventoryTitle),
        stash_region: templates.stashRegion || {},
        inventory_region: templates.inventoryRegion || {},
        ...(templates.stashCapture?.gameBounds ? { stash_capture_game_bounds: templates.stashCapture.gameBounds } : {}),
        ...(templates.inventoryCapture?.gameBounds ? { inventory_capture_game_bounds: templates.inventoryCapture.gameBounds } : {})
      },
      match_threshold: Number(runtime.matchThreshold ?? 0.8)
    }
    await interfaceDetection.registerConsumer('chaos-recipe', detectionConfig)
    return control?.setRuntime({ ...runtime, enabled: true }) || { enabled: true }
  }))
  ipcMain.handle('chaos-recipe-control-state', invoke(() => control?.getState() || { visible: false }))
  ipcMain.on('chaos-recipe-control-resize', (event, size = {}) => {
    if (!control?.window || control.window.isDestroyed() || control.window.webContents !== event.sender) return
    control.resizeToContent(size)
  })
  ipcMain.on('chaos-recipe-control-interactive-rects', (event, rects = []) => {
    if (!control?.window || control.window.isDestroyed() || control.window.webContents !== event.sender) return
    control.setInteractiveRects(event.sender.id, rects)
  })
  ipcMain.handle('chaos-recipe-control-refresh', invoke(async () => {
    const runtime = control?.runtime || {}
    const snapshot = await service.refresh({
      league: runtime.league,
      selectedTabIds: runtime.selectedTabIds,
      includeIdentified: runtime.includeIdentified,
      tabFolderStates: runtime.tabFolderStates?.[runtime.league] || {}
    })
    const selectedItemIdsByRecipe = selectAllSingleRecipeItems(snapshot)
    control?.setRuntime({
      ...runtime,
      selectedItemIdsByRecipe,
      selectedItemIds: selectedItemIdsByRecipe[runtime.activeRecipeId] || []
    })
    const mainWindow = window.getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chaos-recipe-snapshot-updated', snapshot)
    }
    recordChaosRecipeUsage()
    return snapshot
  }))
  ipcMain.handle('chaos-recipe-control-select-recipe', invoke((recipeId) => {
    const state = control?.selectRecipe(recipeId) || { visible: false }
    const mainWindow = window.getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chaos-recipe-control-recipe-selected', state.activeRecipeId)
    }
    return state
  }))
  ipcMain.handle('chaos-recipe-control-preview', invoke(() => {
    try {
      if (service.overlay.getState()?.status === 'preview') {
        service.overlay.close()
        return { closed: true }
      }
      const runtime = control?.runtime || {}
      const plan = service.createPlan(runtimePlanRequest(runtime))
      const tab = plan.tabs[0]
      const { region } = resolveStashGridLayout(tab, runtime.calibration)
      const created = service.overlay.create({
        region,
        tabId: tab.tabId,
        tabName: tab.tabName,
        columns: tab.columns,
        items: tab.items,
        status: 'preview',
        recipeId: plan.recipeId,
        recipeLabel: plan.recipeLabel,
        message: planMessage(plan)
      })
      if (!created) {
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.INVALID_REQUEST,
          '无法定位仓库区域，请重新校准仓库网格'
        )
      }
      return plan
    } finally {
      control?.sync()
    }
  }))
  ipcMain.handle('chaos-recipe-control-action', invoke(async () => {
    const status = service.automation.getStatus().status
    if (status === 'running') return service.automation.stop('overlay')
    if (status === 'paused') return service.automation.resume()
    const runtime = control?.runtime || {}
    const plan = service.createPlan(runtimePlanRequest(runtime))
    const result = await service.automation.start(plan, {
      calibration: runtime.calibration,
      templates: runtime.templates,
      matchThreshold: runtime.matchThreshold,
      timingMode: runtime.timingMode,
      operationDelayMs: runtime.operationDelayMs,
      fixedTiming: runtime.fixedTiming
    })
    recordChaosRecipeUsage()
    return result
  }))
  ipcMain.handle('interface-detection-state', invoke(() => interfaceDetection?.getState() || {}))
  ipcMain.handle('interface-detection-update-config', invoke((runtime = {}) => {
    const calibration = runtime.calibration || runtime.stashGridCalibration
    if (calibration && typeof calibration === 'object') {
      control?.setCalibration?.(calibration)
    }
    if (runtime.templatesChanged === false) {
      return interfaceDetection?.getState?.() || {}
    }
    const templates = runtime.templates || {}
    const matchThreshold = Number(runtime.matchThreshold ?? 0.8)
    control?.setDetectionConfig?.({ templates, matchThreshold })
    return interfaceDetection?.updateConfig({
      templates: {
        stash_title: String(templates.stashTitle || ''),
        inventory_title: String(templates.inventoryTitle || ''),
        junfeng_reward_title: String(templates.junfengRewardTitle || ''),
        allflame_receiver_title: String(templates.allflameReceiverTitle || ''),
        bestiary_bookmark_title: String(templates.bestiaryBookmarkTitle || ''),
        faustus_merchant_title: String(templates.faustusMerchantTitle || ''),
        stash_region: templates.stashRegion || {},
        inventory_region: templates.inventoryRegion || {},
        junfeng_reward_region: templates.junfengRewardRegion || {},
        allflame_receiver_region: templates.allflameReceiverRegion || {},
        bestiary_bookmark_region: templates.bestiaryBookmarkRegion || {},
        faustus_merchant_region: templates.faustusMerchantRegion || {},
        ...(templates.stashCapture?.gameBounds ? { stash_capture_game_bounds: templates.stashCapture.gameBounds } : {}),
        ...(templates.inventoryCapture?.gameBounds ? { inventory_capture_game_bounds: templates.inventoryCapture.gameBounds } : {}),
        ...(templates.junfengRewardCapture?.gameBounds ? { junfeng_reward_capture_game_bounds: templates.junfengRewardCapture.gameBounds } : {}),
        ...(templates.allflameReceiverCapture?.gameBounds ? { allflame_receiver_capture_game_bounds: templates.allflameReceiverCapture.gameBounds } : {}),
        ...(templates.bestiaryBookmarkCapture?.gameBounds ? { bestiary_bookmark_capture_game_bounds: templates.bestiaryBookmarkCapture.gameBounds } : {}),
        ...(templates.faustusMerchantCapture?.gameBounds ? { faustus_merchant_capture_game_bounds: templates.faustusMerchantCapture.gameBounds } : {})
      },
      match_threshold: Number(runtime.matchThreshold ?? 0.8)
    }) || {}
  }))
  ipcMain.on('chaos-recipe-control-move', (event, point = {}) => {
    if (!control?.window || control.window.isDestroyed() || control.window.webContents !== event.sender) return
    control.handleDrag(event.sender.id, point)
  })
}
