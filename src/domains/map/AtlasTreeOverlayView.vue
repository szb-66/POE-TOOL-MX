<template>
  <div class="atlas-overlay" :class="{ 'is-passthrough': clickThrough }">
    <header
      class="atlas-overlay__header"
      @pointerdown="handleHeaderPointerDown"
      @pointermove="drag.pointerMove"
      @pointerup="drag.pointerUp"
      @pointercancel="drag.pointerUp"
    >
      <div class="header-left">
        <div class="poe-drag-grip" title="按住拖动悬浮参考窗">
          <span /><span /><span />
        </div>
        <span class="header-title">{{ lang === 'en' ? 'Atlas Tree' : '异界天赋' }}</span>
        <span class="header-points" :title="planName">
          {{ allocatedNodeIds.length }}/{{ maxPoints }}
        </span>
      </div>

      <div class="header-controls">
        <div class="opacity-control" title="调节浮窗透明度 (40%~100%)">
          <button type="button" class="poe-mini-btn" aria-label="降低透明度" @click.stop="stepOpacity(-10)">−</button>
          <button type="button" class="poe-mini-btn poe-mini-btn--val" title="点击快速切换常用透明度" @click.stop="cycleOpacity">
            {{ opacity }}%
          </button>
          <button type="button" class="poe-mini-btn" aria-label="提高透明度" @click.stop="stepOpacity(10)">+</button>
        </div>

        <button
          type="button"
          class="poe-toggle-btn"
          :class="{ 'is-on': clickThrough }"
          :aria-pressed="clickThrough ? 'true' : 'false'"
          title="切换点击穿透（穿透后鼠标移至顶栏仍可随时点击取消）"
          @click.stop="toggleClickThrough"
        >
          <span class="poe-orb" aria-hidden="true" />
          <span>{{ lang === 'en' ? 'Pass' : '穿透' }}</span>
        </button>

        <button
          type="button"
          class="poe-action-btn"
          title="居中复位视图"
          @click.stop="handleResetView"
        >
          {{ lang === 'en' ? 'Fit' : '居中' }}
        </button>

        <button
          type="button"
          class="poe-action-btn poe-action-btn--close"
          aria-label="关闭悬浮窗"
          title="关闭悬浮参考窗"
          @click.stop="handleClose"
        >
          ×
        </button>
      </div>
    </header>

    <main class="atlas-overlay__body">
      <AtlasTreeCanvas
        ref="canvasRef"
        :graph="graph"
        :allocated-node-ids="allocatedNodeIds"
        :variants="variants"
        :lang="lang"
        :readonly="true"
      />
    </main>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { electronApi } from '@/api/electron.js'
import { createOverlayDrag } from '@/utils/useOverlayDrag.js'
import { loadAtlasGraphAsync } from '@/utils/atlasTree/loader.js'
import { solveAtlasPlan } from '@/utils/atlasTree/solver.js'
import { ATLAS_TREE_OVERLAY_PREVIEW_KEY } from '@/stores/atlasTree.js'
import AtlasTreeCanvas from './components/AtlasTreeCanvas.vue'

const OPACITY_STEPS = [100, 85, 65, 45]

const canvasRef = ref(null)
const graph = shallowRef(null)
const planName = ref('异界天赋')
const lang = ref('zh')
const maxPoints = ref(150)
const allocatedNodeIds = ref([])
const variants = ref({})
const opacity = ref(92)
const clickThrough = ref(false)

let unsubscribeState = null
let unmounted = false

const drag = createOverlayDrag((payload) => {
  electronApi.atlasTreeOverlay.move(payload)
})

function handleHeaderPointerDown(event) {
  if (event.target?.closest?.('button')) return
  drag.pointerDown(event)
}

function normalizeOverlayVariants(rawVariants) {
  const clean = {}
  if (!rawVariants || typeof rawVariants !== 'object') return clean
  for (const [nodeId, rawEffect] of Object.entries(rawVariants)) {
    const eff = Number(rawEffect)
    if (Number.isInteger(eff) && eff > 0) {
      clean[String(nodeId)] = eff
    }
  }
  return clean
}

function applyOverlayState(payload) {
  if (!payload || typeof payload !== 'object') return
  if (Number.isFinite(Number(payload.opacity))) {
    opacity.value = Math.max(40, Math.min(100, Math.round(Number(payload.opacity))))
  }
  if ('clickThrough' in payload) {
    clickThrough.value = Boolean(payload.clickThrough)
  }
  const snap = payload.snapshot
  if (snap && typeof snap === 'object') {
    planName.value = String(snap.planName || '异界天赋')
    lang.value = snap.lang === 'en' ? 'en' : 'zh'
    maxPoints.value = Number(snap.maxPoints) || 150
    allocatedNodeIds.value = Array.isArray(snap.allocatedNodeIds) ? snap.allocatedNodeIds.map(String) : []
    variants.value = normalizeOverlayVariants(snap.variants)
  }
}

