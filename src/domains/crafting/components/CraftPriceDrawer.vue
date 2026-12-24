<template>
  <el-drawer
    :model-value="modelValue"
    title="双服耗材行情与底材单价覆盖"
    size="min(760px, 94vw)"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="price-drawer-body">
      <!-- Snapshot Summary & Refresh Bar -->
      <div class="snapshot-bar">
        <div class="snapshot-meta">
          <el-tag size="small" type="info">
            {{ isInternational ? '国际服 · poe.ninja' : '国服 · 浮士德行情快照' }}
          </el-tag>
          <span v-if="snapshot.league" class="meta-text">赛季：<b>{{ snapshot.league }}</b></span>
          <span class="meta-text">汇率：<b>1 神圣石 ≈ {{ Math.round(optimizerStore.dcRate) }} 混沌石</b></span>
          <span v-if="snapshot.fetchedAt" class="meta-text">更新于 {{ formatDate(snapshot.fetchedAt) }}</span>
          <el-tag v-if="optimizerStore.overrideCount > 0" size="small" type="warning">
            已手动覆盖 {{ optimizerStore.overrideCount }} 项
          </el-tag>
        </div>

        <el-button
          size="small"
          type="primary"
          plain
          :loading="optimizerStore.pricesLoading"
          @click="handleRefreshPrices"
        >
          刷新实时行情
        </el-button>
      </div>

      <el-alert
        v-if="optimizerStore.priceError"
        :title="optimizerStore.priceError"
        type="error"
        show-icon
        :closable="false"
      />
      <el-alert
        v-else-if="snapshot.warning"
        :title="snapshot.warning"
        :type="snapshot.isolated ? 'warning' : 'info'"
        show-icon
        :closable="false"
      />

      <!-- Override Deviation Anomaly Guardrail (>5x or <0.2x vs live snapshot; hidden when clean) -->
      <section v-if="overrideAnomalies.length > 0" class="anomaly-guardrail">
        <div class="anomaly-header">
          <div class="anomaly-title-wrap">
            <span class="anomaly-badge">价格偏离提示</span>
            <span class="anomaly-summary">
              检测到 {{ overrideAnomalies.length }} 项手动覆盖价与最新行情偏离超过 5 倍，可能影响做装方案排序
            </span>
          </div>
          <el-button
            size="small"
            type="warning"
            plain
            :loading="clearingAllAnomalies"
            @click="clearAllAnomalousOverrides"
          >
            {{ overrideAnomalies.length > 1 ? '一键恢复全部行情价' : '一键恢复行情价' }}
          </el-button>
        </div>
        <div class="anomaly-list">
          <div
            v-for="item in overrideAnomalies"
            :key="item.resourceId"
            class="anomaly-row"
          >
            <div class="anomaly-row-main">
              <strong class="anomaly-item-name">{{ item.itemName }}</strong>
              <span class="anomaly-ratio-pill">偏离 {{ item.factor }}×</span>
              <span class="anomaly-detail">
                覆盖 <b>{{ formatChaosDetail(item.overrideChaos) }}</b> vs 行情 <b>{{ formatChaosDetail(item.marketChaosValue) }}</b>
                <template v-if="item.isLifeforce && item.direction === 'higher'">（命能按“单个”计价）</template>
              </span>
            </div>
            <el-button
              size="small"
              text
              type="warning"
              @click="clearOverride(item.resourceId)"
            >
              恢复行情价
            </el-button>
          </div>
        </div>
      </section>

      <!-- Base Cost Overrides Section -->
      <section class="base-override-section">
        <div class="section-head">
          <b>起手底材手填单价（可选，留空则由求解器自动评估或查市集）</b>
        </div>
        <div class="base-override-grid">
          <div class="base-input-item">
            <label>普通白底单价</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.clean.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="留空默认 0"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('clean', { amount: $event })"
              />
              <el-radio-group
                :model-value="optimizerStore.baseCostInputs.clean.unit"
                size="small"
                @update:model-value="optimizerStore.setBaseCostInput('clean', { unit: $event })"
              >
                <el-radio-button value="C">C</el-radio-button>
                <el-radio-button value="D">D</el-radio-button>
              </el-radio-group>
            </div>
          </div>

          <div class="base-input-item">
            <label>现成破裂底单价</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.fractured.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="留空自动估算"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('fractured', { amount: $event })"
              />
              <el-radio-group
                :model-value="optimizerStore.baseCostInputs.fractured.unit"
                size="small"
                @update:model-value="optimizerStore.setBaseCostInput('fractured', { unit: $event })"
              >
                <el-radio-button value="C">C</el-radio-button>
                <el-radio-button value="D">D</el-radio-button>
              </el-radio-group>
            </div>
          </div>

          <div class="base-input-item">
            <label>单势力起手底单价</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.influenced.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="留空自动对比"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('influenced', { amount: $event })"
              />
              <el-radio-group
                :model-value="optimizerStore.baseCostInputs.influenced.unit"
                size="small"
                @update:model-value="optimizerStore.setBaseCostInput('influenced', { unit: $event })"
              >
                <el-radio-button value="C">C</el-radio-button>
                <el-radio-button value="D">D</el-radio-button>
              </el-radio-group>
            </div>
          </div>

          <div class="base-input-item">
            <label>觉醒合装供体底单价</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.donor.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="双势力供体价"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('donor', { amount: $event })"
              />
              <el-radio-group
                :model-value="optimizerStore.baseCostInputs.donor.unit"
                size="small"
                @update:model-value="optimizerStore.setBaseCostInput('donor', { unit: $event })"
              >
                <el-radio-button value="C">C</el-radio-button>
                <el-radio-button value="D">D</el-radio-button>
              </el-radio-group>
            </div>
          </div>

          <div class="base-input-item">
            <label>每万奇术之尘折算 (C) · 重铸台</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.dustPer10k.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="默认 0（不计入总价）"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('dustPer10k', { amount: $event ?? 0 })"
              />
              <span class="unit-fixed-tag">C / 万尘</span>
            </div>
          </div>

          <div class="base-input-item">
            <label>每万金币折算 (C) · 重铸台</label>
            <div class="unit-input-row">
              <el-input-number
                :model-value="optimizerStore.baseCostInputs.goldPer10k.amount"
                :min="0"
                :precision="2"
                :controls="false"
                size="small"
                placeholder="默认 0（不计入总价）"
                class="num-input"
                @update:model-value="optimizerStore.setBaseCostInput('goldPer10k', { amount: $event ?? 0 })"
              />
              <span class="unit-fixed-tag">C / 万金</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Consumables Table Filter & Search -->
      <section class="consumable-section">
        <div class="filter-bar">
          <el-select v-model="categoryFilter" size="small" class="cat-select">
            <el-option label="全部耗材分类" value="all" />
            <el-option label="仅看手动覆盖" value="overrides" />
            <el-option
              v-for="cat in RESOURCE_CATEGORY_META"
              :key="cat.id"
              :label="cat.label"
              :value="cat.id"
            />
          </el-select>

          <el-input
            v-model="searchKeyword"
            size="small"
            clearable
            placeholder="搜索通货、秽生、精华、化石、命能、野兽名称或 ID..."
            class="search-box"
          />
        </div>

        <el-table :data="filteredRows" size="small" border max-height="460" class="price-table">
          <el-table-column label="耗材名称" min-width="175">
            <template #default="{ row }">
              <div class="res-cell">
                <img :src="resolveIcon(row.resourceId)" alt="" class="res-icon" />
                <div class="res-names">
                  <strong>{{ row.itemName }}</strong>
                  <small>{{ row.resourceId }}</small>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="当前生效单价 (混沌石)" width="158" align="right">
            <template #default="{ row }">
              <div class="price-cell-stack">
                <span v-if="row.chaosValue > 0" class="price-num">
                  {{ formatChaosAmount(row.chaosValue) }}
                </span>
                <span v-else class="price-missing">缺失</span>
                <small v-if="row.anomaly" class="anomaly-inline-hint">
                  偏离 {{ row.anomaly.factor }}× · 行情 {{ formatChaosDetail(row.anomaly.marketChaosValue) }}
                </small>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="98" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.isOverridden" size="small" type="warning">已覆盖</el-tag>
              <el-tag
                v-else-if="row.isVendorFallback"
                size="small"
                type="info"
                effect="plain"
                class="vendor-fallback-tag"
                data-testid="vendor-fallback-tag"
              >
                参考回退价
              </el-tag>
              <el-tag v-else-if="row.valid" size="small" type="success">实时</el-tag>
              <el-tag v-else size="small" type="info">未定价</el-tag>
            </template>
          </el-table-column>

          <el-table-column label="手动覆盖 (C)" width="215" align="right">
            <template #default="{ row }">
              <div v-if="row.resourceId === 'currency:chaos'" class="fixed-chaos-note">固定基准 1 C</div>
              <div v-else class="override-edit-row">
                <el-input-number
                  v-model="draftInputs[row.resourceId]"
                  :min="0.001"
                  :precision="3"
                  :controls="false"
                  size="small"
                  :placeholder="row.chaosValue > 0 ? String(Number(row.chaosValue.toFixed(2))) : '输入 C 单价'"
                  class="override-input"
                />
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :disabled="!(Number(draftInputs[row.resourceId]) > 0)"
                  @click="saveOverride(row.resourceId)"
                >
                  应用
                </el-button>
                <el-button
                  v-if="row.isOverridden"
                  size="small"
                  text
                  type="danger"
                  @click="clearOverride(row.resourceId)"
                >
                  还原
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </section>
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { currentServer } from '@/utils/serverContext.js'
import { useCraftOptimizerStore } from '../craftOptimizerStore.js'
import { getCurrencyIcon, materialIconSrc } from '../currencyIcons.js'
import {
  RESOURCE_CATEGORY_META,
  formatChaosAmount,
  formatDate,
  resourceCategoryKey
} from './craftLabels.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue'])

