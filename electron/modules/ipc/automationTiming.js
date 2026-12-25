import { ipcMain } from 'electron'
import { normalizeAutomationTiming } from '../../../shared/operationDelay.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { updateBagAutomationTiming } from './bag.js'

let appliedTiming = normalizeAutomationTiming()

export function getAppliedAutomationTiming() {
  return structuredClone(appliedTiming)
}

export function registerAutomationTimingHandlers({
  stashPickup,
  junfeng,
  bestiary,
  chaosRecipe,
  updateCombatTiming,
  speedProfileService = sharedAutomationSpeedProfileService
} = {}) {
  const apply = async (timing) => {
    updateBagAutomationTiming(timing)
    stashPickup?.setRuntime(timing)
    junfeng?.setRuntime(timing)
    bestiary?.setRuntime(timing)
    const control = chaosRecipe?.control
    if (control) control.setRuntime({ ...control.runtime, ...timing, enabled: control.enabled })
    await updateCombatTiming?.(timing)
  }

  ipcMain.handle('automation-timing-update', async (_event, value = {}) => {
    const previous = appliedTiming
    const timing = normalizeAutomationTiming(value)
    try {
      await apply(timing)
      appliedTiming = timing
      return { success: true, timing }
    } catch (error) {
      try {
        await apply(previous)
      } catch (rollbackError) {
        console.warn('[automation-timing] 回滚时序失败:', rollbackError?.message || rollbackError)
      }
      return { success: false, error: error.message || String(error), timing: previous }
    }
  })

  ipcMain.handle('automation-speed-profile-get', async () => {
    const snapshot = speedProfileService.getSnapshot()
    return { success: true, ...snapshot }
  })

  ipcMain.handle('automation-speed-profile-reset', async () => {
    const snapshot = speedProfileService.reset()
    return { success: true, ...snapshot }
  })
}
