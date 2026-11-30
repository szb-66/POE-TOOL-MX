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
              <el-checkbox v-model="mandatoryStat(key).enabled">{{ label }}</el-checkbox>
              <span class="separator">&gt;=</span>
              <el-input-number v-model="mandatoryStat(key).value" :min="0" controls-position="right" class="number-input" />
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
              <el-input-number v-model="profile.match.selectedCount" :min="1" :max="statCount" controls-position="right" size="small" />
            </div>
          </div>
          <div class="conditions-list">
            <div v-for="(key, label) in statKeys" :key="key" class="condition-row">
              <el-checkbox v-model="optionalStat(key).enabled">{{ label }}</el-checkbox>
              <span class="separator">&gt;=</span>
              <el-input-number v-model="optionalStat(key).value" :min="0" controls-position="right" class="number-input" />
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

    <div class="modifiers-section">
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
          <div v-for="(_, index) in profile.match.blacklist" :key="index" class="modifier-item">
            <el-autocomplete
              v-model="profile.match.blacklist[index]"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入词缀"
              popper-class="map-affix-suggestion-popper"
            >
              <template #default="{ item }">
                <div class="affix-suggestion">
                  <div class="suggestion-heading">
                    <strong>{{ item.displayText || item.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(item.affixType) }}</el-tag>
                  </div>
                  <span class="suggestion-example">{{ item.example }}</span>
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
              <el-select v-model="requiredMode" size="small" class="required-mode-select">
                <el-option label="全部命中" value="all" />
                <el-option label="至少命中" value="atLeast" />
              </el-select>
              <template v-if="requiredMode === 'atLeast'">
                <el-input-number
                  v-model="requiredCount"
                  :min="1"
                  :max="requiredMaxCount"
                  controls-position="right"
                  size="small"
                  class="required-count-input"
                />
                <span class="unit-label">条</span>
              </template>
            </div>
          </div>
        </template>
        <div class="modifier-list">
          <div v-for="(_, index) in requiredModsList" :key="index" class="modifier-item">
            <el-autocomplete
              v-model="requiredModsList[index]"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入必须洗出的词缀"
              popper-class="map-affix-suggestion-popper"
            >
              <template #default="{ item }">
                <div class="affix-suggestion">
                  <div class="suggestion-heading">
                    <strong>{{ item.displayText || item.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(item.affixType) }}</el-tag>
                  </div>
                  <span class="suggestion-example">{{ item.example }}</span>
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
          <div v-for="(_, index) in profile.match.whitelist" :key="index" class="modifier-item">
            <el-autocomplete
              v-model="profile.match.whitelist[index]"
              :fetch-suggestions="fetchSuggestions"
              :trigger-on-focus="false"
              clearable
              placeholder="搜索或输入词缀"
              popper-class="map-affix-suggestion-popper"
            >
              <template #default="{ item }">
                <div class="affix-suggestion">
                  <div class="suggestion-heading">
                    <strong>{{ item.displayText || item.value }}</strong>
                    <el-tag size="small" type="info">{{ affixTypeLabel(item.affixType) }}</el-tag>
                  </div>
                  <span class="suggestion-example">{{ item.example }}</span>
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
import { useLocalizedCatalog } from '@/utils/localizedCatalog.js'
import { electronApi } from '@/api/electron.js'
import { currentServer } from '@/utils/serverContext.js'
import { createFeasibilityRunner } from '../mapFeasibilityRunner.js'
import { defaultReferenceTierFor } from '../mapFeasibility.js'

const props = defineProps({
  profile: { type: Object, required: true },
  statKeys: { type: Object, required: true },
  title: { type: String, required: true },
  tooltip: { type: String, required: true },
  targetKind: { type: String, required: true, validator: value => ['atlas', 'chart', 'heist'].includes(value) }
})

const statCount = computed(() => Object.keys(props.statKeys).length)
const suggestionTexts = ['atlas', 'chart', 'heist'].flatMap(kind => affixSuggestionsForKind(kind, 'en')
  .flatMap(entry => [entry.value, entry.pattern, entry.example, ...(entry.variants || [])]).filter(Boolean))
const localizedCatalog = useLocalizedCatalog([...new Set(suggestionTexts)])
const fallbackCatalog = ref(new Map())

