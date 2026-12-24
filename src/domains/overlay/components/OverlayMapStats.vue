<template>
  <div class="overlay-content">
    <div class="item-header">
      <span>{{ rollingTargetLabel }}概览</span>
    </div>

    <div class="map-stats-container">
      <div class="stat-item">
        <span class="stat-label">已处理{{ rollingTargetLabel }}数量：</span>
        <span class="stat-value">{{ mapStats?.processedCount || 0 }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">符合条件数量：</span>
        <span class="stat-value">{{ mapStats?.qualifiedCount || 0 }}</span>
      </div>

      <div v-if="mapStats?.blacklistStats && Object.keys(mapStats.blacklistStats).length > 0" class="stat-section">
        <div class="stat-section-title">黑名单词缀拦截：</div>
        <div v-for="(count, affix) in mapStats.blacklistStats" :key="'black-' + affix" class="stat-affix-item">
          <span class="affix-name">{{ affix }}</span>
          <span class="affix-count">{{ count }}次</span>
        </div>
      </div>

      <div v-if="mapStats?.whitelistStats && Object.keys(mapStats.whitelistStats).length > 0" class="stat-section">
        <div class="stat-section-title">白名单词缀通过：</div>
        <div v-for="(count, affix) in mapStats.whitelistStats" :key="'white-' + affix" class="stat-affix-item">
          <span class="affix-name">{{ affix }}</span>
          <span class="affix-count">{{ count }}次</span>
        </div>
      </div>
    </div>

    <div class="status-footer">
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
  gap: var(--overlay-space-2);
  padding-bottom: calc(var(--overlay-log-collapsed-height, 30px) + 8px);
}

.item-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  font-weight: bold;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-base);
  padding-bottom: 4px;
}

.map-stats-container {
  display: flex;
  flex: 0 1 auto;
  min-height: 0;
  flex-direction: column;
  gap: 6px;
  padding: 6px 0;
  overflow-y: auto;
  scrollbar-width: thin;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px solid var(--border-lighter);

  .stat-label {
    color: var(--text-primary);
    font-size: var(--overlay-font-size-md);
  }

  .stat-value {
    color: var(--success-color);
    font-family: var(--font-numeric);
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    font-size: var(--overlay-font-size-lg);
  }
}

.stat-section {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-base);

  .stat-section-title {
    color: var(--text-primary);
    font-weight: 700;
    font-size: var(--overlay-font-size-md);
    margin-bottom: 6px;
  }

  .stat-affix-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 3px 0;
    font-size: var(--overlay-font-size);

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
    }
  }
}

.status-footer {
  margin-top: 4px;
  text-align: center;
  font-weight: 700;

  .match-success { color: var(--success-color); }
  .match-stopped { color: var(--danger-color); }

  .match-pending {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 3px 8px;
    border: 1px solid var(--overlay-border);
    border-radius: var(--overlay-radius-sm);
    background: var(--overlay-hint-bg);
    color: var(--brand-color);
    font-size: var(--overlay-font-size-small);
    font-weight: 600;
  }
}

.pulse-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--brand-color);
  box-shadow: 0 0 6px color-mix(in srgb, var(--brand-color) 70%, transparent);
  animation: overlay-pulse 1.6s ease-in-out infinite;
}

.overlay-kbd {
  display: inline-block;
  padding: 0 4px;
  margin: 0 1px;
  border: 1px solid var(--overlay-kbd-border);
  border-radius: 3px;
  background: var(--overlay-kbd-bg);
  color: var(--text-primary);
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
  font-weight: 700;
  line-height: 1.45;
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
  gap: var(--overlay-space-2);
  max-width: 100%;
  box-sizing: border-box;
  margin-top: 8px;
  pointer-events: auto;

  :deep(.el-button) {
    margin-left: 0;
    max-width: 100%;
  }
}
</style>
