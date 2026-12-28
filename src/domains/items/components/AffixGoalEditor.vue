<template>
  <div class="affix-goal-editor">
    <section v-for="(group, groupIndex) in groups" :key="group.id" class="affix-group" :class="{ 'is-collapsed': isGroupCollapsed(group.id) }">
      <header class="group-header">
        <div class="group-title">
          <el-switch v-model="group.enabled" @change="commit" />
          <el-input v-model="group.name" maxlength="40" class="group-name" @change="commit" />
          <el-tooltip v-if="groupRequirement(group).hasEffectiveConditions" :content="groupRequirementTooltip(group)" placement="top">
            <el-tag class="group-item-level" size="small" :type="groupRequirement(group).hasUnknown ? 'warning' : 'info'">{{ groupRequirementLabel(group) }}</el-tag>
          </el-tooltip>
          <el-button size="small" :icon="CopyDocument" @click="duplicateGroup(groupIndex)">复制</el-button>
          <el-button size="small" type="danger" plain :icon="Delete" :disabled="groups.length === 1" @click="removeGroup(groupIndex)">删除</el-button>
        </div>
        <div class="group-actions">
          <el-button size="small" :icon="isGroupCollapsed(group.id) ? ArrowDown : ArrowUp" :aria-label="`${isGroupCollapsed(group.id) ? '展开' : '收起'}${group.name || '达标组合'}`" :aria-expanded="!isGroupCollapsed(group.id)" :aria-controls="`affix-group-${group.id}`" @click="toggleGroupCollapse(group.id)">{{ isGroupCollapsed(group.id) ? '展开' : '收起' }}</el-button>
        </div>
      </header>
      <div v-if="!isGroupCollapsed(group.id)" :id="`affix-group-${group.id}`" class="affix-group-body">
        <div v-if="groupMismatches(group).length" class="group-mismatch-bar" role="status">
          <div class="mismatch-copy">
            <span class="mismatch-dot" aria-hidden="true" />
            <span class="mismatch-text">{{ groupMismatchMessage(group) }}</span>
          </div>
          <el-button size="small" type="warning" plain @click="alignGroupMismatches(group)">
            {{ groupMismatchActionLabel(group) }}
          </el-button>
        </div>
        <div class="affix-columns">
        <div class="affix-column">
          <div class="column-header">
            <div class="column-title">
              <span>必选词缀</span>
              <el-tooltip content="本组合中的必选词缀必须全部出现" placement="top">
                <el-icon class="tip-icon"><QuestionFilled /></el-icon>
              </el-tooltip>
            </div>
          </div>
          <div class="column-body">
            <template v-if="group.requiredAffixes.length">
              <AffixConditionRow
                v-for="(condition, index) in group.requiredAffixes"
                :key="condition.id"
                :condition="condition"
                :tier-variants="variantsForCondition(condition)"
                :has-profile-mismatch="isConditionMismatched(group, condition)"
                placeholder="搜索或输入必选词缀"
                :fetch-suggestions="fetchSuggestionsForGroup(group)"
                @update:condition="updateCondition(group, 'requiredAffixes', index, $event)"
                @select="selectSuggestion(group, 'requiredAffixes', index, $event)"
                @select-variant="selectVariant(group, 'requiredAffixes', index, $event)"
                @change="commit"
                @remove="removeCondition(group, 'requiredAffixes', index)"
              />
            </template>
            <div v-else class="column-empty">
              {{ group.selectedAffixes.length ? '暂未添加必选词缀，仅按右侧挑选词缀判定' : '暂未添加必选词缀' }}
            </div>
          </div>
          <div class="column-footer">
            <el-button class="add-condition-btn" text :icon="Plus" @click="addCondition(group, 'requiredAffixes')">添加必选词缀</el-button>
          </div>
        </div>
        <div class="affix-column">
          <div class="column-header">
            <div class="column-title">
              <span>挑选词缀</span>
              <el-tooltip content="本组合满足其中指定数量即可" placement="top">
                <el-icon class="tip-icon"><QuestionFilled /></el-icon>
              </el-tooltip>
            </div>
            <div class="count-selector">
              <span class="count-label">包含数</span>
              <el-input-number v-model="group.selectedCount" class="count-input" :min="1" :max="Math.max(enabledAffixConditionCount(group.selectedAffixes), 1)" :disabled="!enabledAffixConditionCount(group.selectedAffixes)" controls-position="right" size="small" @change="commit" />
            </div>
          </div>
          <div class="column-body">
            <template v-if="group.selectedAffixes.length">
              <AffixConditionRow
                v-for="(condition, index) in group.selectedAffixes"
                :key="condition.id"
                :condition="condition"
                :tier-variants="variantsForCondition(condition)"
                :has-profile-mismatch="isConditionMismatched(group, condition)"
                placeholder="搜索或输入挑选词缀"
                :fetch-suggestions="fetchSuggestionsForGroup(group)"
                @update:condition="updateCondition(group, 'selectedAffixes', index, $event)"
                @select="selectSuggestion(group, 'selectedAffixes', index, $event)"
                @select-variant="selectVariant(group, 'selectedAffixes', index, $event)"
                @change="commit"
                @remove="removeCondition(group, 'selectedAffixes', index)"
              />
            </template>
            <div v-else class="column-empty">
              {{ group.requiredAffixes.length ? '暂未添加挑选词缀，仅按左侧必选词缀判定' : '暂未添加挑选词缀' }}
            </div>
          </div>
          <div class="column-footer">
            <el-button class="add-condition-btn" text :icon="Plus" @click="addCondition(group, 'selectedAffixes')">添加挑选词缀</el-button>
          </div>
        </div>
        </div>
      </div>
    </section>
    <el-button class="add-group" type="primary" plain :icon="Plus" @click="addGroup">新增达标组合</el-button>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, CopyDocument, Delete, Plus, QuestionFilled } from '@element-plus/icons-vue'
