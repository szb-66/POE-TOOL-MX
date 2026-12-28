<template>
  <div class="inventory-grid-configuration-field" :class="{ 'is-unconfigured': !configured }">
    <div class="inventory-grid-field-row">
      <div class="inventory-grid-field-main">
        <div class="inventory-grid-field-head">
          <strong class="inventory-grid-field-title">原生 12×5 背包网格</strong>
          <el-tag :type="configured ? 'success' : 'warning'" size="small">
            {{ configured ? '已校准' : '未校准' }}
          </el-tag>
          <span v-if="configured" class="summary">{{ summary }}</span>
        </div>

        <p class="inventory-grid-configuration-field__open-tip">
          请先在游戏中打开<strong>背包界面（默认按 I）</strong>，确保右侧原生 12×5（60 格）背包完整可见，勿框入国服左侧小包或上方装备栏。
        </p>

        <div class="inventory-grid-configuration-field__controls">
          <el-button
            v-if="showAutoLocate"
            type="primary"
            :loading="autoLocating || capturingPreview"
            :disabled="disabled || loading"
            @click="openAutoLocateDialog"
          >
            {{ configured ? '一键重新定位…' : '一键定位背包网格…' }}
          </el-button>
          <el-button
            :type="showAutoLocate ? 'default' : 'primary'"
            :plain="showAutoLocate"
            :loading="loading"
            :disabled="disabled || autoLocating || capturingPreview"
            @click="$emit('pick')"
          >
            {{ configured ? '手动重新框选' : '手动框选背包网格' }}
          </el-button>
          <el-button
            v-if="configured"
            plain
            :loading="capturingPreview"
            :disabled="disabled || loading || autoLocating"
            @click="captureSavedGridPreview"
          >
            画面网格预览
          </el-button>
        </div>
      </div>

      <CalibrationVisualExample
        v-if="showGuide"
        guide-key="inventory.grid"
        variant="thumb"
        class="inventory-grid-field-thumb"
      />
    </div>

    <div v-if="configured && savedPreview" class="grid-inline-preview">
      <div class="grid-inline-preview__head">
        <span>当前 12×5 背包网格实机画面预览</span>
        <div class="grid-inline-preview__actions">
          <el-button text size="small" :loading="capturingPreview" @click="captureSavedGridPreview">刷新画面</el-button>
          <el-button text size="small" @click="savedPreview = null">收起</el-button>
        </div>
      </div>
      <div class="grid-preview-viewport">
        <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(savedPreview.aspectRatio)">
          <img
            :src="savedPreview.previewUrl"
            alt="已保存 12×5 背包网格画面预览"
            @load="event => syncPreviewImageAspectRatio(savedPreview, event)"
          />
          <span class="grid-preview-overlay" :style="buildGridOverlayStyle(savedPreview.gridBox)" aria-hidden="true" />
        </div>
      </div>
    </div>

    <el-alert
      v-if="inlinePreviewError"
      type="warning"
      :closable="true"
      :title="inlinePreviewError"
      @close="inlinePreviewError = ''"
    />

    <el-dialog
      v-if="showAutoLocate"
      v-model="dialogOpen"
      append-to-body
      title="一键定位原生 12×5 背包网格"
      width="min(540px, 92vw)"
      align-center
      :close-on-click-modal="false"
      :close-on-press-escape="!capturingPreview"
      :show-close="!capturingPreview"
      @close="resetDialogState"
    >
      <div class="grid-review">
        <strong>请先在游戏中打开背包界面（默认按 I），让右侧原生 12×5 背包完整可见。</strong>

        <div v-if="!candidate" class="grid-review__reference">
          <div class="grid-review__reference-head">
            <span>目标区域参考 · 右侧原生 12×5（60 格）</span>
            <small>中文实机示例；国服请同时避开左侧扩展小包</small>
          </div>
          <div class="grid-review__reference-frame">
            <img :src="inventoryGridExample" alt="原生 12×5 背包真实参考示例" />
            <span class="grid-review__reference-dont" aria-hidden="true" />
            <span class="grid-review__reference-do" aria-hidden="true" />
          </div>
          <p>点击下方按钮后，助手会按当前游戏窗口推算 12×5 区域并截取真实画面叠加绿线预览，确认对齐后再保存。</p>
        </div>

        <template v-else>
          <div class="grid-review__capture">
            <div class="grid-review__capture-head">
              <span>本次实际截取 · 叠加 12×5 绿网格预览（尚未保存）</span>
              <small>首格 ({{ candidate.grid.startPos.x }}, {{ candidate.grid.startPos.y }}) · 单格 {{ candidate.grid.slotSize.w }}×{{ candidate.grid.slotSize.h }}</small>
            </div>
            <div class="grid-preview-viewport">
              <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(candidate.aspectRatio)">
                <img
                  :src="candidate.previewUrl"
                  alt="自动定位 12×5 背包画面预览"
                  @load="event => syncPreviewImageAspectRatio(candidate, event)"
                />
                <span class="grid-preview-overlay" :style="buildGridOverlayStyle(candidate.gridBox)" aria-hidden="true" />
              </div>
            </div>
          </div>
          <p>请核对绿色 12×5 网格线是否紧贴游戏内背包每一格。若偏移或未打开背包，请重新截取，或改用手动框选调整。</p>
        </template>

        <el-alert v-if="dialogError" type="warning" :closable="false" :title="dialogError" />
      </div>

      <template #footer>
        <el-button :disabled="capturingPreview" @click="dialogOpen = false">取消</el-button>
        <el-button :disabled="capturingPreview" @click="switchToManualPick">
          改用手动框选
        </el-button>
        <el-button
          :type="candidate ? 'default' : 'primary'"
          :loading="capturingPreview"
          @click="captureAutoLocatePreview"
        >
          {{ candidate || dialogError ? '重新截取' : '已打开背包，截取并预览' }}
        </el-button>
        <el-button
          v-if="candidate"
          type="primary"
          :disabled="capturingPreview"
          @click="confirmAutoLocate"
        >
          {{ configured ? '确认覆盖' : '确认保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { estimateNativeInventoryGrid, resolveHudRelativeRegion } from '../../../shared/poeHudGeometry.js'
import { resolveInventoryPreviewRegion } from '../../../shared/inventorySettings.js'
import CalibrationVisualExample from './CalibrationVisualExample.vue'
import inventoryGridExample from '@/assets/images/title-calibration/inventory-grid-example.webp'
import {
  buildGridPreviewStageStyle,
  buildRegionSignature,
  computePreviewAspectRatio,
  shouldAutoRefreshSavedPreview
} from './gridPreviewStage.js'

const props = defineProps({
  inventory: { type: Object, default: () => ({}) },
  loading: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  showGuide: { type: Boolean, default: false },
  showAutoLocate: { type: Boolean, default: false },
  autoLocating: { type: Boolean, default: false }
})

const emit = defineEmits(['pick', 'auto-locate', 'commit-auto-locate'])

const dialogOpen = ref(false)
const capturingPreview = ref(false)
const candidate = ref(null)
const dialogError = ref('')
const savedPreview = ref(null)
const inlinePreviewError = ref('')
let savedPreviewRequestSeq = 0
const INVENTORY_DEFAULT_ASPECT_RATIO = 12 / 5

const configured = computed(() => (
  (Number(props.inventory?.startPos?.x) !== 0 || Number(props.inventory?.startPos?.y) !== 0) &&
  Number(props.inventory?.slotSize?.w) > 0 && Number(props.inventory?.slotSize?.h) > 0
))

const summary = computed(() => configured.value
  ? `首格 (${props.inventory.startPos.x}, ${props.inventory.startPos.y}) · 单格 ${props.inventory.slotSize.w}×${props.inventory.slotSize.h}`
  : '尚未框选')

const inventoryRegionSignature = computed(() => buildRegionSignature(resolveInventoryPreviewRegion(props.inventory)))

function syncPreviewImageAspectRatio(target, event) {
  const img = event?.target
  if (!target || !img) return
  const naturalWidth = Number(img.naturalWidth)
  const naturalHeight = Number(img.naturalHeight)
  if (naturalWidth > 0 && naturalHeight > 0) {
    target.aspectRatio = Number((naturalWidth / naturalHeight).toFixed(6))
  }
}

watch(inventoryRegionSignature, (nextSignature) => {
  inlinePreviewError.value = ''
  const action = shouldAutoRefreshSavedPreview({
    hasPreview: Boolean(savedPreview.value),
    previewRegionSignature: savedPreview.value?.regionSignature || '',
    nextRegionSignature: nextSignature
  })
  if (action === 'clear') {
    savedPreview.value = null
  } else if (action === 'refresh') {
    void captureSavedGridPreview({ clearOnFailure: true })
  }
})

function buildGridOverlayStyle(box = {}) {
  return {
    left: `${box.leftPct ?? 0}%`,
    top: `${box.topPct ?? 0}%`,
    width: `${box.widthPct ?? 100}%`,
    height: `${box.heightPct ?? 100}%`,
    backgroundSize: `${100 / 12}% ${100 / 5}%`
  }
}

function openAutoLocateDialog() {
  dialogError.value = ''
  candidate.value = null
  dialogOpen.value = true
}

function resetDialogState() {
  dialogError.value = ''
  candidate.value = null
}

function switchToManualPick() {
  dialogOpen.value = false
  emit('pick')
}

async function captureAutoLocatePreview() {
  if (capturingPreview.value) return
  capturingPreview.value = true
  dialogError.value = ''
  try {
    const bounds = await electronApi.window.getGameClientBounds?.()
    if (!bounds?.success || !bounds.clientRect) {
      throw new Error(bounds?.error?.message || bounds?.error || '请先启动《流放之路 1》并打开背包界面后再试')
    }
    const grid = estimateNativeInventoryGrid(bounds.clientRect)
    if (!grid) {
      throw new Error('游戏窗口尺寸异常，无法推算原生 12×5 背包网格，请改用手动框选')
    }
    const shot = await electronApi.window.captureRegionPreview?.({
      region: grid.region,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏中已打开背包界面（默认按 I）且未被遮挡'
    })
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '截取背包画面失败，请先打开背包界面重试或改用手动框选')
    }
    candidate.value = {
      grid,
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, INVENTORY_DEFAULT_ASPECT_RATIO),
      regionSignature: buildRegionSignature(grid.region)
    }
  } catch (error) {
    dialogError.value = error?.message || '自动定位预览失败，请重试或改用手动框选'
  } finally {
    capturingPreview.value = false
  }
}

