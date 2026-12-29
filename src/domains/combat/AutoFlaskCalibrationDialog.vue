<template>
  <el-dialog
    :model-value="modelValue"
    append-to-body
    align-center
    width="min(680px, 92vw)"
    title="自动喝药 · 对齐预览 / 校准"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy && !manualEditing"
    :show-close="!busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flask-calibration-dialog">
      <div class="flask-calibration-top">
        <div class="flask-calibration-meta">
          <div class="flask-calibration-tags">
            <el-tag size="small" :type="manualEditing ? 'warning' : (isAligned ? 'success' : 'info')">
              {{ manualEditing ? '画布手动对齐中' : statusTagText }}
            </el-tag>
            <el-tag v-if="clientSizeText && (manualEditing || !isAligned)" size="small" type="info">{{ clientSizeText }}</el-tag>
          </div>
          <p class="flask-calibration-desc">
            <template v-if="manualEditing">
              点击任一槽位选中，拖动框内平移、拖拽控点调大小，或用方向键 1px 微调；仅覆盖底部进度条（最左侧高亮为续喝触发区），勿框入药瓶。
            </template>
            <template v-else-if="isAligned">
              外框对齐各药剂底部黑色进度槽（绿色实线为已启用槽位，最左侧高亮为续喝触发区）；当前对齐配置已持久保存，重启后自动生效。
            </template>
            <template v-else>
              外框对齐各药剂底部黑色进度槽（绿色实线为已启用槽位，最左侧高亮为续喝触发区）；优先点击下方「自动对齐」，若有偏差点「手动对齐」在图内拖调。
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
        <div v-if="manualEditing" class="flask-edit-toolbar">
          <div class="flask-slot-pills" role="tablist" aria-label="选择要调整的药剂槽位">
            <button
              v-for="slot in overlaySlots"
              :key="slot.index"
              type="button"
              class="flask-slot-pill"
              :class="{ 'is-selected': selectedSlotIndex === slot.index, 'is-enabled': slot.enabled }"
              @click="selectSlot(slot.index)"
            >
              <i class="flask-slot-pill__dot" aria-hidden="true" />
              <span>槽{{ slot.index + 1 }}</span>
            </button>
          </div>
          <el-button
            size="small"
            plain
            class="flask-align-others-btn"
            @click="alignOtherSlotsFromSelected"
          >
            按当前槽对齐其余 4 槽
          </el-button>
        </div>
        <div v-else class="flask-preview-head">
          <span>当前游戏实机画面 · 5 槽进度条检测框叠加</span>
          <span class="flask-preview-legend">
            <i class="legend-dot is-enabled" />已启用槽位
            <i class="legend-dot is-disabled" />未启用槽位
          </span>
        </div>

        <div
          ref="previewStageRef"
          class="flask-preview-stage"
          :class="{ 'is-editing': manualEditing }"
        >
          <img
            :src="preview.previewUrl"
            alt="游戏内 5 槽药剂栏对齐预览"
            draggable="false"
          />
          <div
            v-for="slot in overlaySlots"
            :key="slot.index"
            class="flask-slot-box"
            :class="{
              'is-enabled': slot.enabled,
              'is-editing': manualEditing,
              'is-selected': manualEditing && selectedSlotIndex === slot.index
            }"
            :style="slot.slotStyle"
            @pointerdown="manualEditing && onSlotPointerDown($event, slot.index, 'move')"
          >
            <span class="flask-slot-core" :style="slot.coreStyle" />
            <span class="flask-slot-badge">{{ slot.index + 1 }}</span>
            <template v-if="manualEditing && selectedSlotIndex === slot.index">
              <span
                v-for="dir in RESIZE_DIRECTIONS"
                :key="dir"
                class="flask-resize-handle"
                :class="`is-${dir}`"
                :data-handle="dir"
                @pointerdown.stop.prevent="onSlotPointerDown($event, slot.index, dir)"
              />
            </template>
          </div>
        </div>

        <div v-if="manualEditing" class="flask-edit-foot">
          <span class="flask-edit-hint" :class="{ 'is-clamped': Boolean(heightClampHint) }">
            {{ heightClampHint || '拖动框内平移 · 8 控点调尺寸 · 方向键 1px 微调（Shift 5px）' }}
          </span>
          <el-button
            size="small"
            link
            type="info"
            :loading="pickingRegion"
            :disabled="loadingPreview"
            @click="pickFlaskBarRegion"
          >
            画面未拍到药剂栏？全屏重选
          </el-button>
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
          就绪后优先点击「自动对齐」核对 5 槽检测框，若有偏差再点「手动对齐」在实机图内直接拖调；打开本弹窗不会自动切屏或隐藏界面。
        </p>
      </div>
    </div>

    <template #footer>
      <div class="flask-dialog-footer">
        <div class="flask-dialog-footer__left">
          <el-button
            v-if="!manualEditing"
            :loading="pickingRegion"
            :disabled="loadingPreview"
            @click="enterManualEdit"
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
          <template v-if="manualEditing">
            <el-button :disabled="busy" @click="cancelManualEdit">取消</el-button>
            <el-button type="primary" :disabled="busy" @click="saveManualEdit">保存校准</el-button>
          </template>
          <template v-else>
            <el-button :disabled="busy" @click="emit('update:modelValue', false)">关闭</el-button>
            <el-button
              type="primary"
              :loading="loadingPreview"
              :disabled="pickingRegion"
              @click="capturePreview()"
            >
              {{ preview || isAligned ? '重新自动对齐' : '自动对齐' }}
            </el-button>
          </template>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import {
  POE_HUD_FLASK_BAR_MAX_HEIGHT,
  POE_HUD_FLASK_BAR_MIN_HEIGHT,
  POE_HUD_FLASK_SLOT_MAX_WIDTH,
  POE_HUD_FLASK_SLOT_MIN_WIDTH,
  POE_HUD_REFERENCE_HEIGHT,
  buildCalibrationFromFlaskSlotRects,
  buildFlaskSlotRectsFromCalibration,
  calibrateFlaskBarFromPickedRegion,
  deriveAllFlaskSlotRectsFromSingleSlot,
  estimateFlaskBarGeometry,
  normalizeGameClientRect
} from '../../../shared/poeHudGeometry.js'
import {
  formatAutoFlaskAlignmentStatus,
  formatAutoFlaskResolution
} from '../../../shared/combatAssist.js'

