<template>
  <div
    ref="overlayShell"
    class="bag-overlay"
    @pointerenter="onShellPointerEnter"
    @pointerleave="onShellPointerLeave"
  >
    <div class="drag-handle" :class="{ 'is-visible': isInteractive }" title="拖动圣所采集按钮" @pointerdown="drag.pointerDown" @pointermove="drag.pointerMove" @pointerup="drag.pointerUp" @pointercancel="drag.pointerUp"><span></span><span></span><span></span></div>
    <button
      class="poe-overlay-btn poe-overlay-btn--sanctum"
      :class="{ 'is-running': state.running || starting }"
      :disabled="state.disabled || starting"
      :aria-label="buttonLabel"
      @pointerdown.stop.prevent="start"
      @click="keyboardStart"
    ><span v-if="state.running || starting" class="busy-spinner" aria-hidden="true"></span><span role="status" aria-live="polite">{{ buttonLabel }}</span></button>
  </div>
</template>
<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { collectVisibleInteractiveRects, serializeInteractiveRects } from '@/utils/overlayInteractiveRects'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
const api = globalThis.window?.electronAPI
const state = ref({ disabled: true, running: false, label: '开始采集', reason: '' })
const starting = ref(false), error = ref('')
const overlayShell = ref(null)
const hovered = ref(false)
const dragging = ref(false)
const isInteractive = computed(() => hovered.value || dragging.value)
const buttonLabel = computed(() => state.value.disabled ? state.value.label : starting.value ? '正在启动' : error.value ? '分析失败·重试' : state.value.label)
const drag = createOverlayDrag(message => api?.sanctum?.moveControlOverlay?.(message), {
  finalCoordinates: true,
  onDraggingChange: (active) => {
    dragging.value = active
  }
})
let unsubscribe
let unsubscribeHover
let resizeObserver
let lastRectsKey = ''

function onShellPointerEnter() {
  hovered.value = true
}

function onShellPointerLeave() {
  if (!dragging.value) hovered.value = false
}

useOverlayFontScale(null, {
  onChange: () => {
    void nextTick(syncGeometry)
  }
})

function reportContentSize() {
  const bounds = overlayShell.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds?.height) return
  void api?.sanctum?.resizeControlOverlay?.({
    width: Math.ceil(bounds.width),
    height: Math.ceil(bounds.height)
  })
}

function syncInteractiveRects() {
  const root = overlayShell.value
  if (!root) return
  const rects = collectVisibleInteractiveRects(root, '.drag-handle, button', 2)
  const key = serializeInteractiveRects(rects)
  if (key === lastRectsKey) return
  lastRectsKey = key
  void api?.sanctum?.syncControlInteractiveRects?.(rects)
}

function syncGeometry() {
  reportContentSize()
  syncInteractiveRects()
}

function applyState(value) {
  if (!value) return
  state.value = { ...value }
  if (value.visible === false) {
    hovered.value = false
    dragging.value = false
  }
  if (value.running) { starting.value = false; error.value = '' }
  void nextTick(syncGeometry)
}

watch([starting, error, buttonLabel], () => {
  void nextTick(syncGeometry)
})

async function start(event) {
  if (event.button !== 0 || state.value.disabled) return
  if (starting.value) return
  starting.value = true; error.value = ''
  try {
    const result = await api.sanctum.startLive()
    if (!result.success) error.value = result.error
  } catch (e) {
    error.value = e.message || '采集启动失败'
  } finally { starting.value = false }
}
function keyboardStart(event) { if (event.detail === 0) void start({ button: 0 }) }
onMounted(async () => {
  resizeObserver = new ResizeObserver(syncGeometry)
  if (overlayShell.value) resizeObserver.observe(overlayShell.value)
  unsubscribe = api?.onSanctumControlState?.(applyState)
  unsubscribeHover = api?.onSanctumControlHover?.((active) => {
    hovered.value = Boolean(active)
  })
  const result = await api?.sanctum?.getControlState?.()
  if (result?.success) applyState(result.data)
  else void nextTick(syncGeometry)
})
onUnmounted(() => { unsubscribe?.(); unsubscribeHover?.(); resizeObserver?.disconnect(); drag.dispose() })
</script>
<style scoped>
:global(html), :global(body), :global(#app), :global(.app-root) {
  width: max-content;
  height: max-content;
  margin: 0;
  overflow: hidden;
  background: transparent !important;
}
.bag-overlay {
  position: relative;
  flex: none;
  display: grid;
  grid-template-columns: 24px 1fr;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  width: max-content;
  min-width: 260px;
  height: max-content;
  min-height: 56px;
  padding: 4px;
  font-family: var(--font-ui);
  user-select: none;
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
button.poe-overlay-btn--sanctum {
  --poe-btn-font-size: calc(var(--overlay-font-size, 12px) * 1.15);
  --poe-btn-height: max(48px, calc(var(--overlay-font-size, 12px) * 3.6));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.65em);
  -webkit-app-region: no-drag;
  display: flex;
  width: 100%;
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
  gap: var(--overlay-space-2);
}
button.is-running,
button.is-running:disabled {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff1cc;
  filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.45));
  cursor: default;
  animation: sanctum-running-breathe 1.8s ease-in-out infinite;
}
.busy-spinner { width: 12px; height: 12px; flex: 0 0 12px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: sanctum-spin .8s linear infinite; }
@keyframes sanctum-spin { to { transform: rotate(360deg); } }
@keyframes sanctum-running-breathe {
  0%, 100% { filter: drop-shadow(0 0 5px rgba(236, 174, 78, 0.55)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
</style>