function readBrowserPreviewSnapshot() {
  try {
    const raw = localStorage.getItem(ATLAS_TREE_OVERLAY_PREVIEW_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function stepOpacity(delta) {
  const next = Math.max(40, Math.min(100, opacity.value + delta))
  opacity.value = next
  await electronApi.atlasTreeOverlay.setOpacity(next)
}

async function cycleOpacity() {
  const next = OPACITY_STEPS.find((v) => v < opacity.value) ?? OPACITY_STEPS[0]
  opacity.value = next
  await electronApi.atlasTreeOverlay.setOpacity(next)
}

async function toggleClickThrough() {
  const next = !clickThrough.value
  clickThrough.value = next
  await electronApi.atlasTreeOverlay.setClickThrough(next)
}

function handleResetView() {
  if (allocatedNodeIds.value.length > 0) {
    canvasRef.value?.fitToAllocated()
  } else {
    canvasRef.value?.fitToView()
  }
}

async function handleClose() {
  await electronApi.atlasTreeOverlay.close()
}

onMounted(async () => {
  unmounted = false
  unsubscribeState = electronApi.atlasTreeOverlay.onState((nextState) => {
    if (!unmounted) applyOverlayState(nextState)
  })

  const [loadedGraph, initialState] = await Promise.all([
    loadAtlasGraphAsync(),
    electronApi.atlasTreeOverlay.getState().catch(() => null)
  ])
  if (unmounted) return
  graph.value = loadedGraph

  if (initialState?.snapshot) {
    applyOverlayState(initialState)
  } else {
    if (initialState) applyOverlayState(initialState)
    const previewSnap = readBrowserPreviewSnapshot()
    if (previewSnap?.allocatedNodeIds?.length) {
      applyOverlayState({ snapshot: previewSnap })
    } else {
      const demo = solveAtlasPlan(loadedGraph, {
        budget: 125,
        mainStrategyId: 'strongboxes',
        secondaryModuleIds: ['explicit_mod_effect', 'eater_of_worlds'],
        lang: 'zh'
      })
      allocatedNodeIds.value = demo.allocatedNodeIds
      variants.value = demo.variants
    }
  }

  await nextTick()
  handleResetView()
})

onBeforeUnmount(() => {
  unmounted = true
  drag.dispose()
  unsubscribeState?.()
  unsubscribeState = null
})
</script>

<style scoped lang="less">
.atlas-overlay {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid #846037;
  border-radius: 0;
  background: rgba(8, 8, 10, 0.96);
  color: #e6d8bc;
  box-shadow: inset 0 0 0 1px rgba(255, 220, 132, 0.1);
  user-select: none;

  &.is-passthrough {
    border-color: rgba(164, 128, 72, 0.85);
  }
}

.atlas-overlay__header {
  flex: 0 0 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 7px;
  background:
    linear-gradient(180deg, rgba(36, 26, 15, 0.72), rgba(14, 11, 8, 0.88)),
    url('../../assets/images/poe-native/story-header-bar.png') center / 100% 100% no-repeat,
    url('../priceCheck/art/group.png') center / 100% 100% no-repeat;
  border-bottom: 1px solid #6b4e2c;
  cursor: grab;
  touch-action: none;
  -webkit-app-region: no-drag;

  &:active {
    cursor: grabbing;
  }
}

.header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.poe-drag-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 3px 5px;
  border: 1px solid rgba(132, 96, 55, 0.58);
  background: rgba(10, 9, 8, 0.82);

  span {
    display: block;
    width: 2.5px;
    height: 2.5px;
    border-radius: 50%;
    background: #e8be74;
    box-shadow: 0 0 3px rgba(255, 214, 128, 0.65);
  }
}

.header-title {
  color: #ffe99e;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-shadow: 0 1px 2px #000;
  white-space: nowrap;
}

.header-points {
  padding: 1px 6px;
  border: 1px solid rgba(132, 96, 55, 0.54);
  background: rgba(10, 9, 8, 0.82);
  color: #ffdc84;
  font-family: var(--font-numeric);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.header-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.opacity-control {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(132, 96, 55, 0.56);
  background: rgba(12, 10, 8, 0.82);
}

.poe-mini-btn,
.poe-toggle-btn,
.poe-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 21px;
  padding: 0 6px;
  border: 1px solid rgba(132, 96, 55, 0.56);
  border-radius: 0;
  background:
    linear-gradient(180deg, rgba(44, 33, 20, 0.72), rgba(16, 13, 10, 0.9)),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  color: #d8c6a0;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  -webkit-app-region: no-drag;
  transition: filter 0.12s ease, color 0.12s ease;

  &:hover {
    color: #fff0be;
    filter: brightness(1.24);
  }
}

.poe-mini-btn {
  height: 19px;
  padding: 0 5px;
  border: 0;
  background: transparent;
}

.poe-mini-btn--val {
  min-width: 34px;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  color: #f3dca0;
}

.poe-toggle-btn.is-on {
  border-color: #c89b4b;
  color: #ffe38f;
}

.poe-orb {
  width: 11px;
  height: 11px;
  flex: none;
  border-radius: 50%;
  background: url('../priceCheck/art/empty.png') center / contain no-repeat;
}

.poe-toggle-btn.is-on .poe-orb {
  background-image: url('../priceCheck/art/check.png');
}

.poe-action-btn--close {
  width: 22px;
  padding: 0;
  font-size: 14px;
  color: #e4b8a8;

  &:hover {
    color: #ffd5c8;
  }
}

.atlas-overlay__body {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  overflow: hidden;
}
</style>
