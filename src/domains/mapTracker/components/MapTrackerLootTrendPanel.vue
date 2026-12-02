<template>
  <div class="tab-panel loot-trend-panel">
    <div class="trend-box">
      <div class="trend-header">
        <strong>时段趋势</strong>
        <div class="chart-mode-toggle">
          <button
            type="button"
            :class="{ selected: chartMetric === 'profit' }"
            @click="chartMetric = 'profit'"
          >
            收益
          </button>
          <button
            type="button"
            :class="{ selected: chartMetric === 'count' }"
            @click="chartMetric = 'count'"
          >
            张数
          </button>
        </div>
      </div>
      <div v-if="chartHasData" class="hour-chart" :aria-label="chartMetric === 'profit' ? '时段收益趋势' : '时段刷图张数趋势'">
        <div
          v-for="(bucket, index) in buckets"
          :key="bucket.start || index"
          class="hour"
          tabindex="0"
          :title="bucketTooltip(bucket)"
        >
          <span class="bar-value mono-num">{{ bucketBarLabel(bucket) }}</span>
          <span
            class="bar"
            :class="{ 'is-profit': chartMetric === 'profit' }"
            :style="{ height: `${Math.max(bucketValue(bucket) > 0 ? 4 : 0, (bucketValue(bucket) / chartPeak) * 86)}px` }"
          />
          <small class="mono-num">{{ index % labelInterval === 0 ? formatClockTime(bucket.start) : '' }}</small>
        </div>
      </div>
      <p v-else class="empty-state">
        {{ chartMetric === 'profit' ? '所选时段暂无已计价收益数据' : '所选时段暂无完成地图' }}
      </p>
    </div>

    <div class="loot-list-toolbar">
      <el-input
        v-model="lootSearch"
        size="small"
        clearable
        placeholder="搜索掉落物品名称..."
        class="loot-search"
      />
      <el-checkbox v-model="showExcludedLoot" size="small">显示已排除 / 低价过滤物品</el-checkbox>
    </div>

    <el-table
      :data="filteredLootItems"
      max-height="300"
      stripe
      empty-text="所选时段暂无入库物品记录"
      aria-label="汇总掉落物品价值榜"
    >
      <el-table-column label="物品" min-width="200">
        <template #default="{ row }">
          <div class="item-cell" :class="{ 'is-excluded': row.excluded, 'is-dust': row.filteredDust }">
            <img v-if="row.icon" :src="row.icon" class="item-icon" alt="" loading="lazy" />
            <div class="item-text">
              <span class="item-name">{{ itemDisplayName(row) }}</span>
              <span v-if="itemSubLabel(row)" class="item-sub">{{ itemSubLabel(row) }}</span>
            </div>
            <el-tag v-if="row.overridden" size="small" type="warning" effect="plain">改价</el-tag>
            <el-tag v-else-if="row.excluded" size="small" type="info" effect="plain">已排除</el-tag>
            <el-tag v-else-if="row.filteredDust" size="small" type="info" effect="plain">低价</el-tag>
            <el-tag v-else-if="row.confidence === 'unpriced'" size="small" type="info" effect="plain">未计价</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="quantity" label="数量" width="76" align="right" sortable>
        <template #default="{ row }">
          <span class="mono-num">×{{ row.quantity }}</span>
        </template>
      </el-table-column>
      <el-table-column label="单价" width="108" align="right" sortable :sort-by="row => row.unitChaos">
        <template #default="{ row }">
          <span class="mono-num muted">
            {{ row.unitChaos > 0 ? formatMoney(row.unitChaos, moneyOpts({ autoSmallChaos: true })) : '—' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="总价值" width="116" align="right" sortable :sort-by="row => row.totalChaos">
        <template #default="{ row }">
          <strong class="mono-num" :class="{ muted: row.excluded || row.filteredDust || row.totalChaos <= 0 }">
            {{ row.totalChaos > 0 ? formatMoney(row.totalChaos, moneyOpts({ autoSmallChaos: true })) : '—' }}
          </strong>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="120" align="right">
        <template #default="{ row }">
          <el-button link type="primary" size="small" @click="$emit('edit-price', row)">改价</el-button>
          <el-button link size="small" @click="$emit('toggle-excluded', row)">
            {{ row.excluded ? '恢复' : '排除' }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import {
  formatClockTime,
  formatMoney,
  itemDisplayName,
  itemSubLabel
} from '../formatters.js'

const props = defineProps({
  buckets: { type: Array, default: () => [] },
  items: { type: Array, default: () => [] },
  hasAnyCost: { type: Boolean, default: false },
  displayUnit: { type: String, default: 'chaos' },
  chaosPerDivine: { type: Number, default: 0 }
})

defineEmits(['edit-price', 'toggle-excluded'])

const chartMetric = ref('profit')
const lootSearch = ref('')
const showExcludedLoot = ref(false)

const moneyOpts = (extra = {}) => ({
  unit: props.displayUnit,
  chaosPerDivine: props.chaosPerDivine,
  ...extra
})

function bucketValue(bucket) {
  if (chartMetric.value === 'count') return Number(bucket.count) || 0
  return Math.max(0, Number(props.hasAnyCost ? bucket.netChaos : bucket.grossChaos) || 0)
}

const chartHasData = computed(() => props.buckets.some((bucket) => bucketValue(bucket) > 0))
const chartPeak = computed(() => Math.max(1, ...props.buckets.map((bucket) => bucketValue(bucket))))
const labelInterval = computed(() => Math.max(1, Math.ceil((props.buckets.length || 1) / 7)))

function bucketBarLabel(bucket) {
  const val = bucketValue(bucket)
  if (val <= 0) return ''
  if (chartMetric.value === 'count') return String(val)
  return formatMoney(val, moneyOpts({ autoSmallChaos: true }))
}

function bucketTooltip(bucket) {
  const timeText = `${formatClockTime(bucket.start)}—${formatClockTime(bucket.end)}`
  const profit = formatMoney(props.hasAnyCost ? bucket.netChaos : bucket.grossChaos, moneyOpts())
  return `${timeText} · ${bucket.count} 张 · ${profit} · 入库 ${bucket.loot} 件`
}

const filteredLootItems = computed(() => {
  const needle = lootSearch.value.trim().toLocaleLowerCase()
  return props.items.filter((item) => {
    if (!showExcludedLoot.value && (item.excluded || item.filteredDust)) return false
    if (!needle) return true
    return `${item.name} ${item.zhName} ${item.baseType}`.toLocaleLowerCase().includes(needle)
  })
})
</script>

<style scoped lang="less">
.loot-trend-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
  width: 100%;

  :deep(.el-table) {
    width: 100%;
  }
}

.trend-box {
  min-width: 0;
  overflow: hidden;
  padding: 12px 14px;
  border: 1px solid var(--border-base);
  border-radius: 9px;
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.trend-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
}

.chart-mode-toggle {
  display: inline-flex;
  gap: 4px;

  button {
    border: 1px solid var(--border-base);
    background: transparent;
    color: var(--text-secondary);
    border-radius: 5px;
    padding: 3px 10px;
    font: inherit;
    font-size: 12px;
    cursor: pointer;

    &.selected {
      border-color: var(--brand-color, #b08b4c);
      background: rgba(176, 139, 76, 0.18);
      color: var(--text-primary);
    }
  }
}

.hour-chart {
  height: 132px;
  display: flex;
  align-items: flex-end;
  gap: 5px;
  padding-top: 8px;
}

.hour {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  min-width: 0;
  gap: 4px;
}

.bar {
  display: block;
  width: 100%;
  max-width: 28px;
  border-radius: 3px 3px 0 0;
  background: linear-gradient(180deg, #c3a26a, #88724d);

  &.is-profit {
    background: linear-gradient(180deg, #67c23a, #418523);
  }
}

.bar-value {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  max-width: 100%;
  text-overflow: ellipsis;
}

.hour small {
  height: 14px;
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.empty-state {
  margin: 0;
  padding: 26px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.loot-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.loot-search {
  width: min(240px, 100%);
}

.item-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;

  &.is-excluded,
  &.is-dust {
    opacity: 0.56;
  }
}

.item-icon {
  width: 22px;
  height: 22px;
  object-fit: contain;
  flex-shrink: 0;
}

.item-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.item-name {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-sub {
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--text-secondary);
}

@media (max-width: 640px) {
  .loot-search {
    width: 100%;
  }
}
</style>
