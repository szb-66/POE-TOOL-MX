<template>
  <div v-if="currencyUsageEntries.length || showZeroCurrencyUsage || batchProgress" class="currency-and-batch-stack">
    <section v-if="currencyUsageEntries.length || showZeroCurrencyUsage" class="currency-usage-bill" aria-label="本次消耗">
      <div class="currency-usage-title">
        <span>本次消耗</span>
        <span class="currency-usage-subtitle">实时账单</span>
      </div>
      <div v-if="currencyUsageEntries.length" class="currency-usage-list">
        <span
          v-for="entry in currencyUsageEntries"
          :key="entry.key"
          class="currency-usage-item"
          role="img"
          :aria-label="`${entry.name} ${entry.amount} 次`"
          :title="`${entry.name}：${entry.amount} 次`"
        >
          <img :src="entry.icon" alt="" aria-hidden="true" />
          <span class="currency-usage-count">×{{ entry.amount }}</span>
        </span>
      </div>
      <div v-else class="currency-usage-empty">本次未消耗通货</div>
    </section>

    <section v-if="batchProgress" class="batch-progress" aria-label="背包批量制作进度">
      <div class="batch-progress-head">
        <span class="batch-progress-title">
          {{ batchProgress.mode === 'auto-scan' ? '背包批量制作（自动扫包）' : '背包批量制作' }}
        </span>
        <span class="batch-progress-ratio">
          <template v-if="batchProgress.mode === 'auto-scan'">
            已完成 {{ batchProgress.completed || 0 }} 件<template v-if="batchProgress.skipped"> · 跳过 {{ batchProgress.skipped }}</template>
          </template>
          <template v-else>
            已完成 {{ batchProgress.completed || 0 }}/{{ batchProgress.total || 0 }}<template v-if="batchProgress.skipped"> · 跳过 {{ batchProgress.skipped }}</template>
          </template>
        </span>
      </div>
      <div v-if="batchProgress.currentItem" class="batch-progress-current">
        当前：{{ batchProgress.currentItem.displayName || batchProgress.currentItem.baseType }}
        （格 {{ Number(batchProgress.currentItem.x) + 1 }}, {{ Number(batchProgress.currentItem.y) + 1 }}）<template v-if="batchProgress.mode !== 'auto-scan'"> · 剩余 {{ batchProgress.remaining || 0 }} 件</template>
      </div>
      <div v-else-if="batchProgress.mode !== 'auto-scan'" class="batch-progress-current">
        剩余 {{ batchProgress.remaining || 0 }} 件
      </div>
      <div v-if="batchProgress.skippedItems?.length" class="batch-skipped-list">
        <div
          v-for="(entry, index) in batchProgress.skippedItems.slice(-4)"
          :key="`${entry.id || index}-${entry.x}-${entry.y}`"
          class="batch-skipped-item"
        >
          跳过 ({{ Number(entry.x) + 1 }},{{ Number(entry.y) + 1 }}) {{ entry.displayName }}：{{ entry.reason }}
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
defineProps({
  currencyUsageEntries: { type: Array, default: () => [] },
  showZeroCurrencyUsage: { type: Boolean, default: false },
  batchProgress: { type: Object, default: null }
})
</script>

<style lang="less" scoped>
.currency-and-batch-stack {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
}

.currency-usage-bill {
  position: relative;
  z-index: 2;
  border: 1px solid #594127;
  background: rgba(16, 15, 13, 0.9);
}

.currency-usage-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 22px;
  padding: 2px 7px;
  background: url('../../priceCheck/art/group.png') center / 100% 100% no-repeat;
  color: #f5dfb7;
  font-size: var(--overlay-font-size-xs);
  font-weight: 700;
  text-shadow: 1px 1px 1px #000;
}

.currency-usage-subtitle {
  color: #a69885;
  font-size: var(--overlay-font-size-2xs);
  font-weight: 400;
}

.currency-usage-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 9px;
  padding: 5px 7px;
}

.currency-usage-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: #ffdc84;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 700;

  img {
    width: 20px;
    height: 20px;
    object-fit: contain;
    filter: drop-shadow(0 1px 2px #000);
  }
}

.currency-usage-count {
  font-size: var(--overlay-font-size);
  text-shadow: 0 1px 2px #000;
}

.currency-usage-empty {
  padding: 5px 7px;
  color: #a69885;
  font-size: var(--overlay-font-size-xs);
}

.batch-progress {
  border: 1px solid #75562d;
  background: linear-gradient(110deg, rgba(46, 33, 18, 0.62), rgba(16, 15, 14, 0.92));
  padding: 6px 8px;
  font-size: var(--overlay-font-size-xs);
  line-height: 1.4;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.batch-progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.batch-progress-title {
  color: #ffdc84;
  font-weight: 700;
}

.batch-progress-ratio {
  color: #ffdc84;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: var(--overlay-font-size-2xs);
}

.batch-progress-current {
  color: #e4d6b9;
}

.batch-skipped-list {
  margin-top: 2px;
  padding-top: 3px;
  border-top: 1px dashed rgba(132, 96, 55, 0.45);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.batch-skipped-item {
  font-size: var(--overlay-font-size-2xs);
  color: #f3c478;
  line-height: 1.35;
  word-break: break-all;
}
</style>
