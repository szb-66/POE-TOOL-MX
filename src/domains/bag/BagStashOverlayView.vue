<template>
  <div
    ref="overlayShell"
    class="bag-overlay"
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
    <button
      type="button"
      class="poe-overlay-btn poe-overlay-btn--bag"
      :class="{
        'is-stashing': state.stashing,
        'is-ready': !state.disabled && !state.stashing && !starting,
        'is-waiting': state.disabled && !state.stashing && !starting
      }"
      :disabled="state.disabled || starting"
      :aria-label="buttonAriaLabel"
      @pointerdown.stop.prevent="startStashFromPointer"
    >
      <span v-if="state.stashing" class="status-icon stashing-dot" aria-hidden="true"></span>
      <span v-else-if="starting" class="status-icon starting-dot" aria-hidden="true">…</span>
      <svg v-else-if="!state.disabled" class="status-icon ready-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 12V4m0 0L4.75 7.25M8 4l3.25 3.25M3.5 13h9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <svg v-else class="status-icon waiting-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.5" y="3.5" width="11" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4" />
        <path d="M2.5 6.8h11" stroke="currentColor" stroke-width="1.3" />
      </svg>
      <span>{{ buttonText }}</span>
    </button>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { collectVisibleInteractiveRects, serializeInteractiveRects } from '@/utils/overlayInteractiveRects'
import { createOverlayDrag } from '@/utils/useOverlayDrag'

const DEFAULT_DISABLED_REASON = '请同时打开仓库与背包'
const LEGACY_DISABLED_REASON = '等待入库目标与背包同时打开'

const state = ref({
  visible: false,
  ready: false,
  foreground: false,
  stashing: false,
  disabled: true,
  disabledReason: DEFAULT_DISABLED_REASON,
  label: '自动入库'
})
const starting = ref(false)
const lastStartError = ref('')
const hydrated = ref(false)
const overlayShell = ref(null)
const hovered = ref(false)
const dragging = ref(false)
const isInteractive = computed(() => hovered.value || dragging.value)
let disposeState
let disposeHover
let resizeObserver
let lastRectsKey = ''
let lastReportedWidth = 0
let lastReportedHeight = 0
let pendingIncomingSnapshot = null
let unmounted = false
const drag = createOverlayDrag((message) => electronApi.bag.moveOverlay(message), {
  onDraggingChange: (active) => {
    dragging.value = active
  }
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

const displayDisabledReason = computed(() => {
  const reason = state.value.disabledReason
  if (!reason || reason === LEGACY_DISABLED_REASON) return DEFAULT_DISABLED_REASON
  return reason
})

const buttonText = computed(() => {
  if (state.value.stashing) return '入库中'
  return starting.value ? '启动中' : state.value.label
})

const overlayTitle = computed(() => {
  if (state.value.stashing) return '入库中'
  if (state.value.disabled) return displayDisabledReason.value
  return lastStartError.value || '点击执行自动入库'
})

const buttonAriaLabel = computed(() => {
  if (state.value.stashing) return '入库中'
  return state.value.disabled ? displayDisabledReason.value : state.value.label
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
  electronApi.bag.resizeOverlay?.({ width, height })
}

function syncInteractiveRects({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const root = overlayShell.value
  if (!root) return
  const rects = collectVisibleInteractiveRects(root, '.drag-handle, button', 2)
  const key = serializeInteractiveRects(rects)
  if (key === lastRectsKey) return
  lastRectsKey = key
  electronApi.bag.syncOverlayInteractiveRects?.(rects)
}

function syncGeometry(options = {}) {
  reportContentSize(options)
  syncInteractiveRects(options)
}

function applyState(snapshot) {
  if (!snapshot) return
  if (snapshot.visible === false && !snapshot.stashing) {
    // 窗口处于隐藏/预热态时保持亮金待命外观，避免隐藏前被刷成灰暗 disabled 态导致下次重显首帧闪变；
    // 若刚结束入库状态则在隐藏态收回到标准按钮尺寸，确保下次显示尺寸一步到位；同时复位抓手悬停/拖拽态。
    const wasStashing = Boolean(state.value.stashing)
    starting.value = false
    lastStartError.value = ''
    hovered.value = false
    dragging.value = false
    state.value = {
      ...state.value,
      ...snapshot,
      visible: false,
      stashing: false,
      disabled: false,
      label: '自动入库'
    }
    if (hydrated.value && wasStashing) void nextTick(syncGeometry)
    return
  }
  if (snapshot.visible && !state.value.visible) {
    void nextTick(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!unmounted && state.value.visible) window.electronAPI?.bagPainted?.()
    })))
  }
  state.value = { ...state.value, ...snapshot }
  if (!state.value.visible) {
    hovered.value = false
    dragging.value = false
  }
  if (snapshot.stashing) {
    starting.value = false
    lastStartError.value = ''
  }
  if (hydrated.value) void nextTick(syncGeometry)
}

