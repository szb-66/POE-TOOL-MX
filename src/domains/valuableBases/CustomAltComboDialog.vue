<template>
  <el-dialog
    :model-value="modelValue"
    title="新增自定义改造词缀组合"
    width="min(760px, 94vw)"
    class="custom-alt-dialog"
    top="4vh"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="dialog-body">
      <div class="form-row">
        <div class="form-field form-field--grow">
          <label class="field-label">1. 选择装备底材（支持中/英文搜索）</label>
          <el-select
            v-model="selectedBaseId"
            filterable
            remote
            reserve-keyword
            clearable
            placeholder="输入底材名，如：亵渎法杖 / Twilight Regalia / 水银药剂…"
            :remote-method="searchBases"
            :loading="searchingBases"
            class="full-width"
            @change="onBaseChange"
          >
            <el-option
              v-for="item in baseOptions"
              :key="item.baseId"
              :value="item.baseId"
              :label="formatBaseOptionLabel(item)"
            >
              <div class="base-option">
                <span class="base-option__name">{{ item.baseNameCn }}</span>
                <span v-if="item.baseNameEn !== item.baseNameCn" class="base-option__en">{{ item.baseNameEn }}</span>
                <el-tag size="small" effect="plain" type="info">{{ item.category || item.itemClass }}</el-tag>
              </div>
            </el-option>
          </el-select>
        </div>

        <div class="form-field form-field--ilvl">
          <label class="field-label">2. 最低物品等级</label>
          <div class="ilvl-controls">
            <el-input-number v-model="minItemLevel" :min="1" :max="100" controls-position="right" @change="onItemLevelChange" />
            <el-radio-group :model-value="minItemLevel" size="small" class="ilvl-presets" @change="setQuickItemLevel">
              <el-radio-button
                v-for="lvl in [82, 84, 85, 86]"
                :key="lvl"
                :value="lvl"
              >
                {{ lvl }}
              </el-radio-button>
            </el-radio-group>
          </div>
        </div>
      </div>

      <div v-if="selectedBase" class="modifier-picker">
        <div class="modifier-picker__header">
          <label class="field-label">3. 从自然改造词缀池选择目标词缀（最多 1 条前缀 + 1 条后缀）</label>
          <el-input
            v-model="modSearch"
            size="small"
            clearable
            placeholder="过滤词缀关键词…"
            class="mod-search-input"
          />
        </div>

        <div v-loading="loadingModifiers" class="modifier-columns">
          <div class="modifier-column">
            <div class="modifier-column__title">
              <span>前缀池（{{ filteredPrefixes.length }}）</span>
              <el-button v-if="selectedPrefix" link type="danger" size="small" @click="clearSide('prefix')">取消已选</el-button>
            </div>
            <div class="modifier-list">
              <div
                v-for="mod in filteredPrefixes"
                :key="mod.modifierId"
                class="mod-item"
                :class="{ 'is-selected': selectedPrefix?.modifierId === mod.modifierId }"
                @click="selectModifier('prefix', mod)"
              >
                <div class="mod-item__text">{{ mod.bestTierTextCn || mod.bestTierText || mod.cnEffectKey || mod.effectKey }}</div>
                <div class="mod-item__meta">
                  <span>共 {{ mod.tiers.length }} 阶</span>
                  <span>T1 占比 {{ formatProbabilityPercent(mod.bestTierProbability) }}</span>
                </div>
              </div>
              <el-empty v-if="!loadingModifiers && !filteredPrefixes.length" :image-size="36" description="无匹配前缀" />
            </div>
          </div>

          <div class="modifier-column">
            <div class="modifier-column__title">
              <span>后缀池（{{ filteredSuffixes.length }}）</span>
              <el-button v-if="selectedSuffix" link type="danger" size="small" @click="clearSide('suffix')">取消已选</el-button>
            </div>
            <div class="modifier-list">
              <div
                v-for="mod in filteredSuffixes"
                :key="mod.modifierId"
                class="mod-item"
                :class="{ 'is-selected': selectedSuffix?.modifierId === mod.modifierId }"
                @click="selectModifier('suffix', mod)"
              >
                <div class="mod-item__text">{{ mod.bestTierTextCn || mod.bestTierText || mod.cnEffectKey || mod.effectKey }}</div>
                <div class="mod-item__meta">
                  <span>共 {{ mod.tiers.length }} 阶</span>
                  <span>T1 占比 {{ formatProbabilityPercent(mod.bestTierProbability) }}</span>
                </div>
              </div>
              <el-empty v-if="!loadingModifiers && !filteredSuffixes.length" :image-size="36" description="无匹配后缀" />
            </div>
          </div>
        </div>

        <div v-if="selectedTargets.length" class="selected-summary">
          <div class="selected-targets">
            <div v-for="entry in selectedTargets" :key="entry.side" class="selected-target-row">
              <el-tag size="small" :type="entry.side === 'prefix' ? 'primary' : 'success'" effect="plain">
                {{ entry.side === 'prefix' ? '前缀' : '后缀' }}
              </el-tag>
              <span class="selected-target-row__text">{{ entry.mod.cnEffectKey || entry.mod.bestTierTextCn || entry.mod.effectKey }}</span>
              <el-select
                :model-value="entry.minTier"
                size="small"
                class="tier-select"
                @change="onTierChange(entry.side, $event)"
              >
                <el-option
                  v-for="tier in entry.mod.tiers"
                  :key="tier.tier"
                  :value="tier.tier"
                  :label="`最低 T${tier.tier} (物等 ${tier.requiredLevel}) · ${tier.textCn || tier.text}`"
                />
              </el-select>
            </div>
          </div>

          <div v-if="previewResult?.valid && previewResult?.estimate" class="estimate-preview">
            <div class="estimate-metric">
              <span class="estimate-metric__label">改造+增幅期望</span>
              <strong class="estimate-metric__value mono-num">
                {{ previewResult.estimate.altAug.expectedAlts }} 改造 / {{ previewResult.estimate.altAug.expectedAugs }} 增幅
              </strong>
            </div>
            <div class="estimate-metric">
              <span class="estimate-metric__label">单次命中概率</span>
              <strong class="estimate-metric__value mono-num">
                {{ formatProbabilityPercent(previewResult.estimate.altAug.hitProbability) }}
              </strong>
            </div>
            <div class="estimate-metric">
              <span class="estimate-metric__label">预估成本</span>
              <strong class="estimate-metric__value mono-num">
                {{ formatPrimaryPrice(previewResult.estimate.estimatedChaos, chaosPerDivine) }}
              </strong>
            </div>
          </div>
        </div>

        <div class="form-row form-row--meta">
          <div class="form-field form-field--grow">
            <label class="field-label">组合标题（可选，留空自动生成）</label>
            <el-input v-model="customTitle" maxlength="60" placeholder="例如：86 暮光法衣 · T1 百分比护盾" />
          </div>
          <div class="form-field form-field--grow">
            <label class="field-label">用途备注（可选）</label>
            <el-input v-model="customNote" maxlength="120" placeholder="例如：合成器胚子 / 魔血洗药" />
          </div>
        </div>
      </div>

      <el-alert v-if="errorMessage" type="error" :title="errorMessage" :closable="false" show-icon />
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('update:modelValue', false)">取消</el-button>
        <el-button
          type="primary"
          :loading="saving"
          :disabled="!selectedBase || !selectedTargets.length"
          @click="submit"
        >
          保存关注组合
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { electronApi } from '@/api/electron.js'
import { formatPrimaryPrice, formatProbabilityPercent } from './formatting.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  chaosPerDivine: { type: Number, default: 0 }
})

