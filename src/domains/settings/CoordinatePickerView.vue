<template>
  <div class="coordinate-picker" @click="handlePick" @pointerdown="handlePointerDown" @pointermove="handlePointerMove" @pointerup="handlePointerUp">
    <div v-if="selection" class="coordinate-picker__selection" :class="{ 'is-invalid': bagAspectInvalid }" :style="selectionStyle"></div>
    <div class="coordinate-picker__tip">
      <strong>{{ pickerTitle }}</strong>
      <span v-if="context.mode === 'region'" :class="{ 'is-error': bagAspectInvalid }">{{ regionHint }}</span>
      <span v-else>移动到目标点后单击确认，按 Esc 取消</span>
      <button v-if="context.mode === 'region'" type="button" :disabled="!selectionValid" @pointerdown.stop @pointerup.stop @click.stop="confirmRegion">确认选区</button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { electronApi } from '@/api/electron'
import { INVENTORY_SLOT_ASPECT_RATIO } from '../../../shared/inventorySettings.js'

const context = reactive({ mode: 'point', purpose: '', minimumSize: { width: 20, height: 10 }, scaleFactor: 1 })
const dragStart = ref(null)
const selection = ref(null)

const REGION_GRIDS = {
  'puzzle-inventory': { columns: 6, rows: 10 },
  'puzzle-atlas': { columns: 3, rows: 3 },
  'bag-inventory': { columns: 12, rows: 5 },
  'faustus-grid': { columns: 12, rows: 12 },
  'junfeng-grid': { columns: 12, rows: 11 }
}

const normalizedSelection = computed(() => {
  if (!selection.value) return null
  const { start, end } = selection.value
  return {
    left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y)
  }
})
const physicalSize = computed(() => ({
  width: Math.round((normalizedSelection.value?.right - normalizedSelection.value?.left || 0) * context.scaleFactor),
  height: Math.round((normalizedSelection.value?.bottom - normalizedSelection.value?.top || 0) * context.scaleFactor)
}))
const sizeEnough = computed(() => physicalSize.value.width >= context.minimumSize.width && physicalSize.value.height >= context.minimumSize.height)
const bagGridAspect = computed(() => {
  if (context.purpose !== 'bag-inventory' || !selection.value) return { valid: true, slotW: 0, slotH: 0, ratio: 1 }
  const slotW = physicalSize.value.width / 12
  const slotH = physicalSize.value.height / 5
  const ratio = slotH > 0 ? slotW / slotH : 0
  return {
    valid: ratio >= INVENTORY_SLOT_ASPECT_RATIO.min && ratio <= INVENTORY_SLOT_ASPECT_RATIO.max,
    slotW,
    slotH,
    ratio
  }
})
const bagAspectInvalid = computed(() => Boolean(selection.value && sizeEnough.value && !bagGridAspect.value.valid))
const selectionValid = computed(() => sizeEnough.value && bagGridAspect.value.valid)
const selectionStyle = computed(() => {
  const region = normalizedSelection.value
  const grid = context.grid || REGION_GRIDS[context.purpose] || null
  const lineColor = bagAspectInvalid.value ? 'rgba(245,158,11,.85)' : 'rgba(34,211,238,.8)'
  return region ? {
    left: `${region.left}px`, top: `${region.top}px`,
    width: `${region.right - region.left}px`, height: `${region.bottom - region.top}px`,
    ...(grid ? {
      backgroundSize: `${100 / grid.columns}% ${100 / grid.rows}%`,
      backgroundImage: `linear-gradient(to right, ${lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`
    } : {})
  } : {}
})
const pickerTitle = computed(() => {
  if (context.mode !== 'region') return '点击选取坐标'
  if (context.title) return context.title
  if (context.purpose === 'puzzle-inventory') return '框选完整的 6×10 碎片仓库'
  if (context.purpose === 'puzzle-atlas') return '框选完整的 3×3 海图区'
  if (context.purpose === 'bag-inventory') return '框选右侧原生 12×5（60 格）背包'
  if (context.purpose === 'faustus-grid') return '框选完整的 12×12 浮士德市集网格'
  if (context.purpose === 'junfeng-grid') return '框选完整的 12×11 君锋镇奖励网格'
  return '拖动框选目标区域'
})
const regionHint = computed(() => {
  if (selection.value) {
    if (bagAspectInvalid.value) {
      return `单格宽高比例异常（当前约 ${Math.round(bagGridAspect.value.slotW)}×${Math.round(bagGridAspect.value.slotH)}，比例 ${bagGridAspect.value.ratio.toFixed(2)}），请仅框选右侧原生 12×5 背包，勿包含国服左侧额外小背包或上方装备栏`
    }
    if (context.purpose === 'bag-inventory' && selectionValid.value) {
      return `${physicalSize.value.width} × ${physicalSize.value.height} 物理像素（单格约 ${Math.round(bagGridAspect.value.slotW)}×${Math.round(bagGridAspect.value.slotH)}），请确认青色网格线与原生 12×5 格子对齐，按 Enter 或点击确认`
    }
    return `${physicalSize.value.width} × ${physicalSize.value.height} 物理像素${selectionValid.value ? '，按 Enter 或点击确认' : `，最小 ${context.minimumSize.width} × ${context.minimumSize.height}`}`
  }
  return context.hint || (context.purpose === 'puzzle-inventory'
    ? '贴近仓库网格外边框，从左上角拖到右下角，包含全部 60 格'
    : context.purpose === 'puzzle-atlas'
      ? '贴近海图网格外边框，从左上角拖到右下角，包含完整九格'
      : context.purpose === 'bag-inventory'
        ? '请先打开游戏背包界面（默认按 I），仅框选右侧原生 12×5（60 格）背包外框，请勿包含国服左侧额外小背包或上方装备栏；窗口化移动游戏窗口后需重新框选，按 Esc 取消'
        : context.purpose === 'faustus-grid'
          ? '请先打开浮士德市集界面，贴近 12×12 网格外边框从左上角拖到右下角，包含全部 144 格，按 Esc 取消'
          : context.purpose === 'junfeng-grid'
            ? '请先打开君锋镇异界冒险的地图物品收获面板，贴近 12×11 收获网格外边框从左上角拖到右下角，包含全部 132 格，按 Esc 取消'
            : '拖动框选目标区域，按 Esc 取消')
})

