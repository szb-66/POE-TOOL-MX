<template>
  <div>
    <el-card class="catalog-panel">
      <template #header>
        <div class="card-heading">
          <div>
            <b>4. 词缀目录</b>
            <small>按流亡编年史：来源 → Mod Family → 具体阶级</small>
          </div>
          <el-input v-model="catalogQuery" clearable placeholder="搜索名称、效果" @input="debouncedCatalog" />
        </div>
      </template>

      <section class="selected-targets" aria-label="已选词缀目标">
        <header>
          <div>
            <strong>已选目标（{{ selectedTargets.length }}）</strong>
            <small>仅供手动制作对照，不执行自动路径或概率优化。</small>
          </div>
          <el-button size="small" :disabled="!selectedTargets.length" @click="clearSelectedTargets">清空全部</el-button>
        </header>
        <div v-if="selectedTargets.length" class="selected-target-list">
          <article v-for="target in selectedTargets" :key="target.key" class="selected-target-row">
            <button class="selected-target-main" type="button" @click="openSelectedTarget(target)">
              <span class="selected-target-heading">
                <b>{{ target.sourceLabel }} · {{ target.affixLabel }} · T{{ target.tier.tier }}</b>
                <strong>{{ target.tier.name || target.tier.modifierName }}</strong>
              </span>
              <span class="selected-target-effect">{{ target.tier.text }}</span>
              <span class="selected-target-meta">
                <span class="tags"><i v-for="tag in target.tier.displayTags" :key="tag.id">{{ tag.label }}</i></span>
                <em>单项权重 {{ target.tier.weight }}</em>
              </span>
            </button>
            <el-button size="small" type="danger" plain aria-label="移除已选目标" @click="removeSelectedTarget(target)">移除</el-button>
          </article>
        </div>
        <p v-else class="selected-target-empty">可勾选 Mod Family，或打开详情多选具体 T 级；已选项在搜索后仍会保留。</p>
      </section>

      <el-collapse>
        <el-collapse-item v-for="group in store.catalog.groups" :key="group.id" :name="group.id">
          <template #title>
            <div class="source-title">
              <strong>{{ group.label }}</strong>
              <el-tag v-if="group.covered" size="small" type="success">{{ group.prefix.length + group.suffix.length }} 组</el-tag>
              <el-tag v-else size="small" type="warning">{{ group.coverageMessage }}</el-tag>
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
                <div v-for="family in group[affixType]" :key="family.id" class="family-row">
                  <el-checkbox
                    :model-value="familyChecked(family)"
                    :indeterminate="familyIndeterminate(family)"
                    @change="toggleFamily(family, $event)"
                  />
                  <button class="family-main" @click="openFamily(family)">
                    <span class="family-name">
                      <strong>{{ family.name }}</strong>
                      <span class="tags"><i v-for="tag in family.displayTags" :key="tag.id">{{ tag.label }}</i></span>
                    </span>
                    <span class="family-metrics">
                      <em>{{ family.availableCount }}/{{ family.subitemCount }} 项</em>
                      <em>总权重 {{ family.totalWeight }} · {{ formatProbability(family.probability) }}</em>
                    </span>
                  </button>
                </div>
              </div>
              <el-empty v-else :description="group.coverageMessage || '没有此类词缀'" :image-size="42" />
            </el-tab-pane>
          </el-tabs>
        </el-collapse-item>
      </el-collapse>
    </el-card>

    <el-dialog
      v-model="detailVisible"
      :title="detailFamily ? `${catalogSourceLabel(detailFamily.sourceDomain)} · ${detailFamily.affixType === 'prefix' ? '前缀' : '后缀'} · ${detailFamily.name}` : '词缀详情'"
      width="min(1000px, 92vw)"
    >
      <el-table :data="detailFamily?.tiers || []" max-height="560">
        <el-table-column width="48">
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedTierKeys.has(tierSelectionKey(row))"
              :disabled="!row.available"
              @change="toggleTier(row, $event, detailFamily)"
            />
          </template>
        </el-table-column>
        <el-table-column label="T级" width="72">
          <template #default="{ row }">T{{ row.tier }}</template>
        </el-table-column>
        <el-table-column label="名称" min-width="130">
          <template #default="{ row }"><b>{{ row.name || row.modifierName }}</b></template>
        </el-table-column>
        <el-table-column prop="requiredLevel" label="出现等级" width="92" />
        <el-table-column label="具体效果" min-width="250">
          <template #default="{ row }">
            <span :class="{ unavailable: !row.available }">{{ row.text }}</span>
            <small v-if="!row.available">{{ row.unavailableReason }}</small>
          </template>
        </el-table-column>
        <el-table-column label="标签" min-width="150">
          <template #default="{ row }">
            <span class="tags"><i v-for="tag in row.displayTags" :key="tag.id">{{ tag.label }}</i></span>
          </template>
        </el-table-column>
        <el-table-column label="单项权重" width="150">
          <template #default="{ row }">{{ row.weight }} · {{ formatProbability(row.probability) }}</template>
        </el-table-column>
      </el-table>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { familySelectionState, selectableFamilyTiers, tierSelectionKey, toggleFamilySelection, toggleTierSelection } from '../modSelection.js'