const emit = defineEmits(['update:modelValue', 'saved'])

const baseOptions = ref([])
const searchingBases = ref(false)
const selectedBaseId = ref('')
const minItemLevel = ref(84)
const modSearch = ref('')
const loadingModifiers = ref(false)
const prefixes = ref([])
const suffixes = ref([])
const selectedPrefix = ref(null)
const selectedPrefixMinTier = ref(1)
const selectedSuffix = ref(null)
const selectedSuffixMinTier = ref(1)
const previewResult = ref(null)
const customTitle = ref('')
const customNote = ref('')
const saving = ref(false)
const errorMessage = ref('')

const selectedBase = computed(() => baseOptions.value.find((item) => item.baseId === selectedBaseId.value) || null)

function matchesModSearch(mod, needle) {
  return [
    mod.cnEffectKey,
    mod.enEffectKey,
    mod.effectKey,
    mod.bestTierTextCn,
    mod.bestTierText,
    mod.groupId
  ].some((text) => String(text || '').toLowerCase().includes(needle))
}

const filteredPrefixes = computed(() => {
  const q = modSearch.value.trim().toLowerCase()
  if (!q) return prefixes.value
  return prefixes.value.filter((m) => matchesModSearch(m, q))
})

const filteredSuffixes = computed(() => {
  const q = modSearch.value.trim().toLowerCase()
  if (!q) return suffixes.value
  return suffixes.value.filter((m) => matchesModSearch(m, q))
})

