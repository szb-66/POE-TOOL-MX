<template>
  <div class="settings-tab-panel settings-panel settings-panel--overlay">
    <!-- 覆盖层设置 -->
    <div class="settings-section-anchor" data-setting-section="overlay-appearance">
      <div class="section-header">
        <h3 class="section-title">覆盖层设置</h3>
      </div>
      <el-card class="section-card">
        <div class="font-scale-block">
          <div class="font-scale-row">
            <span class="font-scale-label">悬浮窗字号</span>
            <el-radio-group
              size="small"
              :model-value="settingsStore.overlayFontScale"
              @change="settingsStore.updateOverlayFontScale"
            >
              <el-radio-button
                v-for="preset in OVERLAY_FONT_SCALE_PRESETS"
                :key="preset.value"
                :value="preset.value"
              >{{ preset.label }} {{ preset.shortLabel }}</el-radio-button>
            </el-radio-group>
          </div>
          <div class="font-scale-overrides">
            <label v-for="target in OVERLAY_FONT_SCALE_TARGET_META" :key="target.key" class="font-scale-override-item">
              <span>{{ target.label }}</span>
              <el-select
                size="small"
                :model-value="overrideSelectValue(target.key)"
                @change="handleOverrideChange(target.key, $event)"
              >
                <el-option :label="`跟随全局 (${settingsStore.overlayFontScale}%)`" value="global" />
                <el-option
                  v-for="preset in OVERLAY_FONT_SCALE_PRESETS"
                  :key="preset.value"
                  :label="`${preset.label} (${preset.shortLabel})`"
                  :value="preset.value"
                />
              </el-select>
            </label>
          </div>
        </div>

        <el-row class="app-grid" :gutter="16">
          <el-col :span="12">
            <el-form :model="effectiveOverlaySettings" label-width="120px" label-position="left">
              <el-form-item label="背景模式">
                <el-radio-group :model-value="effectiveBackgroundMode" @change="handleBackgroundModeChange">
                  <el-radio-button value="none">纯色</el-radio-button>
                  <el-radio-button value="custom">自定义</el-radio-button>
                </el-radio-group>
              </el-form-item>

              <el-form-item v-if="effectiveBackgroundMode === 'custom'" label="背景文件">
                <div
                  class="background-drop-zone"
                  :class="{ 'is-dragging': isBackgroundDragging }"
                  role="button"
                  tabindex="0"
                  @click="handleSelectFile"
                  @keydown.enter.prevent="handleSelectFile"
                  @keydown.space.prevent="handleSelectFile"
                  @dragenter.prevent="isBackgroundDragging = true"
                  @dragover.prevent="isBackgroundDragging = true"
                  @dragleave.prevent="handleBackgroundDragLeave"
                  @drop.prevent="handleBackgroundDrop"
                >
                  <el-icon class="drop-icon"><UploadFilled /></el-icon>
                  <strong>拖拽图片或视频到此处</strong>
                  <span>{{ settingsStore.overlaySettings.backgroundPath ? '点击更换文件' : '点击上传，上传前保持纯色' }}</span>
                  <small v-if="settingsStore.overlaySettings.backgroundPath" :title="settingsStore.overlaySettings.backgroundPath">
                    {{ settingsStore.overlaySettings.backgroundPath }}
                  </small>
                </div>
              </el-form-item>

              <el-form-item v-if="effectiveBackgroundMode === 'custom'" label="背景模糊">
                <el-slider
                  :model-value="settingsStore.overlaySettings.blur"
                  :min="0"
                  :max="20"
                  placement="top"
                  @update:model-value="updateOverlayField('blur', $event)"
                  @change="updateOverlayField('blur', $event)"
                />
              </el-form-item>

              <el-form-item label="遮罩透明度">
                <el-slider
                  :model-value="settingsStore.overlaySettings.maskOpacity"
                  :min="0"
                  :max="1"
                  :step="0.1"
                  placement="top"
                  @update:model-value="updateOverlayField('maskOpacity', $event)"
                  @change="updateOverlayField('maskOpacity', $event)"
                />
              </el-form-item>
            </el-form>

            <!-- 历史记录 -->
            <div
              v-if="effectiveBackgroundMode === 'custom' && settingsStore.backgroundHistory.length > 0"
              class="history-section"
            >
              <h4 class="history-title">历史背景</h4>
              <div class="history-grid">
                <div
                  v-for="(item, index) in settingsStore.backgroundHistory"
                  :key="item.path || index"
                  class="history-item"
                  :class="{ active: effectiveBackgroundMode === 'custom' && item.path === settingsStore.overlaySettings.backgroundPath }"
                  @click="applyHistory(item)"
                >
                  <video
                    v-if="isVideo(item.path)"
                    :src="formatFilePath(item.path)"
                    class="history-thumb"
                    muted
                  ></video>
                  <img
                    v-else
                    :src="formatFilePath(item.path)"
                    class="history-thumb"
                    @error="handleImageError"
                  />
                  <div class="delete-btn" @click.stop="removeHistory(index)">
                    <el-icon><Close /></el-icon>
                  </div>
                </div>
              </div>
            </div>
          </el-col>
          <el-col :span="12">
            <!-- 预览区域 -->
            <div class="preview-container">
              <div class="preview-label">
                效果预览（{{ craftingFontScalePercent }}%）
                <el-button link type="primary" size="small" @click="refreshPreview">刷新物品</el-button>
              </div>
              <div class="preview-box business-overlay-theme" :style="craftingPreviewStyle">
                <OverlayContent
                  :item-info="previewItem"
                  :settings="effectiveOverlaySettings"
                  :is-completed="false"
                />
              </div>
            </div>
          </el-col>
        </el-row>
      </el-card>
    </div>

    <el-card class="section-card price-check-preview-card">
      <template #header>
        <div class="price-check-preview-header">
          <div>
            <strong>查价弹窗预览（{{ priceCheckFontScalePercent }}%）</strong>
            <small>用于排查布局、主题、字号和筛选交互；修改不会保存或影响真实查价器。</small>
          </div>
          <el-button size="small" @click="resetPriceCheckPreview">重置预览</el-button>
        </div>
      </template>
      <div class="price-check-preview-shell business-overlay-theme" :style="priceCheckPreviewStyle">
        <PriceCheckOverlayView
          :key="priceCheckPreviewKey"
          preview-mode
          :preview-state="priceCheckPreview.state"
          :preview-options="priceCheckPreview.options"
        />
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
import { Close, UploadFilled } from '@element-plus/icons-vue'
import OverlayContent from '@/domains/overlay/components/OverlayContent.vue'
import PriceCheckOverlayView from '@/domains/priceCheck/PriceCheckOverlayView.vue'
import { createPriceCheckPreview } from '@/domains/priceCheck/priceCheckPreview.js'
import { generateRandomItem } from '@/utils/mockItem'
import { useSettingsStore } from '../settingsStore'
import { electronApi } from '@/api/electron'
import { OVERLAY_BACKGROUND_MODES, resolveOverlayBackgroundDrop } from '../../../../shared/overlayBackground.js'
import {
  OVERLAY_FONT_SCALE_PRESETS,
  OVERLAY_FONT_SCALE_TARGET_META,
  resolveCraftingOverlayLogHeights,
  resolveCraftingOverlaySize
} from '../../../../shared/overlayFontScale.js'

