import { ElMessageBox } from 'element-plus'

export const LOOT_TRACKING_CONFIRM_TITLE = '开启自动入库收益统计'
export const LOOT_TRACKING_CONFIRM_MESSAGE = '开启自动入库收益统计后，一键入库需要逐格读取物品信息，入库速度会变慢。确认开启吗？'
export const LOOT_TRACKING_CONFIRM_OPTIONS = Object.freeze({
  type: 'warning',
  confirmButtonText: '确认开启',
  cancelButtonText: '取消'
})

export async function toggleMapTrackerLootTracking(
  store,
  nextEnabled,
  { confirm = ElMessageBox.confirm } = {}
) {
  const targetEnabled = nextEnabled === true
  const currentEnabled = store?.snapshot?.settings?.enhancements?.loot === true
  if (targetEnabled === currentEnabled) {
    return { changed: false, canceled: false, enabled: currentEnabled }
  }

  if (targetEnabled) {
    try {
      await confirm(
        LOOT_TRACKING_CONFIRM_MESSAGE,
        LOOT_TRACKING_CONFIRM_TITLE,
        LOOT_TRACKING_CONFIRM_OPTIONS
      )
    } catch (error) {
      if (error === 'cancel' || error === 'close') {
        return { changed: false, canceled: true, enabled: false }
      }
      throw error
    }
  }

  await store.setEnhancement('loot', targetEnabled)
  return { changed: true, canceled: false, enabled: targetEnabled }
}
