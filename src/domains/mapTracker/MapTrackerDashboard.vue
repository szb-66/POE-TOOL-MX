<template>
  <section class="mapping-dashboard" :class="{ collapsed: !store.enabled }" aria-label="刷图数据大盘">
    <header class="dashboard-header">
      <div class="header-title">
        <h2>今日刷图</h2>
        <div class="header-switches" role="group" aria-label="刷图追踪开关">
          <label
            class="header-switch-pill"
            :class="{ 'is-active': store.enabled, 'is-disabled': store.busy }"
          >
            <span class="header-switch-pill__label">地图追踪</span>
            <el-switch
              :model-value="store.enabled"
              :disabled="store.busy"
              aria-label="地图追踪"
              data-testid="map-tracker-enabled-switch"
              @change="enable"
            />
          </label>
          <label
            v-if="store.enabled"
            class="header-switch-pill"
            :class="{ 'is-active': lootEnabled, 'is-disabled': store.busy }"
          >
            <span class="header-switch-pill__label">自动入库收益统计</span>
            <el-switch
              :model-value="lootEnabled"
              :disabled="store.busy"
              aria-label="自动入库收益统计"
              data-testid="map-tracker-loot-switch"
              @change="onToggleLootTracking"
            />
          </label>
        </div>
        <div v-if="store.enabled" class="header-market-meta">
          <span v-if="store.chaosPerDivine > 0" class="rate-pill mono-num" :title="rateTooltip">
            1 D ≈ {{ Math.round(store.chaosPerDivine) }} C
            <small v-if="priceUpdatedAge">· {{ priceUpdatedAge }}</small>
          </span>
          <span v-else class="rate-pill is-warning" :title="store.priceStatus.reason || rateTooltip">
            {{ store.priceStatus.updatedAt ? (store.priceStatus.reason ? '特殊区 · 暂无自动汇率' : '汇率待更新') : (store.valuation.league || !store.isInternational ? '行情未拉取' : '未选赛季') }}
          </span>
          <el-button
            size="small"
            text
            :icon="Refresh"
            :loading="store.refreshingPrices"
            @click="onRefreshPrices"
          >
            刷新行情
          </el-button>
        </div>
        <p
          v-else
          class="collapsed-hint"
          title="开启后自动监听游戏日志并记录每张图耗时，可按需开启自动入库收益统计。"
        >
          开启后自动监听游戏日志并记录每张图耗时，可按需开启自动入库收益统计。
        </p>
      </div>

      <div class="header-actions">
        <template v-if="store.enabled">
          <el-radio-group
            v-model="selectedRange"
            size="small"
            class="range-segmented"
            aria-label="统计时间范围"
          >
            <el-radio-button
              v-for="option in rangeOptions"
              :key="option.key"
              :value="option.key"
            >
              {{ option.label }}
            </el-radio-button>
          </el-radio-group>

          <el-radio-group
            :model-value="store.displayUnit"
            size="small"
            class="unit-switch"
            @change="onUnitChange"
          >
            <el-radio-button value="divine">D</el-radio-button>
            <el-radio-button value="chaos">C</el-radio-button>
          </el-radio-group>

          <el-button size="small" :disabled="store.busy" @click="onStartNewSession">
            新轮次
          </el-button>
        </template>

        <el-button size="small" @click="$emit('configure')">刷图设置</el-button>
        <el-button size="small" @click="$emit('history')">历史战绩</el-button>
      </div>
    </header>

    <div v-if="store.error || store.snapshot.errors?.length" class="tracker-error">
      <el-alert :title="store.error || store.snapshot.errors.join('；')" type="error" :closable="false" show-icon />
      <el-button size="small" plain @click="$emit('configure')">检查刷图设置</el-button>
    </div>

    <template v-if="store.enabled">
      <MapTrackerLiveStrip
        :panel="panel"
        :active-run-summary="activeRunSummary"
        :recent-run-summary="recentRunSummary"
        :loot-enabled="lootEnabled"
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
          <el-tabs v-model="activeTab" class="tracker-tabs" aria-label="刷图明细视图">
            <el-tab-pane v-for="tab in tabOptions" :key="tab.key" :name="tab.key">
              <template #label>
                <span class="tracker-tab-label">
                  <span>{{ tab.label }}</span>
                  <span v-if="tab.badge > 0" class="tab-badge mono-num">{{ tab.badge }}</span>
                </span>
              </template>
            </el-tab-pane>
          </el-tabs>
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
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import { toggleMapTrackerLootTracking } from './lootTrackingToggle.js'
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
const lootEnabled = computed(() => store.snapshot.settings?.enhancements?.loot === true)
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
const rateTooltip = computed(() => (
  store.isInternational
    ? '行情来源：poe.ninja（与仓库资产共用缓存）'
    : '行情来源：国服价格库（自动获取当前挑战赛季 D:C 汇率与通货快照，支持按需调整单个物品单价）'
))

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

