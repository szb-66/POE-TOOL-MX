<template>
  <section v-if="store.hasActiveTask" class="task-status-card" aria-live="polite">
    <div class="task-top">
      <div class="task-main">
        <el-icon class="is-loading task-spinner"><Loading /></el-icon>
        <el-tag size="small" :type="statusTagType" effect="dark">
          {{ statusTagLabel }}
        </el-tag>
        <el-tag v-if="activeVersionText" size="small" type="info" effect="plain">
          {{ activeVersionText }}
        </el-tag>
        <el-tag v-if="task.recovered" size="small" type="success" effect="plain">
          断线恢复
        </el-tag>
        <span class="task-message">{{ displayMessage }}</span>
      </div>

      <div class="task-right">
        <span class="task-meta">
          {{ displayPercent }}% · 已用时 {{ elapsedSeconds }}s
        </span>
        <el-button
          size="small"
          type="danger"
          plain
          :loading="cancelling"
          @click="handleCancel"
        >
          取消任务
        </el-button>
      </div>
    </div>

    <!-- 在线队列与动态倒计时信息 -->
    <div v-if="isOnlineTask && (task.queue || task.reconnecting)" class="queue-metrics-bar">
      <div class="metric-item">
        <span class="metric-label">队列总数</span>
        <strong class="metric-value">{{ queueTotalText }}</strong>
      </div>
      <div class="metric-item">
        <span class="metric-label">前方任务（含运行中）</span>
        <strong class="metric-value">{{ aheadCountText }}</strong>
      </div>
      <div class="metric-item metric-item--eta">
        <span class="metric-label">预计开始等待</span>
        <strong class="metric-value" :class="{ 'is-reestimating': isReestimating, 'is-running': isRunningState }">
          {{ etaDisplayText }}
        </strong>
      </div>
      <div class="metric-item">
        <span class="metric-label">刷新 / 断线保留</span>
        <span class="metric-sub">每 {{ pollIntervalSeconds }}s 刷新 · 断线保留 5 分钟</span>
      </div>
    </div>

    <!-- 批量市集 / 多批次进度条 -->
    <div v-if="batchInfo && batchInfo.total > 1" class="batch-strip">
      <div class="batch-left">
        <el-tag size="small" type="primary" effect="plain">
          批次进度 {{ batchInfo.current }} / {{ batchInfo.total }}
        </el-tag>
        <span class="batch-text">
          已完成 {{ batchInfo.processedItems }} / {{ batchInfo.totalItems }} 件（每批最多 20 件）
        </span>
      </div>
      <el-tag
        v-if="showNextBatchWaitBadge"
        size="small"
        type="warning"
        effect="plain"
      >
        下一批等待中（已排回队尾公平调度）
      </el-tag>
    </div>

    <!-- 分阶段进度与阶段结果状态 -->
    <div v-if="showStages" class="stages-row">
      <div
        v-for="stage in stageItems"
        :key="stage.id"
        class="stage-pill"
        :class="`is-${stage.state}`"
      >
        <el-icon v-if="stage.state === 'done'" class="stage-icon"><CircleCheck /></el-icon>
        <el-icon v-else-if="stage.state === 'active'" class="is-loading stage-icon"><Loading /></el-icon>
        <span v-else class="stage-dot" />
        <span>{{ stage.label }}</span>
      </div>
    </div>

    <el-progress
      :percentage="Math.max(4, displayPercent)"
      :stroke-width="4"
      :show-text="false"
      :status="task.reconnecting ? 'warning' : undefined"
      class="task-progress"
    />

    <div class="task-hint">
      <template v-if="task.reconnecting">
        网络暂时中断（已断线 {{ task.disconnectedSeconds }}s），服务端保留任务 5 分钟，正在自动重连恢复…
      </template>
      <template v-else-if="isOnlineTask && completedStageCount > 0 && isFullAnalysisTask">
        已完成 {{ completedStageCount }} / {{ ONLINE_ANALYSIS_STAGES.length }} 阶段，下方诊断与已产出建议已实时更新；切页或最小化窗口将继续在后台完成。
      </template>
      <template v-else-if="isOnlineTask">
        在线任务将在后台持续刷新并保活，切换页面或最小化窗口均不会中断，完成后会轻提示通知；退出软件将自动取消任务。
      </template>
      <template v-else>
        本地 PoB 正在后台静默计算，界面不会卡顿，下方结果仍可自由滚动与浏览。
      </template>
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { CircleCheck, Loading } from '@element-plus/icons-vue'
import { ONLINE_ANALYSIS_STAGES, formatWaitDuration } from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()
const task = computed(() => store.taskState)
const nowTick = ref(Date.now())
const cancelling = ref(false)
let ticker = null

