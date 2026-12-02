<template>
  <div class="puzzle-page primary-page primary-page__scroll primary-page__content">
    <div class="page-heading">
      <div>
        <h2>过期赛季 <el-tag size="small">S30 赛季玩法归档</el-tag></h2>
      </div>
    </div>

    <el-tabs v-model="activeLegacyTab" class="legacy-season-tabs" @tab-change="handleLegacyTabChange">
      <el-tab-pane label="S30 海图" name="s30-chart" lazy>
        <PuzzleRegionPanel :type-options="typeOptions" />

        <el-row class="workspace app-grid" :gutter="16">
          <el-col :xs="24" :lg="12">
            <PuzzleInventoryCard
              :type-options="typeOptions"
              :solution-feedback="solutionFeedback"
              @open-guided-calibration="guidedCalibrationVisible = true"
              @open-calibration-dialog="calibrationDialogVisible = true"
            />
          </el-col>
          <el-col :xs="24" :lg="12">
            <PuzzleSolutionCard
              :type-options="typeOptions"
              :solution-feedback="solutionFeedback"
              @edit-border-mod="handleEditBorderMod"
            />
          </el-col>
        </el-row>

        <PuzzleDialogs
          ref="dialogsRef"
          :type-options="typeOptions"
          v-model:guided-calibration-visible="guidedCalibrationVisible"
          v-model:calibration-dialog-visible="calibrationDialogVisible"
        />
      </el-tab-pane>
      <el-tab-pane label="S30 海图制作" name="s30-chart-rolling" lazy>
        <ChartRollingTab />
      </el-tab-pane>
      <el-tab-pane label="S30 永火接收舱" name="s30-allflame" lazy>
        <AllflameReceiverTab />
      </el-tab-pane>
    </el-tabs>

    <PageHelpDrawer :topics="helpTopics" />
  </div>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import { moduleHelpTopicsById } from '@/domains/help/helpContent.js'
const ChartRollingTab = defineAsyncComponent(() => import('./ChartRollingTab.vue'))
const AllflameReceiverTab = defineAsyncComponent(() => import('./AllflameReceiverTab.vue'))
import PuzzleRegionPanel from './components/PuzzleRegionPanel.vue'
import PuzzleInventoryCard from './components/PuzzleInventoryCard.vue'
import PuzzleSolutionCard from './components/PuzzleSolutionCard.vue'
import PuzzleDialogs from './components/PuzzleDialogs.vue'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import { usePuzzleStore } from '../../stores/puzzle.js'

const store = usePuzzleStore()
const helpTopics = moduleHelpTopicsById('puzzle')
const LEGACY_TAB_STORAGE_KEY = 'legacySeason.activeTab'
const LEGACY_TABS = ['s30-chart', 's30-chart-rolling', 's30-allflame']
const activeLegacyTab = ref(readPersistentTab(LEGACY_TAB_STORAGE_KEY, LEGACY_TABS, 's30-chart'))
const guidedCalibrationVisible = ref(false)
const calibrationDialogVisible = ref(false)
const dialogsRef = ref(null)

const { counts, result } = storeToRefs(store)

const typeOptions = Object.freeze([
  { value: 'endpoint', label: '单边' },
  { value: 'straight', label: '直线' },
  { value: 'corner', label: '拐角' },
  { value: 'tee', label: '三向' },
  { value: 'cross', label: '十字' }
])

const occupiedCount = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0))
const solutionFeedback = computed(() => {
  if (result.value.error === 'INSUFFICIENT_FRAGMENTS') {
    const missingCount = Math.max(0, 9 - occupiedCount.value)
    return {
      kind: 'insufficient',
      title: '碎片不足，无法填满海图九宫格',
      description: `当前识别到 ${occupiedCount.value} 块，还差 ${missingCount} 块。请补充碎片后重新识别，或点击仓库格修正识别结果。`
    }
  }
  if (result.value.error !== 'NO_SOLUTION') return null
  return {
    kind: 'combination',
    title: '现有碎片类型组合无法拼成完整九宫格',
    description: '碎片总数已经足够，但类型组合无法形成完整连通方案。请补充其他类型，或点击仓库格修正识别结果。'
  }
})

function handleLegacyTabChange(tab) {
  activeLegacyTab.value = writePersistentTab(LEGACY_TAB_STORAGE_KEY, tab, LEGACY_TABS, 's30-chart')
}

function handleEditBorderMod(exitId) {
  dialogsRef.value?.openBorderModDialog(exitId)
}

let removeExecutionListener = null
onMounted(() => {
  void store.loadConfiguration()
  removeExecutionListener = store.listenExecution(event => {
    if (event?.status === 'error') ElMessage.error(event.error?.message || event.reason || '海图自动放入失败')
    if (event?.status === 'completed') ElMessage.success('海图自动放入完成')
  })
  void store.refreshExecutionStatus()
})

onUnmounted(() => {
  removeExecutionListener?.()
  removeExecutionListener = null
})
</script>

<style scoped lang="less">
.puzzle-page {
  padding: 20px;
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
}
.page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-md);
}
.page-heading h2 { margin: 0; }
.legacy-season-tabs { margin-top: 10px; }
.workspace { align-items: stretch; }
.workspace > .el-col { display: flex; }
.workspace > .el-col > :deep(.el-card) { width: 100%; flex: 1; }

@media (max-width: 720px) {
  .page-heading { align-items: flex-start; flex-direction: column; }
}
</style>
