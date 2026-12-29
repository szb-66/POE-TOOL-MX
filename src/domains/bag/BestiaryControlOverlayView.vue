<template>
  <div
    ref="overlayShell"
    class="bestiary-overlay"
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
    <div class="control-stack">
      <div class="button-row" role="group" aria-label="魔物园悬浮控制条">
        <button
          type="button"
          class="poe-overlay-btn poe-overlay-btn--bestiary poe-overlay-btn--withdraw"
          :class="{
            'is-running': withdrawRunning,
            'is-ready': !withdrawDisabled && !withdrawRunning && startingMode !== 'withdraw',
            'is-waiting': withdrawDisabled && !withdrawRunning && startingMode !== 'withdraw'
          }"
          :disabled="(withdrawDisabled && !withdrawRunning) || Boolean(startingMode)"
          :title="withdrawTitle"
          :aria-label="withdrawAriaLabel"
          @pointerdown.stop.prevent="handleActionPointer('withdraw', $event)"
        >
          <span v-if="withdrawRunning" class="status-icon running-dot" aria-hidden="true"></span>
          <span v-else-if="startingMode === 'withdraw'" class="status-icon starting-dot" aria-hidden="true">…</span>
          <svg v-else-if="!withdrawDisabled" class="status-icon ready-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 4v8m0 0-3.25-3.25M8 12l3.25-3.25M3.5 13h9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else class="status-icon waiting-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2.5" y="3.5" width="11" height="9" rx="1.6" stroke="currentColor" stroke-width="1.4" />
            <path d="M2.5 6.8h11" stroke="currentColor" stroke-width="1.3" />
          </svg>
          <span class="btn-label">{{ withdrawButtonText }}</span>
        </button>

        <button
          type="button"
          class="poe-overlay-btn poe-overlay-btn--bestiary poe-overlay-btn--danger poe-overlay-btn--drop-all"
          :class="{
            'is-running': dropAllRunning,
            'is-ready': !dropAllDisabled && !dropAllRunning && startingMode !== 'drop-all',
            'is-waiting': dropAllDisabled && !dropAllRunning && startingMode !== 'drop-all'
          }"
          :disabled="(dropAllDisabled && !dropAllRunning) || Boolean(startingMode)"
          :title="dropAllTitle"
          :aria-label="dropAllAriaLabel"
          @pointerdown.stop.prevent="handleActionPointer('drop-all', $event)"
        >
          <span v-if="dropAllRunning" class="status-icon drop-running-dot" aria-hidden="true"></span>
          <span v-else-if="startingMode === 'drop-all'" class="status-icon starting-dot starting-dot--danger" aria-hidden="true">…</span>
          <svg v-else class="status-icon drop-icon" :class="{ 'is-muted': dropAllDisabled }" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3.25 4.75h9.5M6.25 4.75v-1.2a.8.8 0 0 1 .8-.8h1.9a.8.8 0 0 1 .8.8v1.2m-5.2 0 .55 7.45a1 1 0 0 0 1 .93h3.8a1 1 0 0 0 1-.93l.55-7.45M6.75 7.25v3.5M9.25 7.25v3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span class="btn-label">{{ dropAllButtonText }}</span>
        </button>
      </div>
      <div
        v-if="visibleStopNotice"
        class="status-notice"
        :class="`is-${stopNoticeType}`"
        role="status"
        aria-live="polite"
      >
        {{ visibleStopNotice }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { collectVisibleInteractiveRects, serializeInteractiveRects } from '@/utils/overlayInteractiveRects'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
import {
  formatBestiaryStopReason,
  getBestiaryStopAlertType,
  isBestiaryNoticeStopReason,
  normalizeBestiaryMode
} from '../../../shared/bestiaryConfig.js'

const state = ref({
  visible: false,
  enabled: false,
  detected: false,
  inventoryOpen: false,
  foreground: false,
  running: false,
  activeMode: 'withdraw',
  withdrawRunning: false,
  dropAllRunning: false,
  disabled: false,
  disabledReason: '',
  withdrawDisabled: false,
  withdrawDisabledReason: '',
  dropAllDisabled: false,
  dropAllDisabledReason: '',
  label: '取出魔物',
  dropAllLabel: '全部丢弃',
  withdrawnCount: 0,
  droppedCount: 0,
  emptySlotsCount: 0,
  lastStatus: 'idle',
  lastReason: ''
})
const startingMode = ref('')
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
  electronApi.bestiary.moveOverlay(message)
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

const withdrawRunning = computed(() => Boolean(state.value.withdrawRunning || (state.value.running && normalizeBestiaryMode(state.value.activeMode) === 'withdraw')))
const dropAllRunning = computed(() => Boolean(state.value.dropAllRunning || (state.value.running && normalizeBestiaryMode(state.value.activeMode) === 'drop-all')))
const withdrawDisabled = computed(() => Boolean(state.value.withdrawDisabled ?? state.value.disabled))
const dropAllDisabled = computed(() => Boolean(state.value.dropAllDisabled))

const withdrawButtonText = computed(() => {
  if (withdrawRunning.value) {
    const count = Number(state.value.withdrawnCount || 0)
    return count > 0 ? `取出中 ${count}` : '取出中'
  }
  return startingMode.value === 'withdraw' ? '启动中' : '取出魔物'
})

const dropAllButtonText = computed(() => {
  if (dropAllRunning.value) {
    const count = Number(state.value.droppedCount ?? state.value.withdrawnCount ?? 0)
    return count > 0 ? `停止丢弃 ${count}` : '停止丢弃'
  }
  return startingMode.value === 'drop-all' ? '启动中' : '全部丢弃'
})

const lastStopNotice = computed(() => {
  if (state.value.running || !state.value.lastReason) return ''
  return formatBestiaryStopReason(state.value.lastReason, state.value.activeMode)
})

const visibleStopNotice = computed(() => {
  if (!state.value.visible || state.value.running || !isBestiaryNoticeStopReason(state.value.lastReason)) return ''
  return lastStopNotice.value
})

const stopNoticeType = computed(() => getBestiaryStopAlertType(state.value.lastStatus, state.value.lastReason))

const withdrawTitle = computed(() => {
  if (withdrawRunning.value) return '取出中，点击停止'
  if (withdrawDisabled.value) return state.value.withdrawDisabledReason || state.value.disabledReason || '暂不可执行取件'
  return '点击批量取出魔物入包'
})

const dropAllTitle = computed(() => {
  if (dropAllRunning.value) return '全部丢弃中，点击停止（移鼠或失焦也会自动停止）'
  if (dropAllDisabled.value) return state.value.dropAllDisabledReason || '暂不可执行全部丢弃'
  return lastStopNotice.value && normalizeBestiaryMode(state.value.activeMode) === 'drop-all'
    ? `一键将魔物全部丢到地上（不依赖背包）· ${lastStopNotice.value}`
    : '一键将魔物全部丢到地上（不依赖背包，最后 1 只保留在鼠标上）'
})

const overlayTitle = computed(() => {
  if (dropAllRunning.value) return dropAllTitle.value
  if (withdrawRunning.value) return withdrawTitle.value
  return lastStopNotice.value || '魔物园悬浮控制条'
})

const withdrawAriaLabel = computed(() => (withdrawRunning.value ? withdrawButtonText.value : withdrawTitle.value))
const dropAllAriaLabel = computed(() => (dropAllRunning.value ? dropAllButtonText.value : dropAllTitle.value))

function reportContentSize({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const bounds = overlayShell.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds?.height) return
  const width = Math.ceil(bounds.width)
  const height = Math.ceil(bounds.height)
  if (width === lastReportedWidth && height === lastReportedHeight) return
  lastReportedWidth = width
  lastReportedHeight = height
  electronApi.bestiary.resizeOverlay?.({ width, height })
}

function syncInteractiveRects({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const root = overlayShell.value
  if (!root) return
  const rects = collectVisibleInteractiveRects(root, '.drag-handle, button', 2)
  const key = serializeInteractiveRects(rects)
  if (key === lastRectsKey) return
  lastRectsKey = key
  electronApi.bestiary.syncOverlayInteractiveRects?.(rects)
}

function syncGeometry(options = {}) {
  reportContentSize(options)
  syncInteractiveRects(options)
}

function applyState(snapshot) {
  if (!snapshot) return
  if (snapshot.visible === false && !snapshot.running) {
    // 隐藏态保持亮金与警示待命外观与默认尺寸，避免下次重显首帧闪变
    const wasRunning = Boolean(state.value.running)
    const hadNotice = Boolean(visibleStopNotice.value)
    startingMode.value = ''
    hovered.value = false
    dragging.value = false
    state.value = {
      ...state.value,
      ...snapshot,
      visible: false,
      running: false,
      withdrawRunning: false,
      dropAllRunning: false,
      disabled: false,
      withdrawDisabled: false,
      dropAllDisabled: false,
      label: '取出魔物',
      dropAllLabel: '全部丢弃',
      lastReason: ''
    }
    if (hydrated.value && (wasRunning || hadNotice)) void nextTick(syncGeometry)
    return
  }
  state.value = { ...state.value, ...snapshot }
  if (snapshot.running) startingMode.value = ''
  if (hydrated.value) void nextTick(syncGeometry)
}

watch([startingMode, withdrawButtonText, dropAllButtonText, visibleStopNotice], () => {
  if (!hydrated.value) return
  void nextTick(syncGeometry)
})

async function triggerAction(mode) {
  const normalizedMode = normalizeBestiaryMode(mode)
  if (!state.value.visible || startingMode.value) return
  if (normalizedMode === 'withdraw' && withdrawRunning.value) {
    await electronApi.bestiary.stop()
    return
  }
  if (normalizedMode === 'drop-all' && dropAllRunning.value) {
    await electronApi.bestiary.stop()
    return
  }
  if (state.value.running) return
  if (normalizedMode === 'withdraw' && withdrawDisabled.value) return
  if (normalizedMode === 'drop-all' && dropAllDisabled.value) return

  startingMode.value = normalizedMode
  try {
    const result = await electronApi.bestiary.start({ mode: normalizedMode })
    if (!result?.success) {
      const errMsg = result?.error?.message || result?.error || (normalizedMode === 'drop-all' ? '启动全部丢弃失败' : '启动魔物园取件失败')
      state.value = {
        ...state.value,
        ...(normalizedMode === 'drop-all'
          ? { dropAllDisabledReason: errMsg }
          : { disabledReason: errMsg, withdrawDisabledReason: errMsg })
      }
    }
  } finally {
    startingMode.value = ''
  }
}

function handleActionPointer(mode, event) {
  if (event.button === 0) void triggerAction(mode)
}

onMounted(async () => {
  unmounted = false
  disposeState = electronApi.bestiary.onOverlayState((snapshot) => {
    if (!hydrated.value) {
      pendingIncomingSnapshot = snapshot
      return
    }
    applyState(snapshot)
  })
  disposeHover = electronApi.bestiary.onOverlayHover?.((active) => {
    hovered.value = Boolean(active)
  })
  const [initialSnapshot] = await Promise.all([
    Promise.resolve(electronApi.bestiary.getOverlayState()).catch(() => null),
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
.bestiary-overlay {
  position: relative;
  flex: none;
  display: grid;
  grid-template-columns: 28px auto;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  width: max-content;
  min-width: 352px;
  height: max-content;
  min-height: 72px;
  /* 四周预留足量透明内边距以完整容纳执行态呼吸光晕，避免被浮窗边界裁出硬边（透明留白全穿透） */
  padding: 10px 14px 10px 8px;
  font-family: var(--font-ui);
  user-select: none;
}
.bestiary-overlay[data-hydrated='false'] {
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
.control-stack {
  grid-column: 2;
  display: inline-flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}
.button-row {
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 8px;
}
.status-notice {
  pointer-events: none;
  box-sizing: border-box;
  max-width: 560px;
  padding: 4px 10px;
  border-radius: 3px;
  background: rgba(15, 13, 11, 0.92);
  border: 1px solid rgba(226, 184, 114, 0.55);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.72);
  color: #f6e2ba;
  font-size: calc(var(--overlay-font-size, 12px) * 0.92);
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: 0.01em;
  text-align: center;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.92);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.status-notice.is-warning {
  border-color: rgba(242, 122, 86, 0.68);
  color: #ffd8c7;
}
button.poe-overlay-btn--bestiary {
  --poe-btn-font-size: var(--overlay-font-size, 12px);
  --poe-btn-height: max(52px, calc(var(--overlay-font-size, 12px) * 3.8));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.56em);
  -webkit-app-region: no-drag;
  flex: none;
  display: inline-flex;
  width: auto;
  min-width: max(140px, calc(var(--poe-btn-padding-x) * 2 + var(--overlay-font-size, 12px) * 5.6));
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
  gap: var(--overlay-space-2, 6px);
  white-space: nowrap;
  font: 600 var(--overlay-font-size, 12px)/1.2 var(--font-ui);
}
.btn-label {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
button.poe-overlay-btn--withdraw.is-running {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff1cc;
  filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.45));
  cursor: pointer;
  animation: bestiary-breathe 1.8s ease-in-out infinite;
}
button.poe-overlay-btn--drop-all {
  color: #ffd7c6;
  filter: hue-rotate(-18deg) saturate(1.48) brightness(0.95);
}
button.poe-overlay-btn--drop-all:hover:not(:disabled) {
  color: #ffece4;
  filter: hue-rotate(-18deg) saturate(1.56) brightness(1.08);
}
button.poe-overlay-btn--drop-all:active:not(:disabled) {
  color: #ebb5a0;
  filter: hue-rotate(-18deg) saturate(1.36) brightness(0.9);
}
button.poe-overlay-btn--drop-all:disabled {
  color: #9f9587;
  filter: saturate(0.2) brightness(0.62) contrast(0.92);
}
button.poe-overlay-btn--drop-all.is-running {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff0ea;
  cursor: pointer;
  animation: bestiary-drop-breathe 1.4s ease-in-out infinite;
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
.drop-icon {
  width: calc(var(--overlay-font-size, 12px) * 1.25);
  height: calc(var(--overlay-font-size, 12px) * 1.25);
}
.ready-icon {
  color: #f4cc8a;
}
.waiting-icon {
  color: #b7ad9f;
}
.drop-icon {
  color: #ffb89e;
}
.drop-icon.is-muted {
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
  animation: bestiary-pulse 1.4s ease-in-out infinite;
}
.drop-running-dot::before {
  content: '';
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: #ff7e5f;
  box-shadow: 0 0 7px rgba(255, 118, 84, 0.9);
  animation: bestiary-pulse 1.1s ease-in-out infinite;
}
.starting-dot {
  font-size: 15px;
  line-height: 1;
  color: #f4cc8a;
}
.starting-dot--danger {
  color: #ffd0be;
}
@keyframes bestiary-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes bestiary-breathe {
  0%, 100% { filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.5)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
@keyframes bestiary-drop-breathe {
  0%, 100% { filter: hue-rotate(-18deg) saturate(1.56) brightness(1.06) drop-shadow(0 0 5px rgba(242, 92, 62, 0.65)); }
  50% { filter: hue-rotate(-18deg) saturate(1.42) brightness(0.96) drop-shadow(0 0 2px rgba(242, 92, 62, 0.25)); }
}
</style>