function confirmAutoLocate() {
  if (!candidate.value) return
  const confirmed = candidate.value
  savedPreview.value = {
    previewUrl: confirmed.previewUrl,
    gridBox: confirmed.gridBox,
    aspectRatio: confirmed.aspectRatio || INVENTORY_DEFAULT_ASPECT_RATIO,
    regionSignature: confirmed.regionSignature || buildRegionSignature(confirmed.grid?.region)
  }
  dialogOpen.value = false
  emit('commit-auto-locate', confirmed.grid)
  emit('auto-locate', confirmed.grid)
}

async function captureSavedGridPreview({ clearOnFailure = false } = {}) {
  if (!configured.value) return
  if (capturingPreview.value && !clearOnFailure) return
  const requestSeq = ++savedPreviewRequestSeq
  capturingPreview.value = true
  inlinePreviewError.value = ''
  try {
    const rawRegion = resolveInventoryPreviewRegion(props.inventory)
    let region = rawRegion
    if (region?.relative) {
      try {
        const bounds = await electronApi.window.getGameClientBounds?.()
        if (bounds?.success && bounds.clientRect) {
          const resolved = resolveHudRelativeRegion(region, bounds.clientRect)
          if (resolved) region = resolved
        }
      } catch { /* 回退已保存物理坐标 */ }
    }
    if (!region) throw new Error('当前背包网格坐标无效，请重新框选')
    const shot = await electronApi.window.captureRegionPreview?.({
      region,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏中已打开背包界面（默认按 I）且未被遮挡'
    })
    if (requestSeq !== savedPreviewRequestSeq) return
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '无法截取当前背包网格画面')
    }
    savedPreview.value = {
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, INVENTORY_DEFAULT_ASPECT_RATIO),
      regionSignature: buildRegionSignature(rawRegion || region)
    }
  } catch (error) {
    if (requestSeq !== savedPreviewRequestSeq) return
    if (clearOnFailure) savedPreview.value = null
    inlinePreviewError.value = error?.message || '画面网格预览失败'
  } finally {
    if (requestSeq === savedPreviewRequestSeq) capturingPreview.value = false
  }
}
</script>