const settingsStore = useSettingsStore()
const pendingCustomMode = ref(false)
const isBackgroundDragging = ref(false)
const previewItem = ref(generateRandomItem())
const priceCheckPreview = ref(createPriceCheckPreview())
const priceCheckPreviewKey = ref(0)

const effectiveBackgroundMode = computed(() => {
  if (pendingCustomMode.value) return OVERLAY_BACKGROUND_MODES.custom
  return settingsStore.overlaySettings.backgroundMode
})

const effectiveOverlaySettings = computed(() => ({
  ...settingsStore.overlaySettings,
  backgroundMode: effectiveBackgroundMode.value
}))

const craftingFontScalePercent = computed(() => settingsStore.getOverlayFontScale('crafting'))
const craftingFontScaleFactor = computed(() => settingsStore.getOverlayFontScaleFactor('crafting'))
const priceCheckFontScalePercent = computed(() => settingsStore.getOverlayFontScale('priceCheck'))
const priceCheckFontScaleFactor = computed(() => settingsStore.getOverlayFontScaleFactor('priceCheck'))

const craftingPreviewStyle = computed(() => {
  const factor = craftingFontScaleFactor.value
  const size = resolveCraftingOverlaySize(factor)
  const logHeights = resolveCraftingOverlayLogHeights(factor)
  return {
    '--overlay-font-scale': String(factor),
    '--overlay-log-collapsed-height': `${logHeights.collapsed}px`,
    '--overlay-log-expanded-height': `${logHeights.expanded}px`,
    width: `min(100%, ${size.width}px)`,
    height: `${size.height}px`
  }
})

