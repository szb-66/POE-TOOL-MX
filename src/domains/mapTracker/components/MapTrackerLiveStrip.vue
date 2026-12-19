<template>
  <div class="tracker-summary-stack">
    <!-- 实时刷图状态条 -->
    <div class="live-strip" :class="liveStripClass">
      <template v-if="activeRunSummary">
        <span class="live-dot" :class="{ paused }" />
        <div class="live-main">
          <strong>{{ mapLabel(activeRunSummary.areaName) }}</strong>
          <el-tag v-if="activeRunSummary.mapTier != null" size="small" effect="plain">
            T{{ activeRunSummary.mapTier }}
          </el-tag>
          <el-tag v-if="paused" size="small" type="warning">已暂停</el-tag>
          <span class="live-meta mono-num">
            用时 <b>{{ formatDuration(activeRunSummary.activeDurationMs) }}</b>
            · 传送门 {{ activeRunSummary.portalsUsed || 1 }}
            <template v-if="activeRunSummary.deaths > 0">· 死亡 {{ activeRunSummary.deaths }}</template>
          </span>
        </div>
        <div class="live-right mono-num">
          <span>本局已入库 {{ activeRunSummary.lootCount }} 件</span>
          <strong v-if="activeRunSummary.grossChaos > 0" class="profit-text">
            {{ formatMoney(activeRunSummary.grossChaos, moneyOpts({ signed: true })) }}
          </strong>
        </div>
      </template>

      <template v-else-if="recentRunSummary">
        <span class="live-dot is-idle" />
        <div class="live-main">
          <span class="live-tag">{{ recentRunSummary.acceptingLoot ? '刚完成 · 自动入库归属本局' : '上一张地图' }}</span>
          <strong>{{ mapLabel(recentRunSummary.areaName) }}</strong>
          <el-tag v-if="recentRunSummary.mapTier != null" size="small" effect="plain">
            T{{ recentRunSummary.mapTier }}
          </el-tag>
          <span class="live-meta mono-num">
            用时 <b>{{ formatDuration(recentRunSummary.activeDurationMs) }}</b>
            · 入库 {{ recentRunSummary.lootCount }} 件
          </span>
        </div>
        <div class="live-right mono-num">
          <strong :class="profitColorClass(hasAnyCost ? recentRunSummary.netChaos : recentRunSummary.grossChaos)">
            {{ hasAnyCost ? '净 ' : '' }}{{ formatMoney(hasAnyCost ? recentRunSummary.netChaos : recentRunSummary.grossChaos, moneyOpts({ signed: true })) }}
          </strong>
          <el-button size="small" link type="primary" @click="$emit('focus-run', recentRunSummary.id)">
            查看 / 补记
          </el-button>
        </div>
      </template>

      <template v-else>
        <span class="live-dot is-waiting" />
        <div class="live-main">
          <span>等待进入异界地图</span>
          <span class="live-meta">
            {{ lootEnabled ? '已联动自动入库归属与收益统计' : '当前未开启入库记录（可在刷图设置开启）' }}
          </span>
        </div>
        <div class="live-right mono-num">
          <span>{{ rangeSubtitle }}</span>
        </div>
      </template>
    </div>

    <!-- 四大核心诉求 KPI 卡片 -->
    <div class="kpi-grid" aria-label="核心刷图指标">
      <article class="kpi-card" @click="$emit('select-tab', 'runs')">
        <span class="kpi-label">{{ rangePrefix }}刷图数量</span>
        <strong class="kpi-value mono-num">
          {{ panel.count || 0 }}<small>张</small>
        </strong>
        <span class="kpi-sub mono-num">
          <template v-if="panel.mapsPerHour > 0">节奏 {{ panel.mapsPerHour }} 张/小时</template>
          <template v-else>入库 {{ panel.loot || 0 }} 件</template>
        </span>
      </article>

      <article class="kpi-card is-highlight" @click="$emit('select-tab', 'loot')">
        <span class="kpi-label">
          <span>{{ rangePrefix }}{{ hasAnyCost ? '累计净收益' : '累计收益' }}</span>
          <el-tooltip
            :content="totalProfitTooltip"
            placement="top"
            :show-after="120"
            popper-class="map-profit-help-tooltip"
          >
            <el-icon
              class="kpi-help-icon"
              tabindex="0"
              :aria-label="`${rangePrefix}${hasAnyCost ? '累计净收益' : '累计收益'}统计说明`"
              @click.stop
            >
              <QuestionFilled />
            </el-icon>
          </el-tooltip>
        </span>
        <strong class="kpi-value mono-num" :class="profitColorClass(primaryTotalChaos)">
          {{ formatMoney(primaryTotalChaos, moneyOpts({ signed: primaryTotalChaos !== 0 })) }}
        </strong>
        <span class="kpi-sub mono-num">
          时薪 {{ formatRatePerHour(hasAnyCost ? panel.netChaosPerHour : panel.chaosPerHour, moneyOpts()) }}
          <template v-if="hasAnyCost">
            · 毛 {{ formatMoney(panel.grossChaos, moneyOpts()) }} / 本 {{ formatMoney(panel.costChaos, moneyOpts()) }}
          </template>
        </span>
      </article>

      <article class="kpi-card" @click="$emit('select-tab', 'maps')">
        <span class="kpi-label">
          <span>每张图平均{{ hasAnyCost ? '净赚' : '收益' }}</span>
          <el-tooltip
            :content="avgProfitTooltip"
            placement="top"
            :show-after="120"
            popper-class="map-profit-help-tooltip"
          >
            <el-icon
              class="kpi-help-icon"
              tabindex="0"
              :aria-label="`每张图平均${hasAnyCost ? '净赚' : '收益'}统计说明`"
              @click.stop
            >
              <QuestionFilled />
            </el-icon>
          </el-tooltip>
        </span>
        <strong class="kpi-value mono-num" :class="profitColorClass(primaryAvgChaos)">
          {{ panel.count > 0 ? formatMoney(primaryAvgChaos, moneyOpts({ signed: primaryAvgChaos !== 0 })) : '—' }}
        </strong>
        <span class="kpi-sub mono-num">
          <template v-if="hasAnyCost && panel.count > 0">
            毛均 {{ formatMoney(panel.avgGrossChaos, moneyOpts()) }} / 张
          </template>
          <template v-else-if="panel.unassignedChaos > 0">
            另含未归属 {{ formatMoney(panel.unassignedChaos, moneyOpts()) }}
          </template>
          <template v-else>
            每张图均掉落 {{ panel.count > 0 ? (panel.loot / panel.count).toFixed(1) : '0' }} 件
          </template>
        </span>
      </article>

      <article class="kpi-card" @click="$emit('select-tab', 'maps')">
        <span class="kpi-label">每张图平均用时</span>
        <strong class="kpi-value mono-num">
          {{ panel.count > 0 ? formatDuration(panel.averageDurationMs) : '—' }}
        </strong>
        <span class="kpi-sub mono-num">
          累计有效 {{ formatTotalDuration(panel.totalDurationMs) }}
          <template v-if="panel.unpricedCount > 0">· 未计价 {{ panel.unpricedCount }} 件</template>
        </span>
      </article>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import { mapLabel } from '../../../../shared/mapTrackerLabels.js'
