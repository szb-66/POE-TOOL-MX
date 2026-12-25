<template>
  <div v-if="distributions?.stats?.length" class="stat-probability-panel">
    <div class="panel-header">
      <div class="panel-title-group">
        <span class="panel-title">基底数值概率参考</span>
        <el-tooltip
          content="基于离线词缀权重估算单次洗出（不含品质钉与瓦尔 8 词加成；T16.5 原始者图按 4/5/6 词、T17 灾厄图按固定 6 词与条件词缀池计算）：绿（≥50%）、黄（10%–50%）、红（<10%～上限）分段表示词缀合格后的属性分位；每行右侧概率与综合徽章均按单次洗出计入黑名单与必出词缀。默认“达标后补满”不参与计算（补满若出黑名单仍会重洗），“补满冲基底”按两阶段门控模拟。"
          placement="top"
        >
          <el-icon class="help-icon"><QuestionFilled /></el-icon>
        </el-tooltip>
        <div class="legend">
          <span class="legend-item"><i class="dot dot--green" />易出 ≥50%</span>
          <span class="legend-item"><i class="dot dot--yellow" />中等 10%–50%</span>
          <span class="legend-item"><i class="dot dot--red" />稀有 &lt;10% ~ 上限</span>
        </div>
      </div>

      <div class="panel-controls">
        <el-radio-group
          v-if="targetKind === 'atlas'"
          :model-value="referenceTier"
          size="small"
          class="tier-switch"
          @update:model-value="$emit('update:referenceTier', $event)"
        >
          <el-radio-button value="top">常规 T11–T16</el-radio-button>
          <el-radio-button value="originator">T16.5 原始者</el-radio-button>
          <el-radio-button value="uber">T17 灾厄图</el-radio-button>
        </el-radio-group>

        <span v-if="overallSummary" class="overall-badge" :class="overallSummary.tone">
          {{ overallSummary.text }}
        </span>
      </div>
    </div>

    <div v-if="uberSwitchHint" class="tier-hint">
      <span>{{ uberSwitchHint }}</span>
      <el-button
        v-if="referenceTier === 'top'"
        type="primary"
        link
        size="small"
        @click="$emit('update:referenceTier', 'originator')"
      >
        切至 T16.5 原始者
      </el-button>
      <el-button type="primary" link size="small" @click="$emit('update:referenceTier', 'uber')">
        切至 T17 灾厄图
      </el-button>
    </div>

    <div v-else-if="unmatchedRequiredHint" class="tier-hint">
      <span>{{ unmatchedRequiredHint }}</span>
    </div>

    <div class="stat-rows">
      <div v-for="stat in distributions.stats" :key="stat.key" class="stat-row">
        <div class="stat-meta">
          <span class="stat-name">{{ stat.label }}</span>
          <span v-if="stat.currentValue !== null && stat.exceedsMax" class="stat-target is-exceeded">
            要求 ≥ {{ stat.currentValue }}% · 超出上限
          </span>
          <el-tooltip
            v-else-if="stat.currentValue !== null && stat.available && stat.currentProbability !== null && distributions.hasAffixFilter"
            :content="statProbabilityBreakdown(stat)"
            placement="top"
          >
            <span class="stat-target stat-target--with-tip">
              要求 ≥ {{ stat.currentValue }}% · {{ formatProbability(stat.currentProbability) }}
            </span>
          </el-tooltip>
          <span v-else-if="stat.currentValue !== null" class="stat-target">
            要求 ≥ {{ stat.currentValue }}%
            <template v-if="stat.available && stat.currentProbability !== null">
              · {{ formatProbability(stat.currentProbability) }}
            </template>
          </span>
        </div>

        <div v-if="stat.available" class="stat-bar-wrap">
          <div class="stat-bar">
            <div class="bar-track" :style="trackStyle(stat)" />
            <div
              v-if="stat.currentValue !== null"
              class="bar-marker"
              :class="{ 'is-exceeded': stat.exceedsMax }"
              :style="{ left: `${markerPercent(stat)}%` }"
              :title="`当前设置 ≥ ${stat.currentValue}%`"
            />
          </div>
          <div class="bar-ticks">
            <span class="tick tick--green">绿 0–{{ stat.greenUntil }}%</span>
            <span class="tick tick--yellow">黄 {{ stat.greenUntil }}–{{ stat.yellowUntil }}%</span>
            <span class="tick tick--red">红 {{ stat.yellowUntil }}–{{ stat.max }}%</span>
          </div>
        </div>

        <div v-else class="stat-unavailable">
          <span>{{ stat.uberOnly ? '仅 T16.5 / T17 词缀池可出' : '当前词缀池无此属性' }}</span>
        </div>

        <div class="stat-cap">
          <template v-if="stat.available">
            <span class="cap-label">上限</span>
            <strong>{{ stat.max }}%</strong>
          </template>
          <template v-else>
            <span class="cap-label cap-label--muted">--</span>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'