<style scoped lang="less">
.inventory-grid-configuration-field {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  width: 100%;
  padding: 12px 14px;
  border-radius: 10px;
  box-sizing: border-box;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 68%, var(--surface-1, var(--bg-primary)));

  &.is-unconfigured {
    border-left: 3px solid var(--warning-color, #e6a23c);
    background: color-mix(in srgb, var(--warning-color, #e6a23c) 6%, var(--surface-2, var(--bg-secondary)));
  }
}

.inventory-grid-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.inventory-grid-field-main {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 8px;
}

.inventory-grid-field-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.inventory-grid-field-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.inventory-grid-field-thumb {
  align-self: center;
}

.inventory-grid-configuration-field__open-tip {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;

  strong {
    color: var(--text-primary);
  }
}

.inventory-grid-configuration-field__controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;

  .el-button + .el-button {
    margin-left: 0;
  }
}

.summary {
  color: var(--text-secondary);
  font-size: 12px;
}

@media (max-width: 520px) {
  .inventory-grid-field-row {
    flex-direction: column;
    align-items: flex-start;
  }
}

.grid-inline-preview {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-2) 56%, var(--surface-1));
  max-width: 520px;
}

.grid-inline-preview__head,
.grid-review__reference-head,
.grid-review__capture-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--text-primary);

  small {
    font-size: 11px;
    color: var(--text-secondary);
  }
}

