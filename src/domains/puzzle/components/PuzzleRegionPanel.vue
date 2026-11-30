<template>
  <div>
    <div v-if="error" class="status-alert status-alert--action">
      <el-alert :title="error.message" type="error" show-icon :closable="false" />
      <el-button v-if="puzzleCorrectionIssue" type="warning" plain @click="openPuzzleCorrection">
        重新配置
      </el-button>
    </div>
    <el-alert
      v-else-if="!regionMetadata"
      title="首次使用请先框选完整的 6×10 碎片仓库。"
      description="标定两个仓库页签后，点击识别按钮会自动切换并读取两页。"
      type="info"
      show-icon
      :closable="false"
      class="status-alert"
    />

    <el-row class="configuration-grid app-grid" :gutter="16">
      <el-col v-for="config in regionConfigs" :key="config.type" :xs="24" :md="12" class="configuration-column">
        <article class="configuration-card" :class="{ ready: config.state?.valid }">
          <div class="configuration-heading">
            <strong>{{ config.label }}</strong>
            <div class="configuration-actions">
              <el-tag :type="config.state?.valid ? 'success' : config.metadata ? 'danger' : 'warning'" size="small">
                {{ config.state?.valid ? '有效' : config.metadata ? '已失效' : '未配置' }}
              </el-tag>
              <el-button size="small" :disabled="executing || analyzing || probingBorder" @click="pickRegion(config.type)">
                {{ config.pickLabel }}
              </el-button>
              <el-button
                size="small"
                :disabled="executing || analyzing || probingBorder || !config.metadata"
                :title="clearRegionTitle(config)"
                @click="clearRegion(config.type)"
              >清空已选</el-button>
              <el-button text size="small" @click="toggleRegion(config.type)">
                {{ regionExpanded[config.type] ? '收起' : '展开' }}
              </el-button>
            </div>
          </div>
          <el-collapse-transition>
            <div v-show="regionExpanded[config.type]" class="configuration-body">
              <div class="preview-shell">
                <div
                  v-if="config.preview"
                  class="preview-stage"
                  :style="{ '--columns': config.columns, '--rows': config.rows, '--preview-aspect': config.aspect, '--preview-width': `${config.aspect * 220}px` }"
                >
                  <img :src="config.preview" :alt="`${config.label}截图预览`">
                  <i class="preview-grid" />
                </div>
                <el-empty
                  v-else
                  :description="config.metadata ? '预览不可用，请重新框选' : '等待截图'"
                  :image-size="72"
                  class="preview-empty"
                />
              </div>
              <small v-if="config.type === 'inventory' && regionMetadata">
                {{ config.text }} · 网格对齐：{{ gridAlignmentLabel }}<template v-if="gridAlignmentWarning">，建议重新框选</template> · {{ config.state?.message }}
              </small>
              <small v-else>{{ config.text }} · {{ config.state?.message }}</small>
              <div v-if="config.type === 'inventory'" class="tab-point-settings">
                <span v-for="page in [1, 2]" :key="page">
                  第 {{ page }} 页页签：{{ tabPointText(page) }}
                  <el-button size="small" :disabled="executing || analyzing || probingBorder || !regionMetadata" @click="pickTabPoint(page)">取点</el-button>
                </span>
              </div>
            </div>
          </el-collapse-transition>
        </article>
      </el-col>
    </el-row>

    <div v-if="regionMetadata" class="region-line">
      <span>{{ emergencyStopShortcut }} 可全局紧急停止</span>
    </div>

    <el-alert
      v-if="executing || ['completed', 'stopped', 'error'].includes(execution.status)"
      :type="execution.status === 'completed' ? 'success' : execution.status === 'error' ? 'error' : 'info'"
      :closable="false"
      show-icon
      class="status-alert"
      :title="executionText"
    />

    <div class="count-strip">
      <div v-for="option in typeOptions" :key="option.value" class="count-card">
        <PuzzleGlyph :type="option.value" />
        <span>{{ option.label }}</span>
        <strong>{{ counts[option.value] }}</strong>
      </div>
      <div class="count-card total" :class="{ insufficient: result.error === 'INSUFFICIENT_FRAGMENTS' }">
        <span>可用总数</span>
        <strong>{{ occupiedCount }}</strong>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage, ElMessageBox } from 'element-plus'
import PuzzleGlyph from '../PuzzleGlyph.vue'
import { usePuzzleStore } from '../../../stores/puzzle.js'
import { useSettingsStore } from '../../settings/settingsStore.js'
import { collectPuzzleConfigurationIssues, CONFIGURATION_ACTIONS, CONFIGURATION_MODULES } from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'

defineProps({
  typeOptions: { type: Array, required: true }
})

const store = usePuzzleStore()
const settingsStore = useSettingsStore()

