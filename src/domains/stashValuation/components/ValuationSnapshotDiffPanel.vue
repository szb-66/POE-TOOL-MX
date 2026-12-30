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
        <div ref="chartStageRef" class="trend-svg-stage">
          <svg
            class="trend-svg"
            :width="chartWidth"
            :height="CHART_HEIGHT"
            :viewBox="`0 0 ${chartWidth} ${CHART_HEIGHT}`"
            role="img"
            aria-label="历史资产净值折线图"
            @mousemove="onChartMouseMove"
            @mouseleave="hoveredPointId = ''"
          >
            <defs>
              <linearGradient :id="areaGradientId" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--brand-color, #409eff)" stop-opacity="0.32" />
                <stop offset="100%" stop-color="var(--brand-color, #409eff)" stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <line
              v-for="y in gridLineYs"
              :key="`grid-${y}`"
              :x1="CHART_PADDING.left"
              :y1="y"
              :x2="chartPlotRight"
              :y2="y"
              stroke="var(--border-base)"
              stroke-dasharray="4 4"
            />
            <text
              v-for="tick in yAxisTicks"
              :key="tick.key"
              :x="CHART_PADDING.left - 8"
              :y="tick.y + 4"
              text-anchor="end"
              class="chart-axis-text mono-num"
            >
              {{ tick.label }}
            </text>
            <line
              v-if="activePoint"
              :x1="activePoint.x"
              :y1="CHART_PADDING.top"
              :x2="activePoint.x"
              :y2="CHART_PADDING.bottom"
              stroke="var(--brand-color, #409eff)"
              stroke-opacity="0.4"
              stroke-dasharray="3 3"
            />
            <polygon :points="areaPolygon" :fill="`url(#${areaGradientId})`" class="chart-passive" />
            <polyline
              :points="linePolyline"
              fill="none"
              stroke="var(--brand-color, #409eff)"
              stroke-width="2.5"
              stroke-linejoin="round"
              stroke-linecap="round"
              class="chart-passive"
            />
            <g v-for="pt in chartPoints" :key="pt.id">
              <circle
                :cx="pt.x"
                :cy="pt.y"
                :r="activePoint?.id === pt.id ? 6 : 4.5"
                fill="var(--brand-color, #409eff)"
                stroke="var(--bg-primary, var(--el-bg-color, #141414))"
                stroke-width="2"
                class="chart-dot"
                :class="{ 'is-active': activePoint?.id === pt.id }"
              />
            </g>
            <!-- 互不重叠的水平 Voronoi 交互分区：确保任意密度与窄屏下每个数据点圆心 100% 精准命中自身 -->
            <rect
              v-for="(pt, idx) in chartPoints"
              :key="`hit-${pt.id}`"
              :x="pt.hitLeft"
              :y="0"
              :width="pt.hitWidth"
              :height="CHART_HEIGHT"
              fill="transparent"
              class="chart-dot-hit"
              :data-point-id="pt.id"
              :data-point-index="idx"
              @mouseenter="hoveredPointId = pt.id"
              @click="toggleSelectedPoint(pt)"
            />
          </svg>
        </div>
        <div class="trend-axis-labels muted mono-num">
          <span>起点：{{ formatShortTime(chartPoints[0].createdAt) }}（{{ formatAmount(chartPoints[0].totalChaos, chartPoints[0].chaosPerDivine) }}）</span>
          <span v-if="activePoint" class="trend-hover-badge">
            {{ activePoint.label || formatShortTime(activePoint.createdAt) }}：{{ formatAmount(activePoint.totalChaos, activePoint.chaosPerDivine) }}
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
                  <div>
                    <span
                      class="diff-item-name item-name--copyable"
                      role="button"
                      tabindex="0"
                      title="点击复制名称"
                      @click.stop="onCopyItemName(row)"
                      @keydown.enter.prevent.stop="onCopyItemName(row, true)"
                      @keydown.space.prevent.stop="onCopyItemName(row, true)"
                    >{{ row.zhName || row.name }}</span>
                  </div>
                  <div v-if="row.zhName && row.zhName !== row.name" class="muted">
                    <span
                      class="item-sub-copyable"
                      role="button"
                      tabindex="0"
                      title="点击复制名称"
                      @click.stop="onCopyItemName(row.name)"
                      @keydown.enter.prevent.stop="onCopyItemName(row.name, true)"
                      @keydown.space.prevent.stop="onCopyItemName(row.name, true)"
                    >{{ row.name }}</span>
                  </div>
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
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { electronApi } from '@/api/electron.js'
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { formatCurrencyAmount } from '../../../../shared/stashValuation.js'
import { copyStashItemName } from '../copyItemName.js'