const priceCheckPreviewStyle = computed(() => ({
  '--overlay-font-scale': String(priceCheckFontScaleFactor.value)
}))

function overrideSelectValue(target) {
  const value = settingsStore.overlayFontScaleOverrides?.[target]
  return value == null ? 'global' : value
}

function handleOverrideChange(target, value) {
  settingsStore.updateOverlayFontScaleOverride(target, value === 'global' ? null : value)
}

function preventBackgroundFileNavigation(event) {
  if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault()
}

let dragListenersAttached = false

function attachDragListeners() {
  if (dragListenersAttached) return
  dragListenersAttached = true
  window.addEventListener('dragover', preventBackgroundFileNavigation)
  window.addEventListener('drop', preventBackgroundFileNavigation)
}

function detachDragListeners() {
  if (!dragListenersAttached) return
  dragListenersAttached = false
  window.removeEventListener('dragover', preventBackgroundFileNavigation)
  window.removeEventListener('drop', preventBackgroundFileNavigation)
}

onMounted(attachDragListeners)
onActivated(attachDragListeners)
onDeactivated(detachDragListeners)
onBeforeUnmount(detachDragListeners)

function isVideo(filePath) {
  if (!filePath) return false
  const ext = filePath.split('.').pop().toLowerCase()
  return ['mp4', 'webm', 'ogg', 'mov'].includes(ext)
}

function formatFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return ''
  const normalizedPath = filePath.replace(/\\/g, '/')
  if (/^(https?|exile-media):\/\//i.test(normalizedPath) || /^(data|blob):/i.test(normalizedPath)) {
    return normalizedPath
  }
  const bgMatch = normalizedPath.match(/(?:^|\/)backgrounds\/([^/?#]+)$/i)
  if (bgMatch) {
    try {
      return `exile-media://backgrounds/${encodeURIComponent(decodeURIComponent(bgMatch[1]))}`
    } catch {
      return `exile-media://backgrounds/${encodeURIComponent(bgMatch[1])}`
    }
  }
  if (/^file:\/\//i.test(normalizedPath)) return normalizedPath
  if (/^[A-Za-z]:/.test(normalizedPath)) return `file:///${normalizedPath}`
  if (normalizedPath.startsWith('/')) return `file://${normalizedPath}`
  return filePath
}

function updateOverlayField(field, value) {
  settingsStore.updateOverlaySettings({
    ...settingsStore.overlaySettings,
    [field]: value
  })
}

function handleBackgroundModeChange(mode) {
  if (mode === OVERLAY_BACKGROUND_MODES.custom) {
    if (settingsStore.overlaySettings.backgroundPath) {
      pendingCustomMode.value = false
      settingsStore.updateOverlaySettings({
        ...settingsStore.overlaySettings,
        backgroundMode: OVERLAY_BACKGROUND_MODES.custom
      })
    } else {
      pendingCustomMode.value = true
    }
    return
  }
  pendingCustomMode.value = false
  settingsStore.updateOverlaySettings({
    ...settingsStore.overlaySettings,
    backgroundMode: mode
  })
}

function applyImportedBackground(result) {
  if (!result?.success || !result.filePath) {
    if (!result?.canceled) ElMessage.error(result?.error?.message || '导入背景失败')
    return false
  }
  pendingCustomMode.value = false
  settingsStore.updateOverlaySettings({
    ...settingsStore.overlaySettings,
    backgroundMode: OVERLAY_BACKGROUND_MODES.custom,
    backgroundPath: result.filePath
  })
  return true
}

async function handleSelectFile() {
  try {
    applyImportedBackground(await electronApi.overlay.selectBackground())
  } catch (error) {
    ElMessage.error('选择文件失败: ' + error.message)
  }
}

function handleBackgroundDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) isBackgroundDragging.value = false
}

async function handleBackgroundDrop(event) {
  isBackgroundDragging.value = false
  const drop = resolveOverlayBackgroundDrop(
    event.dataTransfer?.files,
    file => electronApi.overlay.getPathForFile(file)
  )
  if (!drop.success) {
    ElMessage.error(drop.error.message)
    return
  }
  try {
    applyImportedBackground(await electronApi.overlay.importBackground(drop.sourcePath))
  } catch (error) {
    ElMessage.error('拖拽导入失败: ' + error.message)
  }
}

function applyHistory(item) {
  pendingCustomMode.value = false
  settingsStore.updateOverlaySettings({
    ...settingsStore.overlaySettings,
    backgroundMode: OVERLAY_BACKGROUND_MODES.custom,
    backgroundPath: item.path
  })
}

function removeHistory(index) {
  settingsStore.removeHistoryItem(index)
}

function handleImageError(event) {
  event.target.style.display = 'none'
}

function refreshPreview() {
  previewItem.value = generateRandomItem()
}

function resetPriceCheckPreview() {
  priceCheckPreview.value = createPriceCheckPreview()
  priceCheckPreviewKey.value += 1
}

function resetPendingState() {
  pendingCustomMode.value = false
}

defineExpose({ resetPendingState })
</script>

<style scoped lang="less">
.font-scale-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 14px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-base);
}

