<template>
  <section class="mapping-dashboard" :class="{ collapsed: !store.enabled }" aria-label="刷图数据大盘">
    <header class="dashboard-header">
      <div class="header-title">
        <h2>今日刷图</h2>
        <template v-if="store.enabled">
          <span v-if="store.isInternational && store.chaosPerDivine > 0" class="rate-pill mono-num">
            1 D ≈ {{ Math.round(store.chaosPerDivine) }} C
            <small v-if="priceUpdatedAge">· {{ priceUpdatedAge }}</small>
          </span>
          <span v-else-if="store.isInternational" class="rate-pill is-warning">
            {{ store.valuation.league ? '行情未拉取' : '未选赛季' }}
          </span>
          <span v-else class="rate-pill is-muted" :title="store.priceStatus.reason">
            {{ store.chaosPerDivine > 0 ? `自定义汇率 1 D = ${Math.round(store.chaosPerDivine)} C` : '国服行情预留 · 支持自定义单价' }}
          </span>
          <el-button
            v-if="store.isInternational"
            size="small"
            text
            :icon="Refresh"
            :loading="store.refreshingPrices"
            @click="onRefreshPrices"
          >
            刷新行情
          </el-button>
        </template>
        <p v-else class="collapsed-hint">开启后自动记录每张图耗时、自动入库掉落归属与刷图收益效率。</p>
      </div>

      <div class="header-actions">
        <template v-if="store.enabled">
          <div class="range-segmented" role="group" aria-label="统计时间范围">
            <button
              v-for="option in rangeOptions"
              :key="option.key"
              type="button"
              :class="{ selected: selectedRange === option.key }"
              :aria-pressed="selectedRange === option.key"
              @click="selectedRange = option.key"
            >
              {{ option.label }}
            </button>
          </div>

          <el-radio-group
            :model-value="store.displayUnit"
            size="small"
            class="unit-switch"
            @change="onUnitChange"
          >
            <el-radio-button value="divine">D</el-radio-button>
            <el-radio-button value="chaos">C</el-radio-button>
          </el-radio-group>

          <el-button
            size="small"
            :type="store.paused ? 'warning' : 'default'"
            plain
            :disabled="store.busy"
            @click="togglePause"
          >
            {{ store.paused ? '继续计时' : '暂停' }}
          </el-button>
          <el-button size="small" :disabled="store.busy" @click="onStartNewSession">
            新轮次
          </el-button>
        </template>

        <el-button size="small" @click="$emit('configure')">刷图设置</el-button>
        <el-button size="small" @click="$emit('history')">历史战绩</el-button>
        <el-switch
          :model-value="store.enabled"
          :disabled="store.busy"
          active-text="地图追踪"
          @change="enable"
        />
      </div>
    </header>

    <template v-if="store.enabled">
      <MapTrackerLiveStrip
        :panel="panel"
        :active-run-summary="activeRunSummary"
        :recent-run-summary="recentRunSummary"
        :paused="store.paused"
        :loot-enabled="Boolean(store.snapshot.settings?.enhancements?.loot)"
        :has-any-cost="hasAnyCost"
        :range-prefix="rangePrefix"
        :range-subtitle="rangeRangeSubtitle"
        :display-unit="store.displayUnit"
        :chaos-per-divine="store.chaosPerDivine"
        @focus-run="focusRunDetail"
        @select-tab="activeTab = $event"
      />

      <!-- 三页签精炼工作区 -->
      <div class="workspace-tabs">
        <div class="tabs-bar">
          <div class="tab-buttons" role="tablist" aria-label="刷图明细视图">
            <button
              v-for="tab in tabOptions"
              :key="tab.key"
              type="button"
              role="tab"
              :aria-selected="activeTab === tab.key"
              :class="{ selected: activeTab === tab.key }"
              @click="activeTab = tab.key"
            >
              {{ tab.label }}
              <span v-if="tab.badge > 0" class="tab-badge mono-num">{{ tab.badge }}</span>
            </button>
          </div>
          <span class="window-caption mono-num">{{ rangeRangeSubtitle }}</span>
        </div>

        <MapTrackerRunsTable
          v-if="activeTab === 'runs' || activeTab === 'maps'"
          :mode="activeTab"
          :runs="panel.runs || []"
          :map-groups="panel.mapGroups || []"
          v-model:expanded-run-ids="expandedRunIds"
          :has-any-cost="hasAnyCost"
          :display-unit="store.displayUnit"
          :chaos-per-divine="store.chaosPerDivine"
        />

        <MapTrackerLootTrendPanel
          v-else
          :buckets="panel.buckets || []"
          :items="panel.items || []"
          :has-any-cost="hasAnyCost"
          :display-unit="store.displayUnit"
          :chaos-per-divine="store.chaosPerDivine"
          @edit-price="editLootPrice"
          @toggle-excluded="toggleLootExcluded"
        />
      </div>
    </template>

    <el-alert
      v-if="store.error || store.snapshot.errors?.length"
      class="tracker-error"
      :title="store.error || store.snapshot.errors.join('；')"
      type="error"
      :closable="false"
    />
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import MapTrackerLiveStrip from './components/MapTrackerLiveStrip.vue'
import MapTrackerRunsTable from './components/MapTrackerRunsTable.vue'
import MapTrackerLootTrendPanel from './components/MapTrackerLootTrendPanel.vue'
import {
  formatClockTime,
  formatDateTime,
  formatRelativeAge,
  itemDisplayName
} from './formatters.js'