watch([starting, buttonText], () => {
  if (!hydrated.value) return
  void nextTick(syncGeometry)
})

async function startStash(input) {
  if (!state.value.visible || state.value.disabled || starting.value) return
  starting.value = true
  lastStartError.value = ''
  try {
    const result = await electronApi.bag.startStash(input)
    if (!result?.success) {
      const message = result?.error || '启动入库失败'
      lastStartError.value = message
      state.value = {
        ...state.value,
        disabledReason: message
      }
    }
  } finally {
    starting.value = false
  }
}

function startStashFromPointer(event) {
  if (event.button === 0) void startStash(Math.round(performance.timeOrigin + event.timeStamp))
}

onMounted(async () => {
  unmounted = false
  disposeState = electronApi.bag.onOverlayState((snapshot) => {
    if (!hydrated.value) {
      pendingIncomingSnapshot = snapshot
      return
    }
    applyState(snapshot)
  })
  disposeHover = electronApi.bag.onOverlayHover?.((active) => {
    hovered.value = Boolean(active)
  })
  const [initialSnapshot] = await Promise.all([
    Promise.resolve(electronApi.bag.getOverlayState()).catch(() => null),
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
.bag-overlay {
  position: relative;
  flex: none;
  display: grid;
  grid-template-columns: 28px 1fr;
  align-items: center;
  gap: var(--overlay-space-1);
  box-sizing: border-box;
  width: max-content;
  min-width: 188px;
  height: max-content;
  min-height: 64px;
  padding: var(--overlay-space-2);
  font-family: var(--font-ui);
  user-select: none;
}
.bag-overlay[data-hydrated='false'] {
  opacity: 0;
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
button.poe-overlay-btn--bag {
  --poe-btn-font-size: var(--overlay-font-size, 12px);
  --poe-btn-height: max(52px, calc(var(--overlay-font-size, 12px) * 3.8));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.58em);
  -webkit-app-region: no-drag;
  display: flex;
  width: 100%;
  min-width: max(144px, calc(var(--poe-btn-padding-x) * 2 + var(--overlay-font-size, 12px) * 5.75));
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
  gap: var(--overlay-space-2);
  font: 600 var(--overlay-font-size)/1.2 var(--font-ui);
}
button.is-stashing,
button.is-stashing:disabled {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff1cc;
  filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.45));
  cursor: default;
  animation: bag-stashing-breathe 1.8s ease-in-out infinite;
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
.starting-dot {
  font-size: 15px;
  line-height: 1;
  color: #f4cc8a;
}
.stashing-dot::before {
  content: '';
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #72d99a;
  box-shadow: 0 0 6px rgba(114, 217, 154, 0.8);
  animation: bag-dot-pulse 1.4s ease-in-out infinite;
}
@keyframes bag-dot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes bag-stashing-breathe {
  0%, 100% { filter: drop-shadow(0 0 5px rgba(236, 174, 78, 0.55)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
</style>
