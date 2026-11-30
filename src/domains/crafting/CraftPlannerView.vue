<template>
  <div class="craft-page primary-page primary-page__scroll primary-page__content">
    <header class="page-heading">
      <div>
        <h2>POE1 装备制作模拟器</h2>
      </div>
      <div class="header-actions">
        <el-button size="small" :loading="store.updating" @click="updateData">更新 POEDB 数据</el-button>
        <el-button v-if="store.updating" size="small" @click="store.cancelUpdate">取消</el-button>
      </div>
    </header>

    <el-alert v-if="pageError" :title="pageError" type="error" show-icon closable @close="pageError = ''" />

    <section class="status-strip">
      <div>
        <strong>数据 {{ store.status?.league || '未知赛季' }} · {{ store.status?.patch || '未知版本' }}</strong>
        <span>
          {{ formatDate(store.status?.generatedAt) }}
          · {{ store.status?.counts?.bases || 0 }} 底材 / {{ store.status?.counts?.modifierEntries || 0 }} 词缀
        </span>
      </div>
      <el-tag v-if="versionUnconfirmed" type="warning">版本未确认</el-tag>
      <el-tag type="info">价格数据已停用</el-tag>
    </section>

    <el-progress v-if="store.updating && store.updateProgress" :percentage="updatePercent" />
    <el-alert
      v-if="store.updateError"
      :title="`数据更新失败：${store.updateError}，当前快照未被替换。`"
      type="error"
      :closable="false"
    />

    <el-card class="base-panel">
      <template #header><b>1. 选择底材</b></template>
      <div class="base-form">
        <el-form-item label="分类">
          <el-cascader
            v-model="baseCategoryPath"
            :options="baseCategoryOptions"
            clearable
            placeholder="全部分类"
            @change="categoryChanged"
          />
        </el-form-item>
        <el-form-item label="底材">
          <el-select
            v-model="form.baseId"
            filterable
            remote
            placeholder="输入中文名称"
            :remote-method="searchBaseByName"
            @change="selectBase"
          >
            <el-option
              v-for="base in store.bases"
              :key="base.id"
              :label="base.displayName || base.name"
              :value="base.id"
            >
              <span>{{ base.displayName || base.name }}</span>
              <small>{{ base.categoryPath.join(' / ') }}</small>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="物品等级">
          <el-input-number v-model="form.itemLevel" :min="1" :max="100" />
        </el-form-item>
        <el-form-item label="随机种子">
          <el-input-number v-model="form.seed" :min="1" :max="2147483647" />
        </el-form-item>
        <el-button type="primary" :disabled="!form.baseId" @click="createItem">创建装备</el-button>
      </div>
      <p v-if="selectedBase" class="base-summary">
        {{ selectedBase.categoryPath.join(' / ') }} / {{ selectedBase.displayName || selectedBase.name }} · 需求等级 {{ selectedBase.requiredLevel }}
      </p>
    </el-card>

    <template v-if="store.session">
      <el-row class="workbench app-grid" :gutter="16">
        <el-col tag="section" :xs="24" :lg="12" class="item-column">
          <CraftItemPreviewCard />
          <CraftHistoryCard />
        </el-col>
        <el-col :xs="24" :lg="12">
          <CraftActionPanel ref="actionPanelRef" @error="pageError = $event" />
        </el-col>
      </el-row>

      <CraftCatalogPanel ref="catalogPanelRef" />
    </template>

    <PageHelpDrawer :topics="helpTopics" title="做装模拟帮助" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import { CRAFTING_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { useCraftingStore } from './craftingStore.js'
import { electronApi } from '@/api/electron.js'
import CraftItemPreviewCard from './components/CraftItemPreviewCard.vue'
import CraftHistoryCard from './components/CraftHistoryCard.vue'
import CraftActionPanel from './components/CraftActionPanel.vue'
import CraftCatalogPanel from './components/CraftCatalogPanel.vue'
import { formatDate } from './components/craftLabels.js'

const store = useCraftingStore()
const helpTopics = [...moduleHelpTopicsById('crafting'), ...CRAFTING_TOPICS]
const pageError = ref('')
const selectedBase = ref(null)
const baseCategoryPath = ref([])
const baseQuery = reactive({ category: '', itemClass: '', query: '' })
const form = reactive({
  baseId: '',
  itemLevel: 86,
  seed: 20260722,
  variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
})
const actionPanelRef = ref(null)
const catalogPanelRef = ref(null)

const versionUnconfirmed = computed(() => (
  store.status?.stale || ['current', 'unknown'].includes(String(store.status?.patch || '').toLowerCase())
))
const updatePercent = computed(() => (
  store.updateProgress?.total ? Math.min(100, Math.round(store.updateProgress.completed / store.updateProgress.total * 100)) : 0
))
const categoryOptions = (items = []) => items.map((item) => ({
  value: item.itemClass || item.name,
  label: `${item.name} (${item.count})`,
  ...(item.children?.length ? { children: categoryOptions(item.children) } : {})
}))
const baseCategoryOptions = computed(() => categoryOptions(store.categories))

let initializationFeedbackToken = ''
let viewDisposed = false
let baseSearchTimer = null

onMounted(async () => {
  try {
    const feedback = await electronApi.loadingFeedback.begin('crafting.initialize')
    initializationFeedbackToken = feedback?.token || ''
    if (viewDisposed && initializationFeedbackToken) {
      return void electronApi.loadingFeedback.finish(initializationFeedbackToken)
    }
    await store.initialize()
    await loadBases()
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
  clearTimeout(baseSearchTimer)
  store.dispose()
})

async function loadBases() {
  await store.searchBases({ ...baseQuery, page: 1, pageSize: 100 })
}

async function categoryChanged(path = []) {
  clearTimeout(baseSearchTimer)
  baseQuery.category = String(path?.[0] || '')
  baseQuery.itemClass = String(path?.length > 1 ? path.at(-1) : '')
  form.baseId = ''
  selectedBase.value = null
  await loadBases()
}

function searchBaseByName(query) {
  baseQuery.query = String(query || '')
  clearTimeout(baseSearchTimer)
  baseSearchTimer = setTimeout(() => { void loadBases() }, 200)
}

function selectBase(id) {
  selectedBase.value = store.bases.find((entry) => entry.id === id) || null
  if (selectedBase.value && form.itemLevel < selectedBase.value.requiredLevel) {
    form.itemLevel = selectedBase.value.requiredLevel
  }
}

async function createItem() {
  try {
    await store.createSession({
      baseId: form.baseId,
      itemLevel: form.itemLevel,
      seed: form.seed,
      variant: form.variant
    })
    catalogPanelRef.value?.clearSelectedTargets?.()
    await actionPanelRef.value?.resetForSession?.({
      baseId: form.baseId,
      itemLevel: form.itemLevel,
      seed: form.seed
    })
    ElMessage.success('底材已创建，可以开始制作')
  } catch (error) {
    pageError.value = error?.message || '无法创建装备'
  }
}

async function updateData() {
  try {
    await store.updateData()
    await loadBases()
    ElMessage.success('POEDB 文字数据已更新')
  } catch (error) {
    // 失败文案已由 store.updateError 呈现在顶部告警，这里记录诊断日志便于排查
    console.warn('[CraftPlannerView] 更新 POEDB 文字数据失败:', error)
  }
}
</script>

<style scoped lang="less">
.craft-page { min-height: 100%; padding: 20px; color: var(--text-primary); }
.page-heading, .status-strip, .base-form { display: flex; align-items: center; }
.page-heading { justify-content: space-between; gap: 18px; margin-bottom: 14px; h2 { margin: 0 0 5px; } p { margin: 0; color: var(--text-secondary); } }
.status-strip { gap: 10px; padding: 10px 14px; margin-bottom: 14px; background: var(--el-fill-color-light); border-radius: 8px; > div:first-child { flex: 1; display: flex; flex-direction: column; } span { color: var(--text-secondary); font-size: 12px; } }
.base-panel { margin-top: 14px; }
.base-form { gap: 12px; flex-wrap: wrap; :deep(.el-form-item) { margin: 0; min-width: 180px; flex: 1; } :deep(.el-select), :deep(.el-cascader), :deep(.el-input-number) { width: 100%; } }
:deep(.el-select-dropdown__item small) { float: right; color: var(--text-secondary); }
.base-summary { margin: 12px 0 0; color: var(--text-secondary); }
.workbench { margin-top: 14px; align-items: start; }
.item-column { display: grid; gap: 14px; }

@media (max-width: 650px) {
  .craft-page { padding: 12px; }
  .page-heading { align-items: flex-start; flex-direction: column; }
}
</style>

<style scoped lang="less">
:global(html.app-light-theme .craft-page .selected-target-heading b),
:global(html.app-light-theme .craft-page .currency-card strong) { color: var(--brand-color); }
:global(html.app-light-theme .craft-page .selected-target-effect),
:global(html.app-light-theme .craft-page .guaranteed-effect),
:global(html.app-light-theme .craft-page .unveil-option p) { color: #51468B; }
:global(html.app-light-theme .craft-page .currency-card strong i),
:global(html.app-light-theme .craft-page .unveil-option strong),
:global(html.app-light-theme .craft-page .unveil-option strong span),
:global(html.app-light-theme .craft-page .unveil-option > em),
:global(html.app-light-theme .craft-page .currency-preview b),
:global(html.app-light-theme .craft-page .fossil-slots .filled) { color: #694681; }
</style>