function startTicker() {
  if (ticker) return
  nowTick.value = Date.now()
  ticker = setInterval(() => {
    nowTick.value = Date.now()
  }, 1000)
}

function stopTicker() {
  if (ticker) {
    clearInterval(ticker)
    ticker = null
  }
}

watch(() => store.hasActiveTask, active => {
  if (active) startTicker()
  else {
    stopTicker()
    cancelling.value = false
  }
}, { immediate: true })

onBeforeUnmount(stopTicker)

const isOnlineTask = computed(() => (task.value.mode || store.computeMode) === 'online')
const isFullAnalysisTask = computed(() =>
  store.analyzing || store.recalculating || ['analyze', 'recalculate'].includes(task.value.kind)
)
const isRunningState = computed(() => task.value.jobStatus === 'running')
const pollIntervalSeconds = computed(() => Number(task.value.pollIntervalSeconds) || 3)
const batchInfo = computed(() => task.value.batch || null)

const elapsedSeconds = computed(() => {
  const start = task.value.startedAt || store.progressStartedAt || 0
  if (!start) return 0
  return Math.max(0, Math.floor((nowTick.value - start) / 1000))
})

const displayPercent = computed(() => {
  const p = Number(store.progressPercent)
  return Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : 0
})

const activeVersionText = computed(() => {
  const fmt = raw => {
    const t = String(raw || '').trim()
    return t ? (/^v/i.test(t) ? t : `v${t}`) : ''
  }
  if (isOnlineTask.value) {
    const v = fmt(task.value.version?.pobVersion || store.status.online?.pobVersion)
    return v ? `在线 PoB ${v}` : ''
  }
  const v = fmt(store.status.pobVersion)
  return v ? `本地 PoB ${v}` : ''
})

const statusTagType = computed(() => {
  if (task.value.reconnecting) return 'warning'
  if (isOnlineTask.value && task.value.jobStatus === 'queued') return 'warning'
  return 'primary'
})

const statusTagLabel = computed(() => {
  if (task.value.reconnecting) return '网络重连中'
  if (isOnlineTask.value) {
    if (batchInfo.value?.waitingNextBatch && task.value.jobStatus === 'queued') return '下一批排队中'
    if (task.value.jobStatus === 'queued') return '在线排队中'
    if (store.tradeScanningSlot || store.tradeScanningTop) return '在线市集试算中'
    if (store.watchersEyeScanningComboId) return '在线三相试算中'
    if (store.bundleLoading) return '在线组合试算中'
    return store.recalculating ? '在线重算中' : '在线诊断中'
  }
  if (store.tradeScanningSlot || store.tradeScanningTop) return '本地市集试算中'
  if (store.watchersEyeScanningComboId) return '本地三相试算中'
  if (store.bundleLoading) return '本地组合试算中'
  return store.recalculating ? '本地重算中' : '本地诊断中'
})

const displayMessage = computed(() => {
  if (store.progressText) return store.progressText
  return isOnlineTask.value ? '正在连接在线 PoB 计算服务…' : '正在运行本地 PoB 引擎…'
})

const queueTotalText = computed(() => {
  const n = task.value.queue?.totalWaiting
  return (n != null && n !== '' && Number.isFinite(Number(n))) ? `${Number(n)} 个等待中` : '查询中…'
})

const aheadCountText = computed(() => {
  if (isRunningState.value) return '0 个（当前运行中）'
  const n = task.value.queue?.aheadCount
  if (n == null || n === '' || !Number.isFinite(Number(n))) return '查询中…'
  const num = Number(n)
  return num <= 0 ? '0 个（即将开始）' : `${num} 个`
})

const liveCountdownSeconds = computed(() => {
  if (isRunningState.value) return 0
  const anchorSec = task.value.etaAnchorSeconds
  const anchorAt = task.value.etaAnchorAt
  if (anchorSec == null || !Number.isFinite(Number(anchorSec)) || !anchorAt) return null
  const delta = Math.floor((nowTick.value - anchorAt) / 1000)
  return Number(anchorSec) - Math.max(0, delta)
})

const ETA_REASON_LABELS = {
  SERVICE_PAUSED: '服务维护暂停中',
  WORKER_UNHEALTHY: '计算节点恢复中',
  SERVICE_OFFLINE: '服务离线',
  VERSION_SWITCHING: '引擎版本切换中',
  RUNNING_JOB_OVERRUN: '前方任务耗时超预期',
  NO_ACTIVE_QUEUE: '队列重算中'
}

