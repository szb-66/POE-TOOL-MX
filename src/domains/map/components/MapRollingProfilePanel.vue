<template>
  <div class="profile-content">
    <MapFeasibilityNotice :profile="profile" :target-kind="targetKind" :external-result="analysisResult" />
    <el-card class="section-card">
      <template #header>
        <div class="card-header">
          <span class="title">{{ title }}</span>
          <el-tooltip :content="tooltip" placement="top">
            <el-icon class="help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </div>
      </template>

      <div class="base-content">
        <div class="base-column">
          <div class="column-header">
            <span>必选基底</span>
            <el-tooltip content="必须满足所有勾选的条件" placement="top">
              <el-icon class="help-icon"><QuestionFilled /></el-icon>
            </el-tooltip>
          </div>
          <div class="conditions-list">
            <div v-for="(key, label) in statKeys" :key="key" class="condition-row">
              <el-checkbox
                :model-value="readStat('mandatoryStats', key).enabled"
                @update:model-value="updateStat('mandatoryStats', key, { enabled: Boolean($event) })"
              >{{ label }}</el-checkbox>
              <span class="separator">&gt;=</span>
              <el-input-number
                :model-value="readStat('mandatoryStats', key).value"
                :min="0"
                controls-position="right"
                class="number-input"
                @update:model-value="updateStat('mandatoryStats', key, { value: Number($event) || 0 })"
              />
            </div>
          </div>
        </div>

        <div class="base-column">
          <div class="column-header">
            <span>挑选基底</span>
            <el-tooltip content="满足其中 N 项即可" placement="top">
              <el-icon class="help-icon"><QuestionFilled /></el-icon>
            </el-tooltip>
            <div class="count-select">
              <span>包含数</span>
              <el-input-number
                :model-value="selectedCount"
                :min="1"
                :max="statCount"
                controls-position="right"
                size="small"
                @update:model-value="updateSelectedCount"
              />
            </div>
          </div>
          <div class="conditions-list">
            <div v-for="(key, label) in statKeys" :key="key" class="condition-row">
              <el-checkbox
                :model-value="readStat('optionalStats', key).enabled"
                @update:model-value="updateStat('optionalStats', key, { enabled: Boolean($event) })"
              >{{ label }}</el-checkbox>
              <span class="separator">&gt;=</span>
              <el-input-number
                :model-value="readStat('optionalStats', key).value"
                :min="0"
                controls-position="right"
                class="number-input"
                @update:model-value="updateStat('optionalStats', key, { value: Number($event) || 0 })"
              />
            </div>
          </div>
        </div>
      </div>

      <MapStatProbabilityPanel
        :distributions="analysisResult?.distributions"
        :target-kind="targetKind"
        :reference-tier="referenceTier"
        @update:reference-tier="handleTierChange"
      />
    </el-card>

    <div ref="modifiers" class="modifiers-section">
      <el-card class="section-card modifier-card">
        <template #header>
          <div class="card-header">
            <span class="title">黑名单词缀</span>
            <el-tooltip :content="blacklistTooltip" placement="top">
              <el-icon class="help-icon"><QuestionFilled /></el-icon>
            </el-tooltip>
          </div>
        </template>
        <div class="modifier-list">
          <div v-for="(item, index) in blacklistList" :key="modifierRowKey('blacklist', index)" class="modifier-item">
            <el-autocomplete
              :model-value="item"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入词缀"
              popper-class="map-affix-suggestion-popper"
              @update:model-value="updateModifier('blacklist', index, $event)"
            >
              <template #default="{ item: suggestion }">
                <div class="affix-suggestion" :title="suggestion.exampleTooltip || suggestion.displayExample || suggestion.example">
                  <div class="suggestion-heading">
                    <strong>{{ suggestion.displayText || suggestion.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(suggestion.affixType) }}</el-tag>
                  </div>
                  <div class="suggestion-example-row">
                    <span class="suggestion-example">{{ suggestion.displayExample || suggestion.example }}</span>
                    <span v-if="suggestion.secondaryTierLabel" class="suggestion-tier-note">{{ suggestion.secondaryTierLabel }}</span>
                  </div>
                </div>
              </template>
            </el-autocomplete>
            <el-button type="danger" link @click="removeModifier('blacklist', index)"><el-icon><Delete /></el-icon></el-button>
          </div>
          <el-button class="add-btn" text type="primary" @click="addModifier('blacklist')"><el-icon><Plus /></el-icon> 添加词缀</el-button>
        </div>
      </el-card>

      <el-card class="section-card modifier-card">
        <template #header>
          <div class="card-header card-header--spread">
            <div class="card-header-title">
              <span class="title">必出词缀</span>
              <el-tooltip content="必须洗出的词缀，需与基底数值条件同时满足（仅检查外延词缀；命中白名单放行时可跳过）" placement="top">
                <el-icon class="help-icon"><QuestionFilled /></el-icon>
              </el-tooltip>
            </div>
            <div class="required-mode-controls">
              <el-select :model-value="requiredMode" size="small" class="required-mode-select" @update:model-value="updateRequiredMode">
                <el-option label="全部命中" value="all" />
                <el-option label="至少命中" value="atLeast" />
              </el-select>
              <template v-if="requiredMode === 'atLeast'">
                <el-input-number
                  :model-value="requiredCount"
                  :min="1"
                  :max="requiredMaxCount"
                  controls-position="right"
                  size="small"
                  class="required-count-input"
                  @update:model-value="updateRequiredCount"
                />
                <span class="unit-label">条</span>
              </template>
            </div>
          </div>
        </template>
        <div class="modifier-list">
          <div v-for="(item, index) in requiredModsList" :key="modifierRowKey('requiredMods', index)" class="modifier-item">
            <el-autocomplete
              :model-value="item"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入必须洗出的词缀"
              popper-class="map-affix-suggestion-popper"
              @update:model-value="updateModifier('requiredMods', index, $event)"
            >
              <template #default="{ item: suggestion }">
                <div class="affix-suggestion" :title="suggestion.exampleTooltip || suggestion.displayExample || suggestion.example">
                  <div class="suggestion-heading">
                    <strong>{{ suggestion.displayText || suggestion.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(suggestion.affixType) }}</el-tag>
                  </div>
                  <div class="suggestion-example-row">
                    <span class="suggestion-example">{{ suggestion.displayExample || suggestion.example }}</span>
                    <span v-if="suggestion.secondaryTierLabel" class="suggestion-tier-note">{{ suggestion.secondaryTierLabel }}</span>
                  </div>
                </div>
              </template>
            </el-autocomplete>
            <el-button type="danger" link @click="removeModifier('requiredMods', index)"><el-icon><Delete /></el-icon></el-button>
          </div>
          <el-button class="add-btn" text type="primary" @click="addModifier('requiredMods')"><el-icon><Plus /></el-icon> 添加词缀</el-button>
        </div>
      </el-card>

      <el-card class="section-card modifier-card">
        <template #header>
          <div class="card-header">
            <span class="title">白名单词缀</span>
            <el-tooltip :content="whitelistTooltip" placement="top">
              <el-icon class="help-icon"><QuestionFilled /></el-icon>
            </el-tooltip>
          </div>
        </template>
        <div class="modifier-list">
          <div v-for="(item, index) in whitelistList" :key="modifierRowKey('whitelist', index)" class="modifier-item">
            <el-autocomplete
              :model-value="item"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入词缀"
              popper-class="map-affix-suggestion-popper"
              @update:model-value="updateModifier('whitelist', index, $event)"
            >
              <template #default="{ item: suggestion }">
                <div class="affix-suggestion" :title="suggestion.exampleTooltip || suggestion.displayExample || suggestion.example">
                  <div class="suggestion-heading">
                    <strong>{{ suggestion.displayText || suggestion.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(suggestion.affixType) }}</el-tag>
                  </div>
                  <div class="suggestion-example-row">
                    <span class="suggestion-example">{{ suggestion.displayExample || suggestion.example }}</span>
                    <span v-if="suggestion.secondaryTierLabel" class="suggestion-tier-note">{{ suggestion.secondaryTierLabel }}</span>
                  </div>
                </div>
              </template>
            </el-autocomplete>
            <el-button type="danger" link @click="removeModifier('whitelist', index)"><el-icon><Delete /></el-icon></el-button>
          </div>
          <el-button class="add-btn" text type="primary" @click="addModifier('whitelist')"><el-icon><Plus /></el-icon> 添加词缀</el-button>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import MapFeasibilityNotice from './MapFeasibilityNotice.vue'
