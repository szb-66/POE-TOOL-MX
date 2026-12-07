<template>
  <div>
    <el-card class="catalog-panel">
      <template #header>
        <div class="card-heading">
          <div class="heading-copy">
            <b>词缀池与权重速查表</b>
            <small>
              按来源 → Mod Family → 阶级与权重参考
              <template v-if="store.editMode"> · <em class="edit-hint">自由编辑模式已开启：点开词缀详情可直接添加到装备</em></template>
            </small>
          </div>
          <div class="catalog-controls">
            <el-select v-model="tagFilter" size="small" clearable placeholder="按标签筛选" class="tag-filter">
              <el-option v-for="tag in availableTagOptions" :key="tag.id" :label="tag.label" :value="tag.id" />
            </el-select>
            <el-input
              v-model="catalogQuery"
              size="small"
              clearable
              placeholder="搜索词缀名称、效果或互斥组"
              class="search-input"
              @input="debouncedCatalog"
            />
          </div>
        </div>
      </template>

      <el-collapse v-model="openGroups">
        <el-collapse-item v-for="group in filteredGroups" :key="group.id" :name="group.id">
          <template #title>
            <div class="source-title">
              <strong>{{ group.label }}</strong>
              <el-tag v-if="group.covered" size="small" type="success">{{ group.prefix.length + group.suffix.length }} 组</el-tag>
              <el-tag v-else size="small" type="info">{{ group.coverageMessage }}</el-tag>
            </div>
          </template>
          <el-tabs :model-value="catalogAffixTabs[group.id] || 'prefix'" @tab-change="setCatalogAffixTab(group.id, $event)">
            <el-tab-pane
              v-for="affixType in ['prefix', 'suffix']"
              :key="affixType"
              :name="affixType"
              :label="affixType === 'prefix' ? `前缀 (${group.prefix.length})` : `后缀 (${group.suffix.length})`"
            >
              <div v-if="group[affixType].length" class="family-list">
                <button
                  v-for="family in group[affixType]"
                  :key="family.id"
                  type="button"
                  class="family-row"
                  @click="openFamily(family)"
                >
                  <span class="family-name">
                    <strong>{{ family.displayName || family.name }}</strong>
                    <span class="tags"><i v-for="tag in family.displayTags" :key="tag.id">{{ tag.label }}</i></span>
                  </span>
                  <span class="family-metrics">
                    <em class="group-id-chip" :title="`互斥组：${family.groupId}`">{{ family.groupId }}</em>
                    <em>{{ family.availableCount }}/{{ family.subitemCount }} 阶</em>
                    <em>权重 {{ family.totalWeight }} · {{ formatProbability(family.probability) }}</em>
                  </span>
                </button>
              </div>
              <el-empty v-else :description="group.coverageMessage || '当前筛选无匹配词缀'" :image-size="40" />
            </el-tab-pane>
          </el-tabs>
        </el-collapse-item>
      </el-collapse>
    </el-card>

    <el-dialog
      v-model="detailVisible"
      :title="detailFamily ? `${catalogSourceLabel(detailFamily.sourceDomain)} · ${detailFamily.affixType === 'prefix' ? '前缀' : '后缀'} · ${detailFamily.displayName || detailFamily.name}` : '词缀详情'"
      width="min(1040px, 94vw)"
    >
      <div v-if="detailFamily" class="detail-meta-strip">
        <span>互斥组 (ModGroup)：<code>{{ detailFamily.groupId }}</code></span>
        <span>总权重：<b>{{ detailFamily.totalWeight }}</b>（占同侧池 {{ formatProbability(detailFamily.probability) }}）</span>
      </div>
      <el-table :data="detailFamily?.tiers || []" max-height="540" size="small">
        <el-table-column label="T级" width="66">
          <template #default="{ row }">T{{ row.tier ?? '?' }}</template>
        </el-table-column>
        <el-table-column label="名称" min-width="120">
          <template #default="{ row }"><b>{{ row.displayName || row.name || row.modifierDisplayName || row.modifierName }}</b></template>
        </el-table-column>
        <el-table-column prop="requiredLevel" label="出现等级" width="82" />
        <el-table-column label="具体效果" min-width="250">
          <template #default="{ row }">
            <span :class="{ unavailable: !row.available }">{{ row.displayText || row.text }}</span>
            <small v-if="!row.available" class="unavail-reason">{{ row.unavailableReason }}</small>
          </template>
        </el-table-column>
        <el-table-column label="标签" min-width="130">
          <template #default="{ row }">
            <span class="tags"><i v-for="tag in row.displayTags" :key="tag.id">{{ tag.label }}</i></span>
          </template>
        </el-table-column>
        <el-table-column label="权重 / 概率" width="140">
          <template #default="{ row }">{{ row.weight }} · {{ formatProbability(row.probability) }}</template>
        </el-table-column>
        <el-table-column v-if="store.editMode" label="捏胚子" width="110" fixed="right">
          <template #default="{ row }">
            <el-button
              size="small"
              type="primary"
              plain
              :disabled="store.applying"
              @click="addTierToItem(row, detailFamily)"
            >
              添加到装备
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { formatProbability } from '../displayFormat.js'
import { readPersistentTabMap, writePersistentTabMap } from '@/utils/tabPersistence'
import { catalogSourceLabel } from './craftLabels.js'

