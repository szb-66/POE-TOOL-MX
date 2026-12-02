<template>
  <el-card class="inventory-card" shadow="never">
    <template #header>
      <div class="inventory-card-header">
        <div class="inventory-card-heading">
          <span class="inventory-card-title">
            <strong>碎片仓库</strong>
            <el-tooltip content="点击格子“修正类型”，右键“逆时针旋转角度”；点击格子右上角锁按钮可将该格排除在计算和自动放入之外" placement="top" effect="dark">
              <el-icon class="inventory-help-icon" tabindex="0" aria-label="查看碎片仓库操作说明"><QuestionFilled /></el-icon>
            </el-tooltip>
          </span>
          <el-button size="small" :disabled="executing || analyzing || probingBorder || !hasInventoryResults" @click="clearAllInventoryPages">
            清空两页结果
          </el-button>
        </div>
        <div class="inventory-card-toolbar">
          <div class="inventory-toolbar-group">
            <span class="inventory-toolbar-label">
              本机校准
              <el-tooltip content="逐项核对不确定格或人工修正，保存后立即更新仓库并用于后续识别" placement="top" effect="dark">
                <el-icon class="inventory-help-icon" tabindex="0" aria-label="查看本机校准说明"><QuestionFilled /></el-icon>
              </el-tooltip>
            </span>
            <el-button size="small" type="primary" plain :disabled="!calibrationQueueCount || analyzing || executing" @click="$emit('open-guided-calibration')">
              校准本机素材（{{ calibrationQueueCount }}）
            </el-button>
            <el-button size="small" @click="$emit('open-calibration-dialog')">
              素材管理（{{ calibrationSamples.length }}）
            </el-button>
          </div>
          <div class="inventory-toolbar-group">
            <span class="inventory-toolbar-label">识别结果</span>
            <el-button type="primary" size="small" :loading="analyzing" :disabled="executing || probingBorder" @click="startAnalysis">
              {{ analyzing ? (analysisProgressText || '正在自动识别…') : '自动识别两页' }}
            </el-button>
            <el-radio-group v-model="selectedInventoryPage" class="inventory-page-tabs" size="small" :disabled="analyzing || executing">
              <el-radio-button :value="1">第1页</el-radio-button>
              <el-radio-button :value="2">第2页</el-radio-button>
            </el-radio-group>
            <el-tag :type="currentPageState.recognized ? 'success' : 'info'">
              {{ currentPageState.recognized ? `可用 ${currentPageAvailableCount} 块` : '未识别' }}
            </el-tag>
            <el-tag v-if="currentPageLockedCount" type="warning">已锁定 {{ currentPageLockedCount }} 格</el-tag>
            <el-tag v-if="uncertainCount" type="warning">{{ uncertainCount }} 格待确认</el-tag>
          </div>
        </div>
      </div>
    </template>

    <div class="inventory-grid">
      <div
        v-for="slot in slots"
        :key="`${slot.row}-${slot.column}`"
        class="inventory-slot-shell"
        @pointerenter="showSlotTooltip(slot, $event)"
        @pointerleave="hideSlotTooltip(slot)"
        @focusin="showSlotTooltip(slot, $event)"
        @focusout="hideSlotTooltip(slot)"
      >
        <button
          type="button"
          class="inventory-slot"
          :class="{
            empty: !slot.occupied && !slot.candidate,
            candidate: slot.candidate && !slot.occupied,
            uncertain: slot.uncertain,
            corrected: slot.corrected,
            locked: isSlotLocked(slot),
            selected: sourceCellBySlot.has(slotKey(slot))
          }"
          :disabled="executing"
          @click="openSlotMenu(slot, $event)"
          @contextmenu.prevent="rotateSlot(slot)"
        >
          <PuzzleGlyph v-if="slot.occupied" :type="slot.type" :orientation="slot.orientation" />
          <span v-else-if="slot.candidate" class="candidate-mark">?</span>
          <span v-else class="empty-mark">·</span>
          <em v-if="slot.occupied && slot.uncertain" class="uncertain-mark">?</em>
          <em v-if="slot.occupied && slot.mods?.status === 'unknown'" class="mod-unknown-mark" aria-label="词缀未知">词?</em>
          <em v-if="slot.calibrated" class="calibration-mark">校</em>
          <em v-if="slot.occupied" class="orientation-badge">{{ slot.orientation }}°</em>
          <b v-if="sourceCellBySlot.has(slotKey(slot))" class="source-index">
            {{ sourceCellBySlot.get(slotKey(slot)) + 1 }}
          </b>
        </button>
        <button
          type="button"
          class="slot-lock-button"
          :class="{ active: isSlotLocked(slot) }"
          :disabled="executing || resumeIndex > 0"
          :title="lockButtonTitle(slot)"
          :aria-label="lockButtonTitle(slot)"
          @click.stop="toggleSlotLock(slot)"
          @contextmenu.stop.prevent
        >
          <el-icon><Lock v-if="isSlotLocked(slot)" /><Unlock v-else /></el-icon>
        </button>
      </div>
    </div>

    <el-tooltip
      v-model:visible="tooltipVisible"
      :virtual-ref="tooltipTriggerRef"
      virtual-triggering
      placement="top"
      effect="dark"
    >
      <template #content>
        <template v-for="slot in hoveredSlotList" :key="slotKey(slot)">
          <div v-for="(line, index) in slotTooltipLines(slot)" :key="`${index}-${line}`" class="mod-tooltip-line">{{ line }}</div>
        </template>
      </template>
    </el-tooltip>

    <el-popover
      v-model:visible="menuVisible"
      :virtual-ref="menuTriggerRef"
      virtual-triggering
      trigger="click"
      placement="bottom"
      :width="112"
      popper-class="inventory-slot-menu-popper"
    >
      <div v-if="activeMenuSlot" class="inventory-slot-menu" role="menu">
        <button
          type="button"
          class="inventory-slot-menu-item"
          role="menuitem"
          :disabled="activeMenuSlot.typeSource === 'copy'"
          @click="selectSlotCommand('empty')"
        >
          空格
        </button>
        <button
          v-for="option in typeOptions"
          :key="option.value"
          type="button"
          class="inventory-slot-menu-item"
          role="menuitem"
          :disabled="activeMenuSlot.typeSource === 'copy' && option.value !== activeMenuSlot.type"
          @click="selectSlotCommand(option.value)"
        >
          {{ option.label }}
        </button>
      </div>
    </el-popover>

    <div v-if="warnings.length" class="warning-summary">
      <el-icon><Warning /></el-icon>
      {{ warnings.slice(0, 3).map(item => item.message || item).join('；') }}
      <span v-if="warnings.length > 3">等 {{ warnings.length }} 条</span>
    </div>
  </el-card>
