<template>
  <div class="stash-grid-field-wrap" :class="{ 'is-unconfigured': !configured }">
    <div class="stash-grid-field-row">
      <div class="stash-grid-field-main">
        <div class="stash-grid-field__head">
          <strong class="stash-grid-field__title">{{ label }}</strong>
          <el-tag :type="configured ? 'success' : 'warning'" size="small">{{ configured ? '已校准' : '未校准' }}</el-tag>
          <span v-if="configured" class="stash-grid-field__summary">{{ summary }}</span>
        </div>
        <p v-if="openTip" class="stash-grid-field__open-tip">{{ openTip }}</p>
        <div class="stash-grid-field">
          <el-button
            v-if="canAutoLocate"
            type="primary"
            :loading="autoLocating || capturingPreview"
            :disabled="disabled || loading"
            @click="openAutoLocateDialog"
          >
            {{ configured ? '一键重新定位…' : '一键定位并预览…' }}
          </el-button>
          <el-button
            :type="canAutoLocate ? 'default' : 'primary'"
            :plain="canAutoLocate"
            :loading="loading"
            :disabled="disabled || autoLocating || capturingPreview"
            @click="$emit('pick')"
          >
            {{ configured ? '手动重新框选' : '手动框选' }}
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
        v-if="showGuide && guideKey"
        :guide-key="guideKey"
        variant="thumb"
        class="stash-grid-field__thumb"
      />
    </div>

    <div v-if="configured && savedPreview" class="grid-inline-preview">
      <div class="grid-inline-preview__head">
        <span>当前 {{ gridSpec.cols }}×{{ gridSpec.rows }} {{ label }}实机画面预览</span>
        <div class="grid-inline-preview__actions">
          <el-button text size="small" :loading="capturingPreview" @click="captureSavedGridPreview">刷新画面</el-button>
          <el-button text size="small" @click="savedPreview = null">收起</el-button>
        </div>
      </div>
      <div class="grid-preview-viewport">
        <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(savedPreview.aspectRatio)">
          <img
            :src="savedPreview.previewUrl"
            :alt="`已保存 ${label} 画面预览`"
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
      v-if="canAutoLocate"
      v-model="dialogOpen"
      append-to-body
      :title="`一键定位${label}`"
      width="min(540px, 92vw)"
      align-center
      :close-on-click-modal="false"
      :close-on-press-escape="!capturingPreview"
      :show-close="!capturingPreview"
      @close="resetDialogState"
    >
      <div class="grid-review">
        <strong>{{ openTip }}</strong>
        <div v-if="!candidate" class="grid-review__reference">
          <div class="grid-review__reference-head">
            <span>目标区域参考 · {{ kind === 'folder' ? '文件夹内 12×12 仓库页' : '普通 12×12 仓库页' }}</span>
            <small>中文实机示例；绿框仅贴格子外框，红框为页签禁区</small>
          </div>
          <div class="grid-review__reference-frame" :class="{ 'is-folder': kind === 'folder' }">
            <img :src="referenceVisual.src" :alt="referenceVisual.alt" />
            <span class="grid-review__reference-dont" :style="referenceVisual.dontBox" aria-hidden="true" />
            <span class="grid-review__reference-do" :style="referenceVisual.doBox" aria-hidden="true" />
          </div>
          <p>点击下方按钮后，助手会按当前游戏窗口推算仓库格子区域并截取真实画面叠加 12×12 绿线预览，确认对齐后再保存。</p>
        </div>
        <template v-else>
          <div class="grid-review__capture">
            <div class="grid-review__capture-head">
              <span>本次实际截取 · 叠加 12×12 绿网格预览（尚未保存）</span>
              <small>{{ candidate.estimated.width }} × {{ candidate.estimated.height }}</small>
            </div>
            <div class="grid-preview-viewport">
              <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(candidate.aspectRatio)">
                <img
                  :src="candidate.previewUrl"
                  :alt="`自动定位 ${label} 画面预览`"
                  @load="event => syncPreviewImageAspectRatio(candidate, event)"
                />
                <span class="grid-preview-overlay" :style="buildGridOverlayStyle(candidate.gridBox)" aria-hidden="true" />
              </div>
            </div>
          </div>
          <p>请核对绿色网格线是否紧贴仓库内格子外框。若与当前仓库页偏移（例如普通页/文件夹页不匹配），请切页后重新截取，或改用手动框选调整。</p>
        </template>
        <el-alert v-if="dialogError" type="warning" :closable="false" :title="dialogError" />
      </div>
      <template #footer>
        <el-button :disabled="capturingPreview" @click="dialogOpen = false">取消</el-button>
        <el-button :disabled="capturingPreview" @click="switchToManualPick">改用手动框选</el-button>
        <el-button :type="candidate ? 'default' : 'primary'" :loading="capturingPreview" @click="captureAutoLocatePreview">
          {{ candidate || dialogError ? '重新截取' : '已打开对应仓库页，截取并预览' }}
        </el-button>
        <el-button v-if="candidate" type="primary" :disabled="capturingPreview" @click="confirmAutoLocate">
          {{ configured ? '确认覆盖' : '确认保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { estimateStashGridRegion } from '../../../shared/poeHudGeometry.js'
import CalibrationVisualExample from './CalibrationVisualExample.vue'
import {
  buildGridPreviewStageStyle,
  buildRegionSignature,
  computePreviewAspectRatio,
  normalizePreviewRegion,
  shouldAutoRefreshSavedPreview
} from './gridPreviewStage.js'
import stashGridRootExample from '@/assets/images/title-calibration/stash-grid-root-example.webp'
import stashGridFolderExample from '@/assets/images/title-calibration/stash-grid-folder-example.webp'

const STASH_GRID_REFERENCE = Object.freeze({
  root: {
    src: stashGridRootExample,
    alt: '普通仓库页（文件夹外）12×12 网格中文实机参考示例',
    doBox: { left: '2.39%', top: '7.41%', width: '94.81%', height: '88.70%' },
    dontBox: { left: '1.22%', top: '2.00%', width: '97.25%', height: '4.58%' }
  },
  folder: {
    src: stashGridFolderExample,
    alt: '文件夹内仓库页 12×12 网格中文实机参考示例',
    doBox: { left: '2.29%', top: '11.64%', width: '95.43%', height: '85.75%' },
    dontBox: { left: '1.22%', top: '1.64%', width: '97.56%', height: '9.32%' }
  }
})

const props = defineProps({
  label: { type: String, required: true },
  calibration: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  kind: { type: String, default: 'root' },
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

const guideKey = computed(() => {
  if (props.kind === 'junfeng') return 'junfeng.grid'
  return props.kind === 'folder' ? 'stash-grid.folder' : 'stash-grid.root'
})
const canAutoLocate = computed(() => props.showAutoLocate && props.kind !== 'junfeng')
const referenceVisual = computed(() => (props.kind === 'folder' ? STASH_GRID_REFERENCE.folder : STASH_GRID_REFERENCE.root))
const gridSpec = computed(() => props.kind === 'junfeng' ? { cols: 12, rows: 11 } : { cols: 12, rows: 12 })
const defaultAspectRatio = computed(() => gridSpec.value.cols / gridSpec.value.rows)
const calibrationSignature = computed(() => buildRegionSignature(props.calibration))
const openTip = computed(() => {
  if (props.kind === 'junfeng') {
    return '请先在游戏内打开“君锋镇异界冒险的地图物品收获面板”，再框选下方完整的 12×11 物品收获网格（共 132 格）。'
  }
  if (props.kind === 'folder') {
    return '请先在游戏中打开“文件夹内的仓库页”，确保两排页签下方的仓库格子完整可见。'
  }
  return '请先在游戏中打开“普通仓库页（文件夹外）”，确保左侧仓库格子完整可见。'
})

const configured = computed(() => Boolean(props.calibration))
const summary = computed(() => {
  const value = props.calibration || {}
  const width = value.width ?? (Number(value.right) - Number(value.left))
  const height = value.height ?? (Number(value.bottom) - Number(value.top))
  if (!(Number(width) > 0 && Number(height) > 0)) return '已保存校准区域'
  return `${Math.round(Number(width))} × ${Math.round(Number(height))}`
})

function buildGridOverlayStyle(box = {}) {
  return {
    left: `${box.leftPct ?? 0}%`,
    top: `${box.topPct ?? 0}%`,
    width: `${box.widthPct ?? 100}%`,
    height: `${box.heightPct ?? 100}%`,
    backgroundSize: `${100 / gridSpec.value.cols}% ${100 / gridSpec.value.rows}%`
  }
}

function syncPreviewImageAspectRatio(target, event) {
  const img = event?.target
  if (!target || !img) return
  const naturalWidth = Number(img.naturalWidth)
  const naturalHeight = Number(img.naturalHeight)
  if (naturalWidth > 0 && naturalHeight > 0) {
    target.aspectRatio = Number((naturalWidth / naturalHeight).toFixed(6))
  }
}

function calibrationRegion(value) {
  return normalizePreviewRegion(value)
}

watch(calibrationSignature, (nextSignature) => {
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
      throw new Error(bounds?.error?.message || bounds?.error || '请先启动《流放之路 1》并打开对应仓库页后再试')
    }
    const estimated = estimateStashGridRegion(bounds.clientRect, props.kind)
    if (!estimated) throw new Error('游戏窗口尺寸异常，无法推算仓库网格，请改用手动框选')
    const shot = await electronApi.window.captureRegionPreview?.({
      region: estimated,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏中已打开对应仓库页且未被遮挡'
    })
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '截取仓库画面失败，请重试或改用手动框选')
    }
    candidate.value = {
      estimated,
      scaleFactor: bounds.scaleFactor || 1,
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, defaultAspectRatio.value),
      regionSignature: buildRegionSignature(estimated)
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
    aspectRatio: confirmed.aspectRatio || defaultAspectRatio.value,
    regionSignature: confirmed.regionSignature || buildRegionSignature(confirmed.estimated)
  }
  dialogOpen.value = false
  emit('commit-auto-locate', { estimated: confirmed.estimated, scaleFactor: confirmed.scaleFactor })
  emit('auto-locate', { estimated: confirmed.estimated, scaleFactor: confirmed.scaleFactor })
}

async function captureSavedGridPreview({ clearOnFailure = false } = {}) {
  if (!configured.value) return
  if (capturingPreview.value && !clearOnFailure) return
  const requestSeq = ++savedPreviewRequestSeq
  capturingPreview.value = true
  inlinePreviewError.value = ''
  try {
    const region = calibrationRegion(props.calibration)
    if (!region) throw new Error('当前校准区域无效，请重新框选')
    const shot = await electronApi.window.captureRegionPreview?.({
      region,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: props.kind === 'junfeng'
        ? '截取画面信息过少，请确认游戏中已打开君锋镇异界冒险的地图物品收获面板'
        : '截取画面信息过少，请确认游戏中已打开对应仓库页且未被遮挡'
    })
    if (requestSeq !== savedPreviewRequestSeq) return
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '无法截取当前网格画面')
    }
    savedPreview.value = {
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, defaultAspectRatio.value),
      regionSignature: buildRegionSignature(region)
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
.stash-grid-field-wrap {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 68%, var(--surface-1, var(--bg-primary)));

  &.is-unconfigured {
    border-left: 3px solid var(--warning-color, #e6a23c);
    background: color-mix(in srgb, var(--warning-color, #e6a23c) 6%, var(--surface-2, var(--bg-secondary)));
  }
}
.stash-grid-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.stash-grid-field-main {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 8px;
}
.stash-grid-field__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.stash-grid-field__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.stash-grid-field__open-tip { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-secondary); }
.stash-grid-field { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.stash-grid-field .el-button + .el-button { margin-left: 0; }
.stash-grid-field__summary { color: var(--text-secondary); font-size: 12px; }
.stash-grid-field__thumb { align-self: center; }
@media (max-width: 520px) {
  .stash-grid-field-row {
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
  max-width: 460px;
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
  small { font-size: 11px; color: var(--text-secondary); }
}
.grid-inline-preview__actions { display: inline-flex; align-items: center; gap: 4px; }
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
  img { display: block; width: 100%; height: 100%; }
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
  p { margin: 0; color: var(--el-text-color-regular); }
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
  max-width: 280px;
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
  box-sizing: border-box;
  border: 1.5px dashed #ef4444;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.16);
}
.grid-review__reference-do {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid #22c55e;
  border-radius: 3px;
  background-color: rgba(34, 197, 94, 0.08);
  background-size: calc(100% / 12) calc(100% / 12);
  background-image:
    linear-gradient(to right, rgba(34, 197, 94, 0.78) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(34, 197, 94, 0.78) 1px, transparent 1px);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
}
</style>
