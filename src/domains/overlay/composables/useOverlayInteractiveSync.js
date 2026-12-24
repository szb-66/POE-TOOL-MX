import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { electronApi } from '../../../api/electron.js'

export function measurePlaceholderCloseRect(element, pad = 4) {
  if (!element?.getBoundingClientRect) return null
  const rect = element.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0)) return null
  return {
    x: Math.max(0, Math.floor(rect.left - pad)),
    y: Math.max(0, Math.floor(rect.top - pad)),
    width: Math.ceil(rect.width + pad * 2),
    height: Math.ceil(rect.height + pad * 2)
  }
}

export function useOverlayInteractiveSync({
  props,
  hasContent,
  backgroundMedia,
  api = electronApi,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null
}) {
  const bgVideoRef = ref(null)
  const placeholderCloseRef = ref(null)
  let unmounted = false
  let pendingSyncToken = 0

  function isDocumentHidden() {
    return Boolean(doc?.hidden)
  }

  function sendInteractiveState(payload) {
    if (api?.window?.syncOverlayInteractiveState) {
      api.window.syncOverlayInteractiveState(payload)
    } else if (win?.electronAPI?.syncCraftingOverlayInteractiveState) {
      win.electronAPI.syncCraftingOverlayInteractiveState(payload)
    }
  }

  function syncInteractiveHitRegions() {
    if (unmounted || isDocumentHidden()) return
    const showPlaceholderClose = !hasContent.value && !props.isCompleted && !props.isStopped && !props.stopReason
    const placeholderCloseRect = showPlaceholderClose
      ? measurePlaceholderCloseRect(placeholderCloseRef.value)
      : null
    sendInteractiveState({
      operationLogExpanded: Boolean(props.operationLogExpanded),
      placeholderCloseRect
    })
  }

  function scheduleInteractiveHitSync() {
    if (unmounted || isDocumentHidden()) return
    const token = ++pendingSyncToken
    void nextTick(() => {
      if (unmounted || token !== pendingSyncToken || isDocumentHidden()) return
      syncInteractiveHitRegions()
    })
  }

  function pauseBackgroundVideo() {
    const video = bgVideoRef.value
    if (!video) return
    try { video.pause?.() } catch { /* 忽略视频暂停异常 */ }
  }

  function syncBackgroundVideoPlayback() {
    const video = bgVideoRef.value
    if (isDocumentHidden()) {
      pendingSyncToken += 1
      pauseBackgroundVideo()
      return
    }
    if (video && backgroundMedia.value === 'video') {
      try { video.play?.()?.catch?.(() => {}) } catch { /* 忽略视频播放异常 */ }
    }
    scheduleInteractiveHitSync()
  }

  function handlePageHide() {
    pendingSyncToken += 1
    pauseBackgroundVideo()
  }

  function setIgnoreMouseEvents(ignore, forward = false) {
    const options = { forward: Boolean(typeof forward === 'object' ? forward.forward : forward) }
    if (api?.setIgnoreMouseEvents) {
      api.setIgnoreMouseEvents(ignore, options)
    } else if (win?.electronAPI?.setIgnoreMouseEvents) {
      win.electronAPI.setIgnoreMouseEvents(ignore, options)
    }
  }

  watch(() => props.isCompleted, (v) => {
    if (v) setIgnoreMouseEvents(false, { forward: false })
    else if (!props.isStopped) setIgnoreMouseEvents(true, { forward: false })
  })

  watch(() => props.isStopped, (v) => {
    if (v) setIgnoreMouseEvents(false, { forward: false })
    else if (!props.isCompleted) setIgnoreMouseEvents(true, { forward: false })
  })

  watch(
    [() => props.operationLogExpanded, () => props.isCompleted, () => props.isStopped, () => props.stopReason, () => props.itemInfo, () => props.mapStats],
    () => scheduleInteractiveHitSync()
  )

  onMounted(() => {
    doc?.addEventListener?.('visibilitychange', syncBackgroundVideoPlayback)
    win?.addEventListener?.('pagehide', handlePageHide)
    win?.addEventListener?.('resize', scheduleInteractiveHitSync)
    scheduleInteractiveHitSync()
  })

  onBeforeUnmount(() => {
    unmounted = true
    pendingSyncToken += 1
    doc?.removeEventListener?.('visibilitychange', syncBackgroundVideoPlayback)
    win?.removeEventListener?.('pagehide', handlePageHide)
    win?.removeEventListener?.('resize', scheduleInteractiveHitSync)
    pauseBackgroundVideo()
  })

  return {
    bgVideoRef,
    placeholderCloseRef,
    syncInteractiveHitRegions,
    scheduleInteractiveHitSync,
    setIgnoreMouseEvents
  }
}