const {
  regionMetadata,
  inventoryRegionMetadata,
  atlasRegionMetadata,
  inventoryTabPoints,
  gridConfidence,
  previews,
  configurationStates,
  probingBorder,
  analyzing,
  error,
  result,
  counts,
  currentSourceSlots,
  execution,
  executing
} = storeToRefs(store)

const regionExpanded = reactive({
  inventory: !inventoryRegionMetadata.value,
  atlas: !atlasRegionMetadata.value
})

const occupiedCount = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0))
const emergencyStopShortcut = computed(() => settingsStore.globalShortcuts.end)
const gridAlignmentLabel = computed(() => gridConfidence.value == null ? '—' : gridConfidence.value >= 0.8 ? '高' : gridConfidence.value >= 0.5 ? '中' : '低')
const gridAlignmentWarning = computed(() => gridConfidence.value != null && gridConfidence.value < 0.5)

function metadataText(metadata) {
  const region = metadata?.selectedRegion
  if (!region) return '请贴近网格外边框进行截图'
  return `${region.left}, ${region.top} · ${region.right - region.left}×${region.bottom - region.top}px · DPI ${metadata.scaleFactor} · ${metadata.capturedAt ? new Date(metadata.capturedAt).toLocaleString() : '时间未知'}`
}

function previewAspect(metadata, columns, rows) {
  const region = metadata?.selectedRegion
  const width = Number(region?.right) - Number(region?.left)
  const height = Number(region?.bottom) - Number(region?.top)
  return width > 0 && height > 0 ? width / height : columns / rows
}

const regionConfigs = computed(() => [
  { type: 'inventory', label: '碎片仓库 6×10', pickLabel: '框选碎片仓库', columns: 6, rows: 10, metadata: inventoryRegionMetadata.value, state: configurationStates.value.inventory, preview: previews.value.inventory, aspect: previewAspect(inventoryRegionMetadata.value, 6, 10), text: metadataText(inventoryRegionMetadata.value) },
  { type: 'atlas', label: '海图区 3×3', pickLabel: '框选海图区', columns: 3, rows: 3, metadata: atlasRegionMetadata.value, state: configurationStates.value.atlas, preview: previews.value.atlas, aspect: previewAspect(atlasRegionMetadata.value, 3, 3), text: metadataText(atlasRegionMetadata.value) }
])

const executionText = computed(() => {
  if (execution.value.status === 'completed') return '海图自动放入和完整终检已完成'
  if (execution.value.status === 'stopped') return `海图自动放入已停止，已完成 ${execution.value.completed || 0}/9 格`
  if (execution.value.error?.code === 'ATLAS_NOT_EMPTY') return `${execution.value.reason}；未发送任何放置点击`
  if (execution.value.status === 'error') return `${execution.value.reason || '海图自动放入失败'}；已完成 ${execution.value.completed || 0}/9 格，可重新同步仓库后继续`
  return `海图自动放入进行中：${execution.value.completed || 0}/9 格${execution.value.currentIndex >= 0 ? `，当前第 ${execution.value.currentIndex + 1} 格` : ''}${execution.value.source?.page ? `，仓库第 ${execution.value.source.page} 页` : ''}`
})

const puzzleFailureAction = computed(() => error.value?.configurationActionId || (
  ['TARGET_MISMATCH', 'FINAL_VERIFICATION_FAILED'].includes(error.value?.code)
    ? CONFIGURATION_ACTIONS.autoPlace
    : CONFIGURATION_ACTIONS.analyze
))

const puzzleCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.puzzle,
  actionId: puzzleFailureAction.value,
  failureCode: error.value?.failureCode || error.value?.code,
  configurationIssueId: error.value?.configurationIssueId,
  message: error.value?.message
}))

function openPuzzleCorrection() {
  const actionId = puzzleFailureAction.value
  openConfigurationCorrectionGuide({
    moduleId: CONFIGURATION_MODULES.puzzle,
    actionId,
    title: '重新配置海图识别',
    failure: {
      failureCode: error.value?.failureCode || error.value?.code,
      configurationIssueId: error.value?.configurationIssueId,
      message: error.value?.message
    },
    collect: () => collectPuzzleConfigurationIssues({
      actionId,
      inventoryRegionMetadata: inventoryRegionMetadata.value,
      atlasRegionMetadata: atlasRegionMetadata.value,
      inventoryTabPoints: inventoryTabPoints.value,
      sourcePages: currentSourceSlots.value.map(slot => slot.page)
    })
  })
}

async function pickRegion(type) {
  try {
    const response = type === 'atlas' ? await store.pickAtlasRegion() : await store.pickInventoryRegion()
    if (response?.success) {
      regionExpanded[type] = false
      ElMessage.success(`${type === 'atlas' ? '海图区' : '碎片仓库'}已保存`)
    } else if (response?.error) ElMessage.error(response.error.message || String(response.error))
  } catch (caught) {
    ElMessage.error(caught?.message || '框选区域失败')
  }
}