.font-scale-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.font-scale-label {
  width: 108px;
  flex: 0 0 auto;
  font-size: 13px;
  color: var(--text-regular);
}

.font-scale-overrides {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px 12px;
}

.font-scale-override-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);

  :deep(.el-select) {
    width: 100%;
  }
}

@media (max-width: 960px) {
  .font-scale-overrides {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.background-drop-zone {
  width: 100%;
  min-height: 116px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 14px;
  border: 2px dashed var(--border-base);
  border-radius: 8px;
  color: var(--text-secondary);
  cursor: pointer;
  text-align: center;
  transition: border-color .2s, background-color .2s;

  &:hover,
  &:focus-visible,
  &.is-dragging {
    outline: none;
    border-color: var(--el-color-primary);
    background-color: var(--el-color-primary-light-9);
  }

  .drop-icon {
    font-size: 28px;
    color: var(--el-color-primary);
  }

  strong {
    color: var(--text-primary);
  }

  small {
    width: 100%;
    margin-top: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.history-section {
  margin-top: 20px;
  border-top: 1px solid var(--border-base);
  padding-top: 15px;

  .history-title {
    font-size: 14px;
    margin-bottom: 10px;
    color: var(--text-primary);
  }

  .history-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;

    .history-item {
      position: relative;
      width: 100%;
      padding-bottom: 100%;
      border-radius: 6px;
      overflow: hidden;
      cursor: pointer;
      border: 2px solid transparent;
      transition: all 0.2s;
      background-color: var(--bg-tertiary);

      &.active {
        border-color: var(--el-color-primary);
      }

      &:hover .delete-btn {
        opacity: 1;
      }

      .history-thumb {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      .delete-btn {
        position: absolute;
        top: 2px;
        right: 2px;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: rgba(0, 0, 0, 0.6);
        color: white;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        opacity: 0;
        transition: opacity 0.2s;

        &:hover {
          background: rgba(255, 0, 0, 0.8);
        }
      }
    }
  }
}

.preview-container {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: center;

  .preview-label {
    font-weight: bold;
    display: flex;
    gap: 10px;
    align-items: center;
  }

  .preview-box {
    width: 300px;
    height: 400px;
    border-radius: 8px;
    overflow: hidden;
  }
}

.price-check-preview-card {
  width: 100%;
}

.price-check-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;

  > div {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 4px;
  }

  small {
    color: var(--text-secondary);
    font-weight: 400;
  }
}

.price-check-preview-shell {
  width: 100%;
  overflow: hidden;
  border-radius: var(--overlay-radius-md);
}
</style>
