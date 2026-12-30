<template>
  <div
    ref="overlayShell"
    class="faustus-overlay"
    :data-hydrated="hydrated ? 'true' : 'false'"
    :title="overlayTitle"
    @pointerenter="onShellPointerEnter"
    @pointerleave="onShellPointerLeave"
  >
    <div
      class="drag-handle"
      :class="{ 'is-visible': isInteractive }"
      title="拖动浮层"
      @pointerdown="drag.pointerDown"
      @pointermove="drag.pointerMove"
      @pointerup="drag.pointerUp"
      @pointercancel="drag.pointerUp"
    >
      <span></span><span></span><span></span>
    </div>
    <div class="faustus-overlay__actions">
      <button
        type="button"
        class="poe-overlay-btn poe-overlay-btn--faustus"
        :class="{
          'is-running': state.running,
          'is-ready': !state.disabled && !state.running && !starting,
          'is-waiting': state.disabled && !state.running && !starting
        }"
        :disabled="(state.disabled && !state.running) || starting"
        :aria-label="buttonAriaLabel"
        @pointerdown.stop.prevent="handleButtonPointer"
      >
        <span v-if="state.running" class="status-icon running-dot" aria-hidden="true"></span>
        <span v-else-if="starting" class="status-icon starting-dot" aria-hidden="true">…</span>
        <svg v-else-if="!state.disabled" class="status-icon ready-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.5 8a4.5 4.5 0 0 1 7.7-3.15L12.5 6.2M12.5 3.4v2.8H9.7M12.5 8a4.5 4.5 0 0 1-7.7 3.15L3.5 9.8M3.5 12.6V9.8h2.8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <svg v-else class="status-icon waiting-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="11" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4" />
          <path d="M2.5 6.8h11" stroke="currentColor" stroke-width="1.3" />
        </svg>
        <span>{{ buttonText }}</span>
      </button>

      <button
        type="button"
        class="poe-overlay-btn poe-overlay-btn--faustus poe-overlay-btn--batch-list"
        :class="{
          'is-running': state.batchScanning || state.batchListing,
          'is-ready': !batchButtonDisabled && !state.batchScanning && !state.batchListing && !batchScanningLocal,
          'is-waiting': batchButtonDisabled && !state.batchScanning && !state.batchListing
        }"
        :disabled="batchButtonDisabled || batchScanningLocal"
        :title="batchButtonTitle"
        :aria-label="batchButtonAriaLabel"
        @pointerdown.stop.prevent="handleBatchListPointer"
      >
        <span v-if="state.batchScanning || state.batchListing" class="status-icon running-dot" aria-hidden="true"></span>
        <span v-else-if="batchScanningLocal" class="status-icon starting-dot" aria-hidden="true">…</span>
        <svg v-else class="status-icon ready-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 11.5V3.5M8 3.5L4.8 6.7M8 3.5L11.2 6.7M3 12.5h10" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>{{ batchButtonText }}</span>
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { collectVisibleInteractiveRects, serializeInteractiveRects } from '@/utils/overlayInteractiveRects'
import { createOverlayDrag } from '@/utils/useOverlayDrag'

const state = ref({
  visible: false,
  enabled: false,
  detected: false,
  foreground: false,
  running: false,
  disabled: false,
  disabledReason: '',
  label: '批量改价',
  batchScanning: false,
  batchListing: false,
  batchDisabled: false,
  batchDisabledReason: ''
})
const starting = ref(false)
const batchScanningLocal = ref(false)
const hydrated = ref(false)
const hovered = ref(false)
const dragging = ref(false)
const overlayShell = ref(null)
let disposeState
let disposeHover
let resizeObserver
let lastRectsKey = ''
let lastReportedWidth = 0
let lastReportedHeight = 0
let pendingIncomingSnapshot = null
let unmounted = false

const isInteractive = computed(() => hovered.value || dragging.value)

const drag = createOverlayDrag((message) => {
  if (message?.phase === 'start') dragging.value = true
  else if (message?.phase === 'end') dragging.value = false
  electronApi.faustus.moveOverlay(message)
})

function onShellPointerEnter() {
  hovered.value = true
}

function onShellPointerLeave() {
  if (!dragging.value) hovered.value = false
}

const fontScale = useOverlayFontScale(null, {
  onChange: () => {
    if (!hydrated.value) return
    void nextTick(syncGeometry)
  }
})

const buttonText = computed(() => {
  if (state.value.running) return '改价中'
  return starting.value ? '启动中' : '批量改价'
})

const batchButtonDisabled = computed(() => Boolean(state.value.batchDisabled || state.value.running))

const batchButtonText = computed(() => {
  if (state.value.batchScanning || batchScanningLocal.value) return '扫描中'
  if (state.value.batchListing) return '上架中'
  return '批量上架'
})

