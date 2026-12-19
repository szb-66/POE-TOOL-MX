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
          @click="dialogOpen = true"
        >
          一键截取…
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

    <p v-if="panelOpenTip" class="template-capture-field__open-tip">{{ panelOpenTip }}</p>

    <el-dialog v-if="supportsAutoCapture" v-model="dialogOpen" append-to-body
      :title="label" width="min(460px, 92vw)" align-center
      :close-on-click-modal="false" :close-on-press-escape="!autoCapturing"
      :show-close="!autoCapturing" @close="discardPreview">
      <div class="capture-review">
        <strong>请先在游戏中打开{{ target.panel }}，让{{ target.side }}顶部标题完整可见。</strong>
        <div class="capture-review__reference">
          <div class="capture-review__reference-head">
            <span>真实游戏标题参考 · {{ target.title }}</span>
            <small>国际服实图，国服同位置显示「{{ target.cnTitle }}」</small>
          </div>
          <div class="capture-review__reference-frame">
            <img :src="target.exampleImage" :alt="`${label}真实游戏示例`" />
            <span class="capture-review__reference-box" aria-hidden="true" />
          </div>
        </div>
        <el-alert
          v-if="legacyTitleCaptureHost"
          type="warning"
          :closable="false"
          title="当前预览窗口运行的是旧版主进程，暂不支持先预览再保存；请先使用“手动框选”，或重启助手后再用“一键截取”。"
        />
        <p v-else-if="!candidate">保持游戏窗口可见，关闭遮挡标题的菜单。点击下方按钮后，助手会切到游戏截取标题并返回预览。</p>
        <template v-else>
          <div class="capture-review__image">
            <span>本次实际截图 · 尚未保存</span>
            <img :src="candidate.previewUrl" :alt="label + '本次截图'"
              @load="imageReady = true" @error="captureError = '预览加载失败，请重新截取'" />
          </div>
          <p>请核对标题文字。若截到技能图标、物品或空白，请重新截取，或取消后手动框选。</p>
        </template>
        <el-alert v-if="captureError" type="warning" :closable="false" :title="captureError" />
      </div>
      <template #footer>
        <el-button :disabled="autoCapturing" @click="dialogOpen = false">取消</el-button>
        <el-button :type="candidate ? 'default' : 'primary'" :disabled="autoCapturing || legacyTitleCaptureHost" @click="captureTitle('preview')">
          {{ candidate || captureError ? '重新截取' : '已打开，开始截取' }}
        </el-button>
        <el-button v-if="candidate" type="primary" :loading="autoCapturing" :disabled="!imageReady || legacyTitleCaptureHost"
          @click="captureTitle('confirm')">{{ configured ? '确认覆盖' : '确认保存' }}</el-button>
      </template>
    </el-dialog>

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
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { resolveTemplatePreviewUrl } from './templatePreviewUrl.js'
import CalibrationVisualExample from './CalibrationVisualExample.vue'
import stashTitleExample from '@/assets/images/title-calibration/stash-title-example.webp'
import inventoryTitleExample from '@/assets/images/title-calibration/inventory-title-example.webp'

const props = defineProps({
  type: { type: String, required: true },
  regionKey: { type: String, required: true },
  label: { type: String, required: true },
  showGuide: { type: Boolean, default: false }
})

