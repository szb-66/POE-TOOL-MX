<template>
  <div class="bag-overlay" :title="overlayTitle">
    <div
      class="drag-handle"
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
      <span v-if="state.stashing" class="stashing-text">入库中 · <kbd class="overlay-kbd">{{ emergencyStopShortcut }}</kbd> 急停</span>
      <span v-else>{{ starting ? '启动中' : state.label }}</span>
    </button>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, onMounted, onUnmounted, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { createOverlayDrag } from '@/utils/useOverlayDrag'

const DEFAULT_DISABLED_REASON = '请同时打开仓库与背包'
const LEGACY_DISABLED_REASON = '等待入库目标与背包同时打开'

function resolveSettingsStore() {
  try {
    const pinia = getCurrentInstance()?.appContext?.config?.globalProperties?.$pinia
    return pinia ? useSettingsStore(pinia) : null
  } catch {
    return null
  }
}

const settingsStore = resolveSettingsStore()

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
let disposeState
const drag = createOverlayDrag((message) => electronApi.bag.moveOverlay(message))

const emergencyStopShortcut = computed(() => (
  state.value?.emergencyStopShortcut || settingsStore?.globalShortcuts?.end || 'Alt+3'
))

const displayDisabledReason = computed(() => {
  const reason = state.value.disabledReason
  if (!reason || reason === LEGACY_DISABLED_REASON) return DEFAULT_DISABLED_REASON
  return reason
})

const overlayTitle = computed(() => {
  if (state.value.stashing) return `入库中 · 按 ${emergencyStopShortcut.value} 随时急停`
  return state.value.disabled ? displayDisabledReason.value : '点击执行自动入库'
})

const buttonAriaLabel = computed(() => {
  if (state.value.stashing) return `入库中，按 ${emergencyStopShortcut.value} 急停`
  return state.value.disabled ? displayDisabledReason.value : state.value.label
})

function applyState(snapshot) {
  if (snapshot) state.value = { ...state.value, ...snapshot }
  if (snapshot?.stashing) starting.value = false
}

async function startStash() {
  if (state.value.disabled || starting.value) return
  starting.value = true
  try {
    const result = await electronApi.bag.startStash()
    if (!result?.success) {
      state.value = {
        ...state.value,
        disabledReason: result?.error || '启动入库失败'
      }
    }
  } finally {
    starting.value = false
  }
}

function startStashFromPointer(event) {
  if (event.button === 0) void startStash()
}

onMounted(async () => {
  disposeState = electronApi.bag.onOverlayState(applyState)
  applyState(await electronApi.bag.getOverlayState())
})

onUnmounted(() => disposeState?.())
</script>

<style scoped>
:global(html), :global(body), :global(#app) {
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: hidden;
  background: transparent !important;
}
.bag-overlay {
  position: relative;
  display: grid;
  grid-template-columns: 28px 1fr;
  gap: var(--overlay-space-1);
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: var(--overlay-space-2);
  font-family: var(--font-ui);
  user-select: none;
}
.drag-handle {
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
}
.drag-handle:active { cursor: grabbing; }
.drag-handle span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--brand-color);
}
button {
  -webkit-app-region: no-drag;
  box-sizing: border-box;
  display: flex;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  gap: var(--overlay-space-2);
  padding: var(--overlay-space-1) var(--overlay-space-2);
  border: 1px solid var(--overlay-border);
  border-radius: var(--overlay-radius-md);
  color: var(--brand-on-color);
  background: var(--brand-color);
  box-shadow: var(--overlay-shadow), inset 0 1px rgba(255, 255, 255, .14);
  font: 700 var(--overlay-font-size)/1.2 var(--font-ui);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .15s ease, border-color .15s ease, color .15s ease;
}
button:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--brand-color) 84%, white);
  background: color-mix(in srgb, var(--brand-color) 84%, white);
}
button:active:not(:disabled) { transform: translateY(1px); }
button:disabled {
  border-color: var(--border-base);
  color: var(--text-secondary);
  background: var(--overlay-surface);
  cursor: not-allowed;
}
button.is-stashing,
button.is-stashing:disabled {
  border-color: var(--brand-color);
  color: var(--text-primary);
  background: var(--overlay-surface-raised);
  box-shadow: var(--overlay-shadow), 0 0 0 1px color-mix(in srgb, var(--brand-color) 28%, transparent);
  animation: bag-stashing-breathe 1.8s ease-in-out infinite;
}
.status-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ready-icon,
.waiting-icon {
  width: 15px;
  height: 15px;
}
.starting-dot {
  font-size: 15px;
  line-height: 1;
}
.stashing-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--success-color);
  box-shadow: 0 0 6px color-mix(in srgb, var(--success-color) 75%, transparent);
  animation: bag-dot-pulse 1.4s ease-in-out infinite;
}
.stashing-text {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--overlay-font-size-small);
  font-weight: 600;
}
.overlay-kbd {
  display: inline-block;
  padding: 0 4px;
  border: 1px solid var(--overlay-kbd-border);
  border-radius: 3px;
  background: var(--overlay-kbd-bg);
  color: var(--brand-color);
  font-family: var(--font-numeric);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
@keyframes bag-dot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes bag-stashing-breathe {
  0%, 100% { border-color: var(--brand-color); }
  50% { border-color: color-mix(in srgb, var(--brand-color) 42%, var(--border-base)); }
}
</style>