defineEmits(['configure', 'history'])

const store = useMapTrackerStore()

const rangeOptions = [
  { key: 'session', label: '本轮' },
  { key: 'today', label: '今日' },
  { key: 1, label: '1h' },
  { key: 6, label: '6h' },
  { key: 24, label: '24h' }
]

const selectedRange = ref('today')
const activeTab = ref('runs')
const expandedRunIds = ref([])

const summary = computed(() => store.snapshot.summary || {})
const emptyPanel = () => ({
  start: null,
  end: null,
  count: 0,
  loot: 0,
  totalDurationMs: 0,
  averageDurationMs: 0,
  mapsPerHour: 0,
  grossChaos: 0,
  costChaos: 0,
  netChaos: 0,
  avgGrossChaos: 0,
  avgNetChaos: 0,
  chaosPerHour: 0,
  netChaosPerHour: 0,
  unassignedCount: 0,
  unassignedChaos: 0,
  unpricedCount: 0,
  buckets: [],
  runs: [],
  mapGroups: [],
  items: []
})

const panel = computed(() => summary.value.windows?.[selectedRange.value] || emptyPanel())
const activeRunSummary = computed(() => summary.value.activeRunSummary || null)
const recentRunSummary = computed(() => summary.value.recentRunSummary || null)
const hasAnyCost = computed(() => (panel.value.costChaos || 0) > 0 || (store.valuation.defaultMapCostChaos || 0) > 0)

const rangePrefix = computed(() => ({
  session: '本轮',
  today: '今日',
  1: '近 1 小时',
  6: '近 6 小时',
  24: '近 24 小时'
}[selectedRange.value] || '今日'))

const rangeRangeSubtitle = computed(() => {
  if (!panel.value.start || !panel.value.end) return ''
  return `${formatDateTime(panel.value.start)} — ${formatClockTime(panel.value.end)}`
})

const priceUpdatedAge = computed(() => formatRelativeAge(store.priceStatus.updatedAt))

const tabOptions = computed(() => [
  { key: 'runs', label: '每张图明细', badge: panel.value.runs?.length || 0 },
  { key: 'maps', label: '按地图汇总', badge: panel.value.mapGroups?.length || 0 },
  { key: 'loot', label: '掉落与趋势', badge: panel.value.items?.length || 0 }
])

function focusRunDetail(runId) {
  activeTab.value = 'runs'
  if (!expandedRunIds.value.includes(runId)) {
    expandedRunIds.value = [runId]
  }
}