const props = defineProps({
  distributions: { type: Object, default: null },
  targetKind: { type: String, required: true },
  referenceTier: { type: String, default: 'top' }
})

defineEmits(['update:referenceTier'])

const uberSwitchHint = computed(() => {
  if (props.targetKind !== 'atlas' || props.referenceTier === 'uber') return ''
  const hasUberRequired = Boolean(props.distributions?.requiredOnlyInUber)
  if (props.referenceTier === 'originator') {
    return hasUberRequired
      ? '当前必出词缀仅在 T17 灾厄图中存在（T16.5 原始者图不可出），下方基底进度条暂未计入该项。'
      : ''
  }
  const hasUberStat = (props.distributions?.stats || []).some(
    stat => stat.uberOnly && stat.currentValue !== null && stat.currentValue > 0
  )
  if (hasUberRequired && hasUberStat) {
    return '当前配置包含仅 T16.5 / T17 可出的属性和必出词缀，常规地图 T11–T16 中不可出。'
  }
  if (hasUberRequired) {
    return '当前必出词缀仅在 T16.5 / T17 词缀池中存在，下方基底进度条暂按常规地图参考估算。'
  }
  if (hasUberStat) {
    return '当前勾选了 T16.5 / T17 专属属性，常规地图 T11–T16 中上限为 0%。'
  }
  return ''
})

const unmatchedRequiredHint = computed(() => {
  const unmatched = props.distributions?.unmatchedRequiredMods || []
  if (!unmatched.length) return ''
  return `必出词缀「${unmatched.join('、')}」未在当前离线词缀目录匹配到，下方概率参考暂未计入该项（不影响实际洗图）。`
})

const overallSummary = computed(() => {
  const dist = props.distributions
  if (!dist?.overall?.configured) return null
  if (dist.possibleInReferenceTier === false) {
    return { tone: 'is-danger', text: '当前参考池无解' }
  }
  if (dist.requiredOnlyInUber && props.targetKind === 'atlas' && props.referenceTier !== 'uber') {
    return { tone: 'is-warn', text: props.referenceTier === 'originator' ? '必出词缀仅 T17 可出' : '必出词缀仅 T16.5 / T17 可出' }
  }
  const hasUnmatched = (dist.unmatchedRequiredMods || []).length > 0
  const prefix = hasUnmatched ? '已匹配条件单次 ' : '综合单次 '
  const p = dist.overall.passProbability
  if (p === null) return { tone: 'is-danger', text: `${prefix}<0.01%（极低）` }
  const pct = formatProbability(p)
  const rolls = dist.overall.expectedRolls
  if (p >= 0.25) return { tone: 'is-good', text: `${prefix}${pct}${rolls ? `（约 ${rolls} 次）` : ''}` }
  if (p >= 0.05) return { tone: 'is-warn', text: `${prefix}${pct}${rolls ? `（约 ${rolls} 次）` : ''}` }
  return { tone: 'is-danger', text: `${prefix}${pct}${rolls ? `（约 ${rolls} 次）` : ''}` }
})

function statProbabilityBreakdown(stat) {
  const single = formatProbability(stat.currentProbability)
  const affix = formatProbability(stat.affixPassRate)
  const cond = formatProbability(stat.conditionalProbability)
  return `单次洗出 ${single}（词缀合格 ${affix} × 合格后属性达标 ${cond}）`
}

function clampPercent(value) {
  return Math.max(0, Math.min(100, value))
}

