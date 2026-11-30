<template>
  <el-row class="app-grid breakdown-grid" :gutter="16">
    <el-col :xs="24" :lg="12">
      <el-card shadow="never" class="breakdown-card">
        <template #header>
          <div class="card-header">
            <span>按物品分类价值占比</span>
            <span class="muted">点击任意分类可直达筛选明细</span>
          </div>
        </template>
        <div v-if="store.categoryBreakdown.length" class="breakdown-body">
          <div class="stacked-bar" role="img" aria-label="物品分类价值堆叠占比条">
            <el-tooltip
              v-for="entry in store.categoryBreakdown"
              :key="entry.category"
              :content="`${entry.label}：${formatAmount(entry.totalChaos)} (${entry.share}%)`"
              placement="top"
            >
              <button
                type="button"
                class="stacked-bar__segment"
                :style="{ width: `${Math.max(entry.share, 1.5)}%`, backgroundColor: entry.color }"
                @click="store.jumpToCategoryFilter(entry.category)"
              />
            </el-tooltip>
          </div>
          <div class="rank-list">
            <button
              v-for="entry in store.categoryBreakdown"
              :key="entry.category"
              type="button"
              class="rank-row"
              @click="store.jumpToCategoryFilter(entry.category)"
            >
              <div class="rank-row__top">
                <div class="rank-row__label">
                  <span class="rank-dot" :style="{ backgroundColor: entry.color }" />
                  <strong>{{ entry.label }}</strong>
                  <span class="muted">{{ entry.itemTypes }} 种</span>
                </div>
                <div class="rank-row__value mono-num">
                  <strong>{{ formatAmount(entry.totalChaos) }}</strong>
                  <span class="muted">{{ entry.share.toFixed(1) }}%</span>
                </div>
              </div>
              <div class="rank-bar-track">
                <div
                  class="rank-bar-fill"
                  :style="{ width: `${Math.min(100, entry.share)}%`, backgroundColor: entry.color }"
                />
              </div>
            </button>
          </div>
        </div>
        <el-empty v-else :image-size="48" description="暂无已计价分类数据" />
      </el-card>
    </el-col>

    <el-col :xs="24" :lg="12">
      <el-card shadow="never" class="breakdown-card">
        <template #header>
          <div class="card-header">
            <span>按仓库页价值排行</span>
            <span class="muted">点击仓库页查看该页明细</span>
          </div>
        </template>
        <div v-if="store.tabBreakdown.length" class="rank-list">
          <button
            v-for="entry in store.tabBreakdown"
            :key="entry.tabId"
            type="button"
            class="rank-row"
            @click="store.jumpToTabFilter(entry.tabId)"
          >
            <div class="rank-row__top">
              <div class="rank-row__label">
                <span class="rank-dot" :style="{ backgroundColor: entry.color || '#409eff' }" />
                <strong>{{ entry.tabName }}</strong>
                <el-tag size="small" effect="plain" type="info">{{ entry.tabTypeLabel }}</el-tag>
                <span class="muted">{{ entry.itemTypes }} 种</span>
              </div>
              <div class="rank-row__value mono-num">
                <strong>{{ formatAmount(entry.totalChaos) }}</strong>
                <span class="muted">{{ entry.share.toFixed(1) }}%</span>
              </div>
            </div>
            <div class="rank-bar-track">
              <div
                class="rank-bar-fill"
                :style="{ width: `${Math.min(100, entry.share)}%`, backgroundColor: entry.color || 'var(--brand-color, #409eff)' }"
              />
            </div>
          </button>
        </div>
        <el-empty v-else :image-size="48" description="暂无仓库页统计数据" />
      </el-card>
    </el-col>
  </el-row>
</template>

<script setup>
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { formatCurrencyAmount } from '../../../../shared/stashValuation.js'

const store = useStashValuationStore()

function formatAmount(chaos) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}
</script>

<style scoped lang="less">
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.muted {
  color: var(--text-secondary);
  font-size: 12px;
}

.breakdown-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.stacked-bar {
  display: flex;
  height: 16px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface-2, rgba(255, 255, 255, 0.06));
  gap: 1px;
}

.stacked-bar__segment {
  border: none;
  padding: 0;
  cursor: pointer;
  transition: opacity 0.15s ease;
  &:hover {
    opacity: 0.82;
  }
}

.rank-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rank-row {
  width: 100%;
  text-align: left;
  background: transparent;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  padding: 10px 12px;
  cursor: pointer;
  color: inherit;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  &:hover {
    background: var(--surface-hover);
    border-color: var(--brand-color);
  }
}

.rank-row__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.rank-row__label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rank-row__value {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex: 0 0 auto;
}

.rank-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: 0 0 10px;
}

.rank-bar-track {
  height: 6px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--border-base) 55%, transparent);
  overflow: hidden;
}

.rank-bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.25s ease;
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