import MapStatProbabilityPanel from './MapStatProbabilityPanel.vue'
import { Delete, Plus, QuestionFilled } from '@element-plus/icons-vue'
import { searchMapAffixSuggestions, affixSuggestionsForKind } from '@/utils/mapAffixSuggestions.js'
import { resolveMapAffixTermForLanguage } from '@/utils/crossServerMapAffix.js'
import { restoreMapProfileAffixesForServer } from '@/utils/mapPresetMigration.js'
import { useLocalizedCatalog } from '@/utils/localizedCatalog.js'
import { electronApi } from '@/api/electron.js'
import { getActiveServerContext } from '@/utils/serverContext.js'
import { createFeasibilityRunner } from '../mapFeasibilityRunner.js'
import { defaultReferenceTierFor } from '../mapFeasibility.js'

const props = defineProps({
  profile: { type: Object, required: true },
  statKeys: { type: Object, required: true },
  title: { type: String, required: true },
  tooltip: { type: String, required: true },
  targetKind: { type: String, required: true, validator: value => ['atlas', 'chart', 'heist'].includes(value) }
})

const emit = defineEmits(['update:profile'])

const statCount = computed(() => Object.keys(props.statKeys).length)
const activeServerId = computed(() => getActiveServerContext().id)
const suggestionTexts = activeServerId.value === 'international'
  ? ['atlas', 'chart', 'heist'].flatMap(kind => affixSuggestionsForKind(kind, 'en')
    .flatMap(entry => [entry.value, entry.pattern, entry.example, ...(entry.variants || [])]).filter(Boolean))
  : []