import {
  formatDuration,
  formatMoney,
  formatRatePerHour,
  formatTotalDuration
} from '../formatters.js'

const props = defineProps({
  panel: { type: Object, required: true },
  activeRunSummary: { type: Object, default: null },
  recentRunSummary: { type: Object, default: null },
  paused: { type: Boolean, default: false },
  lootEnabled: { type: Boolean, default: false },
  hasAnyCost: { type: Boolean, default: false },
  rangePrefix: { type: String, default: '今日' },
  rangeSubtitle: { type: String, default: '' },
  displayUnit: { type: String, default: 'chaos' },
  chaosPerDivine: { type: Number, default: 0 }
})

defineEmits(['focus-run', 'select-tab'])

const primaryTotalChaos = computed(() => (props.hasAnyCost ? props.panel.netChaos : props.panel.grossChaos) || 0)
const primaryAvgChaos = computed(() => (props.hasAnyCost ? props.panel.avgNetChaos : props.panel.avgGrossChaos) || 0)
const totalProfitTooltip = computed(() => (
  props.hasAnyCost
    ? '通过一键入库识别入库物品，并结合行情或自定义单价汇总总价值，再扣除所选时段的单图成本。'
    : '通过一键入库识别入库物品，并结合行情或自定义单价汇总所选时段的总价值。'
))
const avgProfitTooltip = computed(() => (
  props.hasAnyCost
    ? '通过一键入库识别并归属到各张地图的入库物品价值，结合行情或自定义单价扣除单图成本后除以已完成刷图张数。'
    : '通过一键入库识别并归属到各张地图的入库物品价值，结合行情或自定义单价计算后除以已完成刷图张数。'
))
const liveStripClass = computed(() => ({
  'is-active': Boolean(props.activeRunSummary),
  'is-paused': Boolean(props.activeRunSummary && props.paused),
  'is-accepting': Boolean(!props.activeRunSummary && props.recentRunSummary?.acceptingLoot)
}))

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
</script>

