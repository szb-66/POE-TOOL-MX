<template>
  <div class="template-capture-field">
    <CalibrationVisualExample
      v-if="showGuide && guideKey"
      :guide-key="guideKey"
      class="template-capture-field__guide"
    />
    <div class="template-capture-field__header">
      <strong>{{ label }}</strong>
      <div class="template-capture-field__actions">
        <el-button
          v-if="supportsAutoCapture"
          type="primary"
          :loading="autoCapturing"
          :disabled="capturing"
          @click="autoCaptureTemplate"
        >
          按游戏窗口一键截取
        </el-button>
        <el-button
          :type="supportsAutoCapture ? 'default' : 'primary'"
          :plain="supportsAutoCapture"
          :loading="capturing"
          :disabled="autoCapturing"
          @click="captureTemplate"
        >
          {{ configured ? '手动重新框选' : '手动框选' }}
        </el-button>
      </div>
    </div>

    <img
      v-if="previewUrl && !previewLoadFailed"
      :src="previewUrl"
      :alt="`${label}预览`"
      class="template-capture-field__preview"
      @load="previewLoadFailed = false"
      @error="previewLoadFailed = true"
    />
    <el-empty
      v-else
      :description="previewLoadFailed ? '模板图片加载失败，请重新框选' : '尚未配置模板'"
      :image-size="48"
    />

    <div class="template-capture-field__region">
      <el-input-number
        v-for="key in regionKeys"
        :key="key"
        :model-value="region[key]"
        :controls="false"
        :placeholder="key"
        @change="value => updateRegion(key, value)"
      />
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { resolveTemplatePreviewUrl } from './templatePreviewUrl.js'
import CalibrationVisualExample from './CalibrationVisualExample.vue'

const props = defineProps({
  type: { type: String, required: true },
  regionKey: { type: String, required: true },
  label: { type: String, required: true },
  showGuide: { type: Boolean, default: false }
})

const AUTO_CAPTURE_TYPES = new Set(['stashTitle', 'inventoryTitle'])
const GUIDE_KEY_MAP = Object.freeze({
  stashTitle: 'template.stash-title',
  inventoryTitle: 'template.inventory-title'
})

const CAPTURE_KEYS = Object.freeze({
  stashTitle: 'stashCapture',
  inventoryTitle: 'inventoryCapture',
  junfengRewardTitle: 'junfengRewardCapture',
  allflameReceiverTitle: 'allflameReceiverCapture'
})

const emit = defineEmits(['configured'])
const store = useInterfaceDetectionStore()
const capturing = ref(false)
const autoCapturing = ref(false)
const version = ref('')
const previewLoadFailed = ref(false)
const regionKeys = ['left', 'top', 'right', 'bottom']
const supportsAutoCapture = computed(() => AUTO_CAPTURE_TYPES.has(props.type))
const guideKey = computed(() => GUIDE_KEY_MAP[props.type] || '')
const templatePath = computed(() => store.templates[props.type] || '')
const region = computed(() => store.templates[props.regionKey] || {})
const captureMetadata = computed(() => {
  const key = CAPTURE_KEYS[props.type]
  return key ? store.templates[key] : null
})
const configured = computed(() => Boolean(templatePath.value) &&
  Number(region.value.right) > Number(region.value.left) &&
  Number(region.value.bottom) > Number(region.value.top))
const cacheVersion = computed(() => [captureMetadata.value?.capturedAt, version.value].filter(Boolean).join('-'))
const previewUrl = computed(() => resolveTemplatePreviewUrl(templatePath.value, { version: cacheVersion.value }))

watch(previewUrl, () => {
  previewLoadFailed.value = false
})

const BAG_TEMPLATE_TYPES = new Set(['stashTitle', 'inventoryTitle', 'allflameReceiverTitle'])

function syncBagDetectionAfterTemplateChange() {
  if (!BAG_TEMPLATE_TYPES.has(props.type)) return
  void import('@/utils/bagService')
    .then(({ retryBagDetectionAfterTemplateChange }) => retryBagDetectionAfterTemplateChange())
    .catch(() => {})
}

async function captureTemplate() {
  if (capturing.value) return
  capturing.value = true
  try {
    const result = await electronApi.bag.captureTemplate(props.type)
    if (result?.canceled) return
    if (!result?.success) return ElMessage.error(result?.error || '框选失败')
    store.applyTemplateCapture(props.type, result)
    version.value = result.version || Date.now()
    if (result.reloadError) ElMessage.warning(`模板已保存，但检测器重载失败：${result.reloadError}`)
    syncBagDetectionAfterTemplateChange()
    emit('configured')
  } catch (error) {
    ElMessage.error(error?.message || '框选失败')
  } finally {
    capturing.value = false
  }
}

async function autoCaptureTemplate() {
  if (autoCapturing.value || capturing.value || !supportsAutoCapture.value) return
  autoCapturing.value = true
  try {
    const result = await electronApi.bag.autoCaptureTemplates([props.type])
    if (!result?.success) {
      return ElMessage.warning(result?.error?.message || result?.error || '一键截取失败，请先打开《流放之路 1》仓库与背包界面')
    }
    const item = result.captured?.[props.type]
    if (!item?.path) {
      return ElMessage.warning('未截取到有效标题图像，请确认游戏中已打开对应界面或改用手动框选')
    }
    store.applyTemplateCapture(props.type, item)
    version.value = item.version || Date.now()
    if (result.reloadError) ElMessage.warning(`模板已保存，但检测器重载失败：${result.reloadError}`)
    else ElMessage.success(`已自动截取${props.label}，请核对下方缩略图是否清晰`)
    syncBagDetectionAfterTemplateChange()
    emit('configured')
  } catch (error) {
    ElMessage.error(error?.message || '一键截取标题模板失败')
  } finally {
    autoCapturing.value = false
  }
}

function updateRegion(key, value) {
  store.setTemplateRegion(props.type, { ...region.value, [key]: Number(value) || 0 })
  syncBagDetectionAfterTemplateChange()
  emit('configured')
}
</script>

<style scoped>
.template-capture-field {
  min-width: 0;
  box-sizing: border-box;
  padding: 14px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-2) 56%, var(--surface-1));
}
.template-capture-field__guide {
  margin-bottom: 12px;
}
.template-capture-field__header,
.template-capture-field__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.template-capture-field__preview {
  display: block;
  max-width: 100%;
  height: 72px;
  margin: 14px auto;
  object-fit: contain;
}
.template-capture-field__region {
  display: grid;
  min-width: 0;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.template-capture-field__region :deep(.el-input-number) {
  width: 100%;
  min-width: 0;
}
@media (max-width: 680px) {
  .template-capture-field__region { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
