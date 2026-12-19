<template>
  <div ref="row" class="affix-condition-row" :class="{ 'is-disabled': condition.enabled === false }">
    <el-switch
      class="condition-switch"
      :model-value="condition.enabled !== false"
      size="small"
      :aria-label="`启用词缀 ${condition.keyword || '未填写'}`"
      @update:model-value="updateEnabled"
    />
    <el-autocomplete
      class="condition-input"
      :placement="placement"
      :popper-style="{ '--affix-list-height': listHeight }"
      @focus="trackViewport"
      @blur="stopTracking"
      :model-value="condition.keyword"
      :placeholder="placeholder"
      :fetch-suggestions="fetchSuggestions"
      :trigger-on-focus="false"
      clearable
      popper-class="affix-suggestion-popper"
      @update:model-value="updateKeyword"
      @select="emit('select', $event)"
      @change="commitKeyword"
    >
      <template #default="{ item }">
        <div class="suggestion-option">
          <div class="suggestion-title">
            <b>{{ item.displayName }}</b>
            <el-tag v-if="item.affixType === 'prefix' || item.affixType === 'suffix'" size="small" :type="item.affixType === 'prefix' ? 'success' : 'warning'">
              {{ item.affixType === 'prefix' ? '前缀' : '后缀' }}
            </el-tag>
            <el-tag size="small" type="info" class="suggestion-sources">{{ item.sourceLabel }}</el-tag>
          </div>
          <p>示例：{{ item.exampleText }}</p>
          <small>{{ suggestionSummary(item) }}</small>
        </div>
      </template>
    </el-autocomplete>

    <el-select
      :model-value="isCatalog && !isClusterNotable ? condition.minTier : null"
      :placeholder="affixTierItemLevelLabel(condition)"
      :disabled="!isCatalog || isClusterNotable"
      clearable
      class="tier-select"
      popper-class="affix-tier-popper"
      @update:model-value="updateMinTier"
      @change="emit('change')"
    >
      <el-option
        v-for="tier in tierOptions"
        :key="tier.tier"
        :label="affixTierItemLevelLabel(condition, tier.tier)"
        :value="tier.tier"
      />
    </el-select>

    <el-button
      class="remove-condition-btn"
      :icon="Delete"
      size="small"
      :aria-label="`删除词缀 ${condition.keyword || '未填写'}`"
      @click="emit('remove')"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { Delete } from '@element-plus/icons-vue'
import { affixTierItemLevelLabel } from '../../../../shared/affixConfig.js'

const props = defineProps({
  condition: { type: Object, required: true },
  placeholder: { type: String, default: '' },
  fetchSuggestions: { type: Function, required: true }
})

const emit = defineEmits(['update:condition', 'select', 'change', 'remove'])

const isCatalog = computed(() => props.condition.kind === 'catalog')
const isClusterNotable = computed(() => props.condition.source === 'clusterNotable')
const tierOptions = computed(() => !isCatalog.value || isClusterNotable.value ? [] : props.condition.tiers?.length
  ? props.condition.tiers
  : Array.from({ length: 20 }, (_, index) => ({ tier: index + 1, name: `T${index + 1}` })))

const row = ref(null)
const placement = ref('bottom-start')
const listHeight = ref('40vh')

function measureViewport() {
  const rect = row.value?.getBoundingClientRect()
  if (!rect) return
  const above = rect.top
  const below = document.documentElement.clientHeight - rect.bottom
  placement.value = above > below ? 'top-start' : 'bottom-start'
  // 留出箭头、边框与窗口边距，限制实际可滚动的容器。
  listHeight.value = Math.max(0, Math.floor(Math.max(above, below) - 32)) + 'px'
}

function trackViewport() {
  measureViewport()
  window.addEventListener('resize', measureViewport)
  window.addEventListener('scroll', measureViewport, true)
}

function stopTracking() {
  window.removeEventListener('resize', measureViewport)
  window.removeEventListener('scroll', measureViewport, true)
}
onBeforeUnmount(stopTracking)

function updateKeyword(value) {
  const { id, enabled, keyword, kind } = props.condition
  if (value === keyword && kind === 'catalog') return
  // 手动录入与清空都脱离目录，不能带回旧的跨服标识、阶级或物等。
  emit('update:condition', {
    id, enabled, kind: 'keyword', keyword: value, displayName: value,
    effectPattern: '', affixType: '', source: '', sourceLabel: '',
    profileId: '', applicableLabel: '', minTier: null, tiers: []
  })
}

function commitKeyword(value) {
  // Element Plus 的清空按钮会先触发 change，再触发 autocomplete 的模型更新。
  if (value === '') updateKeyword('')
  emit('change')
}

function updateEnabled(value) {
  emit('update:condition', { ...props.condition, enabled: value })
  emit('change')
}

function updateMinTier(value) {
  emit('update:condition', { ...props.condition, minTier: value })
}

function suggestionSummary(item) {
  if (item.source === 'clusterNotable') {
    const level = item.tiers?.[0]?.requiredLevel
    return level ? `${item.applicableLabel} · 无阶级 · 物等 ${level}+` : `${item.applicableLabel} · 无阶级`
  }
  const maxTier = item.tiers.length ? Math.max(...item.tiers.map((tier) => tier.tier)) : null
  return `${item.applicableLabel} · ${maxTier ? `T1–T${maxTier}` : '无阶级'}`
}
</script>

<style scoped lang="less">
.affix-condition-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.condition-switch {
  flex: 0 0 auto;
}
.affix-condition-row :deep(.condition-input) {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
}
.affix-condition-row :deep(.condition-input .el-input) {
  width: 100%;
  min-width: 0;
}
.affix-condition-row :deep(.condition-input .el-input__wrapper) {
  padding: 1px 8px;
}
.tier-select {
  flex: 0 0 134px;
  width: 134px;
}
.affix-condition-row :deep(.tier-select .el-select__wrapper) {
  padding: 4px 8px;
  gap: 4px;
  font-size: 13px;
}
.affix-condition-row :deep(.remove-condition-btn.el-button) {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  margin-left: 0;
  border-color: transparent;
  background: transparent;
  color: var(--text-secondary);
}
.affix-condition-row :deep(.remove-condition-btn.el-button:not(.is-disabled):hover) {
  border-color: transparent;
  background: color-mix(in srgb, var(--danger-color) 13%, transparent);
  color: var(--danger-color);
}
.affix-condition-row :deep(.remove-condition-btn.el-button:not(.is-disabled):active) {
  border-color: transparent;
  background: color-mix(in srgb, var(--danger-color) 20%, transparent);
  color: var(--danger-color);
}
.is-disabled > :not(.el-switch) {
  opacity: 0.48;
}
.suggestion-title {
  flex-wrap: wrap;
  white-space: pre-line;
}
.suggestion-sources {
  height: auto;
  max-width: 100%;
  white-space: normal;
  line-height: 1.5;
}
</style>
