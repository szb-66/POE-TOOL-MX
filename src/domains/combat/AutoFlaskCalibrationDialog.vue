<template>
  <el-dialog
    :model-value="modelValue"
    append-to-body
    align-center
    width="min(680px, 92vw)"
    title="自动喝药 · 对齐预览 / 校准"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flask-calibration-dialog">
      <div class="flask-calibration-top">
        <div class="flask-calibration-meta">
          <div class="flask-calibration-tags">
            <el-tag size="small" :type="isAligned ? 'success' : 'info'">
              {{ statusTagText }}
            </el-tag>
            <el-tag v-if="clientSizeText && !isAligned" size="small" type="info">{{ clientSizeText }}</el-tag>
          </div>
          <p class="flask-calibration-desc">
            <template v-if="isAligned">
              外框对齐各药剂底部黑色进度槽（绿色实线为已启用槽位，左半段高亮为核心检测区）；当前对齐配置已持久保存，重启后自动生效。
            </template>
            <template v-else>
              外框对齐各药剂底部黑色进度槽（绿色实线为已启用槽位，左半段高亮为核心检测区）；优先点击下方「自动对齐」，若与实机槽位有偏差再点「手动对齐」。
            </template>
          </p>
        </div>
        <CalibrationVisualExample
          guide-key="combat.auto-flask.bar"
          variant="thumb"
          class="flask-calibration-example"
        />
      </div>

      <el-alert
        v-if="errorMessage"
        type="warning"
        :title="errorMessage"
        show-icon
        :closable="false"
      />

      <div v-if="preview" class="flask-preview-panel">
        <div class="flask-preview-head">
          <span>当前游戏实机画面 · 5 槽进度条检测框叠加</span>
          <span class="flask-preview-legend">
            <i class="legend-dot is-enabled" />已启用槽位
            <i class="legend-dot is-disabled" />未启用槽位
          </span>
        </div>
        <div class="flask-preview-stage">
          <img :src="preview.previewUrl" alt="游戏内 5 槽药剂栏对齐预览" />
          <span
            v-for="slot in overlaySlots"
            :key="slot.index"
            class="flask-slot-box"
            :class="{ 'is-enabled': slot.enabled }"
            :style="slot.slotStyle"
          >
            <span class="flask-slot-core" :style="slot.coreStyle" />
            <span class="flask-slot-badge">{{ slot.index + 1 }}</span>
          </span>
        </div>
      </div>

      <div v-else-if="loadingPreview" class="flask-preview-placeholder is-loading">
        <p class="flask-preview-placeholder__title">正在切到游戏窗口并截取当前药剂栏画面…</p>
        <p class="flask-preview-placeholder__sub">截取完成后将自动返回本界面。</p>
      </div>

      <div v-else-if="isAligned" class="flask-preview-placeholder is-aligned">
        <p class="flask-preview-placeholder__title">
          当前已对齐，重启后直接生效，无需重复对齐
        </p>
        <p class="flask-preview-placeholder__sub">
          {{ alignedPlaceholderHint }}
        </p>
      </div>

      <div v-else class="flask-preview-placeholder is-ready">
        <p class="flask-preview-placeholder__title">
          请先进入《流放之路 1》游戏画面，并保持左下角 5 个药瓶完整可见
        </p>
        <p class="flask-preview-placeholder__sub">
          就绪后优先点击「自动对齐」核对 5 槽检测框，若有偏差再点「手动对齐」框选校准；打开本弹窗不会自动切屏或隐藏界面。
        </p>
      </div>
    </div>

    <template #footer>
      <div class="flask-dialog-footer">
        <div class="flask-dialog-footer__left">
          <el-button
            :loading="pickingRegion"
            :disabled="loadingPreview"
            @click="pickFlaskBarRegion"
          >
            手动对齐
          </el-button>
          <el-button
            v-if="isAligned"
            :disabled="busy"
            @click="resetCalibration"
          >
            恢复默认
          </el-button>
        </div>
        <div class="flask-dialog-footer__right">
          <el-button :disabled="busy" @click="emit('update:modelValue', false)">关闭</el-button>
          <el-button
            type="primary"
            :loading="loadingPreview"
            :disabled="pickingRegion"
            @click="capturePreview()"
          >
            {{ preview || isAligned ? '重新自动对齐' : '自动对齐' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import {
  calibrateFlaskBarFromPickedRegion,
  estimateFlaskBarGeometry
} from '../../../shared/poeHudGeometry.js'
import {
  formatAutoFlaskAlignmentStatus,
  formatAutoFlaskResolution
} from '../../../shared/combatAssist.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  calibration: { type: Object, default: null },
  alignmentRecord: { type: Object, default: null },
  slots: { type: Array, default: () => [] }
})

