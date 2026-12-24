<template>
  <main class="map-tracker-overlay" :class="{ 'is-paused': isPaused }">
    <div
      class="drag-handle"
      title="拖动浮窗"
      @pointerdown="drag.pointerDown"
      @pointermove="drag.pointerMove"
      @pointerup="drag.pointerUp"
      @pointercancel="drag.pointerUp"
    >
      <span />
      <span />
      <span />
    </div>
    <strong class="timer">{{ duration }}</strong>
    <div class="details">
      <span class="map-name">{{ mapLabel(run?.areaName) || '等待地图' }}</span>
      <span class="portals">传送门 {{ run?.portalsUsed ?? '—' }}</span>
    </div>
  </main>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { mapLabel } from '../../../shared/mapTrackerLabels.js'
import { electronApi } from '@/api/electron.js'
import { createOverlayDrag } from '@/utils/useOverlayDrag.js'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale.js'
import { formatDuration } from './formatters.js'

useOverlayFontScale('mapTracker')

const snapshot = ref({ settings: { overlay: {}, paused: false }, activeRun: null })
let dispose

const drag = createOverlayDrag(message => electronApi.mapTracker.moveOverlay(message))
const run = computed(() => snapshot.value.activeRun)
const isPaused = computed(() => snapshot.value.settings?.paused === true)
const duration = computed(() => formatDuration(run.value?.activeDurationMs || 0))

onMounted(async () => {
  dispose = electronApi.mapTracker.onSnapshot((value) => { snapshot.value = value })
  const result = await electronApi.mapTracker.getStatus()
  if (result?.data) snapshot.value = result.data
})

onUnmounted(() => dispose?.())
</script>

<style scoped>
.map-tracker-overlay {
  position: relative;
  box-sizing: border-box;
  width: 100vw;
  height: 100vh;
  padding: 22px 14px 10px;
  border: 1px solid rgba(176, 139, 76, 0.72);
  border-radius: 8px;
  background: rgba(15, 18, 22, 0.94);
  color: #efe8da;
  font: var(--overlay-font-size)/1.3 var(--font-ui);
  user-select: none;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 4px;
}

.map-tracker-overlay.is-paused {
  border-color: rgba(230, 162, 60, 0.55);
}

.timer {
  display: block;
  font-size: calc(29px * var(--overlay-font-scale));
  line-height: 1.1;
  font-weight: 700;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  color: #f2dab0;
}

.map-tracker-overlay.is-paused .timer {
  color: #b7a88f;
}

.details {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: var(--overlay-font-size);
  line-height: 1.3;
}

.map-name {
  min-width: 0;
  flex: 1;
  font-weight: 500;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.portals {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: #c8c1b4;
}

.drag-handle {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 72px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: grab;
  touch-action: none;
  z-index: 2;
}

.drag-handle:active {
  cursor: grabbing;
}

.drag-handle span {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: #c3a26a;
}
</style>