const localizedCatalog = useLocalizedCatalog([...new Set(suggestionTexts)])
const fallbackCatalog = ref(new Map())
const mergedSuggestionCatalog = computed(() => (
  activeServerId.value === 'international'
    ? new Map([
        ...fallbackCatalog.value,
        ...localizedCatalog.aliases.value
      ])
    : new Map()
))

const analysisResult = ref(null)
const manualTierSelected = ref(false)
const referenceTier = ref(defaultReferenceTierFor(props.targetKind, props.profile) || 'top')
let unmounted = false

// 为可增删字符串列表维护稳定行 key，避免列表删除中间项时复用错误输入框实例
let nextModifierKeySeq = 1
const modifierRowKeys = {
  blacklist: [],
  requiredMods: [],
  whitelist: []
}

function syncModifierKeys(type, length) {
  const keys = modifierRowKeys[type]
  while (keys.length < length) keys.push(`${type}_${nextModifierKeySeq++}`)
  if (keys.length > length) keys.length = length
}

function modifierRowKey(type, index) {
  const keys = modifierRowKeys[type]
  while (keys.length <= index) keys.push(`${type}_${nextModifierKeySeq++}`)
  return keys[index]
}

function formatModifierForCurrentServer(list) {
  const items = Array.isArray(list) ? list : []
  if (activeServerId.value !== 'cn' || (props.targetKind !== 'atlas' && props.targetKind !== 'heist')) {
    return items
  }
  return items.map(term => resolveMapAffixTermForLanguage(term, props.targetKind, 'zh-CN'))
}

const blacklistList = computed(() => formatModifierForCurrentServer(props.profile.match?.blacklist))
const requiredModsList = computed(() => formatModifierForCurrentServer(props.profile.match?.requiredMods))
const whitelistList = computed(() => formatModifierForCurrentServer(props.profile.match?.whitelist))

const selectedCount = computed(() => Math.max(1, Number(props.profile.match?.selectedCount) || 1))
const requiredMaxCount = computed(() => Math.max(1, requiredModsList.value.filter(item => typeof item === 'string' && item.trim()).length || requiredModsList.value.length || 1))
const requiredMode = computed(() => props.profile.match?.requiredMode === 'atLeast' ? 'atLeast' : 'all')
const requiredCount = computed(() => Math.max(1, Number(props.profile.match?.requiredCount) || 1))