const analysisResult = ref(null)
const manualTierSelected = ref(false)
const referenceTier = ref(defaultReferenceTierFor(props.targetKind, props.profile) || 'top')

const requiredModsList = computed(() => {
  if (!Array.isArray(props.profile.match.requiredMods)) props.profile.match.requiredMods = []
  return props.profile.match.requiredMods
})

const requiredMaxCount = computed(() => Math.max(1, requiredModsList.value.filter(item => typeof item === 'string' && item.trim()).length || requiredModsList.value.length || 1))

const requiredMode = computed({
  get: () => props.profile.match.requiredMode === 'atLeast' ? 'atLeast' : 'all',
  set: value => {
    props.profile.match.requiredMode = value === 'atLeast' ? 'atLeast' : 'all'
  }
})

const requiredCount = computed({
  get: () => Math.max(1, Number(props.profile.match.requiredCount) || 1),
  set: value => {
    props.profile.match.requiredCount = Math.max(1, Number(value) || 1)
  }
})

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

function handleTierChange(value) {
  manualTierSelected.value = true
  referenceTier.value = value === 'uber' ? 'uber' : 'top'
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
  profile => {
    manualTierSelected.value = false
    referenceTier.value = defaultReferenceTierFor(props.targetKind, profile) || 'top'
  }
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

function buildTermAliases(match = {}, catalog = new Map()) {
  if (!catalog || catalog.size === 0) return {}
  const activeTerms = [...new Set([
    ...(Array.isArray(match.blacklist) ? match.blacklist : []),
    ...(Array.isArray(match.whitelist) ? match.whitelist : []),
    ...(Array.isArray(match.requiredMods) ? match.requiredMods : [])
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

watch(
  () => ({
    kind: props.targetKind,
    serverId: currentServer.id,
    referenceTier: props.targetKind === 'atlas' ? referenceTier.value : null,
    termAliases: buildTermAliases(props.profile.match, suggestionCatalog()),
    profile: { match: props.profile.match, exalted: props.profile.exalted }
  }),
  input => runner.update(input),
  { deep: true, immediate: true }
)

onBeforeUnmount(() => runner.dispose())

onMounted(async () => {
  if (currentServer.id !== 'international') return
  try {
    const result = await electronApi.crafting.searchAffixAliases({ texts: [...new Set(suggestionTexts)] })
    const catalog = new Map()
    for (const item of result?.items ?? []) {
      if (item.displayText && item.displayText !== item.text) catalog.set(item.text, { displayText: item.displayText, aliases: item.aliases || [] })
    }
    fallbackCatalog.value = catalog
  } catch {
    fallbackCatalog.value = new Map()
  }
})

function suggestionCatalog() {
  return new Map([...fallbackCatalog.value, ...localizedCatalog.aliases.value])
}

function ensureStat(group, key) {
  if (!props.profile.match[group][key]) props.profile.match[group][key] = { enabled: false, value: 0 }
  return props.profile.match[group][key]
}

const mandatoryStat = key => ensureStat('mandatoryStats', key)
const optionalStat = key => ensureStat('optionalStats', key)

function addModifier(type) {
  if (!Array.isArray(props.profile.match[type])) props.profile.match[type] = []
  props.profile.match[type].push('')
}

function removeModifier(type, index) {
  if (!Array.isArray(props.profile.match[type])) return
  props.profile.match[type].splice(index, 1)
}

function fetchSuggestions(query, callback) {
  callback(searchMapAffixSuggestions(props.targetKind, query, 50, undefined, suggestionCatalog()))
}

function affixTypeLabel(type) {
  if (type === 'prefix') return '前缀'
  if (type === 'suffix') return '后缀'
  return '前缀 / 后缀'
}
</script>

<style scoped lang="less">
.profile-content { display: flex; flex-direction: column; gap: 20px; }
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
.base-content { display: flex; gap: 20px; }
.modifiers-section { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.base-column { flex: 1; padding: 16px; border-radius: 4px; background: var(--bg-secondary); }
.column-header { gap: 8px; margin-bottom: 16px; color: var(--text-primary); font-weight: 500; }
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
.suggestion-heading strong, .suggestion-example { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.suggestion-example { color: var(--text-secondary); font-size: 12px; }
.add-btn { justify-content: flex-start; margin-top: 8px; padding-left: 0; }
@media (max-width: 1180px) { .modifiers-section { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 900px) {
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