const emit = defineEmits(['update:modelValue', 'update:calibration', 'update:alignment-record'])

const loadingPreview = ref(false)
const pickingRegion = ref(false)
const errorMessage = ref('')
const preview = ref(null)

const busy = computed(() => loadingPreview.value || pickingRegion.value)
const serverId = computed(() => (currentServer.id === 'international' ? 'international' : 'cn'))
const serverLabel = computed(() => (serverId.value === 'international' ? '国际服' : '国服'))
const alignmentStatus = computed(() => formatAutoFlaskAlignmentStatus({
  calibration: props.calibration,
  alignmentRecord: props.alignmentRecord,
  clientRect: preview.value?.clientRect || null
}))
const hasCustomCalibration = computed(() => alignmentStatus.value.custom)
const isAligned = computed(() => alignmentStatus.value.aligned)
const statusTagText = computed(() => (
  alignmentStatus.value.aligned ? alignmentStatus.value.label : `${serverLabel.value}默认自动定位`
))
const alignedPlaceholderHint = computed(() => {
  const res = alignmentStatus.value.resolution
  const scopeText = res ? `（分辨率 ${res}）` : ''
  return `上次对齐配置已持久保存${scopeText}，重启后直接生效，无需重复对齐；仅更换分辨率或发现偏移时再进入游戏点击重新对齐。`
})

const clientSizeText = computed(() => {
  const rect = preview.value?.clientRect
  if (!rect) return ''
  return formatAutoFlaskResolution(rect)
})

const overlaySlots = computed(() => {
  const shot = preview.value
  if (!shot?.geometry || !shot?.captureRegion) return []
  const cap = shot.captureRegion
  const capW = Math.max(1, cap.right - cap.left)
  const capH = Math.max(1, cap.bottom - cap.top)
  return shot.geometry.slots.map(slot => {
    const slotCfg = props.slots.find(item => Number(item?.index) === slot.index) || props.slots[slot.index]
    const sr = slot.slotRegion
    const cr = slot.sampleRegion
    const slotW = Math.max(1, sr.right - sr.left)
    const slotH = Math.max(1, sr.bottom - sr.top)
    return {
      index: slot.index,
      enabled: Boolean(slotCfg?.enabled),
      slotStyle: {
        left: `${((sr.left - cap.left) / capW) * 100}%`,
        top: `${((sr.top - cap.top) / capH) * 100}%`,
        width: `${(slotW / capW) * 100}%`,
        height: `${(slotH / capH) * 100}%`
      },
      coreStyle: {
        left: `${((cr.left - sr.left) / slotW) * 100}%`,
        top: '0%',
        width: `${(Math.max(1, cr.right - cr.left) / slotW) * 100}%`,
        height: '100%'
      }
    }
  })
})

// 打开弹窗时不自动截屏或框选，避免切走/隐藏主窗口；仅清理上次残留报错并保留静态引导或已有截图。
watch(() => props.modelValue, (open) => {
  if (open) {
    errorMessage.value = ''
  }
})

watch(serverId, () => {
  preview.value = null
  errorMessage.value = ''
})

function resolveOverrideCalibration(overrideCalibration) {
  if (overrideCalibration === null) return null
  if (overrideCalibration && typeof overrideCalibration === 'object' && 'barLeft' in overrideCalibration) {
    return overrideCalibration
  }
  return undefined
}

function buildAlignmentRecord(mode, clientRect) {
  return {
    mode,
    resolution: formatAutoFlaskResolution(clientRect),
    verifiedAt: new Date().toISOString()
  }
}

function commitAlignment(nextCalibration, nextRecord) {
  emit('update:alignment-record', nextRecord ? { ...nextRecord } : null)
  emit('update:calibration', nextCalibration ? { ...nextCalibration } : null)
}

