/**
 * Purpose: 界面识别模板清空/重置与模式切换时的运行态安全拦截及跨模块状态一致化协调器。
 * 1. 任意依赖受影响模板的自动化任务正在运行时，严格拦截清空/重置/重框，0 破坏运行中任务；
 * 2. 「重置全部模板」默认仅清空模板图像与区域，完整保留共享仓库网格校准与匹配阈值；
 * 3. 清空模板后同步停用依赖该模板的已启用模块并持久化，绝不留下启用态坏状态。
 */
import { INTERFACE_TEMPLATE_TYPES } from '../../shared/interfaceDetectionCatalog.js'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection.js'
import { useBagStore } from '@/stores/bag.js'
import { useStashPickupStore } from '@/stores/stashPickup.js'
import { useJunfengStore } from '@/stores/junfeng.js'
import { useBestiaryStore } from '@/stores/bestiary.js'
import { useChaosRecipeStore } from '@/stores/chaosRecipe.js'
import { useFaustusStore } from '@/domains/faustus/faustusStore.js'
import { suspendBagTargetsRuntime } from '@/utils/bagService.js'

/**
 * 收集当前正在运行且依赖目标模板集合的自动化模块名称列表。
 * 只要任一受影响模块处于运行/暂停态，即应拦截清空/重置/重框操作。
 */
export function collectRunningModulesForTemplates(types = []) {
  const targets = new Set(Array.isArray(types) ? types : [types])
  if (!targets.size) return []

  const runningModules = []
  const add = (label) => {
    if (label && !runningModules.includes(label)) runningModules.push(label)
  }

  const bagStore = useBagStore()
  if (bagStore.isStashing) {
    if (targets.has('stashTitle')) add('背包安全入库')
    if (targets.has('allflameReceiverTitle')) add('永火接收舱入库')
    if (targets.has('inventoryTitle')) {
      if (bagStore.moduleEnabled) add('背包安全入库')
      if (bagStore.allflameReceiverEnabled) add('永火接收舱入库')
      if (!bagStore.moduleEnabled && !bagStore.allflameReceiverEnabled) add('背包安全入库')
    }
  }

  if (targets.has('stashTitle') || targets.has('inventoryTitle')) {
    const stashPickupStore = useStashPickupStore()
    if (stashPickupStore.running) add('仓库自动取件')

    const chaosRecipeStore = useChaosRecipeStore()
    if (['running', 'paused'].includes(chaosRecipeStore.automation?.status)) {
      add('商店配方')
    }
  }

  if (targets.has('junfengRewardTitle') || targets.has('inventoryTitle')) {
    const junfengStore = useJunfengStore()
    if (junfengStore.running) add('君锋镇取出高亮')
  }

  if (targets.has('bestiaryBookmarkTitle')) {
    const bestiaryStore = useBestiaryStore()
    if (bestiaryStore.running) add('魔物园自动取件')
  }

  if (targets.has('faustusMerchantTitle')) {
    const faustusStore = useFaustusStore()
    if (faustusStore.running) add('浮士德批量改价')
  }

  return runningModules
}

export function collectRunningModulesForModeSwitch(modeStore) {
  if (modeStore === 'bestiary') {
    return useBestiaryStore().running ? ['魔物园自动取件'] : []
  }
  if (modeStore === 'faustus') {
    return useFaustusStore().running ? ['浮士德批量改价'] : []
  }
  return []
}

export function formatRunningModulesBlockMessage(runningModules = [], actionLabel = '重置模板') {
  const names = Array.isArray(runningModules) ? runningModules.filter(Boolean) : []
  if (!names.length) return `当前有自动化任务正在运行，请先停止后再${actionLabel}`
  return `当前正在执行「${names.join('、')}」，请先停止运行中的任务后再${actionLabel}`
}

/**
 * 根据被清空的模板类型，停用并同步所有因此不再满足前置条件的已启用模块。
 * 注：魔物园与浮士德仅在 detectionMode === 'custom' 时强依赖自定义模板；
 * 若处于默认推荐模式，清空自定义模板不会影响它们的启用状态。
 */
