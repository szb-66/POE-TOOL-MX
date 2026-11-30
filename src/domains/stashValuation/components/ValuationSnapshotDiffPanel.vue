<template>
  <div class="snapshot-diff-panel">
    <el-card shadow="never" class="block-card">
      <template #header>
        <div class="card-header">
          <span>历史资产净值走势（共 {{ store.snapshots.length }} 条快照）</span>
          <span class="muted">每次扫描自动归档，按赛季保留最近 60 条</span>
        </div>
      </template>

      <div v-if="chartPoints.length >= 2" class="trend-chart-wrap">
        <svg class="trend-svg" viewBox="0 0 720 200" preserveAspectRatio="none" role="img" aria-label="历史资产净值折线图">
          <defs>
            <linearGradient id="valuationAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--brand-color, #409eff)" stop-opacity="0.32" />
              <stop offset="100%" stop-color="var(--brand-color, #409eff)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <line v-for="y in [24, 96, 168]" :key="y" x1="48" :y1="y" x2="700" :y2="y" stroke="var(--border-base)" stroke-dasharray="4 4" />
          <polygon :points="areaPolygon" fill="url(#valuationAreaGrad)" />
          <polyline :points="linePolyline" fill="none" stroke="var(--brand-color, #409eff)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
          <g v-for="pt in chartPoints" :key="pt.id">
            <circle
              :cx="pt.x"
              :cy="pt.y"
              :r="hoveredPoint?.id === pt.id ? 6 : 4"
              fill="var(--brand-color, #409eff)"
              stroke="var(--bg-primary, #141414)"
              stroke-width="2"
              class="chart-dot"
              @mouseenter="hoveredPoint = pt"
              @mouseleave="hoveredPoint = null"
            />
          </g>
        </svg>
        <div class="trend-axis-labels muted mono-num">
          <span>起点：{{ formatShortTime(chartPoints[0].createdAt) }}（{{ formatAmount(chartPoints[0].totalChaos, chartPoints[0].chaosPerDivine) }}）</span>
          <span v-if="hoveredPoint" class="trend-hover-badge">
            {{ hoveredPoint.label || formatShortTime(hoveredPoint.createdAt) }}：{{ formatAmount(hoveredPoint.totalChaos, hoveredPoint.chaosPerDivine) }}
          </span>
          <span>最新：{{ formatShortTime(chartPoints[chartPoints.length - 1].createdAt) }}（{{ formatAmount(chartPoints[chartPoints.length - 1].totalChaos, chartPoints[chartPoints.length - 1].chaosPerDivine) }}）</span>
        </div>
      </div>
      <el-empty v-else :image-size="44" description="至少保存 2 次盘点快照后即可展示资产走势曲线与增减对比" />
    </el-card>

    <el-card shadow="never" class="block-card">
      <template #header>
        <div class="card-header">
          <span>快照净值对比</span>
          <div class="compare-controls">
            <el-select
              v-model="store.compareBaseId"
              size="small"
              placeholder="基准快照 A（较早）"
              style="width: 268px"
              @change="loadCompare"
            >
              <el-option
                v-for="snap in store.snapshots"
                :key="snap.id"
                :label="snapshotOptionLabel(snap)"
                :value="snap.id"
              />
            </el-select>
            <span class="muted">→</span>
            <el-select
              v-model="store.compareTargetId"
              size="small"
              placeholder="目标快照 B（较新）"
              style="width: 268px"
              @change="loadCompare"
            >
              <el-option
                v-for="snap in store.snapshots"
                :key="snap.id"
                :label="snapshotOptionLabel(snap)"
                :value="snap.id"
              />
            </el-select>
          </div>
        </div>
      </template>

      <div v-if="store.loadingCompare" class="loading-box muted">正在加载快照明细...</div>
      <template v-else-if="store.comparisonDiff">
        <el-row class="app-grid diff-kpi-row" :gutter="16">
          <el-col :xs="24" :sm="8">
            <div class="diff-kpi">
              <span class="muted">净增减总值</span>
              <strong class="mono-num" :class="deltaClass(store.comparisonDiff.totalDeltaChaos)">
                {{ formatSignedAmount(store.comparisonDiff.totalDeltaChaos, store.comparisonDiff.chaosPerDivine) }}
              </strong>
            </div>
          </el-col>
          <el-col :xs="24" :sm="8">
            <div class="diff-kpi">
              <span class="muted">精确项净变化</span>
              <strong class="mono-num" :class="deltaClass(store.comparisonDiff.exactDeltaChaos)">
                {{ formatSignedAmount(store.comparisonDiff.exactDeltaChaos, store.comparisonDiff.chaosPerDivine) }}
              </strong>
            </div>
          </el-col>
          <el-col :xs="24" :sm="8">
            <div class="diff-kpi">
              <span class="muted">间隔时长 / 估算效率</span>
              <strong class="mono-num">
                {{ formatDuration(store.comparisonDiff.durationMs) }}
                <template v-if="store.comparisonDiff.chaosPerHour !== null">
                  · {{ formatSignedAmount(store.comparisonDiff.chaosPerHour, store.comparisonDiff.chaosPerDivine) }}/h
                </template>
              </strong>
            </div>
          </el-col>
        </el-row>

        <div class="diff-filter-bar">
          <el-radio-group v-model="changeFilter" size="small">
            <el-radio-button value="all">全部变化 ({{ store.comparisonDiff.changes.length }})</el-radio-button>
            <el-radio-button value="gain">净增加 ({{ store.comparisonDiff.gainedCount }})</el-radio-button>
            <el-radio-button value="loss">净减少 ({{ store.comparisonDiff.lostCount }})</el-radio-button>
          </el-radio-group>
        </div>

        <el-table :data="filteredChanges.slice(0, 120)" size="small" stripe empty-text="两次快照之间无物品数量或价值变化">
          <el-table-column label="物品" min-width="220">
            <template #default="{ row }">
              <div class="diff-item-cell">
                <img v-if="row.icon" :src="row.icon" :alt="row.name" class="diff-icon" loading="lazy">
                <div>
                  <div class="diff-item-name">{{ row.zhName || row.name }}</div>
                  <div v-if="row.zhName && row.zhName !== row.name" class="muted">{{ row.name }}</div>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="数量变化" width="160" align="right">
            <template #default="{ row }">
              <span class="mono-num">
                {{ row.beforeQty }} → {{ row.afterQty }}
                <span :class="deltaClass(row.deltaQty)">
                  ({{ row.deltaQty > 0 ? '+' : '' }}{{ row.deltaQty }})
                </span>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="价值变化" width="150" align="right">
            <template #default="{ row }">
              <strong class="mono-num" :class="deltaClass(row.deltaChaos)">
                {{ formatSignedAmount(row.deltaChaos, store.comparisonDiff.chaosPerDivine) }}
              </strong>
            </template>
          </el-table-column>
        </el-table>
      </template>
      <el-empty v-else :image-size="44" description="请选择两个不同快照以查看增减明细" />
    </el-card>

    <el-card shadow="never" class="block-card">
      <template #header>
        <div class="card-header">
          <span>快照管理</span>
          <span class="muted">可为关键时间点添加备注（例如“刷 20 张 T17 前”）</span>
        </div>
      </template>
      <el-table :data="store.snapshots" size="small" empty-text="暂无历史快照">
        <el-table-column label="时间" width="170">
          <template #default="{ row }">{{ formatFullTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="备注" min-width="180">
          <template #default="{ row }">{{ row.label || '未命名盘点' }}</template>
        </el-table-column>
        <el-table-column label="总值" width="140" align="right">
          <template #default="{ row }">
            <span class="mono-num">{{ formatAmount(snapshotDisplayChaos(row), row.chaosPerDivine) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="仓库页" width="84" align="right">
          <template #default="{ row }">{{ row.selectedTabCount }} 页</template>
        </el-table-column>
        <el-table-column label="操作" width="130" align="right">
          <template #default="{ row }">
            <el-button size="small" link type="primary" @click="rename(row)">备注</el-button>
            <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { formatCurrencyAmount } from '../../../../shared/stashValuation.js'

const store = useStashValuationStore()
const changeFilter = ref('all')
const hoveredPoint = ref(null)

function snapshotDisplayChaos(snap) {
  return store.preferences.excludeEstimated
    ? Number(snap?.summary?.exactChaos || 0)
    : Number(snap?.summary?.totalChaos || 0)
}

const chronologicalSnapshots = computed(() => [...store.snapshots].reverse())

const chartPoints = computed(() => {
  const list = chronologicalSnapshots.value
  if (!list.length) return []
  const values = list.map((snap) => snapshotDisplayChaos(snap))
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const span = Math.max(1, maxVal - minVal)
  const left = 48
  const right = 700
  const top = 24
  const bottom = 168
  const width = right - left
  const height = bottom - top

  return list.map((snap, idx) => {
    const x = list.length === 1 ? left + width / 2 : left + (idx / (list.length - 1)) * width
    const val = values[idx]
    const y = bottom - ((val - minVal) / span) * height
    return {
      id: snap.id,
      label: snap.label,
      createdAt: snap.createdAt,
      totalChaos: val,
      chaosPerDivine: snap.chaosPerDivine || store.effectiveChaosPerDivine,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1))
    }
  })
})