const RESIZE_DIRECTIONS = Object.freeze(['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'])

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
const previewStageRef = ref(null)

// 画布手动对齐状态
const manualEditing = ref(false)
const selectedSlotIndex = ref(0)
const draftSlotRects = ref([])
const heightClampHint = ref('')

let activeDrag = null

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

const activeGeometry = computed(() => {
  const shot = preview.value
  if (!shot?.clientRect) return null
  if (manualEditing.value && draftSlotRects.value.length === 5) {
    const draftCal = buildCalibrationFromFlaskSlotRects(draftSlotRects.value)
    if (draftCal) {
      return estimateFlaskBarGeometry(shot.clientRect, {
        serverId: serverId.value,
        calibration: draftCal
      }) || shot.geometry
    }
  }
  return shot.geometry
})

const overlaySlots = computed(() => {
  const shot = preview.value
  const geo = activeGeometry.value
  if (!geo || !shot?.captureRegion) return []
  const cap = shot.captureRegion
  const capW = Math.max(1, cap.right - cap.left)
  const capH = Math.max(1, cap.bottom - cap.top)
  return geo.slots.map(slot => {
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

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function cleanupDragListeners() {
  activeDrag = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointermove', onWindowPointerMove)
    window.removeEventListener('pointerup', onWindowPointerUp)
    window.removeEventListener('pointercancel', onWindowPointerUp)
  }
}

function detachKeyListener() {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeyDown)
  }
}

function attachKeyListener() {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeyDown)
  }
}

// 打开弹窗时不自动截屏或框选，避免切走/隐藏主窗口；仅清理上次残留报错并保留静态引导或已有截图。
watch(() => props.modelValue, (open) => {
  if (open) {
    errorMessage.value = ''
  } else {
    manualEditing.value = false
    heightClampHint.value = ''
    cleanupDragListeners()
    detachKeyListener()
  }
})

watch(manualEditing, (editing) => {
  if (editing) {
    attachKeyListener()
  } else {
    heightClampHint.value = ''
    cleanupDragListeners()
    detachKeyListener()
  }
})

watch(serverId, () => {
  manualEditing.value = false
  preview.value = null
  errorMessage.value = ''
})

