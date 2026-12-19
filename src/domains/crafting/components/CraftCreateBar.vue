<template>
  <el-card class="create-bar-card" :class="{ 'is-collapsed': collapsed && store.session }">
    <template #header>
      <div class="create-header">
        <div class="create-title">
          <b>起手底材</b>
          <span v-if="selectedBase" class="selected-base-pill">
            {{ selectedBase.categoryPath.join(' / ') }} · 需求 Lv.{{ selectedBase.requiredLevel }}
          </span>
        </div>
        <div class="create-header-actions">
          <el-button type="primary" plain @click="emit('open-import')">导入游戏装备</el-button>
          <el-button
            v-if="store.session"
            size="small"
            text
            @click="collapsed = !collapsed"
          >
            {{ collapsed ? '展开新建栏' : '收起新建栏' }}
          </el-button>
        </div>
      </div>
    </template>

    <div v-show="!collapsed || !store.session" class="create-body">
      <div class="create-main-row">
        <div class="field field-category">
          <label>分类</label>
          <el-cascader
            v-model="baseCategoryPath"
            :options="baseCategoryOptions"
            clearable
            placeholder="全部分类"
            @change="categoryChanged"
          />
        </div>

        <div class="field field-base">
          <label>底材</label>
          <el-select
            v-model="form.baseId"
            filterable
            remote
            placeholder="输入底材名称搜索"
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
              <small class="option-sub">{{ base.categoryPath.join(' / ') }}</small>
            </el-option>
          </el-select>
        </div>

        <div class="field field-num">
          <label>物品等级</label>
          <el-input-number v-model="form.itemLevel" :min="minItemLevel" :max="100" controls-position="right" />
        </div>

        <div v-if="supportsQuality" class="field field-num">
          <label>初始品质 (%)</label>
          <el-input-number v-model="form.quality" :min="0" :max="30" controls-position="right" />
        </div>

        <div class="field field-submit">
          <el-button type="primary" :disabled="!canCreate" :loading="creating" @click="createItem">
            创建底材
          </el-button>
        </div>
      </div>

      <div class="variant-row">
        <div class="variant-kind-group">
          <label>底材变体</label>
          <el-radio-group v-model="form.variantKind" size="small">
            <el-radio-button value="normal">普通</el-radio-button>
            <el-radio-button value="influenced" :disabled="!allowsVariant('influenced')">势力</el-radio-button>
            <el-radio-button value="fractured" :disabled="!allowsVariant('fractured')">破裂</el-radio-button>
            <el-radio-button value="synthesized" :disabled="!allowsVariant('synthesized')">追忆</el-radio-button>
          </el-radio-group>
        </div>

        <el-button size="small" text @click="showAdvanced = !showAdvanced">
          {{ showAdvanced ? '收起高级设置' : '高级设置（随机种子）' }}
        </el-button>
      </div>

      <!-- Influenced variant options -->
      <div v-if="form.variantKind === 'influenced'" class="variant-detail-box">
        <label>选择势力（1–2 种）</label>
        <el-select
          v-model="form.influences"
          multiple
          :multiple-limit="2"
          placeholder="选择 1 或 2 种势力"
          class="influence-select"
        >
          <el-option
            v-for="opt in INFLUENCE_OPTIONS"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          />
        </el-select>
      </div>

      <!-- Fractured variant options -->
      <div v-if="form.variantKind === 'fractured'" class="variant-detail-box fractured-box">
        <div class="fractured-controls">
          <div class="field-grow">
            <label>搜索并选择破裂词缀（按当前底材与物等筛选）</label>
            <el-select
              v-model="form.fracturedTierId"
              filterable
              remote
              clearable
              :loading="loadingFracturedPool"
              :remote-method="searchFracturedTiers"
              placeholder="输入词缀关键词（如 生命、抗性、life）"
              class="fractured-select"
              @focus="ensureFracturedPoolLoaded"
            >
              <el-option
                v-for="tier in fracturedCandidates"
                :key="tier.id"
                :label="`[${tier.affixType === 'prefix' ? '前' : '后'}] T${tier.tier} ${tier.name} · ${tier.text}`"
                :value="tier.id"
              >
                <div class="fractured-option">
                  <span class="fractured-option-tag" :class="tier.affixType">
                    {{ tier.affixType === 'prefix' ? '前' : '后' }} T{{ tier.tier }}
                  </span>
                  <span class="fractured-option-text">{{ tier.text }}</span>
                  <small class="fractured-option-lvl">Lv.{{ tier.requiredLevel }}</small>
                </div>
              </el-option>
            </el-select>
          </div>
          <div class="field-rarity">
            <label>初始稀有度</label>
            <el-radio-group v-model="form.fracturedRarity" size="small">
              <el-radio-button value="rare">稀有</el-radio-button>
              <el-radio-button value="magic">魔法</el-radio-button>
            </el-radio-group>
          </div>
        </div>
        <small v-if="!form.baseId" class="hint-text">请先选择底材，再搜索该底材可用的破裂词缀。</small>
      </div>

      <!-- Synthesized variant options -->
      <div v-if="form.variantKind === 'synthesized'" class="variant-detail-box">
        <label>追忆自定义隐式（每行 1 条，最多 3 条）</label>
        <el-input
          v-model="form.synthesizedText"
          type="textarea"
          :rows="2"
          placeholder="例如：&#10;最大生命提高 6%&#10;+1 最大狂怒球"
        />
      </div>

      <!-- Advanced settings: optional RNG seed -->
      <div v-if="showAdvanced" class="advanced-box">
        <label>自定义随机种子（留空则使用真随机）</label>
        <div class="seed-row">
          <el-input
            v-model="form.seedText"
            clearable
            placeholder="留空 = 真随机；输入正整数可复现固定随机序列"
            class="seed-input"
          />
          <el-button size="small" @click="randomizeSeed">填入随机种子</el-button>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { electronApi } from '@/api/electron.js'