async function onToggleLootTracking(value) {
  try {
    await toggleMapTrackerLootTracking(store, value)
  } catch (error) {
    ElMessage.error(error?.message || '操作失败')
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
    ElMessage.success(store.isInternational ? '已更新 poe.ninja 行情' : '已更新国服价格库行情')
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
  margin-bottom: 16px;
  padding: 16px;
  border: 1px solid color-mix(in srgb, var(--brand-color) 42%, var(--border-base));
  border-radius: 10px;
  background:
    radial-gradient(ellipse at top right, color-mix(in srgb, var(--brand-color) 12%, transparent), transparent 58%),
    var(--surface-1, var(--bg-primary));
  color: var(--text-primary);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
}

.dashboard-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  min-width: 0;
}

.header-title {
  display: flex;
  align-items: flex-start;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 10px 16px;
  min-width: 0;

  h2 {
    margin: 0;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    min-height: 30px;
    font-size: 20px;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
}

.mapping-dashboard.collapsed .header-title {
  flex: 1 1 220px;
  flex-wrap: nowrap;
}

.header-switches {
  display: inline-flex;
  align-items: flex-start;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 8px 12px;
  min-width: 0;
  max-width: 100%;
}

.header-switch-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 4px 10px 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--el-fill-color-light));
  color: var(--text-regular);
  font-size: 13px;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: border-color .15s ease, background-color .15s ease, color .15s ease;

  :deep(.el-switch) {
    height: 20px;
    line-height: 20px;
    flex-shrink: 0;
  }

  &.is-active {
    border-color: color-mix(in srgb, var(--brand-color) 28%, var(--border-base));
    color: var(--text-primary);
  }

  &:not(.is-disabled):hover {
    border-color: var(--control-hover-border, var(--text-secondary));
    background: var(--surface-hover, var(--el-fill-color));
    color: var(--text-primary);
  }

  &.is-disabled {
    cursor: not-allowed;
    color: var(--text-secondary);
  }
}

.header-switch-pill__label {
  font-weight: 500;
  line-height: 1.2;
}

.header-market-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  min-height: 30px;
  gap: 6px 8px;
  min-width: 0;
}

.collapsed-hint {
  flex: 1 1 0;
  min-width: 0;
  margin: 0;
  font-size: 12.5px;
  line-height: 30px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rate-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1.35;
  white-space: nowrap;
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
  flex-shrink: 0;
  min-height: 30px;
  gap: 8px;
  min-width: 0;
  max-width: 100%;

  :deep(.el-button + .el-button) {
    margin-left: 0;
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
}

.tracker-tabs {
  flex: 1;
  min-width: 0;

  :deep(.el-tabs__header) {
    margin: 0;
  }

  :deep(.el-tabs__nav-wrap::after) {
    display: none;
  }
}

.tracker-tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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
  display: flex;
  align-items: center;
  gap: 12px;
  overflow-wrap: anywhere;
}

@media (max-width: 640px) {
  .mapping-dashboard {
    padding: 15px;
  }
}
</style>