.grid-inline-preview__actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.grid-preview-viewport {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: #0b0d10;
}

.grid-preview-stage {
  position: relative;
  display: block;
  max-width: 100%;
  line-height: 0;
  overflow: hidden;

  img {
    display: block;
    width: 100%;
    height: 100%;
  }
}

.grid-preview-overlay {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid var(--success-color);
  background-color: color-mix(in srgb, var(--success-color) 10%, transparent);
  background-image:
    linear-gradient(to right, rgba(34, 197, 94, 0.85) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(34, 197, 94, 0.85) 1px, transparent 1px);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.65);
  pointer-events: none;
}

.grid-review {
  display: grid;
  gap: 12px;
  line-height: 1.6;

  p {
    margin: 0;
    color: var(--el-text-color-regular);
  }
}

.grid-review__reference,
.grid-review__capture {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--el-fill-color-light);
}

.grid-review__reference-frame {
  position: relative;
  width: 100%;
  max-width: 340px;
  margin: 0 auto;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: #0b0d10;

  img {
    display: block;
    width: 100%;
    height: auto;
  }
}

.grid-review__reference-dont {
  position: absolute;
  left: 4.00%;
  top: 1.87%;
  width: 92.40%;
  height: 45.50%;
  box-sizing: border-box;
  border: 1.5px dashed #ef4444;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.16);
}

.grid-review__reference-do {
  position: absolute;
  left: 2.40%;
  top: 49.35%;
  width: 95.28%;
  height: 46.36%;
  box-sizing: border-box;
  border: 2px solid #22c55e;
  border-radius: 3px;
  background-color: rgba(34, 197, 94, 0.08);
  background-size: calc(100% / 12) calc(100% / 5);
  background-image:
    linear-gradient(to right, rgba(34, 197, 94, 0.78) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(34, 197, 94, 0.78) 1px, transparent 1px);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
}
</style>