import { useCraftingStore } from '../craftingStore.js'
import { INFLUENCE_OPTIONS } from './craftLabels.js'

const emit = defineEmits(['created', 'open-import', 'error'])

const store = useCraftingStore()
const collapsed = ref(false)
const showAdvanced = ref(false)
const creating = ref(false)
const selectedBase = ref(null)
const baseCategoryPath = ref([])
const baseQuery = reactive({ category: '', itemClass: '', query: '' })

const form = reactive({
  baseId: '',
  itemLevel: 86,
  quality: 20,
  variantKind: 'normal',
  influences: [],
  fracturedTierId: '',
  fracturedRarity: 'rare',
  synthesizedText: '',
  seedText: ''
})

const loadingFracturedPool = ref(false)
const fracturedCandidates = ref([])
let baseSearchTimer = null
let fracturedTimer = null
let fracturedReqId = 0

const categoryOptions = (items = []) => items.map((item) => ({
  value: item.itemClass || item.name,
  label: `${item.name} (${item.count})`,
  ...(item.children?.length ? { children: categoryOptions(item.children) } : {})
}))
const baseCategoryOptions = computed(() => categoryOptions(store.categories))

const minItemLevel = computed(() => Math.max(1, Number(selectedBase.value?.requiredLevel || 1)))
const supportsQuality = computed(() => {
  if (!selectedBase.value) return true
  return selectedBase.value.qualityType && selectedBase.value.qualityType !== 'none'
})

function allowsVariant(kind) {
  if (!selectedBase.value?.allowedVariants) return true
  return selectedBase.value.allowedVariants.includes(kind)
}