async function enable(value) {
  try {
    await store.setEnabled(value)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function togglePause() {
  try {
    await store.setPaused(!store.paused)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function onUnitChange(unit) {
  try {
    await store.setDisplayUnit(unit)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function onStartNewSession() {
  try {
    await ElMessageBox.confirm(
      '将从当前时间重新开始“本轮”刷图统计（不会删除任何历史记录），确定开始新轮次？',
      '开始新刷图轮次',
      { type: 'info', confirmButtonText: '开始新轮次', cancelButtonText: '取消' }
    )
    await store.startNewSession()
    selectedRange.value = 'session'
    ElMessage.success('已开启新的刷图轮次')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '操作失败')
  }
}

async function onRefreshPrices() {
  try {
    await store.refreshPrices({ force: true })
    ElMessage.success('已更新 poe.ninja 行情')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function editLootPrice(row) {
  try {
    const { value } = await ElMessageBox.prompt(
      `为「${itemDisplayName(row)}」设置自定义单价（单位：C，留空或填 0 恢复默认行情）`,
      '设置物品单价',
      {
        inputValue: row.overrideChaos ? String(row.overrideChaos) : (row.unitChaos > 0 ? String(row.unitChaos) : ''),
        inputPlaceholder: '输入单价（混沌石 C）',
        confirmButtonText: '保存',
        cancelButtonText: '取消'
      }
    )
    const parsed = String(value || '').trim() === '' ? 0 : Number(value)
    if (!Number.isFinite(parsed) || parsed < 0) {
      ElMessage.warning('请输入有效的非负数字')
      return
    }
    await store.setOverride(row.valuationKey, parsed)
    ElMessage.success(parsed > 0 ? '已更新物品单价' : '已恢复默认行情')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '改价失败')
  }
}

async function toggleLootExcluded(row) {
  try {
    await store.setExcluded(row.valuationKey, !row.excluded)
    ElMessage.success(row.excluded ? '已恢复该物品计价' : '已排除该物品计价')
  } catch (error) {
    ElMessage.error(error.message)
  }
}
</script>

<style scoped lang="less">
.mapping-dashboard {
  margin-bottom: 20px;
  padding: 20px 22px;
  border: 1px solid var(--border-base);
  border-radius: 12px;
  background:
    radial-gradient(ellipse at top right, rgba(176, 139, 76, 0.14), transparent 58%),
    var(--surface-1, var(--bg-primary));
  color: var(--text-primary);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;

  &.collapsed {
    padding: 14px 18px;
    gap: 10px;
  }
}

.dashboard-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  min-width: 0;
}

.header-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;

  h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
}

.collapsed .header-title h2 {
  font-size: 17px;
}

.collapsed-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.rate-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  border: 1px solid rgba(176, 139, 76, 0.42);
  background: rgba(176, 139, 76, 0.12);
  color: var(--text-primary);

  small {
    color: var(--text-secondary);
    font-size: 11px;
  }

  &.is-warning {
    border-color: var(--el-color-warning-light-5);
    color: var(--el-color-warning);
    background: rgba(230, 162, 60, 0.1);
  }

  &.is-muted {
    border-color: var(--border-base);
    background: var(--surface-2, var(--el-fill-color-light));
    color: var(--text-secondary);
  }
}

.header-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.range-segmented {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--border-base);
  border-radius: 7px;
  background: var(--surface-2, var(--el-fill-color-light));
  gap: 2px;

  button {
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 5px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;

    &:hover {
      color: var(--text-primary);
    }

    &.selected {
      background: rgba(176, 139, 76, 0.22);
      color: var(--text-primary);
      font-weight: 600;
    }
  }
}

.workspace-tabs {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
  border-bottom: 1px solid var(--border-base);
  padding-bottom: 8px;
}

.tab-buttons {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;

  button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;

    &:hover {
      color: var(--text-primary);
      background: var(--surface-2, var(--el-fill-color-light));
    }

    &.selected {
      color: var(--text-primary);
      border-color: rgba(176, 139, 76, 0.48);
      background: rgba(176, 139, 76, 0.15);
      font-weight: 600;
    }
  }
}

.tab-badge {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface-2, var(--el-fill-color));
  color: var(--text-secondary);
}

.window-caption {
  font-size: 12px;
  color: var(--text-secondary);
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.tracker-error {
  margin-top: 4px;
}

@media (max-width: 640px) {
  .mapping-dashboard {
    padding: 15px;
  }
}
</style>
