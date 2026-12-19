<template>
  <el-drawer
    :model-value="modelValue"
    title="历史战绩"
    size="min(1040px, 94vw)"
    @update:model-value="$emit('update:modelValue', $event)"
    @open="load"
  >
    <div class="tracker-drawer">
      <div class="drawer-header-bar">
        <el-form class="filters" inline @submit.prevent="applyFilters">
          <el-form-item label="地图">
            <el-input
              v-model="filters.map"
              clearable
              placeholder="输入地图名或区域 ID"
              @keyup.enter="applyFilters"
              @clear="applyFilters"
            />
          </el-form-item>
          <el-form-item label="日期">
            <el-date-picker
              v-model="dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
              :shortcuts="dateShortcuts"
              @change="applyFilters"
            />
          </el-form-item>
          <el-button type="primary" :loading="loading" @click="applyFilters">筛选</el-button>
          <el-button @click="resetFilters">重置</el-button>
        </el-form>
        <el-button :disabled="store.history.total === 0" @click="exportCsv">导出当前筛选 CSV</el-button>
      </div>

      <!-- 筛选结果汇总条 -->
      <section v-if="historySummary" class="history-summary-band" aria-label="筛选结果汇总">
        <div class="summary-cell">
          <span>刷图数量</span>
          <strong class="mono-num">{{ historySummary.count }} <small>张</small></strong>
        </div>
        <div class="summary-cell">
          <span class="summary-label">
            <span>累计收益</span>
            <el-tooltip
              :content="totalProfitTooltip"
              placement="top"
              :show-after="120"
              popper-class="map-profit-help-tooltip"
            >
              <el-icon class="summary-help-icon" tabindex="0" aria-label="累计收益统计说明">
                <QuestionFilled />
              </el-icon>
            </el-tooltip>
          </span>
          <strong class="mono-num" :class="profitClass(hasHistoryCost ? historySummary.netChaos : historySummary.grossChaos)">
            {{ formatMoney(hasHistoryCost ? historySummary.netChaos : historySummary.grossChaos, moneyOpts({ signed: true })) }}
          </strong>
          <small class="mono-num">
            时薪 {{ formatRatePerHour(hasHistoryCost ? historySummary.netChaosPerHour : historySummary.chaosPerHour, moneyOpts()) }}
          </small>
        </div>
        <div class="summary-cell">
          <span class="summary-label">
            <span>每张均收益</span>
            <el-tooltip
              :content="avgProfitTooltip"
              placement="top"
              :show-after="120"
              popper-class="map-profit-help-tooltip"
            >
              <el-icon class="summary-help-icon" tabindex="0" aria-label="每张均收益统计说明">
                <QuestionFilled />
              </el-icon>
            </el-tooltip>
          </span>
          <strong class="mono-num" :class="profitClass(hasHistoryCost ? historySummary.avgNetChaos : historySummary.avgGrossChaos)">
            {{ historySummary.count > 0 ? formatMoney(hasHistoryCost ? historySummary.avgNetChaos : historySummary.avgGrossChaos, moneyOpts({ signed: hasHistoryCost, autoSmallChaos: true })) : '—' }}
          </strong>
          <small class="mono-num">共入库 {{ historySummary.totalLoot }} 件</small>
        </div>
        <div class="summary-cell">
          <span>每张均用时</span>
          <strong class="mono-num">
            {{ historySummary.count > 0 ? formatDuration(historySummary.averageDurationMs) : '—' }}
          </strong>
          <small class="mono-num">总有效 {{ formatTotalDuration(historySummary.totalDurationMs) }}</small>
        </div>
      </section>

      <el-alert
        v-for="message in store.history.errors"
        :key="message"
        :title="message"
        type="error"
        :closable="false"
      />

      <el-table :data="store.history.items" row-key="id" stripe v-loading="loading" empty-text="暂无符合条件的刷图记录">
        <el-table-column type="expand">
          <template #default="{ row }">
            <div class="expanded-history">
              <dl class="meta-details">
                <div>
                  <dt>内部区域 ID</dt>
                  <dd class="mono-num">{{ row.areaId || '—' }}</dd>
                </div>
                <div>
                  <dt>结束原因</dt>
                  <dd>{{ formatEndReason(row.endReason) }}</dd>
                </div>
                <div>
                  <dt>开始 / 结束</dt>
                  <dd class="mono-num">{{ formatDateTime(row.startedAt) }} — {{ formatDateTime(row.endedAt) }}</dd>
                </div>
              </dl>
              <MapTrackerRunLootList :run="row" @mutated="search" />
            </div>
          </template>
        </el-table-column>

        <el-table-column label="日期时间" width="136">
          <template #default="{ row }">
            <span class="mono-num muted">{{ formatDateTime(row.startedAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="地图" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <strong>{{ mapLabel(row.areaName) }}</strong>
          </template>
        </el-table-column>
        <el-table-column label="阶级/等级" width="108">
          <template #default="{ row }">
            <span class="mono-num muted">{{ formatTierAndLevel(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="时长" width="80" align="right">
          <template #default="{ row }">
            <span class="mono-num">{{ formatDuration(row.activeDurationMs) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="掉落" width="76" align="right">
          <template #default="{ row }">
            <span class="mono-num">{{ row.lootCount || 0 }} 件</span>
          </template>
        </el-table-column>
        <el-table-column label="毛收益" width="102" align="right">
          <template #default="{ row }">
            <span class="mono-num">
              {{ row.grossChaos > 0 ? formatMoney(row.grossChaos, moneyOpts({ autoSmallChaos: true })) : '—' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="净收益" width="108" align="right">
          <template #default="{ row }">
            <strong class="mono-num" :class="profitClass(row.netChaos)">
              {{ (row.grossChaos > 0 || row.costChaos > 0) ? formatMoney(row.netChaos, moneyOpts({ signed: true, autoSmallChaos: true })) : '—' }}
            </strong>
          </template>
        </el-table-column>
        <el-table-column label="死/门" width="74" align="center">
          <template #default="{ row }">
            <span class="mono-num muted">{{ row.deaths || 0 }} / {{ row.portalsUsed || 0 }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="76" fixed="right" align="center">
          <template #default="{ row }">
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination
        :current-page="filters.page"
        :page-size="filters.pageSize"
        layout="total, sizes, prev, pager, next"
        :total="store.history.total"
        :page-sizes="[15, 25, 50, 100]"
        @update:current-page="onPageChange"
        @update:page-size="onPageSizeChange"
      />
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { QuestionFilled } from '@element-plus/icons-vue'
import { mapLabel } from '../../../shared/mapTrackerLabels.js'
import { electronApi } from '@/api/electron.js'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import MapTrackerRunLootList from './components/MapTrackerRunLootList.vue'
import {
  formatDateTime,
  formatDuration,
  formatEndReason,
  formatMoney,
  formatRatePerHour,
  formatTierAndLevel,
  formatTotalDuration,
  localDateRangeToIso
} from './formatters.js'

const props = defineProps({ modelValue: Boolean })
defineEmits(['update:modelValue'])

const store = useMapTrackerStore()
const loading = ref(false)
const dateRange = ref([])
const filters = reactive({ map: '', page: 1, pageSize: 25 })

const todayLocalDay = (offsetDays = 0) => {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return date
}

const dateShortcuts = [
  { text: '今天', value: () => [todayLocalDay(0), todayLocalDay(0)] },
  { text: '最近 7 天', value: () => [todayLocalDay(-6), todayLocalDay(0)] },
  { text: '最近 30 天', value: () => [todayLocalDay(-29), todayLocalDay(0)] }
]

const historySummary = computed(() => store.history.summary || null)
const hasHistoryCost = computed(() => (historySummary.value?.costChaos || 0) > 0)
const totalProfitTooltip = computed(() => (
  hasHistoryCost.value
    ? '通过一键入库识别并归属到各张地图的入库物品，结合行情或自定义单价汇总总价值，再扣除当前筛选结果的单图成本。'
    : '通过一键入库识别并归属到各张地图的入库物品，结合行情或自定义单价汇总当前筛选结果的总价值。'
))
const avgProfitTooltip = computed(() => (
  hasHistoryCost.value
    ? '通过一键入库识别并归属到各张地图的入库物品价值，结合行情或自定义单价扣除单图成本后除以筛选范围内的刷图张数。'
    : '通过一键入库识别并归属到各张地图的入库物品价值，结合行情或自定义单价计算后除以筛选范围内的刷图张数。'
))

const moneyOpts = (extra = {}) => ({
  unit: store.displayUnit,
  chaosPerDivine: historySummary.value?.chaosPerDivine || store.chaosPerDivine,
  ...extra
})

const profitClass = (value) => {
  const num = Number(value) || 0
  if (num > 0) return 'profit-text'
  if (num < 0) return 'loss-text'
  return ''
}

function queryInput() {
  const { from, to } = localDateRangeToIso(dateRange.value)
  return {
    map: filters.map,
    from,
    to,
    page: filters.page,
    pageSize: filters.pageSize
  }
}

let querySeq = 0

async function load() {
  const seq = ++querySeq
  loading.value = true
  try {
    const [, result] = await Promise.all([store.refresh(), store.query(queryInput())])
    if (seq !== querySeq) return
    if (result?.page && result.page !== filters.page) filters.page = result.page
  } catch (error) {
    if (seq !== querySeq) return
    ElMessage.error(error?.message || '加载历史战绩失败')
  } finally {
    if (seq === querySeq) loading.value = false
  }
}

async function search() {
  const seq = ++querySeq
  loading.value = true
  try {
    const result = await store.query(queryInput())
    if (seq !== querySeq) return
    if (result?.page && result.page !== filters.page) filters.page = result.page
  } catch (error) {
    if (seq !== querySeq) return
    ElMessage.error(error?.message || '筛选历史战绩失败')
  } finally {
    if (seq === querySeq) loading.value = false
  }
}

function applyFilters() {
  filters.page = 1
  void search()
}

function resetFilters() {
  filters.map = ''
  filters.page = 1
  dateRange.value = []
  void search()
}

function onPageChange(nextPage) {
  if (nextPage === filters.page) return
  filters.page = nextPage
  void search()
}

function onPageSizeChange(nextSize) {
  if (nextSize === filters.pageSize) return
  filters.pageSize = nextSize
  filters.page = 1
  void search()
}

watch(() => store.history, (next) => {
  if (next?.page && next.page !== filters.page) {
    filters.page = next.page
  }
}, { flush: 'sync' })

watch(() => store.snapshot.historyRevision, () => {
  if (props.modelValue) void search()
})

async function remove(row) {
  try {
    await ElMessageBox.confirm(`确定删除“${mapLabel(row.areaName)}”记录？`, '删除记录', { type: 'warning' })
    const result = await electronApi.mapTracker.remove(row.id, true)
    if (result?.success === false) throw new Error(result.error?.message)
    ElMessage.success('已删除记录')
    await search()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '删除失败')
  }
}

async function exportCsv() {
  try {
    const result = await electronApi.mapTracker.exportCsv(queryInput())
    if (result?.success === false) throw new Error(result.error?.message)
    if (!result?.data?.canceled) ElMessage.success(`已导出 ${result.data.count} 条记录`)
  } catch (error) {
    ElMessage.error(error?.message || '导出失败')
  }
}
</script>

<style scoped lang="less">
.tracker-drawer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;

  :deep(.el-table) {
    width: 100%;
  }
}

.drawer-header-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 14px;
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;

  :deep(.el-form-item) {
    margin-bottom: 0;
  }
}

.history-summary-band {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.summary-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--border-base);
  border-radius: 9px;
  background: var(--surface-2, var(--el-fill-color-lighter));

  > span {
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-secondary);
  }

  .summary-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .summary-help-icon {
    font-size: 13px;
    color: var(--text-secondary);
    cursor: help;
    opacity: 0.78;
    flex-shrink: 0;
    transition: opacity 0.15s ease, color 0.15s ease;

    &:hover,
    &:focus-visible {
      opacity: 1;
      color: var(--brand-color);
      outline: none;
    }
  }

  > strong {
    font-size: 19px;
    line-height: 1.2;

    small {
      font-size: 12px;
      font-weight: 400;
      color: var(--text-secondary);
    }
  }

  > small {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

:global(.map-profit-help-tooltip.el-popper),
:global(.map-profit-help-tooltip.el-popper.is-dark),
:global(.map-profit-help-tooltip.el-popper.is-light) {
  max-width: 280px;
  padding: 8px 11px;
  line-height: 1.55;
  white-space: normal;
  background: var(--surface-2, #1c2129);
  color: var(--text-primary, #f2efe8);
  border: 1px solid var(--border-base, #2c333d);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.24);
}

:global(.map-profit-help-tooltip.el-popper > .el-popper__arrow::before),
:global(.map-profit-help-tooltip.el-popper.is-dark > .el-popper__arrow::before),
:global(.map-profit-help-tooltip.el-popper.is-light > .el-popper__arrow::before) {
  background: var(--surface-2, #1c2129);
  border-color: var(--border-base, #2c333d);
}

.expanded-history {
  padding: 8px 12px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}

.meta-details {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 16px;
  margin: 0;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);

  dt {
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  dd {
    margin: 2px 0 0;
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
}

.el-pagination {
  justify-content: flex-end;
  flex-wrap: wrap;
  row-gap: 8px;
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--text-secondary);
}

.profit-text {
  color: var(--el-color-success);
}

.loss-text {
  color: var(--el-color-danger);
}

@media (max-width: 780px) {
  .history-summary-band {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .meta-details {
    grid-template-columns: 1fr;
  }
}
</style>