</template>

<script setup>
import { computed, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { Lock, QuestionFilled, Unlock, Warning } from '@element-plus/icons-vue'
import PuzzleGlyph from '../PuzzleGlyph.vue'
import { usePuzzleStore } from '../../../stores/puzzle.js'
import { fragmentModTooltipLines } from '../../../utils/chartModPresentation.js'
import { isEmergencyCancellation } from '../../../utils/emergencyStopResult.js'

const props = defineProps({
  typeOptions: { type: Array, required: true },
  solutionFeedback: { type: Object, default: null }
})

defineEmits(['open-guided-calibration', 'open-calibration-dialog'])

const store = usePuzzleStore()
const {
  selectedInventoryPage,
  inventoryPages,
  lockedSlots,
  calibrationSamples,
  calibrationQueueCount,
  slots,
  warnings,
  probingBorder,
  analysisProgress,
  analyzing,
  currentSourceSlots,
  executing,
  resumeIndex
} = storeToRefs(store)

const uncertainCount = computed(() => slots.value.filter(slot => slot.uncertain).length)
const currentPageState = computed(() => inventoryPages.value[selectedInventoryPage.value])
const currentPageAvailableCount = computed(() => slots.value.filter(slot => slot.occupied && !store.isSlotLocked(slot)).length)
const currentPageLockedCount = computed(() => lockedSlots.value.filter(slot => slot.page === selectedInventoryPage.value).length)
const hasInventoryResults = computed(() => [1, 2].some(page => inventoryPages.value[page].recognized))
const sourceCellBySlot = computed(() => new Map(currentSourceSlots.value.map(source => [
  `${Number(source.page || 1)}:${source.row}:${source.column}`,
  source.cellIndex
])))

const analysisProgressText = computed(() => {
  const progress = analysisProgress.value
  if (!progress?.stage) return ''
  if (progress.stage === 'copy') {
    return progress.index ? `正在复制碎片 ${progress.index}/${progress.total}` : '正在准备复制碎片…'
  }
  return ''
})

const hoveredSlot = shallowRef(null)
const hoveredSlotList = computed(() => (hoveredSlot.value ? [hoveredSlot.value] : []))
const tooltipTriggerRef = shallowRef(null)
const tooltipVisible = ref(false)
let tooltipDelayTimer = null

const activeMenuSlot = shallowRef(null)
const menuTriggerRef = shallowRef(null)
const menuVisible = ref(false)

function hasSlotTooltip(slot) {
  return Boolean(slot && (slot.occupied || slot.candidate || slot.calibrated || isSlotLocked(slot)))
}

function clearTooltipTimer() {
  if (tooltipDelayTimer !== null) {
    clearTimeout(tooltipDelayTimer)
    tooltipDelayTimer = null
  }
}

function closeFloatingOverlays() {
  clearTooltipTimer()
  tooltipVisible.value = false
  hoveredSlot.value = null
  menuVisible.value = false
  activeMenuSlot.value = null
}

function showSlotTooltip(slot, event) {
  clearTooltipTimer()
  if (menuVisible.value || !hasSlotTooltip(slot)) {
    tooltipVisible.value = false
    hoveredSlot.value = null
    return
  }
  hoveredSlot.value = slot
  tooltipTriggerRef.value = event.currentTarget
  tooltipDelayTimer = setTimeout(() => {
    tooltipDelayTimer = null
    if (!menuVisible.value && hoveredSlot.value === slot && hasSlotTooltip(slot)) {
      tooltipVisible.value = true
    }
  }, 200)
}

function hideSlotTooltip(slot) {
  if (hoveredSlot.value && hoveredSlot.value !== slot) return
  clearTooltipTimer()
  tooltipVisible.value = false
  hoveredSlot.value = null
}

function openSlotMenu(slot, event) {
  if (executing.value) return
  clearTooltipTimer()
  tooltipVisible.value = false
  if (menuVisible.value && activeMenuSlot.value === slot) {
    menuVisible.value = false
    activeMenuSlot.value = null
    return
  }
  activeMenuSlot.value = slot
  menuTriggerRef.value = event.currentTarget
  menuVisible.value = true
}

function selectSlotCommand(command) {
  const slot = activeMenuSlot.value
  menuVisible.value = false
  activeMenuSlot.value = null
  if (slot) updateSlot(slot, command)
}

watch([selectedInventoryPage, executing], closeFloatingOverlays)
onDeactivated(closeFloatingOverlays)
onBeforeUnmount(closeFloatingOverlays)

function slotKey(slot) {
  return `${Number(slot.page || selectedInventoryPage.value)}:${slot.row}:${slot.column}`
}

function isSlotLocked(slot) {
  return store.isSlotLocked(slot)
}

function lockButtonTitle(slot) {
  if (resumeIndex.value > 0) return '当前自动放入方案尚未完成，暂不能修改固定锁'
  if (executing.value) return '自动放入执行中，暂不能修改固定锁'
  return isSlotLocked(slot) ? '解除固定锁，恢复参与计算和自动放入' : '固定此格，排除计算和自动放入'
}

function toggleSlotLock(slot) {
  if (!store.toggleSlotLock(slot)) ElMessage.warning(lockButtonTitle(slot))
}

function updateSlot(slot, command) {
  if (!store.updateSlot(slot.row, slot.column, command === 'empty' ? null : command)) {
    ElMessage.warning('该碎片类型已由复制文本确认，只能校准或旋转方向')
  }
}

function rotateSlot(slot) {
  if (executing.value || !slot.occupied) return
  const step = slot.type === 'cross' ? 0 : 90
  store.updateSlotOrientation(slot.row, slot.column, slot.orientation - step)
}

async function clearAllInventoryPages() {
  const response = await store.clearInventoryPages()
  if (response?.success) ElMessage.success('已清空两页识别结果')
  else if (response?.error) ElMessage.error(response.error.message)
}

async function startAnalysis() {
  const response = await store.analyze()
  if (isEmergencyCancellation(response)) return
  if (response?.success && calibrationQueueCount.value) {
    ElMessage.warning(`识别部分完成，${calibrationQueueCount.value} 格需要本机校准`)
  } else if (response?.success && props.solutionFeedback) {
    ElMessage.warning(props.solutionFeedback.title)
  } else if (response?.success) {
    const skipped = [response.fragmentProbe]
      .filter(stats => stats?.skipped && stats.reason && stats.reason !== 'SKIPPED_BY_REQUEST')
      .map(stats => `${stats.reason}`)
    if (skipped.length) ElMessage.warning(`词缀识别跳过：${skipped.join('；')}`)
    else ElMessage.success('海图碎片识别完成')
  } else if (response?.error) {
    ElMessage.error(response.error.message)
  }
}

function slotTooltipLines(slot) {
  const lockedText = isSlotLocked(slot) ? ['已固定：不参与库存计算、方案求解和自动放入'] : []
  const calibratedText = slot.calibrated ? [`本机素材已校准 · 相似度 ${(Number(slot.calibrationSimilarity || 0) * 100).toFixed(1)}%`] : []
  if (!slot.occupied) {
    const candidateText = slot.candidate
      ? [`视觉候选 · ${slot.shapeLabel ? `复制形状“${slot.shapeLabel}”未解析` : '复制未获得有效类型'}`, '未确认类型，不参与库存计数和方案求解']
      : []
    return [...candidateText, ...lockedText, ...calibratedText, ...fragmentModTooltipLines(slot.mods)]
  }
  const name = props.typeOptions.find(option => option.value === slot.type)?.label || slot.type
  const selectedIndex = sourceCellBySlot.value?.get(slotKey(slot))
  const selectedText = selectedIndex !== undefined ? ` · 已拼入海图第 ${selectedIndex + 1} 格` : ''
  return [
    `${name} · 朝向 ${slot.orientation}° · 置信度 ${Math.round(slot.confidence * 100)}%${selectedText}`,
    ...lockedText,
    ...calibratedText,
    ...fragmentModTooltipLines(slot.mods)
  ]
}
</script>

<style scoped lang="less">
.inventory-card-header { display: grid; gap: 10px; }
.inventory-card-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.inventory-card-title, .inventory-toolbar-label { display: inline-flex; align-items: center; gap: 5px; }
.inventory-card-title > strong { line-height: 1; }
.inventory-card-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; min-width: 0; }
.inventory-toolbar-group { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 8px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.inventory-toolbar-label { color: var(--el-text-color-secondary); font-size: 12px; white-space: nowrap; }
.inventory-help-icon { color: var(--el-text-color-secondary); cursor: help; }
.inventory-page-tabs { display: inline-flex; flex: none; flex-direction: row; flex-wrap: nowrap; white-space: nowrap; }

.inventory-grid {
  --inventory-grid-gap: 4px;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  justify-content: center;
  gap: var(--inventory-grid-gap);
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}
.inventory-slot-shell { position: relative; min-width: 0; aspect-ratio: 1; }
.inventory-slot-menu { display: flex; flex-direction: column; gap: 2px; }
.inventory-slot-menu-item {
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-regular);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.inventory-slot-menu-item:hover:not(:disabled) { background: var(--surface-hover); color: var(--text-primary); }
.inventory-slot-menu-item:disabled { opacity: 0.45; cursor: not-allowed; }
:global(.inventory-slot-menu-popper) { padding: 6px !important; min-width: 108px !important; }
.inventory-slot {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 9px;
  border: 1px solid var(--el-border-color);
  border-radius: 5px;
  background: var(--el-color-success-light-9);
  color: var(--success-color);
  cursor: pointer;
}
.inventory-slot:hover { border-color: var(--el-color-primary); }
.inventory-slot.empty { background: var(--el-fill-color-lighter); color: var(--el-text-color-placeholder); }
.inventory-slot.candidate { border-style: dashed; border-color: var(--el-color-warning); background: var(--surface-2); color: var(--el-color-warning); }
.inventory-slot.locked { border-color: var(--el-color-warning); filter: saturate(0.45); opacity: 0.68; }
.inventory-slot.locked::before { content: ''; position: absolute; inset: 0; border-radius: inherit; background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(230, 162, 60, 0.13) 6px 12px); pointer-events: none; }
.inventory-slot.uncertain { border-style: dashed; border-color: var(--el-color-warning); background: var(--surface-2); }
.inventory-slot.corrected::after { content: ''; position: absolute; right: 3px; top: 3px; width: 6px; height: 6px; border-radius: 50%; background: var(--el-color-primary); }
.inventory-slot.selected { border-width: 5px; border-color: var(--el-color-primary); }
.inventory-slot.selected.uncertain { border-width: 5px; border-color: var(--el-color-primary); background: var(--surface-2); }
.empty-mark { font-size: 24px; }
.candidate-mark { font-size: 24px; font-weight: 700; }
.uncertain-mark { position: absolute; left: 3px; bottom: 1px; color: var(--el-color-warning); font-size: 11px; font-weight: 700; font-style: normal; line-height: 1; pointer-events: none; }
.mod-unknown-mark { position: absolute; left: 50%; top: 2px; transform: translateX(-50%); padding: 1px 3px; border-radius: 3px; background: rgba(230, 162, 60, 0.16); color: var(--el-color-warning); font-size: 10px; font-weight: 700; font-style: normal; line-height: 1.2; pointer-events: none; }
.source-index { position: absolute; left: 2px; top: 2px; min-width: 14px; padding: 1px 3px; border-radius: 3px; border: 1px solid rgba(64, 158, 255, 0.65); background: rgba(64, 158, 255, 0.12); color: var(--el-color-primary); font-size: 10px; font-weight: 700; text-align: center; line-height: 1.2; }
.orientation-badge { position: absolute; right: 2px; bottom: 1px; color: var(--success-color); font-size: 9px; font-style: normal; }
.calibration-mark { position: absolute; right: 23px; top: 2px; color: var(--el-color-success); font-size: 10px; font-style: normal; font-weight: 700; }
.slot-lock-button {
  position: absolute;
  z-index: 3;
  top: 2px;
  right: 2px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid rgba(144, 147, 153, 0.7);
  border-radius: 4px;
  background: rgba(20, 20, 20, 0.78);
  color: var(--el-text-color-secondary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity .15s ease, border-color .15s ease, color .15s ease, background-color .15s ease;
}
.inventory-slot-shell:hover .slot-lock-button,
.slot-lock-button:focus-visible,
.slot-lock-button.active { opacity: 1; pointer-events: auto; }
.slot-lock-button:hover { border-color: var(--el-color-warning); color: var(--el-color-warning); }
.slot-lock-button.active { border-color: var(--el-color-warning); background: rgba(230, 162, 60, 0.2); color: var(--el-color-warning); }
.slot-lock-button:disabled { cursor: not-allowed; }
.inventory-slot-shell:hover .slot-lock-button:disabled,
.slot-lock-button:focus-visible:disabled,
.slot-lock-button.active:disabled { opacity: 0.55; }
.mod-tooltip-line { line-height: 1.5; }
.warning-summary { margin-top: 12px; color: var(--el-color-warning); font-size: 13px; }
</style>