export async function reconcileModulesForClearedTemplates(clearedTypes = []) {
  const cleared = new Set(Array.isArray(clearedTypes) ? clearedTypes : [clearedTypes])
  if (!cleared.size) return { clearedTypes: [], disabledModules: [] }

  const disabledModules = []

  // 1. 背包安全入库 + 过期赛季永火接收舱（共享 bag 检测进程，合并处理防止中间态校验冲突）
  const bagStore = useBagStore()
  const disableNormalBag = Boolean(bagStore.moduleEnabled) && (cleared.has('stashTitle') || cleared.has('inventoryTitle'))
  const disableAllflame = Boolean(bagStore.allflameReceiverEnabled) && (cleared.has('allflameReceiverTitle') || cleared.has('inventoryTitle'))
  if (disableNormalBag || disableAllflame) {
    try {
      await suspendBagTargetsRuntime({
        disableNormal: disableNormalBag,
        disableAllflame,
        persistDisable: true
      })
    } catch {
      if (disableNormalBag) bagStore.setModuleEnabled(false)
      if (disableAllflame) bagStore.setAllflameReceiverEnabled(false)
      bagStore.resetStates()
    }
    if (disableNormalBag) disabledModules.push('背包安全入库')
    if (disableAllflame) disabledModules.push('永火接收舱入库')
  }

  // 2. 仓库自动取件
  if (cleared.has('stashTitle') || cleared.has('inventoryTitle')) {
    const stashPickupStore = useStashPickupStore()
    if (stashPickupStore.settings.enabled) {
      try {
        await stashPickupStore.setEnabled(false)
      } catch {
        stashPickupStore.settings.enabled = false
        stashPickupStore.save?.()
      }
      disabledModules.push('仓库自动取件')
    }
  }

  // 3. 商店配方
  if (cleared.has('stashTitle') || cleared.has('inventoryTitle')) {
    const chaosRecipeStore = useChaosRecipeStore()
    if (chaosRecipeStore.settings.enabled) {
      try {
        await chaosRecipeStore.setEnabled(false)
      } catch {
        chaosRecipeStore.settings.enabled = false
        chaosRecipeStore.save?.()
      }
      disabledModules.push('商店配方')
    }
  }

  // 4. 君锋镇取出高亮
  if (cleared.has('junfengRewardTitle') || cleared.has('inventoryTitle')) {
    const junfengStore = useJunfengStore()
    if (junfengStore.settings.enabled) {
      try {
        await junfengStore.setEnabled(false)
      } catch {
        junfengStore.settings.enabled = false
        junfengStore.persist?.()
      }
      disabledModules.push('君锋镇取出高亮')
    }
  }

  // 5. 魔物园自动取件（仅自定义模式依赖 bestiaryBookmarkTitle）
  if (cleared.has('bestiaryBookmarkTitle')) {
    const bestiaryStore = useBestiaryStore()
    if (bestiaryStore.settings.enabled && bestiaryStore.settings.detectionMode === 'custom') {
      try {
        await bestiaryStore.setEnabled(false)
      } catch {
        bestiaryStore.settings = { ...bestiaryStore.settings, enabled: false }
        bestiaryStore.persist?.()
      }
      disabledModules.push('魔物园自动取件')
    }
  }

  // 6. 浮士德游戏内悬浮按钮（仅自定义模式依赖 faustusMerchantTitle）
  if (cleared.has('faustusMerchantTitle')) {
    const faustusStore = useFaustusStore()
    if (faustusStore.overlaySettings.enabled && faustusStore.overlaySettings.detectionMode === 'custom') {
      try {
        await faustusStore.setOverlayEnabled(false)
      } catch {
        const nextOverlay = { ...faustusStore.overlaySettings, enabled: false }
        faustusStore.overlaySettings = nextOverlay
        faustusStore.persistOverlay?.(nextOverlay)
      }
      disabledModules.push('浮士德悬浮按钮')
    }
  }

  return {
    clearedTypes: [...cleared],
    disabledModules
  }
}

export async function clearInterfaceTemplateAndReconcile(type, { skipRunningGuard = false } = {}) {
  if (!skipRunningGuard) {
    const runningModules = collectRunningModulesForTemplates([type])
    if (runningModules.length) {
      return {
        cleared: false,
        blocked: true,
        runningModules,
        reason: formatRunningModulesBlockMessage(runningModules, '重置模板'),
        clearedTypes: [],
        disabledModules: []
      }
    }
  }
  const interfaceStore = useInterfaceDetectionStore()
  const cleared = interfaceStore.clearTemplate(type, { sync: false })
  if (!cleared) return { cleared: false, blocked: false, runningModules: [], reason: '', clearedTypes: [], disabledModules: [] }
  const outcome = await reconcileModulesForClearedTemplates([type])
  interfaceStore.save({ templatesChanged: true, calibrationChanged: false })
  return { cleared: true, blocked: false, runningModules: [], reason: '', ...outcome }
}

/**
 * 重置全部通用界面识别模板。
 * 默认 includeCalibrationAndThreshold=false：仅清空模板图像与识别区域，保留共享仓库网格校准（stashGridCalibration）与匹配阈值（matchThreshold）。
 * 仅「系统 → 重置所有设置」显式传入 includeCalibrationAndThreshold=true 时一并清空网格校准与匹配阈值。
 */
export async function resetInterfaceTemplatesAndReconcile({
  includeCalibrationAndThreshold = false,
  skipRunningGuard = false
} = {}) {
  if (!skipRunningGuard) {
    const runningModules = collectRunningModulesForTemplates(INTERFACE_TEMPLATE_TYPES)
    if (runningModules.length) {
      return {
        cleared: false,
        blocked: true,
        runningModules,
        reason: formatRunningModulesBlockMessage(runningModules, '重置全部模板'),
        clearedTypes: [],
        disabledModules: []
      }
    }
  }
  const interfaceStore = useInterfaceDetectionStore()
  if (includeCalibrationAndThreshold) {
    interfaceStore.reset({ sync: false })
  } else {
    interfaceStore.clearAllTemplates({ sync: false })
  }
  const outcome = await reconcileModulesForClearedTemplates(INTERFACE_TEMPLATE_TYPES)
  interfaceStore.save({
    templatesChanged: true,
    calibrationChanged: Boolean(includeCalibrationAndThreshold)
  })
  return { cleared: true, blocked: false, runningModules: [], reason: '', ...outcome }
}
