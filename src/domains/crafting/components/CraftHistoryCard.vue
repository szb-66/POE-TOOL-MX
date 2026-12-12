<template>
  <el-card class="history-card">
    <el-tabs v-model="activeSubTab" class="history-tabs">
      <!-- Tab 1: Pure Exact Quantity Cost Bill -->
      <el-tab-pane :label="`消耗账单 (${totalCostTypes})`" name="costs">
        <div v-if="groupedCosts.length" class="bill-container">
          <div class="bill-summary-bar">
            <span>共消耗 <b>{{ totalCostTypes }}</b> 类材料，累计 <b>{{ totalCostUnits }}</b> 份</span>
            <small>按精确数量统计，自由编辑操作不计入消耗</small>
          </div>
          <div v-for="group in groupedCosts" :key="group.id" class="bill-group">
            <h4 class="bill-group-title">{{ group.label }}</h4>
            <div class="bill-items">
              <div v-for="entry in group.items" :key="entry.resourceId" class="bill-row">
                <img
                  v-if="entry.iconSrc"
                  :src="entry.iconSrc"
                  :alt="entry.resourceName"
                  class="bill-icon"
                />
                <span class="bill-name">{{ entry.resourceName }}</span>
                <b class="bill-amount">× {{ entry.amount }}</b>
              </div>
            </div>
          </div>
        </div>
        <el-empty v-else description="暂无材料消耗记录" :image-size="44" />
      </el-tab-pane>

      <!-- Tab 2: Snapshots / Restore Points -->
      <el-tab-pane :label="`快照书签 (${store.snapshots.length})`" name="snapshots">
        <div class="snapshot-create-row">
          <el-input
            v-model="snapshotName"
            size="small"
            clearable
            placeholder="输入快照备注名（如 锁前胚子 / 准备揭露）"
            @keyup.enter="createSnapshot"
          />
          <el-button size="small" type="primary" :loading="savingSnapshot" @click="createSnapshot">
            保存快照
          </el-button>
        </div>

        <div v-if="store.snapshots.length" class="snapshot-list">
          <article v-for="snap in store.snapshots" :key="snap.id" class="snapshot-row">
            <div class="snapshot-info">
              <div class="snapshot-title-line">
                <span class="rarity-dot" :class="`rarity-${snap.rarity || 'normal'}`" />
                <b>{{ snap.name }}</b>
                <small>{{ formatShortTime(snap.createdAt) }}</small>
              </div>
              <div class="snapshot-meta">
                <span>{{ rarityLabel(snap.rarity) }} · 物等 {{ snap.itemLevel }} · {{ snap.affixCount }} 词缀</span>
                <p v-if="snap.summary">{{ snap.summary }}</p>
              </div>
            </div>
            <div class="snapshot-actions">
              <el-button size="small" type="primary" plain :disabled="store.applying" @click="restore(snap)">
                回档
              </el-button>
              <el-button size="small" type="danger" text @click="remove(snap)">
                删除
              </el-button>
            </div>
          </article>
        </div>
        <el-empty v-else description="尚未保存快照；可在关键节点存档对比不同做装路线" :image-size="44" />
      </el-tab-pane>

      <!-- Tab 3: Step History -->
      <el-tab-pane :label="`步骤历史 (${store.historyCount})`" name="history">
        <div v-if="reversedHistory.length" class="history-scroll">
          <el-timeline>
            <el-timeline-item
              v-for="record in reversedHistory"
              :key="record.step"
              :timestamp="`步骤 ${record.step}`"
              :type="timelineType(record)"
            >
              <div class="step-head">
                <b>{{ record.displayActionName || record.actionName }}</b>
                <el-tag v-if="record.operation === 'manual-edit'" size="small" type="info">自由编辑</el-tag>
                <el-tag v-else-if="record.operation === 'restore-snapshot'" size="small" type="warning">快照回档</el-tag>
              </div>
              <p class="step-summary">{{ record.summary }}</p>
              <small v-if="record.costs?.length" class="step-cost">消耗：{{ formatCosts(record.costs) }}</small>
              <small v-if="record.removedModifier">移除：{{ affixText(record.removedModifier) }}</small>
              <small v-if="record.addedModifier">添加：{{ affixText(record.addedModifier) }}</small>
              <small v-if="record.addedInfluenceModifier">新增势力词缀：{{ affixText(record.addedInfluenceModifier) }}</small>
              <small v-if="record.upgradedFrom">
                统御升阶：{{ affixText(record.upgradedFrom) }} → {{ affixText(record.upgradedTo) }}
              </small>
              <small v-if="record.selectedModifier">揭露结果：{{ affixText(record.selectedModifier) }}</small>
              <small v-if="record.fracturedModifier">破裂锁定：{{ affixText(record.fracturedModifier) }}</small>
              <small v-if="record.corruptionOutcomeLabel">瓦尔结果：{{ record.corruptionOutcomeLabel }}</small>
              <small v-if="record.corruptedImplicit">腐化隐式：{{ affixText(record.corruptedImplicit) }}</small>
              <small v-if="record.conflict">
                冲突结果：{{ eldritchSourceLabel(record.conflict.upgradeSource) }}升级，{{ eldritchSourceLabel(record.conflict.downgradeSource) }}降级
              </small>
              <small v-if="record.fossils?.length">化石：{{ record.fossils.map((f) => f.name).join(' + ') }}</small>
              <small v-if="record.qualityChange">品质：{{ record.qualityChange.before }}% → {{ record.qualityChange.after }}%</small>
              <small v-if="record.socketChange">孔色：{{ record.socketChange.before }} → {{ record.socketChange.after }}</small>
              <small v-if="record.linkChange">连接：{{ record.linkChange.before }} → {{ record.linkChange.after }}</small>
            </el-timeline-item>
          </el-timeline>
        </div>
        <el-empty v-else description="尚未进行制作操作" :image-size="44" />
      </el-tab-pane>
    </el-tabs>
  </el-card>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { getCurrencyIcon } from '../currencyIcons.js'