const isBlacklistFirst = computed(() => props.profile.match?.listPriority === 'blacklist')

const blacklistTooltip = computed(() => (
  isBlacklistFirst.value
    ? '当前为黑名单优先：遇到这些词缀一律重洗（即使同时命中白名单）'
    : '当前为白名单优先：未命中白名单时，遇到这些词缀会重洗'
))

const whitelistTooltip = computed(() => (
  isBlacklistFirst.value
    ? '当前为黑名单优先：未命中黑名单时，命中任一白名单词缀即无视基底与必出词缀直接通过，并跳过瓦尔宝珠'
    : '当前为白名单优先（最高优先级）：命中任一词缀即无视黑名单、基底与必出词缀直接通过，并跳过瓦尔宝珠（崇高石补满照常执行）'
))

function emitMatchPatch(matchPatch) {
  emit('update:profile', {
    ...props.profile,
    match: {
      ...(props.profile.match || {}),
      ...matchPatch
    }
  })
}

function readStat(group, key) {
  const entry = props.profile.match?.[group]?.[key]
  return entry ? { enabled: Boolean(entry.enabled), value: Number(entry.value) || 0 } : { enabled: false, value: 0 }
}

function updateStat(group, key, patch) {
  const existingGroup = props.profile.match?.[group] || {}
  const current = readStat(group, key)
  emitMatchPatch({
    [group]: {
      ...existingGroup,
      [key]: { ...current, ...patch }
    }
  })
}

function updateSelectedCount(value) {
  emitMatchPatch({ selectedCount: Math.max(1, Number(value) || 1) })
}

function updateRequiredMode(value) {
  emitMatchPatch({ requiredMode: value === 'atLeast' ? 'atLeast' : 'all' })
}

function updateRequiredCount(value) {
  emitMatchPatch({ requiredCount: Math.max(1, Number(value) || 1) })
}

function addModifier(type) {
  const current = Array.isArray(props.profile.match?.[type]) ? props.profile.match[type] : []
  syncModifierKeys(type, current.length)
  modifierRowKeys[type].push(`${type}_${nextModifierKeySeq++}`)
  emitMatchPatch({ [type]: [...current, ''] })
}

function updateModifier(type, index, value) {
  const current = Array.isArray(props.profile.match?.[type]) ? props.profile.match[type] : []
  const next = [...current]
  next[index] = value
  emitMatchPatch({ [type]: next })
}

function removeModifier(type, index) {
  const current = Array.isArray(props.profile.match?.[type]) ? props.profile.match[type] : []
  if (index < 0 || index >= current.length) return
  modifierRowKeys[type].splice(index, 1)
  emitMatchPatch({ [type]: current.filter((_, itemIndex) => itemIndex !== index) })
}

function handleTierChange(value) {
  manualTierSelected.value = true
  referenceTier.value = value === 'uber' || value === 'originator' ? value : 'top'
}

const hasUberOnlyStatEnabled = computed(() => {
  if (props.targetKind !== 'atlas') return false
  const match = props.profile.match || {}
  return ['moreMaps', 'moreThreads', 'moreCurrency', 'moreScarabs'].some(
    key => match.mandatoryStats?.[key]?.enabled || match.optionalStats?.[key]?.enabled
  )
})

watch(
  () => props.targetKind,
  kind => {
    analysisResult.value = null
    manualTierSelected.value = false
    referenceTier.value = defaultReferenceTierFor(kind, props.profile) || 'top'
  }
)

watch(
  () => props.profile,
  (profile, previous) => {
    syncModifierKeys('blacklist', Array.isArray(profile?.match?.blacklist) ? profile.match.blacklist.length : 0)
    syncModifierKeys('requiredMods', Array.isArray(profile?.match?.requiredMods) ? profile.match.requiredMods.length : 0)
    syncModifierKeys('whitelist', Array.isArray(profile?.match?.whitelist) ? profile.match.whitelist.length : 0)
    if (previous == null) {
      manualTierSelected.value = false
      referenceTier.value = defaultReferenceTierFor(props.targetKind, profile) || 'top'
    }
    if (activeServerId.value === 'cn' && profile) {
      const restored = restoreMapProfileAffixesForServer(profile, props.targetKind, 'cn')
      if (restored.changed) {
        emit('update:profile', restored.profile)
      }
    }
  },
  { immediate: true }
)

