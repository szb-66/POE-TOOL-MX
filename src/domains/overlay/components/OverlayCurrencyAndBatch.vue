<template>
  <div>
    <section v-if="currencyUsageEntries.length || showZeroCurrencyUsage" class="currency-usage-bill" aria-label="本次消耗">
      <div class="currency-usage-title">本次消耗</div>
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
      <div class="batch-progress-title">
        {{ batchProgress.mode === 'auto-scan' ? '背包批量制作（自动扫包）' : '背包批量制作' }}
      </div>
      <div v-if="batchProgress.mode === 'auto-scan'">
        已完成 {{ batchProgress.completed || 0 }} 件<template v-if="batchProgress.skipped"> · 已跳过 {{ batchProgress.skipped }} 件</template>
      </div>
      <div v-else>
        已完成 {{ batchProgress.completed || 0 }}/{{ batchProgress.total || 0 }}<template v-if="batchProgress.skipped"> · 已跳过 {{ batchProgress.skipped }} 件</template>
      </div>
      <div v-if="batchProgress.currentItem" class="batch-progress-current">
        当前：{{ batchProgress.currentItem.displayName || batchProgress.currentItem.baseType }}
        （格 {{ Number(batchProgress.currentItem.x) + 1 }}, {{ Number(batchProgress.currentItem.y) + 1 }}）
      </div>
      <div v-if="batchProgress.mode !== 'auto-scan'">剩余 {{ batchProgress.remaining || 0 }} 件</div>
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
.currency-usage-bill {
  position: relative;
  z-index: 2;
  display: grid;
  gap: 5px;
  margin-bottom: var(--overlay-space-2);
  padding: 6px 8px;
  border: 1px solid rgba(214, 180, 94, 0.42);
  border-radius: var(--overlay-radius-md);
  background: rgba(10, 12, 16, 0.58);
  backdrop-filter: blur(8px);
}

.currency-usage-title {
  color: #e7cf8e;
  font-size: var(--overlay-font-size-xs);
  font-weight: 700;
}

.currency-usage-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 8px;
}

.currency-usage-item {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 38px;
  color: #f4f4f4;
  font-variant-numeric: tabular-nums;
  font-weight: 700;

  img {
    width: 24px;
    height: 24px;
    object-fit: contain;
  }
}

.currency-usage-count {
  font-size: var(--overlay-font-size);
  text-shadow: 0 1px 2px #000;
}

.currency-usage-empty {
  color: #b8b8b8;
  font-size: var(--overlay-font-size-xs);
}

.batch-progress {
  margin-bottom: var(--overlay-space-3);
  padding: var(--overlay-space-3);
  border: 1px solid color-mix(in srgb, var(--brand-color) 60%, transparent);
  border-radius: var(--overlay-radius-md);
  background: color-mix(in srgb, var(--brand-color) 12%, var(--overlay-surface));
  font-size: var(--overlay-font-size);
  line-height: var(--overlay-line-height-relaxed);
}

.batch-progress-title {
  color: var(--brand-color);
  font-weight: 700;
}

.batch-skipped-list {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px dashed rgba(246, 195, 67, 0.35);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.batch-skipped-item {
  font-size: var(--overlay-font-size-2xs);
  color: #ffd27a;
  line-height: 1.35;
  word-break: break-all;
}
</style>