const selectedTargets = computed(() => {
  const list = []
  if (selectedPrefix.value) list.push({ side: 'prefix', mod: selectedPrefix.value, minTier: selectedPrefixMinTier.value })
  if (selectedSuffix.value) list.push({ side: 'suffix', mod: selectedSuffix.value, minTier: selectedSuffixMinTier.value })
  return list
})

function formatBaseOptionLabel(item) {
  return item.baseNameEn && item.baseNameEn !== item.baseNameCn
    ? `${item.baseNameCn} (${item.baseNameEn})`
    : item.baseNameCn
}

async function searchBases(query = '') {
  searchingBases.value = true
  try {
    const res = await electronApi.valuableBases.searchCraftableBases({ query, limit: 50 })
    if (res?.success) {
      baseOptions.value = res.data?.items || []
    }
  } finally {
    searchingBases.value = false
  }
}

async function loadModifiers() {
  if (!selectedBase.value) {
    prefixes.value = []
    suffixes.value = []
    return
  }
  loadingModifiers.value = true
  errorMessage.value = ''
  try {
    const res = await electronApi.valuableBases.listBaseAltModifiers({
      baseId: selectedBase.value.baseId,
      baseNameCn: selectedBase.value.baseNameCn,
      baseNameEn: selectedBase.value.baseNameEn,
      itemLevel: minItemLevel.value
    })
    if (res?.success) {
      prefixes.value = res.data?.prefixes || []
      suffixes.value = res.data?.suffixes || []
      if (selectedPrefix.value && !prefixes.value.some((m) => m.modifierId === selectedPrefix.value.modifierId)) {
        selectedPrefix.value = null
      }
      if (selectedSuffix.value && !suffixes.value.some((m) => m.modifierId === selectedSuffix.value.modifierId)) {
        selectedSuffix.value = null
      }
      await refreshPreview()
    }
  } finally {
    loadingModifiers.value = false
  }
}

function buildTargetsPayload() {
  return selectedTargets.value.map((entry) => ({
    groupId: entry.mod.groupId,
    affixType: entry.side,
    effectKey: entry.mod.effectKey,
    cnEffectKey: entry.mod.cnEffectKey || entry.mod.effectKey,
    enEffectKey: entry.mod.enEffectKey || entry.mod.effectKey,
    minTier: entry.minTier,
    labelCn: entry.mod.bestTierTextCn || entry.mod.cnEffectKey || entry.mod.effectKey,
    labelEn: entry.mod.bestTierText || entry.mod.enEffectKey || entry.mod.effectKey
  }))
}

async function refreshPreview() {
  if (!selectedBase.value || !selectedTargets.value.length) {
    previewResult.value = null
    return
  }
  const res = await electronApi.valuableBases.previewAltEstimate({
    baseId: selectedBase.value.baseId,
    baseNameCn: selectedBase.value.baseNameCn,
    baseNameEn: selectedBase.value.baseNameEn,
    minItemLevel: minItemLevel.value,
    targets: buildTargetsPayload()
  })
  previewResult.value = res?.success ? res.data : null
}

function onBaseChange() {
  selectedPrefix.value = null
  selectedSuffix.value = null
  previewResult.value = null
  void loadModifiers()
}

function onItemLevelChange() {
  void loadModifiers()
}

function setQuickItemLevel(lvl) {
  minItemLevel.value = lvl
  void loadModifiers()
}