watch(hasUberOnlyStatEnabled, enabled => {
  if (enabled && !manualTierSelected.value) {
    referenceTier.value = 'uber'
  }
})

const runner = createFeasibilityRunner({
  createWorker: () => new Worker(new URL('../mapFeasibilityWorker.js', import.meta.url), { type: 'module' }),
  onPending: () => {},
  onResult: value => {
    analysisResult.value = value
    // 当必出词缀仅在 T17 灾厄图中存在且用户未手动锁在常规图时，自动切换到 T17 参考
    if (
      props.targetKind === 'atlas'
      && referenceTier.value === 'top'
      && !manualTierSelected.value
      && value?.distributions?.requiredOnlyInUber
    ) {
      referenceTier.value = 'uber'
    }
  }
})

function normalizeForLookup(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('zh-CN')
}

function shapeForLookup(value) {
  return normalizeForLookup(value)
    .replace(/\(-([\d.]+)[—–-]-([\d.]+)\)/g, '-($1—$2)')
    .replace(/(\d+(?:\.\d+)?)\(\d+(?:\.\d+)?\s*[—–-]\s*\d+(?:\.\d+)?\)/g, '$1')
    .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
}

function buildTermAliases(blacklist, whitelist, requiredMods, catalog = new Map()) {
  if (!catalog || catalog.size === 0) return {}
  const activeTerms = [...new Set([
    ...blacklist,
    ...whitelist,
    ...requiredMods
  ].filter(term => typeof term === 'string' && term.trim()))]
  if (!activeTerms.length) return {}

  // 将国际服实时汉化词库反向映射为英文原句/模板，使离线可行性与概率求解器能精准匹配。
  const aliases = {}
  for (const term of activeTerms) {
    const exact = normalizeForLookup(term)
    const shaped = shapeForLookup(term)
    const matchedEn = new Set()
    for (const [enText, meta] of catalog.entries()) {
      const templateAliases = Array.isArray(meta?.templates)
        ? meta.templates.flatMap(t => t?.aliases || [])
        : []
      const candidates = [meta?.displayText, ...(meta?.aliases || []), ...templateAliases].filter(Boolean)
      const hit = candidates.some(text => {
        const n = normalizeForLookup(text)
        return n === exact || (shaped && shaped !== '#' && shapeForLookup(text) === shaped)
      })
      if (hit) {
        matchedEn.add(enText)
        if (Array.isArray(meta?.templates)) {
          for (const t of meta.templates) {
            if (t?.en) matchedEn.add(t.en)
          }
        }
      }
    }
    if (matchedEn.size > 0) aliases[term] = [...matchedEn]
  }
  return aliases
}

const activeTermAliases = computed(() => buildTermAliases(
  blacklistList.value,
  whitelistList.value,
  requiredModsList.value,
  mergedSuggestionCatalog.value
))

watch(
  () => ({
    kind: props.targetKind,
    serverId: activeServerId.value,
    referenceTier: props.targetKind === 'atlas' ? referenceTier.value : null,
    termAliases: activeTermAliases.value,
    profile: { match: props.profile.match, exalted: props.profile.exalted }
  }),
  input => runner.update(input),
  { deep: true, immediate: true }
)

onBeforeUnmount(() => {
  unmounted = true
  runner.dispose()
})

onMounted(async () => {
  if (activeServerId.value !== 'international') return
  try {
    const result = await electronApi.crafting.searchAffixAliases({ texts: [...new Set(suggestionTexts)] })
    if (unmounted) return
    const catalog = new Map()
    for (const item of result?.items ?? []) {
      if (item.displayText && item.displayText !== item.text) catalog.set(item.text, { displayText: item.displayText, aliases: item.aliases || [] })
    }
    fallbackCatalog.value = catalog
  } catch {
    if (!unmounted) fallbackCatalog.value = new Map()
  }
})

function fetchSuggestions(query, callback) {
  callback(searchMapAffixSuggestions(
    props.targetKind,
    query,
    50,
    undefined,
    mergedSuggestionCatalog.value,
    { referenceTier: props.targetKind === 'atlas' ? referenceTier.value : 'top' }
  ))
}

