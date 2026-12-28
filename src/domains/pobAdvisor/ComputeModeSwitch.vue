<template>
  <div class="compute-mode-switch">
    <el-radio-group
      :model-value="store.computeMode"
      size="small"
      :disabled="store.modeSwitching"
      aria-label="构筑诊断计算引擎切换"
      @change="handleComputeModeChange"
    >
      <el-radio-button value="local">本地 PoB</el-radio-button>
      <el-radio-button value="online">
        在线 PoB{{ !store.status.pobInstalled ? '（推荐）' : '' }}
      </el-radio-button>
    </el-radio-group>

    <el-tooltip :content="engineStatusTooltip" placement="bottom" :show-after="180">
      <el-tag
        size="small"
        :type="engineStatusTagType"
        effect="plain"
        class="engine-status-tag"
      >
        <span class="engine-dot" />
        <span class="engine-status-text">{{ engineStatusLabel }}</span>
      </el-tag>
    </el-tooltip>

    <el-button
      v-if="store.isOnlineMode"
      size="small"
      circle
      text
      :loading="store.onlineStatusLoading"
      title="刷新在线 PoB 服务状态与版本"
      aria-label="刷新在线 PoB 服务状态"
      @click="store.refreshOnlineStatus()"
    >
      <el-icon v-if="!store.onlineStatusLoading"><Refresh /></el-icon>
    </el-button>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { formatWaitDuration } from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()

function formatVersionTag(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  return /^v/i.test(text) ? text : `v${text}`
}

const engineStatusTagType = computed(() => {
  if (!store.status.loaded) return 'info'
  if (store.isOnlineMode) {
    const online = store.status.online
    if (!online) return 'info'
    if (online.available) return 'success'
    if (online.state === 'paused' || online.state === 'switching_version') return 'warning'
    return 'danger'
  }
  return store.status.pobInstalled ? 'success' : 'warning'
})

const engineStatusLabel = computed(() => {
  if (!store.status.loaded) return '检测引擎中…'
  if (store.isOnlineMode) {
    const online = store.status.online
    if (!online) return '在线服务待检测'
    const ver = online.pobVersion ? `在线 PoB ${formatVersionTag(online.pobVersion)}` : '在线 PoB'
    if (online.available) {
      const waiting = Number(online.queue?.totalWaiting || 0)
      const running = Number(online.queue?.runningCount || 0)
      if (waiting > 0) return `${ver} · 排队 ${waiting}`
      if (running > 0) return `${ver} · 运行中`
      return `${ver} · 空闲`
    }
    if (online.state === 'paused') return `${ver} · 维护暂停`
    if (online.state === 'switching_version') return `${ver} · 版本切换中`
    return '在线服务暂不可用'
  }
  if (store.status.pobInstalled) {
    const ver = formatVersionTag(store.status.pobVersion)
    return `本地 PoB ${ver} 就绪`.replace(/\s+/g, ' ')
  }
  return '本地 PoB 未安装'
})

const engineStatusTooltip = computed(() => {
  if (store.isOnlineMode) {
    const online = store.status.online
    if (!online) return '正在获取在线 PoB 计算服务状态与版本信息'
    const parts = [
      `在线 PoB 版本：${online.pobVersion || '未知'}`,
      `服务状态：${online.available ? '正常接单' : (online.reason || online.state || '暂不可用')}`
    ]
    if (online.queue) {
      parts.push(`当前等待：${online.queue.totalWaiting ?? 0} 个，运行中：${online.queue.runningCount ?? 0} 个`)
      if (online.queue.etaReliable && online.queue.estimatedStartWaitSeconds != null) {
        parts.push(`预计排队等待：约 ${formatWaitDuration(online.queue.estimatedStartWaitSeconds)}`)
      }
    }
    return parts.join(' · ')
  }
  if (store.status.pobInstalled) {
    const localVer = formatVersionTag(store.status.pobVersion)
    const kindSuffix = store.status.pobInstallKind === 'installed' ? '（官方安装版）' : ''
    const onlineVer = formatVersionTag(store.status.online?.pobVersion)
    return onlineVer
      ? `本地 PoB${kindSuffix} ${localVer} 就绪（在线服务当前版本 PoB ${onlineVer}）`.replace(/\s+/g, ' ')
      : `本地 PoB${kindSuffix} ${localVer} 后台就绪`.replace(/\s+/g, ' ')
  }
  return '未检测到本地 PoB，可点击「在线 PoB」免装使用，或在「角色导出与启动」安装或关联本地 PoB'
})

async function handleComputeModeChange(nextMode) {
  if (!nextMode || nextMode === store.computeMode) return
  const ok = await store.setComputeMode(nextMode, { cancelActive: store.hasActiveTask })
  if (ok) {
    ElMessage.success(nextMode === 'online' ? '已切换至在线 PoB 模式' : '已切换至本地 PoB 模式')
  }
}
</script>

<style scoped lang="less">
.compute-mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}

.engine-status-tag {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  white-space: nowrap;

  :deep(.el-tag__content) {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
}

.engine-status-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.engine-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
</style>