import { formatProbability } from '../displayFormat.js'
import { readPersistentTabMap, writePersistentTabMap } from '@/utils/tabPersistence'
import { catalogSourceLabel } from './craftLabels.js'

const store = useCraftingStore()
const catalogQuery = ref('')
const CATALOG_AFFIX_TAB_STORAGE_KEY = 'crafting.catalogAffixTabs'
const CATALOG_AFFIX_TABS = ['prefix', 'suffix']
const catalogAffixTabs = reactive({})
const detailVisible = ref(false)
const detailFamily = ref(null)
const selectedTierKeys = ref(new Set())
const selectedTierSnapshots = ref(new Map())
let catalogTimer = null

const selectedTargets = computed(() => [...selectedTierSnapshots.value.values()])

function catalogGroupIds() {
  return store.catalog.groups.map(group => String(group.id))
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

watch(() => store.catalog.groups.map(group => group.id).join('|'), syncCatalogAffixTabs, { immediate: true })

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
  }, 250)
}

function openFamily(family) {
  detailFamily.value = family
  detailVisible.value = true
}

function familyChecked(family) {
  return familySelectionState(selectedTierKeys.value, family).checked
}

function familyIndeterminate(family) {
  return familySelectionState(selectedTierKeys.value, family).indeterminate
}

function selectedTargetSnapshot(tier, family) {
  return {
    key: tierSelectionKey(tier),
    tier,
    family,
    sourceLabel: catalogSourceLabel(family.sourceDomain),
    affixLabel: family.affixType === 'prefix' ? '前缀' : '后缀'
  }
}

function toggleFamily(family, checked) {
  selectedTierKeys.value = toggleFamilySelection(selectedTierKeys.value, family, checked)
  const snapshots = new Map(selectedTierSnapshots.value)
  selectableFamilyTiers(family).forEach((tier) => {
    if (checked) snapshots.set(tierSelectionKey(tier), selectedTargetSnapshot(tier, family))
    else snapshots.delete(tierSelectionKey(tier))
  })
  selectedTierSnapshots.value = snapshots
}

function toggleTier(tier, checked, family = detailFamily.value) {
  selectedTierKeys.value = toggleTierSelection(selectedTierKeys.value, tier, checked)
  const snapshots = new Map(selectedTierSnapshots.value)
  if (checked && tier.available && family) snapshots.set(tierSelectionKey(tier), selectedTargetSnapshot(tier, family))
  else snapshots.delete(tierSelectionKey(tier))
  selectedTierSnapshots.value = snapshots
}

function removeSelectedTarget(target) {
  toggleTier(target.tier, false, target.family)
}

function clearSelectedTargets() {
  selectedTierKeys.value = new Set()
  selectedTierSnapshots.value = new Map()
}

function openSelectedTarget(target) {
  openFamily(target.family)
}

defineExpose({ clearSelectedTargets })
</script>

<style scoped lang="less">
.catalog-panel { margin-top: 14px; }
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; > div:first-child { display: flex; flex-direction: column; } .el-input { width: 280px; } }
.selected-targets { margin-bottom: 14px; overflow: hidden; border: 1px solid var(--el-border-color); border-radius: 7px; background: var(--el-fill-color-extra-light); > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--el-border-color-lighter); > div { display: flex; flex-direction: column; gap: 2px; } small { color: var(--text-secondary); } } }
.selected-target-list { display: grid; max-height: 360px; overflow: auto; }
.selected-target-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 9px 12px; border-bottom: 1px solid var(--el-border-color-lighter); &:last-child { border-bottom: 0; } }
.selected-target-main { display: grid; min-width: 0; gap: 4px; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.selected-target-heading, .selected-target-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.selected-target-heading b { color: #c69b53; font-size: 11px; }
.selected-target-effect { color: #8c8cff; white-space: pre-line; }
.selected-target-meta { justify-content: space-between; em { color: var(--text-secondary); font-size: 11px; font-style: normal; } }
.selected-target-empty { margin: 0; padding: 14px 12px; color: var(--text-secondary); font-size: 12px; }
.source-title { display: flex; align-items: center; width: 100%; justify-content: space-between; padding-right: 10px; }
.family-list { display: grid; gap: 5px; }
.family-row { display: grid; grid-template-columns: 28px 1fr; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--el-border-color-lighter); }
.family-main { display: flex; justify-content: space-between; gap: 12px; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.family-name, .family-metrics { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.family-metrics { justify-content: flex-end; flex-shrink: 0; em { padding: 2px 6px; border-radius: 3px; background: var(--el-fill-color); color: var(--text-secondary); font-size: 12px; font-style: normal; } }
.tags { display: inline-flex; flex-wrap: wrap; gap: 3px; i { padding: 1px 5px; border-radius: 3px; background: #28445b; color: #c5e7ff; font-size: 11px; font-style: normal; } }
.unavailable { color: var(--text-secondary); text-decoration: line-through; & + small { display: block; color: var(--el-color-danger); } }

@media (max-width: 650px) {
  .card-heading { align-items: flex-start; flex-direction: column; }
  .family-main { flex-direction: column; }
  .family-metrics { justify-content: flex-start; }
}
</style>