const AUTO_CAPTURE_TYPES = new Set(['stashTitle', 'inventoryTitle'])
const GUIDE_KEY_MAP = Object.freeze({
  stashTitle: 'template.stash-title',
  inventoryTitle: 'template.inventory-title',
  junfengRewardTitle: 'template.junfeng-reward-title',
  allflameReceiverTitle: 'template.allflame-receiver-title'
})
const PANEL_OPEN_TIPS = Object.freeze({
  stashTitle: '请先在游戏中打开仓库界面，再截取或框选左侧顶部“仓库 / STASH”标题牌。',
  inventoryTitle: '请先在游戏中打开背包界面（默认按 I），再截取或框选右侧顶部“背包 / INVENTORY”标题牌。',
  junfengRewardTitle: '请先在游戏内打开“君锋镇异界冒险的地图物品收获面板”（勿停留在普通仓库、异界冒险排图圆盘或镇子界面），再手动框选该收获面板顶部的固定标题文字。',
  allflameReceiverTitle: '请先在游戏内打开“永火接收舱”界面，再手动框选接收舱顶部的固定标题文字。'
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
const panelOpenTip = computed(() => PANEL_OPEN_TIPS[props.type] || '')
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

const dialogOpen = ref(false)
const candidate = ref(null)
const captureError = ref('')
const imageReady = ref(false)
const legacyTitleCaptureHost = computed(() =>
  typeof window !== 'undefined' &&
  Boolean(window.electronAPI) &&
  typeof window.electronAPI.titleCapture !== 'function'
)
const target = computed(() => props.type === 'stashTitle'
  ? { panel: '仓库', side: '左侧', title: '仓库 / STASH', cnTitle: '仓库', exampleImage: stashTitleExample }
  : { panel: '背包', side: '右侧', title: '背包 / INVENTORY', cnTitle: '背包', exampleImage: inventoryTitleExample })

function discardPreview() {
  if (candidate.value) {
    void electronApi.bag.titleCapture({ action: 'discard', type: props.type, token: candidate.value.token }).catch(() => {})
  }
  candidate.value = null
  imageReady.value = false
  captureError.value = ''
}
onBeforeUnmount(discardPreview)
watch(() => props.type, () => { dialogOpen.value = false })

async function captureTitle(action) {
  if (autoCapturing.value || capturing.value || !supportsAutoCapture.value) return
  if (action === 'preview') discardPreview()
  autoCapturing.value = true
  captureError.value = ''
  const type = props.type
  try {
    const result = await electronApi.bag.titleCapture({ action, type, token: candidate.value?.token })
    if (!result?.success) throw new Error(result?.error?.message || result?.error || '截取失败，请重试')
    if (type !== props.type || !dialogOpen.value) return
    if (action === 'preview') {
      candidate.value = result
      return
    }
    candidate.value = null
    store.applyTemplateCapture(type, result)
    version.value = result.version || Date.now()
    dialogOpen.value = false
    if (result.reloadError) ElMessage.warning('模板已保存，但检测器重载失败：' + result.reloadError)
    else ElMessage.success('已保存' + props.label)
    syncBagDetectionAfterTemplateChange()
    emit('configured')
  } catch (error) {
    captureError.value = error?.message || '截取失败，请重试'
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
.capture-review { display: grid; gap: 12px; line-height: 1.6; }
.capture-review p { margin: 0; color: var(--el-text-color-regular); }
.capture-review__reference {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--el-fill-color-light);
}
.capture-review__reference-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--text-primary);
}
.capture-review__reference-head small {
  font-size: 11px;
  color: var(--text-secondary);
}
.capture-review__reference-frame {
  position: relative;
  width: 100%;
  aspect-ratio: 480 / 118;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: #0b0d10;
}
.capture-review__reference-frame img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.capture-review__reference-box {
  position: absolute;
  left: 32.41%;
  top: 40.91%;
  width: 35.19%;
  height: 22.73%;
  box-sizing: border-box;
  border: 2px dashed var(--success-color);
  border-radius: 3px;
  background: color-mix(in srgb, var(--success-color) 14%, transparent);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
}
.capture-review__image {
  display: grid;
  justify-items: center;
  gap: 10px;
  padding: 12px;
  background: var(--el-fill-color-light);
  border-radius: 8px;
}
.capture-review__image img { max-width: 100%; max-height: 18vh; object-fit: contain; }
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
.template-capture-field__open-tip {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
}
.template-capture-field__header,
.template-capture-field__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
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
