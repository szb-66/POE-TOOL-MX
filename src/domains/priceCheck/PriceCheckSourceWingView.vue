<template>
  <div ref="rootRef" class="source-wing-window-root">
    <PriceCheckSourceWing
      v-if="visible"
      standalone
      :item-source="itemSource"
      :side="side"
      :auto-expand="autoExpand"
      @close="handleClose"
      @toggle-auto-expand="handleToggleAutoExpand"
      @open-boss-profit="handleOpenBossProfit"
    />
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { serverStorage } from '../../../shared/serverStorage.js'
import { SOURCE_WING_AUTO_EXPAND_STORAGE_KEY } from '../../../shared/itemSource.js'
import PriceCheckSourceWing from './PriceCheckSourceWing.vue'

useOverlayFontScale('priceCheck', { applyToRoot: true, enabled: true })

const rootRef = ref(null)
const expanded = ref(false)
const side = ref('right')
const itemSource = ref(null)
const maxHeight = ref(1040)

function readAutoExpand() {
  try {
    return serverStorage.getItem(SOURCE_WING_AUTO_EXPAND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const autoExpand = ref(readAutoExpand())
const visible = computed(() => Boolean(expanded.value && itemSource.value?.matched === true))

let activeRequestId = 0
let lastReportedHeight = 0
let lastReportedRequestId = 0
let removeUpdateListener = null
let resizeObserver = null
let measureTimer = null

function measureNaturalWingHeight() {
  const wingEl = rootRef.value?.querySelector?.('.source-wing')
  if (!wingEl) return 0
  const bodyEl = wingEl.querySelector?.('.source-wing-body')
  let natural = Math.ceil(wingEl.offsetHeight)
  if (bodyEl) {
    const overflow = Math.max(0, Math.ceil(bodyEl.scrollHeight - bodyEl.clientHeight))
    natural += overflow
  }
  const cap = Math.max(120, Math.round(Number(maxHeight.value) || 1040))
  return Math.max(80, Math.min(cap, natural))
}

function reportMetrics(force = false) {
  if (!visible.value) return
  const height = measureNaturalWingHeight()
  if (!(height > 0)) return
  if (!force && height === lastReportedHeight && activeRequestId === lastReportedRequestId) return
  lastReportedHeight = height
  lastReportedRequestId = activeRequestId
  electronApi.priceCheck.reportSideWingMetrics?.({
    requestId: activeRequestId,
    height
  })
}

async function scheduleMetricsReport(force = false) {
  await nextTick()
  if (!visible.value) return
  const run = () => {
    measureTimer = null
    reportMetrics(force)
  }
  if (measureTimer) clearTimeout(measureTimer)
  // 隐藏窗口下 rAF 可能延迟，0ms 宏任务兜底确保首次揭示不卡死
  measureTimer = setTimeout(run, 0)
  if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && !document.hidden) {
    requestAnimationFrame(() => {
      if (measureTimer) {
        clearTimeout(measureTimer)
        measureTimer = null
      }
      reportMetrics(force)
    })
  }
}

function attachResizeObserver() {
  if (typeof ResizeObserver !== 'function') return
  if (resizeObserver) resizeObserver.disconnect()
  const wingEl = rootRef.value?.querySelector?.('.source-wing')
  if (!wingEl) return
  resizeObserver = new ResizeObserver(() => {
    reportMetrics(false)
  })
  resizeObserver.observe(wingEl)
  const bodyEl = wingEl.querySelector?.('.source-wing-body')
  if (bodyEl) resizeObserver.observe(bodyEl)
}

async function applyPayload(payload) {
  if (!payload || typeof payload !== 'object') return
  const reqId = Number(payload.requestId)
  if (Number.isSafeInteger(reqId) && reqId > 0) {
    if (reqId < activeRequestId) return
    activeRequestId = reqId
  }
  expanded.value = Boolean(payload.expanded)
  side.value = payload.side === 'left' ? 'left' : 'right'
  itemSource.value = payload.itemSource || null
  if (typeof payload.autoExpand === 'boolean') {
    autoExpand.value = payload.autoExpand
  } else {
    autoExpand.value = readAutoExpand()
  }
  if (Number.isFinite(Number(payload.maxHeight)) && Number(payload.maxHeight) > 0) {
    maxHeight.value = Math.round(Number(payload.maxHeight))
  }
  if (!visible.value) {
    lastReportedHeight = 0
    if (resizeObserver) resizeObserver.disconnect()
    return
  }
  await nextTick()
  attachResizeObserver()
  void scheduleMetricsReport(true)
}

function handleClose() {
  expanded.value = false
  void electronApi.priceCheck.setOverlaySideWing?.({ expanded: false })
}

function handleToggleAutoExpand(enabled) {
  const next = Boolean(enabled)
  autoExpand.value = next
  try {
    serverStorage.setItem(SOURCE_WING_AUTO_EXPAND_STORAGE_KEY, next ? '1' : '0')
  } catch { /* ignore storage quota failure */ }
  void electronApi.priceCheck.setSideWingAutoExpand?.(next)
}

function handleOpenBossProfit(variantId) {
  void electronApi.priceCheck.openMainRoute?.({
    target: 'bossProfit',
    bossId: String(variantId || '').trim()
  })
}

async function loadInitial() {
  try {
    const response = await electronApi.priceCheck.getSideWingState?.()
    if (response?.success && response.data) {
      await applyPayload(response.data)
    }
  } catch {
    // 窗口刚初始化失败时静默等待下一次主进程推送
  }
}

onMounted(() => {
  removeUpdateListener = electronApi.priceCheck.onSideWingUpdate?.((payload) => {
    void applyPayload(payload)
  })
  void loadInitial()
})

onUnmounted(() => {
  if (measureTimer) clearTimeout(measureTimer)
  resizeObserver?.disconnect()
  removeUpdateListener?.()
})
</script>

<style scoped>
.source-wing-window-root {
  width: 100%;
  height: 100vh;
  background: transparent;
  overflow: hidden;
  display: flex;
  align-items: flex-start;
}
</style>
