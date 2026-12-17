import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { canUseGameInput } from './serverContext.js'
import { ensureGameLanguageSubscription } from './gameLanguageState.js'
import {
  createMapMechanicRollerController,
  notifyMechanicRollerStopped,
  resolveMechanicStopToast
} from './mapMechanicRollerController.js'

const defaultController = createMapMechanicRollerController({
  combatApi: electronApi.combat,
  getStore: () => useMapMechanicRollerStore(),
  getSettings: () => useSettingsStore(),
  canUseGameInput,
  syncShortcuts: async () => {
    const { updateShortcuts } = await import('./scriptService.js')
    return updateShortcuts()
  },
  notifier: ElMessage,
  ensureLanguage: ensureGameLanguageSubscription
})

export {
  createMapMechanicRollerController,
  notifyMechanicRollerStopped,
  resolveMechanicStopToast
}

export const initMapMechanicRoller = (...args) => defaultController.initMapMechanicRoller(...args)
export const prewarmMapMechanicRoller = (...args) => defaultController.prewarmMapMechanicRoller(...args)
export const shutdownMapMechanicRoller = (...args) => defaultController.shutdownMapMechanicRoller(...args)
export const setMapMechanicRollerEnabled = (...args) => defaultController.setMapMechanicRollerEnabled(...args)
export const setMapMechanicCardButtonEnabled = (...args) => defaultController.setMapMechanicCardButtonEnabled(...args)
export const syncMapMechanicRollerRuntime = (...args) => defaultController.syncMapMechanicRollerRuntime(...args)
export const disposeMapMechanicRoller = (...args) => defaultController.disposeMapMechanicRoller(...args)
export const startMapMechanicRoller = (...args) => defaultController.startMapMechanicRoller(...args)
export const stopMapMechanicRoller = (...args) => defaultController.stopMapMechanicRoller(...args)
export const toggleMapMechanicRoller = (...args) => defaultController.toggleMapMechanicRoller(...args)
export const probeMapMechanicCard = (...args) => defaultController.probeMapMechanicCard(...args)