const linePolyline = computed(() => chartPoints.value.map((pt) => `${pt.x},${pt.y}`).join(' '))
const areaPolygon = computed(() => {
  const pts = chartPoints.value
  if (pts.length < 2) return ''
  return `${pts[0].x},168 ${linePolyline.value} ${pts[pts.length - 1].x},168`
})

const filteredChanges = computed(() => {
  const list = store.comparisonDiff?.changes || []
  if (changeFilter.value === 'gain') return list.filter((entry) => entry.deltaChaos > 0)
  if (changeFilter.value === 'loss') return list.filter((entry) => entry.deltaChaos < 0)
  return list
})

function loadCompare() {
  if (store.compareBaseId && store.compareTargetId) {
    void store.ensureComparisonSnapshots()
  }
}

onMounted(loadCompare)
watch(() => [store.compareBaseId, store.compareTargetId], loadCompare)

function formatAmount(chaos, rate) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: rate || store.effectiveChaosPerDivine
  })
}

function formatSignedAmount(chaos, rate) {
  const prefix = chaos > 0 ? '+' : ''
  return `${prefix}${formatAmount(chaos, rate)}`
}

function deltaClass(value) {
  if (value > 0) return 'delta-up'
  if (value < 0) return 'delta-down'
  return 'muted'
}

function formatShortTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatFullTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false })
}

function formatDuration(ms) {
  if (!ms || ms < 60 * 1000) return '不足 1 分钟'
  const minutes = Math.round(ms / 60000)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  return rem > 0 ? `${hours} 小时 ${rem} 分` : `${hours} 小时`
}

function snapshotOptionLabel(snap) {
  const name = snap.label ? `${snap.label} · ` : ''
  return `${name}${formatShortTime(snap.createdAt)} (${formatAmount(snapshotDisplayChaos(snap), snap.chaosPerDivine)})`
}

async function rename(row) {
  try {
    const { value } = await ElMessageBox.prompt('输入该快照的备注名称', '编辑快照备注', {
      inputValue: row.label || '',
      confirmButtonText: '保存',
      cancelButtonText: '取消'
    })
    await store.renameSnapshot(row.id, value)
    ElMessage.success('快照备注已更新')
  } catch {
    // 用户取消
  }
}

async function remove(row) {
  try {
    await ElMessageBox.confirm('删除后无法恢复该历史快照，确认删除吗？', '删除快照', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await store.deleteSnapshot(row.id)
    ElMessage.success('已删除快照')
  } catch {
    // 用户取消
  }
}
</script>

<style scoped lang="less">
.snapshot-diff-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.compare-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.trend-chart-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trend-svg {
  width: 100%;
  height: 200px;
  display: block;
}

.chart-dot {
  cursor: pointer;
}

.trend-axis-labels {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.trend-hover-badge {
  color: var(--text-primary);
  font-weight: 600;
}

.diff-kpi-row {
  margin-bottom: 14px;
}

.diff-kpi {
  border: 1px solid var(--border-base);
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  strong {
    font-size: 18px;
  }
}

.diff-filter-bar {
  margin-bottom: 12px;
}

.diff-item-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.diff-icon {
  width: 26px;
  height: 26px;
  object-fit: contain;
}

.diff-item-name {
  font-weight: 600;
}

.delta-up {
  color: #22c55e;
}

.delta-down {
  color: #ef4444;
}

.muted {
  color: var(--text-secondary);
  font-size: 12px;
}

.mono-num {
  font-variant-numeric: tabular-nums;
}

.loading-box {
  padding: 20px;
  text-align: center;
}
</style>