onBeforeUnmount(() => {
  cleanupDragListeners()
  detachKeyListener()
})

function resolveOverrideCalibration(overrideCalibration) {
  if (overrideCalibration === null) return null
  if (overrideCalibration && typeof overrideCalibration === 'object' && ('barLeft' in overrideCalibration || 'slotRects' in overrideCalibration)) {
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

function getDefaultSelectedSlotIndex() {
  const firstEnabled = props.slots.find(item => Boolean(item?.enabled))
  if (firstEnabled && Number.isInteger(Number(firstEnabled.index))) {
    return Number(firstEnabled.index)
  }
  return 0
}

function initManualDraftFromSource(sourceCalibration) {
  draftSlotRects.value = buildFlaskSlotRectsFromCalibration(sourceCalibration, serverId.value)
  selectedSlotIndex.value = getDefaultSelectedSlotIndex()
  heightClampHint.value = ''
}

function selectSlot(index) {
  if (index >= 0 && index < 5) {
    selectedSlotIndex.value = index
    heightClampHint.value = ''
  }
}

function computeCaptureNormBounds(cap, rawClient, scale) {
  const client = normalizeGameClientRect(rawClient) || rawClient
  const clientLeft = Number(client?.left ?? client?.x ?? 0)
  const clientTop = Number(client?.top ?? client?.y ?? 0)
  const clientBottom = client?.bottom !== undefined ? Number(client.bottom) : clientTop + Number(client?.height || 0)
  const capMinLeft = Math.max(40, (cap.left - clientLeft) / scale)
  const capMaxRight = Math.min(1400 + POE_HUD_FLASK_SLOT_MAX_WIDTH, (cap.right - clientLeft) / scale)
  const capMinBottom = Math.max(0, (clientBottom - cap.bottom) / scale)
  const capMaxTop = Math.min(260, (clientBottom - cap.top) / scale)
  return { capMinLeft, capMaxRight, capMinBottom, capMaxTop }
}

function onSlotPointerDown(event, slotIndex, mode) {
  if (!manualEditing.value || !preview.value?.captureRegion || !preview.value?.clientRect) return
  if (event.button !== undefined && event.button !== 0) return
  const stageEl = previewStageRef.value
  if (!stageEl) return
  const stageRect = stageEl.getBoundingClientRect()
  if (!stageRect.width || !stageRect.height) return

  selectSlot(slotIndex)
  const orig = draftSlotRects.value[slotIndex]
  if (!orig) return

  const cap = preview.value.captureRegion
  const client = preview.value.clientRect
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const capW = Math.max(1, cap.right - cap.left)
  const capH = Math.max(1, cap.bottom - cap.top)

  activeDrag = {
    slotIndex,
    mode,
    startX: event.clientX,
    startY: event.clientY,
    pxPerNormX: (stageRect.width / capW) * scale,
    pxPerNormY: (stageRect.height / capH) * scale,
    orig: { ...orig },
    bounds: computeCaptureNormBounds(cap, client, scale)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pointermove', onWindowPointerMove)
    window.addEventListener('pointerup', onWindowPointerUp)
    window.addEventListener('pointercancel', onWindowPointerUp)
  }
}

function onWindowPointerMove(event) {
  if (!activeDrag) return
  const { slotIndex, mode, startX, startY, pxPerNormX, pxPerNormY, orig, bounds } = activeDrag
  if (!pxPerNormX || !pxPerNormY) return

  const dNormX = (event.clientX - startX) / pxPerNormX
  const dNormY = (event.clientY - startY) / pxPerNormY
  const { capMinLeft, capMaxRight, capMinBottom, capMaxTop } = bounds

  let nextLeft = orig.left
  let nextRight = orig.left + orig.width
  let nextTop = orig.topFromBottom
  let nextBottom = orig.bottomFromBottom
  let hitHeightCap = false

  if (mode === 'move') {
    const w = orig.width
    const h = orig.topFromBottom - orig.bottomFromBottom
    nextLeft = clamp(orig.left + dNormX, capMinLeft, Math.max(capMinLeft, capMaxRight - w))
    nextRight = nextLeft + w
    nextBottom = clamp(orig.bottomFromBottom - dNormY, capMinBottom, Math.max(capMinBottom, capMaxTop - h))
    nextTop = nextBottom + h
  } else {
    if (mode.includes('w')) {
      const minLeft = Math.max(capMinLeft, nextRight - POE_HUD_FLASK_SLOT_MAX_WIDTH)
      const maxLeft = nextRight - POE_HUD_FLASK_SLOT_MIN_WIDTH
      nextLeft = clamp(orig.left + dNormX, minLeft, maxLeft)
    }
    if (mode.includes('e')) {
      const minRight = nextLeft + POE_HUD_FLASK_SLOT_MIN_WIDTH
      const maxRight = Math.min(capMaxRight, nextLeft + POE_HUD_FLASK_SLOT_MAX_WIDTH)
      nextRight = clamp(orig.left + orig.width + dNormX, minRight, maxRight)
    }
    if (mode.includes('n')) {
      const rawTop = orig.topFromBottom - dNormY
      if (rawTop - nextBottom > POE_HUD_FLASK_BAR_MAX_HEIGHT) hitHeightCap = true
      const minTop = nextBottom + POE_HUD_FLASK_BAR_MIN_HEIGHT
      const maxTop = Math.min(capMaxTop, nextBottom + POE_HUD_FLASK_BAR_MAX_HEIGHT)
      nextTop = clamp(rawTop, minTop, maxTop)
    }
    if (mode.includes('s')) {
      const rawBottom = orig.bottomFromBottom - dNormY
      if (nextTop - rawBottom > POE_HUD_FLASK_BAR_MAX_HEIGHT) hitHeightCap = true
      const minBottom = Math.max(capMinBottom, nextTop - POE_HUD_FLASK_BAR_MAX_HEIGHT)
      const maxBottom = nextTop - POE_HUD_FLASK_BAR_MIN_HEIGHT
      nextBottom = clamp(rawBottom, minBottom, maxBottom)
    }
  }

  heightClampHint.value = hitHeightCap
    ? '单槽高度已限制在底部进度条范围内（≤16@1080p），勿框入药瓶'
    : ''

  const next = draftSlotRects.value.slice()
  next[slotIndex] = {
    left: round2(nextLeft),
    width: round2(nextRight - nextLeft),
    topFromBottom: round2(nextTop),
    bottomFromBottom: round2(nextBottom)
  }
  draftSlotRects.value = next
}

function onWindowPointerUp() {
  cleanupDragListeners()
}

function nudgeSelectedSlot(dxPhys, dyPhys) {
  if (!manualEditing.value || !preview.value?.captureRegion || !preview.value?.clientRect) return
  const idx = selectedSlotIndex.value
  const orig = draftSlotRects.value[idx]
  if (!orig) return
  const client = preview.value.clientRect
  const cap = preview.value.captureRegion
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const { capMinLeft, capMaxRight, capMinBottom, capMaxTop } = computeCaptureNormBounds(cap, client, scale)
  const w = orig.width
  const h = orig.topFromBottom - orig.bottomFromBottom
  const nextLeft = clamp(orig.left + dxPhys / scale, capMinLeft, Math.max(capMinLeft, capMaxRight - w))
  const nextBottom = clamp(orig.bottomFromBottom - dyPhys / scale, capMinBottom, Math.max(capMinBottom, capMaxTop - h))
  const next = draftSlotRects.value.slice()
  next[idx] = {
    left: round2(nextLeft),
    width: round2(w),
    topFromBottom: round2(nextBottom + h),
    bottomFromBottom: round2(nextBottom)
  }
  draftSlotRects.value = next
}

function onWindowKeyDown(event) {
  if (!props.modelValue || !manualEditing.value) return
  const tag = String(event.target?.tagName || '').toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return

  if (event.key === 'Escape') {
    event.preventDefault()
    cancelManualEdit()
    return
  }
  const step = event.shiftKey ? 5 : 1
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    nudgeSelectedSlot(-step, 0)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    nudgeSelectedSlot(step, 0)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    nudgeSelectedSlot(0, -step)
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    nudgeSelectedSlot(0, step)
  }
}

function alignOtherSlotsFromSelected() {
  if (!manualEditing.value) return
  const idx = selectedSlotIndex.value
  const current = draftSlotRects.value[idx]
  if (!current) return
  const derived = deriveAllFlaskSlotRectsFromSingleSlot(idx, current)
  if (!derived) return
  draftSlotRects.value = derived
  heightClampHint.value = ''
  ElMessage.success(`已按槽 ${idx + 1} 对齐其余 4 个药剂槽位，可继续微调单槽`)
}

async function enterManualEdit() {
  if (busy.value) return
  errorMessage.value = ''
  if (!preview.value) {
    const ok = await capturePreview(props.calibration ?? null, { skipVisualAlign: true })
    if (!ok || !preview.value) return
  }
  initManualDraftFromSource(preview.value.geometry?.normalized || props.calibration || null)
  manualEditing.value = true
}

function cancelManualEdit() {
  manualEditing.value = false
  draftSlotRects.value = []
  heightClampHint.value = ''
}

function saveManualEdit() {
  if (!manualEditing.value || !preview.value?.clientRect) return
  const nextCal = buildCalibrationFromFlaskSlotRects(draftSlotRects.value)
  if (!nextCal) {
    errorMessage.value = '当前识别框尺寸超出合理范围，请调整后再保存'
    return
  }
  commitAlignment(nextCal, buildAlignmentRecord('manual', preview.value.clientRect))
  const nextGeometry = estimateFlaskBarGeometry(preview.value.clientRect, {
    serverId: serverId.value,
    calibration: nextCal
  })
  if (nextGeometry) {
    preview.value = { ...preview.value, geometry: nextGeometry }
  }
  manualEditing.value = false
  draftSlotRects.value = []
  heightClampHint.value = ''
  ElMessage.success('药剂栏手动校准已保存，换分辨率或移动窗口仍会自动跟随')
}

async function capturePreview(overrideCalibration = undefined, options = {}) {
  if (loadingPreview.value) return false
  loadingPreview.value = true
  errorMessage.value = ''
  manualEditing.value = false
  try {
    const bounds = await electronApi.window.getGameClientBounds?.({ strictClientRect: true })
    if (!bounds?.success || !bounds.clientRect) {
      preview.value = null
      errorMessage.value = bounds?.error?.message || bounds?.error || '未检测到《流放之路 1》游戏窗口，请先打开游戏并进入画面后再试'
      return false
    }
    const resolvedOverride = resolveOverrideCalibration(overrideCalibration)
    const skipVisualAlign = Boolean(options?.skipVisualAlign)
    const isAutoAlignAction = resolvedOverride === undefined && !skipVisualAlign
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
      return false
    }
    const previewPadding = Math.max(16, Math.min(48, Math.round(24 * priorGeometry.scale)))
    const capturePayload = {
      region: priorGeometry.frameRegion,
      padding: previewPadding,
      clampBounds: bounds.clientRect,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏已进入角色画面且未被其他窗口遮挡'
    }
    if (!skipVisualAlign) {
      capturePayload.flaskVisualAlign = {
        clientRect: bounds.clientRect,
        serverId: serverId.value,
        calibration: priorCalibration,
        mode: alignMode,
        allowWideSearch: isAutoAlignAction
      }
    }
    const shot = await electronApi.window.captureRegionPreview?.(capturePayload)
    if (!shot?.success || !shot.previewUrl || !shot.captureRegion) {
      preview.value = null
      errorMessage.value = shot?.error?.message || shot?.error || '截取药剂栏实机画面失败，请确认游戏窗口可见后重试'
      return false
    }

    let finalCalibration = priorCalibration
    const alignment = skipVisualAlign ? null : (shot.flaskAlignment || null)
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
    return true
  } catch (error) {
    preview.value = null
    errorMessage.value = error?.message || '获取药剂栏预览失败，请重试'
    return false
  } finally {
    loadingPreview.value = false
  }
}