const store = useCraftingStore()
const catalogQuery = ref('')
const tagFilter = ref('')
const openGroups = ref(['base'])
const CATALOG_AFFIX_TAB_STORAGE_KEY = 'crafting.catalogAffixTabs'
const CATALOG_AFFIX_TABS = ['prefix', 'suffix']
const catalogAffixTabs = reactive({})
const detailVisible = ref(false)
const detailFamily = ref(null)
let catalogTimer = null

const availableTagOptions = computed(() => {
  const map = new Map()
  for (const group of store.catalog.groups ?? []) {
    for (const side of ['prefix', 'suffix']) {
      for (const fam of group[side] ?? []) {
        for (const tag of fam.displayTags ?? []) {
          if (tag?.id && !map.has(tag.id)) map.set(tag.id, tag)
        }
      }
    }
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
})

const filteredGroups = computed(() => {
  const selectedTag = tagFilter.value
  const groups = store.catalog.groups ?? []
  if (!selectedTag) return groups
  return groups.map((group) => ({
    ...group,
    prefix: (group.prefix ?? []).filter((f) => (f.displayTags ?? []).some((t) => t.id === selectedTag)),
    suffix: (group.suffix ?? []).filter((f) => (f.displayTags ?? []).some((t) => t.id === selectedTag))
  }))
})

function catalogGroupIds() {
  return (store.catalog.groups ?? []).map((group) => String(group.id))
}

function syncCatalogAffixTabs() {
  const ids = catalogGroupIds()
  const restored = readPersistentTabMap(CATALOG_AFFIX_TAB_STORAGE_KEY, ids, CATALOG_AFFIX_TABS, 'prefix')
  for (const id of Object.keys(catalogAffixTabs)) {
    if (!ids.includes(id)) delete catalogAffixTabs[id]
  }
  Object.assign(catalogAffixTabs, restored)
}

function setCatalogAffixTab(groupId, value) {
  catalogAffixTabs[String(groupId)] = String(value)
  Object.assign(catalogAffixTabs, writePersistentTabMap(
    CATALOG_AFFIX_TAB_STORAGE_KEY,
    catalogAffixTabs,
    catalogGroupIds(),
    CATALOG_AFFIX_TABS,
    'prefix'
  ))
}

watch(() => (store.catalog.groups ?? []).map((group) => group.id).join('|'), syncCatalogAffixTabs, { immediate: true })

onBeforeUnmount(() => {
  clearTimeout(catalogTimer)
})

function debouncedCatalog() {
  clearTimeout(catalogTimer)
  catalogTimer = setTimeout(() => {
    if (!store.session?.baseId) return
    void store.loadCatalog({
      baseId: store.session.baseId,
      itemLevel: store.session.itemLevel,
      query: catalogQuery.value
    })
  }, 220)
}

function openFamily(family) {
  detailFamily.value = family
  detailVisible.value = true
}

async function addTierToItem(row, family) {
  try {
    const source = family?.sourceDomain === 'base' ? 'natural' : (family?.sourceDomain || 'natural')
    await store.applyEdit({
      type: 'addAffix',
      modifierId: row.modifierId,
      tierId: row.id,
      ...(row.optionId ? { optionId: row.optionId } : {}),
      source
    })
  } catch (error) {
    ElMessage.error(error?.message || '无法添加该词缀到装备')
  }
}
</script>

<style scoped lang="less">
.catalog-panel {
  margin-top: 14px;
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 10px 14px; }
}
.card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.heading-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  small { color: var(--text-secondary); font-size: 12px; }
}
.edit-hint {
  font-style: normal;
  color: var(--brand-color);
  font-weight: 600;
}
.catalog-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  .tag-filter { width: 130px; }
  .search-input { width: 250px; }
}
.source-title {
  display: flex;
  align-items: center;
  width: 100%;
  justify-content: space-between;
  padding-right: 10px;
}
.family-list {
  display: grid;
  gap: 3px;
}
.family-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
  &:hover { background: var(--surface-hover); }
}
.family-name,
.family-metrics {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.family-metrics {
  justify-content: flex-end;
  flex-shrink: 0;
  em {
    padding: 2px 6px;
    border-radius: 3px;
    background: var(--el-fill-color);
    color: var(--text-secondary);
    font-size: 11px;
    font-style: normal;
    font-family: var(--font-numeric);
  }
}
.group-id-chip {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 3px;
  i { padding: 1px 5px; border-radius: 3px; background: #263f54; color: #c5e7ff; font-size: 10px; font-style: normal; }
}
.detail-meta-strip {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 7px 10px;
  border-radius: 5px;
  background: var(--el-fill-color-light);
  font-size: 12px;
  color: var(--text-secondary);
  code {
    padding: 1px 5px;
    border-radius: 3px;
    background: var(--el-fill-color);
    color: var(--text-primary);
    font-family: var(--font-numeric);
  }
  b { color: var(--brand-color); }
}
.unavailable {
  color: var(--text-secondary);
  text-decoration: line-through;
}
.unavail-reason {
  display: block;
  color: var(--el-color-danger);
  font-size: 11px;
}

@media (max-width: 650px) {
  .catalog-controls { width: 100%; .search-input { flex: 1; width: auto; } }
  .family-row { flex-direction: column; align-items: flex-start; }
  .family-metrics { justify-content: flex-start; }
}
</style>