function affixTypeLabel(type) {
  if (type === 'prefix') return '前缀'
  if (type === 'suffix') return '后缀'
  return '前缀 / 后缀'
}

const modifiers = ref(null)
defineExpose({ scrollToModifiers: () => modifiers.value?.scrollIntoView({ block: 'start' }) })
</script>

<style scoped lang="less">
.section-card :deep(.el-card__header) { padding: 10px 16px; font-weight: 600; }
.section-card :deep(.el-card__body) { padding: 12px 16px; }
.profile-content { display: flex; flex-direction: column; gap: 12px; }
.section-card { border: 1px solid var(--border-base); border-radius: 8px; box-shadow: inset 0 1px rgba(255, 255, 255, .025); }
.card-header, .card-header-title, .column-header, .condition-row, .modifier-item, .count-select, .required-mode-controls { display: flex; align-items: center; }
.card-header { gap: 8px; min-height: 24px; }
.card-header--spread { justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.card-header-title { gap: 6px; }
.title { color: var(--text-primary); font-size: 15px; font-weight: 500; }
.help-icon { color: var(--text-secondary); }
.required-mode-controls { gap: 6px; }
.required-mode-select { width: 92px; }
.required-count-input { width: 62px; }
.unit-label { color: var(--text-secondary); font-size: 12px; }
.base-content { display: flex; gap: 12px; }
.modifiers-section { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.base-column { flex: 1; min-width: 0; padding: 12px; border-radius: 4px; background: var(--bg-secondary); }
.column-header { min-height: 24px; gap: 8px; margin-bottom: 8px; color: var(--text-primary); font-weight: 500; }
.count-select { gap: 8px; margin-left: auto; font-size: 12px; font-weight: normal; }
.count-select :deep(.el-input-number) { width: 60px; }
.conditions-list, .modifier-list { display: flex; flex-direction: column; gap: 8px; }
.condition-row { gap: 12px; }
.condition-row :deep(.el-checkbox) { flex: 1; margin-right: 0; }
.separator { color: var(--text-secondary); font-size: 12px; }
.number-input { width: 100px; }
.modifier-card { min-width: 0; }
.modifier-item { gap: 8px; padding: 4px 8px; border-radius: 4px; background: var(--bg-secondary); }
.modifier-item :deep(.el-autocomplete) { width: 100%; }
.affix-suggestion { display: flex; min-width: 0; flex-direction: column; gap: 3px; padding: 4px 0; line-height: 1.35; }
.suggestion-heading { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 12px; }
.suggestion-example-row { display: flex; min-width: 0; align-items: center; gap: 6px; }
.suggestion-heading strong, .suggestion-example { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.suggestion-example { flex: 0 1 auto; min-width: 0; color: var(--text-secondary); font-size: 12px; }
.suggestion-tier-note {
  flex-shrink: 0;
  padding: 0 5px;
  border: 1px solid var(--border-base);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
}
.add-btn { justify-content: flex-start; margin-top: 8px; padding-left: 0; }
@media (max-width: 1180px) { .modifiers-section { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 900px) {
  .base-column { padding: 10px; }
  .condition-row { gap: 6px; }
  .number-input { width: 84px; }
  .condition-row :deep(.el-checkbox__label) { white-space: normal; line-height: 1.2; font-size: 13px; }
}
@media (max-width: 730px) {
  .base-content { flex-direction: column; }
  .modifiers-section { grid-template-columns: minmax(0, 1fr); }
}

:global(.map-affix-suggestion-popper .el-autocomplete-suggestion__wrap) {
  max-height: min(420px, 60vh) !important;
  overflow-y: auto !important;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
:global(.map-affix-suggestion-popper .el-autocomplete-suggestion li) {
  height: auto;
  min-height: 54px;
  border-left: 3px solid transparent;
  white-space: normal;
}
:global(.map-affix-suggestion-popper .el-autocomplete-suggestion li:hover),
:global(.map-affix-suggestion-popper .el-autocomplete-suggestion li.highlighted) {
  border-left-color: var(--el-color-primary);
  background-color: var(--el-color-primary-light-9) !important;
}
</style>