const CHART_HEIGHT = 200
const CHART_DEFAULT_WIDTH = 720
const CHART_MIN_WIDTH = 320
const CHART_PADDING = Object.freeze({ left: 74, right: 20, top: 24, bottom: 168 })
const areaGradientId = `valuationAreaGrad-${Math.random().toString(36).slice(2, 8)}`

const store = useStashValuationStore()
const changeFilter = ref('all')
const hoveredPointId = ref('')
const selectedPointId = ref('')
const chartStageRef = ref(null)
const chartWidth = ref(CHART_DEFAULT_WIDTH)
let chartResizeObserver = null
const gridLineYs = Object.freeze([
  CHART_PADDING.top,
  (CHART_PADDING.top + CHART_PADDING.bottom) / 2,
  CHART_PADDING.bottom
])

function syncChartWidth() {
  const el = chartStageRef.value
  if (!el) return
  const rect = el.getBoundingClientRect?.()
  const measured = Math.round(Number(rect?.width || el.clientWidth || 0))
  if (measured > 0) {
    chartWidth.value = Math.max(CHART_MIN_WIDTH, measured)
  }
}

function attachChartResizeObserver() {
  chartResizeObserver?.disconnect()
  chartResizeObserver = null
  const el = chartStageRef.value
  if (!el) return
  syncChartWidth()
  if (typeof ResizeObserver === 'function') {
    chartResizeObserver = new ResizeObserver(() => syncChartWidth())
    chartResizeObserver.observe(el)
  }
}

function snapshotDisplayChaos(snap) {
  return store.preferences.excludeEstimated
    ? Number(snap?.summary?.exactChaos || 0)
    : Number(snap?.summary?.totalChaos || 0)
}

const chronologicalSnapshots = computed(() => [...store.snapshots].reverse())
const chartPlotRight = computed(() => Math.max(CHART_PADDING.left + 80, chartWidth.value - CHART_PADDING.right))

const chartRange = computed(() => {
  const list = chronologicalSnapshots.value
  if (!list.length) return { minVal: 0, maxVal: 0, span: 0, isFlat: true }
  const values = list.map((snap) => snapshotDisplayChaos(snap))
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const diff = maxVal - minVal
  const isFlat = !(diff > 0)
  return {
    minVal,
    maxVal,
    span: isFlat ? 0 : diff,
    isFlat
  }
})

