<template>
  <div
    ref="overlayShell"
    class="bag-overlay"
    @pointerenter="onShellPointerEnter"
    @pointerleave="onShellPointerLeave"
  >
    <div class="drag-handle" :class="{ 'is-visible': isInteractive }" title="拖动圣所采集按钮" @pointerdown="drag.pointerDown" @pointermove="drag.pointerMove" @pointerup="drag.pointerUp" @pointercancel="drag.pointerUp"><span></span><span></span><span></span></div>
    <button
      type="button"
      class="poe-overlay-btn poe-overlay-btn--sanctum"
      :class="{
        'is-running': state.running || starting,
        danger: Boolean(error) && !state.disabled && !state.running && !starting
      }"
      :disabled="state.disabled || starting"
      :aria-label="buttonLabel"
      @pointerdown.stop.prevent="start"
      @click="keyboardStart"
    >
      <span v-if="state.running || starting" class="status-icon running-dot" aria-hidden="true"></span>
      <svg v-else-if="error && !state.disabled" class="status-icon error-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 3.2L13.6 13H2.4L8 3.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
        <path d="M8 6.8v2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        <circle cx="8" cy="11.3" r="0.8" fill="currentColor" />
      </svg>
      <svg v-else-if="!state.disabled" class="status-icon ready-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5" stroke="currentColor" stroke-width="1.45" />
        <circle cx="8" cy="8" r="1.8" fill="currentColor" />
      </svg>
      <svg v-else class="status-icon waiting-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.5" y="3.5" width="11" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4" />
        <path d="M2.5 6.8h11" stroke="currentColor" stroke-width="1.3" />
      </svg>
      <span role="status" aria-live="polite">{{ buttonLabel }}</span>
    </button>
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
.status-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--overlay-font-size, 12px) * 1.25);
  height: calc(var(--overlay-font-size, 12px) * 1.25);
}
.ready-icon,
.waiting-icon,
.error-icon {
  width: calc(var(--overlay-font-size, 12px) * 1.25);
  height: calc(var(--overlay-font-size, 12px) * 1.25);
}
.ready-icon { color: #f4cc8a; }
.waiting-icon { color: #b7ad9f; }
.error-icon { color: #ffd6c4; }
.running-dot::before {
  content: '';
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #72d99a;
  box-shadow: 0 0 6px rgba(114, 217, 154, 0.8);
  animation: sanctum-dot-pulse 1.4s ease-in-out infinite;
}
@keyframes sanctum-dot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes sanctum-running-breathe {
  0%, 100% { filter: drop-shadow(0 0 5px rgba(236, 174, 78, 0.55)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
</style>
