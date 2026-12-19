<template>
  <PrimaryPageShell class="craft-page" :help-topics="helpTopics" help-title="做装模拟帮助">
    <template #toolbar>
      <p class="heading-sub">
        {{ isInternational ? '国际服' : '国服' }} · {{ store.status?.league || '未知赛季' }} · {{ store.status?.patch || '未知版本' }}
        · {{ formatDate(store.status?.generatedAt) }}
        · {{ store.status?.counts?.bases || 0 }} 底材 / {{ store.status?.counts?.modifierEntries || 0 }} 词缀
      </p>
      <div class="header-actions">
        <el-tag v-if="versionUnconfirmed" type="warning" size="small">版本未确认</el-tag>
        <el-tag v-if="isInternational" type="info" size="small">内置离线快照（随版本更新）</el-tag>
        <template v-else>
          <el-button size="small" :loading="store.updating" @click="updateData">更新 POEDB 数据</el-button>
          <el-button v-if="store.updating" size="small" @click="store.cancelUpdate">取消</el-button>
        </template>
      </div>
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

    <!-- Three-Entry Starting Bar (Create Base + Variant + Ctrl+C Import) -->
    <CraftCreateBar
      ref="createBarRef"
      @created="onSessionReady"
      @open-import="importDialogVisible = true"
      @error="pageError = $event"
    />

    <!-- Main Workbench -->
    <template v-if="store.session">
      <el-row class="workbench app-grid" :gutter="16">
        <el-col tag="section" :xs="24" :lg="11" :xl="10" class="item-column">
          <CraftItemPreviewCard />
          <CraftItemEditorPanel />
          <CraftHistoryCard />
        </el-col>
        <el-col :xs="24" :lg="13" :xl="14">
          <CraftActionPanel ref="actionPanelRef" @error="pageError = $event" />
        </el-col>
      </el-row>

      <CraftCatalogPanel />
    </template>

    <!-- Empty Welcome State before first item -->
    <el-card v-else shadow="never" class="empty-workbench">
      <el-empty description="选择底材或从游戏粘贴装备开始制作" :image-size="72">
        <p class="empty-workbench-desc">
          支持新建普通 / 势力 / 破裂 / 追忆底材（含 0–30% 初始品质），或直接按 Ctrl+C 从流放之路导入现有装备后自由捏胚子、演练全流程做装。
        </p>
        <el-button type="primary" plain @click="importDialogVisible = true">从游戏 Ctrl+C 导入装备</el-button>
      </el-empty>
    </el-card>

    <CraftImportDialog v-model="importDialogVisible" @imported="onItemImported" />
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { CRAFTING_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { electronApi } from '@/api/electron.js'
import { currentServer } from '@/utils/serverContext.js'
import { useCraftingStore } from './craftingStore.js'
import CraftCreateBar from './components/CraftCreateBar.vue'
import CraftImportDialog from './components/CraftImportDialog.vue'
import CraftItemPreviewCard from './components/CraftItemPreviewCard.vue'
import CraftItemEditorPanel from './components/CraftItemEditorPanel.vue'
import CraftHistoryCard from './components/CraftHistoryCard.vue'
import CraftActionPanel from './components/CraftActionPanel.vue'
import CraftCatalogPanel from './components/CraftCatalogPanel.vue'
import { formatDate } from './components/craftLabels.js'

const store = useCraftingStore()
const isInternational = currentServer.id === 'international'
const helpTopics = [...moduleHelpTopicsById('crafting'), ...CRAFTING_TOPICS]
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
    await createBarRef.value?.loadBases?.()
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
})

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
.heading-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.page-alert {
  margin-top: 10px;
}
.workbench {
  margin-top: 16px;
  align-items: start;
}
.item-column {
  display: grid;
  gap: 12px;
}
.empty-workbench {
  margin-top: 16px;
}
.empty-workbench-desc {
  max-width: 600px;
  margin: 0 auto 14px;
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