async function clearRegion(type) {
  const label = type === 'atlas' ? '海图区' : '碎片仓库'
  try {
    await ElMessageBox.confirm(`确定清空已框选的${label}区域吗？`, '清空确认', {
      type: 'warning',
      confirmButtonText: '清空',
      cancelButtonText: '取消'
    })
  } catch {
    // 用户取消确认弹窗
    return
  }
  try {
    const response = await store.clearRegion(type)
    if (response?.success) {
      regionExpanded[type] = true
      ElMessage.success(`已清空${label}区域`)
    } else if (response?.error) ElMessage.error(response.error.message)
  } catch (caught) {
    ElMessage.error(caught?.message || '清空区域失败，请重试')
  }
}

function toggleRegion(type) {
  regionExpanded[type] = !regionExpanded[type]
}

function clearRegionTitle(config) {
  if (executing.value) return '自动放入进行中，暂不能清空'
  if (analyzing.value) return '识别进行中，暂不能清空'
  if (probingBorder.value) return '边缘词缀识别进行中，暂不能清空'
  if (!config.metadata) return '尚未框选区域'
  return '清空已选区域'
}

async function pickTabPoint(page) {
  try {
    const response = await store.pickInventoryTabPoint(page)
    if (response?.success) ElMessage.success(`第 ${page} 页页签坐标已保存`)
    else if (response?.error) ElMessage.error(response.error.message)
  } catch (caught) {
    ElMessage.error(caught?.message || '页签取点失败')
  }
}

function tabPointText(page) {
  const point = inventoryTabPoints.value?.[page]
  return point ? `${point.x}, ${point.y}` : '未标定'
}
</script>

<style scoped lang="less">
.status-alert { margin-top: var(--spacing-md); }
.status-alert--action { display: flex; align-items: center; gap: 10px; }
.status-alert--action :deep(.el-alert) { min-width: 0; flex: 1; }
.region-line { display: flex; align-items: center; justify-content: space-between; gap: var(--spacing-md); margin: 12px 0; font-size: 13px; color: var(--el-text-color-secondary); }
.region-line span { color: var(--el-color-primary); }
.configuration-grid { margin-top: 14px; }
.configuration-column { display: flex; }
.configuration-card { box-sizing: border-box; width: 100%; min-width: 0; padding: 12px; border: 1px solid var(--el-color-warning-light-5); border-radius: 9px; background: var(--el-bg-color); }
.configuration-card.ready { border-color: var(--el-color-success-light-5); }
.configuration-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.configuration-actions { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.configuration-actions > .el-button + .el-button { margin-left: 0; }
.configuration-body { padding-top: 8px; }
.configuration-card small { display: block; overflow: hidden; margin-top: 7px; color: var(--el-text-color-secondary); text-overflow: ellipsis; white-space: nowrap; }
.tab-point-settings { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 10px; }
.tab-point-settings span { display: inline-flex; align-items: center; gap: 6px; color: var(--el-text-color-secondary); font-size: 12px; }
.preview-shell { display: grid; min-height: 236px; padding: 8px; place-items: center; overflow: auto; box-sizing: border-box; border: 1px solid var(--el-border-color); border-radius: 6px; background: var(--surface-2, var(--bg-tertiary)); color: var(--el-text-color-secondary); }
.preview-stage { position: relative; width: min(100%, var(--preview-width)); aspect-ratio: var(--preview-aspect); }
.preview-stage img { display: block; width: 100%; height: 100%; object-fit: contain; }
.preview-empty { width: 100%; padding: 12px 0; :deep(.el-empty__description p) { margin: 0; font-size: 12px; } }
.preview-grid { position: absolute; inset: 0; pointer-events: none; background-image: linear-gradient(to right, rgba(34,211,238,.75) 1px, transparent 1px), linear-gradient(to bottom, rgba(34,211,238,.75) 1px, transparent 1px); background-size: calc(100% / var(--columns)) calc(100% / var(--rows)); }
.count-strip { display: grid; grid-template-columns: repeat(6, minmax(100px, 1fr)); gap: 16px; margin: 16px 0; }
.count-card { display: grid; grid-template-columns: 32px 1fr auto; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid var(--el-border-color-light); border-radius: 8px; background: var(--el-bg-color); color: var(--el-color-success); }
.count-card span { color: var(--el-text-color-regular); }
.count-card strong { color: var(--el-text-color-primary); font-size: 18px; }
.count-card.total { grid-template-columns: 1fr auto; }
.count-card.total.insufficient { border-color: var(--el-color-warning); background: var(--el-color-warning-light-9); box-shadow: inset 0 0 0 1px var(--el-color-warning-light-5); }
.count-card.total.insufficient span,
.count-card.total.insufficient strong { color: var(--el-color-warning-dark-2); }

@media (max-width: 1050px) {
  .count-strip { grid-template-columns: repeat(3, 1fr); }
}
@media (max-width: 720px) {
  .configuration-heading { align-items: flex-start; flex-direction: column; }
  .configuration-actions { justify-content: flex-start; }
}
</style>
