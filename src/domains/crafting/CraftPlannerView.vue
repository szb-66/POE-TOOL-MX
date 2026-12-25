<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activePageMode"
    class="craft-page"
    :class="{ 'craft-page--optimizer': activePageMode === 'optimizer' }"
    :tabs="PAGE_TABS"
    :help-topics="helpTopics"
    help-title="做装模拟帮助"
    @tab-change="handlePageModeChange"
  >
    <template #toolbar>
      <template v-if="activePageMode === 'simulator'">
        <el-tooltip placement="bottom-start" :content="snapshotDetails">
          <span class="heading-sub" tabindex="0">
            {{ contextLabel }}
          </span>
        </el-tooltip>
        <div class="header-actions">
          <template v-if="store.session">
            <el-button size="small" @click="openCreateBar">底材</el-button>
            <el-button size="small" type="primary" plain @click="actions.$el.scrollIntoView()">制作操作</el-button>
          </template>
          <el-tag v-if="versionUnconfirmed" type="warning" size="small">版本未确认</el-tag>
          <el-tag v-if="isInternational" type="info" size="small">内置离线快照</el-tag>
          <template v-else>
            <el-button size="small" :loading="store.updating" @click="updateData">更新 POEDB 数据</el-button>
            <el-button v-if="store.updating" size="small" @click="store.cancelUpdate">取消</el-button>
          </template>
        </div>
      </template>
    </template>

    <el-alert v-if="pageError" :title="pageError" type="error" show-icon closable class="page-alert" @close="pageError = ''" />
    <el-progress v-if="store.updating && store.updateProgress" :percentage="updatePercent" class="page-alert" />
    <el-alert
      v-if="store.updateError"
      :title="`数据更新失败：${store.updateError}，当前快照未被替换。`"
      type="error"
      :closable="false"
      class="page-alert"
    />

    <!-- Tab 1: Manual Simulator Workbench (Zero mutation or side-effect coupling with Optimizer) -->
    <div v-show="activePageMode === 'simulator'" class="simulator-pane">
      <CraftCreateBar
        ref="createBarRef"
        @created="onSessionReady"
        @open-import="importDialogVisible = true"
        @error="pageError = $event"
      />

      <template v-if="store.session">
        <el-row class="workbench app-grid" :gutter="16">
          <el-col tag="section" :xs="24" :lg="11" :xl="10" class="item-column">
            <CraftItemPreviewCard />
            <CraftItemEditorPanel />
            <CraftHistoryCard />
          </el-col>
          <el-col ref="actions" :xs="24" :lg="13" :xl="14">
            <CraftActionPanel ref="actionPanelRef" @error="pageError = $event" />
          </el-col>
        </el-row>

        <CraftCatalogPanel />
      </template>

      <p v-else class="workbench-hint">
        搜索底材并设置等级、品质与变体，或在游戏中按 Ctrl+C 复制装备后导入。
      </p>

      <CraftImportDialog v-model="importDialogVisible" @imported="onItemImported" />
    </div>

    <!-- Tab 2: Dedicated Read-Only Optimal Crafting Path & Instant-Buyout Comparison Panel -->
    <div v-if="optimizerActivated" v-show="activePageMode === 'optimizer'" class="optimizer-pane">
      <CraftOptimizerPanel
        ref="optimizerPanelRef"
        :context-label="contextLabel"
        :snapshot-details="snapshotDetails"
        :version-unconfirmed="versionUnconfirmed"
        :show-data-update="!isInternational"
        :updating-data="store.updating"
        @update-data="updateData"
        @cancel-update="store.cancelUpdate"
      />
    </div>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { CRAFTING_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { electronApi } from '@/api/electron.js'
import { currentServer } from '@/utils/serverContext.js'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence.js'
import { useCraftingStore } from './craftingStore.js'
import { useCraftOptimizerStore } from './craftOptimizerStore.js'
import CraftCreateBar from './components/CraftCreateBar.vue'
import CraftImportDialog from './components/CraftImportDialog.vue'
import CraftItemPreviewCard from './components/CraftItemPreviewCard.vue'
import CraftItemEditorPanel from './components/CraftItemEditorPanel.vue'
import CraftHistoryCard from './components/CraftHistoryCard.vue'
import CraftActionPanel from './components/CraftActionPanel.vue'
import CraftCatalogPanel from './components/CraftCatalogPanel.vue'
import CraftOptimizerPanel from './components/CraftOptimizerPanel.vue'
import { formatDate } from './components/craftLabels.js'

const PAGE_MODE_STORAGE_KEY = 'crafting.activePageMode'
const PAGE_MODE_VALUES = ['simulator', 'optimizer']
const PAGE_TABS = [
  { name: 'simulator', label: '手动模拟' },
  { name: 'optimizer', label: '最优路径试算' }
]

const store = useCraftingStore()
const optimizerStore = useCraftOptimizerStore()
const isInternational = currentServer.id === 'international'
const helpTopics = [...moduleHelpTopicsById('crafting'), ...CRAFTING_TOPICS]

const activePageMode = ref(readPersistentTab(PAGE_MODE_STORAGE_KEY, PAGE_MODE_VALUES, 'simulator'))
const optimizerActivated = ref(activePageMode.value === 'optimizer')

const page = ref(null)
const actions = ref(null)
const optimizerPanelRef = ref(null)
const contextLabel = computed(() => {
  const parts = [
    isInternational ? '国际服' : '国服',
    store.status?.league || optimizerStore.priceSnapshot?.league || '做装模拟'
  ]
  if (store.status?.patch) parts.push(store.status.patch)
  return parts.join(' · ')
})
const snapshotDetails = computed(() => {
  const { generatedAt, counts } = store.status || {}
  return [formatDate(generatedAt), counts && `${counts.bases} 底材 / ${counts.modifierEntries} 词缀`,
    isInternational && '内置离线快照 · 随版本更新'].filter(Boolean).join(' · ')
})
const pageError = ref('')
const importDialogVisible = ref(false)
const createBarRef = ref(null)
const actionPanelRef = ref(null)

const versionUnconfirmed = computed(() => (
  store.status?.stale || ['current', 'unknown'].includes(String(store.status?.patch || '').toLowerCase())
))
const updatePercent = computed(() => (
  store.updateProgress?.total
    ? Math.min(100, Math.round((store.updateProgress.completed / store.updateProgress.total) * 100))
    : 0
))

watch(activePageMode, (mode) => {
  writePersistentTab(PAGE_MODE_STORAGE_KEY, mode, PAGE_MODE_VALUES, 'simulator')
  if (mode === 'optimizer') {
    optimizerActivated.value = true
  }
})

function handlePageModeChange(mode) {
  activePageMode.value = writePersistentTab(PAGE_MODE_STORAGE_KEY, mode, PAGE_MODE_VALUES, 'simulator')
  if (activePageMode.value === 'optimizer') {
    optimizerActivated.value = true
  }
  page.value?.setScrollTop?.(0)
}

let initializationFeedbackToken = ''
let viewDisposed = false

onMounted(async () => {
  try {
    const feedback = await electronApi.loadingFeedback.begin('crafting.initialize')
    initializationFeedbackToken = feedback?.token || ''
    if (viewDisposed && initializationFeedbackToken) {
      return void electronApi.loadingFeedback.finish(initializationFeedbackToken)
    }
    await store.initialize()
    if (activePageMode.value === 'simulator') {
      await createBarRef.value?.loadBases?.()
    } else {
      void createBarRef.value?.loadBases?.()
    }
  } catch (error) {
    pageError.value = error?.message || '模拟数据初始化失败'
  } finally {
    if (initializationFeedbackToken) void electronApi.loadingFeedback.finish(initializationFeedbackToken)
    initializationFeedbackToken = ''
  }
})

onBeforeUnmount(() => {
  viewDisposed = true
  if (initializationFeedbackToken) void electronApi.loadingFeedback.finish(initializationFeedbackToken)
  store.dispose()
  optimizerStore.dispose()
})

function openCreateBar() {
  createBarRef.value?.setCollapsed(false)
  page.value?.setScrollTop()
}

async function onSessionReady(view) {
  pageError.value = ''
  await actionPanelRef.value?.resetForSession?.({
    baseId: view?.baseId,
    itemLevel: view?.itemLevel
  })
}

async function onItemImported({ view }) {
  pageError.value = ''
  createBarRef.value?.setCollapsed?.(true)
  await actionPanelRef.value?.resetForSession?.({
    baseId: view?.baseId,
    itemLevel: view?.itemLevel
  })
}

async function updateData() {
  try {
    await store.updateData()
    await createBarRef.value?.loadBases?.()
    if (optimizerActivated.value) {
      await optimizerStore.searchBases({ page: 1, pageSize: 80 })
    }
    ElMessage.success('POEDB 数据已更新')
  } catch (error) {
    console.warn('[CraftPlannerView] 更新 POEDB 数据失败:', error)
  }
}
</script>

<style scoped lang="less">
.craft-page {
  color: var(--text-primary);
}
.craft-page--optimizer :deep(.primary-page__toolbar) {
  display: none;
}
.heading-sub {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  cursor: help;
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.header-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.page-alert {
  margin-bottom: 12px;
}
.workbench {
  margin-top: 16px;
  align-items: start;
}
.item-column {
  display: grid;
  gap: 12px;
}
.workbench-hint {
  margin: 12px 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}
</style>

<style lang="less">
/* Light theme contrast enhancements for crafting accents */
html.app-light-theme .craft-page {
  .mod-highlight { color: #3c4db5; }
  .foresee-hint,
  .foresee-pill { color: #6a3fa8; }
  .unveil-option strong,
  .unveil-option > em { color: #5b3b8c; }
  .unveil-option p { color: #3c4db5; }
  .fossil-slots .filled { color: #5c4296; border-color: #7c62b5; }
  .tags i { background: #e3ecf5; color: #244a6b; }
  .split-picker-head b { color: #5a3e91; }
  .mirror-banner-text b { color: #1c628a; }
}
html.app-light-theme .craft-game-tooltip-popper {
  .gt-hinekora-head b { color: #6a3fa8; }
  .gt-prev-affixes ul { color: #3c4db5; }
}
</style>