async function pickFlaskBarRegion() {
  if (busy.value) return
  pickingRegion.value = true
  errorMessage.value = ''
  manualEditing.value = false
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
  manualEditing.value = false
  draftSlotRects.value = []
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

.flask-edit-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.flask-slot-pills {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.flask-slot-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.35;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;

  &:hover {
    border-color: #22c55e;
    color: var(--text-primary);
  }

  &.is-selected {
    border-color: #22c55e;
    background: rgba(34, 197, 94, 0.18);
    color: var(--text-primary);
    font-weight: 600;
  }
}

.flask-slot-pill__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94a3b8;

  .flask-slot-pill.is-enabled & {
    background: #22c55e;
  }
}

.flask-align-others-btn {
  flex: 0 0 auto;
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
  user-select: none;

  &.is-editing {
    overflow: visible;
    touch-action: none;
    box-shadow: 0 0 0 1px rgba(34, 197, 94, 0.45);
  }

  img {
    display: block;
    width: 100%;
    height: auto;
    border-radius: 5px;
    pointer-events: none;
    user-select: none;
  }
}

.flask-slot-box {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed rgba(148, 163, 184, 0.88);
  border-radius: 2px;
  pointer-events: none;

  &.is-enabled {
    border: 1.5px solid #22c55e;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.72);
  }

  &.is-editing {
    pointer-events: auto;
    cursor: pointer;
    border-style: dashed;
    border-color: rgba(148, 163, 184, 0.92);
    background: rgba(15, 23, 42, 0.12);

    &.is-enabled {
      border-style: solid;
      border-color: rgba(34, 197, 94, 0.78);
    }

    &:hover {
      border-color: #4ade80;
    }

    &.is-selected {
      z-index: 6;
      cursor: move;
      border: 2px solid #22c55e;
      background: rgba(34, 197, 94, 0.1);
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.85), 0 0 0 3px rgba(34, 197, 94, 0.32);
    }
  }
}