function trackStyle(stat) {
  if (!stat.max || stat.max <= 0) return {}
  const gEnd = clampPercent((stat.greenUntil / stat.max) * 100)
  const yEnd = clampPercent((stat.yellowUntil / stat.max) * 100)
  return {
    background: `linear-gradient(90deg, #22c55e 0%, #22c55e ${gEnd}%, #eab308 ${Math.min(100, (gEnd + yEnd) / 2)}%, #f59e0b ${yEnd}%, #ef4444 100%)`
  }
}

function markerPercent(stat) {
  if (!stat.max || stat.max <= 0) return 0
  return clampPercent((Number(stat.currentValue || 0) / stat.max) * 100)
}

function formatProbability(probability) {
  const pct = Number(probability) * 100
  if (!Number.isFinite(pct) || pct < 0.01) return '<0.01%'
  if (pct >= 99.5) return '≈100%'
  if (pct >= 10) return `${pct.toFixed(0)}%`
  if (pct >= 1) return `${pct.toFixed(1)}%`
  return `${pct.toFixed(2)}%`
}
</script>

<style scoped lang="less">
.stat-probability-panel {
  --badge-good-color: #15803d;
  --badge-good-bg: rgba(34, 197, 94, 0.14);
  --badge-warn-color: #b45309;
  --badge-warn-bg: rgba(234, 179, 8, 0.16);
  --badge-danger-color: #dc2626;
  --badge-danger-bg: rgba(239, 68, 68, 0.14);
  margin-top: 16px;
  padding: 14px 16px;
  border-top: 1px solid var(--border-base);
  border-radius: 6px;
  background: var(--bg-secondary);
}

.panel-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  margin-bottom: 12px;
}

.panel-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.panel-title {
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.help-icon {
  color: var(--text-secondary);
  font-size: 14px;
}

.legend {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-left: 6px;
  color: var(--text-secondary);
  font-size: 12px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot--green { background: #22c55e; }
.dot--yellow { background: #eab308; }
.dot--red { background: #ef4444; }

.panel-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.overall-badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.overall-badge.is-good {
  color: var(--badge-good-color);
  background: var(--badge-good-bg);
}

.overall-badge.is-warn {
  color: var(--badge-warn-color);
  background: var(--badge-warn-bg);
}

.overall-badge.is-danger {
  color: var(--badge-danger-color);
  background: var(--badge-danger-bg);
}

.tier-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
  padding: 6px 10px;
  border-radius: 4px;
  color: var(--text-secondary);
  background: var(--bg-primary);
  font-size: 12px;
}

.stat-rows {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 20px;
}

.stat-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto auto;
  gap: 4px 12px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-primary);
}

.stat-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.stat-name {
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
}

.stat-target {
  color: var(--el-color-primary);
  font-size: 12px;
  white-space: nowrap;
}

.stat-target--with-tip {
  cursor: help;
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}

.stat-target.is-exceeded {
  color: #ef4444;
  font-weight: 600;
}

.stat-cap {
  grid-row: 1 / span 2;
  grid-column: 2;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  min-width: 48px;
  color: var(--text-primary);
  font-size: 13px;
}

.cap-label {
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.2;
}

.cap-label--muted {
  font-size: 12px;
}

.stat-bar-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.stat-bar {
  position: relative;
  height: 8px;
  border-radius: 999px;
}

.bar-track {
  width: 100%;
  height: 100%;
  border-radius: 999px;
}

.bar-marker {
  position: absolute;
  top: -3px;
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-primary);
  transform: translateX(-50%);
}

.bar-marker.is-exceeded {
  background: #ef4444;
}

.bar-ticks {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 8px;
  font-size: 11px;
  line-height: 1.2;
}

.tick--green { color: #16a34a; }
.tick--yellow { color: #ca8a04; }
.tick--red { color: #dc2626; }

.stat-unavailable {
  display: flex;
  align-items: center;
  min-height: 22px;
  color: var(--text-secondary);
  font-size: 12px;
}

@media (max-width: 960px) {
  .stat-rows {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

<style lang="less">
html.app-dark-theme .stat-probability-panel {
  --badge-good-color: #4ade80;
  --badge-good-bg: rgba(34, 197, 94, 0.18);
  --badge-warn-color: #facc15;
  --badge-warn-bg: rgba(234, 179, 8, 0.18);
  --badge-danger-color: #f87171;
  --badge-danger-bg: rgba(239, 68, 68, 0.18);
}
</style>