const handlePick = (event) => {
  if (context.mode !== 'point') return
  electronApi.window.submitScreenCoordinate({
    x: event.clientX,
    y: event.clientY
  })
}

function pointer(event) {
  return { x: Math.max(0, Math.min(window.innerWidth, event.clientX)), y: Math.max(0, Math.min(window.innerHeight, event.clientY)) }
}

function handlePointerDown(event) {
  if (context.mode !== 'region' || event.button !== 0) return
  event.currentTarget.setPointerCapture(event.pointerId)
  dragStart.value = pointer(event)
  selection.value = { start: dragStart.value, end: dragStart.value }
}

function handlePointerMove(event) {
  if (!dragStart.value) return
  selection.value = { start: dragStart.value, end: pointer(event) }
}

function handlePointerUp(event) {
  if (!dragStart.value) return
  selection.value = { start: dragStart.value, end: pointer(event) }
  dragStart.value = null
}

function confirmRegion() {
  if (!selectionValid.value) return
  electronApi.window.submitScreenRegion(normalizedSelection.value)
}

const handleKeydown = (event) => {
  if (event.key === 'Escape') {
    electronApi.window.cancelScreenCoordinatePicker()
  } else if (event.key === 'Enter' && context.mode === 'region') {
    confirmRegion()
  }
}

onMounted(async () => {
  Object.assign(context, await electronApi.window.getScreenPickerContext() || {})
  window.addEventListener('keydown', handleKeydown)
})
onUnmounted(() => window.removeEventListener('keydown', handleKeydown))
</script>

<style scoped>
.coordinate-picker {
  width: 100vw;
  height: 100vh;
  display: grid;
  place-items: center;
  cursor: crosshair;
  user-select: none;
  background: rgba(15, 23, 42, 0.18);
}

.coordinate-picker__tip {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 20px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: 8px;
  background: rgba(17, 24, 39, 0.88);
  color: #fff;
  text-align: center;
  pointer-events: none;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.35);
}

.coordinate-picker__tip span {
  color: #d1d5db;
  font-size: 13px;
  max-width: 560px;
  line-height: 1.45;
}
.coordinate-picker__tip span.is-error {
  color: #fde68a;
  font-weight: 500;
}

.coordinate-picker__tip button { align-self: center; padding: 6px 18px; border: 0; border-radius: 5px; cursor: pointer; pointer-events: auto; }
.coordinate-picker__tip button:disabled { cursor: not-allowed; opacity: 0.45; }
.coordinate-picker__selection { position: fixed; box-sizing: border-box; border: 2px solid #22d3ee; background-color: rgba(34, 211, 238, 0.12); pointer-events: none; box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.2); }
.coordinate-picker__selection.is-invalid { border-color: #f59e0b; background-color: rgba(245, 158, 11, 0.14); }
</style>