const optimizerStore = useCraftOptimizerStore()
const isInternational = currentServer.id === 'international'
const categoryFilter = ref('all')
const searchKeyword = ref('')
const draftInputs = reactive({})
const clearingAllAnomalies = ref(false)

const snapshot = computed(() => optimizerStore.priceSnapshot)
const overrideAnomalies = computed(() => optimizerStore.overrideAnomalies || [])
const anomalyById = computed(() => {
  const map = new Map()
  for (const item of overrideAnomalies.value) {
    if (item?.resourceId) map.set(item.resourceId, item)
  }
  return map
})

function formatChaosDetail(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n >= 10) return `${n.toFixed(1).replace(/\.0$/, '')} C`
  if (n >= 1) return `${n.toFixed(2).replace(/\.?0+$/, '')} C`
  return `${n.toFixed(4).replace(/\.?0+$/, '')} C`
}

const mergedRows = computed(() => {
  const byId = new Map()
  const overrides = snapshot.value?.overrides || {}

  for (const rec of (snapshot.value?.records || [])) {
    if (!rec?.resourceId) continue
    const isOverridden = Number(overrides[rec.resourceId]) > 0
    const rawSource = String(rec.priceSource || rec.source || '')
    byId.set(rec.resourceId, {
      resourceId: rec.resourceId,
      itemName: rec.itemName || rec.resourceName || rec.resourceId,
      chaosValue: isOverridden ? Number(overrides[rec.resourceId]) : (Number(rec.chaosValue) || 0),
      marketChaosValue: Number(rec.marketChaosValue) > 0 ? Number(rec.marketChaosValue) : null,
      valid: Boolean(rec.valid || isOverridden),
      isOverridden,
      isVendorFallback: !isOverridden && rawSource === 'vendor-fallback',
      anomaly: anomalyById.value.get(rec.resourceId) || null,
      category: resourceCategoryKey(rec.resourceId)
    })
  }

  for (const item of (optimizerStore.selectedPlan?.shoppingList || [])) {
    if (!item?.resourceId || byId.has(item.resourceId) || item.resourceId.startsWith('base:')) continue
    const ov = Number(overrides[item.resourceId])
    byId.set(item.resourceId, {
      resourceId: item.resourceId,
      itemName: item.resourceName || item.resourceId,
      chaosValue: ov > 0 ? ov : (Number(item.unitChaos) || 0),
      marketChaosValue: null,
      valid: ov > 0 || Number(item.unitChaos) > 0,
      isOverridden: ov > 0,
      isVendorFallback: !(ov > 0) && String(item.priceSource || '') === 'vendor-fallback',
      anomaly: anomalyById.value.get(item.resourceId) || null,
      category: resourceCategoryKey(item.resourceId)
    })
  }

  for (const [resourceId, value] of Object.entries(overrides)) {
    if (!byId.has(resourceId)) {
      byId.set(resourceId, {
        resourceId,
        itemName: anomalyById.value.get(resourceId)?.itemName || resourceId,
        chaosValue: Number(value) || 0,
        marketChaosValue: anomalyById.value.get(resourceId)?.marketChaosValue || null,
        valid: Number(value) > 0,
        isOverridden: true,
        isVendorFallback: false,
        anomaly: anomalyById.value.get(resourceId) || null,
        category: resourceCategoryKey(resourceId)
      })
    }
  }

  return [...byId.values()].sort((a, b) => {
    if (Boolean(a.anomaly) !== Boolean(b.anomaly)) return a.anomaly ? -1 : 1
    if (a.isOverridden !== b.isOverridden) return a.isOverridden ? -1 : 1
    return a.itemName.localeCompare(b.itemName, 'zh-CN')
  })
})

