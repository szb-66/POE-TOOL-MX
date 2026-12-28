<template>
  <main class="map-tracker-overlay">
    <div class="poe-timer" :class="{ 'is-waiting': !isTrackingActive }">
      <div
        class="drag-handle"
        title="拖动计时器浮窗"
        @pointerdown="drag.pointerDown"
        @pointermove="drag.pointerMove"
        @pointerup="drag.pointerUp"
        @pointercancel="drag.pointerUp"
      >
        <span />
        <span />
        <span />
      </div>
      <div class="timer-body">
        <i class="live-dot" :class="{ waiting: !isTrackingActive }" :title="isTrackingActive ? '计时中' : '等待进图'" aria-hidden="true" />
        <strong class="timer" :class="{ 'is-waiting': !isTrackingActive }">{{ duration }}</strong>
        <span class="v-sep" aria-hidden="true" />
        <span class="map-name" :class="{ 'is-waiting': !isTrackingActive }" :title="displayMapName">{{ displayMapName }}</span>
        <span class="portals" title="传送门"><i class="portal-gem" aria-hidden="true" />{{ portalsText }}</span>
      </div>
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

const snapshot = ref({ settings: { overlay: {} }, activeRun: null })
let dispose

const drag = createOverlayDrag(message => electronApi.mapTracker.moveOverlay(message))
const run = computed(() => snapshot.value.activeRun)
const isTrackingActive = computed(() => Boolean(run.value && (run.value.areaName || run.value.areaId)))
const displayMapName = computed(() => mapLabel(run.value?.areaName) || '等待地图')
const portalsText = computed(() => run.value?.portalsUsed ?? '—')
const duration = computed(() => {
  const raw = formatDuration(run.value?.activeDurationMs || 0)
  return /^\d:\d{2}$/.test(raw) ? `0${raw}` : raw
})

onMounted(async () => {
  dispose = electronApi.mapTracker.onSnapshot((value) => { snapshot.value = value })
  const result = await electronApi.mapTracker.getStatus()
  if (result?.data) snapshot.value = result.data
})

onUnmounted(() => dispose?.())
</script>

<style scoped>
.map-tracker-overlay {
  --poe-text: #e4d6b9;
  --poe-inactive: #bababa;
  --poe-gold: #ffdc84;
  --poe-border: #846037;

  position: relative;
  box-sizing: border-box;
  width: 100vw;
  height: 100vh;
  padding: 6px 0 0;
  background: transparent;
  user-select: none;
  overflow: hidden;
  font-family: var(--font-ui, "Segoe UI Variable", "Microsoft YaHei UI", sans-serif);
}

.poe-timer {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: stretch;
  background: linear-gradient(180deg, rgba(24, 19, 14, 0.95) 0%, rgba(10, 10, 11, 0.94) 55%, rgba(6, 6, 7, 0.96) 100%);
  border: 1px solid var(--poe-border);
  box-shadow:
    inset 0 0 0 1px rgba(255, 220, 132, 0.14),
    inset 0 1px 0 rgba(255, 229, 150, 0.24),
    0 4px 12px rgba(0, 0, 0, 0.78);
  color: var(--poe-text);
  transition: border-color 0.14s ease, filter 0.14s ease;
}

.poe-timer.is-waiting {
  border-color: #6b5233;
}

.poe-timer::before {
  content: '';
  position: absolute;
  left: 6px;
  right: 6px;
  top: -6px;
  height: 12px;
  background: url('../../assets/images/poe-native/timer-crest.png') center / contain no-repeat;
  pointer-events: none;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.95));
  z-index: 2;
}

.poe-timer::after {
  content: '';
  position: absolute;
  inset: 2px;
  pointer-events: none;
  border: 1px solid rgba(81, 64, 44, 0.55);
}

.drag-handle {
  flex: 0 0 calc(11px * var(--overlay-font-scale, 1));
  min-width: 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2.5px;
  background: url('../priceCheck/art/group.png') center / cover no-repeat;
  border-right: 1px solid rgba(132, 96, 55, 0.55);
  cursor: grab;
  touch-action: none;
  -webkit-app-region: no-drag;
  opacity: 0.78;
  transition: filter 0.12s ease, opacity 0.12s ease;
  z-index: 1;
}

.poe-timer:hover .drag-handle {
  opacity: 1;
  filter: brightness(1.28);
}

.drag-handle:active {
  cursor: grabbing;
}

.drag-handle span {
  display: block;
  width: 2.5px;
  height: 2.5px;
  border-radius: 50%;
  background: #e6bd72;
  box-shadow: 0 1px 1px #000;
}

.timer-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: calc(6px * var(--overlay-font-scale, 1));
  padding: 0 7px 0 6px;
  background: url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: #72d99a;
  box-shadow: 0 0 6px rgba(114, 217, 154, 0.7);
}

.live-dot.waiting {
  background: #8a8377;
  box-shadow: none;
}

.timer {
  flex: 0 0 auto;
  font-family: var(--font-numeric, "Cascadia Mono", Consolas, monospace);
  font-size: calc(15px * var(--overlay-font-scale, 1));
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--poe-gold);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95), 0 0 8px rgba(255, 206, 110, 0.22);
}

.timer.is-waiting {
  color: var(--poe-inactive);
  text-shadow: 0 1px 2px #000;
}

.v-sep {
  width: 1px;
  height: calc(14px * var(--overlay-font-scale, 1));
  background: linear-gradient(180deg, transparent, #846037, transparent);
  flex: 0 0 auto;
}

.map-name {
  min-width: 0;
  flex: 1 1 auto;
  font-size: calc(11.5px * var(--overlay-font-scale, 1));
  line-height: 1.2;
  font-weight: 500;
  color: var(--poe-text);
  text-shadow: 0 1px 2px #000;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.map-name.is-waiting {
  color: var(--poe-inactive);
}

.portals {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
  padding: 1px 5px 1px 3px;
  border: 1px solid rgba(132, 96, 55, 0.52);
  background: rgba(14, 11, 8, 0.85);
  color: var(--poe-text);
  font-family: var(--font-numeric, "Cascadia Mono", Consolas, monospace);
  font-size: calc(11px * var(--overlay-font-scale, 1));
  font-weight: 600;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.poe-timer.is-waiting .portals {
  color: var(--poe-inactive);
  border-color: rgba(132, 96, 55, 0.34);
}

.portal-gem {
  width: calc(11px * var(--overlay-font-scale, 1));
  height: calc(11px * var(--overlay-font-scale, 1));
  display: inline-block;
  flex: 0 0 auto;
  background: url('../priceCheck/art/portal.png') center / contain no-repeat;
}
</style>