function selectModifier(side, mod) {
  if (side === 'prefix') {
    selectedPrefix.value = selectedPrefix.value?.modifierId === mod.modifierId ? null : mod
    selectedPrefixMinTier.value = mod.bestTier || 1
  } else {
    selectedSuffix.value = selectedSuffix.value?.modifierId === mod.modifierId ? null : mod
    selectedSuffixMinTier.value = mod.bestTier || 1
  }
  void refreshPreview()
}

function clearSide(side) {
  if (side === 'prefix') selectedPrefix.value = null
  else selectedSuffix.value = null
  void refreshPreview()
}

function onTierChange(side, tier) {
  if (side === 'prefix') selectedPrefixMinTier.value = Number(tier) || 1
  else selectedSuffixMinTier.value = Number(tier) || 1
  void refreshPreview()
}

async function submit() {
  if (!selectedBase.value || !selectedTargets.value.length) return
  saving.value = true
  errorMessage.value = ''
  try {
    const res = await electronApi.valuableBases.saveCustomAltCombo({
      title: customTitle.value.trim(),
      note: customNote.value.trim() || '自定义关注改造组合',
      baseId: selectedBase.value.baseId,
      baseNameCn: selectedBase.value.baseNameCn,
      baseNameEn: selectedBase.value.baseNameEn,
      minItemLevel: minItemLevel.value,
      targets: buildTargetsPayload()
    })
    if (!res?.success) {
      errorMessage.value = res?.error?.message || '保存失败'
      return
    }
    emit('saved', res.data)
    emit('update:modelValue', false)
  } finally {
    saving.value = false
  }
}

watch(() => props.modelValue, (open) => {
  if (open) {
    errorMessage.value = ''
    modSearch.value = ''
    customTitle.value = ''
    customNote.value = ''
    selectedBaseId.value = ''
    selectedPrefix.value = null
    selectedSuffix.value = null
    previewResult.value = null
    prefixes.value = []
    suffixes.value = []
    void searchBases('')
  }
})
</script>

<style scoped lang="less">
.dialog-body > * { flex-shrink: 0; }
.dialog-body {
  max-height: calc(92vh - 136px);
  overflow-y: auto;
  padding: 2px 8px 2px 2px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-row {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  flex-wrap: wrap;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-field--grow {
  flex: 1 1 240px;
}

.form-field--ilvl {
  flex: 0 0 auto;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.full-width {
  width: 100%;
}

.base-option {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}

.base-option__name {
  font-weight: 500;
}

.base-option__en {
  font-size: 12px;
  color: var(--text-secondary);
  margin-right: auto;
}

.ilvl-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ilvl-presets {
  display: flex;
  gap: 4px;
}

.ilvl-chip {
  padding: 4px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;

  &:hover {
    color: var(--text-primary);
    border-color: var(--brand-color);
  }

  &.is-active {
    background: color-mix(in srgb, var(--brand-color) 18%, transparent);
    border-color: var(--brand-color);
    color: var(--text-primary);
    font-weight: 600;
  }
}

.modifier-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.modifier-picker__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mod-search-input {
  width: 220px;
}

.modifier-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.modifier-column {
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modifier-column__title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-base);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.modifier-list {
  max-height: 220px;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mod-item {
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;

  &:hover {
    background: var(--surface-hover);
  }

  &.is-selected {
    background: color-mix(in srgb, var(--brand-color) 14%, transparent);
    border-color: var(--brand-color);
  }
}

.mod-item__text {
  font-size: 12px;
  color: var(--text-primary);
  white-space: pre-line;
  line-height: 1.4;
}

.mod-item__meta {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-secondary);
}

.selected-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
}

.selected-targets {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.selected-target-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.selected-target-row__text {
  flex: 1 1 auto;
  font-size: 12px;
  color: var(--text-primary);
  white-space: pre-line;
}

.tier-select {
  width: 260px;
  flex: 0 0 auto;
}

.estimate-preview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-base);
}

.estimate-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.estimate-metric__label {
  font-size: 11px;
  color: var(--text-secondary);
}

.estimate-metric__value {
  font-size: 14px;
  color: var(--text-primary);
}

.mono-num {
  font-variant-numeric: tabular-nums;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 720px) {
  .modifier-columns {
    grid-template-columns: 1fr;
  }
  .estimate-preview {
    grid-template-columns: 1fr;
  }
}
</style>