const parsedSynthesizedImplicits = computed(() => (
  String(form.synthesizedText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
))

const canCreate = computed(() => {
  if (!form.baseId) return false
  if (form.variantKind === 'influenced' && !form.influences.length) return false
  if (form.variantKind === 'fractured' && !form.fracturedTierId) return false
  if (form.variantKind === 'synthesized' && !parsedSynthesizedImplicits.value.length) return false
  return true
})

watch(() => [form.baseId, form.itemLevel, form.variantKind], ([baseId, , kind]) => {
  if (kind === 'fractured' && baseId) {
    void loadFracturedTiers('')
  }
})

onBeforeUnmount(() => {
  clearTimeout(baseSearchTimer)
  clearTimeout(fracturedTimer)
})

async function loadBases() {
  await store.searchBases({ ...baseQuery, page: 1, pageSize: 100 })
}

async function categoryChanged(path = []) {
  clearTimeout(baseSearchTimer)
  baseQuery.category = String(path?.[0] || '')
  baseQuery.itemClass = String(path?.length > 1 ? path.at(-1) : '')
  form.baseId = ''
  form.fracturedTierId = ''
  selectedBase.value = null
  fracturedCandidates.value = []
  await loadBases()
}

function searchBaseByName(query) {
  baseQuery.query = String(query || '')
  clearTimeout(baseSearchTimer)
  baseSearchTimer = setTimeout(() => { void loadBases() }, 180)
}

function selectBase(id) {
  selectedBase.value = store.bases.find((entry) => entry.id === id) || null
  form.fracturedTierId = ''
  fracturedCandidates.value = []
  if (selectedBase.value) {
    if (form.itemLevel < selectedBase.value.requiredLevel) {
      form.itemLevel = selectedBase.value.requiredLevel
    }
    if (selectedBase.value.qualityType === 'none') {
      form.quality = 0
    } else if (form.quality === 0) {
      form.quality = 20
    }
    if (form.variantKind !== 'normal' && !allowsVariant(form.variantKind)) {
      form.variantKind = 'normal'
    }
  }
}

async function loadFracturedTiers(query = '') {
  if (!form.baseId) {
    fracturedCandidates.value = []
    return
  }
  const reqId = ++fracturedReqId
  loadingFracturedPool.value = true
  try {
    const result = await electronApi.crafting.searchModifierCatalog({
      baseId: form.baseId,
      itemLevel: form.itemLevel,
      query
    })
    if (reqId !== fracturedReqId) return
    const baseGroup = (result?.groups ?? []).find((g) => g.id === 'base')
    const tiers = []
    for (const side of ['prefix', 'suffix']) {
      for (const family of (baseGroup?.[side] ?? [])) {
        for (const tier of (family.tiers ?? [])) {
          if (!tier.available) continue
          tiers.push({
            id: tier.id,
            tier: tier.tier,
            name: tier.displayName || tier.name || tier.modifierDisplayName || tier.modifierName || family.displayName || family.name,
            text: tier.displayText || tier.text,
            affixType: family.affixType,
            requiredLevel: tier.requiredLevel
          })
        }
      }
    }
    fracturedCandidates.value = tiers.slice(0, 120)
  } catch {
    if (reqId === fracturedReqId) fracturedCandidates.value = []
  } finally {
    if (reqId === fracturedReqId) loadingFracturedPool.value = false
  }
}

function ensureFracturedPoolLoaded() {
  if (!fracturedCandidates.value.length && form.baseId) {
    void loadFracturedTiers('')
  }
}

function searchFracturedTiers(query) {
  clearTimeout(fracturedTimer)
  fracturedTimer = setTimeout(() => { void loadFracturedTiers(query) }, 200)
}

function randomizeSeed() {
  form.seedText = String(Math.floor(Math.random() * 0x7fffffff) || 1)
}

function buildVariantPayload() {
  if (form.variantKind === 'influenced') {
    return { kind: 'influenced', influences: [...form.influences], fracturedTierId: null, implicits: [] }
  }
  if (form.variantKind === 'fractured') {
    return { kind: 'fractured', influences: [], fracturedTierId: form.fracturedTierId, implicits: [] }
  }
  if (form.variantKind === 'synthesized') {
    return { kind: 'synthesized', influences: [], fracturedTierId: null, implicits: parsedSynthesizedImplicits.value }
  }
  return { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
}

async function createItem() {
  if (!canCreate.value || creating.value) return
  creating.value = true
  try {
    const seedTrimmed = String(form.seedText || '').trim()
    const parsedSeed = seedTrimmed ? Math.max(1, Math.min(2147483647, Math.trunc(Number(seedTrimmed)))) : undefined
    const payload = {
      baseId: form.baseId,
      itemLevel: form.itemLevel,
      quality: supportsQuality.value ? form.quality : 0,
      variant: buildVariantPayload(),
      ...(form.variantKind === 'fractured' ? { rarity: form.fracturedRarity } : {}),
      ...(Number.isInteger(parsedSeed) && parsedSeed > 0 ? { seed: parsedSeed } : {})
    }
    const view = await store.createSession(payload)
    collapsed.value = true
    emit('created', view)
  } catch (error) {
    emit('error', error?.message || '无法创建装备')
  } finally {
    creating.value = false
  }
}

defineExpose({ loadBases, setCollapsed: (val) => { collapsed.value = Boolean(val) } })
</script>

<style scoped lang="less">
.create-bar-card {
  &.is-collapsed :deep(.el-card__body) { display: none; }
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; }
}
.create-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.create-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.selected-base-pill {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
}
.create-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.create-body {
  display: grid;
  gap: 10px;
}
.create-main-row {
  display: grid;
  grid-template-columns: minmax(170px, 1fr) minmax(220px, 1.5fr) 115px 115px auto;
  gap: 10px;
  align-items: end;
}
.field {
  display: grid;
  gap: 4px;
  label {
    font-size: 12px;
    color: var(--text-secondary);
  }
  :deep(.el-cascader),
  :deep(.el-select),
  :deep(.el-input-number) {
    width: 100%;
  }
}
.field-submit {
  align-self: end;
}
.option-sub {
  float: right;
  margin-left: 12px;
  color: var(--text-secondary);
  font-size: 11px;
}
.variant-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.variant-kind-group {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  label {
    font-size: 12px;
    color: var(--text-secondary);
  }
}
.variant-detail-box,
.advanced-box {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
  label {
    font-size: 12px;
    color: var(--text-secondary);
  }
}
.influence-select,
.fractured-select {
  width: 100%;
}
.fractured-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  align-items: end;
}
.field-grow,
.field-rarity {
  display: grid;
  gap: 4px;
}
.fractured-option {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 680px;
}
.fractured-option-tag {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  &.prefix { background: rgba(98, 148, 224, 0.2); color: #7bb2f7; }
  &.suffix { background: rgba(214, 152, 92, 0.2); color: #e2ad6c; }
}
.fractured-option-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fractured-option-lvl {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 11px;
}
.seed-row {
  display: flex;
  gap: 8px;
  align-items: center;
  .seed-input { max-width: 340px; }
}
.hint-text {
  font-size: 11px;
  color: var(--text-secondary);
}

@media (max-width: 1020px) {
  .create-main-row {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .field-category, .field-base { grid-column: span 2; }
  .field-submit { grid-column: -2 / -1; }
}
@media (max-width: 650px) {
  .field-category, .field-base, .field-submit { grid-column: auto; }
  .create-main-row,
  .fractured-controls {
    grid-template-columns: 1fr;
  }
}
</style>