const chartPoints = computed(() => {
  const list = chronologicalSnapshots.value
  if (!list.length) return []
  const { minVal, span, isFlat } = chartRange.value
  const left = CHART_PADDING.left
  const right = chartPlotRight.value
  const top = CHART_PADDING.top
  const bottom = CHART_PADDING.bottom
  const midY = (top + bottom) / 2
  const width = right - left
  const height = bottom - top

  const rawPoints = list.map((snap, idx) => {
    const x = list.length === 1 ? left + width / 2 : left + (idx / (list.length - 1)) * width
    const val = snapshotDisplayChaos(snap)
    const y = isFlat ? midY : (bottom - ((val - minVal) / span) * height)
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

  // 计算互不重叠的水平 Voronoi 交互区间 [hitLeft, hitLeft + hitWidth)
  return rawPoints.map((pt, idx) => {
    const hitLeft = idx === 0 ? 0 : (rawPoints[idx - 1].x + pt.x) / 2
    const hitRight = idx === rawPoints.length - 1 ? chartWidth.value : (pt.x + rawPoints[idx + 1].x) / 2
    return {
      ...pt,
      hitLeft: Number(hitLeft.toFixed(2)),
      hitWidth: Number(Math.max(0.5, hitRight - hitLeft).toFixed(2))
    }
  })
})

const yAxisTicks = computed(() => {
  const pts = chartPoints.value
  if (pts.length < 2) return []
  const { minVal, maxVal, isFlat } = chartRange.value
  const rate = pts[pts.length - 1]?.chaosPerDivine || store.effectiveChaosPerDivine
  if (isFlat) {
    return [
      { key: 'mid', y: (CHART_PADDING.top + CHART_PADDING.bottom) / 2, label: formatAmount(maxVal, rate) }
    ]
  }
  const midVal = (minVal + maxVal) / 2
  return [
    { key: 'max', y: CHART_PADDING.top, label: formatAmount(maxVal, rate) },
    { key: 'mid', y: (CHART_PADDING.top + CHART_PADDING.bottom) / 2, label: formatAmount(midVal, rate) },
    { key: 'min', y: CHART_PADDING.bottom, label: formatAmount(minVal, rate) }
  ]
})

const activePoint = computed(() => {
  if (hoveredPointId.value) {
    const hovered = chartPoints.value.find((pt) => pt.id === hoveredPointId.value)
    if (hovered) return hovered
  }
  if (selectedPointId.value) {
    return chartPoints.value.find((pt) => pt.id === selectedPointId.value) || null
  }
  return null
})

function findNearestChartPointByX(pointerX) {
  const pts = chartPoints.value
  if (!pts.length) return null
  let best = pts[0]
  let bestDist = Math.abs(pts[0].x - pointerX)
  for (let i = 1; i < pts.length; i += 1) {
    const dist = Math.abs(pts[i].x - pointerX)
    if (dist < bestDist) {
      best = pts[i]
      bestDist = dist
    }
  }
  return best
}

function onChartMouseMove(event) {
  const svgEl = event?.currentTarget
  if (!svgEl || !chartPoints.value.length) return
  const rect = svgEl.getBoundingClientRect?.()
  if (!rect || !(rect.width > 0)) return
  const pointerX = ((event.clientX - rect.left) / rect.width) * chartWidth.value
  const nearest = findNearestChartPointByX(pointerX)
  if (nearest) hoveredPointId.value = nearest.id
}

function toggleSelectedPoint(pt) {
  selectedPointId.value = selectedPointId.value === pt.id ? '' : pt.id
}

const linePolyline = computed(() => chartPoints.value.map((pt) => `${pt.x},${pt.y}`).join(' '))
const areaPolygon = computed(() => {
  const pts = chartPoints.value
  if (pts.length < 2) return ''
  return `${pts[0].x},${CHART_PADDING.bottom} ${linePolyline.value} ${pts[pts.length - 1].x},${CHART_PADDING.bottom}`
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

onMounted(() => {
  loadCompare()
  attachChartResizeObserver()
})
onBeforeUnmount(() => {
  chartResizeObserver?.disconnect()
  chartResizeObserver = null
})
watch(() => chartStageRef.value, attachChartResizeObserver)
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

function onCopyItemName(target, ignoreSelection = false) {
  return copyStashItemName(target, {
    writeText: (text) => electronApi.clipboard.writeText(text),
    onSuccess: (message) => ElMessage.success(message),
    onError: (message) => ElMessage.error(message),
    ignoreSelection
  })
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

.trend-svg-stage {
  width: 100%;
  overflow: hidden;
}

.trend-svg {
  display: block;
  max-width: 100%;
}

.chart-axis-text {
  fill: var(--text-secondary);
  font-size: 11px;
  pointer-events: none;
}

.chart-passive {
  pointer-events: none;
}

.chart-dot {
  pointer-events: none;
  transition: r 0.12s ease;
}

.chart-dot-hit {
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

.item-name--copyable {
  cursor: pointer;
  border-radius: 3px;
  transition: color 0.15s ease;
  &:hover {
    color: var(--brand-color);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  &:focus-visible {
    outline: 1px solid var(--brand-color);
    outline-offset: 2px;
  }
}

.item-sub-copyable {
  cursor: pointer;
  border-radius: 3px;
  transition: color 0.15s ease;
  &:hover {
    color: var(--text-primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  &:focus-visible {
    outline: 1px solid var(--brand-color);
    outline-offset: 2px;
  }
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