const isReestimating = computed(() => {
  if (!isOnlineTask.value || isRunningState.value) return false
  const q = task.value.queue
  if (q?.etaReason === 'RUNNING_JOB_OVERRUN') return true
  const anchorSec = task.value.etaAnchorSeconds
  const hadPositiveEta = anchorSec != null && Number(anchorSec) > 0
  if (hadPositiveEta && liveCountdownSeconds.value !== null && liveCountdownSeconds.value <= 0 && task.value.jobStatus === 'queued') {
    return true
  }
  return false
})

const etaDisplayText = computed(() => {
  if (task.value.reconnecting) return '重连后恢复估算'
  if (isRunningState.value) return '已开始计算'
  const q = task.value.queue
  if (!q) return '估算中…'
  if (q.etaReliable === false || q.estimatedStartWaitSeconds == null) {
    const reasonText = ETA_REASON_LABELS[q.etaReason] || '暂不可估算'
    return `重新估算中（${reasonText}）`
  }
  if (isReestimating.value) {
    return '已超预计时间，正在重新估算…'
  }
  const rem = liveCountdownSeconds.value
  if (rem === null) return formatWaitDuration(q.estimatedStartWaitSeconds) || '即将开始'
  return rem <= 0 ? '即将开始' : `约 ${formatWaitDuration(rem)}`
})

const showNextBatchWaitBadge = computed(() =>
  Boolean(batchInfo.value && batchInfo.value.total > 1 && (batchInfo.value.waitingNextBatch || (batchInfo.value.current > 1 && task.value.jobStatus === 'queued')))
)

const completedStageSet = computed(() => new Set(task.value.completedStages || []))
const completedStageCount = computed(() => completedStageSet.value.size)

const showStages = computed(() => isOnlineTask.value && isFullAnalysisTask.value)

const stageItems = computed(() => {
  const activeStage = task.value.stage || ''
  const isRunning = task.value.jobStatus === 'running'
  const explicitActiveId = (isRunning && activeStage && !completedStageSet.value.has(activeStage))
    ? activeStage
    : ''
  const inferredActiveId = (!explicitActiveId && isRunning)
    ? (ONLINE_ANALYSIS_STAGES.find(st => !completedStageSet.value.has(st.id))?.id || '')
    : ''
  const currentActiveId = explicitActiveId || inferredActiveId
  return ONLINE_ANALYSIS_STAGES.map(st => {
    let state = 'pending'
    if (completedStageSet.value.has(st.id)) state = 'done'
    else if (currentActiveId && currentActiveId === st.id) state = 'active'
    return { ...st, state }
  })
})

async function handleCancel() {
  if (cancelling.value) return
  cancelling.value = true
  try {
    await store.cancelActiveTask()
  } finally {
    cancelling.value = false
  }
}
</script>

<style scoped lang="less">
.task-status-card {
  position: sticky;
  top: 8px;
  z-index: 20;
  padding: 12px 16px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 45%, var(--border-base));
  background: var(--surface-1, var(--bg-primary));
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.14);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.task-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.task-main,
.task-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.task-spinner {
  font-size: 15px;
  color: var(--el-color-primary);
}

.task-message {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.task-meta {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.queue-metrics-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
}

.metric-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.metric-label {
  font-size: 11px;
  color: var(--text-secondary);
}

.metric-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;

  &.is-reestimating {
    color: var(--warning-color, var(--el-color-warning));
  }
  &.is-running {
    color: var(--success-color, var(--el-color-success));
  }
}

.metric-sub {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.batch-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--el-color-primary) 7%, var(--surface-2, var(--bg-secondary)));
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 26%, var(--border-base));
}

.batch-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.batch-text {
  font-size: 12px;
  color: var(--text-regular);
  font-variant-numeric: tabular-nums;
}

.stages-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.stage-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);

  &.is-done {
    border-color: color-mix(in srgb, var(--success-color, var(--el-color-success)) 42%, transparent);
    background: color-mix(in srgb, var(--success-color, var(--el-color-success)) 12%, transparent);
    color: var(--success-color, var(--el-color-success));
    font-weight: 500;
  }

  &.is-active {
    border-color: color-mix(in srgb, var(--el-color-primary) 48%, transparent);
    background: color-mix(in srgb, var(--el-color-primary) 13%, transparent);
    color: var(--el-color-primary);
    font-weight: 600;
  }
}

.stage-icon {
  font-size: 12px;
}

.stage-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.55;
}

.task-progress {
  width: 100%;
}

.task-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.5;
}

@media (max-width: 900px) {
  .queue-metrics-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