<style scoped lang="less">
.tracker-summary-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
}

.live-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  min-width: 0;
  padding: 10px 14px;
  border-radius: 9px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--el-fill-color-lighter));
  font-size: 13px;

  &.is-active {
    border-color: rgba(103, 194, 58, 0.45);
    background: rgba(103, 194, 58, 0.08);
  }

  &.is-paused {
    border-color: rgba(230, 162, 60, 0.45);
    background: rgba(230, 162, 60, 0.08);
  }

  &.is-accepting {
    border-color: rgba(176, 139, 76, 0.45);
    background: rgba(176, 139, 76, 0.08);
  }
}

.live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-color-success);
  box-shadow: 0 0 0 3px rgba(103, 194, 58, 0.22);
  flex-shrink: 0;

  &.paused {
    background: var(--el-color-warning);
    box-shadow: 0 0 0 3px rgba(230, 162, 60, 0.22);
  }

  &.is-idle {
    background: var(--brand-color, #b08b4c);
    box-shadow: 0 0 0 3px rgba(176, 139, 76, 0.22);
  }

  &.is-waiting {
    background: var(--text-secondary);
    box-shadow: none;
    opacity: 0.6;
  }
}

.live-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.live-tag {
  font-size: 12px;
  color: var(--brand-color, #b08b4c);
  font-weight: 600;
}

.live-meta {
  color: var(--text-secondary);
  font-size: 12.5px;

  b {
    color: var(--text-primary);
  }
}

.live-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}

.kpi-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
  min-width: 0;

  &:hover {
    border-color: rgba(176, 139, 76, 0.55);
  }

  &.is-highlight {
    border-color: rgba(176, 139, 76, 0.42);
    background: linear-gradient(180deg, rgba(176, 139, 76, 0.12), transparent 80%), var(--surface-2, var(--bg-secondary));
  }
}

.kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-secondary);
}

.kpi-help-icon {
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

.kpi-value {
  font-size: clamp(18px, 2vw, 26px);
  line-height: 1.2;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;

  small {
    font-size: 13px;
    font-weight: 500;
    margin-left: 3px;
    color: var(--text-secondary);
  }
}

.kpi-sub {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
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

@media (min-width: 800px) and (max-width: 1040px) {
  .kpi-grid { gap: 8px; }
  .kpi-card { padding: 10px; }
}

@media (max-width: 799px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
