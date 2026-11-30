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
      <span v-else class="match-pending">制作中...</span>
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
  stopReason: { type: String, default: '' }
})

defineEmits(['confirm', 'close'])
</script>

<style lang="less" scoped>
.overlay-content {
  display: flex;
  flex-direction: column;
  gap: var(--overlay-space-3);
  padding-bottom: 38px;
}

.item-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  font-weight: bold;
  border-bottom: 1px solid rgba(255, 255, 255, 0.2);
  padding-bottom: 4px;
}

.map-stats-container {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);

  .stat-label {
    color: #fff;
    font-size: 13px;
  }

  .stat-value {
    color: #66ff00;
    font-weight: bold;
    font-size: 14px;
  }
}

.stat-section {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.2);

  .stat-section-title {
    color: #fff;
    font-weight: bold;
    font-size: 13px;
    margin-bottom: 6px;
  }

  .stat-affix-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 3px 0;
    font-size: 12px;

    .affix-name {
      color: #ddd;
      flex: 1;
    }

    .affix-count {
      color: hsl(51, 100%, 65%);
      font-weight: bold;
      margin-left: 8px;
    }
  }
}

.status-footer {
  margin-top: 4px;
  text-align: center;
  font-weight: bold;

  .match-success { color: #55ff55; }
  .match-pending { color: #ffff55; }
  .match-stopped { color: #ff5555; }
}

.completion-actions {
  display: flex;
  justify-content: center;
  margin-top: 8px;
  pointer-events: auto;
}
</style>