import {
  RESOURCE_CATEGORY_META,
  affixText,
  eldritchSourceLabel,
  formatCosts,
  formatShortTime,
  rarityLabel,
  resourceCategoryKey
} from './craftLabels.js'

const store = useCraftingStore()
const activeSubTab = ref('costs')
const snapshotName = ref('')
const savingSnapshot = ref(false)

const reversedHistory = computed(() => [...(store.historySummary ?? [])].reverse())

const totalCostTypes = computed(() => store.costTotals.length)
const totalCostUnits = computed(() => store.costTotals.reduce((sum, item) => sum + (Number(item.amount) || 0), 0))

const groupedCosts = computed(() => {
  const buckets = new Map()
  for (const entry of store.costTotals) {
    const catId = resourceCategoryKey(entry.resourceId)
    const list = buckets.get(catId) ?? []
    const icon = entry.resourceId?.startsWith('currency:') || entry.resourceId?.startsWith('eldritch:') || entry.resourceId?.startsWith('influence:') || entry.resourceId?.startsWith('veiled:')
      ? getCurrencyIcon(entry.resourceId)
      : null
    list.push({
      ...entry,
      iconSrc: icon?.src || icon?.fallbackSrc || ''
    })
    buckets.set(catId, list)
  }
  return RESOURCE_CATEGORY_META
    .filter((cat) => buckets.has(cat.id))
    .map((cat) => ({
      id: cat.id,
      label: cat.label,
      items: buckets.get(cat.id).sort((a, b) => b.amount - a.amount)
    }))
})

function timelineType(record) {
  if (record.operation === 'manual-edit') return 'info'
  if (record.operation === 'restore-snapshot') return 'warning'
  return 'primary'
}

async function createSnapshot() {
  if (savingSnapshot.value) return
  savingSnapshot.value = true
  try {
    const label = snapshotName.value.trim() || `快照 #${store.snapshots.length + 1}`
    await store.saveSnapshot(label)
    snapshotName.value = ''
    ElMessage.success(`已保存快照「${label}」`)
  } catch (error) {
    ElMessage.error(error?.message || '保存快照失败')
  } finally {
    savingSnapshot.value = false
  }
}

async function restore(snap) {
  try {
    await store.restoreSnapshot(snap.id)
    ElMessage.success(`已回档至快照「${snap.name}」`)
  } catch (error) {
    ElMessage.error(error?.message || '回档快照失败')
  }
}

async function remove(snap) {
  try {
    await store.deleteSnapshot(snap.id)
  } catch (error) {
    ElMessage.error(error?.message || '删除快照失败')
  }
}
</script>

<style scoped lang="less">
.history-card {
  :deep(.el-card__body) { padding: 8px 14px 12px; }
}
.history-tabs :deep(.el-tabs__header) {
  margin-bottom: 10px;
}

/* Cost Bill */
.bill-container {
  display: grid;
  gap: 10px;
  max-height: 360px;
  overflow: auto;
  padding-right: 4px;
}
.bill-summary-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 5px;
  background: var(--el-fill-color-light);
  font-size: 12px;
  b { color: var(--brand-color); font-family: var(--font-numeric); }
  small { color: var(--text-secondary); font-size: 11px; }
}
.bill-group-title {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 600;
}
.bill-items {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.bill-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 5px;
  background: var(--el-fill-color-extra-light);
  font-size: 12px;
}
.bill-icon {
  width: 20px;
  height: 20px;
  object-fit: contain;
  flex-shrink: 0;
}
.bill-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bill-amount {
  flex-shrink: 0;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

/* Snapshots */
.snapshot-create-row {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}
.snapshot-list {
  display: grid;
  gap: 7px;
  max-height: 320px;
  overflow: auto;
  padding-right: 4px;
}
.snapshot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
}
.snapshot-info {
  min-width: 0;
  flex: 1;
  display: grid;
  gap: 3px;
}
.snapshot-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  small { color: var(--text-secondary); font-size: 11px; font-family: var(--font-numeric); }
}
.rarity-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  &.rarity-normal { background: #a8a8a0; }
  &.rarity-magic { background: #7498ff; }
  &.rarity-rare { background: #e8c766; }
}
.snapshot-meta {
  font-size: 11px;
  color: var(--text-secondary);
  p { margin: 2px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
.snapshot-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* Step history */
.history-scroll {
  max-height: 360px;
  overflow: auto;
  padding-right: 6px;
}
.step-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.step-summary {
  margin: 3px 0;
  font-size: 12px;
  color: var(--text-regular);
}
.step-cost {
  color: var(--brand-color) !important;
}
.history-card :deep(.el-timeline-item__content) {
  small { display: block; margin-top: 2px; color: var(--text-secondary); font-size: 11px; }
}

@media (max-width: 650px) {
  .bill-items { grid-template-columns: 1fr; }
}
</style>
