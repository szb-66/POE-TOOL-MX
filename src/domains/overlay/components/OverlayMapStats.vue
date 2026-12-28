<template>
  <div class="overlay-content">
    <div class="poe-map-box">
      <div class="item-header">
        <span>{{ rollingTargetLabel }}概览</span>
      </div>

      <div class="map-stats-container">
        <div class="stat-item">
          <span class="stat-label">已处理{{ rollingTargetLabel }}数量：</span>
          <span class="stat-value neutral">{{ mapStats?.processedCount || 0 }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">符合条件数量：</span>
          <span class="stat-value">{{ mapStats?.qualifiedCount || 0 }}</span>
        </div>

        <div v-if="mapStats?.blacklistStats && Object.keys(mapStats.blacklistStats).length > 0" class="stat-section">
          <div class="stat-section-title">黑名单词缀拦截：</div>
          <div v-for="(count, affix) in mapStats.blacklistStats" :key="'black-' + affix" class="stat-affix-item">
            <span class="affix-name">{{ affix }}</span>
            <span class="affix-count is-ban">{{ count }}次</span>
          </div>
        </div>

        <div v-if="mapStats?.whitelistStats && Object.keys(mapStats.whitelistStats).length > 0" class="stat-section">
          <div class="stat-section-title">白名单词缀通过：</div>
          <div v-for="(count, affix) in mapStats.whitelistStats" :key="'white-' + affix" class="stat-affix-item">
            <span class="affix-name">{{ affix }}</span>
            <span class="affix-count is-pass">{{ count }}次</span>
          </div>
        </div>
      </div>
    </div>

    <div class="status-footer" :class="{ done: isCompleted, stopped: isStopped && !isCompleted }">
      <span v-if="isCompleted" class="match-success">已完成</span>
      <span v-else-if="isStopped" class="match-stopped">已停止</span>
      <span v-else class="match-pending">
        <span class="pulse-dot" aria-hidden="true"></span>
        <span>洗图中 · 按 <kbd class="overlay-kbd">{{ emergencyStopShortcut }}</kbd> 随时急停</span>
      </span>
    </div>

    <div v-if="isCompleted" class="completion-actions">
      <el-button type="success" size="small" @click="$emit('confirm')">
        确认完成
      </el-button>
    </div>

    <div v-if="isStopped && !isCompleted && !stopReason" class="completion-actions">
      <el-button type="danger" size="small" @click="$emit('close')">
        关闭
      </el-button>
    </div>
  </div>
</template>

<script setup>
defineProps({
  rollingTargetLabel: { type: String, default: '地图' },
  mapStats: { type: Object, default: null },
  isCompleted: { type: Boolean, default: false },
  isStopped: { type: Boolean, default: false },
  stopReason: { type: String, default: '' },
  emergencyStopShortcut: { type: String, default: 'Alt+3' }
})

defineEmits(['confirm', 'close'])
</script>

<style lang="less" scoped>
.overlay-content {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 6px;
  padding-bottom: calc(var(--overlay-log-collapsed-height, 30px) + 4px);
}

.poe-map-box {
  display: flex;
  flex: 0 1 auto;
  min-height: 0;
  flex-direction: column;
  border: 1px solid var(--border-base);
  background: rgba(8, 8, 9, 0.92);
}

.item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 23px;
  padding: 2px 8px;
  background: url('../../priceCheck/art/group.png') center / 100% 100% no-repeat;
  font-weight: 700;
  color: var(--text-primary);
  text-shadow: 1px 1px 1px #000;
}

.map-stats-container {
  display: flex;
  flex: 0 1 auto;
  min-height: 0;
  flex-direction: column;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #785736 #0c0c0c;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  background: url('../../priceCheck/art/row.png') center / 100% 100% no-repeat;
  border-bottom: 1px solid #2b2319;

  .stat-label {
    color: var(--text-primary);
    font-size: var(--overlay-font-size);
  }

  .stat-value {
    color: var(--success-color);
    font-family: var(--font-numeric);
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    font-size: var(--overlay-font-size-md);
    &.neutral { color: var(--brand-color); }
  }
}

.stat-section {
  display: flex;
  flex-direction: column;

  .stat-section-title {
    padding: 2px 8px;
    background: url('../../priceCheck/art/group.png') center / 100% 100% no-repeat;
    color: #f5dfb7;
    font-weight: 700;
    font-size: var(--overlay-font-size-xs);
    text-shadow: 1px 1px 1px #000;
  }

  .stat-affix-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 3px 8px;
    background: url('../../priceCheck/art/row.png') center / 100% 100% no-repeat;
    border-bottom: 1px solid #2b2319;
    font-size: var(--overlay-font-size-xs);

    .affix-name {
      color: var(--text-regular);
      flex: 1;
    }

    .affix-count {
      color: var(--brand-color);
      font-family: var(--font-numeric);
      font-variant-numeric: tabular-nums;
      font-weight: 700;
      margin-left: 8px;
      &.is-ban { color: #f49b91; }
      &.is-pass { color: var(--success-color); }
    }
  }
}

.status-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 7px;
  border: 1px solid var(--border-base);
  background: rgba(14, 12, 10, 0.92);
  text-align: center;
  font-weight: 700;

  &.done { border-color: rgba(139, 232, 179, 0.45); }
  &.stopped { border-color: #7c352f; }

  .match-success { color: var(--success-color); }
  .match-stopped { color: var(--danger-color); }

  .match-pending {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--brand-color);
    font-size: var(--overlay-font-size-small);
    font-weight: 700;
  }
}

.pulse-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--brand-color);
  box-shadow: 0 0 6px rgba(255, 220, 132, 0.85);
  animation: overlay-pulse 1.6s ease-in-out infinite;
}

.overlay-kbd {
  display: inline-block;
  padding: 0 4px;
  margin: 0 1px;
  border: 1px solid #846037;
  background: #070708;
  color: #ffe89e;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
  font-weight: 700;
  line-height: 1.4;
}

@keyframes overlay-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.82); }
}

.completion-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  box-sizing: border-box;
  margin-top: 2px;
  pointer-events: auto;

  :deep(.el-button) {
    margin-left: 0;
    max-width: 100%;
    min-height: 27px;
    padding: 3px 13px;
    border: 0 solid transparent;
    border-width: 0;
    border-radius: 0;
    background: transparent !important;
    border-image: url('../../priceCheck/art/amber.png') 0 42 fill / 0 12px stretch !important;
    color: #ffe9ad !important;
    font-weight: 700;
    text-shadow: 1px 1px #000;
    filter: brightness(1.16);
    transition: filter 0.12s ease;

    &:hover:not(:disabled) { background: transparent !important; filter: brightness(1.42); }
    &:active:not(:disabled) { filter: brightness(0.92); }
    &.el-button--danger { color: #ffd4c4 !important; filter: hue-rotate(-14deg) saturate(1.32) brightness(0.96); &:hover:not(:disabled) { filter: hue-rotate(-14deg) saturate(1.38) brightness(1.25); } }
  }
}
</style>