const filteredRows = computed(() => {
  const needle = searchKeyword.value.trim().toLocaleLowerCase('zh-CN')
  return mergedRows.value.filter((row) => {
    if (categoryFilter.value === 'overrides' && !row.isOverridden) return false
    if (categoryFilter.value !== 'all' && categoryFilter.value !== 'overrides' && row.category !== categoryFilter.value) {
      return false
    }
    if (!needle) return true
    return row.itemName.toLocaleLowerCase('zh-CN').includes(needle)
      || row.resourceId.toLocaleLowerCase('zh-CN').includes(needle)
  })
})

watch(() => props.modelValue, (open) => {
  if (open) {
    const overrides = snapshot.value?.overrides || {}
    for (const [id, val] of Object.entries(overrides)) {
      draftInputs[id] = Number(val)
    }
  }
})

function resolveIcon(resourceId) {
  return materialIconSrc(resourceId) || getCurrencyIcon(resourceId).fallbackSrc
}

async function handleRefreshPrices() {
  try {
    await optimizerStore.refreshPrices(true)
    ElMessage.success('耗材实时行情已更新')
  } catch (error) {
    ElMessage.error(error?.message || '刷新行情失败')
  }
}

async function saveOverride(resourceId) {
  const value = Number(draftInputs[resourceId])
  if (!(value > 0)) return
  try {
    await optimizerStore.setConsumablePriceOverride(resourceId, value)
    ElMessage.success('单价覆盖已保存')
  } catch (error) {
    ElMessage.error(error?.message || '保存单价覆盖失败')
  }
}