import { electronApi } from '../../../api/electron.js'
import AffixConditionRow from './AffixConditionRow.vue'
import {
  affixGroupItemLevelRequirement,
  applyAffixTierVariant,
  cloneAffixGroup,
  createAffixConfigId,
  createDefaultAffixGroup,
  detectAffixGroupProfileMismatches,
  enabledAffixConditionCount,
  inferAffixGroupPreferredProfiles,
  normalizeAffixCondition,
  normalizeAffixGroup
} from '../../../../shared/affixConfig.js'

const props = defineProps({
  modelValue: { type: Array, required: true }
})
const emit = defineEmits(['update:modelValue', 'change'])
const cloneGroups = value => (Array.isArray(value) && value.length ? value : [createDefaultAffixGroup(0)]).map((group, index) => normalizeAffixGroup(group, index))
const groups = ref(cloneGroups(props.modelValue))
const collapsedGroupIds = ref(new Set())
const variantsByConditionId = ref({})
let resolveSequence = 0
let suggestionSequence = 0
let isUnmounted = false
onBeforeUnmount(() => {
  isUnmounted = true
  resolveSequence += 1
  suggestionSequence += 1
})

async function resolveCatalogDisplay() {
  const catalogRefs = []
  groups.value.forEach((group, groupIndex) => {
    for (const key of ['requiredAffixes', 'selectedAffixes']) {
      (group[key] || []).forEach((condition, index) => {
        if (condition?.kind === 'catalog' && condition.effectPattern) {
          catalogRefs.push({ groupIndex, key, index, condition })
        }
      })
    }
  })
  if (!catalogRefs.length || typeof electronApi.crafting?.resolveCrossServerConditions !== 'function') {
    variantsByConditionId.value = {}
    return
  }
  const request = ++resolveSequence
  try {
    const result = await electronApi.crafting.resolveCrossServerConditions({
      affixConditions: catalogRefs.map(item => item.condition)
    })
    if (isUnmounted || request !== resolveSequence || !Array.isArray(result?.affixConditions)) return
    const nextVariants = {}
    let changed = false
    catalogRefs.forEach((refItem, idx) => {
      const resolved = result.affixConditions[idx]
      const current = groups.value[refItem.groupIndex]?.[refItem.key]?.[refItem.index]
      if (!resolved || current !== refItem.condition) return
      const normalizedNext = normalizeAffixCondition({ ...current, ...resolved }, current.id)
      if (Array.isArray(result.affixTierVariants?.[idx])) {
        nextVariants[normalizedNext.id] = result.affixTierVariants[idx]
      }
      if (JSON.stringify(normalizedNext) !== JSON.stringify(current)) {
        groups.value[refItem.groupIndex][refItem.key][refItem.index] = normalizedNext
        changed = true
      }
    })
    variantsByConditionId.value = nextVariants
    if (changed) commit()
  } catch {
    // Keep original conditions if resolution is unavailable
  }
}

