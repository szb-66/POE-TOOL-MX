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
            <el-tag v-if="item.matchesContext" size="small" type="primary" effect="light">匹配当前组</el-tag>
            <el-tag v-if="item.affixType === 'prefix' || item.affixType === 'suffix'" size="small" :type="item.affixType === 'prefix' ? 'success' : 'warning'">
              {{ item.affixType === 'prefix' ? '前缀' : '后缀' }}
            </el-tag>
            <el-tag v-if="suggestionScopeBadge(item)" size="small" type="info" effect="plain" class="suggestion-scope">
              {{ suggestionScopeBadge(item) }}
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
      placement="bottom-end"
      class="tier-select"
      :class="{ 'has-mismatch': hasProfileMismatch }"
      popper-class="affix-tier-popper"
      @update:model-value="updateMinTier"
      @change="emit('change')"
    >
      <template v-if="showTierHeader" #header>
        <div class="tier-popper-header">
          <div class="tier-popper-scope" :title="condition.applicableLabel || currentScopeLabel">
            <span class="tier-scope-caption">阶表适用</span>
            <span class="tier-scope-name">{{ currentScopeLabel }}</span>
          </div>
          <div v-if="tierVariants.length > 1" class="tier-variant-switcher">
            <button
              v-for="variant in tierVariants"
              :key="variant.id"
              type="button"
              class="tier-variant-chip"
              :class="{ 'is-active': isActiveVariant(variant) }"
              :title="`${variant.applicableLabel || formatVariantLabel(variant)}（${variant.tiers.length} 阶）`"
              @mousedown.prevent
              @click.stop="emit('select-variant', variant)"
            >
              <span class="tier-variant-chip-label">{{ formatVariantLabel(variant) }}</span>
              <span class="tier-variant-chip-count">{{ variant.tiers.length }}阶</span>
            </button>
          </div>
        </div>
      </template>
      <el-option
        v-for="tier in tierOptions"
        :key="tier.tier"
        :label="affixTierItemLevelLabel(condition, tier.tier)"
        :value="tier.tier"
      >
        <div class="tier-option-row">
          <span class="tier-option-main">{{ affixTierItemLevelLabel(condition, tier.tier) }}</span>
          <span v-if="tierValuePreview(tier)" class="tier-option-value">{{ tierValuePreview(tier) }}</span>
        </div>
      </el-option>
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
import {
  affixTierItemLevelLabel,
  expandProfileScope,
  extractAffixTierValuePreview,
  formatAffixScopeLabel
} from '../../../../shared/affixConfig.js'

const props = defineProps({
  condition: { type: Object, required: true },
  placeholder: { type: String, default: '' },
  fetchSuggestions: { type: Function, required: true },
  tierVariants: { type: Array, default: () => [] },
  hasProfileMismatch: { type: Boolean, default: false }
})

const emit = defineEmits(['update:condition', 'select', 'select-variant', 'change', 'remove'])

const isCatalog = computed(() => props.condition.kind === 'catalog')
const isClusterNotable = computed(() => props.condition.source === 'clusterNotable')
const tierOptions = computed(() => !isCatalog.value || isClusterNotable.value ? [] : props.condition.tiers?.length
  ? props.condition.tiers
  : Array.from({ length: 20 }, (_, index) => ({ tier: index + 1, name: `T${index + 1}` })))
const currentScopeLabel = computed(() => formatAffixScopeLabel(props.condition, { maxItems: 3 }))
const showTierHeader = computed(() => isCatalog.value && !isClusterNotable.value && (Boolean(currentScopeLabel.value) || props.tierVariants.length > 1))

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
  const tierRange = maxTier ? `T1–T${maxTier}` : '无阶级'
  const levelList = item.tiers.length && item.tiers.length <= 5
    ? item.tiers.map((tier) => tier.requiredLevel).filter(Boolean).join('/')
    : ''
  const tierDetail = levelList ? `${tierRange} (物等 ${levelList})` : tierRange
  return `${item.applicableLabel} · ${tierDetail}`
}

function suggestionScopeBadge(item) {
  if (!item || item.source === 'clusterNotable') return ''
  if (Number(item.variantCount) > 1) {
    return formatAffixScopeLabel(item, { maxItems: 2 })
  }
  return ''
}

function formatVariantLabel(variant) {
  return formatAffixScopeLabel(variant, { maxItems: 2 }) || variant?.applicableLabel || variant?.profileId || '默认'
}

function isActiveVariant(variant) {
  if (!variant) return false
  const currentProfiles = new Set(expandProfileScope(props.condition.profileIds, props.condition.profileId))
  const variantProfiles = expandProfileScope(variant.profileIds, variant.profileId)
  if (currentProfiles.size && variantProfiles.length) {
    const sameProfile = variantProfiles.some((id) => currentProfiles.has(id))
    const sameTierCount = (variant.tiers?.length || 0) === (props.condition.tiers?.length || 0)
    if (sameProfile && sameTierCount) return true
  }
  return Boolean(variant.applicableLabel && variant.applicableLabel === props.condition.applicableLabel)
}

function tierValuePreview(tier) {
  return extractAffixTierValuePreview(tier?.text || '')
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
.affix-condition-row :deep(.tier-select.has-mismatch .el-select__wrapper) {
  box-shadow: 0 0 0 1px var(--el-color-warning) inset;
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