async function clearOverride(resourceId) {
  try {
    await optimizerStore.removeConsumablePriceOverride(resourceId)
    delete draftInputs[resourceId]
    ElMessage.success('已恢复默认实时行情')
  } catch (error) {
    ElMessage.error(error?.message || '移除覆盖失败')
  }
}

async function clearAllAnomalousOverrides() {
  const targets = overrideAnomalies.value.map((item) => item.resourceId).filter(Boolean)
  if (!targets.length) return
  clearingAllAnomalies.value = true
  try {
    for (const resourceId of targets) {
      await optimizerStore.removeConsumablePriceOverride(resourceId)
      delete draftInputs[resourceId]
    }
    ElMessage.success(`已将 ${targets.length} 项异常覆盖恢复为实时行情`)
  } catch (error) {
    ElMessage.error(error?.message || '批量恢复行情失败')
  } finally {
    clearingAllAnomalies.value = false
  }
}
</script>

<style scoped lang="less">
.price-drawer-body {
  display: grid;
  gap: 14px;
  color: var(--text-primary);
}

.vendor-fallback-tag {
  --el-tag-text-color: var(--text-secondary);
  --el-tag-border-color: var(--border-base);
  --el-tag-bg-color: var(--el-fill-color-extra-light);
}

.snapshot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.snapshot-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.meta-text {
  font-size: 12px;
  color: var(--text-regular);
  b { color: var(--brand-color); font-family: var(--font-numeric); }
}