async function capturePreview(overrideCalibration = undefined, options = {}) {
  if (loadingPreview.value) return
  loadingPreview.value = true
  errorMessage.value = ''
  try {
    const bounds = await electronApi.window.getGameClientBounds?.({ strictClientRect: true })
    if (!bounds?.success || !bounds.clientRect) {
      preview.value = null
      errorMessage.value = bounds?.error?.message || bounds?.error || '未检测到《流放之路 1》游戏窗口，请先打开游戏并进入画面后再试'
      return
    }
    const resolvedOverride = resolveOverrideCalibration(overrideCalibration)
    const isAutoAlignAction = resolvedOverride === undefined
    const alignMode = isAutoAlignAction ? 'auto' : (options?.alignMode === 'refine' ? 'refine' : 'auto')
    // 主动点击「自动对齐 / 重新自动对齐」时始终以当前区服默认几何为先验执行视觉对齐，绝不死锁在旧的歪斜自定义校准上
    const priorCalibration = isAutoAlignAction ? null : resolvedOverride
    const priorGeometry = estimateFlaskBarGeometry(bounds.clientRect, {
      serverId: serverId.value,
      calibration: priorCalibration
    })
    if (!priorGeometry) {
      preview.value = null
      errorMessage.value = '当前游戏窗口尺寸异常，无法计算药剂栏对齐框'
      return
    }
    const previewPadding = Math.max(16, Math.min(48, Math.round(24 * priorGeometry.scale)))
    const shot = await electronApi.window.captureRegionPreview?.({
      region: priorGeometry.frameRegion,
      padding: previewPadding,
      clampBounds: bounds.clientRect,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏已进入角色画面且未被其他窗口遮挡',
      flaskVisualAlign: {
        clientRect: bounds.clientRect,
        serverId: serverId.value,
        calibration: priorCalibration,
        mode: alignMode,
        allowWideSearch: isAutoAlignAction
      }
    })
    if (!shot?.success || !shot.previewUrl || !shot.captureRegion) {
      preview.value = null
      errorMessage.value = shot?.error?.message || shot?.error || '截取药剂栏实机画面失败，请确认游戏窗口可见后重试'
      return
    }

    let finalCalibration = priorCalibration
    const alignment = shot.flaskAlignment || null
    if (alignment) {
      if (alignment.matched && alignment.calibration) {
        if (isAutoAlignAction && alignment.withinDefaultTolerance) {
          finalCalibration = null
          const wasCustom = hasCustomCalibration.value
          commitAlignment(null, buildAlignmentRecord('auto-default', bounds.clientRect))
          if (wasCustom) {
            ElMessage.success(`已自动对齐 5 槽进度条并恢复${serverLabel.value}默认定位`)
          } else {
            ElMessage.success('已自动对齐 5 槽进度条，重启后自动生效')
          }
        } else {
          finalCalibration = alignment.calibration
          const recordMode = isAutoAlignAction
            ? 'auto-custom'
            : (options?.sourceMode === 'manual' ? 'manual' : 'auto-custom')
          commitAlignment(alignment.calibration, buildAlignmentRecord(recordMode, bounds.clientRect))
          if (isAutoAlignAction) {
            ElMessage.success('已按实机画面自动校准 5 槽进度条位置，重启后自动生效')
          }
        }
      } else if (isAutoAlignAction) {
        finalCalibration = null
        errorMessage.value = '未能从当前画面清晰识别 5 个药剂进度槽（可能处于加载/遮挡界面），请切回游戏主画面后重试「自动对齐」或改用「手动对齐」'
      }
    }

    const finalGeometry = estimateFlaskBarGeometry(bounds.clientRect, {
      serverId: serverId.value,
      calibration: finalCalibration
    }) || priorGeometry

    preview.value = {
      previewUrl: shot.previewUrl,
      captureRegion: shot.captureRegion,
      clientRect: bounds.clientRect,
      geometry: finalGeometry,
      alignment
    }
  } catch (error) {
    preview.value = null
    errorMessage.value = error?.message || '获取药剂栏预览失败，请重试'
  } finally {
    loadingPreview.value = false
  }
}

