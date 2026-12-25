<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeLegacyTab"
    class="puzzle-page"
    :tabs="PUZZLE_TABS"
    help-page-id="puzzle"
    @tab-change="handleLegacyTabChange"
  >
    <template #tabs-extra>
      <el-button-group v-if="activeLegacyTab === 's30-chart'" size="small" aria-label="海图快速定位">
        <el-button @click="page.setScrollTop()">区域</el-button>
        <el-button @click="inventory.$el.scrollIntoView()">碎片仓库</el-button>
        <el-button @click="solution.$el.scrollIntoView()">方案</el-button>
      </el-button-group>
      <el-tag v-else size="small" effect="plain">S30 过期赛季归档</el-tag>
    </template>

    <template v-if="activeLegacyTab === 's30-chart'">
      <PuzzleRegionPanel :type-options="typeOptions" />

      <el-row class="workspace app-grid" :gutter="16">
        <el-col :xs="24" :lg="12">
          <PuzzleInventoryCard
            ref="inventory"
            :type-options="typeOptions"
            :solution-feedback="solutionFeedback"
            @open-guided-calibration="guidedCalibrationVisible = true"
            @open-calibration-dialog="calibrationDialogVisible = true"
          />
        </el-col>
        <el-col :xs="24" :lg="12">
          <PuzzleSolutionCard
            ref="solution"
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
    </template>
    <ChartRollingTab v-else-if="activeLegacyTab === 's30-chart-rolling'" />
    <AllflameReceiverTab v-else />
  </PrimaryPageShell>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
const ChartRollingTab = defineAsyncComponent(() => import('./ChartRollingTab.vue'))
const AllflameReceiverTab = defineAsyncComponent(() => import('./AllflameReceiverTab.vue'))
import PuzzleRegionPanel from './components/PuzzleRegionPanel.vue'
import PuzzleInventoryCard from './components/PuzzleInventoryCard.vue'
import PuzzleSolutionCard from './components/PuzzleSolutionCard.vue'
import PuzzleDialogs from './components/PuzzleDialogs.vue'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import { usePuzzleStore } from '../../stores/puzzle.js'

const store = usePuzzleStore()
const PUZZLE_TABS = [
  { name: 's30-chart', label: 'S30 海图' },
  { name: 's30-chart-rolling', label: 'S30 海图制作' },
  { name: 's30-allflame', label: 'S30 永火接收舱' }
]
const LEGACY_TAB_STORAGE_KEY = 'legacySeason.activeTab'
const LEGACY_TABS = ['s30-chart', 's30-chart-rolling', 's30-allflame']
const route = useRoute()
const activeLegacyTab = ref(readPersistentTab(LEGACY_TAB_STORAGE_KEY, LEGACY_TABS, 's30-chart'))
watch(() => route.query.tab, (requestedTab) => {
  const normalized = typeof requestedTab === 'string' ? requestedTab.trim() : ''
  if (LEGACY_TABS.includes(normalized) && normalized !== activeLegacyTab.value) {
    activeLegacyTab.value = writePersistentTab(LEGACY_TAB_STORAGE_KEY, normalized, LEGACY_TABS, 's30-chart')
  }
}, { immediate: true })
const guidedCalibrationVisible = ref(false)
const calibrationDialogVisible = ref(false)
const page = ref(null)
const inventory = ref(null)
const solution = ref(null)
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
  page.value?.setScrollTop()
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
.workspace { align-items: stretch; margin-top: 12px; }
.workspace :deep(.el-card__header), .workspace :deep(.el-card__body) { padding: 12px 14px; }
.workspace > .el-col { display: flex; }
.workspace > .el-col > :deep(.el-card) { width: 100%; flex: 1; }
</style>