.flask-slot-core {
  position: absolute;
  box-sizing: border-box;
  background: rgba(148, 163, 184, 0.24);
  border-right: 1px dashed rgba(248, 250, 252, 0.7);
  pointer-events: none;

  .flask-slot-box.is-enabled &,
  .flask-slot-box.is-selected & {
    background: rgba(34, 197, 94, 0.45);
    border-right: 1.5px solid rgba(187, 247, 208, 0.95);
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
  background: rgba(15, 23, 42, 0.88);
  border: 1px solid rgba(148, 163, 184, 0.7);
  pointer-events: none;

  .flask-slot-box.is-enabled & {
    background: rgba(21, 128, 61, 0.92);
    border-color: #4ade80;
  }

  .flask-slot-box.is-selected & {
    bottom: calc(100% + 8px);
    background: #16a34a;
    border-color: #bbf7d0;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.55);
  }
}

// 8 方向控点：4 条边热区向内退避避免与 4 个角控点打架，角控点 z-index 更高
.flask-resize-handle {
  position: absolute;
  z-index: 3;

  &::after {
    content: '';
    position: absolute;
    background: #ffffff;
    border: 1.5px solid #16a34a;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
    box-sizing: border-box;
  }

  &.is-n,
  &.is-s {
    left: 22%;
    right: 22%;
    height: 10px;
    cursor: ns-resize;

    &::after {
      left: 50%;
      top: 50%;
      width: 12px;
      height: 4px;
      border-radius: 999px;
      transform: translate(-50%, -50%);
    }
  }

  &.is-n {
    top: -6px;
  }

  &.is-s {
    bottom: -6px;
  }

  &.is-w,
  &.is-e {
    top: 20%;
    bottom: 20%;
    width: 10px;
    cursor: ew-resize;

    &::after {
      left: 50%;
      top: 50%;
      width: 4px;
      height: 10px;
      border-radius: 999px;
      transform: translate(-50%, -50%);
    }
  }

  &.is-w {
    left: -6px;
  }

  &.is-e {
    right: -6px;
  }

  &.is-nw,
  &.is-ne,
  &.is-sw,
  &.is-se {
    z-index: 5;
    width: 14px;
    height: 14px;

    &::after {
      left: 50%;
      top: 50%;
      width: 7px;
      height: 7px;
      border-radius: 1.5px;
      transform: translate(-50%, -50%);
    }
  }

  &.is-nw {
    left: -7px;
    top: -7px;
    cursor: nwse-resize;
  }

  &.is-ne {
    right: -7px;
    top: -7px;
    cursor: nesw-resize;
  }

  &.is-sw {
    left: -7px;
    bottom: -7px;
    cursor: nesw-resize;
  }

  &.is-se {
    right: -7px;
    bottom: -7px;
    cursor: nwse-resize;
  }
}

.flask-edit-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
}

.flask-edit-hint {
  font-size: 11.5px;
  color: var(--text-secondary);

  &.is-clamped {
    color: var(--el-color-warning, #e6a23c);
    font-weight: 500;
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