.base-override-section,
.consumable-section {
  display: grid;
  gap: 10px;
  padding: 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.section-head b {
  font-size: 13px;
  color: var(--text-primary);
}

.base-override-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.base-input-item {
  display: grid;
  gap: 4px;
  label {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

.unit-input-row {
  display: flex;
  align-items: center;
  gap: 6px;
  .num-input { flex: 1; }
}

.unit-fixed-tag {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--surface-1);
  border: 1px solid var(--border-base);
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  .cat-select { width: 155px; }
  .search-box { flex: 1; min-width: 200px; }
}

.res-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.res-icon {
  width: 20px;
  height: 20px;
  object-fit: contain;
  flex-shrink: 0;
}

.res-names {
  display: grid;
  strong { font-size: 12.5px; color: var(--text-primary); }
  small { font-size: 10.5px; color: var(--text-secondary); font-family: var(--font-numeric); }
}

.price-cell-stack {
  display: grid;
  justify-items: end;
  gap: 2px;
}

.anomaly-guardrail {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning, #e6a23c) 45%, var(--border-base));
  background: color-mix(in srgb, var(--el-color-warning, #e6a23c) 8%, var(--surface-2));
}

.anomaly-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.anomaly-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.anomaly-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--el-color-warning-dark-2, #b88230);
  background: color-mix(in srgb, var(--el-color-warning, #e6a23c) 18%, transparent);
}

.anomaly-summary {
  font-size: 12px;
  color: var(--text-primary);
}

.anomaly-list {
  display: grid;
  gap: 6px;
}

.anomaly-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--surface-1);
  border: 1px solid var(--border-base);
}

.anomaly-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
  font-size: 12px;
}

.anomaly-item-name {
  color: var(--text-primary);
}

.anomaly-ratio-pill {
  padding: 0 5px;
  border-radius: 3px;
  font-size: 11px;
  font-family: var(--font-numeric);
  font-weight: 600;
  color: var(--el-color-warning-dark-2, #b88230);
  background: color-mix(in srgb, var(--el-color-warning, #e6a23c) 16%, transparent);
}

.anomaly-detail {
  color: var(--text-secondary);
  font-size: 11.5px;
  b {
    color: var(--text-primary);
    font-family: var(--font-numeric);
    font-weight: 600;
  }
}

.anomaly-inline-hint {
  font-size: 10.5px;
  line-height: 1.25;
  color: var(--el-color-warning-dark-2, #b88230);
  font-family: var(--font-numeric);
}

.price-num {
  font-family: var(--font-numeric);
  font-weight: 600;
  color: var(--brand-color);
}

.price-missing {
  font-size: 11px;
  color: var(--text-secondary);
}

.fixed-chaos-note {
  font-size: 11px;
  color: var(--text-secondary);
}

.override-edit-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  .override-input { width: 92px; }
}

@media (max-width: 600px) {
  .base-override-grid {
    grid-template-columns: 1fr;
  }
}
</style>
