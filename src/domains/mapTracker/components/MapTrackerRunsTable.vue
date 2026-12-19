<template>
  <!-- Tab 1: 每张图明细 -->
  <div v-if="mode === 'runs'" class="tab-panel">
    <el-table
      :data="runs"
      row-key="id"
      :expand-row-keys="expandedRunIds"
      max-height="380"
      stripe
      empty-text="所选时段暂无完成地图记录"
      aria-label="每张图刷图明细"
      @expand-change="onExpandChange"
    >
      <el-table-column type="expand" width="32">
        <template #default="{ row }">
          <MapTrackerRunLootList :run="row" />
        </template>
      </el-table-column>
      <el-table-column label="完成时间" min-width="100">
        <template #default="{ row }">
          <span class="mono-num muted nowrap">{{ formatDateTime(row.endedAt || row.startedAt) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="地图" min-width="108" show-overflow-tooltip>
        <template #default="{ row }">
          <div class="map-name-cell">
            <strong>{{ mapLabel(row.areaName) }}</strong>
            <el-tag v-if="row.mapTier != null" size="small" effect="plain">T{{ row.mapTier }}</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="用时" min-width="66" align="right" sortable :sort-by="row => row.activeDurationMs">
        <template #default="{ row }">
          <span class="mono-num">{{ formatDuration(row.activeDurationMs) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="掉落" min-width="66" align="right" sortable :sort-by="row => row.lootCount">
        <template #default="{ row }">
          <span class="mono-num">{{ row.lootCount }} 件</span>
        </template>
      </el-table-column>
      <el-table-column label="毛收益" min-width="80" align="right" sortable :sort-by="row => row.grossChaos">
        <template #default="{ row }">
          <span class="mono-num">
            {{ row.grossChaos > 0 ? formatMoney(row.grossChaos, moneyOpts({ autoSmallChaos: true })) : '—' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column v-if="hasAnyCost" label="成本" min-width="60" align="right">
        <template #default="{ row }">
          <span class="mono-num muted">
            {{ row.costChaos > 0 ? formatMoney(row.costChaos, moneyOpts({ autoSmallChaos: true })) : '0' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="净收益" min-width="82" align="right" sortable :sort-by="row => row.netChaos">
        <template #default="{ row }">
          <strong class="mono-num" :class="profitColorClass(row.netChaos)">
            {{ (row.grossChaos > 0 || row.costChaos > 0) ? formatMoney(row.netChaos, moneyOpts({ signed: true, autoSmallChaos: true })) : '—' }}
          </strong>
        </template>
      </el-table-column>
      <el-table-column label="门/死" min-width="54" align="center">
        <template #default="{ row }">
          <span class="mono-num muted">{{ row.portalsUsed || 1 }} / {{ row.deaths || 0 }}</span>
        </template>
      </el-table-column>
    </el-table>
  </div>

  <!-- Tab 2: 按地图汇总 -->
  <div v-else class="tab-panel">
    <el-table
      :data="mapGroups"
      max-height="380"
      stripe
      empty-text="所选时段暂无完成地图记录"
      aria-label="按地图统计对比"
    >
      <el-table-column label="地图名称" min-width="108" show-overflow-tooltip>
        <template #default="{ row }">
          <div class="map-name-cell">
            <strong>{{ mapLabel(row.name) }}</strong>
            <el-tag v-if="row.mapTier != null" size="small" effect="plain">T{{ row.mapTier }}</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="count" label="次数" min-width="66" align="right" sortable />
      <el-table-column label="总有效用时" min-width="96" align="right" sortable :sort-by="row => row.totalDurationMs">
        <template #default="{ row }">
          <span class="mono-num muted">{{ formatTotalDuration(row.totalDurationMs) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="均时/张" min-width="82" align="right" sortable :sort-by="row => row.averageDurationMs">
        <template #default="{ row }">
          <span class="mono-num">{{ formatDuration(row.averageDurationMs) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="均赚/张" min-width="86" align="right" sortable :sort-by="row => hasAnyCost ? row.avgNetChaos : row.avgGrossChaos">
        <template #default="{ row }">
          <strong class="mono-num" :class="profitColorClass(hasAnyCost ? row.avgNetChaos : row.avgGrossChaos)">
            {{ formatMoney(hasAnyCost ? row.avgNetChaos : row.avgGrossChaos, moneyOpts({ signed: hasAnyCost, autoSmallChaos: true })) }}
          </strong>
        </template>
      </el-table-column>
      <el-table-column label="时薪" min-width="78" align="right" sortable :sort-by="row => hasAnyCost ? row.netChaosPerHour : row.chaosPerHour">
        <template #default="{ row }">
          <span class="mono-num">
            {{ formatRatePerHour(hasAnyCost ? row.netChaosPerHour : row.chaosPerHour, moneyOpts()) }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="累计收益" min-width="94" align="right" sortable :sort-by="row => hasAnyCost ? row.netChaos : row.grossChaos">
        <template #default="{ row }">
          <strong class="mono-num" :class="profitColorClass(hasAnyCost ? row.netChaos : row.grossChaos)">
            {{ formatMoney(hasAnyCost ? row.netChaos : row.grossChaos, moneyOpts({ signed: hasAnyCost })) }}
          </strong>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { mapLabel } from '../../../../shared/mapTrackerLabels.js'
import MapTrackerRunLootList from './MapTrackerRunLootList.vue'
import {
  formatDateTime,
  formatDuration,
  formatMoney,
  formatRatePerHour,
  formatTotalDuration
} from '../formatters.js'

const props = defineProps({
  mode: { type: String, default: 'runs' },
  runs: { type: Array, default: () => [] },
  mapGroups: { type: Array, default: () => [] },
  expandedRunIds: { type: Array, default: () => [] },
  hasAnyCost: { type: Boolean, default: false },
  displayUnit: { type: String, default: 'chaos' },
  chaosPerDivine: { type: Number, default: 0 }
})

const emit = defineEmits(['update:expandedRunIds'])

const moneyOpts = (extra = {}) => ({
  unit: props.displayUnit,
  chaosPerDivine: props.chaosPerDivine,
  ...extra
})

function profitColorClass(value) {
  const num = Number(value) || 0
  if (num > 0) return 'profit-text'
  if (num < 0) return 'loss-text'
  return ''
}

function onExpandChange(_row, expandedRows) {
  emit('update:expandedRunIds', expandedRows.map((entry) => entry.id))
}
</script>

<style scoped lang="less">
.tab-panel {
  min-width: 0;
  width: 100%;

  :deep(.el-table) {
    width: 100%;
  }
}

@media (max-width: 950px) {
  .tab-panel :deep(.el-table .cell) {
    padding-inline: 4px;
    font-size: 12px;
  }
}

.map-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;

  strong {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.profit-text {
  color: var(--el-color-success);
}

.loss-text {
  color: var(--el-color-danger);
}

.muted {
  color: var(--text-secondary);
}

.nowrap {
  white-space: nowrap;
}
</style>