const batchButtonTitle = computed(() => {
  if (state.value.batchDisabledReason) return state.value.batchDisabledReason
  return '点击扫描背包物品，完成后打开批量上架预览'
})

const batchButtonAriaLabel = computed(() => {
  if (state.value.batchScanning || batchScanningLocal.value) return '扫描中'
  if (state.value.batchListing) return '上架中'
  return '批量上架'
})

const overlayTitle = computed(() => {
  if (state.value.running) return '改价中，点击停止'
  return state.value.disabled ? (state.value.disabledReason || '请先完成浮士德改价配置与网格校准') : '点击按当前配置执行浮士德批量改价'
})

const buttonAriaLabel = computed(() => {
  if (state.value.running) return '改价中'
  return state.value.disabled ? (state.value.disabledReason || '暂不可执行') : '批量改价'
})

function reportContentSize({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const bounds = overlayShell.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds?.height) return
  const width = Math.ceil(bounds.width)
  const height = Math.ceil(bounds.height)
  if (width === lastReportedWidth && height === lastReportedHeight) return
  lastReportedWidth = width
  lastReportedHeight = height
  electronApi.faustus.resizeOverlay?.({ width, height })
}

function syncInteractiveRects({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const root = overlayShell.value
  if (!root) return
  const rects = collectVisibleInteractiveRects(root, '.drag-handle, button', 2)
  const key = serializeInteractiveRects(rects)
  if (key === lastRectsKey) return
  lastRectsKey = key
  electronApi.faustus.syncOverlayInteractiveRects?.(rects)
}

function syncGeometry(options = {}) {
  reportContentSize(options)
  syncInteractiveRects(options)
}

function applyState(snapshot) {
  if (!snapshot) return
  if (snapshot.visible === false && !snapshot.running && !snapshot.batchScanning && !snapshot.batchListing) {
    // 隐藏态保持亮金待命外观与默认尺寸，避免下次重显首帧闪变
    const wasRunning = Boolean(state.value.running || state.value.batchScanning || state.value.batchListing)
    starting.value = false
    batchScanningLocal.value = false
    hovered.value = false
    dragging.value = false
    state.value = {
      ...state.value,
      ...snapshot,
      visible: false,
      running: false,
      disabled: false,
      label: '批量改价',
      batchScanning: false,
      batchListing: false,
      batchDisabled: false
    }
    if (hydrated.value && wasRunning) void nextTick(syncGeometry)
    return
  }
  state.value = { ...state.value, ...snapshot }
  if (snapshot.running) starting.value = false
  if (snapshot.batchScanning) batchScanningLocal.value = false
  if (hydrated.value) void nextTick(syncGeometry)
}

watch([starting, batchScanningLocal, buttonText, batchButtonText], () => {
  if (!hydrated.value) return
  void nextTick(syncGeometry)
})

async function triggerAction() {
  if (!state.value.visible || starting.value) return
  if (state.value.running) {
    try {
      await electronApi.faustus.stopFromOverlay()
    } catch (error) {
      void electronApi.system?.reportRuntimeError?.({
        moduleKey: 'faustus',
        errorCode: error?.code || 'RUNTIME_ERROR',
        message: error?.message || String(error || '停止改价失败'),
        stage: 'overlay_stop'
      })?.catch?.(() => {})
      console.error('[浮士德悬浮窗] 停止改价失败:', error)
    }
    return
  }
  if (state.value.disabled) return
  starting.value = true
  try {
    const result = await electronApi.faustus.startFromOverlay()
    if (!result?.success) {
      state.value = {
        ...state.value,
        disabledReason: result?.error?.message || result?.error || '启动浮士德改价失败'
      }
    }
  } catch (error) {
    void electronApi.system?.reportRuntimeError?.({
      moduleKey: 'faustus',
      errorCode: error?.code || 'RUNTIME_ERROR',
      message: error?.message || String(error || '启动改价失败'),
      stage: 'overlay_start'
    })?.catch?.(() => {})
    console.error('[浮士德悬浮窗] 启动改价失败:', error)
    state.value = {
      ...state.value,
      disabledReason: error?.message || '启动浮士德改价失败'
    }
  } finally {
    starting.value = false
  }
}

async function triggerBatchListScan() {
  if (!state.value.visible || batchScanningLocal.value || batchButtonDisabled.value) return
  if (typeof electronApi.faustus.startBatchListScanFromOverlay !== 'function') {
    state.value = {
      ...state.value,
      batchDisabledReason: '当前浮窗接口未就绪，请重启应用'
    }
    return
  }
  batchScanningLocal.value = true
  try {
    const result = await electronApi.faustus.startBatchListScanFromOverlay()
    if (!result || result.success === false) {
      state.value = {
        ...state.value,
        batchDisabledReason: result?.error?.message || result?.error || '扫描背包失败'
      }
    }
  } catch (error) {
    void electronApi.system?.reportRuntimeError?.({
      moduleKey: 'faustus',
      errorCode: error?.code || 'RUNTIME_ERROR',
      message: error?.message || String(error || '扫描背包失败'),
      stage: 'overlay_batch_scan'
    })?.catch?.(() => {})
    console.error('[浮士德悬浮窗] 触发批量上架扫描失败:', error)
    state.value = {
      ...state.value,
      batchDisabledReason: error?.message || '扫描背包失败'
    }
  } finally {
    batchScanningLocal.value = false
  }
}

function handleButtonPointer(event) {
  if (event.button === 0) void triggerAction()
}

function handleBatchListPointer(event) {
  if (event.button === 0) void triggerBatchListScan()
}

onMounted(async () => {
  unmounted = false
  disposeState = electronApi.faustus.onOverlayState((snapshot) => {
    if (!hydrated.value) {
      pendingIncomingSnapshot = snapshot
      return
    }
    applyState(snapshot)
  })
  disposeHover = electronApi.faustus.onOverlayHover?.((active) => {
    hovered.value = Boolean(active)
  })
  const [initialSnapshot] = await Promise.all([
    Promise.resolve(electronApi.faustus.getOverlayState()).catch(() => null),
    fontScale.ready
  ])
  if (unmounted) return
  applyState(pendingIncomingSnapshot || initialSnapshot)
  pendingIncomingSnapshot = null
  await nextTick()
  if (unmounted) return
  syncGeometry({ force: true })
  hydrated.value = true
  resizeObserver = new ResizeObserver(syncGeometry)
  if (overlayShell.value) resizeObserver.observe(overlayShell.value)
})

onUnmounted(() => {
  unmounted = true
  drag.dispose()
  resizeObserver?.disconnect()
  disposeState?.()
  disposeHover?.()
})
</script>

<style scoped>
:global(html), :global(body), :global(#app), :global(.app-root) {
  width: max-content;
  height: max-content;
  margin: 0;
  overflow: hidden;
  background: transparent !important;
}
.faustus-overlay {
  position: relative;
  flex: none;
  display: grid;
  grid-template-columns: 28px 1fr;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  width: max-content;
  min-width: 198px;
  height: max-content;
  min-height: 72px;
  /* 四周预留足量透明内边距以完整容纳执行态呼吸光晕，避免被浮窗边界裁出硬边（透明留白全穿透） */
  padding: 10px 14px 10px 8px;
  font-family: var(--font-ui);
  user-select: none;
}
.faustus-overlay[data-hydrated='false'] {
  opacity: 0;
}
.faustus-overlay__actions {
  grid-column: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.drag-handle {
  z-index: 2;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  opacity: 0;
  transition: opacity 0.14s ease;
}
.drag-handle.is-visible {
  opacity: 1;
}
.drag-handle:active { cursor: grabbing; }
.drag-handle span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: #e2b872;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .95), 0 0 0 1px rgba(0, 0, 0, .65);
}
button.poe-overlay-btn--faustus {
  --poe-btn-font-size: var(--overlay-font-size, 12px);
  --poe-btn-height: max(52px, calc(var(--overlay-font-size, 12px) * 3.8));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.58em);
  -webkit-app-region: no-drag;
  display: flex;
  width: max-content;
  min-width: max(136px, calc(var(--poe-btn-padding-x) * 2 + var(--overlay-font-size, 12px) * 5.4));
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
  gap: var(--overlay-space-2);
  font: 600 var(--overlay-font-size, 12px)/1.2 var(--font-ui);
}
button.poe-overlay-btn--faustus.is-running {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff1cc;
  filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.45));
  cursor: pointer;
  animation: faustus-breathe 1.8s ease-in-out infinite;
}
.status-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--overlay-font-size, 12px) * 1.25);
  height: calc(var(--overlay-font-size, 12px) * 1.25);
}
.ready-icon,
.waiting-icon {
  width: calc(var(--overlay-font-size, 12px) * 1.25);
  height: calc(var(--overlay-font-size, 12px) * 1.25);
}
.ready-icon {
  color: #f4cc8a;
}
.waiting-icon {
  color: #b7ad9f;
}
.running-dot::before {
  content: '';
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #72d99a;
  box-shadow: 0 0 6px rgba(114, 217, 154, 0.8);
  animation: faustus-pulse 1.4s ease-in-out infinite;
}
.starting-dot {
  font-size: 15px;
  line-height: 1;
  color: #f4cc8a;
}
@keyframes faustus-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes faustus-breathe {
  0%, 100% { filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.5)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
</style>