watch(() => props.modelValue, value => {
  if (JSON.stringify(cloneGroups(value)) !== JSON.stringify(cloneGroups(groups.value))) {
    groups.value = cloneGroups(value)
    void resolveCatalogDisplay()
  }
}, { deep: true })
onMounted(() => { void resolveCatalogDisplay() })
function commit() {
  const normalized = cloneGroups(groups.value)
  groups.value.forEach((group, index) => { group.selectedCount = normalized[index].selectedCount })
  emit('update:modelValue', normalized)
  emit('change', normalized)
}
function groupRequirement(group) { return affixGroupItemLevelRequirement(group) }
function groupRequirementLabel(group) {
  const requirement = groupRequirement(group)
  if (requirement.level == null) return '最低物等：未知'
  return requirement.hasUnknown ? `最低物等：至少 ${requirement.level}（含未知项）` : `最低物等：${requirement.level}`
}
function groupRequirementTooltip(group) {
  return groupRequirement(group).hasUnknown
    ? '自定义关键词没有目录阶级数据，不参与物等计算和运行拦截'
    : '组合内全部目录词缀可出现所需物品等级的最高值'
}
function isGroupCollapsed(id) { return collapsedGroupIds.value.has(id) }
function toggleGroupCollapse(id) {
  const next = new Set(collapsedGroupIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsedGroupIds.value = next
}
function forgetGroupCollapse(id) {
  const next = new Set(collapsedGroupIds.value)
  next.delete(id)
  collapsedGroupIds.value = next
}
function blankCondition() { return { id: createAffixConfigId('condition'), enabled: true, kind: 'keyword', keyword: '', displayName: '', effectPattern: '', affixType: '', source: '', sourceLabel: '', profileId: '', applicableLabel: '', minTier: null, tiers: [] } }
function addCondition(group, key) { group[key].push(blankCondition()) }
function updateCondition(group, key, index, nextCondition) {
  if (!group?.[key] || index < 0 || index >= group[key].length) return
  group[key][index] = nextCondition
}
function removeCondition(group, key, index) { group[key].splice(index, 1); if (key === 'selectedAffixes') group.selectedCount = Math.max(1, Math.min(group.selectedCount, group.selectedAffixes.length || 1)); commit() }
function variantsForCondition(condition) {
  if (!condition?.id) return []
  return variantsByConditionId.value[condition.id] || []
}
function groupMismatches(group) {
  return detectAffixGroupProfileMismatches(group, variantsByConditionId.value)
}
function isConditionMismatched(group, condition) {
  if (!condition?.id) return false
  return groupMismatches(group).some((entry) => entry.conditionId === condition.id)
}
function groupMismatchMessage(group) {
  const mismatches = groupMismatches(group)
  if (!mismatches.length) return ''
  if (mismatches.length === 1) {
    const item = mismatches[0]
    return `「${item.condition.displayName || item.condition.keyword}」当前为${item.currentLabel}阶表（${item.currentTierCount}阶），与本组「${item.anchorLabel}」不一致`
  }
  return `本组有 ${mismatches.length} 条词缀的阶表范围与「${mismatches[0].anchorLabel}」不一致，可能导致 T 级与物等错配`
}
function groupMismatchActionLabel(group) {
  const mismatches = groupMismatches(group)
  if (mismatches.length === 1) {
    const item = mismatches[0]
    return `对齐为${item.targetLabel}（${item.targetTierCount}阶）`
  }
  return '一键对齐阶表'
}
function alignGroupMismatches(group) {
  const mismatches = groupMismatches(group)
  if (!mismatches.length) return
  const byId = new Map(mismatches.map((entry) => [entry.conditionId, entry.targetVariant]))
  for (const key of ['requiredAffixes', 'selectedAffixes']) {
    group[key] = (group[key] || []).map((condition) => {
      const target = byId.get(condition.id)
      return target ? applyAffixTierVariant(condition, target) : condition
    })
  }
  commit()
}
function selectVariant(group, key, index, variant) {
  if (!group?.[key] || index < 0 || index >= group[key].length || !variant) return
  group[key][index] = applyAffixTierVariant(group[key][index], variant)
  commit()
}
function selectSuggestion(group, key, index, suggestion) {
  const visiblePattern = suggestion.displayPattern || suggestion.effectPattern
  group[key][index] = normalizeAffixCondition({
    ...suggestion,
    enabled: group[key][index]?.enabled !== false,
    id: group[key][index]?.id || createAffixConfigId('condition'),
    kind: 'catalog',
    keyword: suggestion.displayName,
    effectPattern: visiblePattern,
    minTier: null
  })
  commit()
  void resolveCatalogDisplay()
}
function fetchSuggestionsForGroup(group) {
  return (query, callback) => fetchSuggestions(query, callback, group)
}
async function fetchSuggestions(query, callback, group = null) {
  const request = ++suggestionSequence
  const keyword = String(query || '').trim()
  if (!keyword) {
    if (!isUnmounted) callback([])
    return
  }
  try {
    const preferredProfileIds = group
      ? inferAffixGroupPreferredProfiles(group, variantsByConditionId.value)
      : []
    const result = await electronApi.crafting.searchAffixSuggestions({
      query: keyword,
      limit: 50,
      ...(preferredProfileIds.length ? { preferredProfileIds } : {})
    })
    if (isUnmounted || request !== suggestionSequence) return
    callback((result?.items ?? []).map(item => ({ ...item, value: item.displayName })))
  } catch {
    if (!isUnmounted && request === suggestionSequence) callback([])
  }
}
function addGroup() {
  groups.value.push(createDefaultAffixGroup(groups.value.length))
  commit()
}
function duplicateGroup(index) {
  groups.value.splice(index + 1, 0, cloneAffixGroup(groups.value[index], index + 1))
  commit()
}
function removeGroup(index) {
  if (groups.value.length <= 1) return
  const [removedGroup] = groups.value.splice(index, 1)
  forgetGroupCollapse(removedGroup?.id)
  commit()
}
</script>

<style scoped lang="less">
.affix-group { padding: 14px; margin-bottom: var(--spacing-md); border: 1px solid var(--border-lighter); border-radius: 8px; background: var(--bg-secondary); }
.group-header, .group-title, .group-actions, .column-header, .count-selector { display: flex; align-items: center; gap: var(--spacing-sm); }
.group-header { justify-content: space-between; gap: var(--spacing-md); padding-bottom: var(--spacing-sm); border-bottom: 1px solid var(--border-lighter); }
.is-collapsed .group-header { padding-bottom: 0; border-bottom: 0; }
.group-name { max-width: 280px; }
.group-name :deep(.el-input__inner) { font-weight: 600; }
.group-item-level { flex: none; }
.group-title :deep(.el-button + .el-button) { margin-left: 0; }
.affix-group-body { padding-top: var(--spacing-sm); }
.group-mismatch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 36%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
}
.mismatch-copy {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--text-primary);
  font-size: var(--font-size-xs);
  line-height: 1.45;
}
.mismatch-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-color-warning);
}
.mismatch-text {
  min-width: 0;
}
.affix-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.affix-column {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 10px 12px 12px;
  border: none;
  border-radius: 8px;
  background: var(--surface-1, var(--bg-primary));
}
.column-header {
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding-bottom: 8px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-lighter);
}
.column-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  font-weight: 600;
  line-height: 1.2;
}
.tip-icon {
  color: var(--text-secondary);
  font-size: 14px;
  cursor: help;
  transition: color 0.15s ease;

  &:hover {
    color: var(--text-regular);
  }
}
.column-header .count-selector {
  gap: 6px;
  margin-left: auto;
  color: var(--text-regular);
  font-size: var(--font-size-xs);
  font-weight: 400;
}
.count-label { white-space: nowrap; }
.count-input { width: 74px; }
.count-selector :deep(.count-input .el-input__wrapper) {
  padding-left: 8px;
  padding-right: 28px;
}
.column-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 44px;
}
.column-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 8px 12px;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  line-height: 1.5;
  text-align: center;
}
.column-footer {
  margin-top: 10px;
}
.affix-column .column-footer :deep(.add-condition-btn.el-button.is-text) {
  width: 100%;
  height: 30px;
  padding: 0 10px;
  justify-content: center;
  border-radius: 6px;
  background: color-mix(in srgb, var(--text-secondary) 7%, transparent);
  color: var(--text-regular);
  font-size: var(--font-size-xs);

  &:not(.is-disabled):hover {
    background: color-mix(in srgb, var(--brand-color) 11%, transparent);
    color: var(--brand-color);
  }

  &:not(.is-disabled):active {
    background: color-mix(in srgb, var(--brand-color) 16%, transparent);
    color: var(--brand-color);
  }
}
.add-group { width: 100%; }
:global(.affix-suggestion-popper.el-popper) { width: min(620px, calc(100vw - 32px)); }
:global(.affix-suggestion-popper .el-autocomplete-suggestion) { min-width: 0 !important; }
:global(.affix-suggestion-popper .el-autocomplete-suggestion__wrap),
:global(.affix-tier-popper .el-select-dropdown__wrap) {
  max-height: min(420px, var(--affix-list-height, 40vh)) !important;
  overflow-y: auto !important;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  box-sizing: border-box;
}
:global(.affix-suggestion-popper .el-scrollbar__bar.is-vertical), :global(.affix-tier-popper .el-scrollbar__bar.is-vertical) { opacity: 1; }
:global(.affix-suggestion-popper .el-autocomplete-suggestion li) { height: auto; min-height: 58px; padding: 9px 14px; border-left: 3px solid transparent; line-height: 1.45; white-space: normal; transition: background-color var(--el-transition-duration-fast), border-color var(--el-transition-duration-fast); }
:global(.affix-suggestion-popper .el-autocomplete-suggestion li:hover), :global(.affix-suggestion-popper .el-autocomplete-suggestion li.highlighted), :global(.affix-tier-popper .el-select-dropdown__item:hover), :global(.affix-tier-popper .el-select-dropdown__item.is-hovering) { border-left-color: var(--el-color-primary); background-color: var(--el-color-primary-light-9) !important; }
:global(.affix-suggestion-popper .suggestion-option) { width: 100%; }
:global(.affix-suggestion-popper .suggestion-title) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
:global(.affix-suggestion-popper .suggestion-option p) { margin: 3px 0; color: var(--text-primary); white-space: pre-line; }
:global(.affix-suggestion-popper .suggestion-option small) { color: var(--text-secondary); }
:global(.affix-tier-popper.el-popper) {
  min-width: 248px;
  max-width: min(360px, calc(100vw - 32px));
}
:global(.affix-tier-popper .el-select-dropdown__header) {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-lighter);
}
:global(.affix-tier-popper .tier-popper-header) {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
:global(.affix-tier-popper .tier-popper-scope) {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  line-height: 1.3;
  min-width: 0;
}
:global(.affix-tier-popper .tier-scope-caption) {
  flex: 0 0 auto;
  color: var(--text-secondary);
}
:global(.affix-tier-popper .tier-scope-name) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-weight: 600;
}
:global(.affix-tier-popper .tier-variant-switcher) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
:global(.affix-tier-popper .tier-variant-chip) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 7px;
  border: 1px solid var(--border-base);
  border-radius: 999px;
  background: transparent;
  color: var(--text-regular);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
:global(.affix-tier-popper .tier-variant-chip:hover) {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}
:global(.affix-tier-popper .tier-variant-chip.is-active) {
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  color: var(--el-color-primary);
  font-weight: 600;
}
:global(.affix-tier-popper .tier-variant-chip-label) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 170px;
}
:global(.affix-tier-popper .tier-variant-chip-count) {
  flex: 0 0 auto;
  opacity: 0.78;
}
:global(.affix-tier-popper .el-select-dropdown__item) {
  padding: 0 12px;
  border-left: 3px solid transparent;
  transition: background-color var(--el-transition-duration-fast), border-color var(--el-transition-duration-fast);
}
:global(.affix-tier-popper .tier-option-row) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
}
:global(.affix-tier-popper .tier-option-main) {
  flex: 0 0 auto;
  white-space: nowrap;
}
:global(.affix-tier-popper .tier-option-value) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
:global(.affix-tier-popper .el-select-dropdown__item.is-selected .tier-option-value) {
  color: var(--el-color-primary);
  opacity: 0.9;
}
@media (max-width: 900px) { .affix-columns { grid-template-columns: 1fr; } .group-header { align-items: flex-start; } }
</style>