async function pickFlaskBarRegion() {
  if (busy.value) return
  pickingRegion.value = true
  errorMessage.value = ''
  try {
    const initialBounds = await electronApi.window.getGameClientBounds?.({ strictClientRect: true })
    if (!initialBounds?.success || !initialBounds.clientRect) {
      errorMessage.value = initialBounds?.error?.message || initialBounds?.error || '请先启动《流放之路 1》并置于桌面可见状态后再框选'
      return
    }
    const picked = await electronApi.window.pickScreenRegion?.({
      title: '紧贴 1~5 号药剂主体或底部进度条带框选',
      captureImage: false,
      minimumSize: { width: 60, height: 3 }
    })
    if (!picked || picked.canceled) return
    if (picked.success === false) {
      throw new Error(picked.error?.message || picked.error || '框选药剂栏失败')
    }
    // 框选结束后重新读取游戏客户区，防止框选期间移动或调整窗口造成坐标漂移
    const refreshedBounds = await electronApi.window.getGameClientBounds?.({ strictClientRect: true }).catch(() => null)
    const activeClientRect = (refreshedBounds?.success && refreshedBounds.clientRect)
      ? refreshedBounds.clientRect
      : initialBounds.clientRect
    const region = picked.selectedRegion || picked.region || picked
    const calibrated = calibrateFlaskBarFromPickedRegion(region, activeClientRect)
    if (!calibrated.valid || !calibrated.calibration) {
      errorMessage.value = calibrated.error || '框选区域不符合药剂栏比例，请重新框选 1~5 号药剂栏'
      return
    }
    commitAlignment(calibrated.calibration, buildAlignmentRecord('manual', activeClientRect))
    ElMessage.success('药剂栏对齐比例已保存，换分辨率或移动窗口仍会自动跟随')
    pickingRegion.value = false
    await capturePreview(calibrated.calibration, { alignMode: 'refine', sourceMode: 'manual' })
  } catch (error) {
    errorMessage.value = error?.message || '框选校准失败，请重试'
  } finally {
    pickingRegion.value = false
  }
}

function resetCalibration() {
  if (busy.value) return
  errorMessage.value = ''
  commitAlignment(null, null)
  if (preview.value?.clientRect) {
    const geometry = estimateFlaskBarGeometry(preview.value.clientRect, {
      serverId: serverId.value,
      calibration: null
    })
    const cap = preview.value.captureRegion
    const overlapsCapture = Boolean(
      geometry
      && cap
      && geometry.barRegion.right > cap.left
      && geometry.barRegion.left < cap.right
      && geometry.barRegion.bottom > cap.top
      && geometry.barRegion.top < cap.bottom
    )
    preview.value = overlapsCapture
      ? { ...preview.value, geometry }
      : null
  }
  ElMessage.success(`已恢复${serverLabel.value}默认药剂栏对齐比例`)
}
</script>

<style scoped lang="less">
.flask-calibration-dialog {
  display: grid;
  gap: 14px;
}

.flask-calibration-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
}

.flask-calibration-meta {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 6px;
}

.flask-calibration-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.flask-calibration-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.flask-calibration-example {
  flex: 0 0 auto;
}

.flask-preview-panel {
  display: grid;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
}

.flask-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--text-primary);
}

.flask-preview-legend {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.legend-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  vertical-align: middle;

  &.is-enabled {
    border: 1.5px solid #22c55e;
    background: rgba(34, 197, 94, 0.28);
  }

  &.is-disabled {
    border: 1.5px dashed #94a3b8;
    background: rgba(148, 163, 184, 0.14);
  }
}

.flask-preview-stage {
  position: relative;
  width: 100%;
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

.flask-slot-box {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed rgba(148, 163, 184, 0.85);
  border-radius: 2px;
  pointer-events: none;

  &.is-enabled {
    border: 1.5px solid #22c55e;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.72);
  }
}

.flask-slot-core {
  position: absolute;
  box-sizing: border-box;
  background: rgba(148, 163, 184, 0.18);

  .flask-slot-box.is-enabled & {
    background: rgba(34, 197, 94, 0.36);
  }
}

.flask-slot-badge {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 4px);
  transform: translateX(-50%);
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  color: #f8fafc;
  background: rgba(15, 23, 42, 0.86);
  border: 1px solid rgba(148, 163, 184, 0.65);

  .flask-slot-box.is-enabled & {
    background: rgba(21, 128, 61, 0.92);
    border-color: #4ade80;
  }
}

.flask-preview-placeholder {
  display: grid;
  gap: 6px;
  padding: 26px 20px;
  text-align: center;
  border-radius: 8px;
  border: 1px dashed var(--border-base);
  background: var(--bg-secondary);

  &.is-aligned {
    border-style: solid;
    border-color: color-mix(in srgb, #22c55e 35%, var(--border-base));
  }
}

.flask-preview-placeholder__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text-primary);
}

.flask-preview-placeholder__sub {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.flask-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
}

.flask-dialog-footer__left,
.flask-dialog-footer__right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 560px) {
  .flask-calibration-top {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
