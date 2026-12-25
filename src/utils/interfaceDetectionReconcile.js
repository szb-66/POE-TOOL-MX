/**
 * Purpose: 界面识别模板清空/重置时的跨模块状态一致化协调器。
 * 保证在设置页或任一模块内清空/重置某个自定义模板时，所有依赖该模板的模块同步关闭并注销检测消费者，绝不留下启用态失效的坏状态。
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
 * 根据被清空的模板类型，停用并同步所有因此不再满足前置条件的已启用模块。
 * 注：魔物园与浮士德仅在 detectionMode === 'custom' 时强依赖自定义模板；
 * 若处于默认推荐模式，清空自定义模板不会影响它们的启用状态。
 */
export async function reconcileModulesForClearedTemplates(clearedTypes = []) {
  const cleared = new Set(Array.isArray(clearedTypes) ? clearedTypes : [clearedTypes])
  if (!cleared.size) return { clearedTypes: [], disabledModules: [] }

  const disabledModules = []

  // 1. 背包安全入库 + 过期赛季永火接收舱（共享 bag 检测进程，需合并处理防止中间态校验冲突）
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
        chaosRecipeStore.save()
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
        faustusStore.overlaySettings = { ...faustusStore.overlaySettings, enabled: false }
      }
      disabledModules.push('浮士德悬浮按钮')
    }
  }

  return {
    clearedTypes: [...cleared],
    disabledModules
  }
}

export async function clearInterfaceTemplateAndReconcile(type) {
  const interfaceStore = useInterfaceDetectionStore()
  const cleared = interfaceStore.clearTemplate(type, { sync: false })
  if (!cleared) return { cleared: false, clearedTypes: [], disabledModules: [] }
  const outcome = await reconcileModulesForClearedTemplates([type])
  interfaceStore.save()
  return { cleared: true, ...outcome }
}

export async function resetInterfaceTemplatesAndReconcile() {
  const interfaceStore = useInterfaceDetectionStore()
  interfaceStore.reset({ sync: false })
  const outcome = await reconcileModulesForClearedTemplates(INTERFACE_TEMPLATE_TYPES)
  interfaceStore.save()
  return { cleared: true, ...outcome }
}
