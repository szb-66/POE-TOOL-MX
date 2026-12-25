<template>
  <div class="template-capture-field" :class="{ 'is-unconfigured': !configured }">
    <div class="template-capture-field__top">
      <div class="template-capture-field__main">
        <div class="template-capture-field__header">
          <div class="template-capture-field__title-group">
            <strong>{{ label }}</strong>
            <el-tag :type="configured ? 'success' : 'warning'" size="small">
              {{ configured ? '已校准' : '未校准' }}
            </el-tag>
          </div>
          <div class="template-capture-field__actions">
            <el-button
              v-if="supportsAutoCapture"
              type="primary"
              :loading="autoCapturing"
              :disabled="capturing || resetting"
              @click="openAutoCaptureDialog"
            >
              一键截取…
            </el-button>
            <el-button
              :type="supportsAutoCapture ? 'default' : 'primary'"
              :plain="supportsAutoCapture"
              :loading="capturing"
              :disabled="autoCapturing || resetting"
              @click="captureTemplate"
            >
              {{ configured ? '手动重新框选' : '手动框选' }}
            </el-button>
            <el-button
              v-if="showReset && configured"
              text
              type="danger"
              :loading="resetting"
              :disabled="capturing || autoCapturing"
              @click="resetTemplate"
            >
              重置
            </el-button>
          </div>
        </div>
        <p v-if="panelOpenTip" class="template-capture-field__open-tip">{{ panelOpenTip }}</p>
      </div>

      <CalibrationVisualExample
        v-if="showGuide && guideKey"
        :guide-key="guideKey"
        variant="thumb"
        class="template-capture-field__thumb"
      />
    </div>

    <el-dialog v-if="supportsAutoCapture" v-model="dialogOpen" append-to-body
      :title="label" width="min(460px, 92vw)" align-center
      :close-on-click-modal="false" :close-on-press-escape="!autoCapturing"
      :show-close="!autoCapturing" @close="discardPreview">
      <div class="capture-review">
        <strong>请先在游戏中打开{{ target.panel }}，让{{ target.side }}顶部标题完整可见。</strong>
        <div class="capture-review__reference">
          <div class="capture-review__reference-head">
            <span>真实游戏标题参考 · {{ target.title }}</span>
            <small>中文实机示例（国际服英文为 {{ target.enTitle }}）</small>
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

    <div v-if="previewUrl && !previewLoadFailed" class="template-capture-field__preview-box">
      <span class="template-capture-field__preview-label">当前已保存模板</span>
      <img
        :src="previewUrl"
        :alt="`${label}预览`"
        class="template-capture-field__preview"
        @load="previewLoadFailed = false"
        @error="previewLoadFailed = true"
      />
    </div>
    <div v-else class="template-capture-field__empty">
      <span>{{ previewLoadFailed ? '模板图片加载失败，请重新框选' : '尚未配置模板，点击上方按钮截取后将在此展示预览' }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import {
  clearInterfaceTemplateAndReconcile,
  collectRunningModulesForTemplates,
  formatRunningModulesBlockMessage
} from '@/utils/interfaceDetectionReconcile.js'
import { resolveTemplatePreviewUrl } from './templatePreviewUrl.js'
import CalibrationVisualExample from './CalibrationVisualExample.vue'
import stashTitleExample from '@/assets/images/title-calibration/stash-title-example.webp'
import inventoryTitleExample from '@/assets/images/title-calibration/inventory-title-example.webp'

const props = defineProps({
  type: { type: String, required: true },
  regionKey: { type: String, required: true },
  label: { type: String, required: true },
  showGuide: { type: Boolean, default: false },
  showReset: { type: Boolean, default: false }
})

const AUTO_CAPTURE_TYPES = new Set(['stashTitle', 'inventoryTitle'])
const GUIDE_KEY_MAP = Object.freeze({
  stashTitle: 'template.stash-title',
  inventoryTitle: 'template.inventory-title',
  junfengRewardTitle: 'template.junfeng-reward-title',
  allflameReceiverTitle: 'template.allflame-receiver-title',
  bestiaryBookmarkTitle: 'template.bestiary-bookmark',
  faustusMerchantTitle: 'template.faustus-merchant-title'
})
const PANEL_OPEN_TIPS = Object.freeze({
  stashTitle: '请先在游戏中打开仓库界面，再截取或框选左侧顶部“仓库”（国际服英文为 STASH）标题牌。',
  inventoryTitle: '请先在游戏中打开背包界面（默认按 I），再截取或框选右侧顶部“道具”（国际服英文为 INVENTORY）标题牌。',
  junfengRewardTitle: '请先在游戏内打开“君锋镇异界冒险的地图物品收获面板”（勿停留在普通仓库、异界冒险排图圆盘或镇子界面），再手动框选顶部“奖励”标题区域。',
  allflameReceiverTitle: '请先在游戏内打开“永火接收舱”界面，再手动框选接收舱顶部的固定标题文字。',
  bestiaryBookmarkTitle: '请先在游戏内打开猎魔笔记“已捕获的魔物”页签，再手动框选右侧底部亮起的橙色兽骨书签图标区域。',
  faustusMerchantTitle: '请先在游戏内打开浮士德“商人”面板，再手动框选顶部固定标题元素（如“商人 / MERCHANT”横幅或“商店/收益”固定栏，勿与普通仓库雷同）。'
})

const CAPTURE_KEYS = Object.freeze({
  stashTitle: 'stashCapture',
  inventoryTitle: 'inventoryCapture',
  junfengRewardTitle: 'junfengRewardCapture',
  allflameReceiverTitle: 'allflameReceiverCapture',
  bestiaryBookmarkTitle: 'bestiaryBookmarkCapture',
  faustusMerchantTitle: 'faustusMerchantCapture'
})

const emit = defineEmits(['configured', 'cleared'])
const store = useInterfaceDetectionStore()
const capturing = ref(false)
const autoCapturing = ref(false)
const resetting = ref(false)
const version = ref('')
const previewLoadFailed = ref(false)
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

function ensureNotBlockedByRunningTask(actionLabel) {
  const runningModules = collectRunningModulesForTemplates([props.type])
  if (!runningModules.length) return true
  ElMessage.warning(formatRunningModulesBlockMessage(runningModules, actionLabel))
  return false
}

function openAutoCaptureDialog() {
  if (!ensureNotBlockedByRunningTask('重新截取模板')) return
  dialogOpen.value = true
}

async function captureTemplate() {
  if (capturing.value || resetting.value) return
  if (!ensureNotBlockedByRunningTask('重新框选模板')) return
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

async function resetTemplate() {
  if (resetting.value || capturing.value || autoCapturing.value || !configured.value) return
  resetting.value = true
  try {
    const result = await clearInterfaceTemplateAndReconcile(props.type)
    if (result?.blocked) {
      ElMessage.warning(result.reason || '当前有任务正在运行，请先停止后再重置模板')
      return
    }
    if (!result?.cleared) return
    version.value = ''
    previewLoadFailed.value = false
    if (result.disabledModules?.length) {
      ElMessage.warning(`已重置${props.label}，并自动暂停依赖模块：${result.disabledModules.join('、')}`)
    } else {
      ElMessage.success(`已重置${props.label}`)
    }
    emit('cleared', result)
  } catch (error) {
    ElMessage.error(error?.message || `重置${props.label}失败`)
  } finally {
    resetting.value = false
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
  ? { panel: '仓库', side: '左侧', title: '仓库 / STASH', enTitle: 'STASH', exampleImage: stashTitleExample }
  : { panel: '背包', side: '右侧', title: '道具 / INVENTORY', enTitle: 'INVENTORY', exampleImage: inventoryTitleExample })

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
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: #0b0d10;
}
.capture-review__reference-frame img {
  display: block;
  width: 100%;
  height: auto;
}
.capture-review__reference-box {
  position: absolute;
  left: 32.31%;
  top: 40.24%;
  width: 35.39%;
  height: 23.58%;
  box-sizing: border-box;
  border: 2px dashed #22c55e;
  border-radius: 3px;
  background: rgba(34, 197, 94, 0.14);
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
  display: grid;
  gap: 10px;
  box-sizing: border-box;
  padding: 12px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 68%, var(--surface-1, var(--bg-primary)));

  &.is-unconfigured {
    border-left: 3px solid var(--warning-color, #e6a23c);
    background: color-mix(in srgb, var(--warning-color, #e6a23c) 6%, var(--surface-2, var(--bg-secondary)));
  }
}
.template-capture-field__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.template-capture-field__main {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 8px;
}
.template-capture-field__title-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
  color: var(--text-primary);
}
.template-capture-field__thumb {
  align-self: center;
}
.template-capture-field__open-tip {
  margin: 0;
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
.template-capture-field__actions .el-button + .el-button {
  margin-left: 0;
}
.template-capture-field__preview-box {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 82%, transparent);
}
.template-capture-field__preview-label {
  font-size: 11px;
  color: var(--text-secondary);
}
.template-capture-field__preview {
  display: block;
  max-width: 100%;
  height: 56px;
  margin: 0 auto;
  object-fit: contain;
}
.template-capture-field__empty {
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 65%, transparent);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
@media (max-width: 560px) {
  .template-capture-field__top {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
